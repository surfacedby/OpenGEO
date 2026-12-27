import { useState } from "react";
import { ScanSearch, ChartNoAxesCombined, Lightbulb, FileText, FilePenLine, Users, ArrowUpRight, RefreshCw, Search, X, Sparkles } from "lucide-react";
import { relativeTime, dateTime, usd } from "./format";
import { api } from "./api";
import { providerLabels } from "./provider-ui";
import { completedMeasurement, portableJobResult } from "../server/portable-results";
import type { Runner } from "../server/workflows";
import type { Job } from "../server/contracts";

type ResumePreview = ReturnType<Runner['resumePreview']>;

function priceUnavailable(review: ResumePreview) {
  return review.estimate === null || Boolean(review.estimate && Date.parse(review.estimate.expiresAt) <= Date.now());
}

function PriceReview({ review, topic }: { review: ResumePreview; topic?: string }) {
  const quote = review.estimate;
  return <>
    <h3>Approve this run</h3>
    {topic && <p>{topic}</p>}
    {quote && !priceUnavailable(review) ? <div className="approval-price">
      <strong>Estimated maximum: {usd(quote.maximumUsd)}.</strong>
      <small>Valid until <time dateTime={quote.expiresAt}>{dateTime(quote.expiresAt)}</time></small>
    </div> : <p role="status">There is no current estimate. Cancel this run and request a new price.</p>}
    <p className="hint">Your spending limit is {usd(review.maxCostUsd)}. SurfacedBy reserves the estimate and returns unused credits when the run ends.</p>
  </>;
}

export function ConnectionConsent({ review }: { review: ResumePreview }) {
  const provider = review.provider ? providerLabels[review.provider] : 'provider';
  if (review.connectionChange === null)
    return <p role="status">Reconnect {provider} in Settings, then reopen this review.</p>;
  if (!review.connectionChange) return null;
  return <label className="checkbox-field">
    <input key={review.connectionChange} type="checkbox" required name="confirmedConnection" value={review.connectionChange} />
    <span>I approve using the current {provider} connection{review.connectionLabel ? ' (' + review.connectionLabel + ')' : ''} and its allowance for this run.</span>
  </label>;
}

