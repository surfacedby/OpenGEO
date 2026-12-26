import { CronExpressionParser } from "cron-parser";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { Store } from "./storage.js";
import { expectedConnectionsSchema, jobInput, ProviderError, type Job } from "./contracts.js";
import { topicScope } from "./topics.js";
import { remainingUsd, withinUsdBudget } from './usd.js';
export const scheduleInput = z
  .object({
    job: jobInput,
    frequency: z.enum(["daily", "weekly"]),
    hour: z.number().int().min(0).max(23),
    weekday: z.number().int().min(0).max(6).default(1),
    timezone: z.string(),
    monthlyBudgetUsd: z.number().finite().min(0).max(10000),
    enabled: z.boolean().default(true),
  })
  .strict()
  .refine((schedule) => schedule.job.kind !== "ask", "An ask runs once. Track its question to check it on a schedule.");
const scheduleRequest = scheduleInput.safeExtend({ expectedConnections: expectedConnectionsSchema.optional() });
export type Schedule = z.infer<typeof scheduleInput> & {
  id: string;
  nextAt: string;
  lastError?: string;
  lastMissed?: { dueAt: string; reason: string } | { dueAt: string; caughtUpAt: string };
  connectionId?: string | null;
  measurementEstimateUsd?: number | null;
};
export type ScheduleWithHistory = Schedule & {
  lastSuccessfulAt?: string;
  latestStatus?: Job['status'];
  historyUnavailable?: true;
  connectionIssue?: string;
};

