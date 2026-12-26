import { z } from 'zod';

type PageTask = {
  targetPageId: string; title: string; description?: string; priority: 'high' | 'medium' | 'low';
  evidenceIds: string[]; steps: string[];
  opportunity?: { type: string; pageLabel?: string; pageTitle?: string; benefit?: string; topic?: string };
};
const normalized = (text?: string) => text?.trim().replace(/\s+/g, ' ').toLowerCase();
const taskHeading = (row: PageTask) => [row.targetPageId, normalized(row.title), row.opportunity?.type];

/** Merge repeated instructions for the exact same decision. A heading alone
 * cannot identify work, even when both tasks address a single page. */
export function mergePageTasks<T extends PageTask>(recommendations: T[]) {
  const tasks = new Map<string, T>();
  const priorities = { high: 0, medium: 1, low: 2 };
  for (const recommendation of recommendations) {
    const { description, opportunity } = recommendation;
    const key = JSON.stringify([...taskHeading(recommendation), normalized(description), normalized(opportunity?.topic),
      normalized(opportunity?.benefit), normalized(opportunity?.pageTitle), normalized(opportunity?.pageLabel)]);
    const prior = tasks.get(key);
    if (!prior) { tasks.set(key, { ...recommendation }); continue; }
    const steps = new Map(prior.steps.map(step => [normalized(step), step]));
    for (const step of recommendation.steps) if (!steps.has(normalized(step))) steps.set(normalized(step), step);
    tasks.set(key, { ...prior, priority: priorities[recommendation.priority] < priorities[prior.priority] ? recommendation.priority : prior.priority,
      evidenceIds: [...new Set([...prior.evidenceIds, ...recommendation.evidenceIds])], steps: [...steps.values()] });
  }
  return [...tasks.values()];
}

/** Paused older plans numbered only the first task under each heading.
 * Preserve those indices without buying a replacement review. Tasks absent
 * from the original plan are retained independently of its grouping decisions. */
export function prepareTasks<T extends PageTask>(rows: T[], priorSize?: number) {
  const distinct = mergePageTasks(rows);
  const additional: T[] = [];
  if (priorSize === undefined || priorSize >= distinct.length) return { candidates: distinct, additional };
  const headings = new Set<string>();
  const candidates = distinct.filter(row => {
    const key = JSON.stringify(taskHeading(row));
    if (headings.has(key)) { additional.push(row); return false; }
    headings.add(key);
    return true;
  });
  return { candidates, additional };
}

export const actionPlan = z.object({ groups: z.array(z.object({
  primaryIndex: z.number().int().nonnegative(), indices: z.array(z.number().int().nonnegative()).min(1),
}).strict()) }).strict();
type Groups = z.infer<typeof actionPlan>['groups'];

/** Validate both each individual review and the assembled plan, including
 * saved batches. A repeated or missing index must not silently drop work. */
export function checkPlan(rows: PageTask[], batch: { index: number }[], groups: Groups, reject: (reason: string) => never) {
  const remaining = new Set(batch.map(candidate => candidate.index));
  for (const group of groups) {
    if (!group.indices.includes(group.primaryIndex))
      reject('The action plan referenced an unrelated primary task.');
    if (new Set(group.indices.map(index => rows[index]?.opportunity?.type)).size > 1)
      reject('The action plan combined different kinds of work.');
    for (const index of group.indices)
      if (!rows[index] || !remaining.delete(index))
        reject('The action plan repeated or referenced an unknown task.');
  }
  if (remaining.size) reject('The action plan omitted a supported task.');
}

/** Group by the reviewed candidate. Each member keeps its own title, benefit
 * and evidence, even when two recommendations are for the same page. */
export function orderedTasks<T extends PageTask>(rows: T[], additional: T[], groups: Groups) {
  const planned = groups.flatMap(group =>
    [group.primaryIndex, ...group.indices.filter(index => index !== group.primaryIndex)]
      .map(index => ({ ...rows[index], planGroup: group.primaryIndex })));
  return [...planned, ...additional.map((row, index) => ({ ...row, planGroup: rows.length + index }))];
}
