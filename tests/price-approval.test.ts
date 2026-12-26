import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { jobInput, projectInput } from "../server/contracts.js";
import type { Providers } from "../server/providers.js";
import { Scheduler } from "../server/scheduler.js";
import { Store } from "../server/storage.js";
import { Runner } from "../server/workflows.js";

const setting = "measurementRequestEstimateUsd";
const prompts = ["Where can I find examples?", "Which example is useful?"];

function fixture(t: TestContext, charge: (index: number, store: Store) => number | null) {
  const dir = mkdtempSync(join(tmpdir(), "opengeo-price-"));
  let store = new Store(dir);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const project = store.createProject(projectInput.parse({ domain: "example.com", brand: "Example", prompts }));
  const input = jobInput.parse({ projectId: project.id, provider: "dataforseo", kind: "measure", maxCostUsd: 1 });
  const asked: string[] = [];
  const providers = {
    models: async () => [{ id: "fixture" }],
    measure: async (_platform: string, model: string, question: string) => {
      asked.push(question);
      return { text: "Example provides examples.", citations: [], model, costUsd: charge(asked.length, store) };
    },
  } as unknown as Providers;
  return {
    input, asked, get store() { return store; },
    runner: () => new Runner(store, providers),
    restart() { store.close(); store = new Store(dir); },
  };
}

test("a price cut while a request is in flight cannot expand this check, including on retry", async t => {
  const f = fixture(t, (index, store) => {
    if (index === 1) store.set(setting, 0.1);
    return 0.7;
  });
  f.store.set(setting, 0.8);
  const job = f.store.enqueue(f.input, "manual-price");
  const runner = f.runner();
  await runner.tick();
  assert.equal(f.store.job(job.id).error, "budget");
  assert.equal(f.store.job(job.id).spentUsd, 0.7);
  assert.deepEqual(f.asked, [prompts[0]]);
  assert.equal(f.store.enqueue(f.input, "manual-price").id, job.id);
  runner.resume(job.id, true);
  await runner.tick();
  assert.equal(f.store.job(job.id).error, "budget");
  assert.deepEqual(f.asked, [prompts[0]]);
  runner.resume(job.id, true, 1.5);
  await runner.tick();
  assert.deepEqual(f.asked, prompts);
  assert.equal(f.store.job(job.id).spentUsd, 1.4);
  assert.equal(f.store.job(job.id).status, "completed");
});

test("a higher live estimate applies before every request and a missing setting stops the check", async t => {
  const f = fixture(t, (_, store) => { store.set(setting, 0.9); return 0.2; });
  f.store.set(setting, 0.2);
  const job = f.store.enqueue(f.input, "higher-price");
  const runner = f.runner();
  await runner.tick();
  assert.equal(f.store.job(job.id).error, "budget");
  f.store.set(setting, 0);
  runner.resume(job.id, true);
  await runner.tick();
  assert.equal(f.store.job(job.id).error, "estimate");
  assert.equal(f.store.job(job.id).status, "paused");
  assert.deepEqual(f.asked, [prompts[0]]);
});

test("a queued check saved without a price requires a deliberate resume after configuration", async t => {
  const f = fixture(t, () => 0.1);
  const job = f.store.enqueue(f.input, "missing-price");
  f.store.set(setting, 0.25);
  f.restart();
  const runner = f.runner();
  await runner.tick();
  assert.equal(f.store.job(job.id).error, "estimate");
  assert.deepEqual(f.asked, []);
  runner.resume(job.id, true);
  f.store.set(setting, 0.01);
  assert.equal(f.store.approvedMeasurementEstimate(job.id), 0.25);
  await runner.tick();
  assert.equal(f.store.job(job.id).status, "completed");
  assert.deepEqual(f.asked, prompts);
});

test("a scheduled price survives replay, removal and restart without inventing provider charges", async t => {
  const f = fixture(t, () => null);
  const scheduler = new Scheduler(f.store);
  const config = { job: f.input, frequency: "daily", timezone: "UTC", hour: 9, monthlyBudgetUsd: 1 };
  f.store.set(setting, 0.8);
  const schedule = scheduler.add(config, "schedule-price");
  f.store.set(setting, 0.1);
  assert.equal(scheduler.add(config, "schedule-price").id, schedule.id);
  scheduler.tick(new Date(schedule.nextAt));
  const [job] = f.store.jobs();
  scheduler.remove(schedule.id);
  f.restart();
  const runner = f.runner();
  await runner.tick();
  assert.equal(f.store.job(job.id).error, "budget");
  assert.equal(f.store.job(job.id).spentUsd, 0.8);
  assert.equal(f.store.job(job.id).costBasis, "includes_estimates");
  assert.equal(f.store.observations(job.projectId, job.id)[0].costUsd, null);
  assert.throws(() => runner.resume(job.id, true, 1.6), /monthly schedule budget/);
  assert.deepEqual(f.asked, [prompts[0]]);
});

test("an upgrade pins pending legacy jobs and schedules before a later Settings edit", async t => {
  const f = fixture(t, () => 0.7);
  const job = f.store.enqueue(f.input, "legacy-price");
  const schedule = new Scheduler(f.store).add({ job: f.input, frequency: "daily", timezone: "UTC", hour: 9, monthlyBudgetUsd: 1 });
  f.store.db.prepare("DELETE FROM steps WHERE job_id = ? AND step = 'dataforseo-estimate'").run(job.id);
  f.store.set("schedules", [{ ...schedule, measurementEstimateUsd: undefined }]);
  f.store.set(setting, 0.8);
  f.restart();
  const scheduler = new Scheduler(f.store);
  f.store.set(setting, 0.1);
  const runner = f.runner();
  await runner.tick();
  assert.equal(f.store.job(job.id).error, "budget");
  await runner.cancel(job.id);
  scheduler.tick(new Date(schedule.nextAt));
  const [next] = f.store.jobs();
  assert.notEqual(next.id, job.id);
  await runner.tick();
  assert.equal(f.store.job(next.id).error, "budget");
  assert.deepEqual(f.asked, [prompts[0], prompts[0]]);
});
