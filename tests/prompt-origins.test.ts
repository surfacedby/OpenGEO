import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../server/storage.js';
import { Vault } from '../server/vault.js';
import { createApp } from '../server/app.js';
import { jobInput, projectInput } from '../server/contracts.js';
import { exportProject } from '../server/export.js';
import { importProject, migrationPackage } from '../server/import.js';
import { askScope } from '../server/ask-scope.js';
import { topicScope } from '../server/topics.js';
import { promptPatch, promptRows, promptSnapshot, selectedOrigins } from '../src/prompt-edit.js';

const identity = { domain: 'example.com', brand: 'Workshop' };
const [first, second, third] = ['Who offers weekend classes?', 'How do I book a class?', 'Which classes are free?'];

async function fixture(t: TestContext) {
  const path = mkdtempSync(join(tmpdir(), 'opengeo-origin-'));
  const store = new Store(path);
  const vault = new Vault(path, { encrypt: value => Buffer.from(value), decrypt: bytes => bytes.toString() });
  const { app } = await createApp(store, vault, 'synthetic-origin-session');
  t.after(async () => { await app.close(); store.close(); rmSync(path, { recursive: true, force: true }); });
  const headers = { host: '127.0.0.1:4318', authorization: 'Bearer synthetic-origin-session' };
  const write = (url: string, payload: object, method: 'POST' | 'PATCH' | 'PUT' = 'POST') =>
    app.inject({ method, url: '/api/' + url, headers, payload });
  return { store, write };
}

test('prompt origins survive draft review, row swaps and backup without retaining the underlying report', async t => {
  const { store, write } = await fixture(t);
  const rows = [
    { id: randomUUID(), text: first, selected: true, source: 'suggestion' as const },
    { id: randomUUID(), text: second, selected: true, source: 'manual' as const },
    { id: randomUUID(), text: third, selected: false, source: 'suggestion' as const },
  ];
  const response = await write('onboarding/website', {
    project: { ...identity, prompts: [first, second], promptOrigins: selectedOrigins(rows),
      topics: [{ id: randomUUID(), createdAt: new Date().toISOString(), name: 'Booking', prompts: [second] }] },
    draft: { step: 2, provider: 'chatgpt', localOnly: true, questionRows: rows },
  });
  assert.equal(response.statusCode, 200, response.body);
  assert.deepEqual(response.json().draft.questionRows, rows);
  const saved = store.project(response.json().project.id);
  const original = promptRows(saved);
  const swapped = [{ ...original[0], text: second }, { ...original[1], text: first }];
  const update = await write('projects/' + saved.id, {
    ...promptPatch(original, swapped, saved.topics), promptOrigins: selectedOrigins(swapped), expectedPrompts: promptSnapshot(saved),
  }, 'PATCH');
  assert.equal(update.statusCode, 200, update.body);
  const backup = exportProject(store, saved.id);
  assert.equal(JSON.stringify(backup).includes(third), false);
  const restored = importProject(store, backup).project;
  assert.deepEqual(restored.promptOrigins, [{ text: second, source: 'suggestion' }, { text: first, source: 'manual' }]);
  assert.deepEqual(restored.topics[0].prompts, [first]);
  assert.equal(topicScope(restored, restored.topics[0].id).promptOrigins, undefined);
  assert.equal(askScope(restored, third).promptOrigins, undefined);
  assert.equal(importProject(store, backup).replayed, true);
});

test('an append never guesses a legacy source or changes it on retry, and an old editor cannot lose it', async t => {
  const { store, write } = await fixture(t);
  const original = store.createProject(projectInput.parse({ ...identity, prompts: [first] }));
  const old = exportProject(store, original.id);
  assert.equal(Object.hasOwn(importProject(store, old).project, 'promptOrigins'), false);
  const path = 'projects/' + original.id;
  const expectedPrompts = promptSnapshot(original);
  assert.equal((await write(path + '/prompts', { prompts: [first, second], source: 'search_console' })).statusCode, 200);
  const repeated = await write(path + '/prompts', { prompts: [second.toUpperCase().replaceAll(' ', '  '), third], source: 'ai_search' });
  assert.deepEqual(repeated.json().promptOrigins, [{ text: second, source: 'search_console' }, { text: third, source: 'ai_search' }]);
  assert.deepEqual((await write(path + '/prompts', { prompts: [second, third], source: 'suggestion' })).json(), repeated.json());
  assert.equal((await write(path, { prompts: [first], expectedPrompts }, 'PATCH')).statusCode, 409);
  assert.deepEqual(store.project(original.id).prompts, [first, second, third]);
  const partial = await write(path, { prompts: [first, second] }, 'PATCH');
  assert.deepEqual(partial.json().promptOrigins, [{ text: second, source: 'search_console' }]);
  assert.deepEqual((await write(path, { ...identity, prompts: [first] }, 'PUT')).json().promptOrigins, []);
  assert.equal(store.jobs(original.id).length, 0);
});

test('tracking an Ask once or again in a topic attributes only newly tracked questions', async t => {
  const { store, write } = await fixture(t);
  const topicId = randomUUID();
  const project = store.createProject(projectInput.parse({ ...identity, prompts: [first], promptOrigins: [{ text: first, source: 'manual' }],
    topics: [{ id: topicId, name: 'Workshop', createdAt: new Date().toISOString() }] }));
  for (const question of [first.toUpperCase(), second]) {
    const askId = randomUUID();
    const job = store.enqueue(jobInput.parse({ projectId: project.id, kind: 'ask', provider: 'chatgpt', askId, question }), randomUUID());
    store.updateJob(job.id, { status: 'completed' });
    const url = 'projects/' + project.id + '/asks/' + askId + '/track';
    for (const body of [{}, { topicId }, { topicId }]) assert.equal((await write(url, body)).statusCode, 200);
  }
  const result = store.project(project.id);
  assert.deepEqual(result.topics[0].prompts, [first, second]);
  assert.deepEqual(result.promptOrigins, [{ text: first, source: 'manual' }, { text: second, source: 'ask' }]);
});

test('rejects untracked, duplicate, unknown and raw origin metadata in writes and imports', async t => {
  const { store, write } = await fixture(t);
  const saved = store.createProject(projectInput.parse({ ...identity, prompts: [first] }));
  const path = 'projects/' + saved.id;
  const backup = exportProject(store, saved.id);
  const entry = { text: first, source: 'ai_search' };
  for (const promptOrigins of [[entry, entry], [{ ...entry, text: second }], [{ ...entry, source: 'unrecognized' }], [{ ...entry, query: 'raw' }]]) {
    assert.equal((await write(path, { promptOrigins }, 'PATCH')).statusCode, 422);
    assert.equal(migrationPackage.safeParse({ ...backup, project: { ...saved, promptOrigins } }).success, false);
  }
  for (const metadata of [{ source: 'ai_search', query: 'raw' }, { source: 'ask' }, { source: 'unknown' }])
    assert.equal((await write(path + '/prompts', { prompts: [third], ...metadata })).statusCode, 422);
  assert.deepEqual(store.project(saved.id), saved);
});
