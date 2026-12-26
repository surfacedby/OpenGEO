import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../server/storage.js';
import { projectInput } from '../server/contracts.js';

test('upgrade repairs only reproducible Console collection times, keeping receipts and evidence', t => {
  const directory = mkdtempSync(join(tmpdir(), 'opengeo-measurement-upgrade-'));
  let store = new Store(directory);
  t.after(() => {
    if (store.db.open) store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const project = store.createProject(projectInput.parse({ domain: 'example.com', brand: 'Example' }));
  const early = '2026-10-08T09:00:00+05:30', late = '2026-10-08T05:00:00-04:00';
  const step = 'console-measurement-result';
  const original = { profile: 'selected_questions', collectionCompletedAt: early, metrics: { completed: 2 } };
  const corrected = { ...original, collectionCompletedAt: '2026-10-08T09:00:00.000Z' };
  function seed(id: string, times: string[]) {
    const kind = id === 'ask' ? 'ask' : 'measure';
    const job = { id, kind, projectId: project.id, provider: 'console', status: 'completed', result: original,
      updatedAt: '2026-10-08T09:05:00Z', spentUsd: 0.2, costBasis: 'reported' };
    store.db.prepare('INSERT INTO jobs VALUES(?,?,?,?,NULL)').run(id, project.id, job.status, JSON.stringify(job));
    store.setStep(id, step, 'done', original);
    times.forEach((observedAt, index) => store.put(kind === 'ask' ? 'ask-answer' : 'observation', project.id, id,
      { id: id + index, observedAt, answer: 'Keep this answer.' }));
    return job;
  }
  const measure = seed('measure', [early, late]), ask = seed('ask', [late, early]);
  const partial = seed('partial', [early]), invalid = seed('invalid', ['unknown', early]);
  const mismatch = seed('mismatch', [early, late]);
  store.setStep('mismatch', step, 'done', { ...original, collectionCompletedAt: late });
  const evidence = () => store.db.prepare('SELECT * FROM artifacts ORDER BY id').all();
  const before = evidence();
  store.db.prepare('DELETE FROM migrations WHERE version=6').run();
  store.close();
  store = new Store(directory);
  for (const job of [measure, ask]) {
    assert.deepEqual(store.job(job.id), { ...job, result: corrected });
    assert.deepEqual(JSON.parse(store.step(job.id, step)!.body!), corrected);
  }
  for (const unchanged of [mismatch, invalid, partial]) assert.deepEqual(store.job(unchanged.id), unchanged);
  assert.deepEqual(evidence(), before);
  const after = seed('after', [early, late]);
  store.close();
  store = new Store(directory);
  assert.deepEqual(store.job('after'), after);
});
