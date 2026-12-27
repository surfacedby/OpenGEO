import { z } from 'zod';
import { auditCoverage, projectInput, websiteCategories, type Job, type Observation } from './contracts.js';
import { supportedAlternatives, type AlternativePassage } from './named-alternatives.js';
import type { Store } from './storage.js';
import { isPublicEvidenceUrl, publicUrl } from './network.js';
import { completedAnalysisResult } from './portable-results.js';

type ReviewJob = Pick<Job, 'id' | 'kind' | 'status' | 'measurementJobId'> & { result?: unknown };
type ReferenceKind = 'measurement' | 'audit' | 'page' | 'observation';
type Reference = (id: string, kind: ReferenceKind, owner?: string) => string;
const id = z.string().min(1);
const url = z.string().refine(isPublicEvidenceUrl);
// Coverage links open directly from the page inventory. Keep crawl state and private addresses out of backups.
const audit = z.object({ coverage: auditCoverage.refine(coverage =>
  coverage.failed.every(entry => isPublicEvidenceUrl(entry.url)) &&
  coverage.excludedByRobots.every(isPublicEvidenceUrl) && coverage.skippedNonHtml.every(isPublicEvidenceUrl)) });
const discovery = z.object({
  version: z.number().int(), pagesRead: z.number().int().nonnegative(), auditJobId: id,
  questions: z.array(z.object({
    text: z.string(), intent: z.enum(['discover', 'compare', 'choose']).optional(),
    pageIds: z.array(id), sources: z.array(z.object({ url, title: z.string(), observed_at: z.string().datetime({ offset: true }).optional() })),
  })),
});
const domain = z.string().refine(value => {
  try { return publicUrl(value).hostname === value; } catch { return false; }
});
const reviewedSite = z.object({
  name: z.string(), domain, observationIds: z.array(id), role: z.enum(['competitor', 'reference', 'both']).optional(),
  reason: z.string().optional(), category: z.enum(websiteCategories).optional(),
  categoryEvidence: z.object({ observationId: id, source: z.enum(['answer', 'citation']), quote: z.string(), url: url.optional() }).optional(),
});
const roles = z.object({ competitors: z.array(reviewedSite), references: z.array(reviewedSite) });

// A comparison needs a brand identity, never the original private notes or a reconstructed prompt plan.
const answerLocale = projectInput.shape.locale.removeDefault();
const comparison = z.object({
  brand: projectInput.shape.brand, domain: domain.and(projectInput.shape.domain),
  aliases: projectInput.shape.aliases.removeDefault(), locale: answerLocale,
});
const savedComparison = comparison.strict().optional();
type Comparison = z.infer<typeof comparison>;
export const comparisonStep = 'comparison-context';
export function brandAtCheck(store: Store, check: string) {
  const snapshot = store.step(check, 'project') ?? store.step(check, comparisonStep);
  return snapshot?.state === 'done' && snapshot.body ? comparison.safeParse(JSON.parse(snapshot.body)).data : undefined;
}

export function comparisonForAnswer(context: Comparison, answer: Pick<Observation, 'locale'>) {
  const locale = answerLocale.safeParse(answer.locale ?? context.locale);
  return locale.success ? { ...context, locale: locale.data } : undefined;
}

export function sameComparison(context: Comparison | undefined, project: Comparison) {
  return !!context && context.brand === project.brand && context.domain === project.domain &&
    context.locale === project.locale && context.aliases.length === project.aliases.length &&
    context.aliases.every((name, index) => name === project.aliases[index]);
}

const passages = z.array(z.object({
  name: z.string().trim().min(2).max(100), observationId: id, quote: z.string().trim().min(4).max(1000),
}).strict());
type Evidence = Pick<Observation, 'id' | 'jobId' | 'locale' | 'answer' | 'citations'>;

/** A review can follow a check in a separate job. Resolve original IDs before any are remapped. */
export function portableComparisons(jobs: ReviewJob[], observations: Evidence[], source?: Store) {
  const contexts = new Map<string, Comparison>(), alternatives = new Map<string, AlternativePassage[]>();
  for (const job of jobs) {
    const measured = job.kind === 'measure' || job.kind === 'recheck';
    const saved = (job.result as { comparisonContext?: unknown } | null)?.comparisonContext;
    if (!source && saved !== undefined && !measured) throw new Error('Only a visibility check can carry comparison settings.');
    if (!measured) continue;
    const context = source ? brandAtCheck(source, job.id) : savedComparison.parse(saved);
    if (context) contexts.set(job.id, context);
  }
  const answers = new Map(observations.map(row => [row.id, row]));
  for (const job of jobs) {
    const raw = (job.result as { namedAlternatives?: unknown } | null)?.namedAlternatives;
    if (raw === undefined) continue;
    const review = portableReview(job);
    if (!review || !('competitors' in review)) {
      if (source) continue;
      throw new Error('Named alternatives require a completed competitor review.');
    }
    const check = review.measurementJobId ?? job.id, context = contexts.get(check);
    const grouped = new Map<string, AlternativePassage[]>();
    const candidates = passages.parse(raw);
    for (const item of candidates) {
      const group = grouped.get(item.observationId);
      if (group) group.push(item); else grouped.set(item.observationId, [item]);
    }
    const supported: AlternativePassage[] = [];
    for (const [answerId, group] of grouped) {
      const answer = answers.get(answerId);
      if (!context || !answer || answer.jobId !== check) continue;
      const identity = comparisonForAnswer(context, answer);
      if (identity) supported.push(...supportedAlternatives(identity, [answer], group));
    }
    if (!source && supported.length !== candidates.length)
      throw new Error('A named alternative lacks a matching answer and complete supporting passage from this check.');
    if (supported.length) alternatives.set(job.id, supported);
  }
  return { contexts, alternatives };
}

/** Only user-facing reviews cross the backup boundary. Their links follow the evidence into the new workspace. */
export function portableReview(job: ReviewJob, reference: Reference = value => value) {
  if (job.status !== 'completed') return null;
  if (job.kind === 'audit') return audit.safeParse(job.result).data ?? null;
  if (job.kind === 'diagnose') {
    const review = completedAnalysisResult(job);
    return review && { ...review, measurementJobId: reference(review.measurementJobId, 'measurement') };
  }
  if (job.kind === 'discover') {
    const parsed = discovery.safeParse(job.result);
    if (!parsed.success) return null;
    const review = parsed.data;
    return { ...review, auditJobId: reference(review.auditJobId, 'audit'), questions: review.questions.map(question => ({
      ...question, pageIds: question.pageIds.map(page => reference(page, 'page', review.auditJobId)),
    })) };
  }
  if (!['competitors', 'measure', 'recheck'].includes(job.kind)) return null;
  const parsed = roles.safeParse(job.result);
  if (!parsed.success) return null;
  const savedBasis = z.object({ measurementJobId: id.optional() }).safeParse(job.result);
  const basis = job.kind === 'competitors' ? savedBasis.data?.measurementJobId ?? job.measurementJobId : job.id;
  if (!basis) return null;
  const mapSite = (site: z.infer<typeof reviewedSite>) => ({
    ...site, observationIds: site.observationIds.map(answer => reference(answer, 'observation', basis)),
    ...(site.categoryEvidence && { categoryEvidence: { ...site.categoryEvidence,
      observationId: reference(site.categoryEvidence.observationId, 'observation', basis) } }),
  });
  return { ...(job.kind === 'competitors' && { measurementJobId: reference(basis, 'measurement') }),
    competitors: parsed.data.competitors.map(mapSite), references: parsed.data.references.map(mapSite) };
}
