import { recommendationFacts } from './named-alternatives.js';
import { createHash } from "node:crypto";
import type { Observation, Project, Job } from "./contracts.js";
import { portableJobResult, completedMeasurement, measurementTime } from "./portable-results.js";
import { citationMatchesDomain, citationUrl } from "./presentation.js";
import { brandNameEvidence, comparesCitedName, visibleAnswer } from './answer-attribution.js';
export function presence(project: Project, answer: string, urls: string[]) {
  const cited = urls.some(url => citationMatchesDomain(url, project.domain));
  const prose = visibleAnswer(answer);
  const names = [project.domain, project.brand, ...project.aliases];
  const evidence = names.map((name, i) =>
    brandNameEvidence(prose, name, {
      domain: project.domain, requireContext: project.strictBrandMatching,
      citation: i === 1 && cited && !project.strictBrandMatching ? 'brand_site' : undefined,
    }));
  const mentioned = cited || evidence.includes('confirmed');
  const labels = names.filter((name, i) => i > 0 && evidence[i] === 'confirmed' && !/^(?:[\p{L}\p{N}-]+\.)+[\p{L}\p{N}-]+$/u.test(name));
  // A choice of a common-word brand needs independent corroboration. A citation by
  // itself, or a name linked to a different business, cannot establish that choice.
  const brand = project.brand.normalize('NFKC').trim();
  const supportedName = cited && !project.strictBrandMatching && evidence[1] === 'ambiguous' &&
    project.domain.toLowerCase().replace(/^www\./, '').split('.')[0] === brand.toLowerCase().replace(/[ -]/g, '')
    ? brand : undefined;
  const choices = recommendationFacts(answer, project, labels, supportedName);
  const namedInAnswer = labels.length > 0 || choices.explicitRecommendation === true ||
    (!!supportedName && comparesCitedName(prose, supportedName, urls
      .filter(url => !citationMatchesDomain(url, project.domain))
      .flatMap(url => citationUrl(url)?.hostname ?? [])));
  return { mentioned, cited, namedInAnswer,
    ...choices,
    mentionMethod: 'contextual_prose' as const,
    ...(!mentioned && evidence.includes('ambiguous') ? { ambiguousName: true as const } : {}) };
}
function choiceCounts(rows: Observation[]) {
  const counts = new Map<string, { name: string; answers: number }>();
  for (const row of rows) {
    if (row.explicitRecommendation === undefined) return {};
    const seen = new Set<string>();
    for (const name of row.otherChoices ?? []) {
      const id = name.normalize("NFKC").toLowerCase().trim();
      if (seen.has(id)) continue;
      seen.add(id);
      const entry = counts.get(id) ?? {name, answers: 0};
      entry.answers++;
      counts.set(id,entry);
    }
  }
  return counts.size ? { otherChoices: [...counts.values()].sort((a,b) => b.answers - a.answers || a.name.localeCompare(b.name)) } : {};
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
    ...(n && observations.every(o => o.namedInAnswer !== undefined)
      ? { namedRate: observations.filter(o => o.namedInAnswer).length * 100 / n } : {}),
    ...(n && observations.every(o => o.explicitRecommendation !== undefined)
      ? { recommendationRate: observations.filter(o => o.explicitRecommendation).length * 100 / n } : {}),
    ...choiceCounts(observations),
    citations: observations.reduce((n, o) => n + o.citations.length, 0),
  };
}
/** A saved check owns its denominator, including after project edits or restore. */
export function measurementMetrics(job: Job | undefined, observations: Observation[], fallback: number) {
  const saved = job ? portableJobResult(job) : null;
  return summarize(observations, saved?.metrics.requested ?? job?.requestedAnswers ?? fallback);
}
/**
 * A missing answer must break a trend line. Key a partial single-platform check
 * by the same request plan as its complete peers, without generating observations.
 * Mixed collection methods, extra answers and server-selected plans cannot safely
 * supply settings for an absent question, so they keep their exact observed scope.
 */
function comparisonCells(project: Project, job: Job, observations: Observation[], settings: string[]) {
  const cells = observations.map((row,index) => ({ prompt:row.prompt, index }));
  const first = observations[0];
  if (!first || !project.prompts || observations.length >= project.prompts.length ||
      job.provider === 'console' || first.provider !== job.provider || first.platform !== job.platform ||
      first.locale !== project.locale || first.cached ||
      observations.some((row,i) => settings[i] !== settings[0] ||
        row.mentionMethod !== first.mentionMethod ||
        (row.retrievedSources !== undefined) !== (first.retrievedSources !== undefined) ||
        (row.namedInAnswer !== undefined) !== (first.namedInAnswer !== undefined) ||
        (row.explicitRecommendation !== undefined) !== (first.explicitRecommendation !== undefined))) return cells;
  const remaining = new Map<string, number>();
  for (const prompt of project.prompts) remaining.set(prompt, (remaining.get(prompt) ?? 0) + 1);
  for (const row of observations) {
    const available = remaining.get(row.prompt);
    if (!available) return cells;
    remaining.set(row.prompt, available - 1);
  }
  return project.prompts.map(prompt => ({ prompt, index:0 }));
}

export function comparisonKey(
  project: Project,
  job: Job,
  observations: Observation[] = [],
) {
  // Earlier Perplexity checks counted the whole search pool. Compare citation
  // rates only when the same prompts used the numbered-reference method.
  // Uniform one-answer-per-question checks retain their original digest. Mixed settings
  // must stay paired with the question where they occurred, including repeated answers.
  const settings = observations.map(row => JSON.stringify([row.provider, row.platform, row.locale,
    row.model, row.surface ?? "unknown", row.retrieval ?? "provider_managed", row.webSearchConfirmed ?? null, row.country ?? null, row.cached === true]));
  const cells = comparisonCells(project,job,observations,settings);
  const numberedPrompts = cells.filter(({index}) => observations[index].provider === 'dataforseo' &&
    observations[index].platform === 'perplexity' && observations[index].retrievedSources !== undefined).map(c => c.prompt).sort();
  const needsCells = new Set(settings).size > 1 ||
    new Set(cells.map(c => c.prompt)).size !== cells.length ||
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
        observedPrompts: [...new Set(cells.map(c => c.prompt))].sort(),
        ...(observations.some(row => row.mentionMethod === 'visible_prose') && { visibleProsePrompts: cells.filter(c => observations[c.index].mentionMethod === 'visible_prose').map(c => c.prompt).sort() }),
        ...(observations.some(row => row.mentionMethod === 'contextual_prose') && { contextualMentions: cells.flatMap(({prompt,index}) =>
          observations[index].mentionMethod === 'contextual_prose' ? [JSON.stringify([prompt, settings[index]])] : []).sort(), strictBrandMatching: project.strictBrandMatching === true }),
        ...(observations.some(row => row.namedInAnswer !== undefined) && {
          attributionVersion: 'explicit-choice-v1',
          attributionCoverage: cells.map(({prompt,index}) =>
            JSON.stringify([prompt, settings[index], observations[index].namedInAnswer !== undefined, observations[index].explicitRecommendation !== undefined])).sort(),
        }),
        surfaces: [...new Set(observations.map((o) => o.surface ?? "unknown"))].sort(),
        retrieval: [...new Set(observations.map((observation) => observation.retrieval ?? "provider_managed"))].sort(),
        ...(numberedPrompts.length ? { numberedPrompts } : {}),
        ...(needsCells && { answerCells: cells.map(({prompt,index}) => JSON.stringify([prompt, settings[index]])).sort() }),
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
