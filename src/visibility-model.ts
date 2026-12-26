import type { PublicObservation as Answer } from '../server/public-results';
import type { HistoryPoint } from '../server/presentation';
import type { Topic } from '../server/contracts';

export const measures = {
  namedRate: { name: 'Named in answers', field: 'namedInAnswer', explanation: 'The answer names your brand or an alias in its text.' },
  mentionRate: { name: 'Brand presence', field: 'mentioned', explanation: 'The answer names your brand, shows your domain or links to your site.' },
  recommendationRate: { name: 'Recommended', field: 'explicitRecommendation', explanation: 'An English answer explicitly suggests choosing your brand. A passing mention alone doesn’t count.' },
  citationRate: { name: 'Website cited', field: 'cited', explanation: 'The answer links to your website at least once.' },
} as const;
export type Measure = keyof typeof measures;

/** Never fill in missing classifications on older or imported checks. */
export function availableMeasures(rows: Answer[]): Measure[] {
  if (!rows.length) return [];
  const result: Measure[] = [rows.every(r => r.namedInAnswer !== undefined) ? 'namedRate' : 'mentionRate'];
  if (rows.every(r => r.explicitRecommendation !== undefined)) result.push('recommendationRate');
  return [...result, 'citationRate'];
}
/** The same observed phrase can vary in capitalization across platforms. */
export function peerRate(point: HistoryPoint, name: string) {
  if (!point.collected || point.missing || point.recommendationRate == null) return null;
  const count = point.otherChoices?.find(row => row.name.normalize('NFKC').toLowerCase() === name.normalize('NFKC').toLowerCase())?.answers ?? 0;
  return count * 100 / point.collected;
}

/** The Visibility timeline also marks Topic activity. Only actual brand checks can create a brand reading or gap. */
export function brandHistory(history: HistoryPoint[]) {
  return history.filter(point => point.topic === undefined);
}

/** Only trusted numeric fields and timestamps enter the CSV. Customer text stays in the project file. */
export function historyCsv(history: HistoryPoint[]) {
  return ['Checked (UTC),Requested,Collected,Missing,Presence (%),Named (%),Recommended (%),Cited (%)',
    ...brandHistory(history).map(row => [new Date(row.at).toISOString(),row.requested,row.collected,row.missing,
      ...[row.mentionRate,row.namedRate,row.recommendationRate,row.citationRate].map(n => n == null || row.missing ? '' : n.toFixed(2))].join(','))].join('\r\n') + '\r\n';
}

export function matching(rows: Answer[], key: Measure) {
  return rows.filter(row => row[measures[key].field] === true);
}

export function previousCheck(history: HistoryPoint[], id?: string) {
  const checks = brandHistory(history);
  const index = checks.findIndex(point => point.jobId === id);
  return index > 0 && !checks[index].missing && !checks[index - 1].missing ? checks[index - 1] : undefined;
}

/** Unassigned questions still appear when a website has a mixture of grouped and individual prompts. */
export function groupAnswers(rows: Answer[], topics: Topic[]) {
  const grouped = new Set<string>();
  const groups: {name: string; rows: Answer[]}[] = [];
  for (const topic of topics) {
    if (topic.status !== 'active') continue;
    const prompts = new Set(topic.prompts);
    const answers = rows.filter(row => prompts.has(row.prompt));
    if (!answers.length) continue;
    for (const row of answers) grouped.add(row.prompt);
    groups.push({name: topic.name, rows: answers});
  }
  const remaining = new Map<string, Answer[]>();
  for (const row of rows) if (!grouped.has(row.prompt)) {
    const list = remaining.get(row.prompt) ?? [];
    list.push(row);
    remaining.set(row.prompt, list);
  }
  for (const [name, answers] of remaining) groups.push({name, rows: answers});
  return {groups, byTopic: grouped.size > 0};
}
