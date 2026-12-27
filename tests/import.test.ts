import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../server/storage.js";
import { projectInput, jobInput } from "../server/contracts.js";
import { exportProject, reportMarkdown } from "../server/export.js";
import { importProject, previewImport, restoreBackup } from "../server/import.js";
import { comparisonKey, recheckComparison, summarize } from "../server/analysis.js";
import { parsePage } from "../server/audit.js";

test("backup restores reviewed suggestions, competitors and recommendation evidence to their originating checks", () => {
  const directory = mkdtempSync(join(tmpdir(), "opengeo-review-restore-")), store = new Store(directory);
  try {
    const project = store.createProject(projectInput.parse({ domain: "example.com", brand: "Example" }));
    const start = (kind: string, scope = {}) => store.enqueue(jobInput.parse({ projectId: project.id, kind, ...scope }), "portable-" + kind);
    const finish = (id: string, result: object) => store.updateJob(id, { status: "completed", result });
    const audit = start("audit");
    const page = parsePage("https://example.com/", 200, "<title>Example</title>");
    store.put("page", project.id, audit.id, page);
    finish(audit.id, {});
    const suggestions = start("discover", { auditJobId: audit.id });
    finish(suggestions.id, { version: 4, pagesRead: 1, auditJobId: audit.id, model: "private-fixture",
      questions: [{ text: "Where can I find examples?", intent: "discover", pageIds: [page.id],
        sources: [{ url: page.url, title: "Example" }] }] });
    const check = start("measure");
    const answer = { id: "answer", projectId: project.id, jobId: check.id, prompt: "Which example?", platform: "chat_gpt",
      provider: "chatgpt" as const, locale: "en-US", model: "private-fixture", surface: "api" as const,
      observedAt: new Date().toISOString(), answer: "Read Example Guides.", mentioned: true, cited: false,
      citations: [{ url: "https://example.org/" }], costUsd: 0 };
    store.put("observation", project.id, check.id, answer);
    const sites = { competitors: [], references: [{ name: "Example Guides", domain: "example.org", role: "reference",
      observationIds: [answer.id], category: "publisher", categoryEvidence: { observationId: answer.id, quote: "Example Guides", source: "answer" } }] };
    finish(check.id, { metrics: summarize([answer], 1), comparisonKey: comparisonKey(project, check, [answer]), ...sites });
    const roles = start("competitors", { measurementJobId: check.id });
    finish(roles.id, { measurementJobId: check.id, ...sites });
    const advice = start("diagnose", { measurementJobId: check.id });
    finish(advice.id, { findings: 0, measurementJobId: check.id, pagesReviewed: 1, model: "private-fixture" });
    const archive = exportProject(store, project.id);
    assert.doesNotMatch(JSON.stringify(archive), /private-fixture/);
    const copy = importProject(store, archive).project;
    const jobs = store.jobs(copy.id);
    const saved = (kind: string) => jobs.find(job => job.kind === kind)!;
    const savedPage = store.pages(copy.id)[0], savedAnswer = store.observations(copy.id)[0];
    assert.deepEqual((saved("discover").result as any).questions[0].pageIds, [savedPage.id]);
    assert.equal(saved("discover").auditJobId, saved("audit").id);
    assert.equal(saved("competitors").measurementJobId, saved("measure").id);
    for (const kind of ["measure", "competitors"]) {
      const site = (saved(kind).result as any).references[0];
      assert.deepEqual(site.observationIds, [savedAnswer.id]);
      assert.equal(site.categoryEvidence.observationId, savedAnswer.id);
    }
    assert.equal((saved("diagnose").result as any).measurementJobId, saved("measure").id);
    assert.equal(saved("diagnose").measurementJobId, saved("measure").id);
    const invalid = { ...archive, jobs: archive.jobs.map(job => job.id === roles.id
      ? { ...job, result: { ...sites, measurementJobId: audit.id } } : job) };
    assert.throws(() => importProject(store, invalid), /unrelated or missing evidence/);
    assert.equal(store.projects().length, 2);
    finish(roles.id, sites);
    const legacyReview = exportProject(store, project.id).jobs.find(job => job.id === roles.id)?.result;
    assert.equal((legacyReview as { measurementJobId?: string })?.measurementJobId, check.id);
  } finally { store.close(); rmSync(directory, { recursive: true, force: true }); }
});
test("audit backups preserve coverage warnings without restoring crawl state", () => {
  const directory = mkdtempSync(join(tmpdir(), "opengeo-audit-restore-")), store = new Store(directory);
  try {
    const project = store.createProject(projectInput.parse({ domain: "example.com", brand: "Example" }));
    const audit = store.enqueue(jobInput.parse({ projectId: project.id, kind: "audit", maxPages: 3 }), "portable-audit");
    store.put("page", project.id, audit.id, parsePage("https://example.com/", 200, "<title>Example</title>"));
    const coverage = { attempted: 3, fetched: 1, maxPages: 3, truncated: true, remainingDiscovered: 9,
      failed: [{ url: "https://example.com/offline", reason: "Timeout" }],
      excludedByRobots: ["https://example.com/private"], skippedNonHtml: ["https://example.com/file.pdf"] };
    store.updateJob(audit.id, { status: "completed", result: { coverage, continueCrawl: false, privateNote: "synthetic" } });
    const saved = exportProject(store, project.id);
    assert.deepEqual(saved.jobs[0].result, { coverage });
    const [copy] = restoreBackup(store, { format: "opengeo-backup", version: 1, projects: [saved] });
    assert.deepEqual(store.jobs(copy.project.id)[0].result, { coverage });
    assert.deepEqual(exportProject(store, copy.project.id).jobs[0].result, { coverage });
    const unsafe = { ...coverage, skippedNonHtml: ["http://127.0.0.1/private"] };
    const untrusted = importProject(store, { ...saved, jobs: [{ ...saved.jobs[0], result: { coverage: unsafe } }] });
    assert.equal(store.jobs(untrusted.project.id)[0].result, null);
    const legacy = importProject(store, { ...saved, jobs: [{ ...saved.jobs[0], result: null }] });
    assert.equal(store.jobs(legacy.project.id)[0].result, null);
    assert.equal(store.pages(legacy.project.id).length, 1);
  } finally { store.close(); rmSync(directory, { recursive: true, force: true }); }
});

