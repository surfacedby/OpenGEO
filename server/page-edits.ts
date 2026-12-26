import { z } from 'zod';
import { isPublicEvidenceUrl } from './network.js';
import { pageIdentity } from './page-classification.js';
import type { ContentTask } from './contracts.js';

/** Only public editorial fields cross the provider and backup boundaries.
 * The plan records the review when collected, never a live view of the page. */
export const editPlan = z.object({
  page_url: z.string().refine(isPublicEvidenceUrl),
  page_title: z.string(),
  review_state: z.enum(['current', 'page_changed', 'unavailable']),
  search: z.object({
    state: z.enum(['available', 'disconnected', 'unavailable', 'stale', 'insufficient']),
    data_through: z.string().nullable(), connected: z.boolean(), ranks: z.boolean(),
    queries: z.array(z.object({
      query: z.string(), clicks: z.number().int().nonnegative(),
      impressions: z.number().int().nonnegative(), position: z.number().finite(),
    })),
    ranking_queries: z.array(z.string()),
  }),
  changes: z.array(z.object({
    id: z.string().min(1), kind_label: z.string(), placement: z.enum(['replace', 'insert', 'page', 'flag']),
    anchor_heading: z.string(), current_text: z.string(), proposed_text: z.string(),
    what: z.string(), reason: z.string(), risk: z.enum(['safe', 'experiment']), risk_note: z.string().nullable(),
    evidence: z.array(z.object({ label: z.string(), detail: z.string() })),
  })).refine(rows => new Set(rows.map(row => row.id)).size === rows.length),
  declined: z.array(z.object({ change: z.string(), reason: z.string() })),
});
export type EditPlan = z.infer<typeof editPlan>;

export function matchesEditTarget(task: ContentTask | undefined, plan: EditPlan) {
  return task?.mode === 'page_update' && !!task.targetUrl && pageIdentity(task.targetUrl) === pageIdentity(plan.page_url);
}
