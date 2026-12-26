import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createApp } from '../server/app.js';
import { jobInput, projectInput } from '../server/contracts.js';
import { Scheduler } from '../server/scheduler.js';
import { Store } from '../server/storage.js';
import { Vault } from '../server/vault.js';

const protector = { encrypt: (text: string) => Buffer.from(text), decrypt: (bytes: Buffer) => bytes.toString() };
const headers = { host: '127.0.0.1:4318', authorization: 'Bearer offline-approval' };
function fixture(directory: string) {
  const store = new Store(directory);
  const project = store.createProject(projectInput.parse({ domain: 'example.com', brand: 'Example', prompts: ['Which tool exports reports?'] }));
  const job = jobInput.parse({ projectId: project.id, provider: 'console', kind: 'measure', maxCostUsd: 1 });
  const schedule = { job, frequency: 'daily', hour: 5, timezone: 'UTC', monthlyBudgetUsd: 10 };
  return { store, project, job, schedule };
}

test('a stale tab cannot approve a disconnected run or schedule for a future account', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'opengeo-disconnected-'));
  const { store, job, schedule } = fixture(directory);
  const vault = new Vault(directory, protector);
  vault.set('console', { key: 'synthetic-first' });
  const { app, scheduler } = await createApp(store, vault, 'offline-approval');
  try {
    vault.remove('console');
    const submit = () => app.inject({ method: 'POST', url: '/api/jobs', headers: { ...headers, 'idempotency-key': 'manual-submit' }, payload: job });
    const add = () => app.inject({ method: 'POST', url: '/api/schedules', headers: { ...headers, 'idempotency-key': 'schedule-submit' }, payload: schedule });
    for (const response of [await submit(), await add()]) {
      assert.equal(response.statusCode, 409, response.body);
      assert.equal(response.json().code, 'auth');
      assert.match(response.json().error, /connect/i);
    }
    assert.deepEqual(store.jobs(), []);
    assert.deepEqual(scheduler.list(), []);
    vault.set('console', { key: 'synthetic-second' });
    const accepted = await submit(), recurring = await add();
    assert.equal(accepted.statusCode, 200, accepted.body);
    assert.equal(recurring.statusCode, 200, recurring.body);
    const account = vault.connectionId('console');
    assert.ok(account);
    assert.equal(JSON.parse(store.step(accepted.json().id, 'connection')!.body!), account);
    assert.equal(scheduler.list()[0].connectionId, account);
    vault.remove('console');
    // The original receipt is still retrievable after a lost response. Retrying cannot create more work.
    assert.equal((await submit()).json().id, accepted.json().id);
    assert.equal((await add()).json().id, recurring.json().id);
    assert.equal(store.jobs().length, 1);
    assert.equal(scheduler.list().length, 1);
  } finally { await app.close(); store.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('reviewed checks and schedules stay with the displayed account, including lost-response retries', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'opengeo-reviewed-'));
  const { store, job, schedule } = fixture(directory);
  const vault = new Vault(directory, protector);
  vault.set('console', { key: 'synthetic-first' });
  const { app, scheduler } = await createApp(store, vault, 'offline-approval');
  try {
    const snapshot = async () => (await app.inject({ url: '/api/providers', headers })).json().connectionRevisions;
    const before = await snapshot();
    const submit = (recurring: boolean, expectedConnections: Record<string, string>) => app.inject({
      method: 'POST', url: recurring ? '/api/schedules' : '/api/jobs',
      headers: { ...headers, 'idempotency-key': recurring ? 'review-schedule' : 'review-job' },
      payload: { ...(recurring ? schedule : job), expectedConnections },
    });
    vault.set('console', { key: 'synthetic-second' });
    for (const stale of [before, {}]) for (const recurring of [true, false]) {
      const response = await submit(recurring, stale);
      assert.equal(response.statusCode, 409, response.body);
      assert.equal(response.json().code, 'connection_changed');
    }
    assert.equal(store.jobs().length, 0);
    assert.equal(scheduler.list().length, 0);
    const current = await snapshot();
    assert.notEqual(current.console, before.console);
    assert.ok(!JSON.stringify(current).includes(vault.connectionId('console')!));
    vault.set('openrouter', { key: 'unrelated' });
    const approved = await Promise.all([submit(true, current), submit(false, current)]);
    vault.set('console', { key: 'synthetic-third' });
    for (const [index, receipt] of approved.entries()) {
      assert.equal(receipt.statusCode, 200, receipt.body);
      assert.equal((await submit(index === 0, current)).json().id, receipt.json().id);
      assert.ok(!receipt.body.includes(current.console));
    }
    assert.equal(store.jobs().length, 1);
    assert.equal(scheduler.list().length, 1);
    assert.ok(!JSON.stringify(store.setting('scheduleRequest:review-schedule', null)).includes(current.console));
  } finally { await app.close(); store.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('saved ChatGPT profiles need plan access before approving, queuing or resuming work', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'opengeo-plan-access-'));
  const { store, job, schedule } = fixture(directory);
  const vault = new Vault(directory, protector);
  const profile = { id: 'saved', access_token: 'synthetic-access', scopes: ['chatgpt.tokens.use.direct'], expiresAt: Date.now() + 3600000 };
  const connect = (scopes = profile.scopes) => vault.set('chatgpt', { active: profile.id, profiles: [{ ...profile, scopes }] });
  connect();
  const { app, scheduler, runner } = await createApp(store, vault, 'offline-approval');
  try {
    const input = { ...job, provider: 'chatgpt' as const, maxCostUsd: 0 };
    const recurring = scheduler.add({ ...schedule, job: input });
    const queued = store.enqueue(input, 'before-signout');
    const other = store.createProject(projectInput.parse({ domain: 'example.org', brand: 'Other', prompts: ['Which tools export reports?'] }));
    await runner.providers.connections.signOut();
    const checkHold = () => {
      assert.equal(vault.get('chatgpt').active, profile.id);
      assert.equal(vault.status().chatgpt, false);
      assert.equal(vault.connectionId('chatgpt'), undefined);
      assert.throws(() => scheduler.add({ ...schedule, job: input }), /Connect your provider/);
      assert.throws(() => store.enqueue({ ...input, projectId: other.id }, randomUUID(), undefined, true), /Connect your provider/);
      assert.equal(runner.resumePreview(queued.id).connectionChange, null);
      assert.match(scheduler.listWithHistory()[0].connectionIssue!, /allow plan usage/);
    };
    await runner.tick();
    assert.equal(store.job(queued.id).error, 'connection_changed');
    assert.throws(() => runner.resume(queued.id, true), /Reconnect/);
    checkHold();
    scheduler.tick(new Date(recurring.nextAt));
    connect(['openid']);
    checkHold();
    scheduler.tick(new Date(scheduler.list()[0].nextAt));
    assert.equal(store.jobs().length, 1);
    await runner.cancel(queued.id);
    connect();
    assert.equal(vault.connectionId('chatgpt'), recurring.connectionId);
    assert.equal(scheduler.listWithHistory()[0].connectionIssue, undefined);
    scheduler.tick(new Date(scheduler.list()[0].nextAt));
    assert.equal(store.readyJobs().length, 1);
    const [restored] = scheduler.listWithHistory();
    assert.equal(restored.lastError, undefined);
    assert.ok(restored.lastMissed && 'reason' in restored.lastMissed);
    assert.equal(restored.lastMissed.reason, 'The approved connection was unavailable.');
  } finally { await app.close(); store.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('an existing login on upgrade cannot approve an unbound queue, while bound work keeps its approval', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'opengeo-upgrade-approval-'));
  const { store, job } = fixture(directory);
  const queued = store.enqueue(job, 'legacy-queue');
  const vault = new Vault(directory, protector);
  vault.set('console', { key: 'synthetic-existing' });
  const { app, runner } = await createApp(store, vault, 'offline-approval');
  const original = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = async () => { requests++; throw new Error('Unapproved provider request'); };
  try {
    await runner.tick();
    assert.equal(store.job(queued.id).error, 'connection_changed');
    const review = runner.resumePreview(queued.id);
    assert.ok(review.connectionChange);
    assert.throws(() => runner.resume(queued.id, true), /connection changed/i);
    runner.resume(queued.id, true, undefined, review.connectionChange);
    assert.equal(runner.resumePreview(queued.id).connectionChange, undefined);
    assert.equal(requests, 0);
  } finally {
    globalThis.fetch = original;
    await app.close(); store.close(); rmSync(directory, { recursive: true, force: true });
  }
});

