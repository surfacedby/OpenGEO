import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../server/storage.js';
import { createApp } from '../server/app.js';
import { Vault } from '../server/vault.js';
import { Connections } from '../server/oauth.js';
import { Providers } from '../server/providers.js';
import { Runner } from '../server/workflows.js';
import { Scheduler } from '../server/scheduler.js';
import { z } from 'zod';
import { consoleManaged, managedJob } from '../server/console-managed.js';
import { jobInput, projectInput } from '../server/contracts.js';
import { exportProject } from '../server/export.js';
import { importProject } from '../server/import.js';
import { editPlan, type EditPlan } from '../server/page-edits.js';

function open(directory: string) {
  const store = new Store(directory);
  const vault = new Vault(directory, { encrypt: text => Buffer.from(text), decrypt: bytes => bytes.toString() });
  vault.set('console', { key: 'synthetic-console-key' });
  const connections = new Connections(store, vault);
  const runner = new Runner(store, new Providers(vault, connections));
  return { store, vault, runner, close: async () => { await runner.stop(); connections.close(); store.close(); } };
}

test('account changes stop queued and recurring work, including an account changed during review', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'opengeo-run-approval-'));
  const { store, runner, vault, close } = open(directory);
  const original = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = async () => { requests++; throw new Error('No provider requests expected'); };
  try {
    const project = store.createProject(projectInput.parse({ domain: 'example.com', brand: 'Example', prompts: ['Compare two plans?'] }));
    const input = jobInput.parse({ projectId: project.id, provider: 'console', kind: 'measure', maxCostUsd: .5 });
    const scheduler = new Scheduler(store);
    const recurring = scheduler.add({ job: input, frequency: 'daily', hour: 5, timezone: 'UTC', monthlyBudgetUsd: 10 });
    const job = store.enqueue(input, randomUUID());
    const first = vault.connectionId('console');
    vault.set('console', { key: 'synthetic-second' });
    await runner.tick();
    assert.equal(store.job(job.id).error, 'connection_changed');
    assert.equal(requests, 0);
    const changed = runner.resumePreview(job.id);
    assert.ok(changed.connectionChange);
    assert.throws(() => runner.resume(job.id, true), /connection changed/);
    vault.set('console', { key: 'synthetic-third' });
    assert.throws(() => runner.resume(job.id, true, undefined, changed.connectionChange!), /connection changed/);
    assert.equal(JSON.parse(store.step(job.id, 'connection')!.body!), first);
    const current = runner.resumePreview(job.id);
    assert.ok(current.connectionChange);
    assert.throws(() => runner.resume(job.id, false, undefined, current.connectionChange!), /connection changed/);
    runner.resume(job.id, true, undefined, current.connectionChange);
    assert.equal(JSON.parse(store.step(job.id, 'connection')!.body!), vault.connectionId('console'));
    assert.equal(store.job(job.id).status, 'queued');
    await runner.cancel(job.id);
    scheduler.tick(new Date(recurring.nextAt));
    assert.match(scheduler.list()[0].lastError!, /connection changed/);
    assert.deepEqual(store.readyJobs(), []);
    const backup = JSON.stringify(exportProject(store, project.id));
    assert.ok(!backup.includes(current.connectionChange) && !backup.includes('synthetic-third'));
    assert.equal(requests, 0);
  } finally {
    globalThis.fetch = original;
    await close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('upgrading binds an older schedule before its first occurrence, even if the key is changed immediately', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'opengeo-upgrade-schedules-'));
  const { store, vault, close } = open(directory);
  try {
    const project = store.createProject(projectInput.parse({ domain: 'example.com', brand: 'Example', prompts: ['Which plan?'] }));
    const current = new Scheduler(store).add({ job: { projectId: project.id, kind: 'measure', provider: 'console', maxCostUsd: 1 },
      frequency: 'daily', hour: 5, timezone: 'UTC', monthlyBudgetUsd: 10 });
    const { connectionId, ...legacy } = current;
    assert.ok(connectionId);
    store.set('schedules', [legacy]);
    const scheduler = new Scheduler(store);
    assert.equal(scheduler.list()[0].connectionId, connectionId);
    assert.equal(scheduler.listWithHistory()[0].connectionIssue, undefined);
    vault.set('console', { key: 'replacement' });
    const hold = scheduler.listWithHistory()[0].connectionIssue;
    assert.match(hold!, /Remove this schedule/);
    assert.equal(scheduler.list()[0].lastMissed, undefined);
    vault.set('console', { key: 'synthetic-console-key' });
    assert.notEqual(vault.connectionId('console'), connectionId);
    assert.equal(scheduler.listWithHistory()[0].connectionIssue, hold);
    scheduler.tick(new Date(legacy.nextAt));
    assert.equal(scheduler.list()[0].lastError, hold);
    assert.match(scheduler.list()[0].lastError!, /connection changed/);
    assert.deepEqual(store.jobs(), []);
    assert.equal(new Scheduler(store).list()[0].connectionId, connectionId);
  } finally {
    await close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('retries match the original request after a budget change and reject dropped options', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'opengeo-approval-replay-'));
  const { store, runner, close } = open(directory);
  try {
    const project = store.createProject(projectInput.parse({ domain: 'example.com', brand: 'Example', prompts: ['How much?'] }));
    const approval = jobInput.parse({ kind: 'measure', projectId: project.id, provider: 'console', maxCostUsd: 1, discoverCompetitors: true });
    const key = randomUUID(), first = store.enqueue(approval, key);
    store.updateJob(first.id, { status: 'paused', error: 'budget' });
    runner.resume(first.id, true, 2);
    const retry = store.enqueue(approval, key);
    assert.equal(retry.id, first.id);
    assert.equal(retry.maxCostUsd, 2);
    const { discoverCompetitors, ...incomplete } = approval;
    assert.equal(discoverCompetitors, true);
    assert.throws(() => store.enqueue(incomplete, key), /already used/);
    assert.throws(() => store.enqueue({ ...approval, maxCostUsd: 2 }, key), /already used/);
    assert.equal(store.jobs().length, 1);
  } finally {
    await close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('a scheduled occurrence freezes the current topic at enqueue and preserves ready order around a deferred crawl', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'opengeo-schedule-snapshot-'));
  const { store, close } = open(directory);
  try {
    const topic = { id: randomUUID(), name: 'Pricing', prompts: ['Which plan?'], createdAt: new Date().toISOString() };
    const project = store.createProject(projectInput.parse({ domain: 'example.com', brand: 'Example', topics: [topic] }));
    const scheduled = new Scheduler(store);
    const recurring = scheduled.add({ job: { projectId: project.id, kind: 'recheck', topicId: topic.id, provider: 'console', maxCostUsd: 1 },
      frequency: 'daily', hour: 5, timezone: 'UTC', monthlyBudgetUsd: 10 });
    const background = store.enqueue(jobInput.parse({ kind: 'audit', projectId: project.id, background: true }), randomUUID());
    const later = Date.now() + 60000;
    store.updateJob(background.id, { availableAt: new Date(later).toISOString() });
    store.updateProject(project.id, { ...project, topics: [{ ...project.topics[0], prompts: ['Which plan supports teams?'] }] });
    scheduled.tick(new Date(recurring.nextAt));
    const [run] = store.readyJobs();
    assert.equal(run.topicId, topic.id);
    store.updateProject(project.id, { ...project, topics: [], locale: 'de-DE' });
    const saved = JSON.parse(store.step(run.id, 'project')!.body!);
    assert.deepEqual(saved.prompts, ['Which plan supports teams?']);
    assert.equal(saved.locale, project.locale);
    assert.deepEqual(store.readyJobs(later).map(item => item.id), [run.id, background.id]);
    store.updateJob(run.id, { status: 'completed' });
    assert.deepEqual(store.readyJobs(later).map(item => item.id), [background.id]);
  } finally {
    await close();
    rmSync(directory, { recursive: true, force: true });
  }
});

