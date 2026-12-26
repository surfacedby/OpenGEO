import test from "node:test";
import { randomUUID } from "node:crypto";
import packageInfo from "../package.json";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { start } from "../server/main.js";
import { jobInput, projectInput } from "../server/contracts.js";

test("CLI and MCP review the same saved work and cannot resume uncertain requests without approval", async () => {
  const directory = mkdtempSync(join(tmpdir(), "opengeo-automation-"));
  const runtime = await start({ directory, port: 0, protector: {
    encrypt: value => Buffer.from(value), decrypt: value => value.toString(),
  } });
  const client = new Client({ name: "Local verification", version: "1.0.0" });
  const env = Object.fromEntries(Object.entries({ ...process.env, OPENGEO_DATA_DIR: directory })
    .filter((entry): entry is [string, string] => entry[1] !== undefined));
  const run = promisify(execFile);
  const cli = (...args: string[]) => run(process.execPath, [resolve("node_modules/tsx/dist/cli.mjs"), "server/cli.ts", ...args], { env });
  try {
    await runtime.runner.stop(); runtime.scheduler.stop(); runtime.usage.setEnabled(false);
    runtime.runner.providers.vault.set("openrouter", { key: "synthetic-automation-fixture" });
    const project = runtime.store.createProject(projectInput.parse({ domain: "example.com", brand: "Example" }));
    const job = runtime.store.enqueue(jobInput.parse({ projectId: project.id, kind: "content", provider: "openrouter", maxCostUsd: 1 }), "automation");
    runtime.store.setStep(job.id, "draft", "started");
    runtime.store.updateJob(job.id, { status: "paused", error: "network" });
    await client.connect(new StdioClientTransport({ command: process.execPath,
      args: [resolve("node_modules/tsx/dist/cli.mjs"), "server/mcp.ts"], env, stderr: "pipe" }));
    const tools = await client.listTools();
    assert.ok(tools.tools.some(tool => tool.name === "preview_resume" && tool.annotations?.readOnlyHint));
    const read = (result: any) => JSON.parse(result.content[0].text);
    const preview = read(await client.callTool({ name: "preview_resume", arguments: { id: job.id } }));
    assert.equal(preview.uncertainRequests, 1); assert.equal(preview.maxCostUsd, 1);
    assert.deepEqual(JSON.parse((await cli("review", job.id)).stdout), preview);
    const approval = join(directory, "approval.json");
    writeFileSync(approval, JSON.stringify({ reviewed: false }));
    await assert.rejects(cli("resume", job.id, approval));
    assert.equal(runtime.store.job(job.id).status, "paused");
    const denied = await client.callTool({ name: "resume_workflow", arguments: { id: job.id, reviewed: false } });
    assert.equal(denied.isError, true);
    assert.equal(runtime.store.step(job.id, "draft")?.state, "started");
    const accepted = await client.callTool({ name: "resume_workflow", arguments: { id: job.id, reviewed: true, maxCostUsd: 1.5 } });
    assert.equal(accepted.isError, false); assert.equal(read(accepted).status, "queued");
    assert.equal(runtime.store.job(job.id).maxCostUsd, 1.5);
    assert.equal(runtime.store.step(job.id, "draft")?.state, "approved-retry");
    assert.equal(JSON.parse((await cli("cancel", job.id)).stdout).status, "cancelled");
    assert.equal(read(await client.callTool({ name: "read_job", arguments: { id: job.id } })).status, "cancelled");
    assert.equal(runtime.store.job(job.id).spentUsd, 0);
  } finally {
    await client.close(); await runtime.app.close(); rmSync(directory, { recursive: true, force: true });
  }
});

