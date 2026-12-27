import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { Store } from "./storage.js";
import { projectInput, providers, jobKinds, contentTask, opportunityDetails, consoleFindingEvidence, ProviderError } from "./contracts.js";
import { editPlan, matchesEditTarget } from "./page-edits.js";
import { publicUrl, isPublicEvidenceUrl, viewerDestination } from "./network.js";
import { portableJobResult } from "./portable-results.js";
import { summarize } from "./analysis.js";
import { normalizeTopics } from "./topics.js";
import { topicNames } from "./topic-migration.js";
import { validPromptOrigins } from "./prompt-origins.js";
import { comparisonStep, portableComparisons, portableReview } from "./portable-reviews.js";
const date = z.string().datetime({ offset: true });
const id = z.string().min(1).max(200);
const safeUrl = z.string().refine(isPublicEvidenceUrl, "Use a public HTTP URL without credentials");
const citation = z
  .object({ url: safeUrl, title: z.string().optional(), viewerUrl: safeUrl.optional() })
  .strict().refine(row => !row.viewerUrl || viewerDestination(row.viewerUrl) === row.url, 'The viewer must identify the saved publisher page');
const page = z
  .object({
    id,
    jobId: id.optional(),
    url: safeUrl,
    fetchedAt: date,
    status: z.number().int(),
    title: z.string(),
    description: z.string(),
    h1: z.array(z.string()),
    text: z.string(),
    canonical: z.string(),
    noindex: z.boolean(),
    schemaTypes: z.array(z.string()),
    structuredDataLimitations: z.array(z.string()).optional(),
    links: z.array(z.string()),
  })
  .strict();
const observation = z
  .object({
    id,
    projectId: id,
    jobId: id,
    prompt: z.string(),
    provider: z.enum(providers),
    platform: z.string(),
    model: z.string().default('not-disclosed'),
    locale: z.string(),
    observedAt: date,
    capturedAt: date.optional(),
    cached: z.boolean().optional(),
    country: z.string().regex(/^[A-Z]{2}$/).optional(),
    answer: z.string(),
    citations: z.array(citation),
    retrievedSources: z.array(citation).optional(),
    surface: z.enum(["api", "consumer_interface", "unknown"]).default('unknown'),
    retrieval: z.enum(["web_search", "model_only", "provider_managed"]).optional(),
    webSearchConfirmed: z.boolean().optional(),
    searchQueries: z.array(z.string().min(1)).optional(),
    mentioned: z.boolean(),
    namedInAnswer: z.boolean().optional(),
    explicitRecommendation: z.boolean().optional(),
    otherChoices: z.array(z.string().trim().min(1).max(100)).optional(),
    mentionMethod: z.enum(['visible_prose', 'contextual_prose']).optional(),
    ambiguousName: z.literal(true).optional(),
    cited: z.boolean(),
    costUsd: z.number().nullable(),
  })
  .strict()
  .refine(row => row.explicitRecommendation !== true || row.namedInAnswer === true,
    'A recommended brand must be named in the answer.')
  .refine(row => !row.otherChoices || (row.explicitRecommendation !== undefined &&
    new Set(row.otherChoices.map(name => name.normalize('NFKC').toLowerCase())).size === row.otherChoices.length),
    'Each choice must occur once in a classified answer.');
const sourceEvidence = z.object({ id, jobId: id, url: safeUrl, title: z.string(), text: z.string(),
  fetchedAt: date, provenance: z.literal("managed_public_page") }).strict();
const finding = z
  .object({
    id,
    projectId: id,
    jobId: id,
    title: z.string(),
    description: z.string(),
    priority: z.enum(["high", "medium", "low"]),
    targetUrl: z.string(),
    pageCheckedAt: date.optional(),
    evidenceIds: z.array(id),
    steps: z.array(z.string()),
    confidence: z.enum(["known", "inferred"]),
    status: z.enum(["open", "doing", "done"]),
    kind: z.string(),
    planOrder: z.number().int().nonnegative().optional(),
    planGroup: z.number().int().nonnegative().optional(),
    opportunity: opportunityDetails.optional(),
    remoteId: id.optional(),
    evidenceAsOf: z.string().nullable().optional(),
    remoteScanId: id.optional(),
    consoleEvidence: consoleFindingEvidence.optional(),
  })
  .strict();
