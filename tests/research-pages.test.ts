import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../server/storage.js';
import { parsePage } from '../server/audit.js';
import { jobInput, projectInput } from '../server/contracts.js';
import type { crawlFetch } from '../server/network.js';
import { researchInventory, verifyResearchPages } from '../server/research-pages.js';

test('a restart resumes the remaining research URLs and keeps static and rendered reads separate', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'opengeo-page-refresh-'));
  let store = new Store(directory);
  try {
    const project = store.createProject(projectInput.parse({ domain: 'example.com', brand: 'Example' }));
    const audit = store.enqueue(jobInput.parse({ projectId: project.id, kind: 'audit' }), 'audit');
    const job = store.enqueue(jobInput.parse({ projectId: project.id, kind: 'diagnose', provider: 'chatgpt' }), 'analysis');
    const originals = Array.from({ length: 9 }, (_, index) => {
      const page = parsePage('https://example.com/p/' + index, 200, '<p>Old text</p>');
      page.fetchedAt = new Date(0).toISOString();
      store.put('page', project.id, audit.id, page);
      return page;
    });
    const seen = new Set<string>();
    const fetcher: typeof crawlFetch = async url => {
      const robots = url.endsWith('/robots.txt');
      if (!robots) {
        assert.ok(!seen.has(url), 'A saved URL was fetched twice');
        seen.add(url);
      }
      return { url, status: 200, contentType: robots ? 'text/plain' : 'text/html',
        text: robots ? 'User-agent: *\nAllow: /' : '<p>Current text</p>' };
    };
    const verify = (inventory?: typeof originals) => verifyResearchPages(store, job, project, inventory, false, new AbortController().signal, new Map(), fetcher);
    store.updateJob(job.id, { status: 'running' });
    assert.equal((await verify(originals)).remaining, 1);
    assert.equal(store.nextResearchReads(job.id, 10).length, 1);
    store.close();
    store = new Store(directory);
    assert.equal(store.job(job.id).status, 'queued');
    const finished = await verify();
    assert.equal(finished.remaining, 0);
    assert.deepEqual(store.nextResearchReads(job.id, 10), []);
    assert.equal(finished.pages.length, 9);
    assert.ok(finished.pages.every(page => page.text === 'Current text'));
    assert.equal(seen.size, 9);
    assert.equal(researchInventory(store, project.id, originals, true).pending.length, 9);
    assert.equal(store.canContinueLocalRead(job), false);
    store.updateJob(job.id, { status: 'running' });
    store.close();
    store = new Store(directory);
    assert.equal(store.job(job.id).status, 'paused', 'The later provider stage still requires review after interruption');
  } finally { store.close(); rmSync(directory, { recursive: true, force: true }); }
});
