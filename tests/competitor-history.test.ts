import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../server/storage.js';
import { Vault } from '../server/vault.js';
import { createApp } from '../server/app.js';
import { comparisonKey, summarize } from '../server/analysis.js';
import { jobInput, projectInput, type Observation } from '../server/contracts.js';
import { exportProject, reportMarkdown } from '../server/export.js';
import { importProject, previewImport } from '../server/import.js';

const quote = 'I recommend Harbor Desk for small teams.';
const original = { brand: 'Northloom', aliases: ['LoomWorks'], domain: 'northloom.example', locale: 'fr-FR' };

async function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'opengeo-comparison-'));
  const store = new Store(root);
  store.set('usageConsent', { enabled: false });
  const vault = new Vault(root, { encrypt: text => Buffer.from(text), decrypt: bytes => bytes.toString() });
  vault.set('chatgpt', { active: 'test-account', profiles: [{ id: 'test-account', access_token: 'synthetic-access',
    expiresAt: Date.now() + 3600000, scopes: ['chatgpt.tokens.use.direct'] }] });
  const external = t.mock.method(globalThis, 'fetch', () => { throw new Error('Unexpected provider request'); });
  const { app, token, runner } = await createApp(store, vault);
  t.after(async () => {
    await app.close();
    store.close();
    rmSync(root, { recursive: true, force: true });
    assert.equal(external.mock.callCount(), 0);
  });
  const project = store.createProject(projectInput.parse({ ...original, knowledge: 'Retired private notes',
    prompts: ['What should I use?', 'Any other options?', 'Anything more?'] }));
  const check = store.enqueue(jobInput.parse({ projectId: project.id, kind: 'measure', provider: 'chatgpt' }), randomUUID());
  const answers: Observation[] = project.prompts.map((prompt, index) => ({
    prompt, id: randomUUID(), jobId: check.id, projectId: project.id,
    locale: index === 1 ? 'fr-FR' : 'en-US', observedAt: new Date().toISOString(),
    provider: 'chatgpt', platform: 'chat_gpt', model: 'private-fixture', surface: 'api',
    answer: index === 2 ? 'I recommend LoomWorks for small teams.' : quote, citations: [],
    mentioned: index === 2, namedInAnswer: index === 2, cited: false, costUsd: 0,
  }));
  for (const row of answers) store.put('observation', project.id, check.id, row);
  store.updateJob(check.id, { status: 'completed', result: {
    metrics: summarize(answers, answers.length), comparisonKey: comparisonKey(project, check, answers),
    competitors: [], references: [], namedAlternatives: [{ name: 'Harbor Desk', quote, observationId: answers[0].id }],
  } });
  const review = () => store.enqueue(jobInput.parse({ projectId: project.id, kind: 'competitors', provider: 'chatgpt', measurementJobId: check.id }), randomUUID());
  const rename = () => store.updateProject(project.id, { ...project, brand: 'Harbor Desk', aliases: [], locale: 'en-US', knowledge: '' });
  async function read(projectId: string = project.id, checkId: string = check.id, alternatives = true) {
    const response = await app.inject({ url: '/api/projects/' + projectId + '/checks/' + checkId + '/answers' + (alternatives ? '?alternatives=1' : ''),
      headers: { host: '127.0.0.1:4318', authorization: 'Bearer ' + token } });
    assert.equal(response.statusCode, 200, response.body);
    return response.json().sort((a: Observation, b: Observation) => project.prompts.indexOf(a.prompt) - project.prompts.indexOf(b.prompt));
  }
  return { store, check, project, answers, read, rename, review, runner };
}

test('competitor passages use the measured identity and each answer language, even after renaming', async t => {
  const f = await fixture(t);
  const before = await f.read();
  assert.equal(before[0].checkedBrand.matchesProject, true);
  f.rename();
  const rows = await f.read();
  assert.deepEqual(rows[0].checkedBrand, { brand: original.brand, domain: original.domain, matchesProject: false });
  assert.deepEqual(rows[0].picks, [{ name: 'Harbor Desk', observationId: f.answers[0].id, quote }]);
  assert.deepEqual(rows[1].picks, []);
  assert.deepEqual(rows[2].picks, []);
  assert.doesNotMatch(JSON.stringify(rows), /private-fixture|Retired private notes|aliases/);
  const plain = await f.read(undefined, undefined, false);
  assert.ok(!('checkedBrand' in plain[0]) && !('picks' in plain[0]));
  const review = f.review();
  await assert.rejects(f.runner.execute(review, f.store.project(f.project.id), new AbortController().signal), /new visibility check/);
  assert.equal(f.store.job(review.id).spentUsd, 0);
});

