import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../server/storage.js";
import { Vault } from "../server/vault.js";
import { createApp } from "../server/app.js";
import { jobInput, projectInput } from "../server/contracts.js";
import { Runner } from "../server/workflows.js";
import { Providers } from "../server/providers.js";
import { Connections } from "../server/oauth.js";
import { promptSnapshot } from "../src/prompt-edit.js";

async function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "opengeo-setup-test-")), store = new Store(directory);
  const vault = new Vault(directory, { encrypt: (text) => Buffer.from(text), decrypt: (bytes) => bytes.toString() });
  const { app } = await createApp(store, vault, "synthetic-local-session");
  const headers = { host: "127.0.0.1:4318", authorization: "Bearer synthetic-local-session" };
  return { directory, store, vault, app, headers, async close() { await app.close(); store.close(); rmSync(directory, { recursive: true, force: true }); } };
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

test("setup survives lost responses; completion atomically creates one free local audit", async () => {
  const f = await fixture();
  try {
    const request = { project: { domain: "https://example.com/", brand: "Example" }, draft: { step: 3, provider: "chatgpt", localOnly: true } };
    assert.equal((await f.app.inject({ url: "/api/onboarding", headers: f.headers })).json().completed, false);
    const first = await f.app.inject({ method: "POST", url: "/api/onboarding/website", headers: f.headers, payload: request });
    assert.equal(first.statusCode, 200);
    const repeated = await f.app.inject({ method: "POST", url: "/api/onboarding/website", headers: f.headers, payload: request });
    assert.equal(first.json().project.id, repeated.json().project.id);
    assert.equal(f.store.projects().length, 1);
    const draft = (await f.app.inject({ url: "/api/onboarding", headers: f.headers })).json().draft;
    assert.equal(draft.projectId, first.json().project.id);
    const invalid = await f.app.inject({ method: "POST", url: "/api/onboarding/start", headers: f.headers, payload: { ...draft, localOnly: false } });
    assert.equal(invalid.statusCode, 409);
    assert.equal(f.store.jobs().length, 0);
    const complete = await f.app.inject({ method: "POST", url: "/api/onboarding/start", headers: f.headers, payload: draft });
    assert.equal(complete.statusCode, 200);
    assert.equal(f.store.setting<any>("usageConsent", null).enabled, true);
    assert.equal((await f.app.inject({ method: "POST", url: "/api/onboarding/start", headers: f.headers, payload: draft })).json().job.id, complete.json().job.id);
    assert.equal(f.store.jobs().length, 1);
    assert.equal(f.store.jobs()[0].provider, undefined);
    assert.equal(f.store.jobs()[0].maxCostUsd, 0);
    assert.deepEqual((await f.app.inject({ url: "/api/onboarding", headers: f.headers })).json(), { completed: true, draft: null });
  } finally { await f.close(); }
});

test("website-first setup can finish without a connection, crawl or purchase, and an older tab cannot overwrite another site", async () => {
  const f = await fixture();
  try {
    const save = (domain: string) => f.app.inject({ method: "POST", url: "/api/onboarding/website", headers: f.headers, payload: {
      project: { domain, brand: "Example" }, draft: { step: 2, provider: "chatgpt", localOnly: false },
    } });
    const finishLater = (draft: object) => f.app.inject({ method: "POST", url: "/api/onboarding/start", headers: f.headers,
      payload: { ...draft, finishLater: true, backgroundCrawl: true } });
    await f.app.inject({ url: "/api/onboarding", headers: f.headers });
    const first = (await save("https://www.example.com/products")).json();
    assert.equal(first.project.domain, "example.com");
    assert.equal((await save("other.example")).statusCode, 409);
    assert.equal((await finishLater(first.draft)).json().job, null);
    assert.equal((await save("example.com")).statusCode, 409);
    assert.equal((await save("https://www.example.com./pricing")).statusCode, 409);
    const second = (await save("other.example")).json();
    assert.notEqual(first.project.id, second.project.id);
    assert.equal((await finishLater(first.draft)).statusCode, 409);
    assert.equal((await f.app.inject({ method: "PUT", url: "/api/onboarding/draft", headers: f.headers, payload: first.draft })).statusCode, 409);
    assert.equal((await f.app.inject({ method: "PUT", url: "/api/onboarding/draft", headers: { ...f.headers, "content-type": "application/json" }, payload: "null" })).statusCode, 409);
    assert.equal((await f.app.inject({ url: "/api/onboarding", headers: f.headers })).json().draft.projectId, second.project.id);
    assert.equal((await finishLater(second.draft)).statusCode, 200);
    assert.equal(f.store.projects().length, 2);
    assert.equal(f.store.jobs().length, 0);
  } finally { await f.close(); }
});

