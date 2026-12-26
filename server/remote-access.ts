import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { isIP } from "node:net";
import { resolve } from "node:path";
import { accessShell } from "./auth-shell.js";
import { escapeHtml } from "./export.js";

export type RemoteConfig = { origin: string; keyFile: string };
const loopbackHosts = new Set(["127.0.0.1", "localhost", "[::1]"]);
const sessionLifetime = 12 * 60 * 60 * 1000;
const loginWindow = 60 * 1000;

function equal(a: string, b: string) {
  const first = Buffer.from(a), second = Buffer.from(b);
  return first.length === second.length && timingSafeEqual(first, second);
}
function digest(value: string) { return createHash("sha256").update(value).digest("hex"); }

export function securityHeaders(res: FastifyReply) {
  res.header("Content-Security-Policy", "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; connect-src 'self'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  res.header("X-Content-Type-Options", "nosniff");
  res.header("Referrer-Policy", "no-referrer");
}

/** Read only a bounded regular file; accidental mounts must not block startup or consume memory. */
function readKey(file: string) {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size < 64 || stat.size > 66) throw new Error("Invalid remote access key file");
    const bytes = Buffer.alloc(67), size = readSync(fd, bytes, 0, bytes.length, 0);
    const key = bytes.subarray(0, size).toString("utf8").trim();
    if (!/^[a-f0-9]{64}$/.test(key)) throw new Error("Generate a remote access key with scripts/setup-remote.mjs");
    return digest(key);
  } finally { closeSync(fd); }
}

export function remoteConfig(env: NodeJS.ProcessEnv = process.env): RemoteConfig | undefined {
  const origin = env.OPENGEO_REMOTE_ORIGIN, keyFile = env.OPENGEO_REMOTE_KEY_FILE;
  if (!origin && !keyFile) return;
  if (!origin || !keyFile) throw new Error("Remote access requires both OPENGEO_REMOTE_ORIGIN and OPENGEO_REMOTE_KEY_FILE");
  const url = new URL(origin);
  if (url.protocol !== "https:" || url.origin !== origin || url.username || url.password ||
      loopbackHosts.has(url.hostname) || isIP(url.hostname.replace(/^\[|\]$/g, "")) || !url.hostname.includes(".") ||
      url.hostname.length > 253 || !url.hostname.split(".").every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)))
    throw new Error("OPENGEO_REMOTE_ORIGIN must be one exact HTTPS hostname origin without a path");
  const config = { origin, keyFile: resolve(keyFile) };
  readKey(config.keyFile);
  return config;
}

