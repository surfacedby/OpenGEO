import { navigate } from "./ui-navigation.js";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { start } from "../server/main.js";
import { projectInput } from "../server/contracts.js";

const directory = mkdtempSync(join(tmpdir(), "opengeo-connection-ui-"));
const runtime = await start({ directory, port: 0, protector: { encrypt: text => Buffer.from(text), decrypt: bytes => bytes.toString() } });
const original = globalThis.fetch;
let requests = 0, contentAvailable = false, release!: () => void;
const validation = new Promise<void>(resolve => { release = resolve; });
globalThis.fetch = (async url => {
  assert.equal(String(url), "https://api.surfacedby.com/api/v1/console/capabilities");
  requests++;
  if (requests === 1) await validation;
  const platforms = [
    { key: "chatgpt", name: "ChatGPT", enabled: true },
    { key: "example_engine", name: "Example Engine", enabled: true },
    { key: "gemini", name: "Gemini", enabled: false },
  ];
  return new Response(JSON.stringify({ data: { platforms, content_available: contentAvailable, operations: contentAvailable ? ["content"] : [] } }), {
    status: requests === 2 ? 503 : 200, headers: { "Content-Type": "application/json" },
  });
}) as typeof fetch;
const browser = await chromium.launch({ ...(process.env.OPENGEO_TEST_BROWSER ? { executablePath: process.env.OPENGEO_TEST_BROWSER } : { channel: "chrome" }), headless: true });
try {
  await runtime.runner.stop(); runtime.scheduler.stop();
  runtime.store.createProject(projectInput.parse({ domain: "example.com", brand: "Example" }));
  runtime.store.set("onboarding", { completed: true });
  const page = await browser.newPage({ viewport: { width: 390, height: 780 } });
  const failures: string[] = []; page.on("pageerror", error => failures.push(error.message));
  await page.goto("http://127.0.0.1:" + (runtime.app.server.address() as any).port);
  await page.route("**/api/access", route => route.abort());
  await navigate(page, "App settings");
  const retryAccess = page.getByRole("button", { name: "Retry access check" });
  await retryAccess.waitFor();
  await page.unroute("**/api/access");
  const access = page.waitForResponse(response => response.url().endsWith("/api/access") && response.ok());
  await retryAccess.click();
  assert.deepEqual(await (await access).json(), { remote: false });
  await retryAccess.waitFor({ state: "hidden" });
  const card = page.locator(".provider-card.console");
  await card.getByRole("button", { name: "Connect", exact: true }).click();
  await card.getByRole("button", { name: "I have a key", exact: true }).click();
  await card.getByLabel("API key", { exact: true }).fill("x");
  await card.getByRole("button", { name: "Verify & connect", exact: true }).click();
  await page.getByText("Review the highlighted fields.", { exact: true }).waitFor();
  assert.equal(await card.getByLabel("API key", { exact: true }).getAttribute("aria-invalid"), "true");
  assert.equal(requests, 0);
  await page.getByRole("button", { name: /^API key:/ }).click();
  assert.equal(await card.getByLabel("API key", { exact: true }).evaluate(element => element === document.activeElement), true);
  await card.getByLabel("API key", { exact: true }).fill("synthetic-console-key");
  await card.getByRole("button", { name: "Verify & connect", exact: true }).click();
  await page.getByRole("button", { name: "Verifying connection...", exact: true }).waitFor();
  assert.equal(await card.getByLabel("API key", { exact: true }).isDisabled(), true);
  assert.equal(await page.locator(".provider-card.chatgpt").getByRole("button", { name: "Continue with ChatGPT", exact: true }).isDisabled(), true);
  assert.equal(requests, 1);
  release();
  await card.getByText("Platform availability could not be checked.", { exact: true }).waitFor();
  assert.equal(await card.getByText("Loading supported platforms", { exact: true }).count(), 0);
  assert.equal(await card.getByRole("button", { name: "Retry platform check", exact: true }).count(), 1);
  await card.getByRole("button", { name: "Retry platform check", exact: true }).click();
  const platforms = card.locator(".platform-list");
  await platforms.getByText("Example Engine", { exact: true }).waitFor();
  assert.deepEqual(await platforms.locator("span").allTextContents(), ["ChatGPT", "Example Engine"]);
  assert.equal(await card.getByRole("button", { name: "Retry platform check", exact: true }).count(), 0);
  assert.equal(requests, 3);
  await page.getByRole("tab", { name: "Schedules", exact: true }).click();
  await page.getByRole("button", { name: "Add schedule", exact: true }).click();
  await page.getByRole("button", { name: "Scheduled workflow", exact: true }).click();
  await page.getByRole("option", { name: "Visibility recheck", exact: true }).waitFor();
  assert.equal(await page.getByRole("option", { name: "Content draft", exact: true }).count(), 0);
  await page.getByRole("option", { name: "Visibility recheck", exact: true }).click();
  await page.getByRole("button", { name: "Schedule connection", exact: true }).click();
  assert.equal(await page.getByRole("option", { name: "ChatGPT", exact: true }).count(), 0);
  await page.getByRole("option", { name: "SurfacedBy", exact: true }).click();
  await page.getByRole("button", { name: "Schedule answer platform", exact: true }).click();
  await page.getByRole("option", { name: "Example Engine", exact: true }).click();
  assert.equal(requests, 4, "The schedule uses one capabilities snapshot for workflows and platforms");
  await page.getByText("Save at least one question in Prompts for example.com before scheduling a visibility check.", { exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Save schedule", exact: true }).isDisabled(), true);
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  contentAvailable = true;
  await page.getByRole("tab", { name: "Connections", exact: true }).click();
  await page.getByRole("tab", { name: "Schedules", exact: true }).click();
  await page.getByRole("button", { name: "Add schedule", exact: true }).click();
  await page.getByRole("button", { name: "Scheduled workflow", exact: true }).click();
  await page.getByRole("option", { name: "Content draft", exact: true }).waitFor();
  await page.getByRole("option", { name: "Content draft", exact: true }).click();
  await page.getByLabel("Topic", { exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Schedule connection", exact: true }).innerText(), "SurfacedBy");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.getByRole("tab", { name: "Connections", exact: true }).click();
  await card.getByRole("button", { name: "Disconnect", exact: true }).click();
  await platforms.getByText("Connect to see available engines", { exact: true }).waitFor();
  assert.deepEqual(await platforms.locator("span").allTextContents(), ["Connect to see available engines"]);
  assert.equal(await card.getByText("Platform availability could not be checked.", { exact: true }).count(), 0);
  await page.getByRole("tab", { name: "Data & privacy", exact: true }).click();
  await page.getByLabel("Import backup or project").setInputFiles({
    name: "incomplete.json", mimeType: "application/json", buffer: Buffer.from("{"),
  });
  await page.getByRole("alert").filter({ hasText: "This file is not valid JSON." }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Import reviewed work", exact: true }).count(), 0);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  assert.deepEqual(failures, []);
  console.log("Actual browser verified: connection mutation guard, capability failure, explicit retry, capability-aware schedules, refreshed supported platforms, disconnect cleanup and mobile layout. No paid requests.");
} finally { release(); globalThis.fetch = original; await browser.close(); await runtime.app.close(); rmSync(directory, { recursive: true, force: true }); }
