import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { analysisState, projectFindings } from "./console-report.js";
import { actionPlan, checkPlan, orderedTasks, prepareTasks } from './analysis-plan.js';
import { z } from "zod";
import { withoutEvidenceList } from './finding-text.js';
import { Store } from "./storage.js";
import { Providers, safeCitations, otherSearchLinks } from "./providers.js";
import { crawl, auditFindings, type CrawlPolicies } from "./audit.js";
import { renderedFetch } from "./render.js";
import { CrawlBackoff, CrawlDeferred, crawlFetch, publicUrl, sameSiteHost } from "./network.js";
import { publicResearchPage } from './page-classification.js';
import { draftPages, verifyResearchPages } from './research-pages.js';
import { scheduledBudgetCeiling } from "./scheduler.js";
import { completedAnalysisBasis, completedMeasurement, portableJobResult } from "./portable-results.js";
import { topicScope } from "./topics.js";
import { askScope } from "./ask-scope.js";
import { deepseekAnswerEstimate } from "./deepseek.js";
import { evidenceBatches, contentSources } from "./evidence-context.js";
import {
  presence,
  summarize,
  comparisonKey,
} from "./analysis.js";
import { prompts } from "./prompts.js";
import { discoverQuestions, discoverCompetitors } from "./discovery.js";
import { consoleContent } from "./console-content.js";
import { consoleCompetitors } from "./console-competitors.js";
import { brandAtCheck, sameComparison } from "./portable-reviews.js";
import { consoleOpportunities } from "./console-opportunities.js";
import { consoleMeasurement, collectCancelledMeasurement } from "./console-measurement.js";
import { cancelConsoleManaged, managedStep, pendingEstimate } from "./console-managed.js";
import { creditUnitUsd, creditsUsd, creditsWithinBudget } from './console-pricing.js';
import { multiplyUsd, sumUsd, withinUsdBudget } from './usd.js';
import {
  ProviderError,
  jobInput,
  answerKind,
  contentTask,
  opportunityDetails,
  type Job,
  type Project,
  type Observation,
  type Model,
} from "./contracts.js";
const consoleDomainBinding = z.object({ id: z.string().uuid(), domain: z.string().min(1) });
const consoleScanBinding = z.object({ scan_id: z.string().regex(/^[a-z0-9_-]+$/i) });
const consoleScanReceipt = consoleScanBinding.extend({ credits_charged: z.number().int().nonnegative() }).passthrough();
const consoleCheckStatus = z.object({
  id: z.string(), domain_id: z.string(), status: z.string().min(1),
  report: z.unknown().optional(),
  answers_total: z.unknown().optional(), completed_at: z.unknown().optional(), visibility_score: z.unknown().optional(),
});
type ConsoleAnswerCheckpoint = { observations: number; observationIds: [string, string][]; reportedPrompts?: string[] };

function requireConsoleScanReceipt(value: unknown) {
  const parsed = consoleScanReceipt.safeParse(value);
  if (parsed.success) return parsed.data;
  if (!consoleScanBinding.safeParse(value).success)
    throw new ProviderError('invalid_response', 'SurfacedBy did not confirm this check. Review SurfacedBy Console before continuing.', true);
  throw new ProviderError('cost_unknown', 'SurfacedBy did not confirm the charge for this check. Review it in SurfacedBy Console before continuing.', true);
}

function unconfirmedConsoleScanError() {
  return new ProviderError('interrupted', 'The SurfacedBy submission is still unconfirmed. Review the check and any charge in SurfacedBy Console.', true);
}

function boundConsoleDomain(value: unknown, hostname: string) {
  const parsed = consoleDomainBinding.safeParse(value);
  if (!parsed.success || parsed.data.domain !== hostname)
    throw new ProviderError('invalid_response', 'SurfacedBy did not confirm the requested website.');
  return parsed.data;
}

/** A response must attest the scan before the app treats it as this check's evidence. */
function verifyConsoleScan(value: unknown, scanId: string) {
  const parsed = consoleScanBinding.safeParse(value);
  if (!parsed.success || parsed.data.scan_id !== scanId)
    throw new ProviderError('invalid_response', 'SurfacedBy did not confirm these results belong to this check. Saved results were kept.');
}
const factsSchema = z.object({
  facts: z.array(
    z.object({ claim: z.string(), evidenceIds: z.array(z.string()).min(1) }),
  ),
  unknowns: z.array(z.string()),
});
const reviewSchema = z.object({
  issues: z.array(
    z.object({
      claim: z.string(),
      reason: z.string(),
      evidenceIds: z.array(z.string()),
    }),
  ),
  requiresHumanReview: z.boolean(),
});
const diagnosisSchema = z
  .object({
    recommendations: z.array(
      z
        .object({
          title: z.string().min(1).max(200),
          description: z.string().min(1).max(3000),
          priority: z.enum(["high", "medium", "low"]),
          targetPageId: z.string(),
          evidenceIds: z.array(z.string()).min(1),
          steps: z.array(z.string().min(1).max(2000)).min(1),
          opportunity: opportunityDetails.optional(),
        })
        .strict(),
    ),
    uncertainties: z.array(z.string()),
  })
  .strict();
