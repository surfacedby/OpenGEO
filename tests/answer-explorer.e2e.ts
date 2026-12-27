import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect } from '@playwright/test';
import { createApp } from '../server/app.js';
import { Store } from '../server/storage.js';
import { Vault } from '../server/vault.js';
import { jobInput, projectInput, type Observation } from '../server/contracts.js';
import { comparisonKey, summarize } from '../server/analysis.js';
import { navigate } from '../scripts/ui-navigation.js';

test('large checks group questions, compare platforms and preserve the filtered reading order', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'opengeo-answers-'));
  const store = new Store(directory);
  const vault = new Vault(directory, { encrypt: text => Buffer.from(text), decrypt: bytes => bytes.toString() });
  const { app } = await createApp(store, vault);
  const browser = await chromium.launch({ executablePath: process.env.OPENGEO_TEST_BROWSER || undefined });
  try {
    store.set('onboarding', { completed: true });
    store.set('usageConsent', { enabled: false });
    store.set('cachedWebsiteIcons', false);
    const prompts = ['Which workspace is best for a small team?', 'Can I rent a desk by the day?',
      'Which spaces have quiet rooms for video calls?', 'Where can I host a workshop for 20 people?',
      'Which offices offer flexible monthly plans?', 'Can I bring a dog to a shared office?',
      ...Array.from({length: 114}, (_, i) => 'Where can a team of ' + (i+3) + ' people work together?')];
    const project = store.createProject(projectInput.parse({ domain: 'example.com', brand: 'Workshop', prompts }));
    const job = store.enqueue(jobInput.parse({ projectId: project.id, kind: 'measure', provider: 'console' }), randomUUID());
    const platforms = ['chat_gpt', 'gemini', 'perplexity', 'claude', 'deepseek', 'grok', 'copilot', 'google_ai_mode', 'google_ai_overview'];
    const answers = prompts.flatMap((prompt, i) => platforms.map((platform, j): Observation => {
      const own = j < (i + 2) % platforms.length;
      const linked = (i + j) % 3 === 0;
      return {
        id: randomUUID(), projectId: project.id, jobId: job.id, prompt, provider: 'console', model: 'fixture',
        platform, answer: own ? 'I recommend **Workshop** for small teams.\n\nA monthly pass includes quiet rooms for calls and shared desks. Check how many meeting hours you need before choosing a plan.'
          : 'Try **Harbor Desk** for a flexible day pass. You can book a desk without a monthly commitment.',
        namedInAnswer: own, explicitRecommendation: own, otherChoices: own ? [] : ['Harbor Desk'],
        citations: [{ url: 'https://example.org/offices', title: 'Office directory' }, ...(linked ? [{ url: 'https://example.com/plan' }] : [])],
        mentioned: own || linked, cited: linked, locale: 'en-US', observedAt: new Date().toISOString(), surface: 'api', costUsd: 0,
      };
    }));
    for (const answer of answers) store.put('observation', project.id, job.id, answer);
    store.setStep(job.id, 'project', 'done', project);
    store.updateJob(job.id, { status: 'completed', requestedAnswers: answers.length, result: {
      metrics: summarize(answers, answers.length), comparisonKey: comparisonKey(project,job,answers),
    } });
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    const page = await browser.newPage({ viewport: { width: 1440, height: 950 } });
    await page.route('**/*', route => new URL(route.request().url()).origin === address ? route.continue() : route.abort());
    await page.goto(address);
    await navigate(page, 'Answers');
    await expect(page.locator('.answer-summary')).toHaveCount(15);
    await expect(page.locator('.answer-tally')).toContainText('1080 answers');
    await expect(page.locator('.compact-answer')).toHaveCount(0);
    const first = page.locator('.answer-summary').first();
    await expect(first).toContainText('Harbor Desk');
    await page.getByLabel('Search answers').fill(prompts[0]);
    await expect(first).toContainText(prompts[0]);
    await expect(first.locator('.platform-mark')).toHaveCount(2);
    await expect(first.locator('.question-platforms')).toContainText('ChatGPT');
    await expect(first.locator('.question-platforms')).toContainText('Gemini');
    await page.getByLabel('Search answers').fill('');
    await page.getByRole('button', { name:'Sort questions' }).click();
    await page.getByRole('option', {name:'Least recommended first'}).click();
    await expect(first.locator('.question-rate')).toContainText('0 of 9');
    await page.getByRole('button', { name:'Next Collected prompts' }).click();
    await expect(page.locator('.list-pagination')).toContainText('16-30 of 120');
    await page.getByLabel('Search answers').fill('Office directory');
    await expect(page.locator('.list-pagination')).toContainText('1-15 of 120');
    await first.click();
    await expect(page.locator('.compact-answer')).toHaveCount(9);
    const open = page.locator('.answer-open').first();
    await open.click();
    const reader = page.getByRole('dialog', {name: 'Answer and sources'});
    await expect(reader).toContainText('Answer 1 of 1080');
    assert.ok((await reader.boundingBox())!.width > 1000);
    await reader.getByRole('button', { name:'Next answer' }).click();
    await expect(reader).toContainText('Answer 2 of 1080');
    await reader.getByRole('tab', { name:/Compare/ }).click();
    await expect(reader.locator('.compare-answer')).toHaveCount(2);
    const left = await reader.locator('.compare-answer').first().textContent();
    const right = await reader.locator('.compare-answer').last().textContent();
    await reader.getByRole('button', { name:'Compare with', exact:true }).click();
    await expect(reader.getByRole('option')).toHaveCount(8);
    await reader.getByRole('option').last().click();
    await expect(reader.locator('.compare-answer').first()).toHaveText(left!);
    await expect(reader.locator('.compare-answer').last()).not.toHaveText(right!);
    await reader.getByRole('button', { name:'Next answer' }).click();
    await expect(reader.getByRole('tabpanel', { name:'Answer' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(open).toBeFocused();
    await page.getByLabel('Search answers').fill('');
    await page.getByRole('button', { name:'Filter answers by platform' }).click();
    await page.getByRole('option', { name:'Gemini' }).click();
    await page.getByRole('button', { name:/Others instead/ }).click();
    const missed = answers.filter(a => a.platform === 'gemini' && !a.explicitRecommendation).length;
    await expect(page.locator('.answer-tally strong').first()).toHaveText(missed + ' answers');
    await first.click();
    await open.click();
    await expect(reader).toContainText('Answer 1 of ' + missed);
    await expect(reader).toContainText('Harbor Desk');
    await page.keyboard.press('Escape');
    await page.setViewportSize({width:360, height:740});
    await expect(page.getByRole('button', {name:'Filter answers by outcome'})).toContainText('Others instead');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.getByLabel('Search answers').fill('no such result');
    await page.getByRole('button', { name:'Clear filters' }).click();
    await expect(page.locator('.answer-tally')).toContainText('1080 answers');
    await page.setViewportSize({width:1440, height:950});
    store.updateProject(project.id, { ...store.project(project.id), brand: 'Pear Garden' });
    await page.reload();
    await navigate(page, 'Answers');
    await expect(page.locator('.measurement-subject')).toContainText('These results measured Workshop.');
    await page.getByRole('button', { name:/^Recommended [0-9]/ }).click();
    await first.click();
    await open.click();
    await expect(reader).toContainText('explicitly recommends Workshop.');
    await expect(reader).not.toContainText('Pear Garden');
    await page.keyboard.press('Escape');
    await navigate(page, 'Reports');
    await expect(page.getByRole('heading', {name:/Workshop was recommended in 477 of 1080 answers/})).toBeVisible();
  } finally {
    await browser.close();
    await app.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
