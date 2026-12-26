import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../server/storage.js";
import { Vault } from "../server/vault.js";
import { createApp } from "../server/app.js";
import type { ConnectionRevisions } from "../server/contracts.js";

async function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "opengeo-connection-edits-"));
  const store = new Store(directory);
  const vault = new Vault(directory, { encrypt: text => Buffer.from(text), decrypt: bytes => bytes.toString() });
  const { app, runner } = await createApp(store, vault, "local-test");
  const headers = { host: "127.0.0.1", authorization: "Bearer local-test" };
  const request = async (method: "PUT" | "DELETE" | "POST", url: string, payload: object) =>
    app.inject({ method, url: "/api/" + url, headers, payload });
  const review = async () => {
    const result = await app.inject({ url: "/api/providers", headers });
    assert.equal(result.statusCode, 200);
    return { expectedConnections: result.json().connectionRevisions as ConnectionRevisions };
  };
  return { vault, store, connections: runner.providers.connections, request, review, async close() {
    await app.close(); store.close(); rmSync(directory, { recursive: true, force: true });
  } };
}

function barrier() {
  let open!: () => void;
  const wait = new Promise<void>(resolve => { open = resolve; });
  return { wait, open };
}

function refused(result: { statusCode: number; json(): any }) {
  assert.equal(result.statusCode, 409);
  assert.equal(result.json().code, "connection_changed");
}

for (const action of ["replace", "disconnect", "forget while initially disconnected"]) {
  test("an older key verification cannot undo " + action, async t => {
    const f = await fixture(), entered = barrier(), release = barrier();
    const prior = "synthetic-prior", next = "synthetic-newer";
    if (action !== "forget while initially disconnected") f.vault.set("openrouter", { key: prior });
    let calls = 0;
    t.mock.method(globalThis, "fetch", async () => {
      if (++calls === 1) { entered.open(); await release.wait; }
      return Response.json({ data: { label: "Test" } });
    });
    try {
      const review = await f.review();
      const older = f.request("PUT", "providers", { provider: "openrouter", key: "synthetic-older", ...review });
      await entered.wait;
      const newer = action === "replace"
        ? await f.request("PUT", "providers", { provider: "openrouter", key: next, ...review })
        : await f.request("DELETE", "providers/openrouter", review);
      assert.equal(newer.statusCode, 200);
      release.open();
      refused(await older);
      if (action === "replace") {
        refused(await f.request("DELETE", "providers/openrouter", review));
        refused(await f.request("PUT", "providers", { provider: "openrouter", key: prior, ...review }));
        assert.equal(calls, 2);
        assert.equal(f.vault.get("openrouter").key, next);
      } else assert.equal(f.vault.get("openrouter"), undefined);
    } finally { release.open(); await f.close(); }
  });
}

test("DataForSEO prices stay with the verified account and stale forms cannot overwrite a price or a replacement", async t => {
  const f = await fixture();
  t.mock.method(globalThis, "fetch", async () => Response.json({ status_code: 20000, tasks: [{ status_code: 20000 }] }));
  try {
    const key = { provider: "dataforseo", login: "first", password: "synthetic-price" };
    f.vault.set("dataforseo", key);
    const first = await f.review();
    const price = (review: typeof first, amount: number) => f.request("PUT", "settings/measurement-estimate", { ...review, amount });
    const amount = () => f.store.setting("measurementRequestEstimateUsd", 0);
    assert.equal((await price(first, .03)).statusCode, 200);
    refused(await price(first, .99));
    const priced = await f.review();
    assert.equal((await f.request("PUT", "providers", { ...key, ...priced })).statusCode, 200);
    assert.equal(amount(), .03);
    const replacement = await f.request("PUT", "providers", { ...key, login: "second", ...priced });
    assert.equal(replacement.statusCode, 200);
    assert.deepEqual(replacement.json().connectionRevisions, (await f.review()).expectedConnections);
    assert.equal(amount(), 0);
    refused(await price(priced, .04));
    refused(await f.request("DELETE", "providers/dataforseo", priced));
    assert.equal((await price(await f.review(), .01)).statusCode, 200);
    const second = await f.review();
    assert.equal((await f.request("DELETE", "providers/dataforseo", second)).statusCode, 200);
    refused(await price(second, .02));
    assert.equal((await price(await f.review(), .04)).json().code, "auth");
    assert.equal(amount(), 0);
  } finally { await f.close(); }
});

test("a newer local edit supersedes both pending and exchanging OAuth callbacks", async t => {
  const f = await fixture(), entered = barrier(), release = barrier();
  t.mock.method(globalThis, "fetch", async (url: string) => {
    if (String(url).endsWith("/auth/keys")) {
      entered.open(); await release.wait;
      return Response.json({ key: "synthetic-old-token" });
    }
    return Response.json({ data: {} });
  });
  try {
    const review = await f.review();
    const pending = await f.connections.start("openrouter", undefined, true);
    assert.equal((await f.request("DELETE", "providers/openrouter", review)).statusCode, 200);
    assert.equal(f.connections.status("openrouter", pending.state).status, "expired");
    await assert.rejects(f.connections.finish(pending.state, new URLSearchParams({ code: "old" })), /expired/);
    const attempt = await f.connections.start("openrouter", undefined, true);
    const exchange = f.connections.finish(attempt.state, new URLSearchParams({ code: "exchanging" }));
    await entered.wait;
    assert.equal((await f.request("PUT", "providers", { provider: "openrouter", key: "synthetic-manual", ...review })).statusCode, 200);
    release.open();
    await assert.rejects(exchange, { code: "connection_changed" });
    assert.equal(f.vault.get("openrouter").key, "synthetic-manual");
  } finally { release.open(); await f.close(); }
});

test("profile switching cancels pending sign-in and protects the selected account from stale browser actions", async () => {
  const f = await fixture();
  try {
    const profiles = ["first", "second"].map(id => ({ id, client_id: id, access_token: "synthetic-" + id, scopes: ["chatgpt.tokens.use.direct"] }));
    f.vault.set("chatgpt", { active: "first", profiles });
    const first = await f.review();
    const attempt = await f.connections.start("chatgpt", "first");
    assert.equal((await f.request("POST", "connections/chatgpt/select", { ...first, id: "second" })).statusCode, 200);
    assert.equal(f.connections.status("chatgpt", attempt.state).status, "expired");
    refused(await f.request("POST", "connections/chatgpt/select", { ...first, id: "first" }));
    refused(await f.request("POST", "connections/chatgpt/start", { ...first, profileId: "first" }));
    refused(await f.request("POST", "connections/chatgpt/acknowledge-plan", first));
    refused(await f.request("DELETE", "providers/chatgpt", first));
    assert.equal(f.vault.connectionId("chatgpt"), "second");
    assert.equal(f.connections.profiles().welcome, true);
    const reconnect = await f.connections.start("chatgpt");
    assert.equal((await f.request("DELETE", "providers/chatgpt", await f.review())).statusCode, 200);
    assert.equal(f.connections.status("chatgpt", reconnect.state).status, "expired");
    assert.equal(f.vault.connectionId("chatgpt"), undefined);
  } finally { await f.close(); }
});