test("CLI and MCP ask one question on the free engine and read it back without touching evidence", async () => {
  const directory = mkdtempSync(join(tmpdir(), "opengeo-automation-ask-"));
  const runtime = await start({ directory, port: 0, protector: {
    encrypt: value => Buffer.from(value), decrypt: value => value.toString(),
  } });
  const client = new Client({ name: "Local verification", version: "1.0.0" });
  const env = Object.fromEntries(Object.entries({ ...process.env, OPENGEO_DATA_DIR: directory })
    .filter((entry): entry is [string, string] => entry[1] !== undefined));
  const run = promisify(execFile);
  const cli = (...args: string[]) => run(process.execPath, [resolve("node_modules/tsx/dist/cli.mjs"), "server/cli.ts", ...args], { env });
  try {
    await runtime.runner.stop(); runtime.scheduler.stop(); runtime.usage.setEnabled(false);
    runtime.runner.providers.vault.set("chatgpt", { active: "fixture", profiles: [{ id: "fixture", access_token: "synthetic-access", expiresAt: Date.now() + 3600000, scopes: ["chatgpt.tokens.use.direct"] }] });
    const project = runtime.store.createProject(projectInput.parse({ domain: "example.com", brand: "Example" }));
    await client.connect(new StdioClientTransport({ command: process.execPath,
      args: [resolve("node_modules/tsx/dist/cli.mjs"), "server/mcp.ts"], env, stderr: "pipe" }));
    const tools = (await client.listTools()).tools;
    assert.ok(tools.some(tool => tool.name === "ask_engines" && tool.annotations?.openWorldHint && !tool.annotations?.readOnlyHint));
    assert.ok(tools.some(tool => tool.name === "read_ask" && tool.annotations?.readOnlyHint));
    const read = (result: any) => JSON.parse(result.content[0].text);
    const paid = await client.callTool({ name: "ask_engines", arguments: { projectId: project.id, question: "Which example tools are free?", engines: ["surfacedby-chatgpt"] } });
    assert.equal(paid.isError, true);
    const asked = read(await client.callTool({ name: "ask_engines", arguments: { projectId: project.id, question: "Which example tools are free?", engines: ["chatgpt"] } }));
    const viaMcp = read(await client.callTool({ name: "read_ask", arguments: { projectId: project.id, askId: asked.askId } }));
    assert.deepEqual(viaMcp.engines.map((row: any) => [row.engine, row.state]), [["chatgpt", "collecting"]]);
    assert.equal(JSON.parse((await cli("asks", project.id)).stdout).asks[0].askId, asked.askId);
    const file = join(directory, "ask.json");
    writeFileSync(file, JSON.stringify({ question: "Which example reports are public?", engines: ["chatgpt"] }));
    assert.match(JSON.parse((await cli("ask", project.id, file)).stdout).askId, /^[0-9a-f-]{36}$/);
    assert.equal(runtime.store.observations(project.id).length, 0);
    assert.equal(JSON.parse((await cli("workspace", project.id)).stdout).jobs.length, 0);
  } finally {
    await client.close(); await runtime.app.close(); rmSync(directory, { recursive: true, force: true });
  }
});

