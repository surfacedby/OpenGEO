import { displayPlatformKey } from '../server/platforms.js';
import type { PublicObservation as Observation } from '../server/public-results';
import { availableMeasures, matching, measures } from './visibility-model.js';

export const outcomeFilters = [
  { value: 'all', label: 'All answers' }, { value: 'recommended', label: 'Recommended' },
  { value: 'cited', label: 'Cited' }, { value: 'named', label: 'Named only' },
  { value: 'presence', label: 'Other references' }, { value: 'ambiguous', label: 'Name unconfirmed' },
  { value: 'others', label: 'Others instead' },
  { value: 'absent', label: 'Not mentioned' },
] as const;
export type AnswerFilter = typeof outcomeFilters[number]['value'];

type Picks = Pick<Observation, 'explicitRecommendation' | 'otherChoices' | 'ambiguousName'>;

export function recommendedOthers(row: Picks) {
  return row.explicitRecommendation === false && !row.ambiguousName && !!row.otherChoices?.some(name => name.trim());
}

export function answerMatches(answer: Observation, status: AnswerFilter) {
  switch (status) {
    case 'all': return true;
    case 'recommended': return answer.explicitRecommendation === true;
    case 'cited': return answer.cited;
    case 'named': return answer.namedInAnswer === true && !answer.explicitRecommendation && !answer.cited;
    case 'presence': return answer.mentioned && !answer.namedInAnswer && !answer.cited;
    case 'ambiguous': return !answer.mentioned && !answer.cited && !!answer.ambiguousName;
    case 'others': return recommendedOthers(answer);
    case 'absent': return !answer.mentioned && !answer.cited && !answer.ambiguousName && !answer.namedInAnswer && !answer.explicitRecommendation;
  }
}

/** Never mix a historical presence rate with a recommendation rate on the same comparison strip. */
export function platformReadings(answers: Observation[]) {
  const available = availableMeasures(answers);
  const measure = available.includes('recommendationRate') ? 'recommendationRate' : available[0];
  return [...answerGroups(answers, 'platform')].map(([platform, rows]) => {
    const count = matching(rows, measure).length;
    // Small readings show every observation. Larger checks retain the relative distribution in buckets.
    const size = Math.min(rows.length, 36);
    const parts = Array.from({ length: size }, (_, index) => {
      const chunk = rows.slice(Math.floor(index * rows.length / size), Math.floor((index + 1) * rows.length / size));
      return chunk.filter(row => row[measures[measure].field] === true).length / chunk.length;
    });
    return { platform, count, total: rows.length, measure, parts };
  });
}

export function answerGroups(answers: Observation[], key: 'platform' | 'prompt') {
  const groups = new Map<string, Observation[]>();
  for (const answer of answers) {
    const value = key === 'platform' ? displayPlatformKey(answer.platform) : answer.prompt;
    const group = groups.get(value) ?? [];
    group.push(answer);
    groups.set(value, group);
  }
  return groups;
}

export function signal(answer: Observation) {
  if (answer.explicitRecommendation === true) return { tone: 'recommended', label: 'Recommended' };
  if (answer.namedInAnswer === true) return { tone: 'named', label: 'Named in answer' };
  if (answer.cited) return { tone: 'cited', label: 'Website cited' };
  if (answer.mentioned) return { tone: 'named', label: 'Brand present' };
  return { tone: 'absent', label: answer.ambiguousName ? 'Name unconfirmed' : 'Not mentioned' };
}

export function searchAnswers(rows: Observation[], platform: string, query: string) {
  const term = query.trim().toLowerCase();
  const contains = (text: string) => text.toLowerCase().includes(term);
  return rows.filter(row => (!platform || displayPlatformKey(row.platform) === platform) &&
    (!term || contains(row.prompt) || contains(row.answer) || row.otherChoices?.some(contains) ||
      row.citations.some(source => contains(source.url) || !!source.title && contains(source.title))));
}

/** Count a name once per answer even if a provider repeats it with different casing. */
export function otherPicks(rows: Picks[]) {
  const counts = new Map<string, {name: string; count: number}>();
  for (const row of rows) {
    const seen = new Set<string>();
    for (const choice of row.otherChoices ?? []) {
      const name = choice.trim();
      const key = name.normalize('NFKC').toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const value = counts.get(key) ?? { name, count: 0 };
      value.count++;
      counts.set(key, value);
    }
  }
  return [...counts.values()].sort((a,b) => b.count - a.count || a.name.localeCompare(b.name));
}