test("a late setup autosave or approval cannot replace or run another window's questions", async () => {
  const f = await fixture();
  try {
    f.vault.set("chatgpt", { active: "test-account", profiles: [{ id: "test-account", access_token: "synthetic-access", expiresAt: Date.now() + 3600000, scopes: ["chatgpt.tokens.use.direct"] }] });
    const write = (action: string, payload: object) => f.app.inject({
      method: action === "draft" ? "PUT" : "POST", url: "/api/onboarding/" + action, headers: f.headers, payload,
    });
    const identity = { domain: "example.com", brand: "Example" };
    const initial = (await write("website", {
      project: identity, draft: { step: 2, localOnly: false, provider: "chatgpt" },
    })).json();
    const row = { id: randomUUID(), text: "Which workshops run on Saturday?", source: "manual", selected: true };
    const stale = { ...initial.draft, questionRows: [row], expectedPrompts: promptSnapshot(initial.project) };
    const autosave = await write("draft", stale);
    assert.equal(autosave.statusCode, 200);
    const current = { ...row, text: "Which workshops run on Sunday?", source: "suggestion" };
    const review = await write("website", {
      project: { ...identity, prompts: [current.text], promptOrigins: [{ text: current.text, source: current.source }] },
      draft: { ...initial.draft, revision: autosave.json().revision, step: 3, questionRows: [current] }, expectedPrompts: stale.expectedPrompts,
    });
    assert.equal(review.statusCode, 200, review.body);
    const { project, draft } = review.json();
    const snapshot = promptSnapshot(project);
    const verifyDraft = async () => (await f.app.inject({ url: "/api/onboarding", headers: f.headers })).json().draft;
    for (const action of ["draft", "start", "check"]) {
      const result = await write(action, action === "check" ? { projectId: project.id, expectedPrompts: stale.expectedPrompts } : stale);
      assert.equal(result.statusCode, 409, result.body);
      assert.match(result.json().error, /prompts or topics changed/);
      assert.deepEqual(await verifyDraft(), draft);
      assert.equal(f.store.jobs().length, 0);
    }
    assert.equal((await write("draft", draft)).statusCode, 409);
    assert.equal((await write("check", { projectId: project.id })).statusCode, 422);
    assert.equal((await write("draft", { ...draft, expectedPrompts: snapshot })).statusCode, 200);
    assert.deepEqual(await verifyDraft(), draft, "The request guard does not become part of the restored draft");
    const checked = await write("check", { projectId: project.id, expectedPrompts: snapshot, revision: draft.revision });
    assert.equal(checked.statusCode, 200, checked.body);
    assert.deepEqual(JSON.parse(f.store.step(checked.json().id, "project")!.body!).prompts, [current.text]);
    assert.equal((await write("draft", { ...draft, expectedPrompts: snapshot })).statusCode, 409);
    assert.equal((await verifyDraft()).checkJobId, checked.json().id);
    assert.equal(f.store.jobs().length, 1);
  } finally { await f.close(); }
});

test("cancelling an old pre-website draft cannot erase newer setup work", async () => {
  const f = await fixture();
  try {
    const write = (payload: object | string) => f.app.inject({ method: "PUT", url: "/api/onboarding/draft",
      headers: { ...f.headers, "content-type": "application/json" }, payload });
    const initial = { step: 1, localOnly: false, provider: "chatgpt" };
    f.store.set("setupDraft", initial);
    const before = (await f.app.inject({ url: "/api/onboarding", headers: f.headers })).json().draft;
    const changed = await write({ ...before, provider: "console" });
    assert.equal(changed.statusCode, 200, changed.body);
    assert.equal((await write("null")).statusCode, 409);
    assert.equal((await write({ clear: true, revision: before.revision })).statusCode, 409);
    assert.deepEqual(f.store.setting("setupDraft", null), { ...initial, provider: "console" });
    assert.equal((await write({ clear: true, revision: changed.json().revision })).statusCode, 200);
    assert.equal(f.store.setting("setupDraft", null), null);
  } finally { await f.close(); }
});