export function parseJson(text: string) {
  return JSON.parse(
    text.replace(/^```(?:json)?\s*/, "").replace(/\s*```$/, ""),
  );
}
type Slot = { id: string; abort: AbortController; done: Promise<void> };
export class Runner {
  private crawlPolicies = new Map<string, CrawlPolicies>();
  /** Asks run in their own lane beside the one check at a time, so a question never waits behind a long check. */
  static readonly askLane = 6;
  private cancelling = new Set<string>();
  private askSlots = new Map<string, Slot>();
  isWorking(id: string) {
    return this.active?.id === id || this.askSlots.has(id) || this.cancelling.has(id);
  }
  /** Cancellation marks the job stopped locally before the final receipt and
   * answers arrive. Keep the same connection for that entire exchange. */
  hasActiveProvider(provider: NonNullable<Job["provider"]>) {
    return this.store.jobs().some(job => job.provider === provider && (job.status === "running" || this.isWorking(job.id)));
  }
  hasActiveProject(projectId: string) {
    return [this.active, ...this.askSlots.values()].some(slot => slot && this.store.job(slot.id).projectId === projectId) ||
      [...this.cancelling].some(id => this.store.job(id).projectId === projectId);
  }
  private timer: ReturnType<typeof setInterval> | undefined;
  private active: Slot | undefined;
  constructor(
    readonly store: Store,
    readonly providers: Providers,
    readonly researchFetch = crawlFetch,
  ) {
    if (providers.vault) store.connectionId = provider => providers.vault.connectionId(provider);
    for (const job of store.jobs()) {
      if (!["measure", "recheck"].includes(job.kind) || !["chatgpt", "openrouter"].includes(job.provider ?? "")) continue;
      // Only an interrupted collection needs recovery. Settled checks can have
      // hundreds of full answer bodies saved in their individual steps.
      if (store.step(job.id, "measurement-result")?.state === "done") continue;
      const snapshot = store.step(job.id, "project");
      if (!snapshot?.body) continue;
      const project: Project = JSON.parse(snapshot.body);
      if (project.prompts.length && project.prompts.every((_, index) => store.step(job.id, "measure:" + index)?.state === "done"))
        this.checkpointApiMeasurement(job, project);
    }
  }
  start() {
    this.timer = setInterval(() => {
      void this.tick();
    }, 1000);
    this.timer.unref();
  }
  stop() {
    if (this.timer) clearInterval(this.timer);
    const slots = [this.active, ...this.askSlots.values()].filter((slot): slot is Slot => Boolean(slot));
    for (const slot of slots) slot.abort.abort();
    return Promise.all(slots.map(slot => slot.done)).then(() => undefined);
  }
  async cancel(id: string) {
    if (this.cancelling.has(id)) return this.store.job(id);
    this.cancelling.add(id);
    try { return await this.cancelWork(id); }
    finally { this.cancelling.delete(id); }
  }
  private async cancelWork(id: string) {
    const job = this.store.job(id);
    const unconfirmed = job.provider === 'console' && this.store.unconfirmedConsoleScan(id);
    if (["completed", "failed"].includes(job.status) || (job.status === "cancelled" && job.error !== "cancel_remote" && !unconfirmed)) return job;
    const fullCheckState = job.provider === 'console' ? this.store.step(id, 'console-scan')?.state : undefined;
    const managedState = job.provider === 'console' ? this.store.step(id, managedStep(job, 'job'))?.state : undefined;
    this.store.updateJob(id, {
      status: "cancelled",
      ...(fullCheckState === 'done' || unconfirmed || (managedState && managedState !== 'rejected') ? { error: 'cancel_remote' } : {}),
      progress: job.kind === 'audit' && !job.provider ? 'Website check stopped. Pages already checked are saved.' : "Cancelled. Completed provider calls may still be billable.",
    });
    const slot = this.active?.id === id ? this.active : this.askSlots.get(id);
    if (slot) {
      slot.abort.abort();
      await slot.done;
    }
    if (this.store.step(id, 'research-inventory')) this.store.clearResearchQueue(id);
    const associatedRead = this.store.step(id, 'analysis-audit');
    if (associatedRead?.body) {
      const auditId: string = JSON.parse(associatedRead.body);
      const jobs = this.store.jobs(job.projectId);
      // The last dependent owns cleanup even when the original requester cancelled first.
      const createdForAnalysis = jobs.some(other => JSON.parse(this.store.step(other.id, 'analysis-audit-created')?.body ?? 'null') === auditId);
      const shared = jobs.some(other => other.id !== id && ['queued', 'running', 'paused'].includes(other.status) &&
        JSON.parse(this.store.step(other.id, 'analysis-audit')?.body ?? 'null') === auditId);
      if (createdForAnalysis && !shared) await this.cancel(auditId);
    }
    if (job.provider === 'console') {
      if (completedMeasurement(this.store.job(id)))
        return this.store.updateJob(id, { error: null, progress: 'Stopped waiting for recommendations. Your answers and charges are saved.' });
      if (await cancelConsoleManaged(this, job)) {
        if (["measure", "recheck", "ask"].includes(job.kind)) {
          try {
            const snapshot = this.store.step(job.id, "project");
            await collectCancelledMeasurement(this, job, snapshot?.body ? JSON.parse(snapshot.body) : this.store.project(job.projectId));
          }
          catch { this.store.updateJob(id, { error: "cancel_remote", progress: "Cancelled. Resume cancellation later to collect the saved answers." }); }
        }
        return this.store.job(id);
      }
      const saved = this.store.step(id, 'console-scan');
      if (saved?.state === 'done') {
        const receipt = consoleScanReceipt.safeParse(JSON.parse(saved.body!));
        if (!receipt.success)
          return this.store.updateJob(id, { error: 'cancel_remote', progress: unconfirmedConsoleScanError().message });
        const scan = receipt.data;
        try {
          const result = await this.providers.console('/scans/' + scan.scan_id + '/cancel', {}, id + ':cancel', AbortSignal.timeout(20000));
          const receipt = result.data, refund = receipt?.refunded_credits;
          if (receipt?.id !== scan.scan_id || receipt.status !== 'cancelled' || !['pending', 'running'].includes(receipt.prior_status) ||
            !Number.isSafeInteger(refund) || refund < 0 || !Number.isSafeInteger(scan.credits_charged) || refund > scan.credits_charged)
            throw new Error('Invalid cancellation receipt');
          this.store.updateJob(id, {
            error: null,
            spentUsd: creditsUsd(scan.credits_charged - refund, this.consoleScanCreditUnit(job)),
            progress: refund > 0 ? 'Cancelled on SurfacedBy. Unused credits were returned.' : 'Cancelled on SurfacedBy. Work already started remains billable.',
            result: { cancellation: { refundedCredits: refund, priorStatus: receipt.prior_status } },
          });
        } catch (error) {
          if (error instanceof ProviderError && error.httpStatus === 409 && error.remoteCode === 'validation_error' &&
            await this.recoverCompletedConsoleScan(job, scan.scan_id, scan.credits_charged)) return this.store.job(id);
          this.store.updateJob(id, { error: 'cancel_remote', progress: 'Stopped locally. Cancellation was not confirmed. Check SurfacedBy Console before starting another check.' });
        }
      } else if (this.store.unconfirmedConsoleScan(id)) {
        this.store.updateJob(id, { error: 'cancel_remote', progress: unconfirmedConsoleScanError().message });
      }
    }
    return this.store.job(id);
  }
  private consoleResumeBlock(id: string) {
    if (this.store.unconfirmedConsoleScan(id)) return unconfirmedConsoleScanError();
    const saved = this.store.step(id, 'console-scan');
    if (saved?.state === 'done' && !consoleScanReceipt.safeParse(JSON.parse(saved.body!)).success)
      return unconfirmedConsoleScanError();
    return null;
  }
  private recoveryDomain(job: Job, blocked: boolean) {
    if (!blocked || job.provider !== 'console' || !['paused', 'cancelled'].includes(job.status)) return;
    const step = this.store.step(job.id, 'console-domain');
    if (step?.state === 'done' && step.body) return consoleDomainBinding.safeParse(JSON.parse(step.body)).data;
  }
  async recoverConsoleSubmission(id: string) {
    const job = this.store.job(id);
    this.store.project(job.projectId);
    const domain = this.recoveryDomain(job, !!this.consoleResumeBlock(id));
    if (!domain) throw unconfirmedConsoleScanError();
    if (this.changedConnection(job) === null) throw new ProviderError('auth', 'Reconnect the original SurfacedBy account in Settings to find this check.');
    const original = this.store.step(id, 'console-scan');
    const existing = original?.state === 'done' ? consoleScanBinding.safeParse(JSON.parse(original.body!)) : undefined;
    let response;
    try {
      response = await this.providers.console('/scans/submission?request_key=' + encodeURIComponent(id),
        undefined, undefined, AbortSignal.timeout(20000));
    } catch (error) {
      if (error instanceof ProviderError && error.httpStatus === 404) throw unconfirmedConsoleScanError();
      throw error;
    }
    const receipt = consoleScanReceipt.extend({ request_key: z.literal(id), domain_id: z.literal(domain.id) }).safeParse(response.data);
    if (!receipt.success || (existing?.success && receipt.data.scan_id !== existing.data.scan_id))
      throw unconfirmedConsoleScanError();
    const paid = creditsUsd(receipt.data.credits_charged, this.consoleScanCreditUnit(job));
    if (!withinUsdBudget(job.maxCostUsd, [paid])) throw unconfirmedConsoleScanError();
    return this.store.db.transaction(() => {
      this.store.project(job.projectId);
      if (this.cancelling.has(id) || !['paused', 'cancelled'].includes(this.store.job(id).status) || !this.consoleResumeBlock(id))
        throw new ProviderError('in_progress', 'Wait for the check to finish changing before recovering it.');
      this.store.setStep(id, 'console-scan', 'done', receipt.data);
      return this.store.updateJob(id, { spentUsd: paid, progress: 'Original check and charge confirmed.' });
    })();
  }
  /** Returning the same opaque tag with consent prevents an intervening
   * account switch from silently redirecting a queued or paused request. */
  private changedConnection(job: Job) {
    if (!job.provider || !this.store.connectionId) return undefined;
    const saved = this.store.step(job.id, "connection");
    const current = this.store.connectionId(job.provider);
    // Older queues have no account tag. A login present at upgrade does not
    // establish which account was approved, so require review before spending.
    return current && saved?.body && JSON.parse(saved.body) === current ? undefined : current ?? null;
  }
  resumePreview(id: string) {
    const job = this.store.job(id);
    const connectionChange = this.changedConnection(job);
    const block = this.consoleResumeBlock(id);
    const recoverable = this.recoveryDomain(job, !!block);
    const blockedReason = recoverable && connectionChange === null
      ? 'Reconnect the original SurfacedBy account in Settings to find this check. No new check will be started.'
      : recoverable && connectionChange
        ? 'The SurfacedBy connection has changed. Confirm that it has access to the original account before looking up this check.'
        : block?.message ?? null;
    const connectionLabel = job.provider === 'chatgpt' && connectionChange
      ? this.providers.connections.profiles().profiles.find((profile: { id: string }) => profile.id === connectionChange)?.label as string | undefined
      : undefined;
    const uncertain = this.store.db.prepare("SELECT COUNT(*) AS count FROM steps WHERE job_id=? AND " +
      "(state='started' OR (step='console-scan' AND state='approved-retry'))").get(id) as { count: number };
    return { maxCostUsd: job.maxCostUsd, spentUsd: job.spentUsd, uncertainRequests: uncertain.count, provider: job.provider, reason: job.error, connectionChange, connectionLabel,
      estimate: pendingEstimate(this, job),
      scheduledBudgetCeilingUsd: scheduledBudgetCeiling(this.store, job), blockedReason,
      canRecoverConsoleSubmission: !!recoverable && connectionChange !== null };
  }
  resume(id: string, reviewed: boolean, maxCostUsd?: number, confirmedConnection?: string) {
    const job = this.store.job(id);
    this.store.project(job.projectId);
    const stoppedDiscovery = job.status === 'cancelled' && job.kind === 'audit' && job.background && !job.provider;
    if (job.status !== "paused" && !stoppedDiscovery) throw new Error("Only paused jobs or stopped website discovery can resume");
    if (this.cancelling.has(id)) throw new ProviderError('in_progress', 'Wait for website discovery to finish stopping before resuming.');
    const block = this.consoleResumeBlock(id);
    if (block) throw block;
    const preview = this.resumePreview(id);
    if (preview.connectionChange === null)
      throw new ProviderError('auth', 'Reconnect your provider in Settings before resuming.');
    if (confirmedConnection !== preview.connectionChange || (confirmedConnection && !reviewed))
      throw new ProviderError('review', 'The connection changed. Reopen this review to confirm which account to use.');
    if (preview.uncertainRequests && !reviewed)
      throw new ProviderError("review", "Review uncertain provider requests before resuming.");
    if (job.error === "approval" && !reviewed)
      throw new ProviderError("review", "Approve the displayed estimate before starting paid work.");
    if (preview.estimate === null || preview.estimate && Date.parse(preview.estimate.expiresAt) <= Date.now())
      throw new ProviderError("estimate", "There is no current estimate. Cancel this run and request a new price. No work was submitted.");
    if (maxCostUsd !== undefined && (!Number.isFinite(maxCostUsd) || maxCostUsd < Math.max(job.maxCostUsd, job.spentUsd) || maxCostUsd > 10000))
      throw new ProviderError("budget", "The new budget must cover the current ceiling and completed work.");
    if (job.kind === 'ask' && maxCostUsd !== undefined && maxCostUsd !== job.maxCostUsd)
      throw new ProviderError('budget', 'This engine shares the original ask limit. Start a new ask to approve a different limit.');
    return this.store.db.transaction(() => {
    if (job.kind === 'audit' && job.background && this.store.jobs(job.projectId).some(other =>
      other.id !== id && other.kind === 'audit' && other.background && ['queued', 'running', 'paused'].includes(other.status)))
      throw new ProviderError('in_progress', 'Another website discovery is saved for this brand. Follow it in Pages before resuming this one.');
    const scheduledCeiling = scheduledBudgetCeiling(this.store, job);
    if (scheduledCeiling !== undefined && Math.max(maxCostUsd ?? job.maxCostUsd, job.spentUsd) > scheduledCeiling)
      throw new ProviderError("budget", "This run would exceed its approved monthly schedule budget. Keep it paused or start a separately approved manual run.");
    for (const row of this.store.db
      .prepare("SELECT step FROM steps WHERE job_id=? AND state='started'")
      .all(id) as any[])
      this.store.setStep(id, row.step, "approved-retry");
    if (job.error === "approval") {
      const quote = this.store.step(id, managedStep(job, "estimate"));
      if (quote?.state !== "done") throw new ProviderError("estimate", "A current estimate is required.");
      this.store.setStep(id, managedStep(job, "approval"), "done", JSON.parse(quote.body!).id);
    }
    if (confirmedConnection) this.store.setStep(id, "connection", "done", confirmedConnection);
    if (job.provider === "dataforseo") {
      const approved = this.store.approvedMeasurementEstimate(id);
      this.store.recordMeasurementEstimate(id, approved ?? undefined);
    }
    return this.store.updateJob(id, {
      status: "queued",
      error: null,
      progress: "Waiting to resume",
      ...(maxCostUsd !== undefined ? { maxCostUsd } : {}),
    });
    })();
  }
  async tick() {
    const queued = this.store.readyJobs();
    const runs: Promise<void>[] = [];
    for (const job of queued.filter((j) => j.kind === "ask")) {
      if (this.askSlots.size >= Runner.askLane) break;
      runs.push(this.run(job, "ask"));
    }
    const next = this.active ? undefined : queued.find((j) => j.kind !== "ask");
    if (next) runs.push(this.run(next, "main"));
    await Promise.all(runs);
  }
  /** The slot is claimed before the first await, so the next tick never starts the same job twice. */
  private async run(job: Job, lane: "main" | "ask") {
    const abort = new AbortController();
    let resolveDone!: () => void;
    const done = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });
    const slot = { id: job.id, abort, done };
    if (lane === "ask") this.askSlots.set(job.id, slot);
    else this.active = slot;
    this.store.updateJob(job.id, { status: "running", error: null, progress: "Starting" });
    try {
      const change = this.changedConnection(job);
      if (change === null)
        throw new ProviderError('connection_changed', 'Connect your provider in Settings, then review this run before resuming.');
      if (change !== undefined)
        throw new ProviderError('connection_changed', 'Confirm the current connection before this run continues.');
      const saved = this.store.step(job.id, "project");
      const project: Project = saved?.body
        ? JSON.parse(saved.body)
        : job.kind === "ask"
          ? askScope(this.store.project(job.projectId), job.question!)
          : topicScope(this.store.project(job.projectId), job.topicId);
      if (!saved) this.store.setStep(job.id, "project", "done", project);
      if (["measure", "recheck", "ask"].includes(job.kind) && job.requestedAnswers === undefined)
        this.store.updateJob(job.id, { requestedAnswers: project.prompts.length });
      const result = await this.execute(job, project, abort.signal);
      if ((result as { waitingForWebsite?: boolean } | null)?.waitingForWebsite && this.store.job(job.id).status !== 'cancelled') {
        const remaining = (result as { remainingPages?: number }).remainingPages;
        const progress = remaining ? 'Answers saved. Checking ' + remaining + ' more ' + (remaining === 1 ? 'page' : 'pages') + ' before preparing advice.' : 'Answers saved. Reading your website before preparing recommendations.';
        this.store.updateJob(job.id, { status: 'queued', result, availableAt: new Date(Date.now() + 10000).toISOString(), progress });
        return;
      }
      if (job.kind === 'audit' && job.background && (result as { continueCrawl?: boolean }).continueCrawl && this.store.job(job.id).status !== 'cancelled') {
        this.store.updateJob(job.id, { status: 'queued', result, availableAt: new Date(Date.now() + 10000).toISOString(), progress: 'Website check continues in the background. Saved pages are ready to review.' });
        return;
      }
      if (this.store.job(job.id).status !== "cancelled")
        this.store.updateJob(job.id, {
          status: "completed",
          error: null,
          progress: "Complete",
          result,
        });
    } catch (e) {
      if (this.store.job(job.id).status !== "cancelled") {
        if (e instanceof CrawlBackoff && !abort.signal.aborted) {
          const waitAutomatically = job.kind !== 'audit' || !!job.background;
          if (e instanceof CrawlDeferred) {
            this.store.updateJob(job.id, { status: waitAutomatically ? 'queued' : 'paused', error: 'website_busy', availableAt: new Date(e.retryAt!).toISOString(),
              progress: 'Another website check was asked to slow down. This check will wait for the same cooling-off period.' });
            return;
          }
          const prior = this.store.step(job.id, 'crawl-backoff');
          const previous = prior?.body ? JSON.parse(prior.body) as { url: string; attempts: number } : undefined;
          const attempts = previous?.url === e.url ? previous.attempts + 1 : 1;
          const retryAt = Math.max(e.retryAt ?? 0, Date.now() + Math.min(900000, 30000 * 2 ** Math.min(attempts - 1, 5)));
          const automatic = waitAutomatically && attempts <= 3 && retryAt - Date.now() <= 86400000;
          this.store.db.transaction(() => {
            this.store.deferCrawlHost(new URL(e.url).hostname.replace(/^www\./, ''), retryAt);
            this.store.setStep(job.id, 'crawl-backoff', 'done', { url: e.url, attempts, retryAt });
            this.store.updateJob(job.id, { status: automatic ? 'queued' : 'paused', error: 'website_busy', availableAt: new Date(retryAt).toISOString(),
              progress: e.message + (automatic ? ' Discovery will retry after the cooling-off period.' : ' Resume later to continue discovery.') });
          })();
          return;
        }
        if (abort.signal.aborted && this.store.canContinueLocalRead(job)) {
          this.store.updateJob(job.id, { status: 'queued', error: null, progress: 'Website check saved. It continues when OpenGEO is open.' });
          return;
        }
        const error = e instanceof ProviderError ? e.code : "workflow";
        this.store.updateJob(job.id, {
          status: e instanceof ProviderError && !["estimate_expired", "retention_expired", "recommendation_changed", "scope_changed"].includes(error) ? "paused" : "failed",
          error,
          progress:
            e instanceof ProviderError
              ? e.message
              : "The workflow could not complete. Review saved evidence and retry after resolving the issue.",
        });
      }
    } finally {
      if (!['queued', 'running'].includes(this.store.job(job.id).status)) this.crawlPolicies.delete(job.id);
      if (lane === "ask") this.askSlots.delete(job.id);
      else this.active = undefined;
      resolveDone();
    }
  }
  async once<T>(job: Job, name: string, fn: () => Promise<T>, beforeStart?: () => void): Promise<T> {
    const prior = this.store.step(job.id, name);
    if (prior?.state === "done") return JSON.parse(prior.body!) as T;
    if (prior?.state === "started")
      throw new ProviderError(
        "interrupted",
        "An earlier provider request has uncertain completion. Review usage before resuming.",
        true,
      );
    beforeStart?.();
    this.store.setStep(job.id, name, "started");
    try {
      const value = await fn();
      this.store.setStep(job.id, name, "done", value);
      return value;
    } catch (error) {
      if (error instanceof ProviderError) {
        if (!error.uncertain && this.store.step(job.id, name)?.state !== 'done') this.store.setStep(job.id, name, 'rejected');
        throw error;
      }
      throw new ProviderError('interrupted', 'The request ended with uncertain completion. Review provider usage before resuming.', true);
    }
  }
  async execute(
    job: Job,
    project: Project,
    signal: AbortSignal,
  ): Promise<unknown> {
    const update = (progress: string) =>
      this.store.updateJob(job.id, { progress });
    if (job.kind === "discover") return discoverQuestions(this, job, project, signal);
    if (job.kind === "competitors") {
      if (!["chatgpt", "openrouter", "console"].includes(job.provider ?? "")) throw new ProviderError("capability", "Choose a connected analysis provider to review saved answers.");
      const measurement = this.store.job(job.measurementJobId!);
      if (measurement.projectId !== project.id || !completedMeasurement(measurement) || !this.store.observations(project.id, measurement.id).length)
        throw new ProviderError("evidence", "Choose a completed visibility check from this website.");
      // Resume an already prepared review against its original evidence. Never send new business
      // notes or bind an old check to another Console domain after an edit.
      const prepared = this.store.step(job.id, job.provider === 'console' ? managedStep(job, 'input') : 'competitor-inputs');
      const validateReview = () => {
        if (prepared?.state === 'done') return;
        const identity = brandAtCheck(this.store, measurement.id);
        const current = this.store.project(project.id);
        if (!sameComparison(identity, project) || !sameComparison(identity, current))
          throw new ProviderError('scope_changed', 'Run a new visibility check with the current brand settings before reviewing website roles.');
        if (project.knowledge !== current.knowledge)
          throw new ProviderError('scope_changed', 'Business notes changed. Start a new role review to use the latest notes.');
      };
      validateReview();
      if (job.provider === "console") return consoleCompetitors(this, job, project, signal);
      const model = await this.contentModel(job);
      validateReview();
      return { measurementJobId: measurement.id, ...await discoverCompetitors(this, job, project, model, signal, measurement.id) };
    }
    if (job.kind === "audit") {
      // New checks must respect a site's request to slow down, including after restart.
      const retryAt = this.store.crawlRetryAt(publicUrl(project.domain).hostname.replace(/^www\./, ''));
      if (retryAt) throw new CrawlDeferred(publicUrl(project.domain).href, retryAt);
      if (!this.crawlPolicies.has(job.id)) this.crawlPolicies.set(job.id, new Map());
      const priorCrawl = this.store.step(job.id, 'crawl-frontier');
      const initial = priorCrawl?.body ? JSON.parse(priorCrawl.body) : undefined;
      if (initial && !initial.savedResponses)
        initial.savedResponses = this.store.pageSummaries(project.id, job.id).reverse().map(page => [page.url, page.status]);
      const coverage = await crawl(
        project.domain,
        signal,
        (p) => this.store.put("page", project.id, job.id, p),
        update,
        job.render ? renderedFetch : undefined,
        job.maxPages ?? 100,
        crawlFetch,
        { initial, batchSize: job.background ? 2 : undefined, policies: this.crawlPolicies.get(job.id), commit: (state, page) => this.store.db.transaction(() => {
          if (page) {
            this.store.put('page', project.id, job.id, page);
            for (const finding of auditFindings(project, job.id, [page])) this.store.put('finding', project.id, job.id, finding);
            this.store.setStep(job.id, 'audit-page:' + page.id, 'done');
          }
          this.store.setStep(job.id, 'crawl-frontier', 'done', state);
        })() },
      );
      if (!this.store.step(job.id, 'audit-findings')) this.store.db.transaction(() => {
        for (const id of this.store.unauditedPageIds(project.id, job.id)) {
          const page = this.store.pageEvidence(project.id, id)!;
          for (const f of auditFindings(project, job.id, [page])) this.store.put("finding", project.id, job.id, f);
          this.store.setStep(job.id, 'audit-page:' + page.id, 'done');
        }
        this.store.setStep(job.id, 'audit-findings', 'done');
      })();
      return {
        pages: this.store.pageCount(project.id, job.id),
        coverage,
        continueCrawl: !!job.background && coverage.truncated && coverage.attempted < job.maxPages,
        findings: this.store.findingCount(project.id, job.id),
      };
    }
    if (job.kind === "measure" || job.kind === "recheck" || job.kind === "ask") {
      if (!project.prompts.length) throw new Error("Add at least one prompt");
      if (job.provider === "console")
        return this.consoleMeasure(job, project, signal);
      if (job.provider === "chatgpt" || job.provider === "openrouter" || job.provider === "deepseek")
        return this.apiMeasure(job, project, signal);
      if (job.provider !== "dataforseo")
        throw new ProviderError(
          "capability",
          "Select DataForSEO or SurfacedBy to collect visibility evidence.",
        );
      const approvedEstimate = this.store.approvedMeasurementEstimate(job.id);
      const models = await this.providers.models("dataforseo", job.platform);
      const model = job.model ?? models[0]?.id;
      if (!model || !models.some((m) => m.id === model))
        throw new ProviderError(
          "capability",
          "Select an available measurement model.",
        );
      this.store.updateJob(job.id, { model });
      for (let i = 0; i < project.prompts.length; i++) {
        signal.throwIfAborted();
        if (this.store.step(job.id, "measure:" + i)?.state === "done") continue;
        const live = this.store.job(job.id);
        const currentEstimate = this.store.measurementEstimateUsd();
        if (currentEstimate === null || approvedEstimate === null)
          throw new ProviderError(
            "estimate",
            "Review your DataForSEO price per answer in Settings, then resume this check. DataForSEO does not enforce a per-request spending limit.",
          );
        // Lowering a global estimate must never expand an approved batch.
        // The provider's reported cost still takes precedence in the receipt.
        const estimate = Math.max(approvedEstimate, currentEstimate);
        if (!withinUsdBudget(job.maxCostUsd, [live.spentUsd, estimate]))
          throw new ProviderError(
            "budget",
            "The approved measurement budget is insufficient for the next request.",
          );
        update(
          "Collecting answer " + (i + 1) + " of " + project.prompts.length,
        );
        await this.once(job, "measure:" + i, async () => {
          const result = await this.providers.measure(
            job.platform,
            model,
            project.prompts[i],
            project.locale,
            signal,
          );
          const observation: Observation = {
            id: randomUUID(),
            projectId: project.id,
            jobId: job.id,
            prompt: project.prompts[i],
            provider: "dataforseo",
            platform: job.platform,
            model: result.model,
            locale: project.locale,
            observedAt: new Date().toISOString(),
            answer: result.text,
            citations: result.citations,
            retrievedSources: result.retrievedSources,
            webSearchConfirmed: result.webSearchConfirmed,
            searchQueries: result.searchQueries,
            surface: "api",
            ...presence(
              project,
              result.text,
              result.citations.map((c) => c.url),
            ),
            costUsd: result.costUsd,
          };
          this.store.db.transaction(() => {
            this.store.put(answerKind(job), project.id, job.id, observation);
            this.store.updateJob(job.id, {
              spentUsd:
                sumUsd([this.store.job(job.id).spentUsd, result.costUsd ?? estimate]),
              costBasis: result.costUsd === null ? 'includes_estimates' : this.store.job(job.id).costBasis ?? 'reported',
            });
            this.store.setStep(job.id, "measure:" + i, "done", observation);
          })();
          return observation;
        });
        if (this.store.job(job.id).spentUsd > job.maxCostUsd)
          throw new ProviderError(
            "budget",
            "Provider cost exceeded the estimate. Further requests have stopped.",
          );
      }
      const observations = this.store.answers(project.id, job.id, answerKind(job));
      return {
        metrics: summarize(observations, project.prompts.length),
        comparisonKey: comparisonKey(
          project,
          this.store.job(job.id),
          observations,
        ),
      };
    }
    if (job.kind === "diagnose") return this.diagnose(job, project, signal);
    if (job.provider === "console")
      return this.consoleJob(job, project, signal);
    const completed = this.store.step(job.id, 'content-result');
    if (completed?.state === 'done') return JSON.parse(completed.body!);
    if (!["chatgpt", "openrouter"].includes(job.provider ?? ""))
      throw new ProviderError(
        "capability",
        "Connect ChatGPT or OpenRouter for content.",
      );
    const { original, task } = this.contentRequest(job, project);
    const model = await this.contentModel(job);
    const sourceIds = new Set<string>(original?.sourceEvidence?.map((s: any) => s.id) ?? []);
    const topic = original?.topic ?? job.topic ?? project.brand;
    const savedSources = this.store.step(job.id, "content-sources");
    const sourceBudget = Math.min(65000, Math.floor((model.contextLength - 10000 - Buffer.byteLength(project.knowledge + (original?.markdown ?? "") + JSON.stringify(task), "utf8")) / 2));
    let selected;
    if (savedSources?.body) selected = JSON.parse(savedSources.body);
    else if (original && sourceIds.size) {
      // A revision must retain the original sources even after a newer crawl. Fetch
      // only those records, preserving the local-then-managed evidence order.
      const pinned = this.store.evidenceRecords(project.id, [...sourceIds]);
      const sourcePages = [...pinned.pages, ...pinned.sources];
      if (sourcePages.length !== sourceIds.size) throw new ProviderError("evidence", "Some original sources are missing. Restore them before revising this draft.");
      const sources = sourcePages.map(page => ({ id: page.id, url: page.url, title: page.title.slice(0, 500), text: page.text.slice(0, 8000) }));
      if (Buffer.byteLength(JSON.stringify(sources), "utf8") > sourceBudget)
        throw new ProviderError("context", "Choose a model with more room to preserve this draft's original sources. No request was sent.");
      selected = { sources, coverage: original.sourceCoverage ?? { pagesAvailable: sources.length, pagesUsed: sources.length, excerpts: true } };
    } else {
      const latest = this.store.jobs(project.id).find(j => j.kind === "audit" && j.status === "completed");
      const finding = task.findingId ? this.store.findings(project.id).find(row => row.id === task.findingId) : undefined;
      const sourcePages = draftPages(this.store, project.id, latest?.id, finding?.evidenceIds);
      if (!sourcePages.length) throw new Error("Complete a local audit first");
      selected = contentSources(sourcePages, topic, sourceBudget, task.targetUrl ? [task.targetUrl] : []);
    }
    if (!savedSources) this.store.setStep(job.id, "content-sources", "done", selected);
    const sources: { id: string; url: string; title: string; text: string }[] = selected.sources;
    const context = {
      topic,
      task,
      brand: project.brand,
      locale: project.locale,
      knowledge: {
        id: "user-knowledge",
        text: project.knowledge,
        provenance: "user-supplied, unverified",
      },
      sources,
      coverage: selected.coverage,
    };
    const allowed = new Set([...sources.map((s) => s.id), ...(project.knowledge.trim() ? ["user-knowledge"] : [])]);
    const call = async (name: keyof typeof prompts, input: unknown) => {
      return this.llmPass(job, model, name, input, signal);
    };
    const research = await this.structuredPass(factsSchema, job, model, "research", context, signal);
    for (const fact of research.facts)
      if (fact.evidenceIds.some((id) => !allowed.has(id)))
        this.rejectResponse(job, ["research"], "The research pass cited unknown evidence.");
    const brief = await call("brief", { topic: context.topic, task, locale: context.locale, research, sourceReferences: sources.map(({ id, url, title }) => ({ id, url, title })) });
    const draft = await call("draft", {
      locale: context.locale,
      task,
      brief,
      research,
      sources,
      knowledge: context.knowledge,
      ...(original ? { previousDraft: original.markdown, revisionInstructions: job.revisionInstructions } : {}),
    });
    const review = await this.structuredPass(reviewSchema, job, model, "verify", { locale: context.locale, task, draft, research, sources }, signal);
    if (
      review.issues.some((issue) =>
        issue.evidenceIds.some((id) => !allowed.has(id)),
      )
    )
      this.rejectResponse(job, ["verify"], "Verification referenced unknown evidence.");
    const markdown = await call("edit", { locale: context.locale, task, draft, review, research, sources, ...(original ? { revisionInstructions: job.revisionInstructions } : {}) });
    const finalReview = await this.structuredPass(reviewSchema, job, model, 'verifyFinal', { locale: context.locale, task, draft: markdown, research, sources }, signal);
    if (finalReview.issues.some((issue) => issue.evidenceIds.some((id) => !allowed.has(id))))
      this.rejectResponse(job, ['verifyFinal'], 'The final review referenced unknown evidence.');
    for (const id of allowed)
      if (markdown.includes(id))
        finalReview.issues.push({ claim: 'Internal reference in the article', reason: 'An internal evidence ID appears in the article. Remove it before publishing.', evidenceIds: [id] });
    const sourceUrls = new Set(sources.map((s) => s.url));
    const unknownLinks = [...markdown.matchAll(/\]\((https?:\/\/[^\s)]+)\)/g)]
      .map((m) => m[1])
      .filter((url) => !sourceUrls.has(url));
    if (unknownLinks.length)
      // The final review read this edit, so both are requested again together.
      this.rejectResponse(job, ["edit", "verifyFinal"], "The draft contains links that are not in its source evidence.");
    const doc = {
      id: randomUUID(),
      topic: context.topic,
      task,
      locale: context.locale,
      markdown,
      brief,
      review: finalReview,
      reviewCurrent: true,
      sourceEvidence: sources.map(({ id, url, title }) => ({ id, url, title })),
      sourceCoverage: selected.coverage,
      status: finalReview.issues.length ? 'needs_review' : 'draft',
      requiresHumanReview: true,
      createdAt: new Date().toISOString(),
      model: model.id,
      ...(original ? { derivedFrom: original.id, revisionInstructions: job.revisionInstructions } : {}),
    };
    this.store.db.transaction(() => {
      this.store.put("content", project.id, job.id, doc);
      this.store.setStep(job.id, 'content-result', 'done', doc);
    })();
    return doc;
  }
  /** A revision keeps its original draft and purpose; a new draft keeps the task frozen when it was queued. Every provider reads both from here. */
  contentRequest(job: Job, project: Project) {
    let original: any;
    if (job.kind === 'revise') {
      const snapshot = this.store.step(job.id, 'revision-source');
      original = snapshot?.body ? JSON.parse(snapshot.body) : this.store.artifacts<any>(project.id, 'content').find((doc) => doc.id === job.contentId);
      if (!original) throw new Error('Content not found');
      if (!snapshot) this.store.setStep(job.id, 'revision-source', 'done', original);
    }
    const taskSnapshot = this.store.step(job.id, 'content-task');
    const task = contentTask.parse(original?.task ?? (taskSnapshot?.body ? JSON.parse(taskSnapshot.body) : { mode: 'article' }));
    return { original, task };
  }
  /** Recommendations must not turn login screens, error responses or deliberately private pages into content tasks. */
  analysisPages(project: Project) {
    const audits = this.store.jobs(project.id).filter(item => item.kind === 'audit');
    const audit = audits.find(item =>
      ['completed', 'queued', 'running', 'paused'].includes(item.status) && this.store.pageCount(project.id, item.id) > 0);
    const previous = audit && audit.status !== 'completed' ? audits.find(item => item.status === 'completed' &&
      !!item.render === !!audit.render && this.store.pageCount(project.id, item.id) > 0) : undefined;
    const latest = new Map<string, import('./contracts.js').PageEvidence>();
    // A partial crawl can supersede individual pages before it has rediscovered the rest of the site.
    for (const snapshot of [audit, previous]) if (snapshot)
      for (const page of this.store.pages(project.id, snapshot.id))
        if (!latest.has(page.url)) latest.set(page.url, page);
    const base = publicUrl(project.domain);
    const pages = [...latest.values()].filter(page => {
      try { return publicResearchPage(page) && !!page.text.trim() && sameSiteHost(publicUrl(page.url), base); }
      catch { return false; }
    });
    return { audit, pages };
  }
  /** Website reading is a local prerequisite, not another paid workflow or a separate setup task for the user. */
  ensureAnalysisWebsite(job: Job, project: Project, website = this.analysisPages(project)) {
    if (website.pages.length) return true;
    if (website.audit && !['queued', 'running'].includes(website.audit.status))
      throw new ProviderError('evidence', 'Your answers are saved. The website check found no readable public pages. Review it in Pages before continuing recommendations.');
    if (this.store.project(project.id).domain !== project.domain)
      throw new ProviderError('evidence', 'Your answers are saved. The website address changed during this scan; start a check for the new address.');
    const audit = this.store.db.transaction(() => {
      const existing = this.store.step(job.id, 'analysis-audit');
      if (existing?.body) return this.store.job(JSON.parse(existing.body));
      const shared = this.store.jobs(project.id).find(item => item.kind === 'audit' && ['queued', 'running'].includes(item.status));
      const read = shared ?? this.store.enqueue(jobInput.parse({ projectId: project.id, kind: 'audit', maxPages: 6 }), 'analysis-audit:' + job.id);
      if (!shared) this.store.setStep(job.id, 'analysis-audit-created', 'done', read.id);
      this.store.setStep(job.id, 'analysis-audit', 'done', read.id);
      return read;
    })();
    if (!['queued', 'running'].includes(audit.status)) throw new ProviderError('evidence', 'Your answers are saved. The website check could not supply readable pages. Review it in Pages before continuing recommendations.');
    return false;
  }
  /** Recommendation phases share the calling job's budget and durable provider receipts. */
  async diagnose(job: Job, project: Project, signal: AbortSignal, measurementJobId = job.measurementJobId) {
    const completed = this.store.step(job.id, "diagnosis-result");
    if (completed?.state === "done") return JSON.parse(completed.body!);
    if (job.provider === "console") return consoleOpportunities(this, job, project, signal);
    if (job.provider === "chatgpt" || job.provider === "openrouter") {
      const model = await this.contentModel(job);
      const priorEvidence = this.store.step(job.id, "diagnosis-inputs");
      let evidence;
      if (priorEvidence?.body) evidence = JSON.parse(priorEvidence.body);
      else {
        const latest = measurementJobId ? this.store.job(measurementJobId) : this.store.jobs(project.id).find(completedAnalysisBasis);
        if (!latest || latest.projectId !== project.id || !completedMeasurement(latest)) throw new ProviderError("evidence", "Choose a completed visibility check for this brand.");
        const refreshing = this.store.step(job.id, 'research-refresh')?.state === 'reading';
        const inventory = refreshing ? undefined : this.analysisPages(project);
        if (inventory && !this.ensureAnalysisWebsite(job, project, inventory)) return { waitingForWebsite: true, measurementJobId: latest.id };
        if (!this.crawlPolicies.has(job.id)) this.crawlPolicies.set(job.id, new Map());
        const { pages, remaining } = await verifyResearchPages(this.store, job, project, inventory?.pages, !!inventory?.audit?.render,
          signal, this.crawlPolicies.get(job.id)!, this.researchFetch);
        if (remaining) return { waitingForWebsite: true, remainingPages: remaining, measurementJobId: latest.id };
        if (!pages.length) throw new ProviderError("evidence", "Your answers are saved. None of the checked pages are publicly readable. Review your website in Pages before preparing recommendations.");
        const home = pages.find(page => page.status >= 200 && page.status < 300 && new URL(page.url).pathname === '/');
        const shared = { brand: project.brand, aliases: project.aliases, locale: project.locale, businessNotes: project.knowledge.slice(0, 4000),
          siteOverview: home ? { id: home.id, url: home.url, title: home.title, headings: home.h1, text: home.text.slice(0, 3500) } : null,
          observations: this.store.observations(project.id, latest.id) };
        if (!shared.observations.length) throw new ProviderError('evidence', 'This check has no saved answers to analyze.');
        const sources = pages.map(page => ({ id: page.id, url: page.url, title: page.title.slice(0, 500), h1: page.h1.slice(0, 5).map(heading => heading.slice(0, 500)), text: page.text.slice(0, 8000) }));
        const catalog = pages.map(page => ({ id: page.id, url: page.url, title: page.title.slice(0, 500) }));
        const instructions = Math.max(Buffer.byteLength(prompts.diagnose, "utf8"), Buffer.byteLength(prompts.contentGaps, "utf8"));
        const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), 'utf8');
        // Whole answers and page excerpts must fit. Oversized catalogs receive a separate,
        // complete coverage review before any proposed new resource is accepted.
        const largestPage = sources.reduce((largest, source) => Math.max(largest, bytes([source])), 0);
        const catalogReserve = Math.min(bytes(catalog), largestPage + 4000);
        const answerRoom = model.contextLength - 7000 - instructions - bytes({ ...shared, observations: [] })
          - Math.max(largestPage + 4000, catalogReserve) - 2500;
        const answerBatches = evidenceBatches(shared.observations, answerRoom);
        const largestAnswers = answerBatches.reduce((largest, batch) => Math.max(largest, bytes(batch)), 0);
        const available = model.contextLength - 7000 - instructions - bytes({ ...shared, observations: [] }) - catalogReserve - largestAnswers;
        // Prefer deeper pages because the homepage already travels as the overview; homepage-only sites still have valid evidence.
        const deeperPages = pages.filter(page => new URL(page.url).pathname !== "/" && page.status >= 200 && page.status < 300 && !page.noindex && page.text.trim());
        const website = contentSources(deeperPages.length ? deeperPages : pages, project.prompts, Math.min(Math.max(12000, 2100 * project.prompts.length), Math.max(0, Math.floor(available / 3))), [], 2000);
        evidence = {
          version: 4,
          context: { ...shared, website },
          answerBatches,
          sources,
          measurementJobId: latest.id,
        };
      }
      if (!priorEvidence) this.store.db.transaction(() => {
        this.store.setStep(job.id, "diagnosis-inputs", "done", evidence);
        if (this.store.step(job.id, 'research-inventory')) this.store.clearResearchQueue(job.id);
      })();
      const context: { brand: string; aliases: string[]; locale: string; observations: Observation[] } = evidence.context;
      const sources: { id: string; url: string; title: string; h1: string[]; text: string }[] = evidence.sources;
      const contexts: (typeof context)[] = evidence.version >= 3
        ? evidence.answerBatches.map((observations: Observation[]) => ({ ...context, observations })) : [context];
      const legacy = this.store.step(job.id, "diagnose");
      const savedPlan = this.store.step(job.id, "diagnosis-batches");
      const pageBatches = (input: typeof context) => {
        const room = model.contextLength - 7000 - Buffer.byteLength(JSON.stringify(input) + prompts.diagnose, 'utf8');
        return evidenceBatches(sources, evidence.version >= 2 ? Math.min(40000, Math.floor(room / 2)) : Math.min(65000, room));
      };
      const batches: { pages: typeof sources; contextIndex: number }[] = savedPlan?.body
        ? evidence.version >= 3 ? JSON.parse(savedPlan.body) : JSON.parse(savedPlan.body).map((pages: typeof sources) => ({ pages, contextIndex: 0 }))
        : contexts.flatMap((input, contextIndex) => (legacy ? [sources] : pageBatches(input)).map(pages => ({ pages, contextIndex })));
      if (!savedPlan) this.store.setStep(job.id, "diagnosis-batches", "done", evidence.version >= 3 ? batches : batches.map(batch => batch.pages));
      const result: z.infer<typeof diagnosisSchema> = { recommendations: [], uncertainties: [] };
      let omittedSuggestions = 0;
      for (const [index, { pages: batch, contextIndex }] of batches.entries()) {
        const batchContext = contexts[contextIndex];
        const reviewed = await this.structuredPass(diagnosisSchema, job, model, "diagnose", {
          ...batchContext, pages: batch, coverage: { pagesAvailable: sources.length, pagesInThisBatch: batch.length, excerpts: true,
            ...(evidence.version >= 3 ? { answersAvailable: context.observations.length, answersInThisBatch: batchContext.observations.length } : {}) },
        }, signal, legacy ? "diagnose" : "diagnose:" + index,
        "Preparing recommendations (" + (index + 1) + " of " + batches.length + ")");
        const contextPages = evidence.version >= 2 ? (evidence.context.website as ReturnType<typeof contentSources>).sources : [];
        const pageIds = new Set([...batch, ...contextPages].map(page => page.id));
        if (evidence.version >= 2 && evidence.context.siteOverview?.id) pageIds.add(evidence.context.siteOverview.id);
        if (reviewed.recommendations.some(recommendation => !pageIds.has(recommendation.targetPageId)))
          this.rejectResponse(job, [legacy ? "diagnose" : "diagnose:" + index], "Analysis referenced a page outside its reviewed evidence.");
        if (evidence.version >= 3) {
          const suppliedIds = new Set([...pageIds, ...batchContext.observations.map(answer => answer.id)]);
          reviewed.recommendations = reviewed.recommendations.filter(recommendation => {
            if (recommendation.evidenceIds.some(id => !suppliedIds.has(id))) { omittedSuggestions++; return false; }
            return true;
          });
        }
        if (evidence.version >= 2 && reviewed.recommendations.length) {
          const review = await this.structuredPass(z.object({ accepted: z.array(z.object({
            index: z.number().int().nonnegative(), title: z.string().min(1).max(200),
            description: z.string().min(1).max(3000), steps: z.array(z.string().min(1).max(2000)).min(1),
            opportunity: opportunityDetails,
            // Reviewers often repeat the candidate's target and evidence; they are read from the candidate, never from the review.
            targetPageId: z.string().optional(), evidenceIds: z.array(z.string()).optional(),
          }).strict()) }).strict(), job, model, 'opportunityReview', {
            ...batchContext, pages: [...new Map([...batch, ...sources.filter(page => reviewed.recommendations.some(candidate => candidate.targetPageId === page.id))].map(page => [page.id, page])).values()], candidates: reviewed.recommendations.map((candidate, index) => ({ ...candidate, index })),
          }, signal, 'opportunity-review:' + index, 'Checking which improvements are useful');
          const seen = new Set<number>();
          for (const accepted of review.accepted) {
            const candidate = reviewed.recommendations[accepted.index];
            if (!candidate || seen.has(accepted.index) || accepted.opportunity.type === 'new_content' ||
              (accepted.targetPageId !== undefined && accepted.targetPageId !== candidate.targetPageId) ||
              (accepted.evidenceIds !== undefined && JSON.stringify([...accepted.evidenceIds].sort()) !== JSON.stringify([...candidate.evidenceIds].sort())))
              this.rejectResponse(job, ['opportunity-review:' + index], 'The review referenced an unknown, repeated or changed improvement.');
            seen.add(accepted.index);
            const { index: candidateIndex, targetPageId, evidenceIds, ...wording } = accepted;
            result.recommendations.push({ ...candidate, ...wording });
          }
        } else result.recommendations.push(...reviewed.recommendations);
        result.uncertainties.push(...reviewed.uncertainties);
      }
      if (evidence.version >= 2) for (const [contextIndex, batchContext] of contexts.entries()) {
        const { website: suppliedWebsite, ...gapContext } = { ...evidence.context, observations: batchContext.observations };
        const website = suppliedWebsite as ReturnType<typeof contentSources>;
        const catalog = sources.map(page => ({ id: page.id, url: page.url, title: page.title }));
        const receiptKey = contexts.length === 1 ? 'content-gaps' : 'content-gaps:' + contextIndex;
        const fullGapInput = {
          ...gapContext, pages: website.sources, coverage: { ...website.coverage,
            ...(evidence.version >= 3 ? { answersAvailable: context.observations.length, answersInThisBatch: batchContext.observations.length } : {}) }, catalog,
          existingImprovements: result.recommendations.map(item => ({ title: item.title, targetPageId: item.targetPageId })),
        };
        const gapPlanKey = 'content-gap-plan:' + contextIndex;
        const priorGapPlan = this.store.step(job.id, gapPlanKey);
        const fits = (input: unknown) => Buffer.byteLength(JSON.stringify(input) + prompts.contentGaps, 'utf8') <= model.contextLength - 7000;
        const staged = evidence.version >= 4 && !fits(fullGapInput);
        // Drop the prior task summaries before dropping the catalog. A model proposing
        // new pages benefits from seeing every existing title that fits its window.
        const provisional = { ...fullGapInput, existingImprovements: [], catalogReview: 'Provisional topics only; all captured pages will be reviewed separately before acceptance.' };
        const gapPlan = priorGapPlan?.body ? JSON.parse(priorGapPlan.body) : {
          staged,
          input: staged ? (fits(provisional) ? provisional : { ...provisional, catalog: [] }) : fullGapInput,
        };
        if (evidence.version >= 4 && !priorGapPlan) this.store.setStep(job.id, gapPlanKey, 'done', gapPlan);
        const gaps = await this.structuredPass(diagnosisSchema, job, model, 'contentGaps', gapPlan.input, signal, receiptKey, 'Finding new topics from your saved answers');
        // The homepage travels as the site overview, so it is supplied context alongside the website pages.
        const supplied = new Set([...website.sources.map(page => page.id), ...(evidence.context.siteOverview?.id ? [evidence.context.siteOverview.id] : [])]);
        const suppliedEvidence = new Set([...supplied, ...batchContext.observations.map(answer => answer.id)]);
        for (const [gapIndex, gap] of gaps.recommendations.entries()) {
          if (!supplied.has(gap.targetPageId) || gap.opportunity?.type !== 'new_content' || !gap.opportunity.topic ||
            !gap.evidenceIds.some(id => supplied.has(id)) || !gap.evidenceIds.some(id => batchContext.observations.some(answer => answer.id === id)) ||
            (evidence.version >= 3 && gap.evidenceIds.some(id => !suppliedEvidence.has(id))))
            this.rejectResponse(job, [receiptKey], 'A new topic needs website context and a supporting saved answer.');
          if (gapPlan.staged) {
            // A bounded proposal cannot establish absence. Review every captured page before publishing it.
            const proposal = { title: gap.title, description: gap.description, topic: gap.opportunity!.topic };
            const planKey = 'content-gap-coverage-plan:' + contextIndex + ':' + gapIndex;
            const priorCoveragePlan = this.store.step(job.id, planKey);
            const batches: typeof sources[] = priorCoveragePlan?.body ? JSON.parse(priorCoveragePlan.body) : evidenceBatches(sources,
              model.contextLength - 7000 - Buffer.byteLength(prompts.contentCoverage + JSON.stringify({ proposal, pages: [] }), 'utf8'));
            if (!priorCoveragePlan) this.store.setStep(job.id, planKey, 'done', batches);
            let covered = false;
            for (const [batchIndex, pages] of batches.entries()) {
              const key = planKey + ':' + batchIndex;
              const review = await this.structuredPass(z.object({ matches: z.array(z.object({ pageId: z.string(), quote: z.string().trim().min(1) }).strict()) }).strict(),
                job, model, 'contentCoverage', { proposal, pages }, signal, key);
              for (const match of review.matches) {
                const page = pages.find(page => page.id === match.pageId);
                if (!page || ![page.title, ...page.h1, page.text].some(text => text.includes(match.quote)))
                  this.rejectResponse(job, [key], 'The coverage review cited an unknown page or unsupported passage.');
                covered = true;
              }
            }
            if (covered) continue;
          }
          result.recommendations.push(gap);
        }
        result.uncertainties.push(...gaps.uncertainties);
      }
      result.uncertainties = [...new Set(result.uncertainties)];
      const allowed = new Set([
        ...sources.map((p) => p.id),
        ...context.observations.map((o) => o.id),
      ]);
      result.recommendations = result.recommendations.filter(recommendation => {
        const page = sources.find((p) => p.id === recommendation.targetPageId);
        if (
          !page || !withoutEvidenceList(recommendation.description, recommendation.evidenceIds).trim() ||
          recommendation.evidenceIds.some((id) => !allowed.has(id)) ||
          (evidence.version >= 2 && (!recommendation.evidenceIds.includes(page.id) ||
            !recommendation.evidenceIds.some(id => context.observations.some(answer => answer.id === id))))
        ) { omittedSuggestions++; return false; }
        return true;
      });
      if (omittedSuggestions) result.uncertainties.push(omittedSuggestions + ' suggestions were left out because their supporting evidence could not be verified.');
      const priorPlan = this.store.step(job.id, 'consolidation-batches');
      const legacyPlan = this.store.step(job.id, 'consolidate');
      const batchesOnDisk = priorPlan?.body ? JSON.parse(priorPlan.body) : undefined;
      const { candidates: tasks, additional } = prepareTasks(result.recommendations,
        batchesOnDisk?.flat().length ?? (legacyPlan ? 0 : undefined));
      const plan: z.infer<typeof actionPlan> = { groups: [] };
      if (tasks.length === 1) plan.groups.push({ primaryIndex: 0, indices: [0] });
      if (tasks.length > 1) {
        const candidates = tasks.map((item, index) => ({
          index, title: item.title, summary: item.description.slice(0, 200), type: item.opportunity?.type,
          target: sources.find(page => page.id === item.targetPageId)!.url,
        }));
        const candidateBatches: typeof candidates[] = batchesOnDisk ?? (legacyPlan ? [candidates]
          : evidenceBatches(candidates, model.contextLength - 7000 - Buffer.byteLength(prompts.consolidate + '{"candidates":}', 'utf8')));
        if (!priorPlan) this.store.setStep(job.id, 'consolidation-batches', 'done', candidateBatches);
        for (const [batchIndex, batch] of candidateBatches.entries()) {
          const key = candidateBatches.length === 1 ? 'consolidate' : 'consolidate:' + batchIndex;
          const part = await this.structuredPass(actionPlan, job, model, 'consolidate', { candidates: batch }, signal, key);
          checkPlan(tasks, batch, part.groups, reason => this.rejectResponse(job, [key], reason));
          plan.groups.push(...part.groups);
        }
        checkPlan(tasks, candidates, plan.groups, reason => this.rejectResponse(job, ['consolidate'], reason));
      }
      const recommendations = orderedTasks(tasks, additional, plan.groups);
      const receipt = {
        findings: recommendations.length,
        omittedSuggestions,
        uncertainties: result.uncertainties,
        pagesReviewed: sources.length,
        measurementJobId: evidence.measurementJobId,
        model: model.id,
      };
      this.store.db.transaction(() => {
        for (const [planOrder, r] of recommendations.entries()) {
          this.store.put("finding", project.id, job.id, {
            id: randomUUID(),
            projectId: project.id,
            jobId: job.id,
            title: r.title,
            description: withoutEvidenceList(r.description, r.evidenceIds),
            priority: r.priority,
            targetUrl: sources.find((p) => p.id === r.targetPageId)!.url,
            pageCheckedAt: this.store.pageEvidence(project.id, r.targetPageId)?.fetchedAt,
            evidenceIds: r.evidenceIds,
            steps: r.steps,
            confidence: "inferred",
            status: "open",
            kind: "analysis",
            planOrder,
            planGroup: r.planGroup,
            ...(r.opportunity ? { opportunity: r.opportunity } : {}),
          });
        }
        this.store.setStep(job.id, "diagnosis-result", "done", receipt);
      })();
      return receipt;
    }
    throw new ProviderError("capability", "Connect ChatGPT or OpenRouter to analyze your collected evidence.");
  }
  async contentModel(job: Job) {
    const models = await this.providers.models(job.provider!);
    const model =
      models.find((m) => m.id === job.model) ??
      (!job.model ? models[0] : undefined);
    if (!model)
      throw new ProviderError(
        "capability",
        "Select an available model for this workflow.",
      );
    this.store.updateJob(job.id, { model: model.id });
    return model;
  }
  /** API answer checks share durable request receipts and budgets with the other measurement paths. */
  async apiMeasure(job: Job, project: Project, signal: AbortSignal) {
    const model = await this.contentModel(job), provider = job.provider!;
    // Providers whose answers can run a web search and report it: ChatGPT natively, DeepSeek through its search tool.
    const searching = provider === "chatgpt" || provider === "deepseek", webSearch = searching && job.webSearch !== false;
    const instructions = "Answer the user's question independently in locale " + project.locale + ". Cite sources when available. Do not invent citations.";
    const cap = Math.min(4096, model.maxOutputTokens ?? 4096);
    for (let index = 0; index < project.prompts.length; index++) {
      signal.throwIfAborted();
      const name = "measure:" + index;
      if (this.store.step(job.id, name)?.state === "done") continue;
      const prompt = project.prompts[index], tokenUpper = Buffer.byteLength(instructions + prompt, "utf8") + 1000,
        estimate = provider === 'deepseek' ? deepseekAnswerEstimate(model, tokenUpper, cap)
          : sumUsd([multiplyUsd(model.inputUsd, tokenUpper), multiplyUsd(model.outputUsd, cap)]);
      this.store.updateJob(job.id, { progress: "Collecting answer " + (index + 1) + " of " + project.prompts.length });
      await this.once(job, name, async () => {
        const completion = await this.providers.complete(provider, model.id, instructions, prompt, signal, cap, webSearch, model);
        const observation: Observation = {
          id: randomUUID(), projectId: project.id, jobId: job.id, prompt, provider,
          platform: provider === "chatgpt" ? "chat_gpt" : provider, model: completion.model, locale: project.locale,
          observedAt: new Date().toISOString(), answer: completion.text, citations: completion.citations, retrievedSources: completion.retrievedSources, surface: "api",
          retrieval: webSearch ? "web_search" : "model_only",
          ...(searching ? { webSearchConfirmed: completion.webSearchConfirmed === true } : {}),
          ...(completion.searchQueries?.length ? { searchQueries: completion.searchQueries } : {}),
          ...presence(project, completion.text, completion.citations.map((citation) => citation.url)), costUsd: completion.costUsd,
        };
        this.store.db.transaction(() => {
          this.store.put(answerKind(job), project.id, job.id, observation);
          this.store.updateJob(job.id, { spentUsd: sumUsd([this.store.job(job.id).spentUsd, completion.costUsd ?? estimate]),
            costBasis: completion.costUsd === null || completion.costEstimated ? "includes_estimates" : this.store.job(job.id).costBasis ?? "reported" });
          this.store.setStep(job.id, name, "done", observation);
        })();
        if (completion.costUsd === null) throw new ProviderError("cost_unknown", "The answer is saved. The provider omitted its cost; review usage before continuing.", true);
        if (this.store.job(job.id).spentUsd > job.maxCostUsd) throw new ProviderError("budget", "The answer is saved. Reported cost exceeded the budget; further requests stopped.");
        return observation;
      }, () => {
        if (tokenUpper + cap > model.contextLength) throw new ProviderError("context", "Choose a model with a larger context window.");
        if (!withinUsdBudget(job.maxCostUsd, [this.store.job(job.id).spentUsd, estimate])) throw new ProviderError("budget", "The approved budget is insufficient for the next answer.");
      });
    }
    const collection = this.checkpointApiMeasurement(job, project);
    const review = provider === "chatgpt" && job.discoverCompetitors ? await discoverCompetitors(this, job, project, model, signal) : { competitors: [], references: [] };
    const result = { ...collection, ...review };
    if (!job.prepareRecommendations) return result;
    // Onboarding can offer saved competitor choices while page recommendations continue.
    this.store.updateJob(job.id, { result });
    const analysis = await this.diagnose(job, project, signal, job.id);
    if (analysis.waitingForWebsite) return { ...result, waitingForWebsite: true, remainingPages: analysis.remainingPages };
    return { ...result, analysis };
  }
  /** The answer receipt and its findings commit together, independently of later suggestions. */
  checkpointApiMeasurement(job: Job, project: Project) {
    const prior = this.store.step(job.id, "measurement-result");
    if (prior?.state === "done") return JSON.parse(prior.body!);
    const observations = this.store.answers(project.id, job.id, answerKind(job));
    if (observations.length !== project.prompts.length)
      throw new ProviderError("evidence", "The answer collection is incomplete. Saved answers remain available.");
    const result = {
      metrics: summarize(observations, project.prompts.length),
      comparisonKey: comparisonKey(project, this.store.job(job.id), observations),
      collectionCompletedAt: observations.map(answer => answer.observedAt).sort().at(-1),
    };
    this.store.db.transaction(() => {
      this.store.setStep(job.id, "measurement-result", "done", result);
      this.store.updateJob(job.id, { result: { ...(this.store.job(job.id).result as object ?? {}), ...result } });
    })();
    return result;
  }
  /** Each paid pass checkpoints its output and spend together before downstream validation. */
  /** A saved response that breaks an evidence rule is set aside with the steps built on it, so resuming requests it again instead of re-reading it. Every pass artifact stays saved for review. */
  rejectResponse(job: Job, receiptKeys: string[], reason: string): never {
    this.store.db.transaction(() => { for (const key of receiptKeys) this.store.setStep(job.id, key, "rejected"); })();
    throw new ProviderError("evidence", reason + " Resume to request it again.");
  }
  /** Structured output becomes evidence only once it matches its contract. A response that does not is set aside, so resuming requests it again instead of re-reading it. */
  async structuredPass<S extends z.ZodTypeAny>(schema: S, ...pass: Parameters<Runner["llmPass"]>): Promise<z.infer<S>> {
    const [job, , name, , , receiptKey = name] = pass;
    const text = await this.llmPass(...pass);
    let value: unknown;
    try { value = parseJson(text); } catch { /* Text that is not JSON fails the contract below. */ }
    const parsed = schema.safeParse(value);
    if (parsed.success) return parsed.data as z.infer<S>;
    this.store.setStep(job.id, receiptKey, "rejected");
    throw new ProviderError("format", "The AI response did not match the expected format. Resume to request it again.");
  }
  async llmPass(
    job: Job,
    model: Model,
    name: keyof typeof prompts,
    input: unknown,
    signal: AbortSignal,
    receiptKey: string = name,
    progressLabel?: string,
  ) {
    const progress: Record<keyof typeof prompts, string> = {
      offerings: 'Understanding what your website offers',
      questions: 'Finding questions your customers might ask',
      questionReview: 'Reviewing questions for relevance and natural wording',
      competitors: 'Identifying competitors in the collected answers',
      competitorsClassified: 'Identifying competitors and website types',
      competitorsNamed: 'Reviewing linked and named alternatives',
      research: 'Researching your source material',
      brief: 'Preparing a content brief',
      draft: 'Writing your draft',
      verify: 'Checking factual claims',
      edit: 'Refining your draft',
      verifyFinal: 'Checking the final draft',
      diagnose: 'Preparing recommendations',
      opportunityReview: 'Checking recommendations against your evidence',
      contentGaps: 'Finding useful new content topics',
      contentCoverage: 'Checking existing pages before suggesting new content',
      consolidate: 'Organizing your improvement plan',
    };
    this.store.updateJob(job.id, { progress: progressLabel ?? progress[name] });
    const text = JSON.stringify(input),
      cap = Math.min(4096, model.maxOutputTokens ?? 4096),
      tokenUpper = Buffer.byteLength(text + prompts[name], "utf8") + 1000,
      estimate = sumUsd([multiplyUsd(model.inputUsd, tokenUpper), multiplyUsd(model.outputUsd, cap)]);
    return this.once(job, receiptKey, async () => {
      const completion = await this.providers.complete(
        job.provider!,
        model.id,
        prompts[name],
        text,
        signal,
        cap,
        false,
        model,
      );
      this.store.db.transaction(() => {
        this.store.updateJob(job.id, {
          spentUsd:
            sumUsd([this.store.job(job.id).spentUsd,
              completion.costUsd ?? (job.provider === "chatgpt" ? 0 : estimate)]),
          costBasis: completion.costUsd === null && job.provider !== 'chatgpt' ? 'includes_estimates' : this.store.job(job.id).costBasis ?? 'reported',
        });
        this.store.put("pass", job.projectId, job.id, {
          id: randomUUID(),
          pass: name,
          input,
          output: completion.text,
          model: completion.model,
          costUsd: completion.costUsd,
          costEstimateUsd: estimate,
          createdAt: new Date().toISOString(),
        });
        this.store.setStep(job.id, receiptKey, "done", completion.text);
      })();
      if (job.provider === "openrouter" && completion.costUsd === null)
        throw new ProviderError(
          "cost_unknown",
          "The provider omitted its cost. The completed output is saved; the conservative estimate is held against your budget. Review provider usage before resuming.",
          true,
        );
      if (this.store.job(job.id).spentUsd > job.maxCostUsd)
        throw new ProviderError(
          "budget",
          "Provider cost exceeded the approved estimate. Further requests have stopped.",
        );
      return completion.text;
    }, () => {
      if (tokenUpper + cap > model.contextLength)
        throw new ProviderError('context', 'This model cannot hold the evidence. Select a model with a larger context window.');
      if (!withinUsdBudget(job.maxCostUsd, [this.store.job(job.id).spentUsd, estimate]))
        throw new ProviderError('budget', 'The approved budget is insufficient for the next analysis pass.');
    });
  }
  async consoleMeasure(job: Job, project: Project, signal: AbortSignal) {
    const savedProfile = this.store.step(job.id, "console-measurement-profile");
    const profile = savedProfile?.body ? JSON.parse(savedProfile.body) : this.store.step(job.id, "console-scan") ? "full_check"
      : await this.once(job, "console-measurement-profile", async () => job.kind === 'ask' ? 'selected_questions' : 'full_check');
    if (profile === "selected_questions") return consoleMeasurement(this, job, project, signal);
    if (job.kind === "ask")
      throw new ProviderError("capability", "This SurfacedBy connection cannot answer a single question on this AI platform. Choose another engine.");
    const platform = job.platform === 'chat_gpt' ? 'chatgpt' : job.platform;
    const priorScan = this.store.step(job.id, 'console-scan');
    // An accepted check can outlive the API replay cache. A second POST is not receipt recovery.
    if (this.store.unconfirmedConsoleScan(job.id)) throw unconfirmedConsoleScanError();
    const savedReceipt = priorScan?.state === 'done' ? requireConsoleScanReceipt(JSON.parse(priorScan.body!)) : null;
    if (!savedReceipt) {
      const capability = await this.providers.console('/capabilities', undefined, undefined, signal);
      const { platforms, operations } = capability.data ?? {};
      if (!Array.isArray(platforms) || !platforms.some(p => p?.key === platform && p.enabled === true) ||
          (operations !== undefined && (!Array.isArray(operations) || !operations.includes('full_check'))))
        throw new ProviderError('capability', 'This AI platform is not available on your SurfacedBy connection. Select an enabled platform.');
      if (!priorScan || priorScan.state === 'rejected') {
        const rate = creditUnitUsd(capability.data?.pricing?.credit_usd);
        this.store.setStep(job.id, 'console-scan-credit-usd', 'done', rate);
      }
    }
    const unitUsd = this.consoleScanCreditUnit(job);
    const request = {
      platforms: [platform],
      keywords: project.prompts,
      max_credits: creditsWithinBudget(job.maxCostUsd, unitUsd),
    };
    if (!savedReceipt) {
      // Console prices the question set without a domain. Do not register or
      // update a remote website until both scope and price have been accepted.
      const preview = await this.providers.console("/scans/preview", request, undefined, signal);
      const { credits_required: credits, query_count: queries, keyword_count: keywords, platform_count: engines } = preview.data ?? {};
      if (!Number.isSafeInteger(credits) || credits < 0)
        throw new ProviderError("estimate", "SurfacedBy did not return a usable estimate. Nothing was submitted.");
      if (!Number.isSafeInteger(queries) || queries < 1 ||
          ((keywords !== undefined || engines !== undefined) &&
            (keywords !== request.keywords.length || engines !== request.platforms.length || queries !== keywords * engines)))
        throw new ProviderError("estimate", "The estimate did not confirm the expected questions and engine. No check was submitted.");
      if (credits > request.max_credits)
        throw new ProviderError("budget", "The approved budget is insufficient for this SurfacedBy check.");
      this.store.updateJob(job.id, { requestedAnswers: queries });
    }
    const domain = savedReceipt
      ? boundConsoleDomain(JSON.parse(this.store.step(job.id, 'console-domain')?.body ?? 'null'), project.domain)
      : await this.consoleDomain(job, project.domain, signal);
    if (!savedReceipt) {
      await this.once(job, "console-brand", async () =>
        this.providers.console(
          "/domains/" + domain.id + "/brand",
          {
            brand_name: project.brand,
            aliases: project.aliases,
            country: new Intl.Locale(project.locale).region,
          },
          job.id + ":brand",
          signal,
          "PATCH",
        ),
      );
      for (const [index, competitor] of project.competitors.entries())
        await this.once(job, "console-competitor:" + index, async () =>
          this.providers.console(
            "/domains/" + domain.id + "/competitors",
            { domain: competitor },
            job.id + ":competitor:" + index,
            signal,
          ),
        );
    }
    const scan = savedReceipt ?? await this.once(
      job,
      "console-scan",
      async () => {
        const response = await this.providers.console("/scans", { ...request, domain_id: domain.id }, job.id, signal)
          .catch((error: unknown) => {
            if (!(error instanceof ProviderError)) throw error;
            // A conflict with a prior submission still represents potential
            // spend. Only a receipt lookup can resolve it, never a fresh POST.
            if (error.httpStatus === 409 && ['legacy_submission_unconfirmed', 'idempotency_conflict'].includes(error.remoteCode ?? ''))
              throw unconfirmedConsoleScanError();
            if (error.httpStatus === 409 && error.remoteCode === 'budget_exceeded')
              throw new ProviderError('budget', 'The price changed and now exceeds your limit. No credits were charged. Review your limit before resuming.');
            if (error.httpStatus === 402 && error.remoteCode === 'insufficient_credits')
              throw new ProviderError('balance', 'This SurfacedBy workspace has too few credits. Check its balance before resuming. No credits were charged.');
            throw error;
          });
        const receipt = requireConsoleScanReceipt(response.data);
        if ((receipt.domain_id !== undefined && receipt.domain_id !== domain.id) ||
            (receipt.request_key !== undefined && receipt.request_key !== job.id) ||
            receipt.credits_charged > request.max_credits)
          throw unconfirmedConsoleScanError();
        return receipt;
      },
    );
    const scanId = scan.scan_id;
    this.store.updateJob(job.id, { spentUsd: creditsUsd(scan.credits_charged, unitUsd) });
    const pollUntil = Date.now() + 15 * 60_000;
    for (let n = 0; n < 180; n++) {
      signal.throwIfAborted();
      const state = await this.readConsoleCheckStatus(scanId, domain.id, signal);
      const requested = state.answers_total;
      if (state.status !== "completed" && typeof requested === 'number' && Number.isSafeInteger(requested) && requested > 0)
        this.store.updateJob(job.id, { requestedAnswers: requested });
      if (state.status === "completed") {
        const { result, answers, checkpointed } = await this.collectConsoleMeasurement(job, project, scanId, state, signal);
        const progress = "Answers saved. Waiting for SurfacedBy recommendations.";
        if (!checkpointed) this.store.updateJob(job.id, { requestedAnswers: result.metrics.requested, result, prepareRecommendations: true, progress });
        else if (this.store.job(job.id).progress !== progress) this.store.updateJob(job.id, { progress });
        const analysis = analysisState(state.report, scanId);
        if (analysis === "available") {
          const findings = await this.saveConsoleFindings(job, project, domain.id, scanId, answers, signal);
          return { ...result, analysis: { measurementJobId: job.id, findings } };
        }
        if (analysis === "unavailable")
          throw new ProviderError(
            "analysis",
            "Your answers are saved. SurfacedBy could not return recommendations for this check.",
          );
      }
      if (["failed", "cancelled"].includes(state.status))
        throw new ProviderError(
          "provider",
          "SurfacedBy did not complete this check.",
        );
      if (n < 179) {
        const wait = Math.max(5000, state.retryAt - Date.now());
        if (Date.now() + wait > pollUntil) {
          if (state.retryAt > Date.now()) this.store.updateJob(job.id, { availableAt: new Date(state.retryAt).toISOString() });
          break;
        }
        await delay(wait, undefined, { signal });
      }
    }
    throw new ProviderError("waiting", completedMeasurement(this.store.job(job.id))
      ? "Your answers are saved. Resume later to collect SurfacedBy recommendations."
      : "SurfacedBy is still processing. Resume later to collect results.");
  }

  private async readConsoleCheckStatus(scanId: string, domainId: string, signal: AbortSignal) {
    let retryAt = 0;
    const { data } = await this.providers.console('/scans/' + scanId, undefined, undefined, signal, undefined, time => { retryAt = time; });
    const parsed = consoleCheckStatus.safeParse(data);
    if (!parsed.success || parsed.data.id !== scanId || parsed.data.domain_id !== domainId)
      throw new ProviderError('invalid_response', 'SurfacedBy did not confirm this status belongs to your check and website. Saved results were kept.');
    return { ...parsed.data, retryAt };
  }

  /** A check may finish between stopping the local worker and asking Console to cancel. */
  private async recoverCompletedConsoleScan(job: Job, scanId: string, chargedCredits: number) {
    try {
      const snapshot = this.store.step(job.id, 'project');
      const project = snapshot?.body ? JSON.parse(snapshot.body) as Project : this.store.project(job.projectId);
      const domain = boundConsoleDomain(JSON.parse(this.store.step(job.id, 'console-domain')?.body ?? 'null'), project.domain);
      const signal = AbortSignal.timeout(20000);
      const state = await this.readConsoleCheckStatus(scanId, domain.id, signal);
      if (state.status !== 'completed') return false;
      const originalCharge = creditsUsd(chargedCredits, this.consoleScanCreditUnit(job));
      const { result } = await this.collectConsoleMeasurement(job, project, scanId, state, signal);
      this.store.updateJob(job.id, { error: null, spentUsd: originalCharge, requestedAnswers: result.metrics.requested, result, prepareRecommendations: true,
        progress: 'SurfacedBy finished collecting before cancellation. Your answers and the original charge are saved.' });
      return true;
    } catch {
      return false;
    }
  }

  private async collectConsoleMeasurement(job: Job, project: Project, scanId: string, state: z.infer<typeof consoleCheckStatus>, signal: AbortSignal) {
    const completedAt = z.string().datetime({ offset: true }).safeParse(state.completed_at);
    const collectionCompletedAt = completedAt.success ? new Date(completedAt.data).toISOString() : new Date().toISOString();
    const previous = this.store.step(job.id, 'console-evidence');
    // Before answers had a separate checkpoint, this step saved the answers and findings together.
    const answers: ConsoleAnswerCheckpoint = previous?.state === 'done'
      ? { observations: JSON.parse(previous.body!).observations, observationIds: [] }
      : await this.saveConsoleAnswers(job, project, scanId, collectionCompletedAt, signal);
    const requested = state.answers_total;
    if (typeof requested !== 'number' || !Number.isSafeInteger(requested) || requested < 1 || requested < answers.observations)
      throw new ProviderError('invalid_response', 'The collected answers are saved, but the API returned an inconsistent check total. Review this check before comparing results.');
    const saved = portableJobResult(this.store.job(job.id));
    if (saved?.collectionCompletedAt) {
      if (saved.metrics?.requested !== requested)
        throw new ProviderError('invalid_response', 'The answer count changed after collection. Your saved check is unchanged. Resume to verify the report.');
      return { result: saved, answers, checkpointed: true };
    }
    const observations = this.store.observations(project.id, job.id);
    const consoleScore = typeof state.visibility_score === 'number' && Number.isFinite(state.visibility_score) ? state.visibility_score : null;
    const reportedPrompts = answers.reportedPrompts?.length === requested ? answers.reportedPrompts : undefined;
    const result = { metrics: summarize(observations, requested), consoleScore,
      ...(reportedPrompts && { reportedPrompts }),
      comparisonKey: comparisonKey(reportedPrompts ? { ...project, prompts: [...reportedPrompts].sort() } : project, job, observations), collectionCompletedAt };
    return { result, answers, checkpointed: false };
  }

  /** Save settled answers before asking whether the separate recommendation pass has finished. */
  private async saveConsoleAnswers(job: Job, project: Project, scanId: string, completedAt: string, signal: AbortSignal): Promise<ConsoleAnswerCheckpoint> {
    const saved = this.store.step(job.id, "console-answers");
    if (saved?.state === "done") return JSON.parse(saved.body!);
    const evidence = await this.consolePages("/scans/" + scanId + "/observations", signal);
    signal.throwIfAborted();
    const ids = new Set<string>();
    for (const row of evidence) {
      verifyConsoleScan(row, scanId);
      if (typeof row.id !== 'string' || !row.id.trim() || ids.has(row.id))
        throw new ProviderError('invalid_response', 'SurfacedBy returned duplicate or incomplete answer identifiers. Resume to reread this check.');
      ids.add(row.id);
    }
    return this.store.db.transaction(() => {
      const observationIds: [string, string][] = [];
      for (const row of evidence) {
        if (row.status === "missing_observation") continue;
        if (typeof row.answer_text !== 'string' || !row.answer_text.trim() ||
            typeof row.prompt !== 'string' || !row.prompt.trim() || typeof row.platform !== 'string' || !row.platform.trim())
          throw new ProviderError('invalid_response', 'SurfacedBy returned an answer without its question, engine or text. Resume to reread this check.');
        const captured = z.string().datetime({ offset: true }).safeParse(row.captured_at);
        const citations = safeCitations(Array.isArray(row.citations) ? row.citations : []);
        const locale = row.locale ?? project.locale;
        const local = presence({ ...project, locale }, row.answer_text, citations.map(source => source.url));
        // A nullable Console assessment is distinct from its explicit "missing"
        // verdict. Only the former needs a local reading of the saved evidence.
        const assessed = row.presence == null ? local : {
          mentioned: ["cited", "named"].includes(row.presence),
          cited: row.presence === "cited",
          namedInAnswer: local.namedInAnswer,
          ...(local.explicitRecommendation !== undefined && { explicitRecommendation: local.explicitRecommendation }),
          ...(local.otherChoices && { otherChoices: local.otherChoices }),
        };
        const answer: Observation = {
          id: randomUUID(),
          projectId: project.id,
          jobId: job.id,
          prompt: row.prompt,
          provider: "console",
          platform: row.platform,
          model: row.model ?? "not-disclosed",
          locale,
          observedAt: row.observed_at ?? completedAt,
          ...(captured.success && { capturedAt: captured.data }),
          ...(typeof row.cached === 'boolean' && { cached: row.cached }),
          ...(typeof row.country === 'string' && /^[a-z]{2}$/i.test(row.country) && { country: row.country.toUpperCase() }),
          answer: row.answer_text,
          citations,
          retrievedSources: otherSearchLinks(row.retrieved_sources, citations),
          ...(typeof row.web_search_used === 'boolean' ? { webSearchConfirmed: row.web_search_used } : {}),
          ...(Array.isArray(row.search_queries) ? { searchQueries: row.search_queries.flatMap((query: unknown) =>
            typeof query === 'string' && query.trim() ? [query.trim()] : []) } : {}),
          surface: ["api", "consumer_interface"].includes(row.surface) ? row.surface : "unknown",
          ...assessed,
          costUsd: null,
        };
        this.store.put("observation", project.id, job.id, answer);
        observationIds.push([row.id, answer.id]);
      }
      const saved: ConsoleAnswerCheckpoint = { observations: evidence.length, observationIds };
      if (evidence.every(row => typeof row.prompt === 'string' && row.prompt.trim()))
        saved.reportedPrompts = evidence.map(row => row.prompt);
      this.store.setStep(job.id, "console-answers", "done", saved);
      return saved;
    })();
  }

  private async saveConsoleFindings(job: Job, project: Project, domainId: string, scanId: string, answers: ConsoleAnswerCheckpoint, signal: AbortSignal) {
    const saved = this.store.step(job.id, "console-evidence");
    if (saved?.state === "done")
      return (JSON.parse(saved.body!).findings as number | undefined) ?? this.store.artifacts(project.id, "finding", job.id).length;
    const observationIds = new Map(answers.observationIds);
    const read = (kind: 'diagnoses' | 'opportunities') =>
      this.consolePages("/domains/" + domainId + "/insights/" + kind + "?scan_id=" + scanId, signal);
    const findings = [
      ...projectFindings(job, scanId, 'diagnosis', await read('diagnoses'), observationIds),
      ...projectFindings(job, scanId, 'opportunity', await read('opportunities'), observationIds),
    ];
    signal.throwIfAborted();
    this.store.db.transaction(() => {
      for (const row of findings) this.store.put("finding", project.id, job.id, row);
      this.store.setStep(job.id, "console-evidence", "done", { observations: answers.observations, findings: findings.length });
    })();
    return findings.length;
  }
  private consoleScanCreditUnit(job: Job) {
    const price = this.store.step(job.id, 'console-scan-credit-usd');
    if (price?.state === 'done') return creditUnitUsd(JSON.parse(price.body!));
    // Earlier installed versions submitted full checks under the fixed 2026-09-30 valuation.
    // Only an existing submission can use that historical rate during recovery or cancellation.
    if (this.store.step(job.id, 'console-scan')) return 0.1;
    throw new ProviderError('estimate', 'The price for this check is missing. Nothing was submitted.');
  }
  async findConsoleDomain(hostname: string, signal: AbortSignal) {
    const list = consoleDomainBinding.array().safeParse(await this.consolePages('/domains', signal));
    if (!list.success) throw new ProviderError('invalid_response', 'SurfacedBy returned an incomplete website list.');
    return list.data.find(row => row.domain === hostname);
  }

  async consoleDomain(job: Job, hostname: string, signal: AbortSignal) {
    const saved = await this.once(job, 'console-domain', async () => {
      const existing = await this.findConsoleDomain(hostname, signal);
      if (existing) return existing;
      try {
        const created = await this.providers.console('/domains', { domain: hostname }, job.id + ':domain', signal);
        return boundConsoleDomain(created.data, hostname);
      } catch (error) {
        // Another client may register the website between our list and create calls.
        if (error instanceof ProviderError && error.httpStatus === 409 && error.remoteCode === 'domain_already_tracked') {
          const winner = await this.findConsoleDomain(hostname, signal);
          if (winner) return winner;
        }
        throw error;
      }
    });
    return boundConsoleDomain(saved, hostname);
  }

  async consolePages(path: string, signal: AbortSignal) {
    const rows: any[] = [];
    let cursor: string | undefined;
    const seen = new Set<string>();
    do {
      signal.throwIfAborted();
      const result = await this.providers.console(
        path +
          (cursor
            ? (path.includes("?") ? "&" : "?") +
              "cursor=" +
              encodeURIComponent(cursor)
            : ""),
        undefined,
        undefined,
        signal,
      );
      const next = result?.meta?.next_cursor;
      if (!Array.isArray(result?.data) || (next != null && (typeof next !== 'string' || !next.trim())) ||
          (result.meta?.has_more !== undefined && result.meta.has_more !== Boolean(next)))
        throw new ProviderError("invalid_response", "SurfacedBy returned an incomplete list. Try again shortly.");
      rows.push(...result.data);
      cursor = next;
      if (cursor && seen.has(cursor))
        throw new ProviderError(
          "pagination",
          "SurfacedBy returned an incomplete list. Try again shortly.",
        );
      if (cursor) seen.add(cursor);
    } while (cursor);
    return rows;
  }
  async consoleJob(job: Job, project: Project, signal: AbortSignal) {
    return consoleContent(this, job, project, signal);
  }
}
