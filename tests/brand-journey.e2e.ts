import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { expect } from '@playwright/test';
import { Store } from '../server/storage.js';
import { Vault } from '../server/vault.js';
import { createApp } from '../server/app.js';
import { jobInput, projectInput } from '../server/contracts.js';
import { managedStep } from '../server/console-managed.js';

test('brand journey separates prompts and results, saves edits and confirms deletion', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opengeo-journey-'));
  const store = new Store(dir);
  const project = store.createProject(projectInput.parse({ domain: 'example.com', brand: 'Example Domain' }));
  store.set('usageConsent', { enabled: false });
  const vault = new Vault(dir, { encrypt: text => Buffer.from(text), decrypt: bytes => bytes.toString() });
  const { app } = await createApp(store, vault, undefined, resolve('dist'));
  const browser = await chromium.launch({ executablePath: process.env.OPENGEO_TEST_BROWSER || undefined });
  try {
    await app.listen({ host: '127.0.0.1', port: 0 });
    const address = app.server.address(); assert.ok(address && typeof address !== 'string');
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 2 });
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto('http://127.0.0.1:' + address.port);
    await page.getByRole('button', { name: 'Prompts', exact: true }).click();
    await expect(page.getByRole('tab', { name: /Tracked prompts/ })).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('button', { name: 'Topics', exact: true })).toHaveCount(0);
    await expect(page.getByRole('tab', { name: /^Topics/ })).toBeVisible();
    await page.getByRole('tab', { name: 'Suggested by AI', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Connect AI to discover prompts' })).toBeVisible();
    await page.getByRole('tab', { name: /Tracked prompts/ }).click();
    await page.getByRole('button', { name: 'Add a question', exact: true }).click();
    await page.getByRole('textbox', { name: 'Question 1', exact: true }).fill('What does Example Domain offer?');
    await page.getByRole('tab', { name: 'Suggested by AI', exact: true }).click();
    await expect(page.getByText('Save or cancel your prompt changes before switching tabs.')).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Question 1', exact: true })).toHaveText('What does Example Domain offer?');
    await page.getByRole('button', { name: 'Save prompts', exact: true }).click();
    await expect(page.getByText('Prompts saved. Your next visibility check will use this list.')).toBeVisible();
    assert.deepEqual(store.project(project.id).prompts, ['What does Example Domain offer?']);
    if (process.env.OPENGEO_REVIEW_SCREENSHOTS) await page.locator('.shell').screenshot({ path: join(process.env.OPENGEO_REVIEW_SCREENSHOTS, 'prompts.png') });
    await page.getByRole('button', { name: 'Brand', exact: true }).click();
    await page.getByRole('textbox', { name: 'Brand name', exact: true }).fill('Example Brand');
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Discard unsaved changes?' })).toBeVisible();
    await page.getByRole('button', { name: 'Keep editing', exact: true }).click();
    await expect(page.getByRole('textbox', { name: 'Brand name', exact: true })).toHaveValue('Example Brand');
    await page.getByRole('checkbox', { name: 'Require context for every name and alias' }).check();
    await page.getByRole('button', { name: 'Save brand details' }).click();
    await expect(page.getByText('Brand details saved.')).toBeVisible();
    assert.equal(store.project(project.id).brand, 'Example Brand');
    assert.equal(store.project(project.id).strictBrandMatching, true);
    assert.deepEqual(store.project(project.id).prompts, ['What does Example Domain offer?']);
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await expect(page.getByText('Applies to every brand on this device')).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Brand name', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Scans', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'AI visibility', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Website health', exact: true })).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'No horizontal page overflow');
    await page.setViewportSize({ width: 1440, height: 1000 });
    if (process.env.OPENGEO_REVIEW_SCREENSHOTS) {
      for (const name of ['Overview', 'Scans', 'Visibility', 'Responses', 'Sources', 'Opportunities', 'Content', 'Competitors', 'Reports', 'Brand', 'Settings']) {
        await page.getByRole('button', { name, exact: true }).click();
        await expect(page.getByRole('heading', { name, exact: true, level: 1 })).toBeVisible();
        await page.evaluate(() => document.fonts.ready);
        await page.locator('.shell').screenshot({ path: join(process.env.OPENGEO_REVIEW_SCREENSHOTS, name.toLowerCase() + '.png') });
      }
    }
    vault.set('dataforseo', { login: 'synthetic@example.com', password: 'synthetic-browser-test' });
    store.set('measurementRequestEstimateUsd', 0.000001);
    for (const limit of [0.005, 0.000002]) {
      store.set('askLimitUsd', limit);
      await page.reload();
      await page.getByRole('button', { name: /^Ask settings/ }).click();
      const ask = page.getByRole('dialog', { name: 'Ask a question', exact: true });
      await ask.getByRole('checkbox', { name: /^ChatGPT/ }).check();
      await expect(ask.getByRole('textbox', { name: 'Spending limit', exact: true })).toHaveValue(String(limit));
      assert.equal(store.setting('askLimitUsd', 0), limit);
      assert.equal(store.jobs(project.id).length, 0);
      await page.keyboard.press('Escape');
    }
    await page.getByRole('button', { name: 'Brand', exact: true }).click();
    await page.getByRole('button', { name: 'Delete brand', exact: true }).click();
    const confirm = page.getByRole('button', { name: 'Delete permanently', exact: true });
    await expect(confirm).toBeDisabled();
    await page.getByRole('textbox', { name: 'Type example.com to confirm' }).fill('example.com');
    await confirm.click();
    await expect.poll(() => store.projects().length).toBe(0);
    await page.getByRole('button', { name: 'App settings', exact: true }).click();
    await expect(page.getByRole('tab', { name: 'About', exact: true })).toBeVisible();
    assert.deepEqual(errors, []);
  } finally { await browser.close(); await app.close(); store.close(); rmSync(dir, { recursive: true, force: true }); }
});

