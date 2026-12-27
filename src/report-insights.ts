import type { PublicObservation } from '../server/public-results';

import { otherPicks, recommendedOthers } from './answer-groups.js';

type Recommendation = Pick<PublicObservation, 'id' | 'prompt' | 'explicitRecommendation' | 'otherChoices' | 'ambiguousName'>;
type Question = { prompt: string; total: number; ids: string[]; others: Recommendation[] };

/** A shared recommendation still counts for the brand. Only surface questions with
 * evidence for a different choice, and never rank a partially classified check. */
export function questionsToReview(rows: Recommendation[]) {
  const questions = new Map<string, Question>();
  for (const row of rows) {
    if (row.explicitRecommendation === undefined) return [];
    const group: Question = questions.get(row.prompt) ?? { prompt: row.prompt, total: 0, ids: [], others: [] };
    group.total++;
    if (recommendedOthers(row)) {
      group.ids.push(row.id);
      group.others.push(row);
    }
    questions.set(row.prompt, group);
  }
  return [...questions.values()].filter(q => q.ids.length)
    .sort((a, b) => b.ids.length - a.ids.length || a.total - b.total || a.prompt.localeCompare(b.prompt))
    .map(({ others, ...group }) => ({ ...group, names: otherPicks(others).map(pick => pick.name) }));
}
