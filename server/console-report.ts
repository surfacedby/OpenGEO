import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { consoleFindingEvidence, ProviderError, type Finding, type Job } from './contracts.js';
import { isPublicEvidenceUrl } from './network.js';

const analysis = z.object({
  scan_id: z.string(),
  measurement_status: z.literal('completed'),
  analysis_status: z.enum(['available', 'pending', 'unavailable']),
});
const report = z.object({ analysis });

/** A completed measurement may still be waiting for its analysis snapshot. The embedded
 * highlights are a short preview. Only the paged evidence can establish all findings. */
export function analysisState(value: unknown, scanId: string) {
  const parsed = report.safeParse(value);
  if (!parsed.success || parsed.data.analysis.scan_id !== scanId)
    throw new ProviderError('invalid_response', 'Your answers are saved. Resume to read the report for this check again.');
  return parsed.data.analysis.analysis_status;
}

const identity = z.string().trim().min(1).max(200);
const finding = z.object({
  id: identity, scan_id: identity, recommendation_eligible: z.boolean(),
  title: z.string().nullish(), description: z.string().nullish(), priority: z.string().nullish(),
  target_url: z.string().refine(isPublicEvidenceUrl).nullish(),
  evidence_as_of: z.string().nullish(), prompt: z.string().trim().nullish(), action_type: z.string().trim().nullish(),
  change: consoleFindingEvidence.shape.change.nullable(),
  evidence: z.array(z.object({ observation_id: identity })), steps: z.array(z.string()),
});

/** Keep the scan and change identities even when the page is unknown. Missing
 * references are counted separately so the UI never invents a supporting answer. */
export function projectFindings(job: Pick<Job, 'projectId' | 'id'>, scanId: string, kind: 'diagnosis' | 'opportunity',
  rows: unknown[], observations: ReadonlyMap<string, string>): Finding[] {
  const seen = new Set<string>();
  const records: Finding[] = [];
  for (const value of rows) {
    const parsed = finding.safeParse(value);
    if (!parsed.success || parsed.data.scan_id !== scanId || seen.has(parsed.data.id))
      throw new ProviderError('invalid_response', 'SurfacedBy returned incomplete, duplicate or unrelated findings. Your answers are saved. Resume to reread the findings.');
    const row = parsed.data;
    seen.add(row.id);
    if (!row.recommendation_eligible) continue;
    const refs = new Set(row.evidence.map(anchor => anchor.observation_id));
    const evidenceIds = [...refs].flatMap(id => observations.get(id) ?? []);
    records.push({
      id: randomUUID(), projectId: job.projectId, jobId: job.id,
      kind: 'console', confidence: 'inferred', status: 'open',
      title: row.title?.trim() || row.prompt || (kind === 'diagnosis' ? 'Website finding' : 'Question to review'),
      description: row.description ?? '', steps: row.steps,
      priority: row.priority === 'high' || row.priority === 'low' ? row.priority : 'medium',
      targetUrl: row.target_url ?? '', evidenceIds, evidenceAsOf: row.evidence_as_of,
      remoteId: row.id, remoteScanId: scanId,
      consoleEvidence: {
        kind, ...(row.prompt && { prompt: row.prompt }),
        ...(kind === 'opportunity' && row.action_type && { action: row.action_type }),
        ...(kind === 'opportunity' && row.change && { change: row.change }),
        ...(refs.size > evidenceIds.length && { unresolvedAnswers: refs.size - evidenceIds.length }),
      },
    });
  }
  return records;
}
