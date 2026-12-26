import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { start } from '../server/main.js';
import { jobInput, projectInput } from '../server/contracts.js';

/** The automation processes talk to a real loopback server. Only the upstream Console is simulated. */
async function fixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'opengeo-automation-recovery-'));
  const original = globalThis.fetch;
  const requests: string[] = [];
  let receipt: { request_key: string; domain_id: string; scan_id: string; credits_charged: number } | undefined;
  globalThis.fetch = async (url, init) => {
    const request = new URL(String(url));
    requests.push(init?.method + ' ' + request.pathname + request.search);
    if (!receipt || request.pathname !== '/api/v1/console/scans/submission' || init?.method !== 'GET' ||
        request.searchParams.get('request_key') !== receipt.request_key)
      throw new Error('Unexpected provider request');
    return new Response(JSON.stringify({ data: receipt }), { headers: { 'Content-Type': 'application/json' } });
  };
  const client = new Client({ name: 'Local recovery verification', version: '1.0.0' });
  let runtime: Awaited<ReturnType<typeof start>> | undefined;
  t.after(async () => {
    try { await client.close(); }
    finally {
      try { await runtime?.app.close(); }
      finally {
        globalThis.fetch = original;
        rmSync(directory, { recursive: true, force: true });
      }
    }
  });
  runtime = await start({ directory, port: 0, protector: {
    encrypt: text => Buffer.from(text), decrypt: bytes => bytes.toString(),
  } });
  const { runner, store, scheduler, usage } = runtime;
  await runner.stop();
  scheduler.stop();
  usage.setEnabled(false);
  const vault = runner.providers.vault;
  vault.set('console', { key: 'synthetic-console-first' });
  const project = store.createProject(projectInput.parse({ domain: 'example.com', brand: 'Example', prompts: ['Which examples are useful?'] }));
  const { id } = store.enqueue(jobInput.parse({ projectId: project.id, kind: 'measure', provider: 'console', maxCostUsd: .5 }), randomUUID());
  const env = Object.fromEntries(Object.entries({ ...process.env, OPENGEO_DATA_DIR: directory })
    .filter((entry): entry is [string, string] => entry[1] !== undefined));
  const tsx = resolve('node_modules/tsx/dist/cli.mjs');
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [tsx, 'server/mcp.ts'], env, stderr: 'pipe' }));
  const run = promisify(execFile);
  const cli = async (command: string) => JSON.parse((await run(process.execPath, [tsx, 'server/cli.ts', command, id], { env })).stdout);
  const mcp = async (name: string, args: Record<string, unknown> = {}, denied = false) => {
    const response = await client.callTool({ name, arguments: { id, ...args } });
    assert.equal(!!response.isError, denied, JSON.stringify(response.content));
    const [content] = response.content as { type: string; text: string }[];
    assert.equal(content.type, 'text');
    return JSON.parse(content.text);
  };
  return { id, project, vault, store, runner, cli, mcp, requests, setReceipt(value: NonNullable<typeof receipt>) { receipt = value; } };
}

test('MCP resume requires consent to the same replacement account returned by preview', async t => {
  const { id, vault, store, runner, mcp, cli, requests } = await fixture(t);
  const original = store.step(id, 'connection');
  vault.set('console', { key: 'synthetic-console-second' });
  await runner.tick();
  assert.equal(store.job(id).error, 'connection_changed');
  const first = await mcp('preview_resume');
  assert.ok(first.connectionChange);
  assert.equal(first.connectionChange, vault.connectionId('console'));
  assert.equal(first.canRecoverConsoleSubmission, false);
  assert.deepEqual(await cli('review'), first);
  vault.set('console', { key: 'synthetic-console-third' });
  const current = await mcp('preview_resume');
  assert.ok(current.connectionChange);
  assert.notEqual(current.connectionChange, first.connectionChange);
  assert.equal(current.connectionChange, vault.connectionId('console'));
  for (const input of [
    { reviewed: true },
    { reviewed: true, confirmedConnection: first.connectionChange },
    { reviewed: false, confirmedConnection: current.connectionChange },
  ]) {
    const rejected = await mcp('resume_workflow', { ...input, maxCostUsd: 1 }, true);
    assert.equal(rejected.code, 'review');
    assert.equal(store.job(id).status, 'paused');
    assert.equal(store.job(id).maxCostUsd, .5);
    assert.deepEqual(store.step(id, 'connection'), original);
  }
  const accepted = await mcp('resume_workflow', { reviewed: true, confirmedConnection: current.connectionChange });
  assert.equal(accepted.status, 'queued');
  assert.equal(JSON.parse(store.step(id, 'connection')!.body!), current.connectionChange);
  assert.equal((await mcp('preview_resume')).connectionChange, undefined);
  assert.deepEqual(requests, []);
});