const json = (data: unknown, next_cursor: string | null = null, has_more = !!next_cursor) =>
  Response.json({ data, meta: { request_id: randomUUID(), has_more, next_cursor } });

test('expiry ends cancellation only for a confirmed result expiry after the final receipt', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'opengeo-expired-ask-'));
  const { store, runner, close } = open(directory);
  const project = store.createProject(projectInput.parse({ domain: 'example.com', brand: 'Example' }));
  const askId = randomUUID(), question = 'Which plan?';
  const job = store.enqueue(jobInput.parse({ projectId: project.id, provider: 'console', kind: 'ask',
    question, askId, maxCostUsd: .5 }), randomUUID());
  const remote = { id: randomUUID(), status: 'running', approved_credits: 4, estimated_credits: 4, receipt: null, cancel_requested: false };
  const receipt = { status: 'cancelled', charged_credits: 1, refunded_credits: 3 };
  store.setStep(job.id, 'console-measurement-job', 'done', remote);
  store.setStep(job.id, 'console-measurement-estimate', 'done', { id: randomUUID(), domain_id: randomUUID(),
    operation: 'measurement', expires_at: new Date().toISOString(), estimated_credits: 4, estimated_usd: '0.40' });
  store.setStep(job.id, 'console-measurement-input', 'done', { questions: [{ id: randomUUID(), question }],
    platform: 'chatgpt', locale: project.locale, country: 'US' });
  store.updateJob(job.id, { status: 'paused', error: 'waiting', costBasis: 'includes_estimates', spentUsd: .4 });
  const original = globalThis.fetch;
  const requests: string[] = [];
  const cancel = '/jobs/' + remote.id + '/cancel', results = '/measurement/jobs/' + remote.id + '/results';
  const gone = (slug: string) => Response.json({ type: 'https://docs.surfacedby.com/v1/api/errors#' + slug }, { status: 410 });
  globalThis.fetch = async (url, init) => {
    const path = new URL(String(url)).pathname.replace('/api/v1/console', '');
    requests.push(init?.method + ' ' + path);
    if (path === cancel) return requests.length === 1 ? gone('retention_expired') :
      json({ ...remote, status: 'cancelled', cancel_requested: true, receipt });
    if (path === results) return gone(requests.length === 3 ? 'not_found' : 'retention_expired');
    throw new Error('Unexpected request ' + path);
  };
  try {
    const unresolved = await runner.cancel(job.id);
    assert.equal(unresolved.error, 'cancel_remote');
    assert.equal(unresolved.spentUsd, .4);
    assert.equal(unresolved.costBasis, 'includes_estimates');
    const settling = await runner.cancel(job.id);
    assert.equal(settling.error, 'cancel_remote');
    assert.equal(settling.spentUsd, .1);
    const expired = await runner.cancel(job.id);
    assert.equal(expired.status, 'cancelled');
    assert.equal(expired.error, 'retention_expired');
    assert.match(expired.progress, /no longer stores this result/);
    assert.equal(expired.spentUsd, .1);
    assert.equal(expired.costBasis, 'reported');
    assert.deepEqual(JSON.parse(store.step(job.id, 'console-measurement-job')!.body!).receipt, receipt);
    assert.equal(store.step(job.id, 'console-measurement-result'), undefined);
    assert.deepEqual(store.answers(project.id, job.id, 'ask-answer'), []);
    assert.deepEqual(await runner.cancel(job.id), expired);
    await runner.tick();
    assert.deepEqual(requests, ['POST ' + cancel, 'POST ' + cancel, 'GET ' + results, 'GET ' + results]);
  } finally {
    globalThis.fetch = original;
    await close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('full checks use local evidence only for unassessed answers and never fill in a missing observation', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'opengeo-null-presence-'));
  const { store, runner, close } = open(directory);
  const domain = { id: randomUUID(), domain: 'northloom.example' }, scan = randomUUID();
  const cases = [
    { prompt: 'Null verdict?', presence: null, answer_text: 'I recommend Northloom.', citations: [] },
    { prompt: 'No verdict?', answer_text: 'Read this page.', citations: [{ url: 'https://northloom.example/prices' }] },
    { prompt: 'Marked missing?', presence: 'missing', answer_text: 'Northloom offers a plan.', citations: [] },
    { prompt: 'Considered?', presence: 'considered', answer_text: 'Read this page.', citations: [{ url: 'https://northloom.example/prices' }] },
    { prompt: 'Marked named?', presence: 'named', answer_text: 'Read this page.', citations: [] },
    { prompt: 'Marked cited?', presence: 'cited', answer_text: 'Read this page.', citations: [] },
    { prompt: 'No answer?', status: 'missing_observation', presence: null, answer_text: null, citations: [] },
  ];
  const project = store.createProject(projectInput.parse({ domain: domain.domain, brand: 'Northloom', prompts: cases.map(c => c.prompt) }));
  const job = store.enqueue(jobInput.parse({ projectId: project.id, provider: 'console', kind: 'measure', maxCostUsd: 1 }), randomUUID());
  store.setStep(job.id, 'console-domain', 'done', domain);
  store.setStep(job.id, 'console-scan', 'done', { scan_id: scan, credits_charged: 3 });
  store.setStep(job.id, 'console-scan-credit-usd', 'done', .1);
  const original = globalThis.fetch;
  const methods: string[] = [];
  globalThis.fetch = async (url, init) => {
    const path = new URL(String(url)).pathname.replace('/api/v1/console', '');
    methods.push(init?.method ?? 'GET');
    if (path === '/scans/' + scan) return json({ id: scan, domain_id: domain.id, status: 'completed', answers_total: cases.length,
      report: { analysis: { scan_id: scan, measurement_status: 'completed', analysis_status: 'available' } } });
    if (path === '/scans/' + scan + '/observations')
      return json(cases.map(row => ({ id: randomUUID(), scan_id: scan, status: 'collected', platform: 'chatgpt', ...row })));
    if (path.includes('/insights/')) return json([]);
    throw new Error('Unexpected request ' + path);
  };
  try {
    await runner.tick();
    const saved = store.job(job.id);
    assert.equal(saved.status, 'completed', saved.progress);
    assert.equal(saved.spentUsd, .3);
    assert.deepEqual(methods, ['GET', 'GET', 'GET', 'GET']);
    for (const projectId of [project.id, importProject(store, exportProject(store, project.id)).project.id]) {
      const rows = store.observations(projectId).reverse();
      assert.deepEqual(rows.map(row => [row.prompt, row.mentioned, row.cited]), [
        ['Null verdict?', true, false], ['No verdict?', true, true],
        ['Marked missing?', false, false], ['Considered?', false, false],
        ['Marked named?', true, false], ['Marked cited?', true, true],
      ]);
      assert.equal(rows[0].explicitRecommendation, true);
      assert.equal(rows[2].namedInAnswer, true);
      assert.equal((store.jobs(projectId)[0].result as { metrics: { missing: number } }).metrics.missing, 1);
    }
  } finally {
    globalThis.fetch = original;
    await close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('startup reads receipts before answer bodies and still checkpoints a collection interrupted after its last answer', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'opengeo-receipt-startup-'));
  class TracedStore extends Store {
    answerReads: string[] = [];
    override step(jobId: string, name: string) {
      if (name.startsWith('measure:')) this.answerReads.push(jobId);
      return super.step(jobId, name);
    }
  }
  const store = new TracedStore(directory);
  const vault = new Vault(directory, { encrypt: text => Buffer.from(text), decrypt: bytes => bytes.toString() });
  const connections = new Connections(store, vault);
  const providers = new Providers(vault, connections);
  try {
    const project = store.createProject(projectInput.parse({ domain: 'example.com', brand: 'Example', prompts: ['Which plan?'] }));
    const collect = (provider: 'chatgpt' | 'openrouter') => {
      const job = store.enqueue(jobInput.parse({ projectId: project.id, kind: 'measure', provider }), randomUUID());
      const answer = { id: randomUUID(), jobId: job.id, projectId: project.id, prompt: project.prompts[0], provider,
        platform: job.platform, locale: project.locale, model: 'fixture', observedAt: new Date().toISOString(),
        answer: 'Example', citations: [], mentioned: true, cited: false, costUsd: 0, surface: 'api' };
      store.put('observation', project.id, job.id, answer);
      store.setStep(job.id, 'measure:0', 'done', answer);
      return job;
    };
    const runner = new Runner(store, providers);
    const settled = collect('chatgpt');
    const receipt = runner.checkpointApiMeasurement(settled, project);
    store.updateJob(settled.id, { status: 'completed' });
    const interrupted = collect('openrouter');
    store.updateJob(interrupted.id, { status: 'paused', error: 'interrupted' });
    await runner.stop();
    store.answerReads.length = 0;
    const restarted = new Runner(store, providers);
    assert.deepEqual(store.answerReads, [interrupted.id]);
    assert.deepEqual(store.job(settled.id).result, receipt);
    assert.equal(store.step(interrupted.id, 'measurement-result')?.state, 'done');
    assert.equal(store.observations(project.id, interrupted.id).length, 1);
    await restarted.stop();
  } finally {
    connections.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('a cancellation keeps the same Console connection from the initial request through final result collection', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'opengeo-lock-'));
  const store = new Store(directory);
  const vault = new Vault(directory, { encrypt: text => Buffer.from(text), decrypt: bytes => bytes.toString() });
  vault.set('console', { key: 'synthetic-original' });
  const { app, runner, token } = await createApp(store, vault);
  const headers = { authorization: 'Bearer ' + token };
  const replace = async () => app.inject({ method: 'PUT', url: '/api/providers', headers,
    payload: { provider: 'console', key: 'synthetic-replacement' } });
  const original = globalThis.fetch;
  const question = { id: randomUUID(), question: 'Who offers which features?' };
  const project = store.createProject(projectInput.parse({ domain: 'example.com', brand: 'Example', prompts: [question.question] }));
  const input = jobInput.parse({ kind: 'measure', provider: 'console', projectId: project.id, maxCostUsd: .5 });
  const job = store.enqueue(input, randomUUID());
  const remote = { id: randomUUID(), status: 'running', approved_credits: 3, estimated_credits: 3, receipt: null, cancel_requested: false };
  const cancelled = { ...remote, status: 'cancelled', cancel_requested: true,
    receipt: { status: 'cancelled', charged_credits: 1, refunded_credits: 2 } };
  const request = { questions: [question], platform: 'chatgpt', locale: project.locale, country: 'US' };
  store.setStep(job.id, 'console-measurement-input', 'done', request);
  store.setStep(job.id, 'console-measurement-estimate', 'done', { id: randomUUID(), domain_id: randomUUID(), operation: 'measurement',
    estimated_credits: 3, estimated_usd: '0.30', expires_at: new Date().toISOString() });
  store.setStep(job.id, 'console-measurement-job', 'done', remote);
  store.updateJob(job.id, { status: 'paused', error: 'waiting' });
  let start!: () => void, release!: () => void, validate!: () => void, finishValidation!: () => void;
  const cancelStarted = new Promise<void>(resolve => { start = resolve; });
  const allowCancel = new Promise<void>(resolve => { release = resolve; });
  const validating = new Promise<void>(resolve => { validate = resolve; });
  const allowValidation = new Promise<void>(resolve => { finishValidation = resolve; });
  const requests: string[] = [];
  globalThis.fetch = async (url, init) => {
    const path = new URL(String(url)).pathname.replace('/api/v1/console', '');
    requests.push(path);
    if (path === '/capabilities') {
      validate();
      await allowValidation;
      return json({});
    }
    assert.equal(new Headers(init?.headers).get('X-API-Key'), 'synthetic-original');
    if (path === '/jobs/' + remote.id + '/cancel') {
      start();
      await allowCancel;
      return json(cancelled);
    }
    if (path === '/measurement/jobs/' + remote.id + '/results') return json({ job: cancelled,
      profile: 'selected_questions', requested_answers: 1, locale: project.locale, platform: request.platform, observations: [] });
    throw new Error('Unexpected request ' + path);
  };
  try {
    const earlier = replace();
    await validating;
    const stopping = runner.cancel(job.id);
    await cancelStarted;
    assert.equal(store.job(job.id).status, 'cancelled');
    assert.equal(runner.isWorking(job.id), true);
    finishValidation();
    for (const response of [await earlier, await replace(), await app.inject({ method: 'DELETE', url: '/api/providers/console', headers })]) {
      assert.equal(response.statusCode, 409);
      assert.equal(response.json().code, 'busy');
    }
    assert.throws(() => store.enqueue(input, randomUUID()), /already in progress/);
    await runner.cancel(job.id);
    release();
    const after = await stopping;
    assert.equal(after.error, null);
    assert.equal(after.spentUsd, .1);
    assert.equal(runner.isWorking(job.id), false);
    assert.deepEqual(requests, ['/capabilities', '/jobs/' + remote.id + '/cancel', '/measurement/jobs/' + remote.id + '/results']);
    assert.equal((await replace()).statusCode, 200);
    assert.equal(vault.get('console')?.key, 'synthetic-replacement');
  } finally {
    finishValidation();
    release();
    globalThis.fetch = original;
    await app.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('full checks confirm capability, price and question scope before any website or billing changes', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'opengeo-console-preflight-'));
  const { store, runner, close } = open(directory);
  const original = globalThis.fetch;
  let operations = ['measurement'];
  let preview = { credits_required: 6, query_count: 1, keyword_count: 1, platform_count: 1 };
  const requests: string[] = [];
  globalThis.fetch = async (url, init) => {
    const path = new URL(String(url)).pathname.replace('/api/v1/console', '');
    requests.push(init?.method + ' ' + path);
    if (path === '/capabilities') return json({ platforms: [{ key: 'chatgpt', enabled: true }], operations, pricing: { credit_usd: .1 } });
    if (path === '/scans/preview') return json(preview);
    throw new Error('Unexpected request ' + path);
  };
  try {
    const project = store.createProject(projectInput.parse({ domain: 'example.com', brand: 'Example', prompts: ['Which plan?'] }));
    const job = store.enqueue(jobInput.parse({ projectId: project.id, kind: 'measure', provider: 'console', maxCostUsd: .5 }), randomUUID());
    await runner.tick();
    assert.equal(store.job(job.id).error, 'capability');
    assert.deepEqual(requests.splice(0), ['GET /capabilities']);
    operations = ['full_check'];
    for (const error of ['budget', 'estimate']) {
      runner.resume(job.id, false);
      await runner.tick();
      assert.equal(store.job(job.id).error, error, store.job(job.id).progress);
      assert.equal(store.job(job.id).spentUsd, 0);
      assert.deepEqual(requests.splice(0), ['GET /capabilities', 'POST /scans/preview']);
      preview = { ...preview, credits_required: 2, keyword_count: 2, query_count: 2 };
    }
  } finally {
    globalThis.fetch = original;
    await close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('subcent estimates and spending limits keep the quoted amount visible before approval', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'opengeo-subcent-'));
  const { store, runner, close } = open(directory);
  const original = globalThis.fetch;
  const domain = { id: randomUUID(), domain: 'example.com' };
  const calls: string[] = [];
  globalThis.fetch = async url => {
    const path = new URL(String(url)).pathname.replace('/api/v1/console', '');
    calls.push(path);
    if (path === '/capabilities') return json({ platforms: [], operations: ['content'], content_available: true });
    if (path === '/domains') return json([domain]);
    if (path.endsWith('/content/estimates/content')) return json({ id: randomUUID(), domain_id: domain.id, operation: 'content',
      estimated_credits: 3, estimated_usd: '0.000003', expires_at: new Date(Date.now() + 3600000).toISOString() });
    throw new Error('Unexpected request ' + path);
  };
  try {
    const project = store.createProject(projectInput.parse({ domain: domain.domain, brand: 'Example' }));
    for (const [maxCostUsd, code] of [[.000002, 'budget'], [.000004, 'approval']] as const) {
      const job = store.enqueue(jobInput.parse({ projectId: project.id, kind: 'content', topic: 'Example article', provider: 'console', maxCostUsd }), randomUUID());
      await assert.rejects(consoleManaged(runner, job, project, AbortSignal.timeout(5000), () => ({ question: job.topic }),
        z.object({ job: managedJob })), { code, message: /Estimated maximum: \$0\.000003\./ });
      if (code === 'approval') {
        store.updateJob(job.id, { status: 'paused', error: code, progress: 'Waiting for review' });
        const quote = JSON.parse(store.step(job.id, 'console-content-estimate')!.body!);
        assert.deepEqual(runner.resumePreview(job.id).estimate, { maximumUsd: .000003, expiresAt: quote.expires_at });
        store.setStep(job.id, 'console-content-estimate', 'done', { ...quote, expires_at: new Date(0).toISOString() });
        assert.throws(() => runner.resume(job.id, true), /no current estimate/);
        assert.equal(store.job(job.id).status, 'paused');
        assert.equal(store.step(job.id, 'console-content-approval'), undefined);
      }
      assert.deepEqual(calls.splice(0), ['/capabilities', '/domains', '/domains/' + domain.id + '/content/estimates/content']);
      assert.equal(store.job(job.id).spentUsd, 0);
    }
  } finally {
    globalThis.fetch = original;
    await close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('full-check declines distinguish an unaffordable price from an uncertain purchase', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'opengeo-console-refusals-'));
  const { store, runner, close } = open(directory);
  const original = globalThis.fetch;
  const domain = { id: randomUUID(), domain: 'example.com' };
  let failure = 'budget_exceeded', purchases = 0;
  globalThis.fetch = async url => {
    const path = new URL(String(url)).pathname.replace('/api/v1/console', '');
    if (path === '/capabilities') return json({ platforms: [{ key: 'chatgpt', enabled: true }], operations: ['full_check'], pricing: { credit_usd: .1 } });
    if (path === '/scans/preview') return json({ credits_required: 2, query_count: 1, keyword_count: 1, platform_count: 1 });
    if (path === '/domains') return json([domain]);
    if (path.endsWith('/brand')) return json({});
    if (path === '/scans') {
      purchases++;
      return Response.json({ type: 'https://docs.surfacedby.com/v1/api/errors#' + failure }, { status: failure === 'insufficient_credits' ? 402 : 409 });
    }
    throw new Error('Unexpected request ' + path);
  };
  try {
    const project = store.createProject(projectInput.parse({ domain: domain.domain, brand: 'Example', prompts: ['Compare the plans?'] }));
    const job = store.enqueue(jobInput.parse({ projectId: project.id, kind: 'measure', provider: 'console', maxCostUsd: .5 }), randomUUID());
    await runner.tick();
    assert.equal(store.job(job.id).error, 'budget');
    assert.equal(store.step(job.id, 'console-scan')?.state, 'rejected');
    failure = 'insufficient_credits';
    runner.resume(job.id, false, 1);
    await runner.tick();
    assert.equal(store.job(job.id).error, 'balance');
    assert.equal(store.step(job.id, 'console-scan')?.state, 'rejected');
    failure = 'legacy_submission_unconfirmed';
    runner.resume(job.id, false);
    await runner.tick();
    assert.equal(store.job(job.id).error, 'interrupted');
    assert.equal(store.step(job.id, 'console-scan')?.state, 'started');
    assert.throws(() => runner.resume(job.id, true), /submission is still unconfirmed/);
    assert.equal(store.job(job.id).spentUsd, 0);
    assert.equal(purchases, 3);
  } finally {
    globalThis.fetch = original;
    await close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('a queued check retains its scope and recovers the complete paged report after a restart without a second purchase', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'opengeo-paged-'));
  let runtime = open(directory);
  const domain = { id: randomUUID(), domain: 'example.com' }, scan = randomUUID();
  const prompts = ['How can we compare plans?', 'Can a team share a plan?'];
  const project = runtime.store.createProject(projectInput.parse({ domain: domain.domain, brand: 'Example', prompts }));
  const input = jobInput.parse({ kind: 'measure', projectId: project.id, provider: 'console', maxCostUsd: .5 });
  const job = runtime.store.enqueue(input, 'check-original');
  const answers = prompts.map(prompt => ({ id: randomUUID(), scan_id: scan, prompt, status: 'collected',
    platform: 'chatgpt', answer_text: 'I recommend FieldNest for small repair teams.', presence: 'named', citations: [] }));
  const action = { scan_id: scan, recommendation_eligible: true, steps: ['Explain the team limit.'],
    target_url: 'https://example.com/plans', action_type: 'content_update', evidence_as_of: new Date().toISOString() };
  const original = globalThis.fetch;
  const submitted: unknown[] = [];
  let writes = 0, reads = 0, broken = true;
  globalThis.fetch = (async (url, init) => {
    const address = new URL(String(url)), path = address.pathname.replace('/api/v1/console', '');
    const cursor = address.searchParams.get('cursor');
    if (init?.method !== 'GET') writes++;
    if (path === '/capabilities') return json({ platforms: [{ key: 'chatgpt', enabled: true }], pricing: { credit_usd: .1 } });
    if (path === '/domains') return json([domain]);
    if (path === '/domains/' + domain.id + '/brand') return json({});
    if (path === '/scans/preview') return json({ credits_required: 2, query_count: 2 });
    if (path === '/scans') {
      submitted.push(JSON.parse(String(init?.body)).keywords);
      return json({ scan_id: scan, domain_id: domain.id, credits_charged: 2 });
    }
    if (path === '/scans/' + scan) return json({ id: scan, domain_id: domain.id, status: 'completed', answers_total: 2,
      report: { analysis: { scan_id: scan, analysis_status: 'available', measurement_status: 'completed' },
        opportunities: [{ title: 'A preview must never count as a finding.' }] } });
    if (path === '/scans/' + scan + '/observations') {
      reads++;
      if (!cursor) return json([answers[0]], 'answer &2');
      if (cursor === 'answer &2') return json([answers[1]]);
    }
    if (address.searchParams.get('scan_id') === scan && path.endsWith('/insights/diagnoses'))
      return json([{ ...action, id: 'diagnosis', title: 'An unidentified page', target_url: null, action_type: null,
        evidence: [{ observation_id: 'not-in-this-check' }] }]);
    if (address.searchParams.get('scan_id') === scan && path.endsWith('/insights/opportunities')) {
      const index = cursor === 'part/2' ? 1 : 0;
      const row = { ...action, id: 'action-' + index, prompt: prompts[index], change: { id: 'common', lead: index === 0, prompts: 2 },
        evidence: [{ observation_id: answers[index].id }] };
      return index ? json([row], null, broken) : json([row], 'part/2');
    }
    throw new Error('Unexpected request ' + path);
  }) as typeof fetch;
  try {
    runtime.store.updateProject(project.id, { ...project, locale: 'de-DE', prompts: ['What changed?'] });
    assert.equal(runtime.store.enqueue(input, 'check-original').id, job.id);
    await runtime.runner.tick();
    const paused = runtime.store.job(job.id);
    assert.equal(paused.error, 'invalid_response', paused.progress);
    assert.equal(paused.status, 'paused');
    assert.equal(paused.spentUsd, .2);
    assert.deepEqual(submitted, [prompts]);
    const saved = runtime.store.observations(project.id, job.id);
    assert.equal(saved.length, 2);
    assert.ok(saved.every(answer => answer.locale === project.locale));
    for (const answer of saved) {
      assert.equal(answer.mentioned, true);
      assert.equal(answer.cited, false);
      assert.equal(answer.namedInAnswer, false);
      assert.equal(answer.explicitRecommendation, false);
      assert.deepEqual(answer.otherChoices, ['FieldNest']);
    }
    assert.equal(runtime.store.findings(project.id).length, 0);
    const firstWrites = writes;
    await runtime.close();
    broken = false;
    runtime = open(directory);
    runtime.runner.resume(job.id, false);
    await runtime.runner.tick();
    const { store } = runtime;
    assert.equal(store.job(job.id).status, 'completed', store.job(job.id).progress);
    assert.equal(writes, firstWrites);
    assert.equal(reads, 2);
    assert.deepEqual(store.observations(project.id, job.id), saved);
    for (const id of [project.id, importProject(store, exportProject(store, project.id)).project.id]) {
      const rows = store.findings(id);
      assert.equal(rows.length, 3);
      const diagnosis = rows.find(row => row.remoteId === 'diagnosis')!;
      assert.equal(diagnosis.targetUrl, '');
      assert.deepEqual(diagnosis.consoleEvidence, { kind: 'diagnosis', unresolvedAnswers: 1 });
      assert.throws(() => store.enqueue(jobInput.parse({ projectId: id, provider: 'console', kind: 'content',
        findingId: diagnosis.id, maxCostUsd: 1 }), randomUUID()), /no confirmed writing task/);
      for (const [index, prompt] of prompts.entries()) {
        const finding = rows.find(row => row.remoteId === 'action-' + index)!;
        assert.deepEqual(finding.consoleEvidence, { kind: 'opportunity', prompt, action: action.action_type,
          change: { id: 'common', lead: index === 0, prompts: 2 } });
        assert.equal(finding.evidenceAsOf, action.evidence_as_of);
        assert.deepEqual(finding.evidenceIds, [store.observations(id, finding.jobId).find(row => row.prompt === prompt)!.id]);
      }
    }
  } finally {
    globalThis.fetch = original;
    await runtime.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('page edits preserve the final receipt and original page through malformed results, retries and export', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'opengeo-page-edits-'));
  const { store, runner, close } = open(directory);
  const domain = { id: randomUUID(), domain: 'example.com' };
  const project = store.createProject(projectInput.parse({ domain: domain.domain, brand: 'Example' }));
  const check = store.enqueue(jobInput.parse({ projectId: project.id, kind: 'measure', provider: 'console' }), randomUUID());
  const finding = { id: randomUUID(), jobId: check.id, projectId: project.id, kind: 'console', confidence: 'inferred',
    title: 'Show plan limits', description: 'Customers compare the limits.', steps: ['Explain the team limit.'], priority: 'high',
    evidenceIds: [], status: 'open', remoteId: randomUUID(), remoteScanId: randomUUID(), targetUrl: 'https://example.com/plans',
    consoleEvidence: { kind: 'opportunity', action: 'content_update', prompt: 'How many people can share a plan?' } };
  store.put('finding', project.id, check.id, finding);
  store.updateJob(check.id, { status: 'completed' });
  const task = { projectId: project.id, kind: 'content', findingId: finding.id, provider: 'console', maxCostUsd: .5 };
  const remote = { id: randomUUID(), estimated_credits: 3, approved_credits: 3, cancel_requested: false, status: 'completed',
    receipt: { status: 'completed', charged_credits: 1, refunded_credits: 2 } };
  const plan: EditPlan = { page_url: finding.targetUrl, page_title: 'Plans', review_state: 'page_changed',
    search: { state: 'available', connected: true, ranks: true, data_through: '2026-01-01',
      queries: [{ query: 'team plan', impressions: 100, clicks: 10, position: 4.5 }], ranking_queries: ['team plan'] },
    changes: [{ id: 'limit', kind_label: 'Copy', placement: 'insert', anchor_heading: 'Team plan',
      current_text: '', proposed_text: 'Invite three people.', what: 'State the limit', reason: 'Clarify who can join',
      risk: 'experiment', risk_note: 'Check the plan terms.', evidence: [{ label: 'Question', detail: 'How many people?' }] }],
    declined: [{ change: 'Rewrite the title', reason: 'Already ranks.' }] };
  let purchases = 0, polls = 0, resultReads = 0;
  const original = globalThis.fetch;
  globalThis.fetch = (async url => {
    const path = new URL(String(url)).pathname.replace('/api/v1/console', '');
    if (path === '/capabilities') return json({ platforms: [], operations: ['content'], content_available: true });
    if (path === '/domains') return json([domain]);
    if (path.endsWith('/content/estimates/content')) return json({ id: randomUUID(), domain_id: domain.id, operation: 'content',
      estimated_credits: 3, estimated_usd: '0.30', expires_at: new Date(Date.now() + 3600000).toISOString() });
    if (path === '/content/jobs') {
      purchases++;
      return json({ ...remote, status: 'queued', receipt: null });
    }
    if (path === '/content/jobs/' + remote.id) { polls++; return json(remote); }
    if (path === '/content/jobs/' + remote.id + '/results') {
      resultReads++;
      const job = resultReads === 2 ? { ...remote, receipt: { ...remote.receipt, charged_credits: 2, refunded_credits: 1 } }
        : resultReads === 3 ? { ...remote, domain_id: randomUUID() } : remote;
      return json({ job, brief: null, draft: null, edit_plan: { ...plan, internal: 'private-fixture',
        page_url: resultReads === 1 ? 'https://example.com/wrong' : plan.page_url },
        review: { requires_human_review: true, claim_scope: 'numeric_and_absolute_statements', coverage_complete: false, issues: [] },
        sources: [{ url: finding.targetUrl, title: 'Plans' }] });
    }
    throw new Error('Unexpected request ' + path);
  }) as typeof fetch;
  try {
    assert.throws(() => store.enqueue(jobInput.parse({ ...task, topic: 'Something else' }), randomUUID()), /original question/);
    assert.throws(() => store.enqueue(jobInput.parse({ ...task, provider: 'chatgpt' }), randomUUID()), /SurfacedBy/);
    const job = store.enqueue(jobInput.parse(task), randomUUID());
    assert.equal(job.topic, finding.consoleEvidence.prompt);
    assert.equal(job.contentMode, 'page_update');
    await runner.tick();
    assert.equal(store.job(job.id).error, 'approval', store.job(job.id).progress);
    runner.resume(job.id, true);
    for (let i = 0; i < 3; i++) {
      await runner.tick();
      const paused = store.job(job.id);
      assert.equal(paused.error, 'invalid_response', paused.progress);
      assert.equal(paused.costBasis, 'reported');
      assert.equal(paused.spentUsd, .1);
      assert.deepEqual(JSON.parse(store.step(job.id, 'console-content-job')!.body!).receipt, remote.receipt);
      assert.deepEqual(store.artifacts(project.id, 'content'), []);
      runner.resume(job.id, false);
    }
    await runner.tick();
    assert.equal(store.job(job.id).status, 'completed', store.job(job.id).progress);
    assert.deepEqual({ purchases, polls, resultReads }, { purchases: 1, polls: 1, resultReads: 4 });
    const backup = exportProject(store, project.id);
    assert.ok(!JSON.stringify(backup).includes('private-fixture'));
    for (const id of [project.id, importProject(store, backup).project.id]) {
      const [doc] = store.artifacts<{ id: string; editPlan: EditPlan; markdown: string; status: string }>(id, 'content');
      assert.equal(doc.markdown, '');
      assert.equal(doc.status, 'needs_review');
      assert.deepEqual(doc.editPlan, plan);
      assert.throws(() => store.openContentRecovery(id, doc.id), /Page suggestions/);
      assert.throws(() => store.enqueue(jobInput.parse({ projectId: id, provider: 'console', kind: 'revise',
        contentId: doc.id, revisionInstructions: 'Change title' }), randomUUID()), /Page suggestions/);
    }
    assert.equal(editPlan.safeParse({ ...plan, changes: [...plan.changes, ...plan.changes] }).success, false);
    assert.equal(editPlan.safeParse({ ...plan, review_state: 'unavailable', changes: [],
      search: { ...plan.search, state: 'insufficient', queries: [] } }).success, true);
  } finally {
    globalThis.fetch = original;
    await close();
    rmSync(directory, { recursive: true, force: true });
  }
});
