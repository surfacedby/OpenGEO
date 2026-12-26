import { z } from "zod";
import { ProviderError } from "./contracts.js";

export const credits = z.number().int().nonnegative();
const receipt = z.object({ charged_credits: credits, refunded_credits: credits,
  status: z.enum(["completed", "cancelled", "failed", "expired"]) });
export const managedJob = z.object({
  id: z.string().uuid(),
  // Older local checkpoints retained only the remote job ID and amounts.
  // Keep any returned ownership fields for comparison on every later read.
  request_key: z.string().uuid().optional(), estimate_id: z.string().uuid().optional(),
  domain_id: z.string().uuid().nullish(), operation: z.string().optional(),
  status: z.enum(["queued", "running", "cancelling", "waiting_reconciliation", "completed", "cancelled", "failed", "expired"]),
  estimated_credits: credits, approved_credits: credits, receipt: receipt.nullable(),
  cancel_requested: z.boolean(), progress: z.string().max(500).nullable().optional(),
}).refine(job => !job.receipt || (job.receipt.status === job.status &&
  job.receipt.charged_credits + job.receipt.refunded_credits === job.approved_credits),
  "The final charge does not match this run's reservation.");

type Binding = Pick<z.infer<typeof managedJob>, "request_key" | "estimate_id" | "domain_id" | "operation">;
export function matchesApproval(expected: Binding, returned: Binding) {
  return (["request_key", "estimate_id", "domain_id", "operation"] as const).every(field =>
    expected[field] == null || returned[field] == null || expected[field] === returned[field]);
}

/** Result reads must repeat the settled receipt, not replace it with a different balanced charge. */
export function validateManagedResult(remote: z.infer<typeof managedJob>, result: z.infer<typeof managedJob>) {
  if (!matchesApproval(remote, result) || result.id !== remote.id || result.status !== remote.status || result.estimated_credits !== remote.estimated_credits ||
      result.approved_credits !== remote.approved_credits || !remote.receipt || !result.receipt ||
      result.receipt.status !== remote.receipt.status || result.receipt.charged_credits !== remote.receipt.charged_credits ||
      result.receipt.refunded_credits !== remote.receipt.refunded_credits)
    throw new ProviderError("invalid_response", "The result does not match this run's final charge. Resume to check the saved run; no replacement will be submitted.");
}
