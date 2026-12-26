import { Store } from "./storage.js";
import type { Finding, Job, PageEvidence, ManagedSourceEvidence } from "./contracts.js";
import type { PortableContent } from "./import.js";
import { portableJobResult, completedBrandMeasurement, measurementTime, measurementPrompts, analysisMeasurementId } from "./portable-results.js";
import { comparableHistory, currentFindings, promptCoverage, sourceCoverage } from "./presentation.js";
import { platformName } from './platforms.js';
import { publicObservation, publicArtifact } from './public-results.js';
import { brandAtCheck, portableComparisons, portableReview } from './portable-reviews.js';
export { escapeHtml } from "./markdown.js";
export function exportProject(store: Store, id: string) {
  const jobs = store.jobs(id).filter(job => job.kind !== 'ask');
  const observations = store.observations(id).map(publicObservation);
  const comparisons = portableComparisons(jobs, observations, store);
  return {
    format: "opengeo-project",
    version: 1,
    exportedAt: new Date().toISOString(),
    project: store.savedProject(id),
    jobs: jobs.map(
        ({
          id,
          kind,
          provider,
          platform,
          status,
          createdAt,
          updatedAt,
          result,
          spentUsd,
          costBasis,
          topicId,
          measurementJobId,
        }) => ({
          id,
          kind,
          provider,
          platform,
          status,
          createdAt,
          updatedAt,
          result: backupResult({ id, kind, status, result, measurementJobId }, comparisons),
          spentUsd,
          costBasis,
          topicId,
        }),
      ),
    pages: store.portableArtifacts<PageEvidence>(id, "page"),
    sourceEvidence: store.portableArtifacts<ManagedSourceEvidence>(id, "source"),
    observations,
    findings: store.findings(id),
    content: store.portableArtifacts<PortableContent>(id, "content").map(publicArtifact),
  };
}
function backupResult(job: Pick<Job, 'id' | 'kind' | 'status' | 'result' | 'measurementJobId'>, comparisons: ReturnType<typeof portableComparisons>) {
  const reading = portableJobResult(job), review = portableReview(job);
  const comparisonContext = comparisons.contexts.get(job.id), namedAlternatives = comparisons.alternatives.get(job.id);
  if (!reading && !comparisonContext && !namedAlternatives) return review;
  return { ...reading, ...review, ...(comparisonContext && { comparisonContext }), ...(namedAlternatives && { namedAlternatives }) };
}
const reportRate = (value: number | null) => value === null ? "No collected evidence" : value.toFixed(1) + "%";
const reportTime = new Intl.DateTimeFormat('en-GB', {day:'numeric', month:'short', year:'numeric', hour:'2-digit', minute:'2-digit', timeZone:'UTC', timeZoneName:'short'});

