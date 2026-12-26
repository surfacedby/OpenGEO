import { randomUUID } from "node:crypto";
import { z } from "zod";
import { ProviderError, type Job, type Project } from "./contracts.js";
import { contentSources } from "./evidence-context.js";
import { draftPages } from './research-pages.js';
import { isPublicEvidenceUrl } from "./network.js";
import { consoleManaged, managedJob } from "./console-managed.js";
import { editPlan, matchesEditTarget } from "./page-edits.js";
import type { Runner } from "./workflows.js";

const source = z.object({ url: z.string().refine(isPublicEvidenceUrl), title: z.string() });
const result = z.object({ job: managedJob, brief: z.string().nullable(),
  edit_plan: editPlan.nullish(),
  draft: z.object({ title: z.string().nullable(), markdown: z.string().nullable() }).nullable(),
  review: z.object({ requires_human_review: z.literal(true), claim_scope: z.literal("numeric_and_absolute_statements"),
    coverage_complete: z.boolean(), issues: z.array(z.object({ claim: z.string(), support: z.string(), evidence_urls: z.array(source.shape.url) })) }),
  sources: z.array(source) });

/** Local documents retain their task and source review; purchases share one managed lifecycle. */
export async function consoleContent(runner: Runner, job: Job, project: Project, signal: AbortSignal) {
  const completed = runner.store.step(job.id, "content-result");
  if (completed?.state === "done") return JSON.parse(completed.body!);
  const { original, task } = runner.contentRequest(job, project);
  const { output, input } = await consoleManaged(runner, job, project, signal, () => {
    const finding = task.findingId ? runner.store.findings(project.id).find(row => row.id === task.findingId) : undefined;
    const managed = finding?.kind === 'console' ? finding : undefined;
    if (managed && (managed.consoleEvidence?.kind !== 'opportunity' || !managed.consoleEvidence.prompt ||
      !managed.remoteId || !managed.remoteScanId || managed.consoleEvidence.action !== (task.mode === 'page_update' ? 'content_update' : 'content_create')))
      throw new ProviderError('evidence', 'This recommendation needs a current question and page decision. Review the latest check before requesting content.');
    const question = managed?.consoleEvidence?.prompt ?? original?.topic ?? job.topic ?? project.brand;
    if (question.trim().length < 5 || [...question].length > 1000)
      throw new ProviderError('context', 'SurfacedBy needs a question between 5 and 1,000 characters. Choose a different question before requesting content.');
    const required = task.mode === "page_update" && task.targetUrl ? [task.targetUrl] : [];
    let urls: string[];
    if (original) urls = (original.sourceEvidence ?? []).map((source: { url: string }) => source.url);
    else if (managed) {
      // Console reloads its current decision and reads its target itself.
      // It can use the website as context for a new article without a local crawl.
      urls = required;
    } else {
      const audit = runner.store.jobs(project.id).find(item => item.kind === "audit" && item.status === "completed");
      const pages = draftPages(runner.store, project.id, audit?.id, finding?.evidenceIds);
      if (!pages.length) throw new ProviderError("evidence", "Complete a website audit before creating a draft.");
      urls = contentSources(pages, question, 65000, required).sources.map(page => page.url);
    }
    const note = original ? job.revisionInstructions ?? "" : project.knowledge;
    if (note.length > 4000) throw new ProviderError("context", "Shorten the supplied notes to 4,000 characters or fewer before requesting content.");
    const recommendation = task.recommendation;
    // SurfacedBy's limits are checked here so nothing is cut silently.
    if (recommendation && (recommendation.title.length > 200 || recommendation.description.length > 1200 || recommendation.steps.length > 8 || recommendation.steps.some(step => step.length > 500)))
      throw new ProviderError("context", "This recommendation is too long to include in a draft. Choose a shorter recommendation or start a draft from a question.");
    if (original && original.markdown.length > 32000)
      throw new ProviderError("context", "This draft is longer than SurfacedBy can revise. Choose ChatGPT or OpenRouter.");
    return {
      question, content_type: "blog_post", locale: original?.locale ?? project.locale, user_note: note,
      source_urls: [...new Set([...required, ...urls])].slice(0, 5),
      ...(recommendation ? { task: { action: task.mode === "page_update" ? "improve_page" : "create_page", ...recommendation } } : {}),
      ...(required.length ? { target_url: required[0] } : {}),
      ...(managed && { opportunity_id: managed.remoteId, opportunity_scan_id: managed.remoteScanId }),
      ...(original ? { original_draft: original.markdown } : {}),
    };
  }, result);
  const plan = output.edit_plan;
  if (plan && (!matchesEditTarget(task, plan) || output.draft))
    throw new ProviderError('invalid_response', 'The saved page suggestions do not match the requested edit. Resume to read this result again without a new charge.');
  if (!plan && !output.draft?.markdown?.trim())
    throw new ProviderError("invalid_response", "SurfacedBy did not return a completed draft. The saved request will not be submitted again.");
  const sources = output.sources.map(item => ({ ...item, id: randomUUID() }));
  const doc = { id: randomUUID(), topic: input.question, task, locale: input.locale,
    ...(plan && { editPlan: plan }),
    markdown: output.draft?.markdown ?? "", brief: output.brief ?? "", sourceEvidence: sources,
    sourceCoverage: { pagesAvailable: sources.length, pagesUsed: sources.length, excerpts: true },
    review: { requiresHumanReview: true, scope: output.review.claim_scope, coverageComplete: output.review.coverage_complete,
      issues: output.review.issues.map(issue => ({ claim: issue.claim, reason: "Source support: " + issue.support.replaceAll("_", " "),
        evidenceIds: sources.filter(source => issue.evidence_urls.includes(source.url)).map(source => source.id) })) },
    reviewCurrent: !plan || plan.review_state === 'current', requiresHumanReview: true,
    status: plan || output.review.issues.length || !output.review.coverage_complete ? "needs_review" : "draft",
    createdAt: new Date().toISOString(), model: "managed",
    ...(original ? { derivedFrom: original.id, revisionInstructions: job.revisionInstructions } : {}) };
  runner.store.db.transaction(() => {
    runner.store.put("content", project.id, job.id, doc);
    runner.store.setStep(job.id, "content-result", "done", doc);
  })();
  return doc;
}
