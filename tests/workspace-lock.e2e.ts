import test from "node:test";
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

test("a workspace lock hides open editors and never replays rejected saves or confirmations", async t => {
  const directory = mkdtempSync(join(tmpdir(), "opengeo-workspace-lock-"));
  const store = new Store(directory);
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  const project = store.createProject(projectInput.parse({ domain: "example.com", brand: "Example" }));
  store.set("onboarding", { completed: true });
  store.set("usageConsent", { enabled: false });
  store.set("cachedWebsiteIcons", false);
  const vault = new Vault(directory, { encrypt: value => Buffer.from(value), decrypt: bytes => bytes.toString() });
  vault.set("chatgpt", { active: "fixture", profiles: [{ id: "fixture", access_token: "synthetic-access",
    expiresAt: Date.now() + 3600000, scopes: ["chatgpt.tokens.use.direct"] }] });
  const { app } = await createApp(store, vault);
  t.after(() => app.close());
  const origin = await app.listen({ host: "127.0.0.1", port: 0 });
  const browser = await chromium.launch({ executablePath: process.env.OPENGEO_TEST_BROWSER || undefined });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const path = "/api/projects/" + project.id;
  const writes: string[] = [];
  let refuseNextWrite = true, locked = false;
  // Expire access exactly at the mutation, so a background poll cannot lock the page before the click.
  await page.route("**/*", route => {
    const request = route.request(), url = new URL(request.url());
    if (url.origin !== origin || url.pathname.endsWith("/site-icon")) return route.abort();
    if (url.pathname.startsWith("/api/")) {
      if (request.method() !== "GET" && [path, path + "/archive", path + "/asks"].includes(url.pathname)) {
        writes.push(request.method() + " " + url.pathname);
        if (refuseNextWrite || url.pathname === path + "/asks") { locked = true; refuseNextWrite = false; }
      }
      if (locked) return route.fulfill({ status: 401, json: { error: "Workspace sign-in required", code: "REMOTE_AUTH_REQUIRED" } });
    }
    return route.continue();
  });
  const lock = page.getByRole("dialog", { name: "Workspace locked", exact: true });
  const signIn = lock.getByRole("link", { name: "Sign in", exact: true });
  const reconnect = lock.getByRole("button", { name: "Return to workspace", exact: true });
  async function verifyLock() {
    await expect(lock).toBeVisible();
    // A modal alone stops clicks, but a translucent backdrop still leaks the open workspace.
    await expect.poll(() => lock.evaluate(element => {
      const bounds = element.getBoundingClientRect();
      const backdrop = getComputedStyle(element, "::backdrop");
      return element.matches("dialog.workspace-lock:modal")
        && bounds.left <= 0 && bounds.top <= 0 && bounds.right >= innerWidth && bounds.bottom >= innerHeight
        && getComputedStyle(element).opacity === "1" && backdrop.opacity === "1"
        && backdrop.backgroundColor.startsWith("rgb(")
        && [0.1, 0.5, 0.9].every(x => element.contains(document.elementFromPoint(innerWidth * x, innerHeight / 2)));
    })).toBe(true);
    await expect(signIn).toHaveAttribute("href", "/login");
    await expect(signIn).toHaveAttribute("target", "_blank");
    await page.keyboard.press("Escape");
    await expect(lock).toBeVisible();
    await signIn.focus();
    await page.keyboard.press("Tab");
    await expect(lock.locator(":focus")).toHaveCount(1);
    const denied = page.waitForResponse("**/api/session");
    await reconnect.click();
    assert.equal((await denied).status(), 401);
    await expect(lock).toBeVisible();
    await expect(reconnect).toBeEnabled();
    await expect(lock.getByRole("alert")).toContainText("Finish signing in");
    await page.route("**/api/session", route => route.abort(), { times: 1 });
    await reconnect.click();
    await expect(lock.getByRole("alert")).toContainText("Check your connection");
    await expect(lock).toBeVisible();
  }

  await page.goto(origin);
  await navigate(page, "Brand");
  const brand = page.getByRole("textbox", { name: "Brand name", exact: true });
  const save = page.getByRole("button", { name: "Save brand details" });
  await brand.fill("Unsaved name");
  await save.click();
  await verifyLock();
  locked = false;
  const restored = page.waitForResponse("**/api/session");
  await reconnect.click();
  assert.equal((await restored).status(), 200);
  await expect(lock).toBeHidden();
  await expect(brand).toHaveValue("Unsaved name");
  await expect(save).toBeEnabled();
  assert.equal(store.project(project.id).brand, project.brand);
  assert.deepEqual(writes, ["PATCH " + path]);
  await save.click();
  await expect(page.getByText("Brand details saved.")).toBeVisible();
  assert.equal(store.project(project.id).brand, "Unsaved name");

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("button", { name: "Archive website", exact: true }).click();
  const archive = page.getByRole("dialog", { name: "Archive example.com?", exact: true });
  refuseNextWrite = true;
  await archive.getByRole("button", { name: "Confirm archive" }).click();
  await verifyLock();
  locked = false;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(lock).toBeHidden();
  await archive.getByRole("button", { name: "Keep active" }).click();
  await expect(archive).toBeHidden();
  assert.deepEqual(writes, ["PATCH " + path, "PATCH " + path, "POST " + path + "/archive"]);
  assert.deepEqual(store.archivedProjects(), []);

  // A failed header Ask may open its own drawer. It must never take the top layer from the lock.
  await page.setViewportSize({ width: 1440, height: 900 });
  const question = "Where can I compare plans?";
  const header = page.locator("#ask-question");
  await header.fill(question);
  const submitted = page.waitForRequest(request => request.method() === "POST" && request.url() === origin + path + "/asks");
  await header.press("Enter");
  const input = (await submitted).postDataJSON();
  assert.deepEqual(input.engines, ["chatgpt"]);
  assert.equal(input.maxCostUsd, 0);
  assert.equal(input.question, question);
  await expect(header).toBeEnabled();
  await verifyLock();
  locked = false;
  await reconnect.click();
  await expect(lock).toBeHidden();
  await expect(header).toHaveValue(question);
  assert.deepEqual(writes, ["PATCH " + path, "PATCH " + path, "POST " + path + "/archive", "POST " + path + "/asks"]);
  assert.equal(store.jobs(project.id).length, 0);
});
