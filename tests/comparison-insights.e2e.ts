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
import { parsePage } from '../server/audit.js';
import { navigate } from '../scripts/ui-navigation.js';
import { importProject } from '../server/import.js';

test('topic comparisons require covering checks and honor the selected websites after import', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'opengeo-comparison-topic-'));
  const store = new Store(directory);
  const vault = new Vault(directory, { encrypt: text => Buffer.from(text), decrypt: bytes => bytes.toString() });
  const { app } = await createApp(store, vault);
  const browser = await chromium.launch({ executablePath: process.env.OPENGEO_TEST_BROWSER || undefined });
  try {
    store.set('onboarding', { completed: true });
    store.set('usageConsent', { enabled: false });
    store.set('cachedWebsiteIcons', false);
    const prompts = ['Which desks?', 'Which rooms?', 'Which cities?'];
    const now = new Date().toISOString();
    const project = { id: randomUUID(), createdAt: now, ...projectInput.parse({
      brand: 'Workshop', domain: 'example.com', competitors: ['example.org', 'example.net'], prompts,
      topics: [
        { id: randomUUID(), name: 'Expansion', createdAt: now, prompts },
        { id: randomUUID(), name: 'Offices', createdAt: now, prompts: prompts.slice(0, 2), competitors: ['example.org'] },
      ],
    }) };
    const runs = [1, 2].map(count => {
      const job = { id: randomUUID(), ...jobInput.parse({ projectId: project.id, kind: 'measure', provider: 'chatgpt' }),
        createdAt: now, updatedAt: now, spentUsd: 0, status: 'completed' as const, step: 0, progress: '', error: null, result: null };
      const questions = prompts.slice(0, count);
      const answers: Observation[] = questions.map(prompt => ({
        id: randomUUID(), projectId: project.id, jobId: job.id, prompt, provider: 'chatgpt', model: 'fixture',
        platform: 'chat_gpt', answer: 'Visit example.com for details.', citations: [{ url: 'https://example.net/desks' }],
        mentioned: true, cited: false, locale: 'en-US', observedAt: now, surface: 'api', costUsd: 0,
      }));
      return { answers, check: { id: job.id, kind: job.kind, provider: job.provider, platform: job.platform,
        createdAt: now, updatedAt: now, spentUsd: 0, status: job.status, result: {
          metrics: summarize(answers, count), comparisonKey: comparisonKey({ ...project, prompts: questions }, job, answers),
        } } };
    });
    importProject(store, { format: 'opengeo-project', version: 1, exportedAt: now, project,
      jobs: runs.map(run => run.check), observations: runs.flatMap(run => run.answers), pages: [], findings: [], content: [] });
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    const page = await browser.newPage({ viewport: { width: 1440, height: 950 } });
    await page.route('**/*', route => new URL(route.request().url()).origin === address ? route.continue() : route.abort());
    await page.goto(address);
    await navigate(page, 'Competitors');
    const selector = page.getByRole('button', { name: 'Topic', exact: true });
    const gallery = page.locator('.rival-gallery');
    await expect(gallery).toContainText('example.net');
    await selector.click();
    await page.getByRole('option', { name: /^Expansion/ }).click();
    await expect(page.getByText('No check covers this topic yet')).toBeVisible();
    await expect(gallery).toHaveCount(0);
    await selector.click();
    await page.getByRole('option', { name: /^Offices/ }).click();
    await expect(gallery).toContainText('example.org');
    await expect(gallery).not.toContainText('example.net');
    await expect(page.locator('.competitor-ranking-row')).toHaveCount(1);
    await expect(page.locator('.competitor-summary')).toContainText('2 saved answers');
    await page.getByRole('button', { name: 'Comparison check' }).click();
    await expect(page.getByRole('option')).toHaveCount(1);
  } finally {
    await browser.close();
    await app.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test('competitor cells, source flow, platform evidence and page groups follow saved data', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'opengeo-comparisons-'));
  const store = new Store(directory);
  const vault = new Vault(directory, { encrypt: text => Buffer.from(text), decrypt: bytes => bytes.toString() });
  const { app } = await createApp(store, vault);
  const browser = await chromium.launch({ executablePath: process.env.OPENGEO_TEST_BROWSER || undefined });
  try {
    store.set('onboarding', { completed: true });
    store.set('usageConsent', { enabled: false });
    store.set('cachedWebsiteIcons', false);
    const prompts = ['Which workspace for teams?', 'Where to go for a day?'];
    const topics = prompts.map((prompt, i) => ({ id: randomUUID(), name: i ? 'Day passes' : 'Team rooms',
      prompts: [prompt], targetUrls: [], competitors: [], status: 'active', createdAt: new Date().toISOString() }));
    const project = store.createProject(projectInput.parse({ domain: 'example.com', brand: 'Workshop', prompts, competitors: ['example.org'], topics }));
    const job = store.enqueue(jobInput.parse({ projectId: project.id, kind: 'measure', provider: 'console' }), randomUUID());
    const answers: Observation[] = prompts.map((prompt, index) => ({
      id: randomUUID(), projectId: project.id, jobId: job.id, prompt, provider: 'console', model: 'fixture',
      platform: index ? 'gemini' : 'chat_gpt', answer: index ? 'I recommend Harbor Desk for a day pass.' : 'A team office.',
      namedInAnswer: false, explicitRecommendation: false, otherChoices: index ? ['Harbor Desk'] : undefined,
      citations: [{ url: 'https://example.org/team' }, ...(index ? [{ url: 'https://example.com/day' }] : [])],
      mentioned: !!index, cited: !!index, locale: 'en-US', observedAt: new Date().toISOString(), surface: 'api', costUsd: 0,
    }));
    for (const answer of answers) store.put('observation', project.id, job.id, answer);
    store.setStep(job.id, 'project', 'done', project);
    store.updateJob(job.id, { status: 'completed', requestedAnswers: 2, result: { metrics: summarize(answers, 2), comparisonKey: comparisonKey(project,job,answers) } });
    const audit = store.enqueue(jobInput.parse({ projectId: project.id, kind: 'audit' }), randomUUID());
    for (const path of ['blog/guide', 'products/rooms'])
      store.put('page', project.id, audit.id, parsePage('https://example.com/' + path, 200, '<title>' + path + '</title>'));
    store.updateJob(audit.id, { status: 'completed', result: { pages: 2 } });
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    const page = await browser.newPage({ viewport: { width: 1440, height: 950 } });
    await page.route('**/*', route => new URL(route.request().url()).origin === address ? route.continue() : route.abort());
    await page.goto(address);
    await navigate(page, 'Overview');
    await expect(page.locator('.question-openings')).toContainText(prompts[0]);
    await expect(page.locator('.question-openings')).not.toContainText(prompts[1]);
    const harbor = page.locator('.pick-rates').getByRole('button', { name:/Harbor Desk/ });
    await expect(harbor.locator('.site-icon')).toHaveAttribute('data-initial','H');
    await expect(harbor.locator('img')).toHaveCount(0);
    // The name alone cannot authorize a website. A matching review connects it to an existing citation.
    const roleReview = store.enqueue(jobInput.parse({ projectId:project.id, kind:'competitors', provider:'chatgpt', measurementJobId:job.id }), randomUUID());
    store.updateJob(roleReview.id, { status:'completed', result: { competitors:[{
      name:'Harbor Desk', domain:'example.org', observationIds:[answers[1].id], role:'competitor',
    }] } });
    const iconPath = '/api/projects/' + project.id + '/site-icon?domain=example.org';
    // The reserved fixture host has no reliable icon. Serve static bytes only at the scoped image URL.
    await page.route(address + iconPath, route => route.fulfill({ path:'assets/app-icon.png', contentType:'image/png' }));
    await page.reload();
    await navigate(page,'Overview');
    await expect(harbor.locator('img')).toHaveAttribute('src','/api/projects/' + project.id + '/site-icon?domain=example.org');
    for (const width of [1440, 390, 320, 1440]) {
      await page.setViewportSize({ width, height: 950 });
      const labels = page.locator('.pick-rates strong');
      await expect(labels).toHaveCount(2);
      assert.equal(await labels.evaluateAll(nodes => nodes.every(node => node.clientWidth >= 90)), true, 'Names need room to read on every screen');
      assert.equal(await page.locator('main').evaluate(node => node.scrollWidth <= node.clientWidth), true);
      assert.equal(await page.locator('.heat-scroll').evaluate(node => node.scrollWidth <= node.clientWidth), true);
    }
    await page.locator('.pick-rates').getByRole('button', { name: /Harbor Desk/ }).click();
    await expect(page.locator('.answer-cluster .answer-open')).toHaveCount(1);
    await expect(page.locator('.answer-preview')).toContainText('I recommend Harbor Desk for a day pass.');
    await navigate(page, 'Overview');
    const cards = page.locator('.measure-select');
    await expect(cards.getByRole('button', {name:/Named in answers/})).toContainText('0 of 2 answers');
    await expect(cards.getByRole('button', {name:/Recommended/})).toContainText('0 of 2 answers');
    await cards.getByRole('button', {name:/Website cited/}).click();
    await expect(cards.getByRole('button', {name:/Website cited/})).toContainText('1 of 2 answers');
    await navigate(page, 'Visibility');
    const chart = page.locator('.visibility-chart');
    await expect(chart.locator('.chart-readout')).toContainText('Brand presence 50.0%');
    for (const label of ['Named in answers', 'Recommended']) {
      await page.getByRole('button', { name: 'Chart measure' }).click();
      await page.getByRole('option', { name: new RegExp('^' + label) }).click();
      await expect(chart.locator('.chart-readout')).toContainText(label + ' 0.0%');
      await expect(chart.locator('.chart-readout')).toContainText('Citations 50.0%');
      await expect(chart.locator('.chart-data th').nth(1)).toHaveText(label);
    }
    await navigate(page, 'Prompts');
    await expect(page.locator('.prompt-group-head')).toHaveCount(2);
    await expect(page.getByRole('button', { name: 'Connect for AI checks', exact: true })).toHaveCount(1);
    await expect(page.locator('.prompt-result')).toContainText(['0 mentions / 0 citations', '0 mentions / 1 citation']);
    const results = page.getByRole('group', { name: 'Filter questions by result' });
    await results.getByRole('button', { name: /^Cited your site/ }).click();
    await expect(page.locator('.tracked-prompt-list > li')).toHaveCount(1);
    await expect(page.locator('.tracked-prompt-list')).toContainText(prompts[1]);
    await results.getByRole('button', { name: /^Without answers/ }).click();
    await expect(page.locator('.tracked-prompt-list > li')).toHaveCount(0);
    await page.getByRole('button', { name: 'Clear filters', exact: true }).click();
    await expect(page.locator('.tracked-prompt-list > li')).toHaveCount(2);
    const topicFilter = page.getByRole('button', { name: 'Prompt topic', exact: true });
    await topicFilter.click();
    await page.getByRole('option', { name: /^Day passes/ }).click();
    await expect(page.locator('.tracked-prompt-list > li')).toHaveCount(1);
    await expect(page.locator('.tracked-prompt-list')).toContainText(prompts[1]);
    await page.getByRole('textbox', { name: 'Search tracked prompts' }).fill(prompts[0]);
    await page.getByRole('button', { name: 'Clear filters', exact: true }).click();
    await expect(page.locator('.tracked-prompt-list > li')).toHaveCount(2);
    await navigate(page, 'Reports');
    const [csv] = await Promise.all([page.waitForEvent('download'),page.getByRole('button', {name:'Download CSV'}).click()]);
    let contents = '';
    for await (const bytes of await csv.createReadStream()) contents += bytes;
    assert.equal(contents.trim().split('\r\n').length, 2);
    assert.match(contents.trim(), /,2,2,0,50\.00,0\.00,0\.00,50\.00$/);
    await csv.delete();
    await navigate(page, 'Competitors');
    await expect(page.getByRole('heading', { name: 'Who gets recommended?' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Compare with Harbor Desk' })).toHaveAttribute('aria-pressed', 'true');
    await page.locator('.rival-grid [data-result="otherOnly"]').click();
    await expect(page.getByRole('dialog')).toContainText('I recommend Harbor Desk for a day pass.');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Website citations', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Who gets cited?' })).toBeVisible();
    await expect(page.locator('.competitor-own-benchmark input[type=file]')).toHaveCount(0);
    await expect(page.locator('.rival-grid [aria-label="No saved answer"]')).toHaveCount(2);
    await page.locator('.rival-grid [data-result="otherOnly"]').click();
    await expect(page.getByRole('dialog')).toContainText('A team office.');
    await expect(page.getByRole('dialog')).not.toContainText('I recommend Harbor Desk for a day pass.');
    await page.keyboard.press('Escape');
    await navigate(page, 'Sources');
    const scope = page.getByLabel('Current measurement scope');
    await expect(scope.getByText('2 platforms', { exact: true })).toBeVisible();
    await expect(scope.getByText('ChatGPT', { exact: true })).toHaveCount(0);
    await scope.getByText('About this check').click();
    await expect(scope.getByText('Answers from ChatGPT and Gemini.', { exact: true })).toBeVisible();
    await scope.getByText('About this check').click();
    await expect(page.locator('.source-flow > svg path')).toHaveCount(3);
    await expect(page.locator('.source-leader')).toContainText('1 answer links');
    await page.getByRole('tab', { name: 'By AI platform' }).click();
    await expect(page.locator('.platform-card')).toHaveCount(2);
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await page.locator('.platform-card').filter({ hasText: 'Gemini' }).getByRole('button', { name: /example.org/ }).click();
    await expect(page.getByText('I recommend Harbor Desk for a day pass.', { exact: true }).first()).toBeVisible();
    await navigate(page, 'Pages');
    await page.getByRole('button', { name: 'Filter by Products' }).click();
    await expect(page.locator('.page-title-button')).toHaveText(['products/rooms']);
    await page.getByRole('button', { name: 'Show all page types' }).click();
    await expect(page.locator('.page-title-button')).toHaveCount(2);
    await expect(page.locator('.page-collections input[type=file]')).toHaveCount(0);

    // A second check covers the same prompt on both platforms, so its reader can compare answers.
    const comparison = store.enqueue(jobInput.parse({ projectId: project.id, kind: 'measure', provider: 'console' }), randomUUID());
    const paired = answers.map(answer => ({ ...answer, id: randomUUID(), jobId: comparison.id, prompt: prompts[0] }));
    paired[0].cached = true;
    paired.push({ ...answers[1], id: randomUUID(), jobId: comparison.id, answer: 'A day pass.', citations: [], cited: false, mentioned: false, otherChoices: undefined });
    for (const answer of paired) store.put('observation', project.id, comparison.id, answer);
    store.setStep(comparison.id, 'project', 'done', project);
    store.updateJob(comparison.id, { status: 'completed', requestedAnswers: paired.length, result: {
      metrics: summarize(paired, paired.length), comparisonKey: comparisonKey(project, comparison, paired),
    } });
    const inventory = store.enqueue(jobInput.parse({ projectId: project.id, kind: 'audit' }), randomUUID());
    const paths = ['products/rooms', ...Array.from({ length: 21 }, (_, i) => 'blog/day-pass-' + i)];
    for (const path of paths)
      store.put('page', project.id, inventory.id, parsePage('https://example.com/' + path, 200, '<title>' + path + '</title>'));
    store.updateJob(inventory.id, { status: 'completed', result: { pages: paths.length } });
    await page.reload();
    await navigate(page, 'Answers');
    const cluster = page.locator('.answer-cluster').filter({ hasText: prompts[0] });
    for (const unit of ['1 source', '2 sources']) {
      const sources = cluster.getByRole('img', { name: unit, exact: true });
      await expect(sources.locator('.source-unit')).toBeVisible();
      await expect(sources).toHaveText(unit);
    }
    await expect(cluster.getByText('Reused answer, original date unknown')).toBeVisible();
    const opener = cluster.getByRole('button', { name: 'Read full answer and sources' }).first();
    await opener.focus();
    await page.keyboard.press('Enter');
    const reader = page.getByRole('dialog', { name: 'Answer and sources' });
    await expect(reader.getByRole('button', { name: 'Close dialog' })).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(reader.getByRole('button', { name: 'Compare 2 answers' })).toBeFocused();
    await page.keyboard.press('Enter');
    const compare = reader.getByRole('tab', { name: /Compare/ });
    await expect(compare).toBeFocused();
    await expect(compare).toHaveAttribute('aria-selected', 'true');
    await expect(reader.locator('.compare-answer')).toHaveCount(2);
    await page.keyboard.press('Escape');
    await expect(opener).toBeFocused();

    // Two visible links can belong to one answer. Other answers from that platform stay out.
    await navigate(page, 'Sources');
    const flow = page.locator('.source-flow');
    const gemini = flow.getByRole('button', { name: /Read 1 answer from Gemini/ });
    await expect(gemini).toContainText('2 citations');
    const counts = page.locator('.citation-breakdown');
    await counts.locator('summary').click();
    const geminiLinks = counts.locator('section').filter({ hasText: 'Gemini' }).getByRole('button');
    await expect(geminiLinks).toHaveCount(2);
    await page.getByRole('textbox', { name: 'Search sources' }).fill('example.com');
    await expect(gemini).toContainText('1 citation');
    await expect(geminiLinks).toHaveCount(1);
    await expect(geminiLinks).toContainText('example.com');
    await expect(geminiLinks).toContainText('1 answer');
    await page.getByRole('button', { name: 'See your cited pages and prompts' }).click();
    const ownSource = page.getByRole('dialog', { name: 'example.com' });
    await expect(ownSource).toContainText('/day');
    await ownSource.getByRole('tab', { name: /Prompts/ }).click();
    await expect(ownSource).toContainText(prompts[0]);
    await expect(ownSource).not.toContainText(prompts[1]);
    await page.keyboard.press('Escape');
    await expect(ownSource).toHaveCount(0);
    await expect(flow.getByRole('button', { name: /ChatGPT did not cite/ })).toBeDisabled();
    await gemini.click();
    await expect(page.locator('.answer-cluster .answer-open')).toHaveCount(1);
    await expect(page.locator('.answer-preview')).toContainText('I recommend Harbor Desk for a day pass.');

    await navigate(page, 'Pages');
    await page.getByRole('button', { name: 'Filter by Articles' }).click();
    const heading = page.locator('.page-group-heading');
    const titles = page.locator('.page-title-button');
    await expect(heading).toHaveCount(1);
    await expect(heading).toBeInViewport();
    const visited = new Set(await titles.allTextContents());
    for (const expected of [10, 1]) {
      await page.getByRole('button', { name: 'Next Articles pages' }).click();
      await expect(titles).toHaveCount(expected);
      await expect(heading).toBeFocused();
      await expect(page.locator('.topbar')).toBeInViewport({ ratio: 1 });
      await expect(titles.first()).toBeInViewport({ ratio: 1 });
      for (const title of await titles.allTextContents()) visited.add(title);
    }
    assert.deepEqual([...visited].sort(), paths.slice(1).sort());

    // A restored legacy check has saved citation flags but no project snapshot.
    store.db.prepare("DELETE FROM steps WHERE job_id=? AND step='project'").run(comparison.id);
    store.updateProject(project.id, projectInput.parse({ brand: project.brand, domain: 'example.net', prompts, competitors: project.competitors, topics }));
    await page.reload();
    await navigate(page, 'Competitors');
    await expect(page.getByRole('button', { name: 'Review website roles' })).toBeDisabled();
    await page.getByRole('button', { name: 'Website citations', exact: true }).click();
    const savedSite = page.getByRole('button', { name: 'Inspect answers for Tracked website' });
    await expect(savedSite).toContainText('1 of 3 answers');
    await page.getByRole('button', { name: /To review/ }).click();
    await expect(page.locator('.competitor-table-intro')).toContainText('Run a new check');
    await savedSite.click();
    await expect(page.getByRole('dialog')).toContainText('I recommend Harbor Desk for a day pass.');
    await expect(page.getByRole('dialog')).not.toContainText('A team office.');
  } finally {
    await browser.close();
    await app.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