/** Keep question wording and other data inside one literal cell in both editable and printed reports. */
function reportCell(value: string) {
  return value.replace(/\s+/g, ' ').trim().replace(/[\\|`*_[\]<>!~&]/g, '\\$&');
}

function measurementEvidence(store: Store, job: Job, brandChecks: Job[]) {
  const reading = portableJobResult(job);
  if (!reading) return '';
  const answers = store.observations(job.projectId, job.id);
  const hasAllRecords = answers.length === reading.metrics.completed;
  const snapshot = store.step(job.id, 'project');
  const measuredProject = snapshot?.body ? JSON.parse(snapshot.body) as { brand?: string; prompts?: string[] } : null;
  const plan = hasAllRecords ? measurementPrompts(job, measuredProject?.prompts ?? null) : null;
  const rows = promptCoverage(plan, answers, reading.metrics.requested);
  const brand = measuredProject?.brand ?? brandAtCheck(store, job.id)?.brand;
  const lines = [brand ? 'Brand at the time of this check: ' + reportCell(brand) :
    'The original brand settings were not saved with this check.'];
  if (answers.length) {
    const engines = [...new Set(answers.map(answer => platformName(answer.platform)))].sort();
    lines.push('Engines in collected answers: ' + engines.map(reportCell).join(', '));
  }
  if (!hasAllRecords) lines.push('Only ' + answers.length + ' of the ' + reading.metrics.completed + ' collected answer records are available for the breakdown.');
  if (!rows.length) return '\n\n' + [...lines, 'No saved question-level evidence is available for this check.'].join('\n\n');
  const previous = reading.metrics.missing === 0 && hasAllRecords
    ? comparableHistory(brandChecks, job).history.filter(point => point.missing === 0 && point.collected > 0 &&
      Date.parse(point.at) < Date.parse(measurementTime(job))).at(-1) : undefined;
  const earlier = previous ? store.observations(job.projectId, previous.jobId) : [];
  const priorRows = new Map(promptCoverage(null, earlier, earlier.length).map(row => [row.prompt, row]));
  const comparable = previous && previous.collected === earlier.length && priorRows.size === rows.length &&
    rows.every(row => row.collected > 0 && priorRows.get(row.prompt)?.collected === row.collected);
  lines.push('## Tracked questions');
  if (comparable) lines.push('Changes are percentage points since the comparable check on ' + reportTime.format(new Date(previous.at)) + '.');
  const headings = ['Question', 'Answers collected', 'Brand presence', 'Citation rate'];
  const table = ['| ' + headings.join(' | ') + ' |', '| ' + headings.map(() => '---').join(' | ') + ' |'];
  for (const row of rows) {
    const cells = [reportCell(row.prompt), row.requested === null ? String(row.collected) : row.collected + ' of ' + row.requested];
    for (const metric of ['mentionRate', 'citationRate'] as const) {
      let rate = reportRate(row[metric]);
      if (comparable) {
        const delta = Math.round((row[metric]! - priorRows.get(row.prompt)![metric]!) * 10) / 10;
        if (delta) rate += ' (' + (delta > 0 ? '+' : '') + delta + ' pp)';
      }
      cells.push(rate);
    }
    table.push('| ' + cells.join(' | ') + ' |');
  }
  lines.push(table.join('\n'));
  if (reading.metrics.missing && rows.every(row => row.requested === null))
    lines.push('The saved check does not identify which questions are missing.');
  const sources = sourceCoverage(answers);
  if (sources.domains.length) {
    // Pages arrive in descending answer count. Keep one actual example for each publisher.
    const examples = new Map<string, string>();
    for (const page of sources.pages) {
      const host = new URL(page.url).hostname.replace(/^www\./, '');
      if (!examples.has(host)) examples.set(host, page.url);
    }
    lines.push('## Cited websites', ['| Website | Answers citing it | Distinct pages | Example citation |', '| --- | --- | --- | --- |',
      ...sources.domains.map(row => {
        const href = examples.get(row.key)!.replaceAll('|', '\\|');
        return '| ' + reportCell(row.label) + ' | ' + row.answers + ' of ' + answers.length + ' | ' + row.pages + ' | [Read cited page](<' + href + '>) |';
      })].join('\n'));
  } else if (answers.length) lines.push('The collected answers contain no reported citation links.');
  return '\n\n' + lines.join('\n\n');
}

export function reportMarkdown(store: Store, id: string) {
  const p = store.project(id),
    jobs = store.jobs(id),
    findings = currentFindings(store.findings(id), jobs),
    latest = jobs.find(completedBrandMeasurement);
  // Older workspaces can have a complete summary without a comparable history key.
  type Summary = NonNullable<ReturnType<typeof portableJobResult>>["metrics"];
  const metrics = (latest?.result as { metrics?: Summary } | null)?.metrics;
  const scopeLabel = (finding: Finding) => {
    const job = jobs.find(item => item.id === finding.jobId);
    if (!job) return 'Historical evidence';
    if (job.kind === 'audit') return 'Website check';
    const topicId = job.topicId ?? jobs.find(item => item.id === analysisMeasurementId(job))?.topicId;
    return topicId ? 'Topic: ' + (p.topics.find(topic => topic.id === topicId)?.name ?? 'Removed topic') : 'Brand-wide check';
  };
  return (
    "# " +
    p.brand +
    "\n\nWebsite: https://" +
    p.domain +
    "\n\nGenerated: " +
    reportTime.format(new Date()) +
    "\n\n## Visibility\n\n" +
    (latest && metrics
      ? "Checked: " + reportTime.format(new Date(measurementTime(latest))) + "\n\n- Brand presence: " + reportRate(metrics.mentionRate) +
        (metrics.namedRate != null ? "\n- Named in answers: " + reportRate(metrics.namedRate) : "") +
        (metrics.recommendationRate != null ? "\n- Explicit recommendations: " + reportRate(metrics.recommendationRate) : "") + "\n- Website citations: " + reportRate(metrics.citationRate) + "\n- Answers collected: " + metrics.completed + " of " + metrics.requested + "\n- Missing answers: " + metrics.missing + "\n\nBrand presence includes a name, domain or citation. Rates use collected answers. Results vary by time, location and account. Missing answers do not count as absent mentions." + measurementEvidence(store, latest, jobs.filter(completedBrandMeasurement))
      : "No completed measurement. Failed checks are not evidence of absence.") +
    (findings.length ? "\n\n## Improvements\n\n" : "") +
    findings
      .map(
        (f) =>
          "### " +
          f.title +
          "\n\n" +
          f.description +
          "\n\nScope: " + scopeLabel(f) +
          "\n\nPage: " +
          f.targetUrl +
          "\n\nStatus: " + f.status + " / Priority: " + f.priority +
          "\n\nSupporting records: " + f.evidenceIds.length +
          "\n\n" +
          f.steps.map((s) => "- " + s).join("\n"),
      )
      .join("\n\n")
  );
}
