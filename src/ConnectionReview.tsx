import { createContext, useContext, useState } from "react";
import type { ConnectionRevisions, Provider } from "../server/contracts";

import { providerLabels } from "./provider-ui";

/** Revisions travel with the settings displayed to the user, never the credential itself. */
export const ConnectionReview = createContext<ConnectionRevisions>({});
export function useConnectionRevisions() {
  return useContext(ConnectionReview);
}

/** Hold the reviewed account while someone edits a form. Changing the provider
 * deliberately starts a new review, but polling the same provider must not. */
export function useReviewedConnection(provider?: Provider) {
  const current = useConnectionRevisions();
  const [review, setReview] = useState({ provider, expectedConnections: current });
  if (provider !== review.provider) setReview({ provider, expectedConnections: current });
  const changed = !!provider && current[provider] !== review.expectedConnections[provider];
  return {
    expectedConnections: review.expectedConnections, changed,
    notice: changed && <p role="alert" className="inline-error">
      Your {providerLabels[provider]} connection{provider === "dataforseo" ? " or price" : ""} changed. Check the settings before continuing.{" "}
      <button type="button" className="text-button" onClick={() => setReview({ provider, expectedConnections: current })}>Use current settings</button>
    </p>,
  };
}