test('a disconnected upgrade cannot silently bind older work to a later account, even across restart', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'opengeo-unbound-upgrade-'));
  const { store, job, schedule, project } = fixture(directory);
  const legacy = new Scheduler(store);
  const paid = legacy.add(schedule);
  const local = legacy.add({ ...schedule, job: { projectId: project.id, kind: 'audit' } });
  const queued = store.enqueue(job, 'legacy-run');
  const vault = new Vault(directory, protector);
  const first = await createApp(store, vault, 'offline-approval');
  const original = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = async () => { requests++; throw new Error('Unapproved provider request'); };
  try {
    assert.equal(first.runner.resumePreview(queued.id).connectionChange, null);
    assert.match(first.scheduler.list().find(row => row.id === paid.id)!.lastError!, /schedule/i);
    vault.set('console', { key: 'synthetic-later' });
    await first.app.close();
    store.close();
    const reopened = new Store(directory);
    const current = new Vault(directory, protector);
    const { app, scheduler, runner } = await createApp(reopened, current, 'offline-approval');
    try {
      await runner.tick();
      assert.equal(reopened.job(queued.id).status, 'paused');
      assert.equal(reopened.job(queued.id).error, 'connection_changed');
      const review = runner.resumePreview(queued.id);
      assert.ok(review.connectionChange);
      assert.equal(review.connectionChange, current.connectionId('console'));
      assert.throws(() => runner.resume(queued.id, true), /connection changed/i);
      runner.resume(queued.id, true, undefined, review.connectionChange);
      assert.equal(JSON.parse(reopened.step(queued.id, 'connection')!.body!), review.connectionChange);
      await runner.cancel(queued.id);
      scheduler.tick(new Date(Math.max(Date.parse(paid.nextAt), Date.parse(local.nextAt))));
      assert.match(scheduler.list().find(row => row.id === paid.id)!.lastError!, /schedule/i);
      assert.deepEqual(reopened.readyJobs().map(row => row.kind), ['audit']);
      assert.equal(requests, 0);
    } finally { await app.close(); reopened.close(); }
  } finally {
    globalThis.fetch = original;
    if (store.db.open) { await first.app.close(); store.close(); }
    rmSync(directory, { recursive: true, force: true });
  }
});
