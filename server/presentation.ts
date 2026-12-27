import type { Finding, Job, Observation, PageSummary } from "./contracts.js";
import { pageAvailable } from "./page-classification.js";
import { portableJobResult, completedMeasurement, completedAnalysisResult, analysisMeasurementId, analysisBasisCheck, analysisInProgress } from "./portable-results.js";

export type SourceRow = {
  key: string;
  label: string;
  url: string;
  pages: number;
  answers: number;
  answerRate: number;
  observationIds: string[];
};
export type PromptRow = {
  prompt: string;
  requested: number | null;
  collected: number;
  missing: number | null;
  mentionRate: number | null;
  citationRate: number | null;
  observationIds: string[];
};
export type HistoryPoint = {
  jobId: string;
  at: string;
  collected: number;
  requested: number;
  missing: number;
  mentionRate: number | null;
  citationRate: number | null;
  namedRate?: number | null;
  recommendationRate?: number | null;
  otherChoices?: { name: string; answers: number }[];
  /** Set on a topic check, which asks only part of the brand's questions. */
  topic?: string;
};
export type Presentation = {
  domains: SourceRow[];
  pages: SourceRow[];
  prompts: PromptRow[];
  history: HistoryPoint[];
  historyScopeAvailable: boolean;
  outcomes: {
    label: string;
    count: number;
    observationIds: string[];
    kind: "cited" | "mentioned" | "absent";
  }[];
  audit: {
    pages: number;
    available: number;
    titles: number;
    descriptions: number;
    structuredData: number;
    noindex: number;
  };
};

/** Fresh plans replace unstarted suggestions; accepted work keeps its progress across rechecks. */
export function currentFindings(findings: Finding[], jobs: Job[], auditJobId?: string) {
  const audit = auditJobId ? jobs.find(job => job.id === auditJobId) : jobs.find(job => job.kind === 'audit' && job.status === 'completed');
  const generations = new Map(jobs.map(job => [job.id, job]));
  const scope = (job: Job) => job.topicId ?? generations.get(analysisMeasurementId(job) ?? '')?.topicId ?? '';
  const measurements = new Map<string, Job>(), analyses = new Map<string, Job>();
  // A newer partial check replaces advice only for its own Topic, never the brand or another Topic. Only a
  // check that can prepare advice starts a new period: a comparison-only check (DeepSeek) never retires it.
  for (const job of jobs) {
    if (!analysisBasisCheck(job)) continue;
    const key = scope(job);
    if (!measurements.has(key)) measurements.set(key, job);
  }
  // A review of an older check can finish later. Choose among analyses for the
  // current check so that historical work cannot displace its recommendations.
  for (const job of jobs) {
    if (!completedAnalysisResult(job) && !(job.kind === 'diagnose' && job.status === 'completed')) continue;
    const key = scope(job);
    if (analyses.has(key)) continue;
    const measurement = measurements.get(key), period = analysisMeasurementId(job);
    if (!measurement || (period ? period === measurement.id : job.createdAt >= measurement.createdAt)) analyses.set(key, job);
  }
  // Show the previous published plan while this check is gathering evidence for its replacement.
  for (const job of jobs.filter(analysisInProgress)) {
    const key = scope(job), measurement = measurements.get(key);
    const period = analysisMeasurementId(job) ?? (job.kind === 'diagnose' ? measurement?.id : job.id);
    if (!measurement || period !== measurement.id || analyses.has(key)) continue;
    const prior = jobs.find(item => scope(item) === key &&
      (completedAnalysisResult(item) || (item.kind === 'diagnose' && item.status === 'completed')));
    if (prior) analyses.set(key, prior);
  }
  return findings.filter(finding => {
    if (finding.kind === 'visibility') return false;
    if (finding.status !== 'open') return true;
    const job = generations.get(finding.jobId);
    if (!job) return true;
    if (job.kind === 'audit') return job.id === audit?.id;
    const key = scope(job), measurement = measurements.get(key), analysis = analyses.get(key);
    if (job.kind === 'diagnose' || job.prepareRecommendations || completedAnalysisResult(job)) return job.id === analysis?.id;
    if (['measure', 'recheck'].includes(job.kind)) return job.id === measurement?.id;
    return true;
  });
}

export function citationUrl(value: string) {
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password ? url : null;
  } catch { return null; }
}

export function citationMatchesDomain(value: string, domain: string) {
  const host = citationUrl(value)?.hostname.replace(/^www\./, "");
  const target = domain.toLowerCase().replace(/^www\./, "");
  return !!host && (host === target || host.endsWith("." + target));
}

/** Count answers rather than links: one answer citing a domain repeatedly is one observation. */
export function sourceCoverage(observations: Pick<Observation, 'id' | 'citations'>[]) {
  const domains = new Map<
    string,
    { url: string; pages: Set<string>; ids: Set<string> }
  >();
  const pages = new Map<string, { label: string; ids: Set<string> }>();
  for (const observation of observations) {
    for (const citation of observation.citations) {
      const url = citationUrl(citation.url);
      if (!url) continue;
      url.hash = "";
      const page = url.href,
        domain = url.hostname.replace(/^www\./, "");
      const p = pages.get(page) ?? {
        label: citation.title?.trim() || page,
        ids: new Set<string>(),
      };
      p.ids.add(observation.id);
      pages.set(page, p);
      const d = domains.get(domain) ?? {
        url: url.origin,
        pages: new Set<string>(),
        ids: new Set<string>(),
      };
      d.pages.add(page);
      d.ids.add(observation.id);
      domains.set(domain, d);
    }
  }
  const denominator = new Set(observations.map((observation) => observation.id))
    .size;
  const rate = (n: number) => (denominator ? (n / denominator) * 100 : 0);
  const sort = (a: SourceRow, b: SourceRow) =>
    b.answers - a.answers || a.key.localeCompare(b.key);
  return {
    domains: [...domains]
      .map(([key, d]) => ({
        key,
        label: key,
        url: d.url,
        pages: d.pages.size,
        answers: d.ids.size,
        answerRate: rate(d.ids.size),
        observationIds: [...d.ids],
      }))
      .sort(sort),
    pages: [...pages]
      .map(([key, p]) => ({
        key,
        label: p.label,
        url: key,
        pages: 1,
        answers: p.ids.size,
        answerRate: rate(p.ids.size),
        observationIds: [...p.ids],
      }))
      .sort(sort),
  };
}

