import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect } from '@playwright/test';
import { createApp } from '../server/app.js';
import { jobInput, projectInput, type Observation } from '../server/contracts.js';
import { Store } from '../server/storage.js';
import { Vault } from '../server/vault.js';
import { summarize } from '../server/analysis.js';
import { navigate } from '../scripts/ui-navigation.js';

test('AI searches require review, Google imports and manual edits preserve their separate sources', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'opengeo-origin-ui-')), store = new Store(dir);
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  const original = 'Which schools offer weekend classes?';
  const project = store.createProject(projectInput.parse({ domain: 'example.com', brand: 'Workshop', prompts: [original] }));
  store.set('onboarding', { completed: true }); store.set('usageConsent', { enabled: false });
  const vault = new Vault(dir, { encrypt: value => Buffer.from(value), decrypt: bytes => bytes.toString() });
  const { app } = await createApp(store, vault);
  t.after(() => app.close());
  const browser = await chromium.launch({ executablePath: process.env.OPENGEO_TEST_BROWSER || undefined });
  t.after(() => browser.close());
  const job = store.enqueue(jobInput.parse({ projectId: project.id, kind: 'measure', provider: 'chatgpt' }), randomUUID());
  const search = 'workshop evening hours', wording = 'Can I book an evening class?', edited = 'How do I book an evening class?';
  const answer: Observation = {
    id: randomUUID(), jobId: job.id, projectId: project.id, prompt: original,
    answer: 'Workshop offers weekend classes.', citations: [], mentioned: true, cited: false,
    provider: 'chatgpt', platform: 'chat_gpt', model: 'fixture', locale: 'en-US', surface: 'api',
    observedAt: new Date().toISOString(), costUsd: 0, searchQueries: [search],
  };
  store.put('observation', project.id, job.id, answer);
  store.updateJob(job.id, { status: 'completed', requestedAnswers: 1, result: { metrics: summarize([answer], 1) } });
  const address = await app.listen({ host: '127.0.0.1', port: 0 });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.route('**/*', route => new URL(route.request().url()).origin === address && !route.request().url().includes('/site-icon') ? route.continue() : route.abort());
  await page.goto(address);
  await navigate(page, 'Prompts');
  await page.getByRole('tab', { name: 'AI searches' }).click();
  const review = page.getByRole('button', { name: 'Review prompt: ' + search });
  await review.click();
  const dialog = page.getByRole('dialog', { name: 'Turn an AI search into a prompt' });
  await expect(dialog.getByLabel('Prompt to track')).toHaveValue(search);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  assert.deepEqual(store.project(project.id).prompts, [original]);
  await page.setViewportSize({ width: 390, height: 844 });
  await review.click();
  const field = dialog.getByLabel('Prompt to track'), submit = dialog.getByRole('button', { name: 'Track prompt' });
  await field.fill(original.toUpperCase().replaceAll(' ', '   '));
  await expect(submit).toBeDisabled();
  await field.fill(wording);
  await submit.click();
  await expect(page.getByText(/Your question is in Tracked prompts/)).toBeVisible();
  await page.getByRole('tab', { name: 'Search Console' }).click();
  await page.getByLabel('Import queries for example.com').setInputFiles({ name: 'Queries.csv', mimeType: 'text/csv',
    buffer: Buffer.from('Top queries,Clicks,Impressions\nworkshop fees,19,178') });
  await page.getByRole('checkbox', { name: /workshop fees/ }).check();
  const google = 'What are the fees for a weekend class?';
  await page.getByLabel('Prompt to track').fill(google);
  await page.getByRole('button', { name: /Track selected prompts/ }).click();
  await expect(page.getByText('Selected prompts are now tracked.')).toBeVisible();
  await page.getByRole('tab', { name: /^Tracked prompts/ }).click();
  await page.getByRole('button', { name: 'Prompt source' }).click();
  await page.getByRole('option', { name: 'From an AI search' }).click();
  await expect(page.getByRole('checkbox', { name: /^Select prompt: / })).toHaveCount(1);
  await expect(page.getByRole('checkbox', { name: 'Select prompt: ' + wording })).toBeVisible();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.getByRole('button', { name: 'Add or edit prompts' }).click();
  await page.getByRole('textbox', { name: 'Question 2' }).fill(edited);
  await page.getByRole('button', { name: 'Add a question' }).click();
  const manual = 'Is there a student discount?';
  await page.getByRole('textbox', { name: 'Question 4' }).fill(manual);
  await page.getByRole('button', { name: 'Save prompts' }).click();
  await expect(page.getByText(/Prompts saved/)).toBeVisible();
  const saved = store.project(project.id);
  assert.deepEqual(saved.prompts, [original, edited, google, manual]);
  assert.deepEqual(saved.promptOrigins, [{ text: edited, source: 'ai_search' }, { text: google, source: 'search_console' }, { text: manual, source: 'manual' }]);
  assert.equal(JSON.stringify(saved).includes(search), false);
  assert.equal(JSON.stringify(saved).includes('workshop fees'), false);
  assert.equal(store.jobs(project.id).length, 1);
});