const content = z
  .object({
    id,
    jobId: id.optional(),
    topic: z.string(),
    task: contentTask.optional(),
    editPlan: editPlan.optional(),
    locale: projectInput.shape.locale.optional(),
    markdown: z.string(),
    brief: z.string(),
    review: z
      .object({
        issues: z.array(
          z
            .object({
              claim: z.string(),
              reason: z.string(),
              evidenceIds: z.array(id),
            })
            .strict(),
        ),
        requiresHumanReview: z.boolean(),
        scope: z.literal("numeric_and_absolute_statements").optional(),
        coverageComplete: z.boolean().optional(),
      })
      .strict(),
    status: z.enum(["draft", "needs_review"]),
    reviewCurrent: z.boolean().optional(),
    sourceEvidence: z.array(z.object({ id, url: safeUrl, title: z.string() }).strict()).optional(),
    sourceCoverage: z.object({ pagesAvailable: z.number().int().nonnegative(), pagesUsed: z.number().int().nonnegative(), excerpts: z.boolean() }).strict()
      .refine(value => value.pagesUsed <= value.pagesAvailable).optional(),
    derivedFrom: id.optional(),
    revisionInstructions: z.string().max(2000).optional(),
    requiresHumanReview: z.literal(true),
    createdAt: date,
    model: z.string().default('not-disclosed'),
    editedAt: date.optional(),
  })
  .strict();
export type PortableContent = z.infer<typeof content>;
const job = z
  .object({
    id,
    // Exports leave asks out, so an imported file never carries one.
    kind: z.enum(jobKinds).exclude(["ask"]),
    provider: z.enum(providers).optional(),
    model: z.string().optional(),
    platform: z.string(),
    status: z.enum([
      "queued",
      "running",
      "paused",
      "completed",
      "failed",
      "cancelled",
    ]),
    createdAt: date,
    updatedAt: date,
    spentUsd: z.number().nonnegative(),
    costBasis: z.enum(['reported', 'includes_estimates']).optional(),
    result: z.unknown().optional(),
    topicId: z.string().uuid().optional(),
  })
  .strict();
export const migrationPackage = z
  .object({
    format: z.literal("opengeo-project"),
    version: z.literal(1),
    exportedAt: date,
    project: z.preprocess(value => topicNames(value, true), projectInput.extend({ id, createdAt: date }).refine(validPromptOrigins, { message: "Each source must match a different tracked prompt.", path: ["promptOrigins"] })),
    jobs: z.array(z.preprocess(value => topicNames(value), job)),
    pages: z.array(page),
    sourceEvidence: z.array(sourceEvidence).default([]),
    observations: z.array(observation),
    findings: z.array(finding),
    content: z.array(content),
  })
  .strict();
