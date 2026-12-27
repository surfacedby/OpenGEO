import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { expect } from '@playwright/test';
import { Store } from '../server/storage.js';
import { Vault } from '../server/vault.js';
import { createApp } from '../server/app.js';
import { jobInput } from '../server/contracts.js';
import { parsePage } from '../server/audit.js';

test('a local-only site keeps its review on Overview, in Pages and across archive and restore', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'opengeo-site-'));
  const store = new Store(directory);
  store.set('usageConsent', { enabled: false });
  const vault = new Vault(directory, { encrypt: text => Buffer.from(text), decrypt: bytes => bytes.toString() });
  const { app } = await createApp(store, vault, undefined, resolve('dist'));
  const browser = await chromium.launch({ executablePath: process.env.OPENGEO_TEST_BROWSER || undefined });
  try {
    const origin = await app.listen({ host: '127.0.0.1', port: 0 });
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      return url.origin === origin && !url.pathname.endsWith('/site-icon') ? route.continue() : route.abort();
    });
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const domain = page.getByRole('textbox', { name: 'Website', exact: true });
    const summary = page.getByRole('heading', { name: 'Your website at a glance' });
    // Delay real responses to observe first paint and the transition to populated views.
    async function holdNext(url: RegExp) {
      let release!: () => void;
      const held = new Promise<void>(resolve => { release = resolve; });
      await page.route(url, async route => { await held; await route.continue(); }, { times: 1 });
      return release;
    }
    const sessionReady = await holdNext(/\/api\/session$/);
    try {
      await page.goto(origin);
      const startup = page.locator('.workspace-start');
      await expect(startup).toBeVisible();
      await expect(startup).toHaveText('Opening your workspace');
      assert.equal((await startup.locator('.visually-hidden').boundingBox())?.width, 1);
    } finally { sessionReady(); }
    await domain.fill('https://example.org/docs/intro');
    await button('Save website').click();
    await button('Finish later').click();
    await expect(page.getByRole('heading', { name: 'Overview', level: 1 })).toBeVisible();
    await expect(summary).toHaveCount(0);
    const [project] = store.projects();
    assert.equal(project.domain, 'example.org');
    const input = jobInput.parse({ kind: 'audit', projectId: project.id });
    const empty = store.enqueue(input, 'empty-website-check');
    store.updateJob(empty.id, { status: 'completed', result: { pages: 0 } });
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Your next steps' })).toBeVisible();
    await expect(summary).toHaveCount(0);
    const audit = store.enqueue(input, 'local-website-check');
    store.put('page', project.id, audit.id, parsePage('https://example.org/docs/', 200, '<title>Documentation</title><h1>Help</h1>'));
    store.updateJob(audit.id, { status: 'paused' });
    await button('Refresh workspace').click();
    await expect(summary).toBeVisible();
    await expect(page.locator('.page-visual-body')).toContainText('1page inspected');
    store.put('page', project.id, audit.id, parsePage('https://example.org/missing', 404, 'Unavailable'));
    store.updateJob(audit.id, { status: 'completed', result: { pages: 2 } });
    const failed = store.enqueue(input, 'failed-later-check');
    store.updateJob(failed.id, { status: 'failed' });
    await page.reload();
    await expect(summary).toBeVisible();
    await expect(page.locator('.page-visual-body')).toContainText('2pages inspected');
    await expect(page.getByRole('meter', { name: 'Page titles' })).toHaveAttribute('aria-valuetext', '1 of 1 available pages');
    await expect(button('Choose prompts')).toHaveCount(1);
    await page.getByRole('button', { name: /Write page descriptions/ }).click();
    await expect(page.getByText('Missing a description', { exact: true })).toBeVisible();
    await expect(page.locator('.page-title-button')).toHaveCount(1);
    await expect(page.getByText('Documentation', { exact: true }).first()).toBeVisible();
    await button('Show all pages').click();
    await expect(page.locator('.page-title-button')).toHaveCount(2);
    await button('Overview').click();
    const pagesReady = await holdNext(/\/checks\/[^/]+\/pages\?/);
    const search = page.getByRole('textbox', { name: 'Search audited pages' });
    let searchY: number;
    try {
      await button('Explore pages').click();
      await expect(page.locator('.page-catalog .loading-rows')).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      searchY = await search.evaluate(input => input.getBoundingClientRect().y);
    } finally { pagesReady(); }
    await expect(page.locator('.page-title-button')).toHaveCount(2);
    assert.equal(await search.evaluate(input => input.getBoundingClientRect().y), searchY);
    await expect(page.getByText('Documentation', { exact: true }).first()).toBeVisible();
    await expect(page.getByRole('img', { name: '1 of 2 inspected pages available' })).toBeVisible();
    await page.getByRole('button', { name: /Review 1 unavailable/ }).click();
    await expect(page.locator('.page-title-button')).toHaveCount(1);
    await expect(page.locator('.page-address')).toContainText('/missing');
    await expect(page.getByRole('region', { name: 'Page results' })).toBeFocused();
    await button('Show all pages').click();
    await expect(page.getByRole('region', { name: 'Page results' })).toBeFocused();
    await page.getByRole('button', { name: /Descriptions.*1 missing/ }).click();
    await expect(page.locator('.page-title-button')).toHaveText('Documentation');
    await button('Show all pages').click();
    await button('Brand').click();
    await button('Archive website').click();
    await button('Keep active').click();
    await expect(button('Archive website')).toBeVisible();
    await button('Archive website').click();
    await button('Confirm archive').click();
    await expect(domain).toBeVisible();
    await page.reload();
    await page.setViewportSize({ width: 320, height: 700 });
    await page.getByText('Archived websites (1)').click();
    await expect(button('Restore example.org')).toBeVisible();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await domain.fill('example.org');
    await button('Restore website').click();
    await expect(summary).toBeVisible();
    assert.deepEqual(store.projects('active'), [project]);
    assert.equal(store.jobs().length, 3);
    assert.deepEqual(errors, []);
  } finally { await browser.close(); await app.close(); store.close(); rmSync(directory, { recursive: true, force: true }); }
});