test("the same backup can restore a deleted copy and subsequent retries reuse the replacement", () => {
  const directory = mkdtempSync(join(tmpdir(), "opengeo-repeat-restore-")), store = new Store(directory);
  try {
    const project = store.createProject(projectInput.parse({ domain: "example.com", brand: "Example" }));
    const backup = { format: "opengeo-backup", version: 1, projects: [exportProject(store, project.id)] };
    const first = restoreBackup(store, backup)[0].project;
    store.deleteProject(first.id, first.domain);
    const next = restoreBackup(store, backup)[0];
    assert.equal(next.replayed, false);
    assert.notEqual(next.project.id, first.id);
    assert.equal(restoreBackup(store, backup)[0].project.id, next.project.id);
    assert.deepEqual(new Set(store.projects().map(row => row.id)), new Set([project.id, next.project.id]));
  } finally { store.close(); rmSync(directory, { recursive: true, force: true }); }
});
test("portable restore isolates projects, preserves evidence provenance, and cannot replay paid work", () => {
  const directory = mkdtempSync(join(tmpdir(), "opengeo-import-test-")),
    store = new Store(directory);
  try {
    const project = store.createProject(
      projectInput.parse({ domain: "example.com", brand: "Example" }),
    );
    const job = store.enqueue(
      jobInput.parse({
        projectId: project.id,
        kind: "measure",
        provider: "dataforseo",
        maxCostUsd: 1,
      }),
      "portable-measure",
    );
    store.put("observation", project.id, job.id, {
      id: "original-observation",
      projectId: project.id,
      jobId: job.id,
      prompt: "An example?",
      provider: "dataforseo",
      platform: "chat_gpt",
      model: "model",
      locale: "en-US",
      observedAt: "2026-09-01T10:00:00Z",
      answer: "Example",
      citations: [{ url: "https://example.com" }],
      surface: "api",
      mentioned: true,
      cited: true,
      costUsd: 0.1,
    });
    const source = exportProject(store, project.id),
      restored = importProject(store, source);
    assert.notEqual(restored.project.id, project.id);
    const evidence = store.observations(restored.project.id)[0];
    assert.equal(evidence.observedAt, "2026-09-01T10:00:00Z");
    assert.equal(evidence.provider, "dataforseo");
    assert.notEqual(evidence.id, "original-observation");
    assert.equal(evidence.projectId, restored.project.id);
    assert.equal(store.job(evidence.jobId).status, "cancelled");
    assert.equal(importProject(store, source).project.id, restored.project.id);
    for (const surface of ["consumer_interface", "unknown"] as const) {
      const copy = importProject(store, { ...source, observations: [{ ...source.observations[0], surface }] });
      assert.equal(store.observations(copy.project.id)[0].surface, surface);
      assert.equal(store.job(store.observations(copy.project.id)[0].jobId).status, "cancelled");
    }
    const before = store.projects().length;
    assert.throws(() =>
      restoreBackup(store, {
        format: "opengeo-backup",
        version: 1,
        projects: [
          {
            ...source,
            project: { ...source.project, credentials: "never-accepted" },
          },
        ],
      }),
    );
    assert.equal(store.projects().length, before);
    assert.throws(() =>
      importProject(store, {
        ...source,
        observations: [
          {
            ...source.observations[0],
            citations: [{ url: "http://127.0.0.1/private" }],
          },
        ],
      }),
    );
  } finally {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("restore preserves run order, current drafts, comparable checks and artifact ownership", () => {
  const directory = mkdtempSync(join(tmpdir(), "opengeo-history-restore-")), store = new Store(directory);
  try {
    const project = store.createProject(projectInput.parse({ domain: "example.com", brand: "Example", prompts: ["An example?"] }));
    for (const [index, kind] of ["measure", "recheck"].entries()) {
      const job = store.enqueue(jobInput.parse({ projectId: project.id, kind, provider: "chatgpt", model: "fixture-model" }), "history-" + kind);
      const observation = { id: "answer-" + index, projectId: project.id, jobId: job.id,
        prompt: project.prompts[0], provider: "chatgpt" as const, platform: "chat_gpt", model: "fixture-model",
        locale: "en-US", observedAt: "2026-09-0" + (index + 1) + "T10:00:00Z", answer: index ? "Example" : "Another brand",
        citations: [], surface: "api" as const, mentioned: Boolean(index), cited: false, costUsd: 0 };
      store.put("observation", project.id, job.id, observation);
      store.updateJob(job.id, { status: "completed", result: { metrics: summarize([observation], 1),
        comparisonKey: comparisonKey(project, job, [observation]), credentials: "synthetic-must-not-export" } });
    }
    for (const index of [1, 2]) {
      const job = store.enqueue(jobInput.parse({ projectId: project.id, kind: "content", provider: "chatgpt" }), "draft-" + index);
      store.put("content", project.id, job.id, { id: "draft-" + index, topic: "Example topic", markdown: "Draft " + index,
        brief: "Example brief", review: { issues: [], requiresHumanReview: false }, status: "draft",
        requiresHumanReview: true, createdAt: "2026-09-0" + index + "T12:00:00Z", model: "fixture-model" });
      store.updateJob(job.id, { status: "completed" });
    }
    const source = exportProject(store, project.id);
    assert.equal(JSON.stringify(source).includes("synthetic-must-not-export"), false);
    const restored = importProject(store, source).project, restoredJobs = store.jobs(restored.id);
    assert.deepEqual(restoredJobs.map((job) => job.kind), source.jobs.map((job) => job.kind));
    assert.equal(restoredJobs.length, source.jobs.length);
    const drafts = store.artifacts<any>(restored.id, "content");
    assert.equal(drafts[0].markdown, "Draft 2");
    assert.equal(store.job(drafts[0].jobId).kind, "content");
    const comparison = recheckComparison(restoredJobs);
    assert.equal(comparison?.status, "comparable");
    assert.equal(comparison && "mentionPoints" in comparison ? comparison.mentionPoints : null, 100);
    assert.match(reportMarkdown(store, restored.id), /Brand presence: 100\.0%/);
    assert.equal(restoredJobs.filter((job) => ["queued", "running", "paused"].includes(job.status)).length, 0);
    const damaged = { ...source, observations: source.observations.slice(1) };
    assert.throws(() => previewImport(store, damaged), /answer count does not match/);
    assert.throws(() => importProject(store, damaged), /answer count does not match/);
    assert.equal(store.projects().length, 2);
    const partial = { ...source, jobs: source.jobs.map(job => job.kind === 'recheck'
      ? { ...job, result: { ...job.result, metrics: summarize(store.observations(project.id, job.id), 2) } } : job) };
    const incomplete = importProject(store, partial).project;
    assert.match(reportMarkdown(store, incomplete.id), /Answers collected: 1 of 2\n- Missing answers: 1/);
    const before = store.projects().length;
    const changedPlan = source.jobs.map(job => job.kind === 'measure'
      ? { ...job, result: { ...job.result, reportedPrompts: ['Different question?'] } } : job);
    assert.throws(() => importProject(store, { ...source, jobs: changedPlan }), /does not match/);
    assert.throws(() => previewImport(store, { ...source, content: [{ ...source.content[0], jobId: "foreign-job" }] }));
    assert.throws(() => previewImport(store, { ...source, content: [{ ...source.content[0], id: source.observations[0].id }] }));
    assert.equal(store.projects().length, before);
  } finally { store.close(); rmSync(directory, { recursive: true, force: true }); }
});