export function previewImport(store: Store, input: unknown) {
  const data = migrationPackage.parse(input);
  publicUrl(data.project.domain);
  for (const competitor of data.project.competitors) publicUrl(competitor);
  data.project.topics = normalizeTopics(data.project);
  for (const row of data.pages) {
    publicUrl(row.url);
    for (const link of row.links) publicUrl(link);
  }
  for (const row of data.findings) if (row.targetUrl) publicUrl(row.targetUrl);
  for (const row of data.content) {
    if (row.task?.targetUrl) publicUrl(row.task.targetUrl);
    if (row.editPlan && (!matchesEditTarget(row.task, row.editPlan) || row.markdown))
      throw new Error('Page suggestions must belong to the reviewed page and stay separate from article drafts.');
    if (row.task?.findingId && !data.findings.some(finding => finding.id === row.task!.findingId && finding.targetUrl === (row.task!.targetUrl ?? '')))
      throw new Error('Draft references an unknown opportunity or a different target page');
  }
  const jobs = new Set(data.jobs.map((j) => j.id));
  if (jobs.size !== data.jobs.length) throw new Error("Duplicate job ids");
  const allIds = [...data.jobs, ...data.pages, ...data.sourceEvidence, ...data.observations, ...data.findings, ...data.content].map((row) => row.id);
  if (new Set(allIds).size !== allIds.length) throw new Error("Duplicate record ids");
  for (const row of [...data.pages, ...data.sourceEvidence, ...data.content])
    if (row.jobId && !jobs.has(row.jobId)) throw new Error("Evidence references an unknown job");
  for (const row of [...data.observations, ...data.findings])
    if (!jobs.has(row.jobId) || row.projectId !== data.project.id)
      throw new Error("Evidence belongs to a different project");
  const comparisons = portableComparisons(data.jobs, data.observations);
  // Losing a collected answer changes the rates. A genuinely unanswered question belongs in the missing total.
  const byJob = new Map<string, typeof data.observations>();
  for (const answer of data.observations) {
    const rows = byJob.get(answer.jobId);
    if (rows) rows.push(answer); else byJob.set(answer.jobId, [answer]);
  }
  for (const saved of data.jobs) {
    const measurement = portableJobResult(saved);
    if (!measurement) continue;
    const observations = byJob.get(saved.id) ?? [];
    if (measurement.metrics.completed !== observations.length)
      throw new ProviderError('evidence', 'The saved answer count does not match the check total. Export the project again or choose another backup.');
    if (!measurement.reportedPrompts) continue;
    const counts = new Map<string, number>();
    for (const prompt of measurement.reportedPrompts) counts.set(prompt, (counts.get(prompt) ?? 0) + 1);
    if (measurement.reportedPrompts.length !== measurement.metrics.requested)
      throw new Error('Reported question count does not match the saved check total.');
    for (const answer of observations) {
      const remaining = counts.get(answer.prompt) ?? 0;
      if (!remaining) throw new Error('Saved answer does not match the reported questions.');
      counts.set(answer.prompt, remaining - 1);
    }
  }
  return {
    data,
    byJob,
    comparisons,
    summary: {
      domain: data.project.domain,
      pages: data.pages.length,
      observations: data.observations.length,
      drafts: data.content.length,
      existing: store
        .projects()
        .filter((p) => p.domain === data.project.domain)
        .map((p) => ({ id: p.id, domain: p.domain })),
      strategy:
        "Create an independent local project. Existing work is preserved.",
    },
  };
}
export const backupPackage = z
  .object({
    format: z.literal("opengeo-backup"),
    version: z.literal(1),
    projects: z.array(migrationPackage),
  })
  .strict();
export function previewRestore(store: Store, input: unknown) {
  const backup = backupPackage.parse(input);
  return backup.projects.map(
    (project) => previewImport(store, project).summary,
  );
}
export function restoreBackup(store: Store, input: unknown) {
  const backup = backupPackage.parse(input);
  previewRestore(store, backup);
  return store.db.transaction(() =>
    backup.projects.map((project) => importProject(store, project)),
  )();
}