test('an interrupted Ask offers review before resuming a saved provider request', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opengeo-ask-review-'));
  const store = new Store(dir);
  const vault = new Vault(dir, { encrypt: text => Buffer.from(text), decrypt: bytes => bytes.toString() });
  store.set('usageConsent', { enabled: false });
  store.set('onboarding', { completed: true });
  const project = store.createProject(projectInput.parse({ domain: 'example.com', brand: 'Example' }));
  const askId = randomUUID(), question = 'Which tools export team reports?';
  const { jobs: [jobId] } = store.enqueueAsk(askId, project.id, 'fixture-input', [jobInput.parse({
    projectId: project.id, kind: 'ask', askId, question, provider: 'console', platform: 'gemini', maxCostUsd: .2,
  })]);
  const step = managedStep(store.job(jobId), 'submit');
  store.setStep(jobId, step, 'started');
  store.updateJob(jobId, { status: 'paused', error: 'connection_interrupted', progress: 'The connection was interrupted.' });
  const { app } = await createApp(store, vault, undefined, resolve('dist'));
  const browser = await chromium.launch({ executablePath: process.env.OPENGEO_TEST_BROWSER || undefined });
  try {
    await app.listen({ host: '127.0.0.1', port: 0 });
    const address = app.server.address(); assert.ok(address && typeof address !== 'string');
    const origin = 'http://127.0.0.1:' + address.port;
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      return url.origin === origin && !url.pathname.endsWith('/site-icon') ? route.continue() : route.abort();
    });
    await page.goto(origin);
    await page.getByRole('button', { name: 'Ask history', exact: true }).click();
    await page.getByRole('region', { name: 'Past asks' }).getByText(question, { exact: true }).click();
    const gemini = page.locator('.ask-column').filter({ has: page.getByRole('heading', { name: 'Gemini', exact: true }) });
    await gemini.getByRole('button', { name: 'Resume', exact: true }).click();
    const review = gemini.getByRole('button', { name: 'Resume after review', exact: true });
    await expect(review).toBeVisible();
    assert.equal(store.job(jobId).status, 'paused');
    assert.equal(store.step(jobId, step)?.state, 'started');
    await review.click();
    await expect(gemini.getByText('Collecting', { exact: true })).toBeVisible();
    assert.equal(store.job(jobId).status, 'queued');
    assert.equal(store.job(jobId).maxCostUsd, .2);
    assert.equal(store.step(jobId, step)?.state, 'approved-retry');
    assert.equal(store.jobs(project.id).length, 1);
  } finally { await browser.close(); await app.close(); store.close(); rmSync(dir, { recursive: true, force: true }); }
});
