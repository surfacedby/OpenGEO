import Fastify from "fastify";
import staticFiles from "@fastify/static";
import { randomBytes, randomUUID, timingSafeEqual, createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import { Store } from "./storage.js";
import { Vault } from "./vault.js";
import identity from "../brand/identity.json";
import { Connections, type CallbackListener } from "./oauth.js";
import { Providers } from "./providers.js";
import { consoleCapabilities } from "./console-capabilities.js";
import { questionDiscoveryVersion } from "./discovery.js";
import { Runner } from "./workflows.js";
import { Scheduler } from "./scheduler.js";
import { appendPrompts, validPromptOrigins } from "./prompt-origins.js";
import {
  projectInput,
  promptSource,
  type ProjectInput,
  jobInput,
  credentialInput,
  expectedConnectionsSchema,
  setupDraft,
  providers,
  ProviderError,
  auditCoverage,
  type Finding,
} from "./contracts.js";
import { publicUrl } from "./network.js";
import { topicSummaries, topicView, normalizeTopics, withTopicChecks } from "./topics.js";
import { workspacePresentation, currentFindings } from "./presentation.js";
import { auditFindings, auditFindingPresentation } from './audit.js';
import { SiteIcons } from "./site-icons.js";
import { displayedMeasurement, measurementPrompts } from "./portable-results.js";
import { UsageSharing } from "./usage.js";
import { searchConsoleProperties, searchConsoleQueries } from './search-console.js';
import { explicitPicks } from './named-alternatives.js';
import { brandAtCheck, comparisonForAnswer, sameComparison } from './portable-reviews.js';
import {
  measurementMetrics,
  recheckComparison,
  competitorEvidence,
} from "./analysis.js";
import { exportProject, reportMarkdown } from "./export.js";
import { publicObservation, publicJob, publicArtifact, publicSchedule } from './public-results.js';
import { askActivity, registerAsks } from "./asks.js";
import { htmlDocument } from "./markdown.js";
import { RemoteAccess, securityHeaders, type RemoteConfig } from "./remote-access.js";
import {
  previewImport,
  importProject,
  previewRestore,
  restoreBackup,
} from "./import.js";

const promptSnapshot = projectInput.pick({ prompts: true, promptOrigins: true, topics: true });
function checkPromptSnapshot(current: ProjectInput, expected?: z.infer<typeof promptSnapshot>) {
  if (!expected) return;
  const { prompts, promptOrigins, topics } = current;
  if (JSON.stringify(promptSnapshot.parse({ prompts, promptOrigins, topics })) !== JSON.stringify(expected))
    throw new ProviderError("setup", "Your prompts or topics changed. Copy your edits and reload to see the latest list.");
}

/** Older editors omit origins. Preserve only the entries they left in place. */
function retainedOrigins(current: ProjectInput, prompts = current.prompts) {
  if (!current.promptOrigins) return {};
  const tracked = new Set(prompts);
  return { promptOrigins: current.promptOrigins.filter(origin => tracked.has(origin.text)) };
}

export async function createApp(
  store: Store,
  vault: Vault,
  token = randomBytes(32).toString("base64url"),
  staticRoot = resolve("dist"),
  onConnected?: () => void,
  remoteOptions?: RemoteConfig,
  callbackListener?: CallbackListener,
) {
  const app = Fastify({ logger: false, bodyLimit: 20_000_000 });
  const remote = remoteOptions ? new RemoteAccess(remoteOptions, token) : undefined;
  const sessionCookie = "opengeo_session_" + createHash("sha256").update(token).digest("hex").slice(0, 16);
  const siteIcons = new SiteIcons(undefined, () => store.setting('cachedWebsiteIcons', true));
  const usage = new UsageSharing(store);
  store.onJobCompleted = (kind, provider) => { if (kind !== "discover" && kind !== "ask") usage.record(({ audit: "audit_completed", measure: "visibility_completed", recheck: "recheck_completed", diagnose: "analysis_completed", competitors: "analysis_completed", content: "content_created", revise: "content_revised" } as const)[kind], kind === "audit" ? null : provider ?? null); };
  store.onImprovementCompleted = () => usage.record("improvement_completed");
  const connections = new Connections(store, vault, () => {
      const address = app.server.address();
      return !remote && address && typeof address !== "string" ? "http://127.0.0.1:" + address.port : undefined;
    }, onConnected, callbackListener),
    p = new Providers(vault, connections),
    runner = new Runner(store, p),
    scheduler = new Scheduler(store);
  store.activeProfile = () => connections.profiles().active;
  const permittedHosts = new Set(["127.0.0.1", "localhost", "[::1]"]);
  app.addHook("onRequest", async (req, res) => {
    securityHeaders(res);
    if (remote) return remote.guard(req, res);
    const host = req.headers.host;
    let hostname: string;
    try {
      hostname = new URL("http://" + host).hostname;
    } catch {
      return res.code(403).send({ error: "Invalid host" });
    }
    if (!permittedHosts.has(hostname))
      return res.code(403).send({ error: "Remote exposure is disabled" });
    if (req.headers.origin) {
      let origin: URL;
      try {
        origin = new URL(req.headers.origin);
      } catch {
        return res.code(403).send({ error: "Invalid origin" });
      }
      if (
        !permittedHosts.has(origin.hostname) ||
        !["http:", "https:"].includes(origin.protocol) ||
        origin.host !== host
      )
        return res.code(403).send({ error: "Cross-origin request refused" });
    }
    // Opening the app from a link elsewhere is a top-level GET of the static shell, which has no
    // side effects; frames, subresources and every API request from another site stay refused.
    const topLevelPage = req.method === "GET" && !req.url.startsWith("/api/") &&
      req.headers["sec-fetch-mode"] === "navigate" && req.headers["sec-fetch-dest"] === "document";
    if (req.headers["sec-fetch-site"] === "cross-site" && !topLevelPage)
      return res.code(403).send({ error: "Cross-site request refused" });
    if (req.url.startsWith("/api/")) res.header("Cache-Control", "no-store");
    if (!req.url.startsWith("/api/") || req.url === "/api/session") return;
    const cookie = String(req.headers.cookie ?? "")
      .split(";")
      .map((c) => c.trim())
      .find((c) => c.startsWith(sessionCookie + "="))
      ?.split("=")[1];
    const provided =
      req.headers.authorization?.replace(/^Bearer /, "") ?? cookie ?? "";
    const a = Buffer.from(provided),
      b = Buffer.from(token);
    if (a.length !== b.length || !timingSafeEqual(a, b))
      return res.code(401).send({ error: "Local session required", code: "LOCAL_SESSION_REQUIRED" });
  });
  remote?.register(app);
  app.get("/healthz", () => ({ status: "ok" }));
  app.get("/api/access", () => ({ remote: Boolean(remote) }));
  app.setErrorHandler((error, req, res) => {
    if (error instanceof z.ZodError)
      return res.code(422).send({
        error: "Invalid request",
        fields: error.issues.map((i) => ({
          path: i.path,
          message: i.message,
        })),
      });
    if (error instanceof ProviderError)
      return res.code(409).send({ error: error.message, code: error.code });
    res
      .code(
        error instanceof Error && error.message.includes("not found")
          ? 404
          : 400,
      )
      .send({
        error:
          "The request could not be completed. Check the supplied settings.",
      });
  });
  app.get("/api/session", async (_, res) => {
    usage.record("workspace_opened", null, true);
    if (remote) return { product: identity.name, remote: true };
    res.header(
      "Set-Cookie",
      sessionCookie + "=" + token + "; HttpOnly; SameSite=Strict; Path=/",
    );
    res.header("Cache-Control", "no-store");
    return { product: identity.name };
  });
  app.get("/api/settings/usage-sharing", () => usage.status());
  app.get('/api/settings/website-icons', () => ({ enabled: store.setting('cachedWebsiteIcons', true) }));
  app.put('/api/settings/website-icons', (req) => {
    const input = z.object({ enabled: z.boolean() }).strict().parse(req.body);
    store.set('cachedWebsiteIcons', input.enabled);
    if (!input.enabled) siteIcons.disableCached();
    return input;
  });
  app.put("/api/settings/usage-sharing", (req, res) => {
    const input = z.object({ enabled: z.boolean() }).strict().safeParse(req.body);
    if (!input.success) return res.code(400).send({ error: "Choose whether to share usage." });
    return usage.setEnabled(input.data.enabled);
  });
  app.get("/api/projects", () => store.projects("active"));
  app.get("/api/projects/archived", () => store.archivedProjects());
  app.post("/api/projects/:id/archive", (req) => {
    const { id } = req.params as { id: string };
    if (runner.hasActiveProject(id)) throw new ProviderError("in_progress", "Wait for this website’s check or cancellation to finish.");
    return store.archiveProject(id);
  });
  app.post("/api/projects/:id/restore", (req) => store.restoreProject((req.params as { id: string }).id));
  // The saved prompt list can stay unchanged across many draft edits. A restart
  // or a retry of an identical write must still recognize the same revision.
  const draftRevision = z.string().regex(/^[a-f0-9]{64}$/);
  const draftRequest = setupDraft.extend({ revision: draftRevision.optional() });
  function versionDraft(value: z.infer<typeof setupDraft>) {
    const draft = setupDraft.parse(value);
    return { ...draft, revision: createHash("sha256").update(JSON.stringify(draft)).digest("hex") };
  }
  function currentDraft() {
    const value = store.setting<z.infer<typeof setupDraft> | null>("setupDraft", null);
    return value && versionDraft(value);
  }
  function checkDraft(actual?: string, expected?: string) {
    if (actual !== expected)
      throw new ProviderError("setup", "Another window changed this setup. Copy your edits and reload to see the saved questions.");
  }
  app.get("/api/onboarding", () => {
    const saved = store.setting<any>("onboarding", null);
    if (saved) return { ...saved, draft: currentDraft() };
    const state = { completed: store.projects().length > 0 };
    store.set("onboarding", state);
    return { ...state, draft: currentDraft() };
  });
  app.put("/api/onboarding/draft", (req) => {
    const input = z.union([
      draftRequest.extend({ expectedPrompts: promptSnapshot.optional() })
        .transform(({ expectedPrompts, revision, ...draft }) => ({ expectedPrompts, revision, draft })),
      z.object({ clear: z.literal(true), revision: draftRevision }).strict()
        .transform(({ revision }) => ({ revision, draft: null, expectedPrompts: undefined })),
    ]).nullable().parse(req.body);
    const draft = input?.draft ?? null;
    return store.db.transaction(() => {
      const pending = currentDraft();
      if (pending?.projectId && draft?.projectId !== pending.projectId)
        throw new ProviderError("setup", "Another website is being set up. Reload to continue.");
      if (draft?.projectId) {
        if (!pending && store.setting<{ completed: boolean } | null>("onboarding", null)?.completed)
          throw new ProviderError("setup", "Setup has finished. Reload to see your website.");
        // A delayed autosave must not replace reviewed questions or erase a run started in another window.
        if (!input?.expectedPrompts || (pending?.checkJobId && draft.checkJobId !== pending.checkJobId))
          throw new ProviderError("setup", "This setup has changed. Reload to see the current website.");
        checkPromptSnapshot(store.project(draft.projectId), input.expectedPrompts);
      }
      validateSetupJobs(draft);
      const revision = draft && versionDraft(draft).revision;
      if (pending && revision === pending.revision) return { saved: true, revision };
      checkDraft(pending?.revision, input?.revision);
      store.set("setupDraft", draft);
      return { saved: true, revision };
    })();
  });
  app.post("/api/onboarding/website", (req) => {
    const input = z.object({ project: projectInput, draft: draftRequest, expectedPrompts: promptSnapshot.optional() }).strict().parse(req.body);
    const { revision, ...submitted } = input.draft;
    let project = parseProject(input.project);
    return store.db.transaction(() => {
      const pending = currentDraft();
      // A retried create may recover its own draft. It must never reset prompts
      // or overwrite a website another tab has already saved.
      if (pending?.projectId && !input.draft.projectId) {
        const current = store.project(pending.projectId);
        if (current.domain === project.domain) return { project: current, draft: pending };
        throw new ProviderError("setup", "Another website is being set up. Reload to continue.");
      }
      if (input.draft.projectId && (pending?.projectId !== input.draft.projectId || pending.checkJobId || !input.expectedPrompts))
        throw new ProviderError("setup", "This setup has changed. Reload to see the current website.");
      if (!input.draft.projectId) checkDraft(pending?.revision, revision);
      if (!input.draft.projectId && store.archivedProjects().some(site => site.domain.replace(/\.$/, "") === project.domain))
        throw new ProviderError("archived", "This website is archived. Restore it from Archived websites.");
      if (!input.draft.projectId && store.projects("active").some(site => site.domain.replace(/\.$/, "") === project.domain))
        throw new ProviderError("setup", "This website is already saved. Open it from the website list.");
      if (input.draft.projectId) {
        const { id, createdAt, ...current } = store.project(input.draft.projectId);
        if (pending?.revision === versionDraft(submitted).revision &&
            JSON.stringify(current.prompts) === JSON.stringify(project.prompts) &&
            JSON.stringify(current.promptOrigins) === JSON.stringify(project.promptOrigins))
          return { project: { id, createdAt, ...current }, draft: pending };
        checkPromptSnapshot(current, input.expectedPrompts);
        checkDraft(pending?.revision, revision);
        // Only the questions are edited here. Keep concurrent brand and competitor changes.
        project = parseProject({ ...current, prompts: project.prompts, ...(project.promptOrigins
          ? { promptOrigins: project.promptOrigins } : retainedOrigins(current, project.prompts)) });
      }
      const saved = input.draft.projectId ? store.updateProject(input.draft.projectId, project) : store.createProject(project);
      const draft = { ...submitted, projectId: saved.id };
      validateSetupJobs(draft);
      store.set("setupDraft", draft);
      return { project: saved, draft: versionDraft(draft) };
    })();
  });
  app.post("/api/onboarding/start", (req) => {
    const competitors = projectInput.shape.competitors.removeDefault();
    const { backgroundCrawl, finishLater, measurementOnly, expectedPrompts, revision, competitorSelection, ...draft } = draftRequest.extend({
      expectedPrompts: promptSnapshot.optional(),
      competitorSelection: z.object({ expected: competitors, selected: competitors }).strict().optional(),
      backgroundCrawl: z.boolean().default(false),
      finishLater: z.boolean().default(false),
      measurementOnly: z.boolean().default(false),
    }).parse(req.body);
    if (!draft.projectId) throw new ProviderError("setup", "Add a website before finishing setup.");
    const project = store.project(draft.projectId);
    checkPromptSnapshot(project, expectedPrompts);
    const pending = currentDraft();
    if (pending?.projectId && pending.projectId !== draft.projectId)
      throw new ProviderError("setup", "Another website is being set up. Reload to continue.");
    const completion = createHash("sha256").update(JSON.stringify([draft.projectId, revision, finishLater, backgroundCrawl, draft.localOnly, draft.provider, measurementOnly, competitorSelection])).digest("hex");
    if (!pending) {
      const receipt = store.setting<{ completion: string; jobId?: string } | null>("setupCompletion", null);
      if (receipt?.completion === completion) return { project, job: receipt.jobId ? store.job(receipt.jobId) : null };
      throw new ProviderError("setup", "Setup has finished. Reload to see your website.");
    }
    checkDraft(pending.revision, revision);
    if (!finishLater && !draft.localOnly && !vault.status()[draft.provider])
      throw new ProviderError("setup", "Reconnect your selected provider, or choose local audits only.");
    if (!finishLater && !measurementOnly && !draft.localOnly && ["dataforseo", "openrouter"].includes(draft.provider) && !(vault.status().dataforseo && vault.status().openrouter))
      throw new ProviderError("setup", "Connect both DataForSEO and OpenRouter for measurements, analysis and content.");
    // Finishing setup is one durable transaction, so an interrupted response cannot queue duplicate audits.
    return store.db.transaction(() => {
      let saved = project;
      if (competitorSelection) {
        // A second window can finish setup or edit competitors between the
        // results screen and confirmation. Never patch that list separately.
        if (!pending.checkJobId || JSON.stringify(project.competitors) !== JSON.stringify(competitorSelection.expected))
          throw new ProviderError("setup", "Your competitor list changed. Reload to review the saved websites.");
        const { id, createdAt, ...current } = project;
        saved = store.updateProject(id, parseProject({ ...current, competitors: competitorSelection.selected }));
      }
      const backgroundAudit = !finishLater && backgroundCrawl ? setupAudit(saved, 10000, true) : null;
      const job = !finishLater && draft.localOnly ? backgroundAudit ?? setupAudit(saved) : null;
      const consent = store.setting<{ enabled: boolean } | null>("usageConsent", null);
      if (!consent && !store.setting<any>("onboarding", null)?.completed) usage.setEnabled(usage.status().enabled);
      store.set("onboarding", { completed: true });
      store.set("setupCompletion", { completion, jobId: job?.id });
      store.set("setupDraft", null);
      usage.record("setup_completed", null, true);
      return { project: saved, job };
    })();
  });
  app.post("/api/onboarding/questions", (req) => {
    const { requestId, revision, expectedConnections, ...input } = z.object({
      projectId: z.string().uuid(), provider: z.enum(["chatgpt", "openrouter", "console"]),
      maxCostUsd: z.number().finite().min(0).max(100).default(0), requestId: z.string().uuid().optional(),
      revision: draftRevision.optional(), expectedConnections: expectedConnectionsSchema.optional(),
    }).strict().parse(req.body);
    const project = store.project(input.projectId);
    return store.db.transaction(() => {
      const pending = currentDraft();
      const key = createHash("sha256").update(JSON.stringify([questionDiscoveryVersion, project.domain, project.brand, project.aliases, project.locale, project.knowledge.slice(0, 4000), input.provider, input.maxCostUsd])).digest("hex");
      const request = "setup-questions:" + project.id + ":" + key + (requestId ? ":" + requestId : "");
      if (revision) {
        if (pending?.projectId !== project.id) throw new ProviderError("setup", "This setup has changed. Reload to see the current website.");
        if (pending.discoveryJobId && store.step(pending.discoveryJobId, "setupRequest")?.body === JSON.stringify({ request, revision, result: pending.revision }))
          return { ...store.job(pending.discoveryJobId), draftRevision: pending.revision };
        checkDraft(pending.revision, revision);
      }
      const active = store.jobs(project.id).find(job => job.kind === "discover" && ["queued", "running", "paused"].includes(job.status) && JSON.parse(store.step(job.id, "suggestionsContext")?.body ?? "null") === key);
      const job = active ?? store.enqueue(jobInput.parse({ ...input, kind: "discover", auditJobId: setupAudit(project, 6).id }), request, undefined, true, expectedConnections);
      if (!store.step(job.id, "suggestionsContext")) store.setStep(job.id, "suggestionsContext", "done", key);
      if (!store.step(job.id, "project")) store.setStep(job.id, "project", "done", project);
      if (pending?.projectId === project.id && revision) {
        const { revision: previous, ...draft } = pending;
        const next = { ...draft, discoveryJobId: job.id };
        store.set("setupDraft", next);
        const result = versionDraft(next).revision;
        store.setStep(job.id, "setupRequest", "done", { request, revision: previous, result });
        return { ...job, draftRevision: result };
      }
      return job;
    })();
  });
  app.post("/api/onboarding/check", (req) => {
    const { projectId, expectedPrompts, expectedConnections, revision } = z.object({
      projectId: z.string().uuid(), expectedPrompts: promptSnapshot,
      revision: draftRevision.optional(), expectedConnections: expectedConnectionsSchema.optional(),
    }).strict().parse(req.body);
    return store.db.transaction(() => {
      const project = store.project(projectId);
      const draft = store.setting<z.infer<typeof setupDraft> | null>("setupDraft", null);
      if (draft?.projectId !== projectId) throw new ProviderError("setup", "This setup has changed. Reload to see the current website.");
      // Replaying the original approval must return its saved job before
      // deriving a new key from a brand someone may since have edited.
      const { checkJobId, ...beforeCheck } = draft;
      const currentRevision = versionDraft(draft).revision;
      if (checkJobId && revision === versionDraft(beforeCheck).revision)
        return { ...store.job(checkJobId), draftRevision: currentRevision };
      checkPromptSnapshot(project, expectedPrompts);
      checkDraft(currentRevision, revision);
      if (!project.prompts.length) throw new ProviderError("setup", "Select at least one question to check.");
      const key = createHash("sha256").update(JSON.stringify([project.domain, project.brand, project.aliases, project.prompts, project.locale])).digest("hex");
      const job = store.enqueue(jobInput.parse({ projectId, kind: "measure", provider: "chatgpt", discoverCompetitors: true, prepareRecommendations: true }), "setup-check:" + projectId + ":" + key, undefined, true, expectedConnections);
      if (!store.step(job.id, "project")) store.setStep(job.id, "project", "done", project);
      const next = { ...draft, checkJobId: job.id };
      store.set("setupDraft", next);
      return { ...job, draftRevision: versionDraft(next).revision };
    })();
  });
  /** Setup reuses an active or finished audit of this domain, so retried requests never queue a second one; an audit that did not finish is replaced rather than awaited. */
  function setupAudit(project: import("./contracts.js").Project, maxPages = 100, background = false) {
    const usable = store.jobs(project.id).find(job => job.kind === "audit" && ["queued", "running", "paused", "completed"].includes(job.status) &&
      job.maxPages >= maxPages && JSON.parse(store.step(job.id, "project")?.body ?? "null")?.domain === project.domain);
    if (usable) return usable;
    const job = store.enqueue(jobInput.parse({ projectId: project.id, kind: "audit", maxCostUsd: 0, maxPages, ...(background ? { background: true } : {}) }), "setup-audit:" + project.id + ":" + randomUUID());
    store.setStep(job.id, "project", "done", project);
    return job;
  }
  function validateSetupJobs(draft: z.infer<typeof setupDraft> | null) {
    for (const [id, kind] of [[draft?.discoveryJobId, "discover"], [draft?.checkJobId, "measure"]]) {
      if (!id) continue;
      const job = store.job(id);
      if (job.projectId !== draft?.projectId || job.kind !== kind)
        throw new ProviderError("setup", "This setup task belongs to a different website.");
    }
  }
  app.post(
    "/api/import/preview",
    (req) => previewImport(store, req.body).summary,
  );
  function restoreWork<T>(restore: () => T): T {
    return store.db.transaction(() => {
      const firstProject = store.projects().length === 0;
      const result = restore();
      if (firstProject && store.projects().length > 0) {
        store.set("onboarding", { completed: true });
        store.set("setupDraft", null);
        // Restoring history does not grant consent or start a new workflow.
        if (store.setting("usageConsent", null) === null) store.set("usageSetupDefault", false);
      }
      return result;
    })();
  }
  app.post("/api/import", (req) => restoreWork(() => importProject(store, req.body)));
  app.get("/api/backup", () => ({
    format: "opengeo-backup",
    version: 1,
    projects: store.projects().map((p) => exportProject(store, p.id)),
  }));
  app.post("/api/backup/preview", (req) => previewRestore(store, req.body));
  app.post("/api/backup/restore", (req) => restoreWork(() => restoreBackup(store, req.body)));
  const parseProject = (raw: unknown) => {
    const input = projectInput.refine(validPromptOrigins, { message: "Each source must match a different tracked prompt.", path: ["promptOrigins"] }).parse(raw);
    try { input.domain = publicUrl(input.domain).hostname.replace(/^www\./, "").replace(/\.$/, ""); }
    catch { throw new z.ZodError([{ code: "custom", path: ["domain"], message: "Enter a public website address without embedded credentials." }]); }
    for (const [index, competitor] of input.competitors.entries()) {
      try { publicUrl(competitor); }
      catch { throw new z.ZodError([{ code: "custom", path: ["competitors", index], message: "Enter a public competitor website without embedded credentials." }]); }
    }
    input.topics = normalizeTopics(input);
    return input;
  };
  app.post("/api/projects", (req) =>
    store.createProject(parseProject(req.body)),
  );
  app.put("/api/projects/:id", (req) => {
    const id = (req.params as { id: string }).id;
    const project = parseProject(req.body);
    return store.updateProject(id, { ...retainedOrigins(store.project(id), project.prompts), ...project });
  });
  app.patch("/api/projects/:id", (req) => {
    const id = (req.params as any).id;
    const { expectedPrompts, ...parsed } = projectInput.omit({ domain: true }).partial().extend({ expectedPrompts: promptSnapshot.optional() }).parse(req.body);
    const patch = Object.fromEntries(Object.entries(parsed).filter(([key]) => Object.hasOwn(req.body as object, key)));
    const { id: _id, createdAt: _createdAt, ...current } = store.project(id);
    checkPromptSnapshot(current, expectedPrompts);
    const retained = Object.hasOwn(patch, "prompts") ? retainedOrigins(current, parsed.prompts) : {};
    return store.updateProject(id, parseProject({ ...current, ...retained, ...patch }));
  });
  app.delete("/api/projects/:id", (req) => {
    const input = z.object({ confirmation: z.string() }).strict().parse(req.body);
    if (runner.hasActiveProject((req.params as any).id)) throw new ProviderError('in_progress', 'Wait for this brand\'s current scan or cancellation to finish.');
    return store.deleteProject((req.params as any).id, input.confirmation);
  });
  app.get('/api/projects/:id/search-console', req => searchConsoleProperties(store.project((req.params as { id: string }).id).domain));
  app.post('/api/projects/:id/search-console', req => {
    const { property } = z.object({ property: z.string().min(1).max(2048) }).strict().parse(req.body);
    return searchConsoleQueries(store.project((req.params as { id: string }).id).domain, property);
  });
  app.post('/api/projects/:id/prompts', (req) => {
    const input = z.object({
      prompts: z.array(z.string().trim().min(3).max(500)).min(1).max(200),
      source: promptSource.exclude(["ask"]).default("manual"),
    }).strict().parse(req.body);
    return store.db.transaction(() => {
      const id = (req.params as { id: string }).id;
      const saved = store.project(id);
      const { id: _id, createdAt: _createdAt, ...current } = saved;
      const updated = appendPrompts(current, input.prompts, input.source);
      return updated === current ? saved : store.updateProject(id, parseProject(updated));
    })();
  });
  app.get("/api/projects/:id/workspace", (req, res) => {
    const id = (req.params as any).id;
    const { pages: pageMode } = z.object({ pages: z.enum(['full', 'lazy']).default('full') }).strict().parse(req.query);
    // Read the revision first: a concurrent external write during assembly must invalidate the next poll.
    const revision = store.workspaceRevision();
    const etag = '"' + createHash('sha256').update(id + ':' + pageMode + ':' + revision).digest('hex') + '"';
    const project = store.project(id);
    // Authorization and project existence are checked before accepting the browser's in-memory validator.
    res.header('ETag', etag);
    if (req.headers['if-none-match'] === etag) return res.code(304).send();
    const jobs = store.jobs(id),
      brandJobs = jobs.filter((job) => !job.topicId);
    const audit = jobs.find(
        (j) => j.kind === "audit" && (j.status === "completed" || ['queued', 'running', 'paused'].includes(j.status) && store.pageCount(id, j.id) > 0),
      ),
      measure = displayedMeasurement(brandJobs, (job) => store.answerCount(id, job.id));
    const observations = measure ? store.observations(id, measure.id) : [];
    const snapshot = measure ? store.step(measure.id, "project") : undefined;
    const prompts = measure ? measurementPrompts(measure, snapshot?.body ? JSON.parse(snapshot.body).prompts : null) : project.prompts;
    const coverage = auditCoverage.safeParse((audit?.result as any)?.coverage);
    const pages = audit && pageMode === 'full' ? store.pageSummaries(id, audit.id) : [];
    const pageFindings = new Map<string, Finding[] | null>();
    const auditJobs = new Set(jobs.filter(job => job.kind === 'audit').map(job => job.id));
    const findings = currentFindings(pageMode === 'lazy' ? store.nonAuditFindings(id) : store.findings(id), jobs, audit?.id).map(finding => {
      if (!auditJobs.has(finding.jobId)) return finding;
      // Accepted older work still needs its original evidence, but polling must not load every historical crawl.
      const current = finding.evidenceIds.map(evidenceId => {
        if (!pageFindings.has(evidenceId)) {
          const page = store.pageEvidence(id, evidenceId);
          pageFindings.set(evidenceId, page ? auditFindings(project, finding.jobId, [page]) : null);
        }
        return pageFindings.get(evidenceId);
      }).find(Boolean);
      const copy = current?.find(item => item.kind === finding.kind);
      return copy ? { ...finding, title: copy.title, description: copy.description, steps: copy.steps } : finding;
    });
    const metrics = measurementMetrics(measure, observations, measure ? (prompts?.length ?? observations.length) : 0);
    const presentation = workspacePresentation(brandJobs, measure, observations, prompts, metrics.requested, pages);
    if (pageMode === 'lazy' && audit) presentation.audit = store.pageCatalog.summary(id, audit.id);
    const auditCounts = pageMode === 'lazy' ? store.pageCatalog.findingCounts(id, audit?.id) : { total: 0, done: 0 };
    return {
      project,
      projectRevision: store.projectRevision(project),
      jobs: jobs.filter((job) => job.kind !== "ask").map(publicJob),
      askActivity: askActivity(jobs),
      auditCoverage: coverage.success ? coverage.data : null,
      pages,
      pageMode,
      auditId: audit?.id ?? null,
      revision,
      findingCounts: { total: findings.length + auditCounts.total, done: findings.filter(finding => finding.status === 'done').length + auditCounts.done },
      observations: observations.map(publicObservation),
      findings,
      content: store.artifacts(id, "content").map(publicArtifact),
      metrics,
      presentation: { ...presentation, history: withTopicChecks(presentation.history, jobs, project) },
      measurement: measure ? publicJob(measure) : null,
      comparison: recheckComparison(brandJobs),
      competitors: competitorEvidence(project, observations),
      topics: topicSummaries(store, project, jobs),
    };
  });
  app.get('/api/projects/:id/checks/:check/pages', (req, res) => {
    const { id, check } = z.object({ id: z.string().uuid(), check: z.string().uuid() }).parse(req.params);
    store.project(id);
    const job = store.job(check);
    if (job.projectId !== id || job.kind !== 'audit') return res.code(404).send({ error: 'Website check not found' });
    const input = z.object({
      query: z.string().max(300).default(''),
      tab: z.enum(['all', 'attention', 'unavailable', 'excluded']).default('all'),
      grouping: z.enum(['type', 'folder', 'none']).default('type'), group: z.string().max(500).optional(),
      offset: z.coerce.number().int().min(0).max(1000000).default(0),
      limit: z.coerce.number().int().min(1).max(50).default(10),
      groupOffset: z.coerce.number().int().min(0).max(1000000).default(0),
    }).strict().parse(req.query);
    return { checkId: check, ...store.pageCatalog.list(id, check, input) };
  });
  app.get('/api/projects/:id/checks/:check/page-suggestions', (req, res) => {
    const { id, check } = z.object({ id: z.string().uuid(), check: z.string().uuid() }).parse(req.params);
    store.project(id);
    const job = store.job(check);
    if (job.projectId !== id || job.kind !== 'audit') return res.code(404).send({ error: 'Website check not found' });
    const { query } = z.object({ query: z.string().max(300).default('') }).strict().parse(req.query);
    return { pages: store.pageCatalog.suggestions(id, check, query) };
  });
  app.get('/api/projects/:id/checks/:check/pages/:page', (req, res) => {
    const { id, check, page: pageId } = z.object({ id: z.string().uuid(), check: z.string().uuid(), page: z.string().uuid() }).parse(req.params);
    const project = store.project(id), job = store.job(check);
    if (job.projectId !== id || job.kind !== 'audit') return res.code(404).send({ error: 'Website check not found' });
    const page = store.pageCatalog.page(id, check, pageId);
    if (!page) return res.code(404).send({ error: 'Page not found' });
    const originals = new Map<string, ReturnType<Store['pageEvidence']>>();
    const findings = store.pageCatalog.findings(id, check, page.url).map(finding => {
      const evidence = finding.evidenceIds.map(evidenceId => {
        if (!originals.has(evidenceId)) originals.set(evidenceId, store.pageEvidence(id, evidenceId));
        return originals.get(evidenceId);
      }).find(Boolean);
      return evidence ? auditFindingPresentation(project, finding, evidence) : finding;
    });
    return { page, findings };
  });
  app.get("/api/projects/:id/topics/:topic", (req) => {
    const { id, topic } = req.params as { id: string; topic: string };
    const project = store.project(id), found = project.topics.find((item) => item.id === topic);
    if (!found) throw new Error("Topic not found");
    const view = topicView(store, project, found);
    return { ...view, observations: view.observations.map(publicObservation), measurement: view.measurement ? publicJob(view.measurement) : null };
  });
  app.get("/api/projects/:id/site-icon", async (req, res) => {
    const id = (req.params as any).id;
    const { domain } = z.object({ domain: z.string().regex(/^[a-z0-9.-]{1,253}$/) }).strict().parse(req.query);
    const project = store.project(id);
    const known = new Set([project.domain, ...project.competitors.map(value => publicUrl(value).hostname)]);
    for (const observation of store.observations(id)) for (const citation of observation.citations) {
      try { known.add(publicUrl(citation.url).hostname); } catch { /* Invalid historical links cannot authorize network requests. */ }
    }
    if (![...known].some(host => host.replace(/^www\./, "") === domain.replace(/^www\./, ""))) return res.code(404).send();
    const icon = await siteIcons.get(domain);
    if (!icon) return res.code(404).send();
    return res.header("Cache-Control", "private, max-age=86400").type(icon.contentType).send(icon.bytes);
  });
  app.get('/api/projects/:id/checks/:check/answers', (req, res) => {
    const { id, check } = z.object({ id: z.string().uuid(), check: z.string().uuid() }).parse(req.params);
    const project = store.project(id);
    const job = store.job(check);
    if (job.projectId !== id || !['measure', 'recheck'].includes(job.kind)) return res.code(404).send();
    const answers = store.observations(id, check);
    if ((req.query as { alternatives?: string }).alternatives !== '1') return answers.map(publicObservation);
    const context = brandAtCheck(store, check);
    if (!context) return answers.map(publicObservation);
    const checkedBrand = { brand: context.brand, domain: context.domain, matchesProject: sameComparison(context, project) };
    return answers.map(answer => {
      const identity = comparisonForAnswer(context, answer);
      return { ...publicObservation(answer), checkedBrand, ...(identity && { picks: explicitPicks(identity, answer) }) };
    });
  });
  app.patch("/api/projects/:id/findings/:finding", (req) => {
    const status = z
      .enum(["open", "doing", "done"])
      .parse((req.body as any)?.status);
    return store.patchFinding(
      (req.params as any).id,
      (req.params as any).finding,
      status,
    );
  });
  app.get("/api/projects/:id/findings/:finding/evidence", (req) => {
    const { id, finding } = req.params as { id: string; finding: string };
    store.project(id);
    const row = store.findings(id).find((f) => f.id === finding);
    if (!row) throw new Error("Finding not found");
    const { pages, sources, observations } = store.evidenceRecords(id, row.evidenceIds);
    const found = new Set([...pages, ...sources, ...observations].map((record) => record.id));
    return {
      pages,
      sources,
      observations: observations.map(publicObservation),
      missing: row.evidenceIds.filter((key) => !found.has(key)).length + (row.consoleEvidence?.unresolvedAnswers ?? 0),
    };
  });
  const jobRequest = jobInput.safeExtend({
    expectedProjectRevision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    expectedConnections: expectedConnectionsSchema.optional(),
  });
  app.post("/api/jobs", (req) => {
    const { expectedProjectRevision, expectedConnections, ...input } = jobRequest.parse(req.body);
    if (input.kind === "ask") throw new ProviderError("capability", "Start an ask from its own endpoint, which shares its spending limit across engines.");
    const key = z
      .string()
      .min(8)
      .max(200)
      .parse(req.headers["idempotency-key"]);
    return publicJob(store.enqueue(input, key, expectedProjectRevision, true, expectedConnections));
  });
  app.patch("/api/projects/:id/content/:content", (req) => {
    const input = z
      .object({ markdown: z.string().max(500000), baseMarkdown: z.string().max(500000).optional(), recoverySession: z.string().uuid().optional() })
      .strict()
      .parse(req.body);
    const params = req.params as any;
    return publicArtifact(store.editContent(params.id, params.content, input.markdown, input.baseMarkdown, input.recoverySession));
  });
  app.get("/api/projects/:id/content/:content/recovery", (req) => {
    const { id, content } = req.params as { id: string; content: string };
    return store.previewContentRecovery(id, content);
  });
  app.post("/api/projects/:id/content/:content/recovery", (req) => {
    const { id, content } = req.params as { id: string; content: string };
    const { revision } = z.object({ revision: z.string().max(64).nullable() }).strict().parse(req.body);
    return store.openContentRecovery(id, content, revision);
  });
  app.put("/api/projects/:id/content/:content/recovery", (req) => {
    const { id, content } = req.params as { id: string; content: string };
    const input = z.object({ session: z.string().uuid(), sequence: z.number().int().positive().max(Number.MAX_SAFE_INTEGER), baseMarkdown: z.string().max(500000), markdown: z.string().max(500000) }).strict().parse(req.body);
    return store.protectContentEdit(id, content, input);
  });
  app.delete("/api/projects/:id/content/:content/recovery", (req) => {
    const { id, content } = req.params as { id: string; content: string };
    const { session } = z.object({ session: z.string().uuid() }).strict().parse(req.body);
    return store.discardContentRecovery(id, content, session);
  });
  registerAsks(app, { store, vault, providers: p, runner, parseProject });
  app.get("/api/jobs/:id", (req) => publicJob(store.job((req.params as any).id)));
  app.post("/api/jobs/:id/cancel", async (req) =>
    publicJob(await runner.cancel((req.params as any).id)),
  );
  app.post("/api/jobs/:id/dismiss", (req) => publicJob(store.dismissJob((req.params as any).id)));
  app.get("/api/jobs/:id/resume-preview", (req) => runner.resumePreview((req.params as any).id));
  app.post("/api/jobs/:id/recover-console-submission", async (req) =>
    publicJob(await runner.recoverConsoleSubmission((req.params as any).id)));
  app.post("/api/jobs/:id/resume", (req) => {
    const input = z.object({ reviewed: z.boolean().default(false), confirmedConnection: z.string().min(1).max(200).optional(),
      maxCostUsd: z.number().finite().min(0).max(10000).optional() }).strict().parse(req.body ?? {});
    return publicJob(runner.resume((req.params as any).id, input.reviewed, input.maxCostUsd, input.confirmedConnection));
  });
  app.get("/api/providers", () => ({
    connected: vault.status(),
    connectionRevisions: store.connectionRevisions(),
    chatgpt: connections.profiles(),
    measurementRequestEstimateUsd: store.setting(
      "measurementRequestEstimateUsd",
      0,
    ),
  }));
  const connectionEdit = z.object({ expectedConnections: expectedConnectionsSchema.optional() }).strict();
  app.put("/api/providers", async (req) => {
    const { expectedConnections = store.connectionRevisions(), ...credentials } = connectionEdit.loose().parse(req.body);
    const input = credentialInput.parse(credentials);
    store.assertReview(input.provider, expectedConnections);
    if (runner.hasActiveProvider(input.provider))
      throw new ProviderError("busy", "Stop the active workflow before changing this connection.");
    const attempt = connections.beginEdit(input.provider);
    await p.validateConnection(input);
    connections.assertCurrent(input.provider, attempt);
    store.assertReview(input.provider, expectedConnections);
    if (runner.hasActiveProvider(input.provider))
      throw new ProviderError("busy", "Stop the active workflow before changing this connection.");
    if (input.provider === "dataforseo") {
      const previous = vault.get(input.provider);
      // The price belongs to these credentials. Clear it first so an interrupted
      // vault write can never leave a new account using an old spending limit.
      if (previous?.login !== input.login || previous?.password !== input.password)
        store.set("measurementRequestEstimateUsd", 0);
    }
    vault.set(input.provider, input);
    return { connected: true, connectionRevisions: store.connectionRevisions() };
  });
  app.delete("/api/providers/:provider", async (req) => {
    const provider = z.enum(providers).parse((req.params as any).provider);
    store.assertReview(provider, connectionEdit.parse(req.body ?? {}).expectedConnections);
    if (runner.hasActiveProvider(provider))
      throw new ProviderError("busy", "Stop the active workflow before disconnecting this provider.");
    if (provider === "chatgpt") return connections.signOut();
    connections.beginEdit(provider);
    if (provider === "dataforseo") store.set("measurementRequestEstimateUsd", 0);
    vault.remove(provider);
    return { disconnected: true };
  });
  app.get("/api/providers/:provider/models", async (req) => {
    const provider = z.enum(providers).parse((req.params as any).provider);
    const { platform, previousCheck } = z.object({ platform: z.enum(['chat_gpt', 'gemini', 'perplexity', 'deepseek']).default('chat_gpt'),
      previousCheck: z.string().uuid().optional() }).parse(req.query);
    const previous = previousCheck ? store.job(previousCheck) : null;
    const models = await p.models(provider, platform);
    // A saved check stays private; its available choice can still be selected in the user's own connection settings.
    return models.map(model => ({ ...model, previous: !!previous && ['measure', 'recheck'].includes(previous.kind)
      && previous.provider === provider && previous.platform === platform && previous.model === model.id }));
  });
  app.get("/api/providers/console/capabilities", async () => {
    const result = await p.console("/capabilities");
    return consoleCapabilities(result.data);
  });
  app.post("/api/connections/:provider/start", (req) => {
    const provider = z
      .enum(["chatgpt", "openrouter"])
      .parse((req.params as any).provider);
    const input = connectionEdit
      .extend({
        profileId: z.string().optional(),
        headless: z.boolean().optional(),
      })
      .parse(req.body ?? {});
    store.assertReview(provider, input.expectedConnections);
    return connections.start(provider, input.profileId, remote && provider === "openrouter" ? true : input.headless)
      .then(result => ({ ...result, manualCallback: Boolean(remote) && provider === "chatgpt" }));
  });
  app.post("/api/connections/chatgpt/finish", async (req) => {
    const input = z.object({ state: z.string().min(32).max(100), callback: z.string().max(8192) }).strict().parse(req.body);
    await connections.completeCallback(input.state, input.callback);
    return { connected: true };
  });
  app.get("/api/connections/:provider/status", (req) => {
    const provider = z.enum(["chatgpt", "openrouter"]).parse((req.params as any).provider);
    const state = z.string().min(32).max(100).parse((req.query as any)?.state);
    return connections.status(provider, state);
  });
  app.post("/api/connections/openrouter/finish", async (req) => {
    const input = z
      .object({ state: z.string(), code: z.string() })
      .parse(req.body);
    await connections.finish(
      input.state,
      new URLSearchParams({ code: input.code }),
    );
    return { connected: true };
  });
  app.post("/api/connections/chatgpt/select", (req) => {
    const input = connectionEdit.extend({ id: z.string() }).parse(req.body);
    store.assertReview("chatgpt", input.expectedConnections);
    if (runner.hasActiveProvider("chatgpt"))
      throw new ProviderError(
        "busy",
        "Wait for the active ChatGPT workflow to finish before changing accounts.",
      );
    connections.select(input.id);
    return { selected: true };
  });
  app.put("/api/settings/measurement-estimate", (req) => {
    const { amount, expectedConnections } = connectionEdit.extend({ amount: z
      .number()
      .finite()
      .positive()
      .max(100) }).parse(req.body);
    store.assertReview("dataforseo", expectedConnections);
    store.approvedConnection("dataforseo");
    store.set("measurementRequestEstimateUsd", amount);
    return { amount, connectionRevisions: store.connectionRevisions() };
  });
  app.post("/api/connections/chatgpt/acknowledge-plan", (req) => {
    store.assertReview("chatgpt", connectionEdit.parse(req.body ?? {}).expectedConnections);
    connections.acknowledgePlan();
    return { acknowledged: true };
  });
  app.get("/api/schedules", () => scheduler.listWithHistory().map(publicSchedule));
  app.post("/api/schedules", (req) => {
    const key = z.string().min(8).max(200).parse(req.headers["idempotency-key"]);
    return publicSchedule(scheduler.add(req.body, key));
  });
  app.delete("/api/schedules/:id", (req) => {
    scheduler.remove((req.params as any).id);
    return { removed: true };
  });
  app.get("/api/projects/:id/export", (_req, res) => {
    const id = (_req.params as any).id;
    res.header(
      "Content-Disposition",
      'attachment; filename="opengeo-project.json"',
    );
    return exportProject(store, id);
  });
  app.get("/api/projects/:id/report", (_req, res) => {
    const text = reportMarkdown(store, (_req.params as any).id);
    usage.record("report_exported", null, true);
    if ((_req.query as any)?.format === "html") {
      res.type("text/html");
      return htmlDocument(identity.name + " report", text);
    }
    res.header(
      "Content-Disposition",
      'attachment; filename="opengeo-report.md"',
    );
    res.type("text/markdown");
    return text;
  });
  const root = staticRoot;
  if (existsSync(root)) {
    await app.register(staticFiles, { root });
    app.setNotFoundHandler((req, res) => {
      if (req.url.startsWith("/api/"))
        return res.code(404).send({ error: "Not found" });
      return res.sendFile("index.html");
    });
  }
  app.addHook("onClose", async () => {
    await usage.close();
    store.onJobCompleted = undefined;
    store.onImprovementCompleted = undefined;
    await runner.stop();
    scheduler.stop();
    connections.close();
  });
  return { app, runner, scheduler, token, usage };
}