for (const client of ['CLI', 'MCP']) {
  test(client + ' reconciles the original Console receipt without another purchase or automatic resume', async t => {
    const { id, project, store, vault, mcp, cli, requests, setReceipt } = await fixture(t);
    const domain = { id: randomUUID(), domain: project.domain };
    const receipt = { request_key: id, domain_id: domain.id, scan_id: randomUUID(), credits_charged: 2 };
    store.setStep(id, 'console-scan-credit-usd', 'done', .25);
    store.setStep(id, 'console-scan', 'started');
    store.updateJob(id, { status: 'paused', error: 'cost_unknown' });
    const missing = await mcp('preview_resume');
    assert.ok(missing.blockedReason);
    assert.equal(missing.canRecoverConsoleSubmission, false);
    store.setStep(id, 'console-domain', 'done', domain);
    vault.remove('console');
    const disconnected = await mcp('preview_resume');
    assert.equal(disconnected.canRecoverConsoleSubmission, false);
    assert.match(disconnected.blockedReason, /Reconnect the original SurfacedBy account/);
    assert.equal((await mcp('recover_console_submission', {}, true)).code, 'auth');
    assert.deepEqual(requests, []);
    vault.set('console', { key: 'synthetic-console-replacement' });
    const blocked = await mcp('preview_resume');
    assert.match(blocked.blockedReason, /connection has changed/);
    assert.ok(blocked.blockedReason);
    assert.equal(blocked.canRecoverConsoleSubmission, true);
    assert.equal(blocked.uncertainRequests, 1);
    assert.equal((await mcp('resume_workflow', { reviewed: true }, true)).code, 'interrupted');
    assert.deepEqual(requests, []);

    setReceipt({ ...receipt, domain_id: randomUUID() });
    if (client === 'CLI') await assert.rejects(cli('recover-console'), /submission is still unconfirmed/i);
    else assert.equal((await mcp('recover_console_submission', {}, true)).code, 'interrupted');
    assert.deepEqual(await mcp('preview_resume'), blocked);
    assert.equal(store.job(id).spentUsd, 0);
    assert.equal(store.step(id, 'console-scan')?.state, 'started');

    setReceipt(receipt);
    const recovered = client === 'CLI' ? await cli('recover-console') : await mcp('recover_console_submission');
    assert.equal(recovered.status, 'paused');
    assert.equal(recovered.spentUsd, .5);
    assert.equal(store.step(id, 'console-scan')?.state, 'done');
    assert.deepEqual(JSON.parse(store.step(id, 'console-scan')!.body!), receipt);
    const unblocked = await mcp('preview_resume');
    assert.equal(unblocked.blockedReason, null);
    assert.equal(unblocked.uncertainRequests, 0);
    assert.equal(unblocked.canRecoverConsoleSubmission, false);
    assert.equal((await mcp('recover_console_submission', {}, true)).code, 'interrupted');
    const lookup = 'GET /api/v1/console/scans/submission?request_key=' + id;
    assert.deepEqual(requests, [lookup, lookup]);
    assert.equal(store.jobs(project.id).length, 1);
  });
}