test("two setup windows cannot lose draft-only edits while the saved prompt snapshot stays identical", async () => {
  const f = await fixture();
  try {
    const write = (action: string, payload: object) => f.app.inject({
      method: action === "draft" ? "PUT" : "POST", url: "/api/onboarding/" + action, headers: f.headers, payload,
    });
    const identity = { domain: "example.com", brand: "Initial", prompts: ["Which workshops run on Saturday?"] };
    const initial = (await write("website", {
      project: identity, draft: { step: 2, localOnly: false, provider: "chatgpt" },
    })).json();
    const snapshot = promptSnapshot(initial.project);
    const row = { id: randomUUID(), text: "Keep this note", selected: false };
    const update = { ...initial.draft, questionRows: [row], expectedPrompts: snapshot };
    const saved = await write("draft", update);
    assert.equal(saved.statusCode, 200, saved.body);
    assert.notEqual(saved.json().revision, initial.draft.revision);
    assert.deepEqual((await write("draft", update)).json(), saved.json(), "retry the same autosave after a lost reply");
    const stale = { ...update, questionRows: [{ ...row, text: "Do not overwrite the first tab" }] };
    for (const [action, payload] of [
      ["draft", stale],
      ["website", { project: identity, draft: { ...initial.draft, step: 3 }, expectedPrompts: snapshot }],
      ["start", { ...initial.draft, finishLater: true, expectedPrompts: snapshot }],
      ["check", { projectId: initial.project.id, expectedPrompts: snapshot, revision: initial.draft.revision }],
      ["questions", { projectId: initial.project.id, provider: "chatgpt", revision: initial.draft.revision }],
    ] as const) {
      const conflict = await write(action, payload);
      assert.equal(conflict.statusCode, 409, conflict.body);
      assert.match(conflict.json().error, /another window/i);
    }
    const read = async () => (await f.app.inject({ url: "/api/onboarding", headers: f.headers })).json().draft;
    const next = await read();
    assert.deepEqual(next.questionRows, [row]);
    assert.equal(next.revision, saved.json().revision);
    assert.deepEqual(f.store.jobs(), []);
    f.store.updateProject(initial.project.id, { ...initial.project, brand: "Updated", competitors: ["other.example"] });
    const review = { project: { ...identity, prompts: ["Which workshops run on Sunday?"] }, draft: { ...next, step: 3 }, expectedPrompts: snapshot };
    const approved = await write("website", review);
    assert.equal(approved.statusCode, 200, approved.body);
    assert.equal(approved.json().project.brand, "Updated");
    assert.deepEqual(approved.json().project.competitors, ["other.example"]);
    assert.deepEqual((await write("website", review)).json(), approved.json(), "retry a review response without reapplying the edit");
  } finally { await f.close(); }
});