test('editing private notes after scheduling a website role review blocks it before provider access', async t => {
  const f = await fixture(t);
  const review = f.review();
  f.store.updateProject(f.project.id, { ...f.project, knowledge: '' });
  await f.runner.tick();
  const finished = f.store.job(review.id);
  assert.equal(finished.status, 'failed', finished.progress);
  assert.equal(finished.error, 'scope_changed');
  assert.match(finished.progress, /Business notes changed/);
  assert.equal(finished.spentUsd, 0);
  assert.equal(f.store.step(review.id, 'competitor-inputs'), undefined);
});

test('portable brand settings and supporting passages survive import without private history or a fabricated plan', async t => {
  const f = await fixture(t);
  const review = f.review();
  f.rename();
  assert.equal(JSON.parse(f.store.step(review.id, 'project')!.body!).brand, original.brand);
  f.store.updateJob(review.id, { status: 'completed', result: { measurementJobId: f.check.id, competitors: [], references: [],
    namedAlternatives: [{ name: 'Harbor Desk', quote, observationId: f.answers[0].id }] } });
  const backup = exportProject(f.store, f.project.id);
  const json = JSON.stringify(backup);
  assert.doesNotMatch(json, /Retired private notes|private-fixture/);
  assert.equal(json.match(/"comparisonContext"/g)?.length, 1);
  assert.deepEqual(JSON.parse(json).jobs.find((j: { id: string }) => j.id === f.check.id).result.comparisonContext, original);
  const restored = importProject(f.store, backup).project;
  const jobs = f.store.jobs(restored.id), check = jobs.find(j => j.kind === 'measure')!;
  const answers = await f.read(restored.id, check.id);
  assert.equal(answers[0].checkedBrand.brand, original.brand);
  assert.equal(answers[0].picks[0].name, 'Harbor Desk');
  assert.deepEqual(answers[2].picks, []);
  assert.notEqual(answers[0].id, f.answers[0].id);
  assert.equal(f.store.step(check.id, 'project'), undefined);
  for (const job of jobs) assert.deepEqual((job.result as any).namedAlternatives, answers[0].picks);
  assert.equal(jobs.find(j => j.kind === 'competitors')!.measurementJobId, check.id);
  assert.match(reportMarkdown(f.store, restored.id), /Brand at the time of this check: Northloom/);
  assert.equal(JSON.stringify(exportProject(f.store, restored.id)).match(/"comparisonContext"/g)?.length, 1);
});

test('legacy imports retain only saved evidence and malformed settings or mismatched passages fail before restore', async t => {
  const f = await fixture(t);
  f.rename();
  const backup = exportProject(f.store, f.project.id);
  const fresh = () => JSON.parse(JSON.stringify(backup));
  for (const bad of [{ knowledge: 'private' }, { locale: 'en-??' }, { aliases: undefined }, { domain: 'localhost' }]) {
    const edited = fresh();
    Object.assign(edited.jobs[0].result.comparisonContext, bad);
    assert.throws(() => previewImport(f.store, edited));
  }
  for (const bad of [{ name: 'Unmentioned' }, { quote: 'I recommend Harbor Desk' }, { observationId: randomUUID() }]) {
    const edited = fresh();
    Object.assign(edited.jobs[0].result.namedAlternatives[0], bad);
    assert.throws(() => importProject(f.store, edited), /supporting passage/);
  }
  const unrelated = fresh();
  const extra = { ...fresh().jobs[0], id: randomUUID() };
  delete extra.result.namedAlternatives;
  unrelated.jobs.push(extra);
  unrelated.observations.find((o: Observation) => o.id === f.answers[0].id).jobId = extra.id;
  assert.throws(() => previewImport(f.store, unrelated), /supporting passage/);
  assert.equal(f.store.projects().length, 1);
  const legacy = fresh();
  delete legacy.jobs[0].result.comparisonContext;
  delete legacy.jobs[0].result.namedAlternatives;
  const restored = importProject(f.store, legacy).project;
  const rows = await f.read(restored.id, f.store.jobs(restored.id)[0].id);
  assert.equal(rows.length, 3);
  assert.ok(rows.every((row: object) => !('picks' in row) && !('checkedBrand' in row)));
  assert.match(reportMarkdown(f.store, restored.id), /original brand settings were not saved/);
});
