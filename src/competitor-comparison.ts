import { displayPlatformKey } from '../server/platforms.js';
import type { DiscoveredWebsite, Job } from '../server/contracts';
import type { PublicObservation as Observation } from '../server/public-results';
import { citationMatchesDomain } from '../server/presentation';

export function citesDomain(answer: Observation, domain: string): boolean {
  return answer.citations.some(citation => citationMatchesDomain(citation.url, domain));
}

type Row = { answer: Observation; own: boolean; other: boolean };
export type ComparisonOutcome = 'both' | 'ownOnly' | 'otherOnly' | 'neither';
export const outcome = (row: Row): ComparisonOutcome => row.own ? row.other ? 'both' : 'ownOnly' : row.other ? 'otherOnly' : 'neither';

/** A saved choice identifies a name, not necessarily a website. Never fabricate the corresponding domain. */
export function recommendedAlternatives(rows: Observation[], reviewed: DiscoveredWebsite[] = []) {
  const names = new Map<string, { name: string; answers: Set<string> }>();
  for (const answer of rows) {
    if (answer.explicitRecommendation === undefined) return [];
    for (const name of answer.otherChoices ?? []) {
      const key = name.normalize('NFKC').toLowerCase().trim();
      const match = names.get(key) ?? { name, answers: new Set<string>() };
      match.answers.add(answer.id);
      names.set(key, match);
    }
  }
  // Only a unique role review backed by the same answer can identify a named
  // choice. Sharing a word with a URL, or appearing in a citation, is insufficient.
  const byName = new Map<string, DiscoveredWebsite[]>();
  for (const site of reviewed) {
    if (site.role === 'reference') continue;
    const key = site.name.normalize('NFKC').toLowerCase().trim();
    const list = byName.get(key) ?? [];
    list.push(site);
    byName.set(key, list);
  }
  return [...names].map(([key, { name, answers }]) => {
    const matches = byName.get(key) ?? [];
    const site = matches.length === 1 ? matches[0] : undefined;
    const linked = site && site.observationIds.some(id => answers.has(id));
    const category = linked && site.categoryEvidence && answers.has(site.categoryEvidence.observationId)
      ? site.category : undefined;
    return { name, ids: [...answers], ...(linked && {domain: site.domain}), ...(category && {category}) };
  });
}

export function comparisonRows(answers: Observation[], ownIds: string[], otherIds: string[]) {
  const own = new Set(ownIds), other = new Set(otherIds);
  return answers.map(answer => ({ answer, own: own.has(answer.id), other: other.has(answer.id) }));
}

function counts(rows: Row[]) {
  const result = { total: rows.length, own: 0, other: 0, both: 0, otherOnly: 0, ownOnly: 0, neither: 0 };
  for (const row of rows) {
    if (row.own) result.own++;
    if (row.other) result.other++;
    result[outcome(row)]++;
  }
  return result;
}

function group(rows: Row[], key: 'platform' | 'prompt') {
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const value = key === 'platform' ? displayPlatformKey(row.answer.platform) : row.answer.prompt;
    const batch = groups.get(value) ?? [];
    batch.push(row);
    groups.set(value, batch);
  }
  return groups;
}

/** One cell may contain repeated measurements. Keep every answer and never treat a missing combination as a loss. */
export function comparisonGrid(rows: Row[]) {
  const prompts = [...group(rows, 'prompt').keys()];
  const platforms = [...group(rows, 'platform')].map(([platform, answers]) => {
    const cells = group(answers, 'prompt');
    return { platform, cells };
  });
  return { prompts, platforms, ...counts(rows) };
}

/** All comparison sections count the same unique saved answers, including answers citing neither website. */
export function competitorComparison(observations: Observation[], ownDomain: string | undefined, otherDomain: string) {
  const answers = [...new Map(observations.map(answer => [answer.id, answer])).values()];
  const rows = answers.map(answer => ({ answer, own: ownDomain ? citesDomain(answer, ownDomain) : answer.cited, other: citesDomain(answer, otherDomain) }));
  return { rows, ...counts(rows),
    prompts: [...group(rows, 'prompt')].map(([prompt, items]) => ({ prompt, ...counts(items), answers: items.map(row => row.answer) })),
    platforms: [...group(rows, 'platform')].map(([platform, items]) => ({ platform, ...counts(items) })),
  };
}

export const brandKey = (name: string) => name.normalize('NFKC').toLowerCase().trim();

/** A role review belongs to one measurement. Never derive a request hostname from an answer's prose. */
export function brandDomains(answers: Observation[], jobs: Pick<Job, "kind" | "id" | "status" | "result" | "measurementJobId">[], measurementId?: string) {
  const review = jobs.find(job => job.kind === 'competitors' && job.measurementJobId === measurementId && job.status === 'completed')
    ?? jobs.find(job => job.id === measurementId);
  const sites = (review?.result as { competitors?: DiscoveredWebsite[] } | null)?.competitors;
  const domains = new Map<string,string>();
  if (measurementId && Array.isArray(sites)) {
    const rows = answers.filter(answer => answer.jobId === measurementId);
    for (const choice of recommendedAlternatives(rows, sites)) {
      if (choice.domain) domains.set(brandKey(choice.name), choice.domain);
    }
  }
  return domains;
}
