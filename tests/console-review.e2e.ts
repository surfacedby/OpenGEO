import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { chromium, expect } from '@playwright/test';
import { createApp } from '../server/app.js';
import { jobInput, projectInput } from '../server/contracts.js';
import { Scheduler } from '../server/scheduler.js';
import { Store } from '../server/storage.js';
import { Vault } from '../server/vault.js';
import { navigate } from '../scripts/ui-navigation.js';

test('An unconfirmed Console check offers review without offering to start it again', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'opengeo-console-review-'));
  const assets = resolve('dist');
  const store = new Store(directory);
  const originalFetch = globalThis.fetch;
  const externalRequests: string[] = [];
  globalThis.fetch = async url => {
    externalRequests.push(new URL(url instanceof Request ? url.url : String(url)).hostname);
    throw new Error('A local recovery review must not contact a provider.');
  };
  let app: Awaited<ReturnType<typeof createApp>>['app'] | undefined;
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    const vault = new Vault(directory, { encrypt: text => Buffer.from(text), decrypt: bytes => bytes.toString() });
    store.set('onboarding', { completed: true });
    store.set('usageConsent', { enabled: false });
    store.set('cachedWebsiteIcons', false);
    const project = store.createProject(projectInput.parse({ domain: 'example.com', brand: 'Example', prompts: ['Which examples are useful?'] }));
    const job = store.enqueue(jobInput.parse({ projectId: project.id, provider: 'console', kind: 'measure', maxCostUsd: 1 }), randomUUID());
    store.setStep(job.id, 'console-scan', 'approved-retry');
    store.updateJob(job.id, { status: 'paused', error: 'interrupted', progress: 'The submission is still unconfirmed.' });
    ({ app } = await createApp(store, vault, 'fixture-session', assets));
    await app.listen({ host: '127.0.0.1', port: 0 });
    const address = app.server.address();
    assert.ok(address && typeof address !== 'string');
    const origin = `http://127.0.0.1:${address.port}`;
    browser = await chromium.launch({ executablePath: process.env.OPENGEO_TEST_BROWSER || undefined });
    const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
    const mutations: string[] = [];
    await page.route('**/*', route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin || url.pathname.endsWith('/site-icon')) return route.abort();
      if (request.method() === 'POST' && url.pathname.startsWith('/api/jobs/')) mutations.push(url.pathname);
      return route.continue();
    });
    await page.goto(origin);
    await navigate(page, 'Visibility');
    const card = page.locator('.job').filter({ hasText: 'The submission is still unconfirmed.' });
    await card.getByRole('button', { name: /^(Review check|Resume)$/ }).click();
    await expect(card.getByRole('heading', { name: 'Check needs review' })).toBeVisible();
    await expect(card.getByRole('link', { name: 'Open SurfacedBy Console' })).toHaveAttribute('href', 'https://console.surfacedby.com/dashboard');
    await expect(card.getByRole('button', { name: 'Resume run' })).toHaveCount(0);
    await expect(card.locator('input[name="reviewed"]')).toHaveCount(0);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(card.getByRole('link', { name: 'Open SurfacedBy Console' })).toBeVisible();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await card.getByRole('button', { name: 'Close' }).click();
    await expect(card.getByRole('heading', { name: 'Check needs review' })).toHaveCount(0);

    store.updateJob(job.id, { status: 'cancelled', error: 'cancel_remote' });
    await page.getByRole('button', { name: 'Refresh workspace' }).click();
    await card.getByRole('button', { name: 'Check cancellation' }).click();
    await expect(card.getByRole('heading', { name: 'Check needs review' })).toBeVisible();
    assert.deepEqual(mutations, []);
    assert.equal(store.step(job.id, 'console-scan')?.state, 'approved-retry');
    assert.equal(store.job(job.id).maxCostUsd, 1);

    await card.getByRole('button', { name: 'Close' }).click();
    // Switching an account must not silently transfer a queued run to it.
    // This fixture leaves the worker stopped and never uses the saved credentials.
    vault.set('openrouter', { key: 'synthetic-first' });
    const switched = store.enqueue(jobInput.parse({ projectId: project.id, provider: 'openrouter', kind: 'measure', maxCostUsd: 1 }), randomUUID());
    store.updateJob(switched.id, { status: 'paused', error: 'connection_changed', progress: 'Your connection changed.' });
    const scheduler = new Scheduler(store);
    scheduler.add({ job: { projectId: project.id, provider: 'openrouter', kind: 'recheck', maxCostUsd: 1 },
      frequency: 'daily', hour: 5, timezone: 'UTC', monthlyBudgetUsd: 10 });
    vault.set('openrouter', { key: 'synthetic-second' });
    await page.getByRole('button', { name: 'Refresh workspace' }).click();
    const changed = page.locator('.job').filter({ hasText: 'Your connection changed.' });
    await changed.getByRole('button', { name: 'Resume', exact: true }).click();
    const consent = changed.getByRole('checkbox', { name: /current OpenRouter connection/ });
    await expect(consent).toBeVisible();
    await expect(changed).toContainText('Check the account before you continue.');
    await expect(changed).not.toContainText('Switch back');
    await changed.getByRole('button', { name: 'Resume run' }).click();
    assert.deepEqual(mutations, []);
    assert.equal(store.job(switched.id).status, 'paused');
    await consent.check();
    await changed.getByRole('button', { name: 'Resume run' }).click();
    await expect.poll(() => store.job(switched.id).status).toBe('queued');
    assert.deepEqual(mutations, ['/api/jobs/' + switched.id + '/resume']);
    assert.equal(JSON.parse(store.step(switched.id, 'connection')!.body!), vault.connectionId('openrouter'));

    await navigate(page, 'App settings');
    await page.getByRole('tab', { name: 'Schedules' }).click();
    const scheduled = page.locator('.schedule-row');
    await expect(scheduled).toContainText('On hold');
    await expect(scheduled).toContainText('Remove this schedule and create a new one');
    assert.equal(scheduler.list()[0].lastMissed, undefined);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await navigate(page, 'Visibility');
    vault.set('console', { key: 'synthetic-console-credential' });
    const priced = store.enqueue(jobInput.parse({ projectId: project.id, kind: 'content', provider: 'console',
      topic: 'A shared plan', maxCostUsd: .000004 }), randomUUID());
    store.setStep(priced.id, 'console-content-estimate', 'done', { id: randomUUID(), operation: 'content',
      domain_id: randomUUID(), estimated_credits: 3, estimated_usd: '0.000003', expires_at: new Date(Date.now() + 3600000).toISOString() });
    store.updateJob(priced.id, { status: 'paused', error: 'approval', progress: 'Review the saved price before starting.' });
    await page.getByRole('button', { name: 'Refresh workspace' }).click();
    await navigate(page, 'Content');
    await page.getByRole('button', { name: 'Review price' }).click();
    const review = page.locator('.job .resume-review');
    await expect(review).toContainText('Estimated maximum: $0.000003.');
    await expect(review).toContainText('Your spending limit is $0.000004.');
    await expect(review).toContainText('Valid until');
    await expect(review.getByRole('button', { name: 'Approve and start' })).toBeEnabled();
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      await expect.poll(() => review.evaluate(element => {
        const bounds = element.getBoundingClientRect(), parent = element.parentElement!.getBoundingClientRect();
        return bounds.left >= parent.left && bounds.right <= parent.right && element.scrollWidth <= element.clientWidth;
      })).toBe(true);
    }
    await review.getByRole('button', { name: 'Keep paused' }).click();
    assert.equal(store.job(priced.id).status, 'paused');
    assert.deepEqual(mutations, ['/api/jobs/' + switched.id + '/resume']);
    assert.deepEqual(externalRequests, []);
  } finally {
    globalThis.fetch = originalFetch;
    await browser?.close();
    await app?.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
