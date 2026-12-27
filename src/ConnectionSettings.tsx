import { Loading } from './ui/Loading';
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowUpRight, CalendarClock, Check, Database, KeyRound, Link, Plus, Settings, ShieldCheck, X, LogOut, RefreshCw } from "lucide-react";
import { api, concealWorkspace } from "./api";
import { useConsoleCapabilities } from "./useConsoleCapabilities";
import { Dialog } from "./ui/Dialog";
import type { EditState } from "./useCloseProtection";
import { useApiResource } from "./useApiResource";
import { usd } from "./format";
import { BackupControls, ScheduleControls } from "./WorkflowControls";
import { Select } from "./Select";
import { FormFeedback, useFormFeedback } from "./FormFeedback";
import { directPlatforms, Capabilities, ProviderIcon, providerLabels, providerOrder } from "./provider-ui";
import identity from "../brand/identity.json";
import { version } from '../package.json';
import { UsagePreference } from "./UsagePreference";
import { WebsiteIconPreference } from "./WebsiteIconPreference";
import { DesktopUpdates } from './DesktopUpdates';
import { Tabs } from './ui/Primitives';
import "./setup-refinements.css";
import "./connections.css";
import type { ConnectionRevisions, Provider } from "../server/contracts";
import { useConnectionRevisions } from "./ConnectionReview";
export type ChatGPTProfiles = { active: string | null; welcome?: boolean; profiles: { id: string; email: string; label?: string; sharing: boolean }[] };
type Run = (f: () => Promise<unknown>) => Promise<void>;
type ConnectionEdit = { expectedConnections: ConnectionRevisions; saved: (next?: ConnectionRevisions) => void };
const tabs = [["Connections", Link], ["Schedules", CalendarClock], ["Data & privacy", Database], ["About", Settings]] as const;
const services: Record<Provider, { purpose: string; cost: string }> = {
  chatgpt: { purpose: "Use your ChatGPT plan", cost: "Plus or Pro required. Plan limits apply." },
  console: { purpose: "Compare answers across engines", cost: "Pay per check with SurfacedBy credits." },
  dataforseo: { purpose: "Track answers and citations", cost: "Billed by DataForSEO." },
  openrouter: { purpose: "Choose your own model", cost: "Billed at the selected model's rate." },
  deepseek: { purpose: "Ask DeepSeek with web search", cost: "DeepSeek charges for tokens and searches." },
};
const serviceFilters = ["All services", "Connected", "Available"] as const;
export function ConnectionSettings({ connected, profiles, run: execute, variant = "settings", provider = "chatgpt", connectionsRequest = 0, beforeConnect, onEditState, initialWebsite }: { connected: Record<string, boolean>; profiles: ChatGPTProfiles; run: Run; variant?: "settings" | "onboarding"; provider?: Provider; connectionsRequest?: number; initialWebsite?: string; onEditState?: (state: EditState) => void; beforeConnect?: () => Promise<void> }) {
  const [filter, setFilter] = useState<typeof serviceFilters[number]>('All services');
  const linked = providerOrder.filter(key => connected[key]);
  const [tab, setTab] = useState<string>('Connections'),
    [editor, setEditor] = useState<{ provider: Provider; revisions: ConnectionRevisions } | null>(null),
    [pending, setPending] = useState<any>(null), [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(false),
    [openingProvider, setOpeningProvider] = useState<Provider | null>(null);
  // Polling can change the account behind an open form, even when both accounts
  // show the same "Connected" badge. Only a deliberate review may rebind edits.
  const current = useConnectionRevisions();
  const expanded = editor?.provider;
  // Keep an open form mounted if a second window changes the connection while editing.
  const visible = variant === 'onboarding' ? provider === 'dataforseo' || provider === 'openrouter'
    ? ['dataforseo', 'openrouter'] as Provider[] : [provider]
    : providerOrder.filter(key => expanded === key || filter === 'All services' || Boolean(connected[key]) === (filter === 'Connected'));
  const changed = editor && editor.revisions[editor.provider] !== current[editor.provider];
  const edit: ConnectionEdit = {
    expectedConnections: editor?.revisions ?? current,
    saved: revisions => {
      setFilter("All services");
      setEditor(revisions && expanded ? { provider: expanded, revisions } : null);
    },
  };
  const managed = useConsoleCapabilities(tab === "Connections" && connected.console);
  const { platforms: consolePlatforms, content: consoleContent, loading: loadingCapabilities, error: capabilityError, retry: retryPlatforms } = managed;
  const mutationPending = useRef(false);
  const access = useApiResource<{ remote: boolean }>("/access", "");
  const feedback = useFormFeedback();
  const section = useRef<HTMLDivElement>(null);
  const [credentialsChanged, setCredentialsChanged] = useState(false);
  const [scheduleChanged, setScheduleChanged] = useState(false);
  const [discard, setDiscard] = useState<(() => void) | null>(null);
  const dirty = credentialsChanged || scheduleChanged;
  function guard(action: () => void) {
    if (busy) return;
    if (dirty) setDiscard(() => action);
    else action();
  }
  // Observe whether fields have changed without copying credentials into React state.
  function syncCredentials() {
    const fields = section.current?.querySelectorAll<HTMLInputElement>('form input:not([type="hidden"])');
    setCredentialsChanged(tab === "Connections" && !!fields && [...fields].some(field => field.value !== field.defaultValue));
  }
  useEffect(syncCredentials, [expanded, pending, connected, tab, busy]);
  // Escape can follow input before a passive effect runs. The enclosing drawer
  // must see unsaved fields in the same commit as the edit.
  useLayoutEffect(() => { onEditState?.({ dirty, busy }); }, [onEditState, dirty, busy]);
  useLayoutEffect(() => () => onEditState?.({ dirty: false, busy: false }), [onEditState]);
  useEffect(() => { if (connectionsRequest) setTab("Connections"); }, [connectionsRequest]);
  async function run(action: () => Promise<unknown>) {
    if (mutationPending.current) return;
    mutationPending.current = true; setBusy(true);
    setNotice(""); feedback.setError("");
    try { await execute(async () => {
      try { return await action(); }
      catch (error) { feedback.setError(error); }
    }); } finally { mutationPending.current = false; setBusy(false); }
  }
  function connect(provider: "chatgpt" | "openrouter", addAccount = false, headless = false) {
    void run(async () => {
      setOpeningProvider(provider);
      try {
      await beforeConnect?.();
      const auth = await api("/connections/" + provider + "/start", { ...(provider === "chatgpt" && !addAccount && (profiles.active ?? profiles.profiles.at(-1)?.id) ? { profileId: profiles.active ?? profiles.profiles.at(-1)?.id } : {}), headless, expectedConnections: current });
      setPending({ ...auth, provider });
      window.open(auth.url, "_blank", "noopener,noreferrer");
      } finally { setOpeningProvider(null); }
    });
  }
  useEffect(() => {
    if (!pending) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const check = async () => {
      try {
        const result = await api("/connections/" + pending.provider + "/status?state=" + encodeURIComponent(pending.state));
        if (stopped) return;
        if (result.status === "pending") {
          timer = setTimeout(check, 1500);
          return;
        }
        setPending(null);
        setNotice(result.status === "connected" ? providerLabels[pending.provider as Provider] + " connected." : result.status === "identity" ? "Signed in, but ChatGPT plan access was not enabled. Reconnect and review the permissions." : result.status === "expired" ? "This sign-in expired. Start a new connection." : "Sign-in did not complete. Your previous connection was kept; try again.");
        if (result.status === "connected" || result.status === "identity") {
          setFilter("All services");
          setEditor(previous => previous?.provider === pending.provider ? null : previous);
          await execute(async () => {});
        }
      } catch {
        if (!stopped) {
          setNotice("Can’t check sign-in yet. Retrying automatically.");
          timer = setTimeout(check, 1500);
        }
      }
    };
    void check();
    return () => { stopped = true; clearTimeout(timer); };
  }, [pending]);
  return <>
    {variant === 'settings' && <Tabs label="Settings sections" panelId="settings-content" value={tab} onChange={value => { if (tab !== value) guard(() => { feedback.setError(""); setTab(value); }); }} items={tabs.map(([label, icon]) => ({ value: label, label, icon }))} />}
    <div ref={section} onChangeCapture={syncCredentials} id="settings-content" role={variant === "settings" ? "tabpanel" : undefined} aria-label={variant === "settings" ? tab : undefined} className={variant === "onboarding" ? "setup-connections" : undefined}>
      <FormFeedback feedback={feedback} />
      {variant === 'settings' && tab === 'About' && <DesktopUpdates />}
      {tab === "Connections" && <>
        {variant === "settings" && <div className="connection-intro">
          <div><h2>Your connections</h2>
            <p>{linked.length ? "Choose a service for each check. Connections work across all your websites." : "Choose ChatGPT to use your plan or SurfacedBy to compare engines. Website health checks work without a connection."}</p>
          </div>
          <div className="service-filters" role="group" aria-label="Filter connections">
            {serviceFilters.map((name, index) => <button key={name} type="button" aria-pressed={filter === name} disabled={busy} onClick={() => {
              if (name !== filter) guard(() => { setCredentialsChanged(false); setEditor(null); feedback.setError(""); setFilter(name); });
            }}>{name}<span>{[providerOrder.length, linked.length, providerOrder.length - linked.length][index]}</span></button>)}
          </div>
        </div>}
        {notice && <div className={"alert " + (notice.includes(" connected.") ? "connection-notice-success" : "")} role="status">{notice}<button aria-label="Dismiss notice" onClick={() => setNotice("")}><X size={16} /></button></div>}
        {pending && <section className="panel" aria-label="Pending provider connection"><div className="panel-padding"><h2>Finish connecting {providerLabels[pending.provider as Provider]}</h2><p className="small">Complete sign-in in your browser. This workspace updates when it succeeds.</p><a className="secondary" href={pending.url} target="_blank" rel="noreferrer">Open sign-in <ArrowUpRight size={14} /></a>{pending.manualCallback && <form onSubmit={(event) => { event.preventDefault(); const form = event.currentTarget, callback = new FormData(form).get("callback"); void run(async () => { await api("/connections/chatgpt/finish", { state: pending.state, callback }); form.reset(); }); }}><p className="small">After ChatGPT sign-in, your browser may show that the local callback page cannot be reached. Copy that full address from the address bar and paste it here. It contains a one-time code; do not share it.</p><label>Sign-in redirect URL<input disabled={busy} name="callback" type="password" {...feedback.field("callback")} autoComplete="off" required /></label><button className="primary">Complete connection</button></form>}{pending.headless && <form onSubmit={(event) => { event.preventDefault(); const code = new FormData(event.currentTarget).get("code"); void run(async () => { await api("/connections/openrouter/finish", { state: pending.state, code }); setPending(null); }); }}><label>Authorization code<input disabled={busy} name="code" {...feedback.field("code")} autoComplete="off" required /></label><button className="primary">Complete connection</button></form>}</div></section>}
        {!visible.length && <div className="service-none"><p>{linked.length ? 'All services are connected.' : 'You have no connected services yet.'}</p><button className="secondary" onClick={() => setFilter('All services')}>Show all services</button></div>}
        <div className="provider-grid">{visible.map(provider => <section key={provider} className={"provider-card " + provider}>
          <div className="provider-card-heading"><div className="provider-avatar"><ProviderIcon provider={provider} size={28} /></div><div><h2>{providerLabels[provider]}</h2><span className="small">{services[provider].purpose}</span></div><span className={"connection-status " + (connected[provider] ? "is-connected" : "")}>{connected[provider] && <Check size={13} />}{connected[provider] ? "Connected" : "Not connected"}</span></div>
          <div className="service-features">
          <Capabilities provider={provider} managed={managed} />
          <div className="platform-list" aria-label={providerLabels[provider] + " supported platforms"}>
            {(provider === "chatgpt" ? [{ key: "chat_gpt", name: "ChatGPT only" }] : provider === "dataforseo" ? directPlatforms : provider === "deepseek" ? [{ key: "deepseek", name: "DeepSeek" }] : provider === "console" && connected.console ? consolePlatforms : []).map((platform) => <span key={platform.key}><ProviderIcon provider={platform.key} size={15} />{platform.name}</span>)}
            {provider === "console" && !connected.console && <span>Connect to see available engines</span>}
            {provider === "console" && connected.console && !consolePlatforms.length && !capabilityError && <span>{loadingCapabilities ? "Checking availability..." : "No platforms are currently enabled"}</span>}
            {provider === "openrouter" && <span><ProviderIcon provider="openrouter" size={15} />Choose from available models after connecting</span>}
          </div>
          {provider === "dataforseo" && <small>Pair with OpenRouter for analysis and drafts.</small>}
          {provider === "console" && capabilityError && <div className="button-row"><p role="status" className="small">Platform availability could not be checked.</p><button className="text-button" disabled={loadingCapabilities} onClick={retryPlatforms}>Retry platform check</button></div>}
          {provider === "console" && connected.console && !consoleContent && !loadingCapabilities && !capabilityError && <p className="provider-availability">Content is not available on this connection yet.</p>}
          </div>
          <div className="provider-footer"><small>{services[provider].cost}</small>
            <button disabled={busy} aria-expanded={provider === "chatgpt" && !connected.chatgpt ? undefined : expanded === provider} className={provider === "chatgpt" && !connected.chatgpt && pending?.provider !== "chatgpt" ? "primary" : "secondary"} onClick={() => { feedback.setError(""); guard(() => {
              if (provider === "chatgpt" && !connected.chatgpt) { setEditor(null); connect("chatgpt"); }
              else setEditor(expanded === provider ? null : { provider, revisions: current });
            }); }}><KeyRound size={14} />{connected[provider] ? "Manage" : provider === "chatgpt" ? openingProvider === provider ? "Opening sign-in..." : pending?.provider === "chatgpt" ? "Start sign-in again" : "Continue with ChatGPT" : "Connect"}</button></div>
          {expanded === provider && <div className="provider-config">
            {changed ? !busy && <div role="alert">This connection or price changed. Review the current settings before editing.
              <button className="secondary" onClick={() => { feedback.setError(""); setEditor({ provider, revisions: current }); }}>Review current settings</button>
            </div> : provider === "chatgpt" ? <>
              <div className="account-summary"><span className="account-summary-icon"><ProviderIcon provider="chatgpt" size={23} /></span><div><strong>{profiles.profiles.find(profile => profile.id === profiles.active)?.email ?? "Your ChatGPT account"}</strong><small>{connected.chatgpt ? "Ready for questions, insights and content" : "Reconnect to enable your ChatGPT plan"}</small></div></div>
              {profiles.profiles.length > 1 && <label>Use this account<Select disabled={busy} searchable={false} label="ChatGPT account" value={profiles.active ?? ""} options={profiles.profiles.map(profile => ({ value: profile.id, label: profile.email, detail: profile.sharing ? "Plan connected" : "Needs reconnection", icon: <ProviderIcon provider="chatgpt" size={18} /> }))} onChange={(id) => void run(async () => { await api("/connections/chatgpt/select", { id, expectedConnections: edit.expectedConnections }); edit.saved(); })} /></label>}
              <div className="account-actions"><a className="secondary" href="https://chatgpt.com/settings/usage" target="_blank" rel="noreferrer">View plan usage <ArrowUpRight size={14} /></a><button disabled={busy} className="secondary" onClick={() => connect("chatgpt")}><RefreshCw size={14} />Reconnect</button><button disabled={busy} className="secondary" onClick={() => connect("chatgpt", true)}><Plus size={14} />Add another account</button>
                {connected.chatgpt && <button disabled={busy} className="secondary account-disconnect" onClick={() => void run(async () => { const result = await api("/providers/chatgpt", { expectedConnections: edit.expectedConnections }, "DELETE"); edit.saved(); if (!result.revoked) setNotice("Disconnected from this workspace. Check ChatGPT Settings to confirm access was revoked."); })}><LogOut size={14} />Disconnect</button>}</div>
            </> : <>
              {provider === "openrouter" && <div className="button-row"><button disabled={busy} className="primary" onClick={() => connect("openrouter")}>Connect account</button><button disabled={busy} className="text-button" onClick={() => connect("openrouter", false, true)}>Use an authorization code</button></div>}
              {provider === "console" ? <ConsoleKeySetup guard={guard} connected={Boolean(connected.console)} run={run} disabled={busy} feedback={feedback} edit={edit} /> : <CredentialForm provider={provider} connected={Boolean(connected[provider])} run={run} disabled={busy} feedback={feedback} edit={edit} />}
              {provider === "dataforseo" && connected.dataforseo && <MeasurementEstimate key={current.dataforseo} run={run} disabled={busy} feedback={feedback} edit={edit} />}
            </>}
          </div>}
        </section>)}</div>
        {variant === "settings" && <p className="connection-privacy"><ShieldCheck size={16} />Credentials stay encrypted on this installation.</p>}
      </>}
      {tab === "Schedules" && <ScheduleControls connected={connected} run={run} initialWebsite={initialWebsite} onChanged={setScheduleChanged} />}
      {tab === "Data & privacy" && <><div className="privacy-pair"><UsagePreference /><WebsiteIconPreference /></div><BackupControls run={run} /><section className="panel"><div className="panel-padding"><h2>Your data stays under your control</h2><p>Projects, answers and drafts are stored on the computer running AsCited. Anyone with workspace access can see them. Credentials are excluded from exports. You can turn usage sharing off anytime. Selected provider calls send the task inputs needed for that operation.</p></div></section></>}
      {tab === "About" && <section className="panel"><div className="about-product"><img src="/logo.svg" width="56" height="56" alt="" /><h2>{identity.name}</h2><span className="badge">Version {version}</span><p>{identity.tagline}</p><p>Free, open source software, with no artificial project limits.</p><small>Maintained by SurfacedBy. Managed services are optional.</small><div className="button-row"><a className="secondary" href="https://github.com/surfacedby/AsCited/releases" target="_blank" rel="noreferrer">Downloads and updates <ArrowUpRight size={14} /></a><a className="secondary" href="https://github.com/surfacedby/AsCited/issues" target="_blank" rel="noreferrer">Report a problem <ArrowUpRight size={14} /></a></div><p className="small">Your projects and connections are kept when you update the app. You can export a backup in Data & privacy.</p></div></section>}
      {access.error && <p role="alert" className="small">Couldn’t check browser access. <button type="button" className="text-button" onClick={access.retry}>Retry access check</button></p>}
      {access.data?.remote && <p className="small"><a href="/logout" onClick={concealWorkspace} target="_blank" rel="noopener noreferrer">Lock this browser</a>. Projects and running tasks stay on the server.</p>}
    </div>
    {discard && <DiscardSettings keep={() => setDiscard(null)} discard={() => {
      setCredentialsChanged(false); setScheduleChanged(false); setDiscard(null); discard();
    }} />}
  </>;
}

export function DiscardSettings({ keep, discard }: { keep: () => void; discard: () => void }) {
  return <Dialog title="Discard unsaved changes?" close={keep}>
    <p>Keep editing to save your settings, or discard your changes to continue.</p>
    <div className="button-row">
      <button className="primary" onClick={keep}>Keep editing</button>
      <button className="secondary" onClick={discard}>Discard changes</button>
    </div>
  </Dialog>;
}

function MeasurementEstimate({ run, disabled, feedback, edit }: { run: Run; disabled: boolean; feedback: ReturnType<typeof useFormFeedback>; edit: ConnectionEdit }) {
  const [estimate, setEstimate] = useState<number | null>(null);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let stopped = false;
    setError(false);
    void api<{ measurementRequestEstimateUsd: number; connectionRevisions: ConnectionRevisions }>("/providers").then(result => {
      if (stopped) return;
      if (result.connectionRevisions.dataforseo !== edit.expectedConnections.dataforseo) setError(true);
      else setEstimate(result.measurementRequestEstimateUsd);
    }).catch(() => { if (!stopped) setError(true); });
    return () => { stopped = true; };
  }, [attempt, edit.expectedConnections.dataforseo]);
  if (error) return <div role="alert">Couldn’t load the saved estimate. <button className="text-button" onClick={() => setAttempt(a => a + 1)}>Try again</button></div>;
  if (estimate === null) return <Loading label="Loading saved estimate" shape="field"/>;
  return <form onSubmit={event => {
    event.preventDefault();
    const amount = Number(new FormData(event.currentTarget).get("estimate"));
    void run(async () => {
      const saved = await api<{ amount: number; connectionRevisions: ConnectionRevisions }>("/settings/measurement-estimate", { amount, expectedConnections: edit.expectedConnections }, "PUT");
      setEstimate(saved.amount);
      edit.saved(saved.connectionRevisions);
    });
  }}>
    <label>Spending estimate per answer (USD)<input name="estimate" {...feedback.field("amount")} defaultValue={estimate || ""} disabled={disabled} type="number" min="0.000001" max="100" step="any" required /></label>
    <p className="small" role="status">{estimate ? "Saved estimate of " + usd(estimate) + " per DataForSEO answer across all websites." : "Use your DataForSEO price per answer. AsCited uses it to check your spending limit."}</p>
    <button className="secondary" disabled={disabled}>Save estimate</button>
  </form>;
}

