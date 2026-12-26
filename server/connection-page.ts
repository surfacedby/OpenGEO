import { accessShell } from "./auth-shell.js";
import { escapeHtml } from "./export.js";

export type ConnectionPageState = "connected" | "identity" | "error";
/** This page is self-contained: OAuth codes and account information never enter its markup. */
export function connectionPage(state: ConnectionPageState, provider: "chatgpt" | "openrouter", returnUrl?: string, nonce?: string) {
  const enabled = state === "connected", failed = state === "error";
  let safeReturn = "";
  if (returnUrl) {
    const url = new URL(returnUrl);
    if (url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) && !url.username && !url.password)
      safeReturn = escapeHtml(url.origin + "/");
  }
  const title = failed ? "Sign-in didn’t finish" : enabled
    ? provider === "chatgpt" ? "ChatGPT connected" : "OpenRouter connected"
    : "Allow ChatGPT plan usage";
  const description = failed ? "Let's reconnect. Open Connections in your workspace and sign in again." : enabled
    ? "Go back to your original workspace to continue. It updates automatically."
    : "You're signed in, but ChatGPT plan usage wasn't enabled. Reconnect in Connections and allow plan usage to run checks.";
  const close = enabled && !!nonce;
  const script = enabled && nonce ? `<script nonce="${escapeHtml(nonce)}">
    document.getElementById("close-connection").addEventListener("click",function(){
      window.close();
      document.getElementById("return-hint").textContent="Your browser kept this tab open. Close it and return to your original workspace.";
    });
  </script>` : "";
  const terms = provider === "chatgpt"
    ? 'ChatGPT plan limits apply. <a href="https://chatgpt.com/settings/usage" target="_blank" rel="noreferrer">Manage usage</a>'
    : "OpenRouter bills your account for model usage.";
  return accessShell(title, `
    <p id="return-hint" role="status">${description}</p>
    ${close ? '<button class="access-submit" id="close-connection">Close sign-in window</button>' : ""}
    ${safeReturn ? `<a class="${close ? "access-back" : "access-submit"}" href="${safeReturn}">${close ? "Reopen workspace" : "Return to workspace"}</a>` : ""}
    ${enabled ? `<p class="access-note">${terms}</p>` : ""}`, script);
}
