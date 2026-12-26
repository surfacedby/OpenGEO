import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { ExternalLink } from "lucide-react";
import { accessMark, accessStyles } from "../brand/access";
import identity from "../brand/identity.json";
import { api, concealWorkspace, recheckWorkspace, RequestError, subscribeWorkspaceLock, workspaceLock } from "./api";

const logo = "data:image/svg+xml," + encodeURIComponent(accessMark);
const styles = accessStyles + `
  dialog.workspace-lock {
    margin:0; padding:0; inset:0; max-width:none; max-height:none; width:100%; height:100%;
    border:0; border-radius:0; background:#f8f8fb; overflow:auto;
  }
  dialog.workspace-lock::backdrop { background:#f8f8fb }
  .workspace-lock .access-screen { min-height:100%; box-sizing:border-box }
  body:has(.workspace-lock[open]) { overflow:hidden }
  html.verifying-access body, html.verifying-access dialog { visibility:hidden; pointer-events:none }
  html.verifying-access dialog::backdrop { background:transparent; backdrop-filter:none }
  html.verifying-access::before {
    content:"Checking workspace access…"; display:grid; place-items:center;
    position:fixed; inset:0; color:#53556b; background:#f8f8fb;
  }
`;

// Background tabs can sleep through logout. Cover the old view before the
// browser suspends it, then confirm access on return without recording a new visit.
export function useRemotePrivacy(active: boolean) {
  useLayoutEffect(() => {
    if (!active) return;
    let revision = 0;
    const root = document.documentElement;
    function cover() {
      revision++;
      root.classList.add("verifying-access");
    }
    async function verify() {
      if (document.hidden) return cover();
      if (!root.classList.contains("verifying-access")) return;
      const current = ++revision;
      try {
        const access = await api<{ remote: boolean }>("/access");
        if (current !== revision) return;
        if (access?.remote === true) root.classList.remove("verifying-access");
        else concealWorkspace();
      } catch {
        if (current === revision) concealWorkspace();
      }
    }
    if (document.hidden) cover();
    window.addEventListener("pagehide", cover);
    window.addEventListener("pageshow", verify);
    document.addEventListener("visibilitychange", verify);
    return () => {
      revision++;
      root.classList.remove("verifying-access");
      window.removeEventListener("pagehide", cover);
      window.removeEventListener("pageshow", verify);
      document.removeEventListener("visibilitychange", verify);
    };
  }, [active]);
}

export function WorkspaceLock() {
  const reason = useSyncExternalStore(subscribeWorkspaceLock, workspaceLock);
  return <><style>{styles}</style>{reason && <LockedSession reason={reason} />}</>;
}

// The modal sits above other open dialogs without unmounting their editors.
function LockedSession({ reason }: { reason: NonNullable<ReturnType<typeof workspaceLock>> }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const checking = useRef(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  const verify = useCallback(async (manual: boolean) => {
    if (checking.current) return;
    checking.current = true;
    setBusy(true);
    try {
      await recheckWorkspace();
    } catch (error) {
      if (manual) setMessage(!(error instanceof RequestError) || workspaceLock() === "unconfirmed"
        ? "We couldn't confirm access. Check your connection and try again."
        : workspaceLock() === "key-unavailable"
          ? "The workspace key is still unavailable."
          : "Finish signing in on the other tab, then return here.");
    } finally {
      checking.current = false;
      setBusy(false);
    }
  }, []);
  useEffect(() => {
    function onReturn() { if (!document.hidden) void verify(false); }
    window.addEventListener("focus", onReturn);
    window.addEventListener("pageshow", onReturn);
    document.addEventListener("visibilitychange", onReturn);
    return () => {
      window.removeEventListener("focus", onReturn);
      window.removeEventListener("pageshow", onReturn);
      document.removeEventListener("visibilitychange", onReturn);
    };
  }, [verify]);
  return <dialog ref={dialog} className="workspace-lock" aria-labelledby="lock-title" onCancel={event => event.preventDefault()}>
    <div className="access-screen">
      <section className="access-panel">
        <div className="access-brand"><img src={logo} alt="" />{identity.name}</div>
        <h1 id="lock-title">{reason === "unconfirmed" ? "Confirm workspace access" : "Workspace locked"}</h1>
        <p>{reason === "key-unavailable"
          ? "The server couldn’t read the workspace key. Ask the owner to restore it, then sign in again."
          : reason === "unconfirmed" ? "Your work is hidden. Select Return to workspace to check your access. If you need to sign in, the option will appear here."
          : "Sign in again to continue. We’ll open a new tab so you can keep your edits here."}</p>
        {reason === "sign-in" && <a href="/login" target="_blank" rel="noopener noreferrer" className="access-submit">Sign in <ExternalLink aria-hidden="true" size={16} /></a>}
        <button type="button" className={reason === "sign-in" ? "access-back" : "access-submit"} disabled={busy} onClick={() => void verify(true)}>Return to workspace</button>
        {message && <p role="alert">{message}</p>}
      </section>
    </div>
  </dialog>;
}