/** Remote sessions never reuse the filesystem-only CLI token or local bootstrap cookie. */
export class RemoteAccess {
  private keyHash: string;
  private sessions = new Map<string, { expires: number; csrf: string }>();
  private failures = 0;
  private windowEnds = 0;
  private cookie: string;
  private csrfCookie: string;
  constructor(readonly config: RemoteConfig, private localToken: string) {
    // Validate programmatic callers too, so bypassing the environment loader cannot relax setup.
    remoteConfig({ OPENGEO_REMOTE_ORIGIN: config.origin, OPENGEO_REMOTE_KEY_FILE: config.keyFile });
    this.keyHash = readKey(config.keyFile);
    this.cookie = "__Host-opengeo_remote_" + digest(config.origin + localToken).slice(0, 16);
    this.csrfCookie = this.cookie + "_login";
  }
  private cookies(req: FastifyRequest, name: string) {
    const matches = String(req.headers.cookie ?? "").split(";").map(value => value.trim())
      .filter(value => value.startsWith(name + "="));
    return matches.length === 1 ? matches[0].slice(name.length + 1) : "";
  }
  private setCookie(res: FastifyReply, name: string, value: string, seconds: number) {
    res.header("Set-Cookie", `${name}=${value}; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age=${seconds}`);
  }
  private refreshKey() {
    try {
      const next = readKey(this.config.keyFile);
      if (next !== this.keyHash) { this.sessions.clear(); this.keyHash = next; }
      return true;
    } catch { this.sessions.clear(); return false; }
  }
  private session(req: FastifyRequest) {
    const id = digest(this.cookies(req, this.cookie)), session = this.sessions.get(id);
    if (session && session.expires > Date.now()) return { id, ...session };
    this.sessions.delete(id);
  }
  private csrf() {
    const value = `${Date.now() + 600000}.${randomBytes(24).toString("hex")}`;
    return value + "." + createHmac("sha256", this.localToken).update(value + this.keyHash).digest("hex");
  }
  private validCsrf(req: FastifyRequest, supplied: unknown) {
    if (typeof supplied !== "string" || supplied.length > 150 || !equal(this.cookies(req, this.csrfCookie), supplied)) return false;
    const parts = supplied.split("."), value = parts.slice(0, 2).join(".");
    return parts.length === 3 && Number(parts[0]) > Date.now() &&
      equal(parts[2], createHmac("sha256", this.localToken).update(value + this.keyHash).digest("hex"));
  }
  private cli(req: FastifyRequest) {
    // Forwarded headers never establish authority. CLI/MCP additionally need the private runtime token.
    const host = new URL("http://" + req.headers.host).hostname;
    return loopbackHosts.has(host) && equal(String(req.headers.authorization ?? ""), "Bearer " + this.localToken);
  }
  async guard(req: FastifyRequest, res: FastifyReply) {
    res.header("Cache-Control", "no-store");
    // Native form POSTs get an opaque Origin under no-referrer. Keep their same-origin check verifiable without sending referrers to other sites.
    res.header("Referrer-Policy", "same-origin");
    const host = req.headers.host, remoteHost = new URL(this.config.origin).host;
    if (host === remoteHost) res.header("Strict-Transport-Security", "max-age=31536000");
    let local = false;
    try {
      const parsed = new URL("http://" + host);
      if (parsed.host !== host) throw new Error("Invalid host");
      local = loopbackHosts.has(parsed.hostname);
    } catch { return res.code(403).send({ error: "Invalid host" }); }
    if (host !== remoteHost && !local) return res.code(403).send({ error: "Untrusted host" });
    // A local Host is only for health and filesystem-authorized tools, never a proxy login fallback.
    if (req.headers.origin && (req.headers.origin !== this.config.origin || host !== remoteHost))
      return res.code(403).send({ error: "Cross-origin request refused" });
    const path = req.url.split("?")[0];
    const navigation = req.method === "GET" && !path.startsWith("/api/") &&
      req.headers["sec-fetch-mode"] === "navigate" && req.headers["sec-fetch-dest"] === "document";
    if (req.headers["sec-fetch-site"] === "cross-site" && !navigation)
      return res.code(403).send({ error: "Cross-site request refused" });
    if (path === "/healthz" && req.method === "GET") return;
    if (!this.refreshKey()) return res.code(503).send({ error: "Remote access key unavailable; contact the workspace owner", code: "REMOTE_KEY_UNAVAILABLE" });
    const cli = this.cli(req);
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method) && !cli && req.headers.origin !== this.config.origin)
      return res.code(403).send({ error: "Same-origin request required" });
    if (host === remoteHost && path === "/login" && ["GET", "POST"].includes(req.method)) return;
    if (cli || (host === remoteHost && this.session(req))) return;
    if (req.method === "GET" && !path.startsWith("/api/") && (navigation || req.headers.accept?.includes("text/html")))
      return res.redirect("/login");
    return res.code(401).send({ error: "Workspace sign-in required", code: "REMOTE_AUTH_REQUIRED" });
  }
  register(app: FastifyInstance) {
    app.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string", bodyLimit: 4096 }, (_req, body, done) => {
      const params = new URLSearchParams(String(body));
      if ([...params.keys()].length !== new Set(params.keys()).size) return done(new Error("Duplicate form fields"));
      done(null, Object.fromEntries(params));
    });
    // Opening a second sign-in tab must not invalidate the first one's form.
    const loginPage = (req: FastifyRequest, res: FastifyReply, error?: string) => {
      const previous = this.cookies(req, this.csrfCookie);
      const csrf = this.validCsrf(req, previous) ? previous : this.csrf();
      if (csrf !== previous) this.setCookie(res, this.csrfCookie, csrf, 600);
      return res.type("text/html").send(accessPage("login", csrf, error));
    };
    app.get("/login", (req, res) => loginPage(req, res));
    app.post("/login", { bodyLimit: 4096 }, (req, res) => {
      const body = req.body as { key?: unknown; csrf?: unknown } | null;
      if (!this.validCsrf(req, body?.csrf)) {
        res.code(403);
        if (req.headers.accept?.includes("text/html")) return loginPage(req, res, "This sign-in page expired. Enter the workspace key again.");
        return res.send({ error: "Sign-in expired. Reload the sign-in page." });
      }
      const now = Date.now();
      if (now >= this.windowEnds) { this.failures = 0; this.windowEnds = now + loginWindow; }
      // One global bound remains effective behind proxies without trusting client-supplied IP headers.
      if (this.failures >= 10) {
        const seconds = Math.ceil((this.windowEnds - now) / 1000);
        return res.header("Retry-After", seconds).code(429).type("text/html")
          .send(accessPage("login", body!.csrf as string, `Too many attempts. Try again in ${seconds} ${seconds === 1 ? "second" : "seconds"}.`));
      }
      this.failures++;
      if (typeof body?.key !== "string" || body.key.length !== 64 || !equal(digest(body.key), this.keyHash))
        return res.code(401).type("text/html").send(accessPage("login", body!.csrf as string, "That access key did not match. Try again."));
      for (const [id, session] of this.sessions) if (session.expires <= now) this.sessions.delete(id);
      if (this.sessions.size >= 128) this.sessions.delete(this.sessions.keys().next().value!);
      const old = this.session(req); if (old) this.sessions.delete(old.id);
      const token = randomBytes(32).toString("hex");
      this.sessions.set(digest(token), { expires: now + sessionLifetime, csrf: randomBytes(32).toString("hex") });
      this.setCookie(res, this.cookie, token, sessionLifetime / 1000);
      return res.code(303).redirect("/");
    });
    app.get("/logout", (req, res) => res.type("text/html").send(accessPage("logout", this.session(req)?.csrf ?? "")));
    app.post("/logout", { bodyLimit: 4096 }, (req, res) => {
      const session = this.session(req), csrf = (req.body as any)?.csrf;
      if (!session || typeof csrf !== "string" || !equal(session.csrf, csrf)) return res.code(403).send({ error: "Invalid sign-out request" });
      this.sessions.delete(session.id);
      this.setCookie(res, this.cookie, "", 0);
      return res.code(303).redirect("/login");
    });
    app.addHook("onClose", async () => { this.sessions.clear(); });
  }
}

function accessPage(mode: "login" | "logout", csrf: string, error = "") {
  const login = mode === "login";
  const description = login
    ? "Enter the 64-character key from your workspace owner."
    : "You’ll need the key to sign back in. Your projects and running checks stay on the server.";
  return accessShell(login ? "Open your workspace" : "Lock this browser?", `
    <p>${description}</p>
    <form method="post" action="/${mode}">
      <input type="hidden" name="csrf" value="${escapeHtml(csrf)}">
      ${login ? `<label for="key">Workspace access key</label>
        <input id="key" name="key" type="password" autocomplete="current-password" required minlength="64" maxlength="64" spellcheck="false" autocapitalize="none"${error ? ' aria-describedby="error"' : ""}>` : ""}
      ${error ? `<p role="alert" id="error">${escapeHtml(error)}</p>` : ""}
      <button class="access-submit">${login ? "Sign in" : "Lock this browser"}</button>
    </form>
    ${login ? '<p class="access-note">Keep this key private. Anyone with it can use shared projects and connected accounts.</p>' : '<a class="access-back" href="/">Return to workspace</a>'}`);
}
