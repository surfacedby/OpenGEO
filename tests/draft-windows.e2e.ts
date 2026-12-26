import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { expect } from '@playwright/test';
import { chromium, type Page } from 'playwright';
import { createApp } from '../server/app.js';
import { jobInput, projectInput } from '../server/contracts.js';
import { Store } from '../server/storage.js';
import { Vault } from '../server/vault.js';

test('a second draft window can preview, recover the latest text and take over without losing either edit', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opengeo-draft-windows-'));
  const store = new Store(dir);
  const vault = new Vault(dir, { encrypt: text => Buffer.from(text), decrypt: bytes => bytes.toString() });
  const { app } = await createApp(store, vault, undefined, resolve('dist'));
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    store.set('usageConsent', { enabled: false });
    store.set('onboarding', { completed: true });
    const { id: projectId } = store.createProject(projectInput.parse({ domain: 'example.com', brand: 'Example' }));
    const job = store.enqueue(jobInput.parse({ kind: 'content', projectId }), randomUUID());
    const draft = { id: randomUUID(), topic: 'Store hours', brief: 'List opening times by day.', markdown: 'Original hours', createdAt: new Date().toISOString(), locale: 'en-US', sourceEvidence: [] };
    store.put('content', projectId, job.id, draft);
    store.updateJob(job.id, { status: 'completed' });
    const recovery = () => store.previewContentRecovery(projectId, draft.id);
    const saved = () => store.artifacts<typeof draft>(projectId, 'content')[0].markdown;
    const origin = await app.listen({ host: '127.0.0.1', port: 0 });
    browser = await chromium.launch({ executablePath: process.env.OPENGEO_TEST_BROWSER || undefined });
    const context = await browser.newContext();
    context.setDefaultTimeout(7000);
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      return url.origin === origin && !url.pathname.endsWith('/site-icon') ? route.continue() : route.abort();
    });
    const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
    const editor = (page: Page) => page.getByRole('textbox', { name: 'Draft for Store hours' });
    async function open() {
      const page = await context.newPage();
      await page.goto(origin);
      await button(page, 'Content').click();
      await button(page, 'Open draft: Store hours').click();
      return page;
    }
    const first = await open();
    await button(first, 'Edit Markdown').click();
    await editor(first).fill('Open at nine');
    await expect.poll(() => recovery().recovery?.markdown).toBe('Open at nine');
    const original = recovery();
    const second = await open();
    await expect(button(second, 'Restore to editor')).toBeEnabled();
    assert.deepEqual(recovery(), original);

    await editor(first).fill('Open at ten');
    await expect.poll(() => recovery().recovery?.markdown).toBe('Open at ten');
    await button(second, 'Restore to editor').click();
    await expect(second.getByRole('alert')).toContainText('This draft changed in another window');
    assert.equal(recovery().recovery.markdown, 'Open at ten');
    await button(second, 'Reopen draft').click();
    await button(second, 'Restore to editor').click();
    await expect(editor(second)).toHaveValue('Open at ten');
    await editor(second).fill('Open at ten on Mondays');
    await expect.poll(() => recovery().recovery?.markdown).toBe('Open at ten on Mondays');
    const protectedEdit = recovery();
    await expect(first.getByText(/Another window took over this draft/)).toBeVisible();

    await editor(first).fill('Closed on Fridays');
    await expect(first.getByRole('alert')).toContainText('opened or saved elsewhere');
    await button(first, 'Overview').click();
    const prompt = first.getByRole('dialog', { name: 'Save your changes?' });
    await button(first, 'Save and continue').click();
    await expect(prompt.getByRole('alert')).toContainText('Another window now owns this draft');
    await button(first, 'Discard changes').click();
    await expect(prompt.getByRole('alert')).toContainText('Its edits were kept');
    const exported = first.waitForEvent('download');
    await button(first, 'Export my edits').click();
    assert.equal(readFileSync(await (await exported).path(), 'utf8'), 'Closed on Fridays');
    await button(first, 'Leave without saving').click();
    await expect(first.getByRole('heading', { name: 'Overview', exact: true })).toBeVisible();
    assert.deepEqual(recovery(), protectedEdit);
    assert.equal(saved(), draft.markdown);
    assert.equal(store.artifacts(projectId, 'revision').length, 0);
    await button(second, 'Save draft').click();
    await expect(second.getByText('Draft saved.', { exact: true })).toBeVisible();
    assert.equal(saved(), 'Open at ten on Mondays');
    assert.equal(recovery().recovery, null);
    assert.deepEqual(store.artifacts<typeof draft>(projectId, 'revision').map(row => row.markdown), [draft.markdown]);
  } finally {
    await browser?.close();
    await app.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
