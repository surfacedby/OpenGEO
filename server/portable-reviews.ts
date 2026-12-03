import { z } from 'zod';
import { websiteCategories, type Job } from './contracts.js';
import { isPublicEvidenceUrl, publicUrl } from './network.js';
import { completedAnalysisResult } from './portable-results.js';

type ReviewJob = Pick<Job, 'id' | 'kind' | 'status' | 'measurementJobId'> & { result?: unknown };
type ReferenceKind = 'measurement' | 'audit' | 'page' | 'observation';
type Reference = (id: string, kind: ReferenceKind, owner?: string) => string;
const id = z.string().min(1);
const url = z.string().refine(isPublicEvidenceUrl);
const discovery = z.object({
  version: z.number().int(), pagesRead: z.number().int().nonnegative(), auditJobId: id,
  questions: z.array(z.object({
    text: z.string(), intent: z.enum(['discover', 'compare', 'choose']).optional(),
    pageIds: z.array(id), sources: z.array(z.object({ url, title: z.string(), observed_at: z.string().datetime({ offset: true }).optional() })),
  })),
});
const reviewedSite = z.object({
  name: z.string(), domain: z.string().refine(value => {
    try { return publicUrl(value).hostname === value; } catch { return false; }
  }), observationIds: z.array(id), role: z.enum(['competitor', 'reference', 'both']).optional(),
  reason: z.string().optional(), category: z.enum(websiteCategories).optional(),
  categoryEvidence: z.object({ observationId: id, source: z.enum(['answer', 'citation']), quote: z.string(), url: url.optional() }).optional(),
});
const roles = z.object({ competitors: z.array(reviewedSite), references: z.array(reviewedSite) });

/** Only user-facing reviews cross the backup boundary. Their links follow the evidence into the new workspace. */
export function portableReview(job: ReviewJob, reference: Reference = value => value) {
  if (job.status !== 'completed') return null;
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