test("setup rejects account replacement and recovers accepted suggestions and checks without charging a second account", async () => {
  const f = await fixture();
  try {
    const connect = (id: string) => f.vault.set("chatgpt", { active: id, profiles: [{ id, access_token: "synthetic-access", expiresAt: Date.now() + 3600000, scopes: ["chatgpt.tokens.use.direct"] }] });
    const send = (action: string, payload: object) => f.app.inject({ method: "POST", url: "/api/onboarding/" + action, headers: f.headers, payload });
    connect("first");
    const first = f.store.connectionRevisions();
    const { project, draft } = (await send("website", {
      project: { domain: "example.com", brand: "Example", prompts: ["When do the tours start?"] },
      draft: { step: 3, localOnly: false, provider: "chatgpt" },
    })).json();
    const discover = { projectId: project.id, provider: "chatgpt", requestId: randomUUID(), revision: draft.revision, expectedConnections: first };
    connect("replacement");
    const refused = await send("questions", discover);
    assert.equal(refused.statusCode, 409, refused.body);
    assert.equal(refused.json().code, "connection_changed");
    assert.deepEqual(f.store.jobs(), [], "failed approval rolls back the website audit too");
    const accepted = { ...discover, expectedConnections: f.store.connectionRevisions() };
    const suggestion = await send("questions", accepted);
    assert.equal(suggestion.statusCode, 200, suggestion.body);
    const check = { projectId: project.id, revision: suggestion.json().draftRevision, expectedPrompts: promptSnapshot(project), expectedConnections: first };
    const blocked = await send("check", check);
    assert.equal(blocked.statusCode, 409, blocked.body);
    assert.equal(blocked.json().code, "connection_changed");
    connect("first");
    assert.deepEqual((await send("questions", accepted)).json(), suggestion.json());
    const result = await send("check", check);
    assert.equal(result.statusCode, 200, result.body);
    f.store.updateProject(project.id, { ...project, brand: "New name" });
    f.vault.remove("chatgpt");
    assert.deepEqual((await send("check", check)).json(), result.json());
    f.store.updateJob(result.json().id, { status: "completed" });
    connect("first");
    const retry = await send("check", check);
    assert.equal(retry.statusCode, 200, retry.body);
    assert.equal(retry.json().id, result.json().id);
    assert.equal(retry.json().status, "completed");
    assert.equal(JSON.parse(f.store.step(retry.json().id, "project")!.body!).brand, "Example");
    assert.deepEqual(f.store.jobs().map(job => job.kind).sort(), ["audit", "discover", "measure"]);
    const saved = f.store.setting<any>("setupDraft", null);
    assert.equal(saved.checkJobId, result.json().id);
    assert.equal(saved.discoveryJobId, suggestion.json().id);
    assert.equal(saved.expectedConnections, undefined);
    assert.equal(saved.revision, undefined);
  } finally { await f.close(); }
});

test("competitor choices commit only with the current setup and cannot overwrite a later edit on retry", async () => {
  const f = await fixture();
  try {
    const site = f.store.createProject(projectInput.parse({ domain: "example.com", brand: "Workshop" }));
    const job = f.store.enqueue(jobInput.parse({ projectId: site.id, kind: "measure", provider: "chatgpt" }), "setup-finished-check");
    f.store.updateJob(job.id, { status: "completed", result: { competitors: [{ domain: "other.example" }] } });
    f.store.set("setupDraft", { projectId: site.id, step: 3, provider: "chatgpt", localOnly: false, checkJobId: job.id });
    const draft = (await f.app.inject({ url: "/api/onboarding", headers: f.headers })).json().draft;
    const finish = (expected: string[], selected: string[]) => f.app.inject({
      method: "POST", url: "/api/onboarding/start", headers: f.headers,
      payload: { ...draft, expectedPrompts: promptSnapshot(site), finishLater: true, competitorSelection: { expected, selected } },
    });
    f.store.updateProject(site.id, { ...site, competitors: ["already.example"] });
    const conflict = await finish([], ["other.example"]);
    assert.equal(conflict.statusCode, 409, conflict.body);
    assert.match(conflict.json().error, /competitor list changed/);
    assert.equal(f.store.setting<any>("setupDraft", null).checkJobId, job.id);
    assert.deepEqual(f.store.project(site.id).competitors, ["already.example"]);
    const accept = () => finish(["already.example"], ["already.example", "other.example"]);
    const result = await accept();
    assert.equal(result.statusCode, 200, result.body);
    assert.deepEqual(result.json().project.competitors, ["already.example", "other.example"]);
    assert.equal(f.store.setting("setupDraft", null), null);
    assert.equal((await finish(["already.example"], [])).statusCode, 409);
    f.store.updateProject(site.id, { ...site, competitors: ["later.example"] });
    assert.equal((await accept()).statusCode, 200);
    assert.deepEqual(f.store.project(site.id).competitors, ["later.example"]);
    assert.equal(f.store.jobs().length, 1);
  } finally { await f.close(); }
});

test("standalone measurement requires the selected connection and approval remains separate", async () => {
  for (const provider of ["openrouter", "dataforseo", "deepseek"] as const) {
    const f = await fixture();
    try {
      const request = { project: { domain: "example.com", brand: "Example", prompts: ["Which tools can help?"] }, draft: { step: 3, provider, localOnly: false } };
      const website = await f.app.inject({ method: "POST", url: "/api/onboarding/website", headers: f.headers, payload: request });
      const start = () => f.app.inject({ method: "POST", url: "/api/onboarding/start", headers: f.headers, payload: { ...website.json().draft, measurementOnly: true } });
      assert.equal((await start()).statusCode, 409);
      if (provider === "dataforseo") f.vault.set(provider, { login: "synthetic-user", password: "synthetic-password" });
      else f.vault.set(provider, { key: "synthetic-test-key" });
      assert.equal((await start()).statusCode, 200);
      assert.equal(f.store.jobs().length, 0);
    } finally { await f.close(); }
  }
});

