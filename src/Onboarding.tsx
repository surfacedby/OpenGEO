import { Loading } from './ui/Loading';
import { useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Check, Globe, LoaderCircle, ShieldCheck, ScanSearch, X, MessagesSquare, Settings, ChevronDown, Sparkles, Users, Upload, ArchiveRestore } from "lucide-react";
import { ConnectionSettings, DiscardSettings, type ChatGPTProfiles } from "./ConnectionSettings";
import { providerLabels, ProviderIcon, providerOrder } from "./provider-ui";
import { LanguageSelect } from './LanguageSelect';
import { api, RequestError } from "./api";
import { FormFeedback, useFormFeedback } from "./FormFeedback";
import identity from "../brand/identity.json";
import { UsagePreference } from "./UsagePreference";
import { QuestionRows, QuestionSaveButton, type QuestionRow } from "./QuestionRows";
import { promptRows, promptSnapshot, questionProblem, selectedOrigins } from "./prompt-edit";
import { competitorResults, CompetitorReview, suggestionResults, SuggestionReview, suggestionRows } from "./SetupDiscovery";
import { BackupControls } from "./WorkflowControls";
import type { Job, Project, Provider, SetupDraft } from "../server/contracts";
import { completedMeasurement } from '../server/portable-results';

import { Dialog } from "./ui/Dialog";
import { Select } from "./Select";
import { useSuggestionAccess } from "./useConsoleCapabilities";
import { ConnectionConsent } from "./RunActivity";
import { useApiResource } from "./useApiResource";
import type { Runner } from "../server/workflows";
import { useCloseProtection } from "./useCloseProtection";
import { useReviewedConnection } from "./ConnectionReview";

const steps = ["Website", "Questions", "Review"];
function previewAddress(value: string) {
  const text = value.trim();
  try {
    const url = new URL(text.includes("://") ? text : "https://" + text);
    if (url.username || url.password) return "";
    return url.hostname.replace(/^www\./, "").replace(/\.$/, "");
  } catch { return ""; }
}