function checkQuestions(store: Store, job: Schedule['job']) {
  const scope = topicScope(store.project(job.projectId), job.topicId);
  if ((job.kind === 'measure' || job.kind === 'recheck') && !scope.prompts.length)
    throw new ProviderError('setup', 'Save at least one question in Prompts before scheduling a visibility check.');
}
export function nextRun(s: z.infer<typeof scheduleInput>, now = new Date()) {
  new Intl.DateTimeFormat("en", { timeZone: s.timezone });
  const expr =
    "0 " + s.hour + " * * " + (s.frequency === "weekly" ? s.weekday : "*");
  return CronExpressionParser.parse(expr, { currentDate: now, tz: s.timezone })
    .next()
    .toISOString()!;
}
function outstandingRun(store: Store, job: Job) {
  return ["queued", "running", "paused"].includes(job.status) || job.error === "cancel_remote" ||
    (job.provider === "console" && store.unconfirmedConsoleScan(job.id));
}
function committedCost(store: Store, job: Job) {
  return outstandingRun(store, job) ? Math.max(job.maxCostUsd, job.spentUsd) : job.spentUsd;
}
/** Manual recovery cannot silently exceed the monthly ceiling approved for a scheduled run. */
export function scheduledBudgetCeiling(store: Store, job: Job) {
  if (!job.provider || job.provider === "chatgpt") return undefined;
  const runs = store.setting<Record<string, string[]>>("scheduleRuns", {});
  const schedules = store.setting<Schedule[]>("schedules", []);
  const approvals = store.setting<Record<string, number>>("scheduleBudgetApprovals", {});
  const ceilings: number[] = [];
  for (const [key, ids] of Object.entries(runs)) {
      if (!ids.includes(job.id)) continue;
      const budget = approvals[key] ?? schedules.find((schedule) => key.startsWith(schedule.id + ":"))?.monthlyBudgetUsd;
      if (budget === undefined) throw new Error("The spending approval for this scheduled run is missing. Review the schedule before resuming.");
      const otherCommitted = ids.filter((id) => id !== job.id).map(id => committedCost(store, store.job(id)));
      ceilings.push(remainingUsd(budget, otherCommitted));
  }
  return ceilings.length ? Math.min(...ceilings) : undefined;
}
export class Scheduler {
  private static readonly disconnected = "No provider was connected when this schedule was upgraded. Connect your provider in Settings, then remove and recreate this schedule.";
  private timer: ReturnType<typeof setInterval> | undefined;
  constructor(readonly store: Store) {
    // Bind existing schedules before Settings can replace the active key.
    // Waiting for the first due time would attach them to the new account.
    const schedules = this.list();
    let changed = false;
    for (const schedule of schedules) {
      if (schedule.job.provider === "dataforseo" && schedule.measurementEstimateUsd === undefined) {
        schedule.measurementEstimateUsd = store.measurementEstimateUsd();
        changed = true;
      }
      if (schedule.connectionId !== undefined || !schedule.job.provider || !store.connectionId) continue;
      // An explicit null keeps a later startup from silently adopting a different account.
      schedule.connectionId = store.connectionId(schedule.job.provider) ?? null;
      if (schedule.connectionId === null) schedule.lastError = Scheduler.disconnected;
      changed = true;
    }
    if (changed) store.set("schedules", schedules);
  }
  list() {
    return this.store.setting<Schedule[]>("schedules", []);
  }
  /** The schedule screen and the worker must agree even before the next due time.
   * Re-entering an API key rotates its approval. Only saved ChatGPT profiles can be switched back. */
  private connectionIssue(schedule: Schedule, current: string | undefined) {
    if (schedule.connectionId === null) return Scheduler.disconnected;
    if (!schedule.connectionId || schedule.connectionId === current) return undefined;
    if (schedule.job.provider === 'chatgpt')
      return "The connection changed. Reconnect or select the original ChatGPT profile in App settings and allow plan usage.";
    return current
      ? "The connection changed. Remove this schedule and create a new one to use the current connection."
      : "The connection changed. Reconnect in App settings, then remove this schedule and create a new one.";
  }
  /** Only this schedule's own jobs count. Walk back to its latest completed run,
   * reading just the status and timestamp rather than loading saved answers. */
  listWithHistory(): ScheduleWithHistory[] {
    const schedules: ScheduleWithHistory[] = this.list();
    if (!schedules.length) return schedules;
    for (const schedule of schedules) {
      if (!schedule.enabled || !schedule.job.provider) continue;
      const issue = this.connectionIssue(schedule, this.store.connectionId?.(schedule.job.provider));
      if (issue) schedule.connectionIssue = issue;
    }
    const runs = this.store.setting<Record<string, string[]>>('scheduleRuns', {});
    const byId = new Map(schedules.map(schedule => [schedule.id, schedule]));
    const read = this.store.db.prepare(`SELECT status,
      CASE WHEN status = 'completed' THEN json_extract(body, '$.updatedAt') END AS completedAt
      FROM jobs WHERE id = ? AND project_id = ?`);
    // Keys end in the schedule-local YYYY-MM; each month's IDs are appended in dispatch order.
    for (const key of Object.keys(runs).sort().reverse()) {
      const schedule = byId.get(key.split(':')[0]);
      if (!schedule || schedule.lastSuccessfulAt || schedule.historyUnavailable) continue;
      const ids = runs[key];
      for (let index = ids.length - 1; index >= 0; index--) {
        const row = read.get(ids[index], schedule.job.projectId) as { status: Job['status']; completedAt: string | null } | undefined;
        if (!row || (row.status === 'completed' && (!row.completedAt || !Number.isFinite(Date.parse(row.completedAt))))) {
          schedule.historyUnavailable = true;
          break;
        }
        schedule.latestStatus ??= row.status;
        if (row.completedAt) { schedule.lastSuccessfulAt = row.completedAt; break; }
      }
    }
    return schedules;
  }
  add(raw: unknown, requestKey: string = randomUUID()) {
    const { expectedConnections, ...input } = scheduleRequest.parse(raw);
    const key = z.string().min(8).max(200).parse(requestKey);
    return this.store.db.transaction(() => {
      // Keep receipts after removal so a delayed retry cannot restart recurring paid work.
      const receipt = this.store.setting<{ input: z.infer<typeof scheduleInput>; id: string } | null>("scheduleRequest:" + key, null);
      if (receipt) {
        if (JSON.stringify(receipt.input) !== JSON.stringify(input))
          throw new ProviderError("setup", "This schedule request was already used with different settings. Start a new schedule to approve those changes.");
        const existing = this.list().find((entry) => entry.id === receipt.id);
        if (!existing) throw new ProviderError("setup", "This schedule was removed. Start a new schedule if you want to run it again.");
        return existing;
      }
      this.store.assertReview(input.job.provider, expectedConnections);
      checkQuestions(this.store, input.job);
      if (input.job.provider && input.job.provider !== "chatgpt" && !withinUsdBudget(input.monthlyBudgetUsd, [input.job.maxCostUsd]))
        throw new z.ZodError([{ code: 'custom', path: ['monthlyBudgetUsd'], message: 'The monthly maximum must cover at least one run.' }]);
      const connectionId = input.job.provider && this.store.connectionId && this.store.approvedConnection(input.job.provider);
      const s = { ...input, id: randomUUID(), nextAt: nextRun(input), ...(connectionId && { connectionId }),
        ...(input.job.provider === "dataforseo" && { measurementEstimateUsd: this.store.measurementEstimateUsd() }) };
      this.store.set("schedules", [...this.list(), s]);
      this.store.set("scheduleRequest:" + key, { input, id: s.id });
      return s;
    })();
  }
  remove(id: string) {
    this.store.db.transaction(() => {
    // Removing future runs must preserve the spending approval for existing paused work.
    const schedule = this.list().find((entry) => entry.id === id);
    const approvals = this.store.setting<Record<string, number>>("scheduleBudgetApprovals", {});
    if (schedule) for (const key of Object.keys(this.store.setting<Record<string, string[]>>("scheduleRuns", {})))
      if (key.startsWith(id + ":")) approvals[key] ??= schedule.monthlyBudgetUsd;
    this.store.set("scheduleBudgetApprovals", approvals);
    this.store.set(
      "schedules",
      this.list().filter((s) => s.id !== id),
    );
    })();
  }
  tick(now = new Date()) {
    this.store.db.transaction(() => this.processTick(now))();
  }
  private processTick(now: Date) {
    let changed = false;
    const schedules = this.list();
    for (const s of schedules) {
      if (!s.enabled || new Date(s.nextAt) > now) continue;
      const parts = new Intl.DateTimeFormat("en", {
        timeZone: s.timezone,
        year: "numeric",
        month: "2-digit",
      }).formatToParts(now);
      const month =
        parts.find((p) => p.type === "year")!.value +
        "-" +
        parts.find((p) => p.type === "month")!.value;
      const runs = this.store.setting<Record<string, string[]>>(
        "scheduleRuns",
        {},
      );
      const ids = runs[s.id + ":" + month] ?? [];
      const jobs = ids.map((id) => this.store.job(id));
      // Unfinished work keeps its provider access and budget constraints across calendar boundaries.
      const outstanding = Object.entries(runs)
        .filter(([key]) => key.startsWith(s.id + ":"))
        .flatMap(([, runIds]) => runIds)
        .some((id) => outstandingRun(this.store, this.store.job(id)));
      const committed = jobs.map(job => committedCost(this.store, job));
      const due = s.nextAt;
      s.nextAt = nextRun(s, now);
      const current = s.job.provider && this.store.connectionId?.(s.job.provider);
      const issue = this.connectionIssue(s, current);
      if (issue) {
        s.lastError = issue;
      } else if (
        s.job.provider &&
        s.job.provider !== "chatgpt" &&
        !withinUsdBudget(s.monthlyBudgetUsd, [...committed, s.job.maxCostUsd])
      ) {
        s.lastError = "Monthly budget is insufficient for the next run.";
      } else if (outstanding) {
        s.lastError = "A previous scheduled run still needs attention.";
      } else {
        let job: Job;
        try {
          checkQuestions(this.store, s.job);
          job = this.store.enqueue(s.job, "schedule:" + s.id + ":" + due);
          if (s.job.provider === "dataforseo") this.store.recordMeasurementEstimate(job.id, s.measurementEstimateUsd);
        } catch (error) {
          // A website's current state can refuse its occurrence while other schedules are due.
          if (!(error instanceof ProviderError)) throw error;
          s.lastError = error.message;
          s.lastMissed = { dueAt: due, reason: s.lastError };
          changed = true;
          continue;
        }
        runs[s.id + ":" + month] = ids.concat(job.id);
        if (current) s.connectionId = current;
        this.store.set("scheduleRuns", runs);
        const approvals = this.store.setting<Record<string, number>>("scheduleBudgetApprovals", {});
        approvals[s.id + ":" + month] ??= s.monthlyBudgetUsd;
        this.store.set("scheduleBudgetApprovals", approvals);
        delete s.lastError;
        // A delayed tick alone is not a missed run. Only coalesce when another
        // scheduled occurrence has actually come due in the selected time zone.
        if (Date.parse(nextRun(s, new Date(due))) <= now.getTime())
          s.lastMissed = { dueAt: due, caughtUpAt: now.toISOString() };
      }
      if (s.lastError) s.lastMissed = { dueAt: due, reason: issue ? "The approved connection was unavailable." : s.lastError };
      changed = true;
    }
    if (changed) this.store.set("schedules", schedules);
  }
  start() {
    this.timer = setInterval(() => {
      try {
        this.tick();
      } catch {
        /* Failed schedule processing stays pending for the next tick. */
      }
    }, 30000);
    this.timer.unref();
    this.tick();
  }
  stop() {
    if (this.timer) clearInterval(this.timer);
  }
}
