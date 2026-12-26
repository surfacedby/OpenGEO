import type { ProjectInput, PromptSource } from './contracts.js';

type PromptList = Pick<ProjectInput, 'prompts' | 'promptOrigins'>;

/** Only match loosely when adding a question. Topics and saved origins use exact text. */
export const promptKey = (text: string) => text.trim().replace(/\s+/g, ' ').toLowerCase();

export function validPromptOrigins(project: PromptList) {
  const remaining = new Set(project.prompts);
  return project.promptOrigins?.every(row => remaining.delete(row.text)) ?? true;
}

/** Keep the original channel on retries, including unknown origins in older backups.
 * Never attach the source query, report or answer to the tracked question. */
export function appendPrompts(project: ProjectInput, prompts: string[], source: PromptSource) {
  const known = new Set(project.prompts.map(promptKey));
  const added = prompts.filter(text => {
    const key = promptKey(text);
    if (known.has(key)) return false;
    known.add(key);
    return true;
  });
  if (!added.length) return project;
  return {
    ...project, prompts: [...project.prompts, ...added],
    promptOrigins: [...project.promptOrigins ?? [], ...added.map(text => ({ text, source }))],
  };
}