export function Onboarding({ connected, profiles, refresh, finish, cancel, projects, draft, savedProject, onEditState }: {
  connected: Record<string, boolean>; profiles: ChatGPTProfiles; refresh: () => Promise<void>;
  onEditState: (editing: boolean) => void;
  finish: (project: Project, startVisibility?: boolean, selection?: Provider) => Promise<void>; cancel?: () => void;
  draft?: SetupDraft | null; savedProject?: Project; projects: Project[];
}) {
  const [step, setStep] = useState(savedProject ? Math.max(2, draft?.step ?? 2) : 1);
  const [provider, setProvider] = useState<Provider>(draft?.provider ?? providerOrder.find(key => connected[key]) ?? "chatgpt");
  // Polls can replace these props while the form stays open. Only an explicit
  // choice or the response to this editor's own write advances its review.
  const review = useReviewedConnection(provider);
  const draftRevision = useRef(draft?.revision);
  const [settings, setSettings] = useState(false);
  const [settingsState, setSettingsState] = useState({ dirty: false, busy: false });
  const [confirmSettingsClose, setConfirmSettingsClose] = useState(false);
  function closeSettings() {
    if (busy || settingsState.busy) return;
    if (settingsState.dirty) setConfirmSettingsClose(true);
    else setSettings(false);
  }
  const [pollError, setPollError] = useState(false);
  const [autoSuggest, setAutoSuggest] = useState(true);
  const mutating = useRef(false);
  const [localOnly, setLocalOnly] = useState(draft?.localOnly ?? false), [busy, setBusy] = useState(false),
    [domain, setDomain] = useState(savedProject?.domain ?? ""), [brand, setBrand] = useState(savedProject?.brand ?? ""), [locale, setLocale] = useState(savedProject?.locale ?? "en-US"),
    [rows, setRows] = useState<QuestionRow[]>(() => draft?.questionRows ?? promptRows(savedProject ?? undefined)), [project, setProject] = useState<Project | null>(savedProject ?? null),
    [discoveryId, setDiscoveryId] = useState(draft?.discoveryJobId ?? ""), [discovery, setDiscovery] = useState<Job | null>(null), [readingAudit, setReadingAudit] = useState<Job | null>(null),
    [checkId, setCheckId] = useState(draft?.checkJobId ?? ""), [check, setCheck] = useState<Job | null>(null),
    [budget, setBudget] = useState(""), [selectedCompetitors, setSelectedCompetitors] = useState<string[]>(savedProject?.competitors ?? []);
  // A saved empty list can be deliberate. Offer the suggestions again without undoing deletions on reload.
  const appliedDiscovery = useRef(draft?.questionRows ? draft.discoveryJobId : undefined);
  const [backgroundCrawl, setBackgroundCrawl] = useState(draft?.backgroundCrawl ?? true);
  function editQuestions(next: QuestionRow[]) {
    // Clearing a list while discovery is running is a choice, too. Leave the
    // incoming suggestions for review even when no manual text remains.
    if (discoveryId) appliedDiscovery.current = discoveryId;
    setRows(next);
  }
  const suggestionRequest = useRef<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const feedback = useFormFeedback(), { setError } = feedback;
  const [restoring, setRestoring] = useState(false);
  const [usageReady, setUsageReady] = useState(false);
  useEffect(() => { if (step !== 1 || restoring) heading.current?.focus(); }, [step, restoring]);
  const prompts = rows.filter(row => row.selected).map(row => row.text.trim());
  const connectionReady = connected[provider];
  useEffect(() => {
    // A first connection added through App settings should be available as soon as the site is saved.
    if (step === 1 && !settings && !connectionReady) {
      const first = providerOrder.find(key => connected[key]);
      if (first && first !== provider) { setAutoSuggest(false); setProvider(first); }
    }
  }, [step, settings, connected, connectionReady, provider]);
  useEffect(() => {
    if (!discoveryId && !checkId) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      let active = false;
      try {
        if (discoveryId) {
          const job = await api<Job>("/jobs/" + discoveryId);
          // Suggestions wait behind the website audit they read; its progress is what is happening meanwhile.
          const audit = job.status === "queued" && job.auditJobId ? await api<Job>("/jobs/" + job.auditJobId) : null;
          if (!stopped) {
            active = ["queued","running","paused"].includes(job.status);
            setDiscovery(job);
            setReadingAudit(audit && ["queued", "running"].includes(audit.status) ? audit : null);
            if (job.status === "completed" && appliedDiscovery.current !== job.id) {
              appliedDiscovery.current = job.id;
              const suggestions = suggestionResults(job);
              if (suggestions?.questions.length) setRows(current => current.length ? current : suggestionRows(suggestions.questions));
            }
          }
        }
        if (checkId) { const job = await api<Job>("/jobs/" + checkId); if (!stopped) { setCheck(job); active ||= ["queued","running","paused"].includes(job.status); } }
        if (!stopped) setPollError(false);
      } catch { active = true; if (!stopped) setPollError(true); }
      if (!stopped && active) timer = setTimeout(poll, 1500);
    };
    void poll();
    return () => { stopped = true; clearTimeout(timer); };
  }, [discoveryId, checkId]);
  const draftSave = useRef(Promise.resolve());
  const rowRevision = useRef(0);
  const [storedRows, setStoredRows] = useState(rows);
  const [storedProvider, setStoredProvider] = useState(provider);
  const pendingDraft = step === 2 && (rows !== storedRows || provider !== storedProvider);
  const competitors = competitorResults(check);
  const changedCompetitors = !!competitors && JSON.stringify(selectedCompetitors) !== JSON.stringify(project?.competitors);
  const editing = pendingDraft || changedCompetitors || settingsState.dirty || settingsState.busy;
  useCloseProtection(editing);
  useEffect(() => { onEditState(editing || busy); }, [editing, busy, onEditState]);
  useEffect(() => () => onEditState(false), [onEditState]);
  useEffect(() => {
    if (!pendingDraft || !project || busy) return;
    const revision = ++rowRevision.current;
    const timer = setTimeout(() => {
      draftSave.current = draftSave.current.catch(() => {}).then(async () => {
        if (revision !== rowRevision.current) return;
        await saveDraft(makeDraft(2));
        if (revision === rowRevision.current) { setStoredRows(rows); setStoredProvider(provider); }
      });
      void draftSave.current.catch(setError);
    }, 350);
    return () => { clearTimeout(timer); rowRevision.current++; };
  }, [pendingDraft, rows, step, project?.id, discoveryId, checkId, provider, localOnly, busy]);
  function makeDraft(next: number): SetupDraft {
    return { step: next, provider, localOnly, backgroundCrawl, ...(project ? { projectId: project.id } : {}), ...(discoveryId ? { discoveryJobId: discoveryId } : {}), ...(checkId ? { checkJobId: checkId } : {}), questionRows: rows };
  }
  async function saveDraft(value: SetupDraft) {
    if (!project) throw new Error("Save your website before editing questions.");
    const saved = await api<{ revision: string }>("/onboarding/draft", { ...value, revision: draftRevision.current, expectedPrompts: promptSnapshot(project) }, "PUT");
    draftRevision.current = saved.revision;
  }
  async function run(action: () => Promise<unknown>) {
    if (mutating.current) return;
    mutating.current = true;
    setBusy(true); setError("");
    try { await action(); await refresh(); }
    catch (failure) { setError(failure); }
    finally { mutating.current = false; setBusy(false); }
  }
  const host = previewAddress(domain);
  const suggestedBrand = host.split(".")[0].replaceAll("-", " ").replace(/\b\w/g, letter => letter.toUpperCase());
  const duplicate = projects.find(site => host && site.domain.replace(/\.$/, "") === host && site.id !== draft?.projectId);
  const archive = useApiResource<Pick<Project, "id" | "domain" | "brand">[]>(step === 1 ? "/projects/archived" : null, projects.map(site => site.id).join());
  const archived = !duplicate && archive.data?.find(site => host && site.domain.replace(/\.$/, "") === host);
  async function clearDraft() {
    if (!draftRevision.current) return;
    await api("/onboarding/draft", { clear: true, revision: draftRevision.current }, "PUT");
    draftRevision.current = undefined;
  }
  async function restoreWebsite(id: string) {
    await clearDraft();
    const saved = await api<Project>("/projects/" + id + "/restore", {});
    await finish(saved);
  }
  const suggestionProvider = provider === "dataforseo" || provider === "deepseek"
    ? connected.openrouter ? "openrouter" : connected.chatgpt ? "chatgpt" : connected.console ? "console" : "openrouter"
    : provider;
  const account = profiles.profiles.find(profile => profile.id === profiles.active)?.email;
  const secondary = useReviewedConnection(suggestionProvider !== provider ? suggestionProvider : undefined);
  const suggestionReview = suggestionProvider === provider ? review : secondary;
  const discovering = Boolean(discoveryId && (!discovery || ["queued","running","paused"].includes(discovery.status)));
  const access = useSuggestionAccess(suggestionProvider, step === 2 && !settings && connected[suggestionProvider] && !suggestionReview.changed);
  useEffect(() => { setBudget(""); }, [suggestionProvider, suggestionReview.changed]);
  const issue = questionProblem(rows);
  async function saveWebsite() {
    if (archived) return restoreWebsite(archived.id);
    if (duplicate) {
      await clearDraft();
      await finish(duplicate);
      return;
    }
    const result = await api<{ project: Project; draft: SetupDraft }>("/onboarding/website", {
      project: { domain: domain.trim(), brand: brand.trim() || suggestedBrand, locale },
      draft: { step: 2, provider, localOnly: false, revision: draftRevision.current },
    });
    const saved = result.project;
    draftRevision.current = result.draft.revision;
    setDomain(saved.domain); setBrand(saved.brand); setLocale(saved.locale);
    setSelectedCompetitors(saved.competitors);
    setProject(saved); setProvider(result.draft.provider); setLocalOnly(result.draft.localOnly);
    setBackgroundCrawl(result.draft.backgroundCrawl ?? true);
    const savedRows = result.draft.questionRows ?? promptRows(saved);
    setRows(savedRows); setStoredRows(savedRows); setStoredProvider(result.draft.provider);
    setStep(Math.max(2, result.draft.step));
    setDiscoveryId(result.draft.discoveryJobId ?? ""); setCheckId(result.draft.checkJobId ?? "");
    if (autoSuggest && provider === "chatgpt" && connected.chatgpt && !review.changed && !saved.prompts.length && !result.draft.discoveryJobId && !result.draft.questionRows) {
      await suggestQuestions(saved);
    }
  }
  async function suggestQuestions(target: Project) {
    await drainAutosave();
    const ai = suggestionProvider;
    suggestionRequest.current ??= crypto.randomUUID();
    const job = await api<Job & { draftRevision: string }>("/onboarding/questions", {
      projectId: target.id, provider: ai, maxCostUsd: ai === "chatgpt" ? 0 : Number(budget), requestId: suggestionRequest.current,
      revision: draftRevision.current, expectedConnections: suggestionReview.expectedConnections,
    });
    draftRevision.current = job.draftRevision;
    suggestionRequest.current = null;
    setDiscoveryId(job.id); setDiscovery(job);
  }
  const suggestions = suggestionResults(discovery);
  async function drainAutosave() {
    rowRevision.current++;
    await draftSave.current.catch(() => {});
  }
  async function saveBeforeSignIn() {
    if (step !== 2 || !project) return;
    await drainAutosave();
    await saveDraft(makeDraft(2));
    setStoredRows(rows); setStoredProvider(provider);
  }
  async function saveQuestions(onlyLocal: boolean, later = false) {
    if (!project || issue) return;
    await drainAutosave();
    const { id, createdAt, ...input } = project;
    const { project: saved, draft: next } = await api<{ project: Project; draft: SetupDraft }>("/onboarding/website", {
      project: { ...input, prompts, promptOrigins: selectedOrigins(rows) },
      expectedPrompts: promptSnapshot(project),
      draft: { ...makeDraft(later ? 2 : 3), revision: draftRevision.current, localOnly: onlyLocal, checkJobId: undefined },
    });
    draftRevision.current = next.revision;
    setProject(saved);
    setSelectedCompetitors(saved.competitors);
    setStoredRows(rows); setStoredProvider(provider);
    if (later) { await complete(saved, true); return; }
    setLocalOnly(onlyLocal); setStep(3);
  }
  async function backToQuestions() {
    await saveDraft({ ...makeDraft(2), localOnly: false });
    setLocalOnly(false); setStep(2);
  }
  async function changeCrawl(enabled: boolean) {
    setBackgroundCrawl(enabled);
    try { await saveDraft({ ...makeDraft(3), backgroundCrawl: enabled }); }
    catch (error) { setBackgroundCrawl(backgroundCrawl); throw error; }
  }
  async function complete(saved: Project, finishLater: boolean) {
    const measurementOnly = (provider === "dataforseo" || provider === "openrouter") && !(connected.dataforseo && connected.openrouter);
    const { project: completed } = await api<{ project: Project }>("/onboarding/start", {
      step: 3, projectId: saved.id, revision: draftRevision.current, expectedPrompts: promptSnapshot(saved),
      localOnly, provider, backgroundCrawl: !finishLater && backgroundCrawl, measurementOnly, finishLater,
      ...(changedCompetitors && {
        competitorSelection: { expected: saved.competitors, selected: selectedCompetitors },
      }),
    });
    onEditState(false);
    await finish(completed, !finishLater && !localOnly && provider !== "chatgpt", provider);
  }
  async function start() {
    if (!project || !usageReady) return;
    if (!localOnly && provider === "chatgpt" && !checkId) {
      try {
        const job = await api<Job & { draftRevision: string }>("/onboarding/check", {
          projectId: project.id, expectedPrompts: promptSnapshot(project), revision: draftRevision.current,
          expectedConnections: review.expectedConnections,
        });
        draftRevision.current = job.draftRevision;
        setCheckId(job.id); setCheck(job);
      } catch (failure) {
        if (failure instanceof RequestError) throw failure;
        // Read the durable receipt after a dropped reply. Never send a second
        // provider request or overwrite another window's active job.
        const { draft: saved } = await api<{ draft: SetupDraft | null }>("/onboarding");
        if (saved?.projectId !== project.id || !saved.checkJobId) throw failure;
        draftRevision.current = saved.revision;
        setBackgroundCrawl(saved.backgroundCrawl ?? true);
        setCheckId(saved.checkJobId);
      }
      return;
    }
    await complete(project, Boolean(checkId && !connectionReady));
  }
  const back = () => { setError(""); setRestoring(false); };
  function setupIntro() {
    if (restoring) return "Pick up where you left off without running your saved checks again.";
    if (step === 1) return "See which brands AI recommends when people ask about what you offer.";
    if (step === 2) {
      if (provider !== "chatgpt") return "Choose what to ask. You can edit any suggestion or add your own questions.";
      if (!connectionReady) return "Connect ChatGPT to get questions based on your website and find competitors in your first check. You can also write your own questions now.";
      return "Start with questions from your website or add your own. Your first check will also look for competitors in the answers.";
    }
    if (competitors) return competitors.sites.length ? "Open the dashboard to save your choices and read the full answers." : "Open the dashboard to read the full answers.";
    if (checkId) return "Follow progress or open the dashboard to see saved answers.";
    if (localOnly) return "Check public pages for problems that could keep AI from finding your content.";
    return provider === "chatgpt" ? "Compare brands in the answers and get recommendations for your website." : "You’ll confirm the engine and spending limit before any paid check starts.";
  }
  return <div className={"setup-shell" + (step !== 3 ? " setup-welcome" : "")}>
    <header className="setup-header">
      <div className="brand"><img src="/logo.svg" width="30" height="30" alt="" /><span>{identity.name}</span></div>
      <div className="button-row">
        {step === 1 && <button className="text-button" disabled={busy} onClick={() => setSettings(true)}><Settings size={16} />App settings</button>}
        {project && !checkId && <QuestionSaveButton rows={rows} className="text-button" disabled={busy || !usageReady || !!issue} onSave={() => void run(() => step === 2 ? saveQuestions(true, true) : complete(project, true))}>Finish later</QuestionSaveButton>}
        {cancel && !project && <button className="icon-button" aria-label="Cancel website setup" disabled={busy} onClick={() => void run(async () => {
          await clearDraft();
          cancel();
        })}><X size={20} /></button>}
      </div>
    </header>
    <main className="setup-main" id="main-content">
      {step > 1 && <ol className="setup-progress" aria-label="Setup progress">{steps.map((label, index) => (
        <li key={label} className={index + 1 === step ? "current" : index + 1 < step ? "complete" : ""} aria-current={index + 1 === step ? "step" : undefined}>
          <span>{index + 1 < step ? <Check size={14} /> : index + 1}</span><strong>{label}</strong>
        </li>))}</ol>}
      <section className="setup-body" aria-busy={busy}>
        <div className="setup-heading">
          {project && <p className="setup-site"><Check size={16} />{project.domain} saved</p>}
          <h1 ref={heading} tabIndex={-1}>{restoring ? "Restore your workspace" : step === 1 ? "Add your website" : step === 2 ? "What do buyers ask?" : check && completedMeasurement(check) ? "Your first answers are ready" : checkId ? check && !["queued","running"].includes(check.status) ? "Review your first check" : "Your first check is underway" : localOnly ? "Check your website" : "Review your first check"}</h1>
          <p>{setupIntro()}</p>
        </div>
        <FormFeedback feedback={feedback} />
        {!restoring && !localOnly && !checkId && connectionReady && review.notice}
        {step === 2 && !discovering && connected[suggestionProvider] && secondary.notice}
        {pollError && <p className="inline-error" role="status">We lost the connection. Retrying automatically. Your check may still be running.</p>}
        {restoring && <><BackupControls run={run} restoreOnly onImported={finish} /><div className="setup-actions"><button className="secondary" disabled={busy} onClick={back}><ArrowLeft size={15} />Back to setup</button></div></>}
        {step === 1 && !restoring && <form onSubmit={(event) => { event.preventDefault(); void run(saveWebsite); }}>
          <label htmlFor="setup-website">Website</label>
          <div className="setup-address">
            <Globe size={19} />
            <input id="setup-website" name="domain" {...feedback.field("domain")} value={domain} onChange={(event) => setDomain(event.target.value)} placeholder="example.com" required autoFocus autoCapitalize="none" autoCorrect="off" spellCheck={false} inputMode="url" disabled={busy} />
          </div>
          {archived ? <p className="small" role="status">{archived.brand} is archived. Restore it to open your saved work.</p> : duplicate ? <p className="small" role="status">{duplicate.domain} is already saved as {duplicate.brand}.</p> : <>
            <details className="setup-details">
              <summary><ChevronDown size={15} />Brand name and language</summary>
              <label htmlFor="setup-brand">Brand name<input id="setup-brand" name="brand" {...feedback.field("brand")} value={brand} onChange={(event) => setBrand(event.target.value)} placeholder={suggestedBrand || "Your brand"} maxLength={100} disabled={busy} /></label>
              <label>Answer language and region<LanguageSelect label="Answer language and region" {...feedback.field("locale")} value={locale} onChange={setLocale} /></label>
            </details>
            {connected.chatgpt && provider === "chatgpt" && !review.changed && <label className="checkbox-field"><input type="checkbox" checked={autoSuggest} disabled={busy} onChange={event => setAutoSuggest(event.target.checked)} />Use my ChatGPT plan to suggest questions from public pages</label>}
          </>}
          <button className="primary setup-save" disabled={busy || !domain.trim()}>{busy ? "Saving…" : archived ? "Restore website" : duplicate ? "Open existing website" : "Save website"}<ArrowRight size={17} /></button>
          <p className="setup-privacy"><ShieldCheck size={16} />No payment or AI account required.</p>
          {archive.error ? <p role="alert">Couldn’t load archived websites. <button className="text-button" type="button" onClick={archive.retry}>Try again</button></p>
            : !!archive.data?.length && !domain.trim() && <details className="setup-details archived-sites">
              <summary><ChevronDown size={15} />Archived websites ({archive.data.length})</summary>
              {archive.data.map(site => <div key={site.id}><span><strong>{site.brand}</strong><small>{site.domain}</small></span>
                <button type="button" className="secondary" aria-label={"Restore " + site.domain} disabled={busy} onClick={() => void run(() => restoreWebsite(site.id))}><ArchiveRestore size={15} />Restore</button></div>)}
            </details>}
          <button type="button" className="text-button setup-restore" disabled={busy} onClick={() => { setError(""); setRestoring(true); }}><Upload size={16} />Restore saved work</button>
        </form>}
        {step === 2 && project && <>
          <div className="setup-connection">
            <label>Answer connection<Select label="Answer connection" disabled={busy || discovering} value={provider} options={providerOrder.map(value => ({
              value, label: providerLabels[value], icon: <ProviderIcon provider={value} size={18} />, detail: connected[value] ? "Connected" : "Connect to use",
            }))} searchable={false} onChange={value => { setProvider(value as Provider); setBudget(""); suggestionRequest.current = null; }} /></label>
            <button type="button" className={connectionReady ? "secondary" : "primary"} onClick={() => setSettings(true)} disabled={busy}><Settings size={16} />{connectionReady ? "Manage" : "Connect " + providerLabels[provider]}</button>
          </div>
          {!connectionReady && <p className="small">Choose <strong>Finish later</strong> to save only the checked questions without starting a check. Website health works without an AI account.</p>}
          {connectionReady && suggestionProvider !== provider && !connected[suggestionProvider] && <p className="small">{providerLabels[provider]} can answer your questions. For suggestions, connect ChatGPT or OpenRouter first.</p>}
          {discovery && !suggestions && discovery.status !== "paused" && <div className="question-discovery" role="status">
            {discovering ? <LoaderCircle className="loading-spin" size={21} /> : <Sparkles size={21} />}
            <div>
              <strong>{readingAudit ? "Reading your website before suggesting questions" : discovery.progress}</strong>
              <p>{readingAudit ? (readingAudit.status === "running" ? readingAudit.progress : "Starting with your home page and sitemap") : discovering ? "Finding relevant customer questions from your pages." : "You can add questions yourself or try again."}</p>
            </div>
            {discovering && <button type="button" className="secondary" disabled={busy} onClick={() => void run(() => api("/jobs/" + discovery.id + "/cancel", {}))}>Stop</button>}
          </div>}
          {discovery?.status === "paused" && !settings && <SuggestionApproval
            key={discovery.id + ":" + discovery.error} job={discovery} busy={busy} run={run} onResume={setDiscovery} />}
          {suggestions && <SuggestionReview key={discoveryId} result={suggestions} rows={rows} onChange={editQuestions} busy={busy} />}
          {!discovering && <div className="question-tools">
            {access.allowed && <>
              {suggestionProvider !== "chatgpt" && <label>Maximum for suggestions (USD)<input type="number" min={access.minimum} step={access.minimum} max="100" value={budget} onChange={event => setBudget(event.target.value)} /></label>}
              <button type="button" className={suggestions && suggestionProvider === "chatgpt" ? "text-button" : rows.length || discovery ? "secondary" : "primary"} disabled={busy || suggestionProvider !== "chatgpt" && !(Number(budget) >= access.minimum && Number(budget) <= 100)} onClick={() => void run(() => suggestQuestions(project))}><Sparkles size={15} />{discovery ? "Refresh suggestions" : "Suggest questions"} with {providerLabels[suggestionProvider]}</button>
            </>}
            {suggestionProvider === "console" && connected.console && !suggestionReview.changed && !access.allowed && <p className="small" role="status">{access.message} {access.retry && <button type="button" className="text-button" onClick={access.retry}>Try again</button>}</p>}
          </div>}
          <QuestionRows rows={rows} onChange={editQuestions} disabled={busy} feedback={feedback} />
          {issue && <p className="small" role="status">{issue}</p>}
          {connectionReady && !prompts.length && !issue && !discovering && <p className="small">Select at least one question to review your visibility check.</p>}
        </>}
        {step === 3 && project && !checkId && <>
          <dl className="setup-summary">
            <div><dt><Globe size={16} />Website</dt><dd>{project.domain}<small>{project.brand} · {project.locale}</small></dd></div>
            <div><dt><ProviderIcon provider={localOnly ? "local" : provider} size={16} />Connection</dt><dd>{localOnly ? "Website health only" : providerLabels[provider]}<small>{localOnly ? "No provider charge" : provider === "chatgpt" ? account || "Uses your ChatGPT plan" : "Review pricing next"}</small></dd></div>
            {!localOnly && <div><dt><MessagesSquare size={16} />Questions</dt><dd>
              <details className="setup-details"><summary><ChevronDown size={15} />{project.prompts.length} selected</summary><ol>{project.prompts.map(text => <li key={text}>{text}</li>)}</ol></details>
            </dd></div>}
            {!localOnly && provider === "chatgpt" && <div><dt><Users size={16} />Competitors</dt>
              <dd><span>Found automatically</span><small>We’ll show you the brands ChatGPT recommends. You choose which websites to follow.</small></dd>
            </div>}
          </dl>
          {!localOnly && !connectionReady && <button className="secondary" disabled={busy} onClick={() => setSettings(true)}>Reconnect {providerLabels[provider]}</button>}
        </>}
          {check && <section className="setup-check-status" aria-live="polite">
            {competitors ? <>
              <CompetitorReview results={competitors} selected={selectedCompetitors} onChange={setSelectedCompetitors} busy={busy} />
              {check.status !== 'completed' && <p>{check.progress} You can continue on the dashboard.</p>}
            </> : <>
              <h2>{['queued', 'running'].includes(check.status) ? <LoaderCircle className="loading-spin" size={19} /> : <Users size={19} />}{check.progress}</h2>
              <p>{['queued', 'running'].includes(check.status) ? 'Your answers and citations are saved as they arrive.' : 'Saved answers are kept. Open your dashboard to review or resume this check.'}</p>
              {['queued', 'running'].includes(check.status) && <button className="secondary" disabled={busy} onClick={() => void run(() => api('/jobs/' + check.id + '/cancel', {}))}>Stop check</button>}
            </>}
          </section>}
        {step === 3 && !checkId && <>
          <label className="checkbox-field"><input type="checkbox" checked={backgroundCrawl} disabled={busy} onChange={event => { const next = event.target.checked; void run(() => changeCrawl(next)); }} />Check up to 10,000 public pages in the background</label>
          <p className="form-note">{backgroundCrawl ? "Runs while AsCited is open and uses your internet connection. Stop it in Pages. No AI charges." : localOnly ? "This check will cover up to 100 pages." : "No separate background crawl will start."}</p>
        </>}
        {step > 1 && <UsagePreference compact onReadyChange={setUsageReady} />}
        {step > 1 && <div className="setup-actions">
          {step === 2 ? <>
            <button className="secondary" disabled={busy || !!issue} onClick={() => void run(() => saveQuestions(true))}><ScanSearch size={16} />Review website health</button>
            {connectionReady && <button className="primary" disabled={busy || review.changed || !prompts.length || !!issue} onClick={() => void run(() => saveQuestions(false))}>Review check<ArrowRight size={16} /></button>}
          </> : <>
            {!checkId && <button className="secondary" disabled={busy} onClick={() => void run(backToQuestions)}><ArrowLeft size={15} />Back to questions</button>}
            <QuestionSaveButton rows={checkId ? [] : rows} className="primary" disabled={busy || !usageReady || (!checkId && !localOnly && (!connectionReady || review.changed))} onSave={() => void run(start)}>
              {busy ? <LoaderCircle className="loading-spin" size={16} /> : <ArrowRight size={16} />}
              {busy ? "Saving…" : checkId ? "Open dashboard" : !localOnly && provider === "chatgpt" ? "Check my questions" : localOnly ? "Check website health" : "Review visibility check"}
            </QuestionSaveButton>
          </>}
        </div>}
      </section>
    </main>
    {settings && <Dialog title={step === 2 ? "Answer connections" : "App settings"} close={closeSettings} variant="drawer" dismissible={!busy && !settingsState.busy}>
      <ConnectionSettings connected={connected} profiles={profiles} run={run} variant={step === 2 ? "onboarding" : "settings"} provider={provider} beforeConnect={saveBeforeSignIn} onEditState={setSettingsState} />
      {step === 2 && <button className="primary" disabled={busy || settingsState.busy} onClick={closeSettings}>Back to questions<ArrowRight size={16} /></button>}
      {confirmSettingsClose && <DiscardSettings keep={() => setConfirmSettingsClose(false)} discard={() => { setConfirmSettingsClose(false); setSettings(false); }} />}
    </Dialog>}
  </div>;
}

