import identity from "../brand/identity.json";

export type ValidationField = { path: (string | number)[]; message: string };
export class RequestError extends Error {
  constructor(message: string, readonly fields: ValidationField[] = []) { super(message); this.name = "RequestError"; }
}
let sessionGeneration = 0;
let sessionRefresh: Promise<void> | undefined;
// Keep only the current workspace in memory, never in browser or disk storage.
let workspaceCache: { path: string; etag: string; data: unknown } | undefined;
type LockReason = "sign-in" | "key-unavailable" | "unconfirmed";
let lockGeneration = 0;
let lockReason: LockReason | undefined;
const listeners = new Set<() => void>();
export function workspaceLock() { return lockReason; }
export function subscribeWorkspaceLock(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function setLock(reason: LockReason | undefined) {
  if (reason) lockGeneration++;
  if (reason === lockReason) return;
  workspaceCache = undefined;
  lockReason = reason;
  for (const listener of listeners) listener();
}
export function concealWorkspace() {
  if (!lockReason) setLock("unconfirmed");
}
function lockedError() {
  return new RequestError(lockReason === "key-unavailable"
    ? "The workspace key is unavailable. Contact the workspace owner."
    : "Open /login in another tab to sign in if needed, then retry. Your unsaved work stays in this tab.");
}
// A remote refusal must never enter local session renewal. Another tab may
// sign back in while the request is in flight, inadvertently replaying a write.
async function checkRemoteAccess(response: Response) {
  if (response.status !== 401 && response.status !== 503) return;
  const detail = await response.clone().json().catch(() => null);
  if (detail?.code === "REMOTE_AUTH_REQUIRED") setLock("sign-in");
  else if (detail?.code === "REMOTE_KEY_UNAVAILABLE") setLock("key-unavailable");
  if (lockReason) throw lockedError();
  if (response.status === 401 && detail?.code !== "LOCAL_SESSION_REQUIRED") {
    concealWorkspace();
    throw new RequestError("Access was refused. Check your connection before trying again.");
  }
}
export async function recheckWorkspace() {
  const previous = lockGeneration;
  const session = await api<{ product: string }>("/session");
  if (previous !== lockGeneration || session?.product !== identity.name) throw new RequestError("The workspace did not confirm your session. Try again.");
  setLock(undefined);
}

function refreshSession(): Promise<void> {
  if (!sessionRefresh) {
    sessionRefresh = fetch("/api/session", { credentials: "same-origin", signal: AbortSignal.timeout(15000) }).then(async response => {
      await checkRemoteAccess(response);
      if (!response.ok) throw new Error("Local session could not be renewed");
      sessionGeneration++;
    }).finally(() => { sessionRefresh = undefined; });
  }
  return sessionRefresh;
}
export async function api<T = any>(
  path: string,
  body?: unknown,
  method = body !== undefined ? "POST" : "GET",
  idempotencyKey?: string,
): Promise<T> {
  if (lockReason && !(path === "/session" && method === "GET")) throw lockedError();
  const accessAtStart = lockGeneration;
  const asking = /^\/projects\/[^/]+\/asks$/.test(path);
  const repeatable = (["/jobs", "/schedules"].includes(path) || asking) && method === "POST";
  const unavailable = repeatable
    ? path === "/jobs" ? "The workspace did not confirm this run. If it started, it appears as in progress on this page; otherwise retry with the same inputs."
      : asking ? "The workspace did not confirm this ask. If it started, it appears in Ask history; otherwise ask again."
      : "The workspace did not confirm this schedule. Check your schedules or retry with the same settings."
    : "OpenGEO could not reach this workspace. Check your connection and make sure the app is running.";
  let response: Response;
  const workspaceRead = method === 'GET' && /^\/projects\/[^/]+\/workspace(?:\?pages=lazy)?$/.test(path);
  const cached = workspaceRead && workspaceCache?.path === path ? workspaceCache : undefined;
  const generation = sessionGeneration;
  const options: RequestInit = {
    method,
    ...(method === "GET" ? { signal: AbortSignal.timeout(15000) } : {}),
    credentials: "same-origin",
    headers: {
      ...(cached ? { 'If-None-Match': cached.etag } : {}),
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(repeatable
        ? { "Idempotency-Key": idempotencyKey ?? crypto.randomUUID() }
        : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  };
  try {
    response = await fetch("/api" + path, options);
    await checkRemoteAccess(response);
    // Local authorization runs before handlers, so a refused request has not
    // started work. Other failures retain the caller's explicit retry flow.
    if (response.status === 401 && path !== "/session") {
      workspaceCache = undefined;
      delete (options.headers as Record<string, string>)['If-None-Match'];
      if (generation === sessionGeneration) await refreshSession();
      if (lockReason || lockGeneration !== accessAtStart) throw lockedError();
      response = await fetch("/api" + path, options);
      await checkRemoteAccess(response);
    }
  } catch (error) { if (error instanceof RequestError) throw error; throw new Error(unavailable); }
  if (response.status === 304 && cached && (options.headers as Record<string, string>)['If-None-Match'] === cached.etag) return cached.data as T;
  let data;
  try { data = await response.json(); } catch { throw new Error(unavailable); }
  if (!response.ok) {
    const fields: ValidationField[] = Array.isArray(data?.fields) ? data.fields.filter((field: any) => Array.isArray(field?.path) && field.path.every((part: unknown) => typeof part === "string" || typeof part === "number") && typeof field.message === "string") : [];
    throw new RequestError(fields.length ? fields.map(field => field.path.join(" ") + ": " + field.message).join(". ") : data?.error ?? "The request could not be completed", fields);
  }
  if (path === "/backup" && accessAtStart !== lockGeneration)
    throw new RequestError("Your workspace locked before the download finished. Request a new backup after signing in.");
  if (workspaceRead && !lockReason && accessAtStart === lockGeneration) {
    const etag = response.headers.get('etag');
    workspaceCache = etag ? { path, etag, data } : undefined;
  }
  return data;
}
export function download(name: string, text: string, type = "text/markdown") {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