test("read-only provider verification preserves a working key on rejection and blocks active-account changes", async () => {
  const f = await fixture(), original = globalThis.fetch;
  let status = 401, requests = 0;
  globalThis.fetch = (async (url, init) => {
    requests++; assert.equal(String(url), "https://openrouter.ai/api/v1/key"); assert.equal(init?.method ?? "GET", "GET");
    return json(status === 200 ? { data: { label: "Synthetic test key" } } : { error: { message: "must-not-be-displayed" } }, status);
  }) as typeof fetch;
  try {
    f.vault.set("openrouter", { key: "synthetic-original-key" });
    const payload = { provider: "openrouter", key: "synthetic-new-key" };
    const denied = await f.app.inject({ method: "PUT", url: "/api/providers", headers: f.headers, payload });
    assert.equal(denied.statusCode, 409); assert.equal(f.vault.get("openrouter").key, "synthetic-original-key");
    assert.ok(!denied.body.includes("must-not-be-displayed")); assert.ok(!denied.body.includes(payload.key));
    status = 200;
    assert.equal((await f.app.inject({ method: "PUT", url: "/api/providers", headers: f.headers, payload })).statusCode, 200);
    assert.equal(f.vault.get("openrouter").key, payload.key);
    const project = f.store.createProject(projectInput.parse({ domain: "example.com", brand: "Example" }));
    const job = f.store.enqueue(jobInput.parse({ projectId: project.id, kind: "measure", provider: "openrouter" }), "active-account-test");
    f.store.updateJob(job.id, { status: "running" });
    assert.equal((await f.app.inject({ method: "PUT", url: "/api/providers", headers: f.headers, payload })).statusCode, 409);
    assert.equal(requests, 2);
    assert.ok(!(await f.app.inject({ url: "/api/providers", headers: f.headers })).body.includes(payload.key));
  } finally { globalThis.fetch = original; await f.close(); }
});

test("DataForSEO HTTP success without account authentication is not a connected credential", async () => {
  const f = await fixture(), original = globalThis.fetch;
  globalThis.fetch = (async (url, init) => { assert.equal(String(url), "https://api.dataforseo.com/v3/appendix/user_data"); assert.equal(init?.method ?? "GET", "GET"); return json({ status_code: 20000, tasks: [{ status_code: 40102 }] }); }) as typeof fetch;
  try {
    assert.equal((await f.app.inject({ method: "PUT", url: "/api/providers", headers: f.headers, payload: { provider: "dataforseo", login: "synthetic-user", password: "synthetic-password" } })).statusCode, 409);
    assert.equal(f.vault.status().dataforseo, false);
  } finally { globalThis.fetch = original; await f.close(); }
});

test("custom setup preserves consent and opens visibility setup without forcing a website audit", async () => {
  const f = await fixture();
  try {
    f.vault.set("dataforseo", { login: "synthetic-user", password: "synthetic-password" });
    const request = { project: { domain: "example.com", brand: "Example" }, draft: { step: 3, provider: "dataforseo", localOnly: false } };
    const website = await f.app.inject({ method: "POST", url: "/api/onboarding/website", headers: f.headers, payload: request });
    const draft = website.json().draft;
    const blocked = await f.app.inject({ method: "POST", url: "/api/onboarding/start", headers: f.headers, payload: draft });
    assert.equal(blocked.statusCode, 409); assert.equal(f.store.jobs().length, 0);
    f.vault.set("openrouter", { key: "synthetic-openrouter-key" });
    await f.app.inject({ method: "PUT", url: "/api/settings/usage-sharing", headers: f.headers, payload: { enabled: false } });
    assert.equal((await f.app.inject({ method: "POST", url: "/api/onboarding/start", headers: f.headers, payload: draft })).statusCode, 200);
    assert.deepEqual(f.store.setting("usageConsent", null), { enabled: false });
    assert.equal(f.store.jobs().length, 0);
    assert.equal(f.store.projects().length, 1);
    assert.deepEqual((await f.app.inject({ url: '/api/onboarding', headers: f.headers })).json(), { completed: true, draft: null });
  } finally { await f.close(); }
});

