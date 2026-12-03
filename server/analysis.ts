import { createHash } from "node:crypto";
import type { Observation, Project, Job } from "./contracts.js";
import { portableJobResult, completedMeasurement, measurementTime } from "./portable-results.js";
import { citationMatchesDomain } from "./presentation.js";
import { brandNameEvidence, visibleAnswer } from './answer-attribution.js';
export function presence(project: Project, answer: string, urls: string[]) {
  const cited = urls.some(url => citationMatchesDomain(url, project.domain));
  const prose = visibleAnswer(answer);
  const evidence = cited ? [] : [project.domain, project.brand, ...project.aliases].map(name =>
    brandNameEvidence(prose, name, { domain: project.domain, requireContext: project.strictBrandMatching }));
  const mentioned = cited || evidence.includes('confirmed');
  return { mentioned, cited, mentionMethod: 'contextual_prose' as const,
    ...(!mentioned && evidence.includes('ambiguous') ? { ambiguousName: true as const } : {}) };
}
export function summarize(observations: Observation[], requested: number) {
  const n = observations.length;
  return {
    requested,
    completed: n,
    missing: Math.max(0, requested - n),
    mentionRate: n
      ? (observations.filter((o) => o.mentioned).length / n) * 100
      : null,
    citationRate: n
      ? (observations.filter((o) => o.cited).length / n) * 100
      : null,
    citations: observations.reduce((n, o) => n + o.citations.length, 0),
  };
}
/** A saved check owns its denominator, including after project edits or restore. */
export function measurementMetrics(job: Job | undefined, observations: Observation[], fallback: number) {
  const saved = job ? portableJobResult(job) : null;
  return summarize(observations, saved?.metrics.requested ?? job?.requestedAnswers ?? fallback);
}
export function comparisonKey(
  project: Project,
  job: Job,
  observations: Observation[] = [],
) {
  // Earlier Perplexity checks counted the whole search pool. Compare citation
  // rates only when the same prompts used the numbered-reference method.
  const numberedPrompts = observations.filter(row => row.provider === 'dataforseo' &&
    row.platform === 'perplexity' && row.retrievedSources !== undefined).map(row => row.prompt).sort();
  // Uniform one-answer-per-question checks retain their original digest. Mixed settings
  // must stay paired with the question where they occurred, including repeated answers.
  const settings = observations.map(row => JSON.stringify([row.provider, row.platform, row.locale,
    row.model, row.surface ?? "unknown", row.retrieval ?? "provider_managed", row.webSearchConfirmed ?? null, row.country ?? null, row.cached === true]));
  const needsCells = new Set(settings).size > 1 ||
    new Set(observations.map(row => row.prompt)).size !== observations.length ||
    observations.some(row => row.platform !== job.platform || row.locale !== project.locale || row.provider !== job.provider ||
      row.country !== undefined || row.cached === true || (row.provider !== "chatgpt" && row.webSearchConfirmed !== undefined));
  return createHash("sha256")
    .update(
      JSON.stringify({
        domain: project.domain,
        brand: project.brand,
        aliases: project.aliases,
        prompts: project.prompts,
        locale: project.locale,
        provider: job.provider,
        platform: job.platform,
        model: job.model,
        observedModels: [...new Set(observations.map((o) => o.model))].sort(),
        observedPrompts: [...new Set(observations.map((o) => o.prompt))].sort(),
        ...(observations.some(row => row.mentionMethod === 'visible_prose') && { visibleProsePrompts: observations.filter(row => row.mentionMethod === 'visible_prose').map(row => row.prompt).sort() }),
        ...(observations.some(row => row.mentionMethod === 'contextual_prose') && { contextualMentions: observations.flatMap((row, index) =>
          row.mentionMethod === 'contextual_prose' ? [JSON.stringify([row.prompt, settings[index]])] : []).sort(), strictBrandMatching: project.strictBrandMatching === true }),
        surfaces: [...new Set(observations.map((o) => o.surface ?? "unknown"))].sort(),
        retrieval: [...new Set(observations.map((observation) => observation.retrieval ?? "provider_managed"))].sort(),
        ...(numberedPrompts.length ? { numberedPrompts } : {}),
        ...(needsCells && { answerCells: observations.map((row, index) => JSON.stringify([row.prompt, settings[index]])).sort() }),
        webSearchConfirmed: [...new Set(observations.filter((observation) => observation.provider === "chatgpt").map((observation) => observation.webSearchConfirmed === true))].sort(),
      }),
    )
    .digest("hex");
}
export function recheckComparison(jobs: Job[]) {
  const completed = jobs.filter(
    completedMeasurement,
  );
  const latest = completed[0],
    current = latest?.result as any;
  if (!latest || !current?.comparisonKey) return null;
  const previous = completed
    .slice(1)
    .find(
      (j) =>
        (j.result as any)?.comparisonKey === current.comparisonKey &&
        (j.result as any)?.metrics?.missing === 0,
    );
  if (current.metrics?.missing !== 0)
    return {
      status: "incomplete",
      message:
        "This check has missing observations. A comparable change is unavailable.",
    };
  if (!previous)
    return {
      status: "unavailable",
      message:
        "Complete another check with the same questions, locale, provider, platform and model to compare.",
    };
  const prior = (previous.result as any).metrics;
  return {
    status: "comparable",
    previousJobId: previous.id,
    previousAt: measurementTime(previous),
    currentAt: measurementTime(latest),
    mentionPoints:
      current.metrics.mentionRate === null || prior.mentionRate === null
        ? null
        : current.metrics.mentionRate - prior.mentionRate,
    citationPoints:
      current.metrics.citationRate === null || prior.citationRate === null
        ? null
        : current.metrics.citationRate - prior.citationRate,
  };
}
export function competitorEvidence(
  project: Project,
  observations: Observation[],
) {
  return project.competitors.map((value) => {
    const domain = new URL(
      value.includes("://") ? value : "https://" + value,
    ).hostname.replace(/^www\./, "");
    const urls = new Set<string>();
    const matched = observations.filter(answer => {
      const links = answer.citations.filter(link => citationMatchesDomain(link.url, domain));
      for (const link of links) urls.add(link.url);
      return links.length > 0;
    });
    return {
      domain,
      answersCiting: matched.length,
      answersCollected: observations.length,
      citationRate: observations.length
        ? (matched.length / observations.length) * 100
        : null,
      observationIds: matched.map((o) => o.id),
      urls: [...urls],
    };
  });
}
