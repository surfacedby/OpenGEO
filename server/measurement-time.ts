import type Database from 'better-sqlite3';
import { z } from 'zod';
import { answerKind, type Job } from './contracts.js';

export const observedTime = z.string().datetime({ offset: true }).refine(value => Number.isFinite(Date.parse(value)));

export function latestCollection(times: string[]) {
  return times.length ? new Date(Math.max(...times.map(time => Date.parse(time)))).toISOString() : undefined;
}

/** Older Console checks saved the alphabetically last provider timestamp.
 * Recover the instant only where the complete answer set reproduces the
 * old summary and its recovery checkpoint. Never rewrite provider evidence. */
export function repairCollectionTimes(db: Database.Database) {
  const lookup = db.prepare(`SELECT json_extract(body,'$.observedAt') AS observedAt FROM artifacts
    WHERE project_id=? AND kind=? AND job_id=? LIMIT 101`);
  const updateJob = db.prepare("UPDATE jobs SET body=json_set(body,'$.result.collectionCompletedAt',?) WHERE id=?");
  const updateStep = db.prepare("UPDATE steps SET body=json_set(body,'$.collectionCompletedAt',?) WHERE job_id=? AND step='console-measurement-result'");
  const checks = db.prepare(`SELECT j.id, j.project_id, json_extract(j.body,'$.kind') AS kind,
      json_extract(s.body,'$.collectionCompletedAt') AS saved, json_extract(s.body,'$.metrics.completed') AS completed
    FROM steps s JOIN jobs j ON s.job_id=j.id
    WHERE s.step='console-measurement-result' AND s.state='done'
      AND json_extract(j.body,'$.provider')='console'
      AND json_extract(j.body,'$.result.profile')='selected_questions'
      AND json_extract(s.body,'$.profile')='selected_questions'
      AND json_extract(j.body,'$.result.collectionCompletedAt')=json_extract(s.body,'$.collectionCompletedAt')
      AND json_extract(j.body,'$.result.metrics.completed')=json_extract(s.body,'$.metrics.completed')`).all() as
    { id: string; project_id: string; kind: Job['kind']; saved: string; completed: number }[];
  for (const check of checks) {
    if (!['measure','recheck','ask'].includes(check.kind) || check.completed < 1 || check.completed > 100) continue;
    const rows = lookup.all(check.project_id, answerKind(check), check.id) as { observedAt: string }[];
    if (rows.length !== check.completed || rows.some(row => !observedTime.safeParse(row.observedAt).success)) continue;
    const times = rows.map(row => row.observedAt);
    if (times.sort().at(-1) !== check.saved) continue;
    const latest = latestCollection(times);
    if (latest && latest !== check.saved) {
      updateJob.run(latest, check.id);
      updateStep.run(latest, check.id);
    }
  }
}
