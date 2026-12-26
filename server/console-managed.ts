import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { ProviderError, type Job, type Project } from "./contracts.js";
import { consoleCapabilities } from "./console-capabilities.js";
import { scheduledBudgetCeiling } from "./scheduler.js";
import type { Runner } from "./workflows.js";
import { creditsUsd, creditsWithinBudget, quotedCreditUsd, usdString } from './console-pricing.js';
import { usd } from "./usd.js";
import { credits, managedJob, matchesApproval, validateManagedResult } from "./console-receipt.js";
export { managedJob, validateManagedResult } from "./console-receipt.js";

export const expiredResultMessage = "SurfacedBy no longer stores this result. Your final charge is saved. Check your local exports for a copy.";

const recoveredJob = managedJob.safeExtend({ estimate_id: z.string().uuid(), request_key: z.string().uuid() });
const submission = z.object({ estimate_id: z.string().uuid(), request_key: z.string().uuid(), approved_credits: credits.positive() });
const recoveryPage = z.object({ data: z.array(recoveredJob).max(1), meta: z.object({ has_more: z.literal(false) }) });

const contracts = {
  content: { prefix: "console-content", collection: "/content/jobs", reserve: "/content/jobs", result: "/content/jobs",
    quote: (domain: string) => "/domains/" + domain + "/content/estimates/content", label: "draft" },
  questions: { prefix: "console-questions", collection: "/jobs", reserve: "/questions/jobs", result: "/questions/jobs",
    quote: (domain: string) => "/domains/" + domain + "/questions/estimate", label: "question suggestions" },
  competitors: { prefix: "console-competitors", collection: "/jobs", reserve: "/competitors/jobs", result: "/competitors/jobs",
    quote: (domain: string) => "/domains/" + domain + "/competitors/estimate", label: "website role review" },
  local_opportunities: { prefix: "console-opportunities", collection: "/jobs", reserve: "/opportunities/jobs", result: "/opportunities/jobs",
    quote: (domain: string) => "/domains/" + domain + "/opportunities/estimate", label: "recommendations" },
  measurement: { prefix: "console-measurement", collection: "/jobs", reserve: "/measurement/jobs", result: "/measurement/jobs",
    quote: (domain: string) => "/domains/" + domain + "/measurement/estimate", label: "visibility check" },
} as const;
type Operation = keyof typeof contracts;
export function managedOperation(job: Job): Operation {
  return ["measure", "recheck", "ask"].includes(job.kind) ? "measurement" : job.kind === "discover" ? "questions" : job.kind === "competitors" ? "competitors" : job.kind === "diagnose" ? "local_opportunities" : "content";
}
export function managedStep(job: Job, step: string) {
  return contracts[managedOperation(job)].prefix + "-" + step;
}
const quoteSchema = (operation: Operation) => z.object({ id: z.string().uuid(), estimated_credits: credits,
  estimated_usd: usdString.optional(),
  operation: z.literal(operation), domain_id: z.string().uuid(), expires_at: z.string().datetime({ offset: true }) });

type Quote = z.infer<ReturnType<typeof quoteSchema>>;
function quoteUnitPrice(quote: Quote) {
  // Installed versions before quote valuation retention saved only credits under the fixed 2026-09-30 contract.
  // This historical recovery rule is never used for a new server quote.
  return quote.estimated_usd === undefined ? 0.1 : quotedCreditUsd({ ...quote, estimated_usd: quote.estimated_usd });
}

function savedUnitPrice(runner: Runner, job: Job): number {
  const saved = runner.store.step(job.id, managedStep(job, 'estimate'));
  if (!saved?.body) throw new ProviderError('estimate', 'The original price is missing. No replacement was submitted.');
  return quoteUnitPrice(quoteSchema(managedOperation(job)).parse(JSON.parse(saved.body)));
}

/** Review the frozen provider estimate, never infer an amount from the progress message. */
export function pendingEstimate(runner: Runner, job: Job) {
  if (job.provider !== 'console' || job.error !== 'approval') return undefined;
  const saved = runner.store.step(job.id, managedStep(job, 'estimate'));
  if (saved?.state !== 'done' || !saved.body) return null;
  const parsed = quoteSchema(managedOperation(job)).safeParse(JSON.parse(saved.body));
  if (!parsed.success || !parsed.data.estimated_credits) return null;
  const quote = parsed.data;
  const maximumUsd = creditsUsd(quote.estimated_credits, quoteUnitPrice(quote));
  return { maximumUsd, expiresAt: quote.expires_at };
}

