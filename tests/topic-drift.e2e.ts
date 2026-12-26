import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect } from '@playwright/test';
import { createApp } from '../server/app.js';
import { projectInput } from '../server/contracts.js';
import { Store } from '../server/storage.js';
import { Vault } from '../server/vault.js';
import { navigate } from '../scripts/ui-navigation.js';

test('a topic editor cannot save or delete over a prompt renamed in another window', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'opengeo-topic-drift-'));
  const store = new Store(dir);
  const vault = new Vault(dir, { encrypt: text => Buffer.from(text), decrypt: bytes => bytes.toString() });
  const { app } = await createApp(store, vault);
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    store.set('usageConsent', { enabled: false });
    store.set('onboarding', { completed: true });
    const original = 'Where is the shop?', renamed = 'Where is the nearest shop?';
    const site = store.createProject(projectInput.parse({
      domain: 'example.com', brand: 'Example', prompts: [original], promptOrigins: [{ text: original, source: 'ask' }],
      topics: [{ id: randomUUID(), name: 'Locations', prompts: [original], createdAt: new Date().toISOString() }],
    }));
    vault.set('dataforseo', { login: 'synthetic@example.com', password: 'synthetic-browser-test' });
    const origin = await app.listen({ host: '127.0.0.1', port: 0 });
    browser = await chromium.launch({ executablePath: process.env.OPENGEO_TEST_BROWSER || undefined });
    const context = await browser.newContext();
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      return url.origin === origin && !url.pathname.endsWith('/site-icon') ? route.continue() : route.abort();
    });
    const editor = await context.newPage(), other = await context.newPage();
    for (const page of [editor, other]) {
      await page.goto(origin);
      await navigate(page, 'Prompts');
    }
    const reviewer = await context.newPage();
    await reviewer.goto(origin);
    await navigate(reviewer, 'Prompts');
    await reviewer.getByRole('button', { name: 'Check this topic' }).click();
    const review = reviewer.getByRole('dialog', { name: 'Check Locations' });
    await expect(review).toBeVisible();
    await editor.locator('.prompt-group-head').getByRole('button', { name: 'Edit', exact: true }).click();
    const dialog = editor.getByRole('dialog', { name: 'Edit Locations' });
    const name = dialog.getByLabel('Topic name');
    await name.fill('Nearby shops');
    await other.getByRole('button', { name: 'Add or edit prompts' }).click();
    await other.getByRole('textbox', { name: 'Question 1' }).fill(renamed);
    await other.getByRole('button', { name: 'Save prompts' }).click();
    await expect(other.getByText(/Prompts saved/)).toBeVisible();
    const updated = store.project(site.id);
    assert.deepEqual(updated.topics[0].prompts, [renamed]);
    assert.deepEqual(updated.promptOrigins, [{ text: renamed, source: 'ask' }]);
    // Wait for the editor's workspace poll. Its local input still belongs to the original revision.
    await expect(dialog.getByRole('checkbox', { name: renamed })).toBeVisible({ timeout: 12000 });
    await expect(reviewer.getByRole('dialog', { name: 'Review the latest changes' })).toBeVisible({ timeout: 12000 });
    await expect(review).toHaveCount(0);
    await reviewer.getByRole('button', { name: 'Back to workspace' }).click();
    assert.equal(store.jobs(site.id).length, 0);
    await dialog.getByRole('button', { name: 'Save topic' }).click();
    await expect(dialog.getByRole('alert')).toContainText('Your prompts or topics changed');
    await expect(name).toHaveValue('Nearby shops');
    assert.deepEqual(store.project(site.id), updated);
    await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
    const confirmation = editor.getByRole('dialog', { name: 'Delete Locations?' });
    await confirmation.getByRole('button', { name: 'Delete topic' }).click();
    await expect(confirmation.getByRole('alert')).toContainText('Your prompts or topics changed');
    assert.deepEqual(store.project(site.id), updated);
  } finally {
    await browser?.close();
    await app.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
