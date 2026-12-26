import type { Finding } from '../server/contracts';

const priority = { high: 0, medium: 1, low: 2 };

export const opportunityFindings = (findings: Finding[]) => findings.filter(finding => ['analysis', 'console'].includes(finding.kind));

export function findingType(finding: Finding) {
  if (finding.kind !== 'console') return finding.opportunity?.type ?? 'page_update';
  if (finding.consoleEvidence?.kind !== 'opportunity') return 'review';
  const action = finding.consoleEvidence.action;
  if (action === 'content_create' && !finding.targetUrl) return 'new_content';
  if (action === 'content_update' && targetDomain(finding.targetUrl)) return 'page_update';
  return 'review';
}

export function canDraft(finding: Finding) {
  if (finding.kind === 'console' && !(finding.remoteId && finding.remoteScanId && finding.consoleEvidence?.prompt)) return false;
  return ['new_content','page_update'].includes(findingType(finding));
}

/** Related page findings share a heading while retaining their own evidence and status. */
export function findingGroups(findings: Finding[]) {
  const groups = new Map<string, { key: string; title: string; priority: Finding['priority']; findings: Finding[] }>();
  for (const finding of findings) {
    const change = finding.consoleEvidence?.change;
    const key = finding.kind === 'console' ? JSON.stringify([finding.kind, finding.jobId, change?.id ?? finding.id]) :
      finding.kind === 'analysis' ? JSON.stringify([finding.kind, finding.jobId, finding.planGroup ?? finding.id]) :
      JSON.stringify([finding.kind, finding.title, ...(finding.opportunity ? [finding.opportunity.type] : [])]);
    const group = groups.get(key) ?? { key, title: finding.title, priority: finding.priority, findings: [] };
    if (change?.lead) group.title = finding.title;
    group.findings.push(finding);
    if (priority[finding.priority] < priority[group.priority]) group.priority = finding.priority;
    groups.set(key, group);
  }
  for (const group of groups.values()) {
    // Keep newer checks ahead of retained work, then honor each check's chosen starting page.
    const jobs = new Map([...new Set(group.findings.map(finding => finding.jobId))].map((id, index) => [id, index]));
    group.findings.sort((a, b) => jobs.get(a.jobId)! - jobs.get(b.jobId)! ||
      Number(!!b.consoleEvidence?.change?.lead) - Number(!!a.consoleEvidence?.change?.lead) ||
      (a.planOrder ?? Number.MAX_SAFE_INTEGER) - (b.planOrder ?? Number.MAX_SAFE_INTEGER));
    group.title = group.findings[0].title;
  }
  return [...groups.values()].sort((a, b) => priority[a.priority] - priority[b.priority] || a.title.localeCompare(b.title));
}

export function targetLabel(url: string | undefined) {
  if (!url) return 'Review supporting evidence';
  try {
    const page = new URL(url);
    return page.pathname === '/' ? page.hostname : page.pathname + page.search;
  } catch { return url; }
}

export function targetDomain(url: string | undefined) {
  try {
    if (!url) return null;
    const parsed = new URL(url);
    return ['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password ? parsed.hostname : null;
  } catch { return null; }
}