test("a lost automation reply can be recovered across clients without reapproving a changed account", async t => {
  const directory = mkdtempSync(join(tmpdir(), "opengeo-automation-receipt-"));
  const runtime = await start({ directory, port: 0, protector: {
    encrypt: value => Buffer.from(value), decrypt: value => value.toString(),
  } });
  const client = new Client({ name: "Local verification", version: "1.0.0" });
  t.after(async () => {
    await client.close();
    await runtime.app.close();
    rmSync(directory, { recursive: true, force: true });
  });
  await runtime.runner.stop();
  runtime.scheduler.stop();
  runtime.usage.setEnabled(false);
  const outbound = t.mock.method(globalThis, "fetch", () => { throw new Error("No provider calls expected"); });
  const setAccount = () => runtime.runner.providers.vault.set("deepseek", { provider: "deepseek", key: randomUUID() });
  setAccount();
  const project = runtime.store.createProject(projectInput.parse({ domain: "example.com", brand: "Example", prompts: ["How do we share a report?"] }));
  const env = Object.fromEntries(Object.entries({ ...process.env, OPENGEO_DATA_DIR: directory })
    .filter((entry): entry is [string, string] => entry[1] !== undefined));
  const command = resolve("node_modules/tsx/dist/cli.mjs");
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [command, "server/mcp.ts"], env, stderr: "pipe" }));
  assert.equal(client.getServerVersion()?.version, packageInfo.version);
  const file = join(directory, "request.json");
  const cli = async (commandName: string, request: object) => {
    writeFileSync(file, JSON.stringify(request));
    const args = [command, "server/cli.ts", commandName, ...(commandName.endsWith("ask") ? [project.id] : []), file];
    return JSON.parse((await promisify(execFile)(process.execPath, args, { env })).stdout);
  };
  const invoke = async (name: string, input: object) => {
    const reply = await client.callTool({ name, arguments: { projectId: project.id, ...input } });
    const body = (reply.content as { text: string }[])[0].text;
    if (reply.isError) throw new Error(body);
    return JSON.parse(body);
  };
  const question = { question: project.prompts[0], engines: ["deepseek"] };
  const estimate = await invoke("estimate_ask", question);
  assert.ok(estimate.totalUsd > 0);
  assert.deepEqual(Object.keys(estimate.expectedConnections), ["deepseek"]);
  assert.deepEqual(await cli("estimate-ask", question), estimate);
  const request = { ...question, requestId: randomUUID(), maxCostUsd: 2, expectedConnections: estimate.expectedConnections };
  const accepted = await invoke("ask_engines", request);
  assert.ok(accepted.askId);
  setAccount();
  assert.equal((await cli("ask", request)).askId, accepted.askId);
  assert.equal((await invoke("ask_engines", request)).askId, accepted.askId);
  await assert.rejects(invoke("ask_engines", { ...request, maxCostUsd: 3 }), /different|changed|already/i);
  await assert.rejects(invoke("ask_engines", { ...request, requestId: randomUUID() }), /connection or price changed/i);
  await assert.rejects(cli("ask", { ...request, requestId: randomUUID() }), /connection or price changed/i);
  assert.equal(runtime.store.jobs(project.id).length, 1);

  const connections = JSON.parse((await promisify(execFile)(process.execPath, [command, "server/cli.ts", "connections"], { env })).stdout);
  const current = await client.callTool({ name: "review_connections", arguments: {} });
  assert.deepEqual(JSON.parse((current.content as { text: string }[])[0].text), connections);
  assert.deepEqual(Object.keys(connections).sort(), ["connected", "expectedConnections", "measurementRequestEstimateUsd"]);
  assert.equal(connections.connected.deepseek, true);
  const workflow = { kind: "measure", provider: "deepseek", maxCostUsd: 1, requestId: randomUUID(),
    expectedConnections: connections.expectedConnections };
  const check = await invoke("start_workflow", workflow);
  assert.equal((await cli("run", { projectId: project.id, ...workflow })).id, check.id);
  const { requestId, expectedConnections, ...job } = workflow;
  const schedule = { job: { ...job, projectId: project.id }, expectedConnections, requestId: randomUUID(), frequency: "weekly",
    hour: 9, timezone: "UTC", monthlyBudgetUsd: 10 };
  const saved = await cli("schedule", schedule);
  assert.ok(saved.id);
  setAccount();
  assert.equal((await invoke("start_workflow", workflow)).id, check.id);
  assert.equal((await cli("schedule", schedule)).id, saved.id);
  await assert.rejects(invoke("start_workflow", { ...workflow, requestId: randomUUID() }), /connection or price changed/i);
  await assert.rejects(cli("schedule", { ...schedule, requestId: randomUUID() }), /connection or price changed/i);
  assert.equal(runtime.scheduler.list().length, 1);
  assert.equal(runtime.store.jobs(project.id).length, 2);
  assert.equal(outbound.mock.callCount(), 0);
});
