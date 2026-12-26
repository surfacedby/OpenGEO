import test from "node:test";
import { createRequire } from "node:module";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, type Route } from "playwright";
import { expect } from "@playwright/test";
import { createApp } from "../server/app.js";
import { Store } from "../server/storage.js";
import { Vault } from "../server/vault.js";
import { jobInput, projectInput } from "../server/contracts.js";

test("setup waits for the actual privacy preference to load and save before completing", async () => {
  const directory = mkdtempSync(join(tmpdir(), "opengeo-consent-browser-"));
  const store = new Store(directory), previousSecret = process.env.OPENGEO_SECRET_FILE;
  writeFileSync(join(directory, "test-secret"), randomBytes(32), { mode: 0o600 });
  let vault: Vault;
  try { process.env.OPENGEO_SECRET_FILE = join(directory, "test-secret"); vault = new Vault(directory); }
  finally {
    if (previousSecret === undefined) delete process.env.OPENGEO_SECRET_FILE;
    else process.env.OPENGEO_SECRET_FILE = previousSecret;
  }
  const { app } = await createApp(store, vault, undefined, resolve("dist"));
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  let release: (() => void) | undefined;
  try {
    await app.listen({ host: "127.0.0.1", port: 0 });
    const address = app.server.address(); assert.ok(address && typeof address !== "string");
    browser = await chromium.launch({ executablePath: process.env.OPENGEO_TEST_BROWSER || undefined });
    const page = await browser.newPage();
    await page.route("**/api/projects/*/site-icon**", route => route.abort());
    const origin = "http://127.0.0.1:" + address.port;
    await page.goto(origin);
    await page.getByText("Brand name and language", { exact: true }).click();
    await page.getByRole("textbox", { name: "Website", exact: true }).fill("example.com");
    await page.getByRole("textbox", { name: "Brand name", exact: true }).fill("Example Domain");
    let held: Route | undefined;
    let setupRequests = 0;
    page.on("request", request => { if (new URL(request.url()).pathname === "/api/onboarding/start") setupRequests++; });
    const delayed = async (route: Route) => {
      held = route;
      await new Promise<void>(resolveWait => { release = resolveWait; });
      await route.continue();
    };
    await page.route("**/api/settings/usage-sharing", delayed);
    await page.getByRole("button", { name: "Save website", exact: true }).click();
    await page.getByRole("button", { name: "Review website health", exact: true }).click();
    await expect.poll(() => held?.request().method()).toBe("GET");
    const finish = page.getByRole("button", { name: "Check website health", exact: true });
    await expect(finish).toBeDisabled();
    release!();
    await expect(finish).toBeEnabled();
    await page.unroute("**/api/settings/usage-sharing", delayed);
    const refuseSave = (route: Route) => route.request().method() === "PUT" ? route.abort() : route.continue();
    await page.route("**/api/settings/usage-sharing", refuseSave);
    await page.getByRole("checkbox", { name: "Help improve OpenGEO by sharing usage", exact: true }).uncheck();
    await expect(page.getByRole("alert")).toHaveText("The change was not saved. Try again.");
    await expect(finish).toBeDisabled();
    assert.equal(setupRequests, 0);
    assert.equal(store.setting<any>("usageConsent", null), null);
    await page.unroute("**/api/settings/usage-sharing", refuseSave);
    held = undefined;
    await page.route("**/api/settings/usage-sharing", delayed);
    await page.getByRole("checkbox", { name: "Help improve OpenGEO by sharing usage", exact: true }).uncheck();
    await expect.poll(() => held?.request().method()).toBe("PUT");
    await expect(finish).toBeDisabled();
    assert.equal(setupRequests, 0);
    assert.equal(store.setting<any>("usageConsent", null), null);
    release!();
    await expect(finish).toBeEnabled();
    assert.deepEqual(store.setting("usageConsent", null), { enabled: false });
    await page.unroute("**/api/settings/usage-sharing", delayed);
    const crawl = page.getByRole("checkbox", { name: "Check up to 10,000 public pages in the background", exact: true });
    held = undefined;
    await page.route("**/api/onboarding/draft", delayed);
    await crawl.uncheck();
    await expect.poll(() => held?.request().method()).toBe("PUT");
    await expect(crawl).not.toBeChecked();
    await expect(crawl).toBeDisabled();
    await expect(page.getByRole("button", { name: "Saving…", exact: true })).toBeDisabled();
    await expect(finish).toHaveCount(0);
    assert.equal(setupRequests, 0);
    release!();
    await expect.poll(() => store.setting<{ backgroundCrawl?: boolean } | null>("setupDraft", null)?.backgroundCrawl).toBe(false);
    await expect(finish).toBeEnabled();
    await page.unroute("**/api/onboarding/draft", delayed);
    await page.reload();
    await expect(crawl).toBeVisible();
    await expect(crawl).not.toBeChecked();
    await finish.click();
    await expect(page.getByRole("heading", { name: "Overview", exact: true })).toBeVisible();
    assert.equal(setupRequests, 1);
    assert.deepEqual(store.jobs().map(job => [job.kind, job.maxPages, Boolean(job.background)]), [["audit", 100, false]]);
    assert.deepEqual(store.setting("usageConsent", null), { enabled: false });
    assert.equal((store.db.prepare("SELECT count(*) AS n FROM usage_outbox").get() as { n: number }).n, 0);
  } finally {
    release?.(); await browser?.close(); await app.close(); store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("release checks wait for a delayed usage choice and persist an opt-out before the first audit", async () => {
  const declineReviewUsage = createRequire(import.meta.url)("../scripts/review-consent.cjs");
  const directory = mkdtempSync(join(tmpdir(), "opengeo-review-consent-"));
  const store = new Store(directory);
  const vault = new Vault(directory, { encrypt: text => Buffer.from(text), decrypt: bytes => bytes.toString() });
  const { app } = await createApp(store, vault, undefined, resolve("dist"));
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  try {
    const project = store.createProject(projectInput.parse({ domain: "example.com", brand: "Example" }));
    store.set("onboarding", { completed: false });
    store.set("setupDraft", { step: 3, provider: "chatgpt", localOnly: true, projectId: project.id });
    const origin = await app.listen({ host: "127.0.0.1", port: 0 });
    browser = await chromium.launch({ executablePath: process.env.OPENGEO_TEST_BROWSER || undefined });
    const page = await browser.newPage();
    await page.route("**/api/projects/*/site-icon**", route => route.abort());
    let writes = 0;
    await page.route("**/api/settings/usage-sharing", async route => {
      if (route.request().method() === "GET") await gate;
      if (route.request().method() === "PUT") writes++;
      await route.continue();
    });
    await page.goto(origin);
    const choice = page.getByRole("checkbox", { name: "Help improve OpenGEO by sharing usage", exact: true });
    await expect(choice).toBeDisabled();
    await expect(choice).not.toBeChecked();
    const consent = declineReviewUsage(page);
    await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    assert.equal(writes, 0);
    release();
    await consent;
    assert.equal(writes, 1);
    assert.deepEqual(store.setting("usageConsent", null), { enabled: false });
    await page.getByRole("button", { name: "Check website health", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Overview", exact: true })).toBeVisible();
    assert.equal(store.jobs().length, 1);
    assert.equal((store.db.prepare("SELECT count(*) AS n FROM usage_outbox").get() as { n: number }).n, 0);
  } finally {
    release();
    await browser?.close(); await app.close(); store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a saved suggestion request requires separate retry and account approvals after a connection change", async () => {
  const directory = mkdtempSync(join(tmpdir(), "opengeo-approval-browser-"));
  const store = new Store(directory);
  const vault = new Vault(directory, { encrypt: text => Buffer.from(text), decrypt: bytes => bytes.toString() });
  const { app, runner } = await createApp(store, vault, undefined, resolve("dist"));
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    const project = store.createProject(projectInput.parse({ domain: "example.com", brand: "Example" }));
    vault.set("openrouter", { key: "synthetic-previous" });
    const audit = store.enqueue(jobInput.parse({ kind: "audit", projectId: project.id }), "site");
    store.updateJob(audit.id, { status: "completed" });
    const job = store.enqueue(jobInput.parse({
      kind: "discover", projectId: project.id, provider: "openrouter", auditJobId: audit.id, maxCostUsd: 0.5,
    }), "suggestions");
    store.setStep(job.id, "suggestions", "started");
    store.set("setupDraft", { step: 2, provider: "openrouter", localOnly: false, projectId: project.id, discoveryJobId: job.id });
    vault.set("openrouter", { key: "synthetic-replacement" });
    await runner.tick();
    assert.equal(store.job(job.id).error, "connection_changed");
    await app.listen({ host: "127.0.0.1", port: 0 });
    const address = app.server.address(); assert.ok(address && typeof address !== "string");
    browser = await chromium.launch({ executablePath: process.env.OPENGEO_TEST_BROWSER || undefined });
    const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
    const origin = "http://127.0.0.1:" + address.port;
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      return url.origin === origin && !url.pathname.endsWith("/site-icon") ? route.continue() : route.abort();
    });
    await page.goto(origin);
    const review = page.getByRole("form", { name: "Review question suggestions" });
    const submit = review.getByRole("button", { name: "Resume suggestions" });
    const approval = review.getByRole("checkbox", { name: /current OpenRouter connection/ });
    await expect(approval).toBeVisible();
    await submit.click();
    assert.equal(store.job(job.id).status, "paused");
    await review.getByRole("checkbox", { name: /reviewed provider activity/ }).check();
    await submit.click();
    await expect(approval).toBeFocused();
    assert.equal(store.job(job.id).status, "paused");
    await approval.check();
    await submit.click();
    await expect.poll(() => store.job(job.id).status).toBe("queued");
    assert.equal(JSON.parse(store.step(job.id, "connection")!.body!), vault.connectionId("openrouter"));
    assert.equal(store.step(job.id, "suggestions")?.state, "approved-retry");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  } finally {
    await browser?.close(); await app.close(); store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