const jobLabels: Record<Job["kind"], string> = { audit: "Website health", discover: "Question suggestions", competitors: "Competitor review", measure: "Visibility check", recheck: "Visibility recheck", diagnose: "Recommendations", content: "Content draft", revise: "Draft revision", ask: "Ask" };
const jobIcons: Record<Job["kind"], typeof ScanSearch> = { audit: ScanSearch, discover: Sparkles, competitors: Users, measure: ChartNoAxesCombined, recheck: RefreshCw, diagnose: Lightbulb, content: FileText, revise: FilePenLine, ask: Search };
export function isActiveCheck(job: Job) {
  return ['measure', 'recheck'].includes(job.kind) && ['queued', 'running', 'paused'].includes(job.status) && (!completedMeasurement(job) || job.prepareRecommendations === true);
}
export const checkProgressLabel = (job: Job) => job.status === 'paused' ? 'Review paused check' : 'View current check';
/** A run's live status. A check with every answer saved is only finishing follow-up work. */
export function jobSummary(job: Job) {
  if (job.kind === 'audit' && ['queued', 'paused'].includes(job.status) && job.availableAt && Date.parse(job.availableAt) > Date.now())
    return job.progress + ' Next attempt no earlier than ' + dateTime(job.availableAt) + '.';
  if (!completedMeasurement(job)) return job.progress;
  const missing = portableJobResult(job)?.metrics.missing;
  return (missing ? `${missing} ${missing === 1 ? 'answer missing' : 'answers missing'}. ` : 'All answers saved. ') + job.progress;
}
/** Shown only while something runs or needs a decision; finished work is read from its results. */
export function RunsPanel({ jobs, run, title }: { jobs: Job[]; run: (f: () => Promise<unknown>) => Promise<void>; title?: string }) {
  if (!jobs.length) return null;
  const attention = jobs.some((job) => ["paused", "failed", "cancelled"].includes(job.status));
  return <section className="panel runs-panel"><div className="panel-heading"><h2>{title ?? (attention ? "Needs your attention" : "In progress")}</h2></div><Jobs jobs={jobs} run={run} /></section>;
}
export function Jobs({
  jobs,
  run,
}: {
  jobs: Job[];
  run: (f: () => Promise<unknown>) => Promise<void>;
}) {
  const [review, setReview] = useState<(ResumePreview & { id: string }) | null>(null);
  const [reviewError, setReviewError] = useState("");
  const [resuming, setResuming] = useState(false);

  function reviewJob(id: string, checkCancellation = false) {
    setReviewError("");
    void run(async () => {
      const preview = await api<ResumePreview>("/jobs/" + id + "/resume-preview");
      if (checkCancellation && !preview.blockedReason) await api("/jobs/" + id + "/cancel", {});
      else setReview({ ...preview, id });
    });
  }

  return jobs.length ? (
    <ul className="jobs">
      {jobs.map((j) => (
        <li key={j.id} className={"job " + j.status}>
          <span className="job-icon" aria-hidden="true">{(() => { const Icon = jobIcons[j.kind]; return <Icon size={16} />; })()}</span>
          <div className="job-body">
            <strong>{jobLabels[j.kind]}</strong>
            <small title={jobSummary(j)}>{jobSummary(j)}</small>
          </div>
          <div className="job-meta">
            <time dateTime={j.createdAt} title={dateTime(j.createdAt)}>{relativeTime(j.createdAt)}</time>
            {j.spentUsd > 0 && <small title={j.costBasis === 'includes_estimates' ? 'Includes held estimates' : 'Reported cost'}>{usd(j.spentUsd)}{j.costBasis === 'includes_estimates' ? ' est.' : ''}</small>}
          </div>
          <span className={"badge " + j.status}>{({ queued:"Waiting", running:"In progress", paused:"Paused", completed:"Complete", failed:"Did not finish", cancelled:"Cancelled" } as Record<Job["status"], string>)[j.status]}</span>
          {j.provider === "chatgpt" && j.error === "quota" && <a className="secondary" href="https://chatgpt.com/settings/usage" target="_blank" rel="noreferrer">Manage usage <ArrowUpRight size={14} /></a>}
          {j.status === "paused" && (
            <button
              className="secondary"
              aria-expanded={review?.id === j.id}
              onClick={() => reviewJob(j.id)}
            >
              {j.error === "approval" ? "Review price" : j.provider === 'console' && ['measure', 'recheck'].includes(j.kind) ? "Review check" : "Resume"}
            </button>
          )}
          {["running", "queued", "paused"].includes(j.status) && (
            <button
              aria-label="Cancel job"
              title="Cancel job"
              className="icon-button"
              onClick={() =>
                void run(() => api("/jobs/" + j.id + "/cancel", {}))
              }
            >
              <X size={14} />
            </button>
          )}
          {j.status === "failed" && <button className="text-button" onClick={() => void run(() => api("/jobs/" + j.id + "/dismiss", {}))}>Dismiss</button>}
          {j.status === 'cancelled' && j.error === 'cancel_remote' && <button className="secondary" onClick={() => reviewJob(j.id, true)}>Check cancellation</button>}
          {review?.id === j.id && review.blockedReason && <section className="resume-review">
            <h3>Check needs review</h3>
            <p role="status">{review.blockedReason}</p>
            {reviewError && <p className="inline-error" role="alert">{reviewError}</p>}
            <div className="button-row">
              {review.canRecoverConsoleSubmission && <button type="button" className="primary" disabled={resuming} onClick={() => {
                setResuming(true); setReviewError("");
                void run(async () => {
                  try { await api("/jobs/" + j.id + "/recover-console-submission", {}); setReview(null); }
                  catch (failure) { setReviewError((failure as Error).message); }
                }).finally(() => setResuming(false));
              }}>{resuming ? "Checking..." : "Find original check"}</button>}
              <a className="secondary" href="https://console.surfacedby.com/dashboard" target="_blank" rel="noreferrer">Open SurfacedBy Console <ArrowUpRight size={14} /></a>
              <button type="button" className="secondary" onClick={() => setReview(null)}>Close</button>
            </div>
          </section>}
          {review?.id === j.id && !review.blockedReason && <form className="resume-review" onSubmit={(event) => {
            event.preventDefault(); const data = new FormData(event.currentTarget); setResuming(true); setReviewError("");
            void run(async () => {
              try {
                await api("/jobs/" + j.id + "/resume", {
                  reviewed: review.reason === "approval" || data.has("reviewed") || data.has("confirmedConnection"),
                  ...(data.has("confirmedConnection") && { confirmedConnection: data.get("confirmedConnection") }),
                  ...(data.has("budget") && { maxCostUsd: Number(data.get("budget")) }),
                });
                setReview(null);
              } catch (failure) { setReviewError((failure as Error).message); }
            }).finally(() => setResuming(false));
          }}>
            {review.reason === "approval" ? <PriceReview review={review} topic={j.topic} /> : <>
              <h3>Resume this run</h3>
              <p>{review.uncertainRequests ? "A previous request may have completed. Check your provider's activity before allowing another attempt." : review.connectionChange ? "This run needs your approval to use the current connection. Check the account before you continue." : j.error === "quota" ? "Resume when your provider's limits allow requests again. Saved results will be kept." : "Saved results will be kept. Resolve the issue shown above before continuing."}</p>
            </>}
            {review.uncertainRequests > 0 && <label className="checkbox-field"><input type="checkbox" name="reviewed" required />I reviewed provider activity and approve retrying uncertain requests.</label>}
            <ConnectionConsent review={review} />
            {review.reason === "budget" && review.provider !== "chatgpt" && <label>New approved total budget (USD)<input name="budget" type="number" min={Math.max(review.spentUsd, review.maxCostUsd)} max={review.scheduledBudgetCeilingUsd ?? 10000} step="any" defaultValue={Math.max(review.spentUsd, review.maxCostUsd)} required /><small>Includes {usd(review.spentUsd)} already committed. Increasing this amount approves additional provider spending.</small>{review.scheduledBudgetCeilingUsd !== undefined && <small>Schedule allowance for this run: {usd(review.scheduledBudgetCeilingUsd)}.</small>}</label>}
            {reviewError && <p className="inline-error" role="alert">{reviewError}</p>}<div className="button-row"><button className="primary" disabled={resuming || review.connectionChange === null || priceUnavailable(review)}>{resuming ? "Starting..." : review.reason === "approval" ? "Approve and start" : "Resume run"}</button><button type="button" className="secondary" disabled={resuming} onClick={() => setReview(null)}>Keep paused</button></div>
          </form>}
        </li>
      ))}
    </ul>
  ) : null;
}