function ConsoleKeySetup({ connected, guard, ...formProps }: Omit<Parameters<typeof CredentialForm>[0], "provider"> & { guard: (action: () => void) => void }) {
  const [path, setPath] = useState<"existing" | "create" | null>(null);
  if (!connected && !path) return <div className="console-key-guide"><h3>Do you have a SurfacedBy API key?</h3><div className="button-row"><button className="secondary" onClick={() => setPath("existing")}><KeyRound size={15} />I have a key</button><a className="primary" href="https://console.surfacedby.com/keys" target="_blank" rel="noreferrer" onClick={() => setPath("create")}>Create a key <ArrowUpRight size={15} /></a></div></div>;
  return <div className="console-key-guide">{!connected && <><h3>{path === "create" ? "Bring your key back here" : "Connect with your key"}</h3>{path === "create" && <p className="small">Sign in or create an account in SurfacedBy Console, then create an API key. Keep this window open and paste the key below.</p>}</>}<CredentialForm {...formProps} provider="console" connected={connected} />{!connected && <button className="text-button" disabled={formProps.disabled} onClick={() => guard(() => { formProps.feedback.setError(""); setPath(null); })}>Back to key options</button>}</div>;
}
function CredentialForm({ provider, connected, run, disabled, feedback, edit }: { edit: ConnectionEdit; provider: "openrouter" | "dataforseo" | "console" | "deepseek"; connected: boolean; run: Run; disabled: boolean; feedback: ReturnType<typeof useFormFeedback> }) {
  const [busy, setBusy] = useState(false);
  const { expectedConnections } = edit;
  return <form onSubmit={(event) => {
    event.preventDefault();
    const form = event.currentTarget, data = new FormData(form);
    setBusy(true);
    void run(async () => {
      const credentials = provider === "dataforseo" ? { login: data.get("login"), password: data.get("password") } : { key: data.get("key") };
      const result = await api<{ connectionRevisions: ConnectionRevisions }>("/providers", { provider, ...credentials, expectedConnections }, "PUT");
      form.reset();
      edit.saved(result.connectionRevisions);
    }).finally(() => setBusy(false));
  }}>
    {provider === "dataforseo" ? <div className="form-grid"><label>API login<input disabled={busy || disabled} name="login" {...feedback.field("login")} autoComplete="off" required /></label><label>API password<input disabled={busy || disabled} name="password" {...feedback.field("password")} type="password" autoComplete="new-password" required /></label></div> : <label>{provider === "openrouter" ? "Or use an existing API key" : "API key"}<input disabled={busy || disabled} name="key" {...feedback.field("key")} type="password" autoComplete="new-password" required /></label>}
    <div className="button-row"><button className="secondary" disabled={busy || disabled}>{busy ? "Verifying connection..." : "Verify & connect"}</button>{connected && <button className="text-button danger" disabled={busy || disabled} type="button" onClick={() => void run(async () => {
      await api("/providers/" + provider, { expectedConnections }, "DELETE");
      edit.saved();
    })}>Disconnect</button>}</div>
  </form>;
}