/** Re-read the saved provider and spending terms when returning from connection settings. */
function SuggestionApproval({ job, busy, run, onResume }: {
  job: Job; busy: boolean; run: (action: () => Promise<unknown>) => Promise<void>; onResume: (job: Job) => void;
}) {
  const preview = useApiResource<ReturnType<Runner["resumePreview"]>>("/jobs/" + job.id + "/resume-preview", "");
  const review = preview.loading || preview.error ? null : preview.data;
  const [budget, setBudget] = useState("");
  const needsBudget = review?.reason === "budget";
  const disabled = busy || !review || !!review.blockedReason || review.connectionChange === null ||
    (needsBudget && !(Number(budget) > review.maxCostUsd && Number(budget) >= review.spentUsd && Number(budget) <= 100));
  return <form className="suggestion-approval" aria-label="Review question suggestions" onSubmit={event => {
    event.preventDefault();
    if (disabled || !review) return;
    const data = new FormData(event.currentTarget);
    void run(async () => {
      try {
        onResume(await api<Job>("/jobs/" + job.id + "/resume", {
          reviewed: review.reason === "approval" || data.has("reviewed") || data.has("confirmedConnection"),
          ...(data.has("confirmedConnection") && { confirmedConnection: data.get("confirmedConnection") }),
          ...(needsBudget && { maxCostUsd: Number(budget) }),
        }));
      } catch (error) {
        preview.retry();
        throw error;
      }
    });
  }}>
    <div className="suggestion-approval-heading"><Sparkles size={19} /><h2>{job.error === "approval" ? "Review your price" : job.error === "budget" ? "Choose your spending limit" : "Suggestions paused"}</h2></div>
    <p>{job.progress}</p>
    {preview.loading && <Loading label="Checking the saved request"/>}
    {preview.error && <p role="alert">{preview.error} <button type="button" className="text-button" onClick={preview.retry}>Try again</button></p>}
    {review?.blockedReason ? <p role="status">{review.blockedReason}</p> : review && <>
      {review.reason === "approval" && <small>Up to ${review.maxCostUsd.toFixed(2)} will be held from your balance. You only pay for completed work.</small>}
      {needsBudget && <label>New total limit (USD)<input type="number" min={Math.max(review.maxCostUsd, review.spentUsd)} step="any" max="100" value={budget} required onChange={event => setBudget(event.target.value)} /><small>Increase the ${review.maxCostUsd.toFixed(2)} limit to continue. The total includes ${review.spentUsd.toFixed(3)} already committed.</small></label>}
      {review.uncertainRequests > 0 && <label className="checkbox-field"><input type="checkbox" required name="reviewed" />I reviewed provider activity and approve retrying uncertain requests.</label>}
      <ConnectionConsent review={review} />
    </>}
    <div className="button-row">
      <button className="primary" disabled={disabled}>{job.error === "approval" ? "Approve and suggest questions" : job.error === "budget" ? "Update limit" : "Resume suggestions"}<ArrowRight size={15} /></button>
      <button type="button" className="secondary" disabled={busy} onClick={() => void run(() => api("/jobs/" + job.id + "/cancel", {}))}>Cancel suggestions</button>
    </div>
  </form>;
}