/** Only a frozen, exact request plan can identify which questions have missing answers. */
export function promptCoverage(
  prompts: string[] | null,
  observations: Observation[],
  requested: number,
): PromptRow[] {
  const planned = new Map<string, number>();
  for (const prompt of prompts ?? [])
    planned.set(prompt, (planned.get(prompt) ?? 0) + 1);
  const exactPlan = prompts !== null && prompts.length === requested;
  const grouped = new Map<string, Observation[]>();
  for (const observation of observations) {
    const group = grouped.get(observation.prompt) ?? [];
    group.push(observation);
    grouped.set(observation.prompt, group);
  }
  return [...new Set([...planned.keys(), ...grouped.keys()])].map((prompt) => {
    const answers = grouped.get(prompt) ?? [],
      expected = exactPlan && planned.has(prompt) ? planned.get(prompt)! : null;
    return {
      prompt,
      requested: expected,
      collected: answers.length,
      missing:
        expected === null ? null : Math.max(0, expected - answers.length),
      mentionRate: answers.length
        ? (answers.filter((o) => o.mentioned).length / answers.length) * 100
        : null,
      citationRate: answers.length
        ? (answers.filter((o) => o.cited).length / answers.length) * 100
        : null,
      observationIds: answers.map((o) => o.id),
    };
  });
}

/** Topic and whole-site charts must apply the same gaps, without inventing classifications for past checks. */
export function historyPoint(jobId: string, at: string, metrics: NonNullable<ReturnType<typeof portableJobResult>>["metrics"]): HistoryPoint {
  return {
    jobId, at, collected: metrics.completed, requested: metrics.requested, missing: metrics.missing,
    mentionRate: metrics.missing ? null : metrics.mentionRate,
    citationRate: metrics.missing ? null : metrics.citationRate,
    ...(metrics.namedRate !== undefined && { namedRate: metrics.missing ? null : metrics.namedRate }),
    ...(metrics.recommendationRate !== undefined && { recommendationRate: metrics.missing ? null : metrics.recommendationRate }),
    ...(!metrics.missing && metrics.otherChoices && { otherChoices: metrics.otherChoices }),
  };
}

/** A trend includes only saved checks with the current comparison key; incomplete checks remain gaps. */
export function comparableHistory(jobs: Job[], measurement?: Job) {
  const current = measurement ? portableJobResult(measurement) : null;
  if (!current)
    return { history: [] as HistoryPoint[], historyScopeAvailable: false };
  const history = jobs
    .filter(completedMeasurement)
    .flatMap((job) => {
      const result = portableJobResult(job);
      if (
        !result ||
        result.comparisonKey !== current.comparisonKey ||
        !Number.isFinite(Date.parse(result.collectionCompletedAt ?? job.updatedAt))
      )
        return [];
      return [historyPoint(job.id, result.collectionCompletedAt ?? job.updatedAt, result.metrics)];
    })
    .sort(
      (a, b) =>
        Date.parse(a.at) - Date.parse(b.at) || a.jobId.localeCompare(b.jobId),
    );
  return { history, historyScopeAvailable: true };
}

export function workspacePresentation(
  jobs: Job[],
  measurement: Job | undefined,
  observations: Observation[],
  prompts: string[] | null,
  requested: number,
  auditPages: PageSummary[] = [],
): Presentation {
  const availablePages = auditPages.filter(pageAvailable);
  // Historical checks recorded presence without distinguishing the name from the domain.
  const unlinked = observations.filter(answer => answer.mentioned && !answer.cited);
  return {
    ...sourceCoverage(observations),
    prompts: promptCoverage(prompts, observations, requested),
    ...comparableHistory(jobs, measurement),
    audit: {
      pages: auditPages.length,
      available: availablePages.length,
      titles: availablePages.filter((page) => page.title.trim()).length,
      descriptions: availablePages.filter((page) => page.description.trim()).length,
      structuredData: availablePages.filter((page) => page.schemaTypes.length)
        .length,
      noindex: availablePages.filter((page) => page.noindex).length,
    },
    outcomes: (
      [
        {
          label: "Website cited",
          kind: "cited",
          answers: observations.filter((answer) => answer.cited),
        },
        {
          label: unlinked.length && unlinked.every(answer => answer.namedInAnswer)
            ? "Named without a link" : "Brand present without a link",
          kind: "mentioned",
          answers: unlinked,
        },
        {
          label: observations.some(answer => answer.ambiguousName) ? "No confirmed brand mention" : "Brand not detected",
          kind: "absent",
          answers: observations.filter(
            (answer) => !answer.mentioned && !answer.cited,
          ),
        },
      ] as const
    ).map((group) => ({
      label: group.label,
      kind: group.kind,
      count: group.answers.length,
      observationIds: group.answers.map((answer) => answer.id),
    })),
  };
}