/** Held spend remains the full reservation until one balanced final receipt arrives. */
function recordReceipt(runner: Runner, job: Job, remote: z.infer<typeof managedJob>, expected: { estimated: number; approved: number }) {
  if (remote.estimated_credits !== expected.estimated || remote.approved_credits !== expected.approved)
    throw new ProviderError("invalid_response", "The returned reservation does not match this run. Review SurfacedBy before continuing.");
  // A failed result download must not restore the initial hold on restart.
  // Commit the validated state and its valuation together, even on cancellation.
  runner.store.db.transaction(() => {
    runner.store.setStep(job.id, managedStep(job, "job"), "done", managedJob.parse(remote));
    runner.store.updateJob(job.id, { spentUsd: creditsUsd(remote.receipt?.charged_credits ?? remote.approved_credits, savedUnitPrice(runner, job)),
      costBasis: remote.receipt ? "reported" : "includes_estimates" });
  })();
}

/** A lost acknowledgement is recovered by its approval, never by buying a replacement. */
async function recoverSubmission(runner: Runner, job: Job, signal: AbortSignal) {
  const saved = runner.store.step(job.id, managedStep(job, "job"));
  if (!saved || saved.state === "done" || saved.state === "rejected") return;
  const approved = runner.store.step(job.id, managedStep(job, "submission"));
  const quote = runner.store.step(job.id, managedStep(job, "estimate"));
  if (!approved?.body || !quote?.body)
    throw new ProviderError("waiting", "The earlier submission needs confirmation. Check SurfacedBy before starting another run.", true);
  const request = submission.parse(JSON.parse(approved.body));
  const estimate = quoteSchema(managedOperation(job)).parse(JSON.parse(quote.body));
  if (request.request_key !== job.id || request.estimate_id !== estimate.id)
    throw new ProviderError("invalid_response", "The saved approval does not match this request. Check SurfacedBy before continuing.", true);
  const path = contracts[managedOperation(job)].collection;
  const page = recoveryPage.safeParse(await runner.providers.console(path + "?request_key=" + encodeURIComponent(job.id) + "&page_size=1", undefined, undefined, signal));
  if (!page.success)
    throw new ProviderError("invalid_response", "SurfacedBy did not confirm the earlier run. Resume later to check again; no new work was submitted.", true);
  const remote = page.data.data[0];
  if (!remote)
    throw new ProviderError("waiting", "The earlier submission is not confirmed yet. Resume later to check again; no replacement will be submitted.", true);
  if (!matchesApproval({ ...request, domain_id: estimate.domain_id, operation: estimate.operation }, remote) || remote.approved_credits !== request.approved_credits)
    throw new ProviderError("invalid_response", "The returned run does not match its saved approval. Check SurfacedBy before continuing.", true);
  recordReceipt(runner, job, remote, { estimated: estimate.estimated_credits, approved: request.approved_credits });
}

export async function cancelConsoleManaged(runner: Runner, job: Job) {
  let saved = runner.store.step(job.id, managedStep(job, "job"));
  if (!saved) return false;
  if (saved.state !== "done") {
    try {
      await recoverSubmission(runner, job, AbortSignal.timeout(20000));
      saved = runner.store.step(job.id, managedStep(job, "job"));
    } catch {
      runner.store.updateJob(job.id, { error: "cancel_remote", progress: "Stopped locally. Submission was not confirmed. Retry cancellation before starting another run." });
      return true;
    }
    if (saved?.state !== "done") return false;
  }
  const remote = managedJob.parse(JSON.parse(saved.body!));
  try {
    const cancelled = remote.receipt ? remote : managedJob.parse((await runner.providers.console(contracts[managedOperation(job)].collection + "/" + remote.id + "/cancel", {}, job.id + ":cancel", AbortSignal.timeout(20000))).data);
    if (cancelled.id !== remote.id || !matchesApproval(remote, cancelled)) throw new Error("Unrelated cancellation receipt");
    recordReceipt(runner, job, cancelled, { estimated: remote.estimated_credits, approved: remote.approved_credits });
    runner.store.updateJob(job.id, { error: cancelled.receipt ? null : "cancel_remote", progress: cancelled.receipt
      ? cancelled.status === "completed" ? "Work finished before cancellation. Its final charge is saved."
        : "Cancelled. Completed work is charged and unused credits returned."
      : "Cancellation requested. Waiting for the final charge. Retry cancellation to check again." });
  } catch {
    runner.store.updateJob(job.id, { error: "cancel_remote", progress: "Stopped locally. Cancellation was not confirmed. Check SurfacedBy before starting another run." });
  }
  return true;
}

