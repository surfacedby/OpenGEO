import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { expect } from '@playwright/test';
import { createApp } from '../server/app.js';
import { jobInput } from '../server/contracts.js';
import { Store } from '../server/storage.js';
import { Vault } from '../server/vault.js';

test('desktop quit explains unsaved work across setup, prompts, topics, brand, settings and drafts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opengeo-quit-'));
  const store = new Store(dir);
  store.set('usageConsent', { enabled: false });
  const vault = new Vault(dir, { encrypt: text => Buffer.from(text), decrypt: bytes => bytes.toString() });
  const { app } = await createApp(store, vault, undefined, resolve('dist'));
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  let release: (() => void) | undefined;
  try {
    await app.listen({ host: '127.0.0.1', port: 0 });
    const address = app.server.address();
    assert.ok(address && typeof address !== 'string');
    const origin = 'http://127.0.0.1:' + address.port;
    browser = await chromium.launch({ executablePath: process.env.OPENGEO_TEST_BROWSER || undefined });
    const page = await browser.newPage();
    page.setDefaultTimeout(6000);
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      return url.origin === origin && !url.pathname.endsWith('/site-icon') ? route.continue() : route.abort();
    });
    // Browser-only fixture for the native preload events. Real forms, storage and recovery run in the app.
    await page.addInitScript(`(() => {
      window.opengeoDesktop = {
        updates: async () => ({ status: 'unavailable', version: 'test', manualInstall: false, availableVersion: null, progress: 0, autoDownload: false, message: '' }),
        onUpdate: () => () => {},
        setDraftProtectionPending: pending => { document.documentElement.dataset.protected = String(pending); },
        onQuitDeferred: listener => {
          window.addEventListener('test-quit-deferred', listener);
          return () => window.removeEventListener('test-quit-deferred', listener);
        },
      };
    })()`);
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const field = (name: string) => page.getByRole('textbox', { name, exact: true });
    const notice = page.getByRole('dialog', { name: 'Save your changes before quitting' });
    async function protection(expected: boolean) {
      await expect(page.locator('html')).toHaveAttribute('data-protected', String(expected));
      assert.equal(await page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }))), expected);
    }
    async function quit(draft = false) {
      await protection(true);
      await page.evaluate(() => window.dispatchEvent(new Event('test-quit-deferred')));
      await expect(notice).toBeVisible();
      await expect(notice).toContainText(draft ? 'Save or export the draft' : 'Save or discard your edits');
    }
    async function delayWrite(path: string) {
      const gate = new Promise<void>(resolveGate => { release = resolveGate; });
      await page.route(path, async route => {
        if (route.request().method() === 'PUT') await gate;
        await route.continue();
      });
    }

    await page.goto(origin);
    assert.deepEqual(errors, []);
    assert.equal(await page.evaluate(() => !!window.opengeoDesktop), true);
    await field('Website').fill('example.com');
    await button('Save website').click();
    await button('Add a question').waitFor();
    await delayWrite('**/api/onboarding/draft');
    await button('Add a question').click();
    await field('Question 1').fill('Where is this shop?');
    await quit();
    release?.();
    await protection(false);
    await expect(notice).toHaveCount(0);
    await expect(field('Question 1')).toHaveText('Where is this shop?');
    await button('Finish later').click();

    await button('Prompts').click();
    await button('Add or edit prompts').click();
    await field('Question 1').fill('Where is the nearest shop?');
    await quit();
    await button('Return to editing').click();
    await expect(field('Question 1')).toHaveText('Where is the nearest shop?');
    await button('Save prompts').click();
    await protection(false);

    await page.getByRole('tab', { name: /^Topics/ }).click();
    await button('New topic').click();
    await field('Topic name').fill('Nearby shops');
    await quit();
    await page.keyboard.press('Escape');
    await expect(field('Topic name')).toHaveValue('Nearby shops');
    await button('Cancel').click();
    await button('Discard changes').click();
    await protection(false);

    await button('Brand').click();
    await field('Brand name').fill('Example Shop');
    await quit();
    await button('Return to editing').click();
    await expect(field('Brand name')).toHaveValue('Example Shop');
    await button('Save brand details').click();
    await protection(false);

    await button('App settings').click();
    const card = page.locator('.provider-card.console');
    await card.getByRole('button', { name: 'Connect', exact: true }).click();
    await button('I have a key').click();
    const key = card.getByLabel('API key', { exact: true });
    await key.fill('synthetic-input');
    await quit();
    await button('Return to editing').click();
    await expect(key).toHaveValue('synthetic-input');
    await key.fill('');
    await protection(false);
    await page.getByRole('tab', { name: 'Schedules' }).click();
    await button('Add schedule').click();
    await button('Schedule frequency').click();
    await page.getByRole('option', { name: 'Daily' }).click();
    await quit();
    await button('Return to editing').click();
    await expect(button('Schedule frequency')).toHaveText('Daily');
    await button('Cancel').click();
    await protection(false);

    const projectId = store.projects()[0].id;
    const job = store.enqueue(jobInput.parse({ kind: 'content', projectId }), randomUUID());
    const draft = { id: randomUUID(), topic: 'Store hours', brief: 'List opening times by day.', markdown: 'Original hours', createdAt: new Date().toISOString(), locale: 'en-US', sourceEvidence: [] };
    store.put('content', projectId, job.id, draft);
    store.updateJob(job.id, { status: 'completed' });
    await button('Content').click();
    await button('Refresh workspace').click();
    await button('Open draft: Store hours').click();
    await button('Edit Markdown').click();
    await delayWrite('**/content/*/recovery');
    await field('Draft for Store hours').fill('New hours');
    await quit(true);
    await expect(page.getByText(/Save or export the draft/)).toHaveCount(1);
    release?.();
    await protection(false);
    await expect(notice).toHaveCount(0);
    await expect(field('Draft for Store hours')).toHaveValue('New hours');
    assert.deepEqual(errors, []);
  } finally {
    release?.();
    await browser?.close();
    await app.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
