import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../server/storage.js';
import { Vault } from '../server/vault.js';
import { createApp } from '../server/app.js';
import { jobInput, projectInput } from '../server/contracts.js';

test('archiving refuses work with outstanding decisions, never restarts checks and retains all historical backups', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'opengeo-archive-'));
  const store = new Store(directory);
  const { app } = await createApp(store, new Vault(directory, { encrypt: text => Buffer.from(text), decrypt: bytes => bytes.toString() }), 'local-archive-test');
  const headers = { host: '127.0.0.1:4318', authorization: 'Bearer local-archive-test' };
  const site = store.createProject(projectInput.parse({ domain: 'example.com', brand: 'Example', knowledge: 'Private notes' }));
  const other = store.createProject(projectInput.parse({ domain: 'example.org', brand: 'Another' }));
  const path = '/api/projects/' + site.id;
  const archive = () => app.inject({ method: 'POST', url: path + '/archive', headers });
  try {
    assert.equal((await app.inject({ method: 'POST', url: path + '/archive', headers: { host: headers.host } })).statusCode, 401);
    store.set('setupDraft', { projectId: site.id });
    assert.equal((await archive()).json().code, 'setup');
    store.set('setupDraft', null);
    const schedule = { job: { projectId: site.id } };
    store.set('schedules', [schedule]);
    assert.equal((await archive()).json().code, 'scheduled');
    assert.deepEqual(store.setting('schedules', []), [schedule]);
    store.set('schedules', []);
    const input = jobInput.parse({ projectId: site.id, kind: 'audit', background: true });
    const job = store.enqueue(input, 'check-before-archive');
    for (const status of ['queued', 'running', 'paused'] as const) {
      store.updateJob(job.id, { status });
      assert.equal((await archive()).json().code, 'in_progress');
    }
    store.updateJob(job.id, { status: 'cancelled', error: 'cancel_remote' });
    assert.equal((await archive()).json().code, 'in_progress');
    const stopped = store.updateJob(job.id, { error: undefined });
    store.setStep(job.id, 'console-scan', 'started');
    assert.equal((await archive()).json().code, 'in_progress');
    store.setStep(job.id, 'console-scan', 'done');
    assert.equal((await archive()).statusCode, 200);
    assert.equal((await archive()).statusCode, 200);
    const reopened = new Store(directory);
    try {
      assert.deepEqual(reopened.projects('active'), [other]);
      assert.throws(() => reopened.project(site.id), /archived/);
    } finally { reopened.close(); }
    assert.deepEqual((await app.inject({ url: '/api/projects', headers })).json(), [other]);
    assert.deepEqual((await app.inject({ url: '/api/projects/archived', headers })).json(), [{ id: site.id, brand: site.brand, domain: site.domain }]);
    const backup = (await app.inject({ url: '/api/backup', headers })).json();
    assert.deepEqual(backup.projects.map((entry: { project: unknown }) => entry.project), [other, site]);
    for (const [url, payload] of [
      ['/api/jobs', input],
      ['/api/jobs/' + job.id + '/resume', { reviewed: true }],
      ['/api/onboarding/website', { project: { domain: site.domain, brand: site.brand }, draft: { step: 2, provider: 'chatgpt', localOnly: true } }],
    ] as const) {
      const response = await app.inject({ method: 'POST', url, headers: { ...headers, 'idempotency-key': 'stale-request' }, payload });
      assert.equal(response.json().code, 'archived', response.body);
    }
    assert.equal((await app.inject({ method: 'PATCH', url: path, headers, payload: { brand: 'Changed' } })).json().code, 'archived');
    assert.deepEqual((await app.inject({ method: 'POST', url: path + '/restore', headers })).json(), site);
    assert.deepEqual(store.jobs(site.id), [JSON.parse(JSON.stringify(stopped))]);
    assert.deepEqual(store.archivedProjects(), []);
    assert.deepEqual(store.projects('active'), [other, site]);
  } finally { await app.close(); store.close(); rmSync(directory, { recursive: true, force: true }); }
});

test('a stale tab cannot dismiss failures or delete Ask history until the website is restored', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'opengeo-archive-'));
  const store = new Store(directory);
  const vault = new Vault(directory, { encrypt: text => Buffer.from(text), decrypt: bytes => bytes.toString() });
  vault.set('chatgpt', { active: 'fixture', profiles: [{ id: 'fixture', access_token: 'synthetic-access', scopes: ['chatgpt.tokens.use.direct'] }] });
  const { app } = await createApp(store, vault, 'local-archive-test');
  const headers = { host: '127.0.0.1:4318', authorization: 'Bearer local-archive-test' };
  try {
    const site = store.createProject(projectInput.parse({ domain: 'example.com', brand: 'Example' }));
    const audit = store.enqueue(jobInput.parse({ projectId: site.id, kind: 'audit' }), 'before-archive');
    const failed = store.updateJob(audit.id, { status: 'failed' });
    const askId = randomUUID();
    const receipt = store.enqueueAsk(askId, site.id, 'fixture-input', [jobInput.parse({
      projectId: site.id, kind: 'ask', askId, question: 'Which tools export team reports?', provider: 'chatgpt',
    })]);
    const jobId = receipt.jobs[0];
    store.updateJob(jobId, { status: 'completed' });
    const answer = { id: randomUUID(), answer: 'Example exports team reports.' };
    store.put('ask-answer', site.id, jobId, answer);
    const dismiss = () => app.inject({ method: 'POST', headers, url: '/api/jobs/' + audit.id + '/dismiss' });
    const remove = () => app.inject({ method: 'DELETE', headers, url: '/api/projects/' + site.id + '/asks/' + askId });
    store.archiveProject(site.id);
    assert.equal((await dismiss()).json().code, 'archived');
    assert.equal((await remove()).json().code, 'archived');
    assert.deepEqual(store.job(audit.id), failed);
    assert.deepEqual(store.askRequest(askId, 'fixture-input'), receipt);
    assert.deepEqual(store.answers(site.id, jobId, 'ask-answer'), [answer]);
    store.restoreProject(site.id);
    assert.ok((await dismiss()).json().dismissedAt);
    assert.equal((await remove()).json().deleted, true);
    assert.throws(() => store.askRequest(askId, 'fixture-input'), /deleted/);
    assert.equal(store.answerCount(site.id, jobId, 'ask-answer'), 0);
  } finally { await app.close(); store.close(); rmSync(directory, { recursive: true, force: true }); }
});
