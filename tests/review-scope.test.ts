import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server/app.js';
import { projectInput } from '../server/contracts.js';
import { Store } from '../server/storage.js';
import { Vault } from '../server/vault.js';

test('a changed website invalidates approvals but retrying an accepted check still returns its existing job', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opengeo-review-scope-'));
  const store = new Store(dir);
  const vault = new Vault(dir, { encrypt: text => Buffer.from(text), decrypt: bytes => bytes.toString() });
  const session = randomUUID();
  const { app } = await createApp(store, vault, session);
  try {
    vault.set('dataforseo', { login: 'synthetic@example.com', password: 'synthetic-browser-test' });
    const headers = { host: '127.0.0.1:4318', authorization: 'Bearer ' + session };
    const prompts = ['How do I find a nearby shop?', 'Which stores are open late?'];
    const topic = { id: randomUUID(), name: 'Location', prompts: prompts.slice(0, 1), createdAt: new Date().toISOString() };
    const site = store.createProject(projectInput.parse({ domain: 'example.com', brand: 'Example', prompts, topics: [topic] }));
    const workspace = await app.inject({ url: '/api/projects/' + site.id + '/workspace?pages=lazy', headers });
    const { projectRevision } = workspace.json();
    assert.match(projectRevision, /^[a-f0-9]{64}$/);
    const request = (key: string) => app.inject({
      method: 'POST', url: '/api/jobs', headers: { ...headers, 'idempotency-key': key },
      payload: { projectId: site.id, kind: 'measure', provider: 'dataforseo', maxCostUsd: 1, topicId: topic.id, expectedProjectRevision: projectRevision },
    });
    const originalKey = randomUUID();
    const accepted = await request(originalKey);
    assert.equal(accepted.statusCode, 200, accepted.body);
    assert.equal(accepted.json().topicId, topic.id);
    store.updateProject(site.id, { ...site, topics: [{ ...site.topics[0], prompts }] });
    const stale = await request(randomUUID());
    assert.equal(stale.statusCode, 409);
    assert.equal(stale.json().code, 'scope_changed');
    const recovered = await request(originalKey);
    assert.equal(recovered.statusCode, 200);
    assert.equal(recovered.json().id, accepted.json().id);
    assert.equal(store.jobs(site.id).length, 1);
  } finally {
    await app.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
