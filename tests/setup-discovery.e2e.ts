import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { expect } from "@playwright/test";
import { createApp } from "../server/app.js";
import { Store } from "../server/storage.js";
import { Vault } from "../server/vault.js";
import type { SetupDraft } from "../server/contracts.js";

async function startSetup(t: test.TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "opengeo-setup-discovery-"));
  const store = new Store(directory);
  store.set("usageConsent", { enabled: false });
  const vault = new Vault(directory, { encrypt: text => Buffer.from(text), decrypt: bytes => bytes.toString() });
  vault.set("chatgpt", { active: "local", profiles: [{ id: "local", email: "owner@example.com",
    access_token: "synthetic-token", expiresAt: Date.now() + 3600000, scopes: ["chatgpt.tokens.use.direct"], planWelcomeAcknowledged: true }] });
  const { app } = await createApp(store, vault, undefined, resolve("dist"));
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  t.after(async () => {
    await browser?.close();
    await app.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const origin = await app.listen({ host: "127.0.0.1", port: 0 });
  browser = await chromium.launch({ executablePath: process.env.OPENGEO_TEST_BROWSER || undefined });
  const page = await browser.newPage({ viewport: { width: 1280, height: 920 } });
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    return url.origin === origin && !url.pathname.endsWith("/site-icon") ? route.continue() : route.abort();
  });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const draft = () => store.setting<SetupDraft | null>("setupDraft", null);
  async function screenshot(file: string) {
    if (process.env.OPENGEO_REVIEW_SCREENSHOTS)
      await page.screenshot({ path: join(process.env.OPENGEO_REVIEW_SCREENSHOTS, file), fullPage: true });
  }
  await page.goto(origin);
  await page.getByRole("textbox", { name: "Website", exact: true }).fill("example.com");
  await expect(page.getByRole("checkbox", { name: /Use my ChatGPT plan/ })).toBeChecked();
  await button("Save website").click();
  await expect(page.getByText("Reading your website before suggesting questions", { exact: true })).toBeVisible();
  const discovery = store.job(draft()!.discoveryJobId!);
  assert.equal(discovery.provider, "chatgpt");
  assert.equal(discovery.maxCostUsd, 0);
  return { store, page, draft, discovery, button, screenshot };
}

test("a deleted suggestion stays out of the tracked list when setup is restored", async t => {
  const { store, page, draft, discovery, button } = await startSetup(t);
  const text = "Where can I rent a bike with a child seat?";
  store.updateJob(discovery.auditJobId!, { status: "completed" });
  store.updateJob(discovery.id, { status: "completed", result: { pagesRead: 1, questions: [{ text, sources: [] }] } });
  const field = page.getByRole("textbox", { name: "Question 1", exact: true });
  await expect(field).toHaveText(text);
  await button("Delete question 1").click();
  await expect.poll(() => draft()?.questionRows).toEqual([]);
  await page.reload();
  await expect(page.getByRole("region", { name: "Suggested questions" })).toBeVisible();
  await expect(field).toHaveCount(0);
  await expect(button("Review check")).toBeDisabled();
  await button("Add 1 question").click();
  await expect(field).toHaveText(text);
  await expect.poll(() => draft()?.questionRows?.[0]?.source).toBe("suggestion");
  assert.deepEqual(store.project(discovery.projectId).prompts, []);
  assert.equal(store.jobs().filter(job => job.kind === "discover").length, 1);
});

test("clearing the last question during discovery leaves incoming suggestions for review", async t => {
  const { store, page, draft, discovery, button } = await startSetup(t);
  await button("Add a question").click();
  const field = page.getByRole("textbox", { name: "Question 1", exact: true });
  await field.fill("What does a day rental cost?");
  await button("Delete question 1").click();
  await expect.poll(() => draft()?.questionRows).toEqual([]);
  store.updateJob(discovery.auditJobId!, { status: "completed" });
  store.updateJob(discovery.id, { status: "completed", result: { pagesRead: 1, questions: [
    { text: "Are child seats included?", sources: [] },
  ] } });
  await expect(page.getByRole("region", { name: "Suggested questions" })).toBeVisible();
  await expect(field).toHaveCount(0);
  await expect(button("Review check")).toBeDisabled();
  await button("Add 1 question").click();
  await expect(field).toHaveText("Are child seats included?");
});

test("website setup finds questions alongside owner edits and only follows selected competitor websites", async t => {
  const { store, page, draft, discovery, button, screenshot } = await startSetup(t);
  const manual = "How do I book a one-way bike rental?";
  await button("Add a question").click();
  await page.getByRole("textbox", { name: "Question 1", exact: true }).fill(manual);
  await expect.poll(() => draft()?.questionRows?.[0]?.text).toBe(manual);
  const first = "Where can I hire a bike with a child seat?";
  const second = "Can I have bikes delivered to my hotel?";
  const third = "How do I choose between an e-bike and a city bike for a weekend trip?";
  store.updateJob(discovery.auditJobId!, { status: "completed" });
  store.updateJob(discovery.id, { status: "completed", result: {
    pagesRead: 5, questions: [manual.toUpperCase(), first, second, third].map(text => ({ text, sources: [] })),
  } });
  const suggestions = page.getByRole("region", { name: "Suggested questions" });
  await expect(suggestions.getByRole("checkbox")).toHaveCount(3);
  await suggestions.getByRole("checkbox", { name: second }).uncheck();
  await screenshot("setup-questions.png");
  await button("Add 2 questions").click();
  await expect.poll(() => draft()?.questionRows?.length).toBe(3);
  await page.reload();
  await expect(page.getByRole("textbox", { name: "Question 1", exact: true })).toHaveText(manual);
  await button("Review check").click();
  await expect(page.getByText("Found automatically", { exact: true })).toBeVisible();
  const projectId = discovery.projectId;
  assert.deepEqual(store.project(projectId).prompts, [manual, first, third]);
  await button("Check my questions").click();
  await expect(button("Open dashboard")).toBeVisible();
  const check = store.job(draft()!.checkJobId!);
  assert.equal(check.discoverCompetitors, true);
  const quote = "I recommend Park Bikes for their child seats.";
  store.updateJob(check.id, { status: "completed", result: {
    competitors: [
      { name: "City Cycle", domain: "city.example", observationIds: ["a"], reason: "Offers one-way bike rentals." },
      { name: "Beach Bikes", domain: "beach.example", observationIds: ["b"], reason: "Offers electric bikes for weekend trips." },
    ],
    namedAlternatives: [{ observationId: "c", name: "Park Bikes", quote }],
  } });
  await button("Select all (2)").click();
  await page.getByRole("checkbox", { name: /Beach Bikes/ }).uncheck();
  await page.getByText("Park Bikes", { exact: true }).click();
  await expect(page.getByText(quote, { exact: true })).toBeVisible();
  await expect(page.getByRole("checkbox", { name: /Park Bikes/ })).toHaveCount(0);
  assert.deepEqual(store.project(projectId).competitors, []);
  await screenshot("setup-competitors.png");
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await screenshot("setup-competitors-mobile.png");
  await button("Open dashboard").click();
  await expect.poll(() => draft()).toBeNull();
  assert.deepEqual(store.project(projectId).competitors, ["city.example"]);
  assert.equal(store.jobs().filter(job => job.kind === "discover").length, 1);
  assert.equal(store.jobs().filter(job => job.kind === "measure").length, 1);
});