test("resume requires review only for uncertain requests and changes budgets only with explicit approval", async () => {
  const f = await fixture(), connections = new Connections(f.store, f.vault), runner = new Runner(f.store, new Providers(f.vault, connections));
  try {
    f.vault.set("openrouter", { key: "synthetic-openrouter-key" });
    const project = f.store.createProject(projectInput.parse({ domain: "example.com", brand: "Example" }));
    const job = f.store.enqueue(jobInput.parse({ projectId: project.id, kind: "measure", provider: "openrouter", maxCostUsd: 1 }), "resume-review-test");
    f.store.updateJob(job.id, { status: "paused", error: "budget", spentUsd: 0.5 });
    assert.equal(runner.resumePreview(job.id).uncertainRequests, 0);
    assert.throws(() => runner.resume(job.id, false, 0.4));
    assert.equal(f.store.job(job.id).maxCostUsd, 1);
    runner.resume(job.id, false, 2);
    assert.equal(f.store.job(job.id).maxCostUsd, 2);
    f.store.updateJob(job.id, { status: "paused", error: "interrupted" });
    f.store.setStep(job.id, "measure:0", "started");
    assert.equal(runner.resumePreview(job.id).uncertainRequests, 1);
    assert.throws(() => runner.resume(job.id, false));
    assert.equal(f.store.job(job.id).status, "paused");
    runner.resume(job.id, true);
    assert.equal(f.store.step(job.id, "measure:0")?.state, "approved-retry");
    assert.equal(f.store.job(job.id).spentUsd, 0.5);
  } finally { connections.close(); await f.close(); }
});

test("queued competitor discovery retains collected answers while an unstarted check preserves the prior scope", async () => {
  const f = await fixture(), connections = new Connections(f.store, f.vault), runner = new Runner(f.store, new Providers(f.vault, connections));
  try {
    f.vault.set("chatgpt", { active: "test-account", profiles: [{ id: "test-account", access_token: "synthetic-access", expiresAt: Date.now() + 3600000, scopes: ["chatgpt.tokens.use.direct"] }] });
    const project = f.store.createProject(projectInput.parse({ domain: "example.com", brand: "Example", prompts: ["What can help our team?"] }));
    const job = f.store.enqueue(jobInput.parse({ projectId: project.id, kind: "measure", provider: "chatgpt", discoverCompetitors: true }), "saved-answers");
    const collectedAt = "2026-10-01T10:00:00Z";
    f.store.setStep(job.id, "project", "done", project);
    f.store.put("observation", project.id, job.id, { id: "saved-answer", projectId: project.id, jobId: job.id, prompt: project.prompts[0], provider: "chatgpt", platform: "chat_gpt", model: "fixture", locale: "en-US", observedAt: collectedAt, answer: "Example can help.", citations: [], surface: "api", mentioned: true, cited: false, costUsd: 0 });
    f.store.updateJob(job.id, { status: "paused", error: "quota", result: { comparisonKey: "a".repeat(64), collectionCompletedAt: collectedAt, metrics: { requested: 1, completed: 1, missing: 0, mentionRate: 100, citationRate: 0, citations: 0 } } });
    runner.resume(job.id, false);
    const workspace = async () => (await f.app.inject({ url: `/api/projects/${project.id}/workspace`, headers: f.headers })).json();
    const resumed = await workspace();
    assert.equal(resumed.measurement.id, job.id);
    assert.equal(resumed.measurement.status, "queued");
    assert.equal(resumed.metrics.completed, 1);
    assert.equal(resumed.metrics.mentionRate, 100);
    assert.deepEqual(resumed.observations.map((answer: any) => answer.id), ["saved-answer"]);
    f.store.enqueue(jobInput.parse({ projectId: project.id, kind: "recheck", provider: "chatgpt" }), "unstarted-check");
    assert.equal((await workspace()).measurement.id, job.id);
  } finally { connections.close(); await f.close(); }
});
