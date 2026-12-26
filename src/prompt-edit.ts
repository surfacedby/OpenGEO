import type { ProjectInput, Topic } from '../server/contracts';
import { promptKey } from '../server/prompt-origins';
import type { QuestionRow } from './QuestionRows';

export function promptRows(project?: ProjectInput): QuestionRow[] {
  const origins = new Map(project?.promptOrigins?.map(origin => [origin.text, origin.source]));
  return project?.prompts.map(text => ({ id: crypto.randomUUID(), text, selected: true, source: origins.get(text) })) ?? [];
}

export function selectedOrigins(rows: QuestionRow[]) {
  return rows.flatMap(row => row.selected && row.source ? [{ text: row.text.trim(), source: row.source }] : []);
}

/** Replacing the list also updates topic memberships. Reject a stale editor
 * before it can undo a concurrent import, rename or change of grouping. */
export function promptSnapshot({ prompts, promptOrigins, topics }: ProjectInput) {
  return { prompts, promptOrigins, topics };
}

/** An ambiguous rename could silently join two sets of topic memberships. */
export function questionProblem(rows: QuestionRow[]) {
  const seen = new Map<string, number>();
  for (const [index, row] of rows.entries()) {
    if (!row.selected) continue;
    const text = row.text.trim();
    if (text.length < 3 || text.length > 500)
      return `Use 3 to 500 characters for question ${index + 1}, or uncheck it.`;
    const duplicate = seen.get(promptKey(text));
    if (duplicate !== undefined)
      return `Questions ${duplicate + 1} and ${index + 1} match. Edit one or uncheck it.`;
    seen.set(promptKey(text), index);
  }
  return null;
}

/** Topics reference exact wording. Track a rename by editor row ID so it
 * follows that question, without rewriting the history of previous checks. */
export function promptPatch(original: QuestionRow[], rows: QuestionRow[], topics: Topic[]) {
  const problem = questionProblem(rows);
  if (problem) throw new Error(problem);
  const originalText = new Map(original.map(row => [row.id, row.text]));
  const survivors = new Map<string, string>();
  const prompts = new Set<string>();
  for (const row of rows) {
    if (!row.selected) continue;
    const text = row.text.trim();
    prompts.add(text);
    const previous = originalText.get(row.id);
    if (previous) survivors.set(previous, text);
  }
  const updated = topics.map(topic => ({
    ...topic,
    prompts: topic.prompts.flatMap(text => survivors.has(text) ? [survivors.get(text)!] : []),
  }));
  const changed = updated.some((topic, index) => topic.prompts.length !== topics[index].prompts.length ||
    topic.prompts.some((prompt, position) => prompt !== topics[index].prompts[position]));
  return { prompts: [...prompts], ...(changed ? { topics: updated } : {}) };
}