/** Imports retain collection provenance and never enqueue historical paid work. */
export function importProject(store: Store, input: unknown) {
  const { data, comparisons, byJob } = previewImport(store, input);
  const digest = createHash("sha256")
    .update(JSON.stringify(data))
    .digest("hex");
  return store.db.transaction(() => {
    const prior = store.setting<string | null>("import:" + digest, null);
    const existing = prior && store.findProject(prior);
    if (existing) return { project: store.project(existing.id), replayed: true };
    const { id: oldId, createdAt, ...configuration } = data.project;
    const project = store.createProject(configuration);
    const ids = new Map<string, string>();
    for (const row of [
      ...data.jobs,
      ...data.pages,
      ...data.sourceEvidence,
      ...data.observations,
      ...data.findings,
      ...data.content,
    ]) {
      if (ids.has(row.id)) throw new Error("Duplicate ids");
      ids.set(row.id, randomUUID());
    }
    const records = new Map<string, { kind: string; owner?: string }>();
    for (const job of data.jobs) records.set(job.id, { kind: ['measure', 'recheck'].includes(job.kind) ? 'measurement' : job.kind });
    for (const page of data.pages) records.set(page.id, { kind: 'page', owner: page.jobId });
    for (const answer of data.observations) records.set(answer.id, { kind: 'observation', owner: answer.jobId });
    for (const old of [...data.jobs].reverse()) {
      const measurement = portableJobResult(old);
      const observations = byJob.get(old.id) ?? [];
      const review = portableReview(old, (ref, kind, owner) => {
        const record = records.get(ref);
        if (!record || record.kind !== kind || (owner !== undefined && record.owner !== owner))
          throw new Error('Saved review references unrelated or missing evidence.');
        return ids.get(ref)!;
      });
      const measuredResult = measurement
        ? { ...measurement, metrics: summarize(observations, measurement.metrics.requested),
          analysis: measurement.analysis && measurement.analysis.measurementJobId === old.id
            ? { ...measurement.analysis, measurementJobId: ids.get(measurement.analysis.measurementJobId)! } : undefined } : null;
      const namedAlternatives = comparisons.alternatives.get(old.id)?.map(item => ({ ...item, observationId: ids.get(item.observationId)! }));
      const restored = {
        ...old,
        id: ids.get(old.id)!,
        projectId: project.id,
        status: old.status === "completed" ? "completed" : "cancelled",
        maxCostUsd: 0,
        render: false,
        webSearch: false,
        step: 0,
        progress: "Imported historical work. Original status: " + old.status,
        error: null,
        result: measuredResult || namedAlternatives ? { ...measuredResult, ...review, ...(namedAlternatives && { namedAlternatives }) } : review,
        ...(review && 'measurementJobId' in review && { measurementJobId: review.measurementJobId }),
        ...(review && 'auditJobId' in review && { auditJobId: review.auditJobId }),
        importedAt: new Date().toISOString(),
        originalId: old.id,
      };
      store.db
        .prepare("INSERT INTO jobs VALUES(?,?,?,?,?)")
        .run(
          restored.id,
          project.id,
          restored.status,
          JSON.stringify(restored),
          "import:" + digest + ":" + old.id,
        );
      const context = comparisons.contexts.get(old.id);
      if (context) store.setStep(restored.id, comparisonStep, 'done', context);
    }
    // Older version-one exports omit page/draft job ownership. Only those
    // records need a synthetic historical container; it must not become the
    // newest completed audit when every record has its original job mapping.
    const needsFallback = [...data.pages, ...data.content].some((row) => !row.jobId);
    const fallback = needsFallback ? store.enqueue(
      {
        projectId: project.id,
        kind: "audit",
        platform: "chat_gpt",
        maxCostUsd: 0,
        render: false,
        webSearch: false,
        maxPages: 100,
      },
      "import:" + digest + ":artifacts",
    ) : null;
    if (fallback) store.updateJob(fallback.id, {
      status: "completed",
      progress: "Imported historical evidence",
      result: { imported: true },
    });
    for (const [kind, rows] of [
      ["page", data.pages],
      ["source", data.sourceEvidence],
      ["observation", data.observations],
      ["finding", data.findings],
      ["content", data.content],
    ] as const)
      for (const old of [...rows].reverse()) {
        const row = old as any;
        const jobId = ids.get(row.jobId) ?? fallback?.id;
        if (!jobId) throw new Error("Evidence references an unknown job");
        store.put(kind, project.id, jobId, {
          ...row,
          id: ids.get(row.id),
          ...("projectId" in row ? { projectId: project.id } : {}),
          ...("jobId" in row ? { jobId } : {}),
          ...("evidenceIds" in row
            ? {
                evidenceIds: row.evidenceIds.map(
                  (id: string) => ids.get(id) ?? id,
                ),
              }
            : {}),
          ...(kind === "content"
            ? {
                brief: row.brief.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/gi, (reference: string) => ids.get(reference) ?? reference),
                review: {
                  ...row.review,
                  issues: row.review.issues.map((issue: any) => ({
                    ...issue,
                    evidenceIds: issue.evidenceIds.map(
                      (id: string) => ids.get(id) ?? id,
                    ),
                  })),
                },
                ...(row.sourceEvidence ? { sourceEvidence: row.sourceEvidence.map((source: any) => ({ ...source, id: ids.get(source.id) ?? source.id })) } : {}),
                ...(row.derivedFrom ? { derivedFrom: ids.get(row.derivedFrom) ?? row.derivedFrom } : {}),
                ...(row.task ? { task: { ...row.task, ...(row.task.findingId ? { findingId: ids.get(row.task.findingId) } : {}) } } : {}),
              }
            : {}),
        });
      }
    store.set("import:" + digest, project.id);
    return { project, replayed: false };
  }).immediate();
}
