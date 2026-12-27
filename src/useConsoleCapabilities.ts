import { useConnectionRevisions } from "./ConnectionReview";
import type { Provider } from "../server/contracts";
import type { consoleCapabilities } from "../server/console-capabilities";
import { useApiResource } from "./useApiResource";

/** A failed or pending availability check can't authorize paid work from an older account. */
export function useConsoleCapabilities(enabled: boolean) {
  const revision = useConnectionRevisions().console;
  const request = useApiResource<ReturnType<typeof consoleCapabilities>>(enabled ? "/providers/console/capabilities" : null, "", 0, revision);
  const data = request.loading || request.error ? null : request.data;
  return {
    loading: request.loading, error: request.error, retry: request.retry,
    platforms: data?.platforms.filter(platform => platform.enabled) ?? [],
    content: !!data?.content_available && data.operations.includes("content"),
    analysis: data?.operations.includes("local_opportunities") === true,
    checks: data?.operations.includes("full_check") === true,
    questions: data?.operations.includes("questions") === true,
  };
}

/** Only show paid discovery when this installation can request it.
 * A failed capability lookup leaves saved questions usable. */
export function useSuggestionAccess(provider: Provider, connected: boolean) {
  const managed = provider === "console";
  const request = useConsoleCapabilities(connected && managed);
  return {
    allowed: connected && (!managed || request.questions),
    message: request.loading ? "Checking question suggestions…" : request.error ? "Couldn’t check suggestion availability. Your saved questions are still available."
      : "Question suggestions aren’t available on this connection. Add questions yourself or choose ChatGPT or OpenRouter.",
    retry: request.error ? request.retry : null,
    minimum: managed ? 0.1 : 0.01,
  };
}
