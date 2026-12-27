import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, expect } from "@playwright/test";
import { navigate } from "../scripts/ui-navigation.js";
import { createApp } from "../server/app.js";
import { projectInput } from "../server/contracts.js";
import { Store } from "../server/storage.js";
import { Vault } from "../server/vault.js";

async function openWorkspace(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), "opengeo-price-editor-"));
  const store = new Store(directory);
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  store.createProject(projectInput.parse({ domain: "example.com", brand: "Example", prompts: ["Where can I compare plans?", "Which tools export reports?"] }));
  store.set("onboarding", { completed: true });
  store.set("usageConsent", { enabled: false });
  store.set("measurementRequestEstimateUsd", .01);
  const vault = new Vault(directory, { encrypt: value => Buffer.from(value), decrypt: bytes => bytes.toString() });
  vault.set("dataforseo", { login: "first", password: "test-only" });
  const { app } = await createApp(store, vault);
  t.after(() => app.close());
  const address = await app.listen({ host: "127.0.0.1", port: 0 });
  const browser = await chromium.launch({ executablePath: process.env.OPENGEO_TEST_BROWSER || undefined });
  t.after(() => browser.close());
  t.mock.method(globalThis, "fetch", async (url: string) => {
    if (String(url) === "https://api.dataforseo.com/v3/ai_optimization/chat_gpt/llm_responses/models")
      return Response.json({ status_code: 20000, tasks: [{ result: [{ model_name: "test-model", web_search_supported: true }] }] });
    assert.equal(String(url), "https://api.dataforseo.com/v3/appendix/user_data");
    return Response.json({ status_code: 20000, tasks: [{ status_code: 20000 }] });
  });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.route("**/*", route => new URL(route.request().url()).origin === address && !route.request().url().includes("/site-icon")
    ? route.continue() : route.abort());
  await page.goto(address);
  return { store, vault, page };
}

test("an open DataForSEO editor cannot silently switch to another account or price", async t => {
  const { store, vault, page } = await openWorkspace(t);
  await navigate(page, "App settings");
  const card = page.locator(".provider-card.dataforseo");
  const filters = page.getByRole("group", { name: "Filter connections" });
  await filters.getByRole("button", { name: /^Connected/ }).click();
  await expect(card).toBeVisible();
  await expect(page.locator(".provider-card")).toHaveCount(1);
  await card.getByRole("button", { name: "Manage", exact: true }).click();
  const estimate = card.getByLabel("Spending estimate per answer (USD)", { exact: true });
  await expect(estimate).toHaveValue("0.01");
  await estimate.fill("0.05");
  await filters.getByRole("button", { name: /^All services/ }).click();
  await page.getByRole("button", { name: "Keep editing" }).click();
  await expect(estimate).toHaveValue("0.05");

  // Hold only this tab's submitted edit while another window replaces the account.
  const submitted = page.waitForRequest("**/api/settings/measurement-estimate");
  let resume!: () => void;
  const blocked = new Promise<void>(resolve => { resume = resolve; });
  await page.route("**/api/settings/measurement-estimate", async route => { await blocked; await route.continue(); }, { times: 1 });
  const original = store.connectionRevisions();
  const response = page.waitForResponse("**/api/settings/measurement-estimate");
  await card.getByRole("button", { name: "Save estimate" }).click();
  try {
    assert.deepEqual((await submitted).postDataJSON().expectedConnections, original);
    const replacement = await page.evaluate(async expectedConnections => (await fetch("/api/providers", {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ provider: "dataforseo", login: "second", password: "test-only", expectedConnections }),
    })).status, original);
    assert.equal(replacement, 200);
  } finally { resume(); }
  assert.equal((await response).status(), 409);
  const review = card.getByRole("button", { name: "Review current settings" });
  await expect(review).toBeVisible();
  await expect(card.getByRole("button", { name: "Disconnect" })).toHaveCount(0);
  assert.equal(store.setting("measurementRequestEstimateUsd", 0), 0);
  await review.click();
  await expect(estimate).toHaveValue("");
  await estimate.fill("0.03");
  await card.getByRole("button", { name: "Save estimate" }).click();
  await expect(card.getByText(/Saved estimate of/)).toBeVisible();
  assert.equal(store.setting("measurementRequestEstimateUsd", 0), .03);
  await expect(review).toHaveCount(0);

  // Even the periodic poll updating a connected badge in place must require review.
  store.set("measurementRequestEstimateUsd", .02);
  await expect(review).toBeVisible({ timeout: 10000 });
  await review.click();
  await expect(estimate).toHaveValue("0.02");
  await card.getByRole("button", { name: "Disconnect" }).click();
  await expect(card.getByRole("button", { name: "Connect", exact: true })).toBeVisible();
  assert.equal(vault.status().dataforseo, false);
  assert.equal(store.setting("measurementRequestEstimateUsd", 0), 0);
});

test("recurring and manual checks keep edits but require review when the price changes", async t => {
  const { store, page } = await openWorkspace(t);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await navigate(page, "App settings");
  await page.getByRole("tab", { name: "Schedules" }).click();
  await button("Add schedule").click();
  await button("Scheduled workflow").click();
  await page.getByRole("option", { name: /Visibility recheck/ }).click();
  const budget = page.getByLabel("Maximum per run (USD)");
  await budget.fill("1.15");
  await page.getByLabel("Monthly maximum (USD)").fill("6");
  await expect(button("Save schedule")).toBeEnabled();
  store.set("measurementRequestEstimateUsd", .02);
  const review = button("Use current settings");
  await expect(review).toBeVisible({ timeout: 12000 });
  await expect(button("Save schedule")).toBeDisabled();
  await expect(page.getByText("DataForSEO estimate of $0.02 per answer.")).toBeVisible();
  await review.click();
  await expect(budget).toHaveValue("1.15");
  await button("Save schedule").click();
  await expect(page.getByText("Schedule saved.")).toBeVisible();
  await expect(page.locator(".schedule-row")).toContainText("Budget checks use $0.02 per answer");

  await navigate(page, "Visibility");
  await button("Check visibility").click();
  const dialog = page.getByRole("dialog", { name: "Measure AI visibility" });
  await expect(dialog).toContainText("$0.02 per answer, $0.04 for 2 prompts");
  await dialog.getByRole("spinbutton").fill("1.50");
  const start = button("Start visibility check");
  await expect(start).toBeEnabled();
  store.set("measurementRequestEstimateUsd", .03);
  await expect(review).toBeVisible({ timeout: 12000 });
  await expect(start).toBeDisabled();
  await expect(dialog).toContainText("$0.03 per answer, $0.06 for 2 prompts");
  await review.click();
  await expect(dialog.getByRole("spinbutton")).toHaveJSProperty("valueAsNumber", 1.5);
  assert.equal(store.jobs().length, 0);
  await start.click();
  await expect.poll(() => store.jobs().length).toBe(1);
  assert.equal(store.jobs()[0].maxCostUsd, 1.5);
});
