import { displayPlatformKey } from '../server/platforms.js';
import type { PublicObservation as Observation } from '../server/public-results';
import { availableMeasures, matching, measures } from './visibility-model.js';

export const outcomeFilters = [
  { value: 'all', label: 'All answers' }, { value: 'recommended', label: 'Recommended' },
  { value: 'cited', label: 'Cited' }, { value: 'named', label: 'Named only' },
  { value: 'presence', label: 'Other references' }, { value: 'ambiguous', label: 'Name unconfirmed' },
  { value: 'absent', label: 'Not mentioned' },
] as const;
export type AnswerFilter = typeof outcomeFilters[number]['value'];

export function answerMatches(answer: Observation, status: AnswerFilter) {
  switch (status) {
    case 'all': return true;
    case 'recommended': return answer.explicitRecommendation === true;
    case 'cited': return answer.cited;
    case 'named': return (answer.namedInAnswer ?? answer.mentioned) && !answer.explicitRecommendation && !answer.cited;
    case 'presence': return answer.mentioned && answer.namedInAnswer === false && !answer.cited;
    case 'ambiguous': return !answer.mentioned && !answer.cited && !!answer.ambiguousName;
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