/** A quote freezes inputs; every interface uses the same approval and recovery path. */
export async function consoleManaged<I, O extends { job: z.infer<typeof managedJob> }>(
  runner: Runner, job: Job, project: Project, signal: AbortSignal,
  prepareInput: () => I | Promise<I>, resultSchema: z.ZodType<O>, collectTerminal = false,
) {
  const operation = managedOperation(job), contract = contracts[operation], step = (name: string) => managedStep(job, name);
  await recoverSubmission(runner, job, signal);
  const submitted = runner.store.step(job.id, step("job"))?.state === "done";
  const savedCapability = runner.store.step(job.id, step("capabilities"));
  const capability = submitted
    ? savedCapability?.body ? consoleCapabilities(JSON.parse(savedCapability.body)) : null
    : consoleCapabilities((await runner.providers.console("/capabilities", undefined, undefined, signal)).data);
  if (!submitted && (!capability?.operations.includes(operation) || operation === "content" && !capability.content_available))
    throw new ProviderError("capability", "SurfacedBy cannot provide " + contract.label + " on this connection right now. Choose ChatGPT or OpenRouter, or try again later.");
  if (!submitted && operation === 'measurement' && !capability?.selected_question_platforms.includes(job.platform === 'chat_gpt' ? 'chatgpt' : job.platform))
    throw new ProviderError('capability', 'Single-question checks are no longer available for this engine. Nothing was submitted.');
  if (!submitted) runner.store.setStep(job.id, step("capabilities"), "done", capability);
  const { id: domainId } = await runner.consoleDomain(job, project.domain, signal);
  const input: I = await runner.once(job, step("input"), async () => prepareInput());
  const quote = quoteSchema(operation).parse(await runner.once(job, step("estimate"), async () => {
    const response = await runner.providers.console(contract.quote(domainId), input, job.id + ':estimate', signal)
      .catch((error: unknown) => {
        if (operation === 'content' && job.findingId && error instanceof ProviderError &&
            error.httpStatus === 409 && error.remoteCode === 'validation_error')
          throw new ProviderError("recommendation_changed", "SurfacedBy could not confirm this recommendation. Open the latest check and request a new estimate. No work was submitted.");
        throw error;
      });
    const parsed = quoteSchema(operation).extend({ estimated_usd: usdString }).safeParse(response.data);
    if (!parsed.success || parsed.data.domain_id !== domainId)
      throw new ProviderError("invalid_response", "SurfacedBy did not confirm the estimate for this website. No work was submitted.");
    const fresh = parsed.data;
    quotedCreditUsd(fresh);
    return fresh;
  }));
  const unitUsd = savedUnitPrice(runner, job), creditUsd = (value: number) => creditsUsd(value, unitUsd);
  const approvedCredits = creditsWithinBudget(job.maxCostUsd, unitUsd);
  if (quote.domain_id !== domainId)
    throw new ProviderError("invalid_response", "The estimate does not belong to this website. No work was submitted.");
  if (!submitted) {
    if (Date.parse(quote.expires_at) <= Date.now())
      throw new ProviderError("estimate_expired", "This estimate has expired. Start a new run for a current price; no work was submitted.");
    if (!quote.estimated_credits || quote.estimated_credits > approvedCredits)
      throw new ProviderError("budget", "Estimated maximum: " + usd(creditUsd(quote.estimated_credits)) + ". Increase your approved maximum or choose another connection.");
    const recurringCeiling = scheduledBudgetCeiling(runner.store, job);
    if (recurringCeiling !== undefined) {
      if (quote.estimated_credits > creditsWithinBudget(recurringCeiling, unitUsd))
        throw new ProviderError("budget", "This run exceeds the remaining schedule allowance. No work was submitted.");
      runner.store.setStep(job.id, step("approval"), "done", quote.id);
    }
    // An ask's spending limit is approved in the ask itself, before the run exists; the quote above already fits it.
    if (job.kind === "ask") runner.store.setStep(job.id, step("approval"), "done", quote.id);
    if (runner.store.step(job.id, step("approval"))?.body !== JSON.stringify(quote.id))
      throw new ProviderError("approval", "Estimated maximum: " + usd(creditUsd(quote.estimated_credits)) + ". Approve to start. Completed work is charged and unused credits returned.");
  }
  const savedSubmission = runner.store.step(job.id, step("submission"));
  // The spending limit is permission, not a wallet hold. Reserve the quote's
  // maximum so a cheaper request does not require the whole limit in credit.
  // Existing submissions retain their original reservation for receipt recovery.
  const request = submission.parse(savedSubmission?.body ? JSON.parse(savedSubmission.body) : {
    estimate_id: quote.id, request_key: job.id, approved_credits: quote.estimated_credits });
  if (request.estimate_id !== quote.id || request.request_key !== job.id || request.approved_credits > approvedCredits)
    throw new ProviderError("invalid_response", "The saved approval does not match this budget. No new request was submitted.");
  if (!savedSubmission) runner.store.setStep(job.id, step("submission"), "done", request);
  const binding = { request_key: request.request_key, estimate_id: quote.id, domain_id: domainId, operation };
  const confirmed = (data: unknown) => {
    const parsed = managedJob.safeParse(data);
    if (!parsed.success || !matchesApproval(binding, parsed.data) ||
        parsed.data.estimated_credits !== quote.estimated_credits || parsed.data.approved_credits !== request.approved_credits)
      throw new ProviderError("invalid_response", "SurfacedBy did not confirm the approved run. Resume to look it up without submitting new work.", true);
    return parsed.data;
  };
  // A mismatched acknowledgement is uncertain. Leave it recoverable by the
  // original request key instead of caching an unrelated job as completed.
  let remote = confirmed(await runner.once(job, step("job"), async () =>
    confirmed((await runner.providers.console(contract.reserve, request, job.id, signal)).data)));
  const remoteId = remote.id, expected = { estimated: quote.estimated_credits, approved: request.approved_credits };
  recordReceipt(runner, job, remote, expected);
  for (let attempt = 0; !remote.receipt && attempt < 180; attempt++) {
    signal.throwIfAborted();
    const status = managedJob.safeParse((await runner.providers.console(contract.collection + "/" + remoteId, undefined, undefined, signal)).data);
    if (!status.success || status.data.id !== remoteId || !matchesApproval(binding, status.data))
      throw new ProviderError("invalid_response", "The returned run does not match this request. Check SurfacedBy before continuing.");
    remote = status.data;
    recordReceipt(runner, job, remote, expected);
    if (remote.receipt) break;
    if (remote.status === "waiting_reconciliation")
      throw new ProviderError("waiting", "Your run is awaiting charge confirmation. Resume later to collect it; no replacement will be submitted.");
    runner.store.updateJob(job.id, { progress: remote.cancel_requested ? "Waiting for cancellation confirmation" : remote.progress || "Preparing your " + contract.label });
    await delay(5000, undefined, { signal });
  }
  if (!remote.receipt) throw new ProviderError("waiting", "Your run is still being prepared. Resume later to collect it.");
  if (remote.receipt.status !== "completed" && !collectTerminal)
    throw new ProviderError("provider", "This run did not complete. Its final charge is saved. Review it in SurfacedBy.");
  const result = await runner.providers.console(contract.result + "/" + remoteId + "/results", undefined, undefined, signal)
    .catch((error: unknown) => {
      if (error instanceof ProviderError && error.httpStatus === 410)
        throw new ProviderError("retention_expired", expiredResultMessage);
      throw error;
    });
  const parsed = resultSchema.safeParse(result.data);
  if (!parsed.success)
    throw new ProviderError("invalid_response", "SurfacedBy returned an incomplete result. Resume to check this saved run again; no replacement will be submitted.");
  const output = parsed.data;
  validateManagedResult({ ...remote, ...binding }, output.job);
  return { output, input, capability };
}
