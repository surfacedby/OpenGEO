import { Loading } from './ui/Loading';
import { useReviewedConnection, useConnectionRevisions } from "./ConnectionReview";
import { useEffect, useRef, useState } from "react";
import { api, download } from "./api";
import { Select } from "./Select";
import { useCloseProtection } from './useCloseProtection';
import { useConsoleCapabilities } from './useConsoleCapabilities';
import { useApiResource } from './useApiResource';
import { FormFeedback, useFormFeedback } from "./FormFeedback";
import { ProviderIcon, providerOptions, providerLabels } from "./provider-ui";
import { AnswerCard } from "./DataPresentation";
import { SiteIcon } from "./SiteIcon";
import { Disclosure } from "./ui/Primitives";
import { targetDomain } from "./finding-groups";
import { CalendarClock, Check, Plus, Trash2, Upload, Download } from "lucide-react";
import identity from "../brand/identity.json";
import { usd, shortDate } from "./format";
import { markdownHtml, htmlDocument } from "../server/markdown";
import type { Model, Project, Provider } from "../server/contracts";
import type { PageEvidence, ManagedSourceEvidence } from "../server/contracts";
import type { PublicObservation as Observation, publicSchedule } from '../server/public-results';

export function FindingEvidence({ projectId, findingId }: { projectId: string; findingId: string }) {
  return <FindingEvidenceContent key={projectId + ":" + findingId} projectId={projectId} findingId={findingId} />;
}

function FindingEvidenceContent({ projectId, findingId }: { projectId: string; findingId: string }) {
  const [evidence, setEvidence] = useState<{ pages: PageEvidence[]; sources: ManagedSourceEvidence[]; observations: Observation[]; missing: number } | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const pending = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  async function loadEvidence() {
    if (pending.current || evidence) return;
    pending.current = true;
    setLoading(true);
    setError("");
    try {
      const result = await api<NonNullable<typeof evidence>>("/projects/" + projectId + "/findings/" + findingId + "/evidence");
      if (mounted.current) setEvidence(result);
    } catch (cause) {
      if (mounted.current) setError(cause instanceof Error ? cause.message : "Supporting evidence could not be loaded.");
    } finally {
      pending.current = false;
      if (mounted.current) setLoading(false);
    }
  }
  return <Disclosure label="Supporting evidence" onOpenChange={open => { if (open && !error) void loadEvidence(); }}>
    {loading && <Loading label="Loading supporting pages and answers…"/>}
    {error && <div><p role="alert">{error}</p><button className="secondary" onClick={() => void loadEvidence()}>Try again</button></div>}
    {evidence && <>
      {evidence.pages.map((page) => <article key={page.id}>
        <h3><a className="evidence-source-link" href={page.url} target="_blank" rel="noreferrer"><SiteIcon projectId={projectId} domain={targetDomain(page.url)!} size={24} /><span>{page.title || page.url}</span></a></h3>
        <p className="small">Inspected {shortDate(page.fetchedAt)}{page.status >= 400 ? " / Page unavailable" : ""}</p>
        <p className="answer-text">{page.text}</p>
      </article>)}
      {evidence.sources.map(source => <article key={source.id}>
        <h3><a className="evidence-source-link" href={source.url} target="_blank" rel="noreferrer"><SiteIcon projectId={projectId} domain={targetDomain(source.url)!} size={24} /><span>{source.title || source.url}</span></a></h3>
        <p className="small">Read by SurfacedBy {shortDate(source.fetchedAt)} / Page excerpt</p>
        <p className="answer-text">{source.text}</p>
      </article>)}
      {evidence.observations.map((answer) => <AnswerCard observation={answer} key={answer.id} />)}
      {evidence.missing > 0 && <p>{evidence.missing} supporting records are unavailable on this installation.</p>}
      {!evidence.pages.length && !evidence.sources.length && !evidence.observations.length && !evidence.missing && <p>This domain-level interpretation has no linked answer records. Review its evidence period and explanation.</p>}
    </>}
  </Disclosure>;
}

export function BackupControls({
  run, restoreOnly = false, onImported,
}: {
  run: (f: () => Promise<unknown>) => Promise<void>;
  restoreOnly?: boolean;
  onImported?: (project: Project) => Promise<void>;
}) {
  const [pending, setPending] = useState<{
      body: unknown;
      backup: boolean;
      summary: any[];
    } | null>(null),
    [message, setMessage] = useState("");
  return (
    <section className="panel">
      <div className="panel-heading">
        <h2>{restoreOnly ? "Open saved work" : "Backup and restore"}</h2>
      </div>
      <div className="panel-padding">
        <p>
          {restoreOnly ? "Choose an exported project or backup. Your evidence and drafts stay together; connect providers when you need a new check." : "Save your projects, evidence, improvements and drafts. Provider credentials stay on this installation and are excluded."}
        </p>
        <div className="button-row">
          {!restoreOnly && <button
            className="secondary"
            onClick={() =>
              void run(async () =>
                download(
                  "ascited-backup.json",
                  JSON.stringify(await api("/backup"), null, 2),
                  "application/json",
                ),
              )
            }
          >
            <Download size={16} />Download backup
          </button>}
          <label className="secondary file-upload">
            <Upload size={16} />Choose a backup or project
            <input
              className="visually-hidden"
              aria-label="Import backup or project"
              type="file"
              accept=".json,application/json"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                setPending(null);
                setMessage("");
                void run(async () => {
                  if (file.size > 20_000_000)
                    throw new Error(
                      "This file exceeds the 20 MB import limit.",
                    );
                  const contents = await file.text();
                  let body: unknown;
                  try { body = JSON.parse(contents); }
                  catch { throw new Error("This file is not valid JSON. Choose an exported project or backup."); }
                  const backup = !!body && typeof body === "object" && "format" in body && body.format === "opengeo-backup";
                  const result = await api(
                    backup ? "/backup/preview" : "/import/preview",
                    body,
                  );
                  setPending({
                    body,
                    backup,
                    summary: backup ? result : [result],
                  });
                });
                e.target.value = "";
              }}
            />
          </label>
        </div>
        {pending && (
          <div className="import-preview">
            <h3>Review the import</h3>
            {pending.summary.map((s, i) => (
              <p key={i}>
                <strong>{s.domain}</strong>: {s.pages} pages, {s.observations}{" "}
                observations, {s.drafts} drafts.{" "}
                {s.existing.length
                  ? "An existing website will be preserved. "
                  : ""}
                Imported work becomes an independent local project.
              </p>
            ))}
            <p>
              Historical evidence keeps its original collection time and
              provider. Past jobs will not run again.
            </p>
            <div className="button-row">
              <button
                className="primary"
                onClick={() =>
                  void run(async () => {
                    const result = await api<{ project: Project; replayed: boolean } | { project: Project; replayed: boolean }[]>(
                      pending.backup ? "/backup/restore" : "/import",
                      pending.body,
                    );
                    const imported = Array.isArray(result) ? result[0]?.project : result.project;
                    setPending(null);
                    setMessage(
                      imported ? "Your work has been imported. Select the website in the sidebar." : "This backup has no projects. Choose another file to restore.",
                    );
                    if (imported && onImported) await onImported(imported);
                  })
                }
              >
                Import reviewed work
              </button>
              <button className="secondary" onClick={() => setPending(null)}>Cancel</button>
            </div>
          </div>
        )}
        {message && <p role="status">{message}</p>}
      </div>
    </section>
  );
}

export function ContentEditor({
  content,
  projectId,
  run,
  revise,
  onDraftChange,
}: {
  content: any;
  projectId: string;
  run: (f: () => Promise<unknown>) => Promise<void>;
  revise: () => void;
  onDraftChange: (edit: { markdown: string; baseMarkdown: string; recoverySession: string } | null) => void;
}) {
  const [markdown, setMarkdown] = useState<string>(content.markdown),
    [saved, setSaved] = useState<string>(content.markdown), [editing, setEditing] = useState(false), [error, setError] = useState(""),
    [recovery, setRecovery] = useState<{ baseMarkdown: string; markdown: string; updatedAt: string } | null>(null),
    [protection, setProtection] = useState<"opening" | "unavailable" | "saving" | "protected" | "failed" | "">("opening"), [justSaved, setJustSaved] = useState(false);
  const session = useRef(""), sequence = useRef(0), mounted = useRef(true);
  const path = "/projects/" + projectId + "/content/" + content.id;
  const [preview, setPreview] = useState<string | null>();
  const [displaced, setDisplaced] = useState(false);
  const channel = useRef<BroadcastChannel | null>(null);
  // This notification updates the status immediately. Only the store can authorize writes.
  useEffect(() => {
    const updates = new BroadcastChannel("opengeo:draft:" + content.id);
    channel.current = updates;
    updates.onmessage = event => {
      if (session.current && event.data === session.current) setDisplaced(true);
    };
    return () => { updates.close(); channel.current = null; };
  }, [content.id]);
  const [working, setWorking] = useState(false);
  async function openRecovery() {
    const result = await api(path + "/recovery");
    if (!mounted.current) return;
    setPreview(result.revision);
    setRecovery(result.recovery?.markdown !== result.recovery?.baseMarkdown ? result.recovery : null);
    setProtection("");
  }
  async function startEdit(mode: "edit" | "restore" | "discard") {
    if (working || preview === undefined) return;
    if (session.current) { setEditing(true); return; }
    setWorking(true); setError("");
    try {
      const result = await api(path + "/recovery", { revision: preview });
      if (!mounted.current) return;
      if (preview) channel.current?.postMessage(preview.split(":")[0]);
      if (mode === "discard") {
        await api(path + "/recovery", { session: result.session }, "DELETE");
        await openRecovery();
        return;
      }
      setDisplaced(false);
      session.current = result.session; sequence.current = 0;
      if (mode === "restore" && recovery) changeDraft(recovery.markdown);
      setRecovery(null);
      setEditing(true);
    } catch (failure) {
      setPreview(undefined);
      setError((failure as Error).message);
    } finally { setWorking(false); }
  }
  useEffect(() => {
    mounted.current = true;
    void openRecovery().catch((failure) => { if (mounted.current) { setError(failure.message); setProtection("unavailable"); } });
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    if (markdown === saved) { setMarkdown(content.markdown); setSaved(content.markdown); }
  }, [content.markdown]);
  const protectClose = useCloseProtection(markdown !== saved && (displaced || protection !== "protected"), "draft");
  function changeDraft(value: string) {
    setJustSaved(false);
    protectClose(value !== saved);
    setMarkdown(value); onDraftChange(value === saved ? null : { markdown: value, baseMarkdown: saved, recoverySession: session.current });
    const currentSession = session.current, currentSequence = ++sequence.current;
    setProtection("saving");
    void api(path + "/recovery", { session: currentSession, sequence: currentSequence, baseMarkdown: saved, markdown: value }, "PUT").then(() => {
      if (mounted.current && session.current === currentSession && sequence.current === currentSequence) setProtection(value === saved ? "" : "protected");
    }).catch((failure) => {
      if (mounted.current && session.current === currentSession && sequence.current === currentSequence) { setProtection("failed"); setError(failure.message); }
    });
  }
  return (
    <>
      {recovery && <section className="draft-recovery" aria-label="Draft recovery"><h3>Recover your unsaved edits</h3><p>{recovery.baseMarkdown !== content.markdown ? "The saved draft has changed. Review your recovered text before saving over it." : "This workspace has unsaved edits from a previous session."}</p><details><summary>Preview recovered text</summary><div className="document-preview" dangerouslySetInnerHTML={{ __html: markdownHtml(recovery.markdown) }} /></details><div className="button-row"><button className="primary" disabled={working || preview === undefined} onClick={() => void startEdit("restore")}>Restore to editor</button><button className="secondary" disabled={working || preview === undefined} onClick={() => void startEdit("discard")}>Discard recovered edits</button><button className="secondary" onClick={() => download("ascited-recovered-content.md", recovery.markdown)}>Export recovered edits</button></div></section>}
      <div className="workspace-tabs" role="group" aria-label="Draft view"><button aria-pressed={!editing} onClick={() => setEditing(false)}>Read draft</button><button aria-pressed={editing} disabled={working || preview === undefined || !!recovery} onClick={() => void startEdit("edit")}>Edit Markdown</button></div>
      {!editing ? <div className="document-preview" lang={content.locale} dir="auto" dangerouslySetInnerHTML={{ __html: markdownHtml(markdown) }} /> : <textarea
        className="draft"
        readOnly={working || !session.current}
        aria-label={"Draft for " + content.topic}
        value={markdown}
        onChange={(e) => changeDraft(e.target.value)}
      />}
      {error && <p className="inline-error" role="alert">{error}</p>}
      {!session.current && error && <button className="secondary" onClick={() => { setError(""); void openRecovery().catch((failure) => setError(failure.message)); }}>Reopen draft</button>}
      <p className="small draft-status" role="status">{displaced ? "Another window took over this draft. Export your edits before closing." : protection ? {
        opening: "Opening draft...",
        unavailable: "Recovery unavailable",
        saving: "Protecting edits...",
        protected: "Recovery copy saved in this workspace.",
        failed: "Edits not protected. Save or export them before closing.",
      }[protection] : justSaved ? "Draft saved." : ""}</p>
      {content.markdown !== saved && <p className="inline-error" role="alert">The saved draft changed elsewhere. Export your edits, then reopen the draft to review both versions.</p>}
      <div className="button-row">
        {/* The button stays mounted when there is nothing to save so keyboard focus is not lost. */}
        <button
          className={markdown === saved ? "secondary" : "primary"}
          aria-disabled={working || markdown === saved}
          onClick={() => {
            if (working || markdown === saved) return;
            setWorking(true);
            void run(async () => {
              setError(""); try { await api(
                "/projects/" + projectId + "/content/" + content.id,
                { markdown, baseMarkdown: saved, recoverySession: session.current },
                "PATCH",
              );
              setSaved(markdown); onDraftChange(null); setJustSaved(true); session.current = "";
              setPreview(undefined); setEditing(false); await openRecovery();
              } catch (failure) { setError((failure as Error).message); }
              finally { setWorking(false); }
            });
          }}
        >
          {markdown === saved ? <><Check size={15} />Saved</> : "Save draft"}
        </button>
        <button
          className="secondary"
          onClick={() => download("ascited-content.md", markdown)}
        >
          Export Markdown
        </button>
        <button className="secondary" disabled={markdown !== saved} onClick={revise}>Revise with AI</button>
        <button
          className="secondary"
          onClick={() =>
            download(
              "ascited-content.html",
              htmlDocument(content.topic || identity.name + " draft", markdown, content.locale),
              "text/html",
            )
          }
        >
          Export HTML
        </button>
      </div>
    </>
  );
}
export function ContentBrief({ brief, sources = [] }: { brief: string; sources?: { id: string; url: string; title: string }[] }) {
  // Historical briefs retain their original references in storage, while readers see source links.
  let readable = brief.replaceAll("user-knowledge", "Your supplied expertise");
  sources.forEach((source, index) => { readable = readable.replaceAll(source.id, "[Source " + (index + 1) + "](" + source.url + ")"); });
  return <div className="document-preview" dangerouslySetInnerHTML={{ __html: markdownHtml(readable) }} />;
}

export function ContentReview({ content }: { content: any }) {
  if (!content.review) return <p>No automated review is available for this draft. Review its claims and sources before publishing.</p>;
  const issues = content.review?.issues ?? [];
  return <section>
    <h3>Claims to review</h3>
    {content.review.scope === "numeric_and_absolute_statements" && <p className="small">Automated checks cover numbers and absolute claims{content.review.coverageComplete === false ? ", with some claims left unchecked" : ""}. Review the remaining claims and their sources before publishing.</p>}
    {content.sourceCoverage && <p className="small">Based on {content.sourceCoverage.pagesUsed} website {content.sourceCoverage.pagesUsed === 1 ? 'page' : 'pages'} selected for this topic. Source links are preserved with this draft.</p>}
    {content.reviewCurrent === false && <p>Your edits came after this review. Check the current draft before publishing.</p>}
    {issues.length ? <ul>{issues.map((issue: any, index: number) => <li key={index}>
      <strong>{issue.claim}</strong><p>{issue.reason}</p>
      {(issue.evidenceIds ?? []).map((id: string) => {
        const source = content.sourceEvidence?.find((s: any) => s.id === id);
        return source ? <p key={id}><a href={source.url} target="_blank" rel="noreferrer">{source.title || source.url}</a></p> : id === 'user-knowledge' ? <p key={id}>Your supplied expertise</p> : null;
      })}
    </li>)}</ul> : <p>{content.review.coverageComplete === false
      ? "Checks are incomplete. Review the draft and its sources before publishing."
      : "No issues were found in the checked claims. Review the source support and wording before publishing."}</p>}
  </section>;
}

export function ModelSelector({ models, value, onChange, loading, validation }: { models: Model[]; value: string; onChange: (value: string) => void; loading: boolean; validation?: ReturnType<ReturnType<typeof useFormFeedback>["field"]> }) {
  return <label>Model<Select label="Model" {...validation} value={value} onChange={onChange} disabled={loading} placeholder={loading ? "Loading available models..." : "Choose a model"} options={models.map((model, index) => ({ value: model.id, label: model.name, detail: index === 0 ? "Default for this connection" : undefined, icon: <ProviderIcon provider={model.id} size={18} /> }))} /></label>;
}

function ScheduleTiming({ entry }: { entry: ReturnType<typeof publicSchedule> }) {
  const format = new Intl.DateTimeFormat(undefined, { timeZone: entry.timezone, year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const time = (iso: string) => <time dateTime={iso}>{format.format(new Date(iso))}</time>;
  const missed = entry.lastMissed;
  return <>
    <dl className="schedule-timing">
      <div><dt>Next run</dt><dd>{!entry.enabled ? "Schedule disabled" : entry.connectionIssue ? "On hold" : time(entry.nextAt)}</dd></div>
      <div><dt>Last successful run</dt><dd>{entry.historyUnavailable ? "History unavailable" : entry.lastSuccessfulAt ? time(entry.lastSuccessfulAt) : "None yet"}</dd></div>
      <div><dt>Time zone</dt><dd>{entry.timezone.replaceAll("_", " ")}</dd></div>
    </dl>
    {entry.latestStatus && entry.latestStatus !== "completed" && <p className="small">Latest run {entry.latestStatus === "running" ? "in progress" : entry.latestStatus}.</p>}
    {entry.connectionIssue && <p className="small" role="status">{entry.connectionIssue}</p>}
    {missed ? <p role="status" className="small">{"caughtUpAt" in missed
      ? <>Missed runs from {time(missed.dueAt)} were combined into one run queued on {time(missed.caughtUpAt)}.</>
      : <>Skipped {time(missed.dueAt)}. {missed.reason}</>}</p>
      : !entry.connectionIssue && entry.lastError && <p role="status" className="small">{entry.lastError}</p>}
  </>;
}

export function ScheduleControls({ run, connected, initialWebsite, onChanged }: { initialWebsite?: string; onChanged: (dirty: boolean) => void; run: (f: () => Promise<unknown>) => Promise<void>; connected: Record<string, boolean> }) {
  const submission = useRef<{ fingerprint: string; key: string } | null>(null);
  const feedback = useFormFeedback(), { setError } = feedback;
  const [revision, setRevision] = useState(0);
  const scheduleList = useApiResource<ReturnType<typeof publicSchedule>[]>("/schedules", String(revision));
  const projectList = useApiResource<Project[]>("/projects", String(revision));
  const projects = projectList.data ?? [], schedules = scheduleList.data ?? [];
  const [websiteId, setWebsiteId] = useState("");
  const website = projects.find(project => project.id === websiteId);
  const readFailed = !!(scheduleList.error || projectList.error);
  const ready = !!projectList.data && !!scheduleList.data && !readFailed;
  const [adding, setAdding] = useState(false), [kind, setKind] = useState("audit"),
    [provider, setProvider] = useState<Provider>("chatgpt"), [platform, setPlatform] = useState("chat_gpt"),
    [models, setModels] = useState<Model[]>([]), [model, setModel] = useState(""), [loading, setLoading] = useState(false),
    [frequency, setFrequency] = useState("weekly"), [saving, setSaving] = useState(false), [message, setMessage] = useState(""),
    [discoveryError, setDiscoveryError] = useState(""), [discoveryRevision, setDiscoveryRevision] = useState(0);
  const availability = useConsoleCapabilities(connected.console);
  const connections = useConnectionRevisions();
  const platforms = availability.platforms;
  function openSchedule() {
    submission.current = null;
    setError(""); setMessage("");
    setKind("audit"); setFrequency("weekly"); setPlatform("chat_gpt");
    setWebsiteId(projects.find(project => project.id === initialWebsite)?.id ?? projects[0].id);
    setAdding(true);
  }
  function closeSchedule() {
    onChanged(false); setAdding(false); submission.current = null; setError("");
  }
  async function mutate(action: () => Promise<unknown>) {
    setSaving(true); setError(""); setMessage("");
    try { await run(async () => { try { await action(); } catch (failure) { setError(failure); } }); }
    finally { setSaving(false); }
  }
  const answerChoices = providerOptions({ ...connected, console: platforms.length > 0 });
  const contentChoices = providerOptions({ ...connected, console: availability.content }, ["chatgpt", "console", "openrouter"]);
  const choices = kind === "content" ? contentChoices : answerChoices;
  const local = kind === "audit";
  const connection = useReviewedConnection(adding && !local ? provider : undefined);
  const needsPrompts = kind === "recheck" && website?.prompts.length === 0;
  const workflows = [{ value: "audit", label: "Website health", detail: "No provider required" },
    ...(answerChoices.length ? [{ value: "recheck", label: "Visibility recheck" }] : []),
    ...(contentChoices.length ? [{ value: "content", label: "Content draft" }] : [])];
  useEffect(() => {
    const timer = setInterval(() => setRevision(value => value + 1), 15000);
    return () => clearInterval(timer);
  }, []);
  function changeWorkflow(value: string) {
    onChanged(true);
    setKind(value);
    // Re-evaluate defaults only on an explicit choice. A lost connection must
    // never switch a recurring payment to the next provider in the list.
    const available = value === "content" ? contentChoices : answerChoices;
    if (value !== "audit" && available.length && !available.some(choice => choice.value === provider)) {
      setProvider(available[0].value as Provider);
      setPlatform("chat_gpt");
    }
  }
  const answerPlatform = provider === "deepseek" ? "deepseek"
    : provider === "console" ? platforms.find(entry => entry.key === platform)?.key ?? platforms[0]?.key ?? ""
    : provider === "dataforseo" ? platform : "chat_gpt";
  const needsEstimate = adding && !local && provider === "dataforseo" && connected.dataforseo;
  const estimate = useApiResource<{ measurementRequestEstimateUsd: number }>(needsEstimate ? "/providers" : null, String(discoveryRevision), 0, connections.dataforseo);
  const estimateMissing = needsEstimate && (estimate.loading || !!estimate.error || !estimate.data?.measurementRequestEstimateUsd);
  useEffect(() => {
    let stopped = false;
    setModels([]); setModel(""); setDiscoveryError(""); setError("");
    if (!adding || local || provider === "console" || !connected[provider]) { setLoading(false); return; }
    setLoading(true);
    const request = api<Model[]>("/providers/" + provider + "/models?platform=" + answerPlatform).then((available) => {
      if (!stopped) { setModels(available); setModel(available[0]?.id ?? ""); if (!available.length) setDiscoveryError("This connection has no supported models available."); }
    });
    void request.catch((failure) => { if (!stopped) setDiscoveryError(failure.message); }).finally(() => { if (!stopped) setLoading(false); });
    return () => { stopped = true; };
  }, [adding, provider, answerPlatform, local, kind, connected[provider], connections[provider], discoveryRevision]);
  return <section className="panel">
    <div className="panel-heading"><h2>Schedules</h2><button className="secondary" disabled={saving || !ready || !projects.length || adding} onClick={openSchedule}><Plus size={15} />Add schedule</button></div>
    <p className="small schedule-intro">Schedules run while {identity.name} is open. If the app was closed, each overdue schedule runs at most once when you reopen it.</p>
    {readFailed ? <div role="alert" className="inline-error">Couldn’t refresh your saved schedules and websites. {scheduleList.error || projectList.error} <button type="button" className="text-button" onClick={() => { scheduleList.retry(); projectList.retry(); }}>Try again</button></div>
      : !ready ? <Loading label="Loading schedules" shape="rows"/>
      : !projects.length ? <p className="panel-padding">Save a website before scheduling a check.</p>
      : !schedules.length && !adding && <div className="empty"><CalendarClock size={28} /><h3>Schedule your first check</h3><p>Choose a website, task and time. Schedule a website health check or an AI visibility check with a connected provider.</p></div>}
    {schedules.map((entry) => <div className="schedule-row" key={entry.id}>
      <CalendarClock size={18} /><div>
        <strong>{projects.find((project) => project.id === entry.job.projectId)?.domain ?? "Website unavailable"}</strong>
        <p className="small">{entry.job.kind === "audit" ? "Website health" : entry.job.kind === "content" ? "Content draft" : "Visibility recheck"}, {entry.frequency === "daily" ? "daily" : "weekly"}{entry.job.provider ? " with " + providerLabels[entry.job.provider as Provider] : ""}</p>
        <ScheduleTiming entry={entry} />
        {entry.job.provider === "dataforseo" && <small>{entry.measurementEstimateUsd
          ? "Budget checks use " + usd(entry.measurementEstimateUsd) + " per answer or your current estimate, whichever is higher."
          : "No price was saved. Check your DataForSEO estimate and create a new schedule."}</small>}
        {entry.job.maxCostUsd > 0 && <small>Limits of {usd(entry.job.maxCostUsd)} per run and {usd(entry.monthlyBudgetUsd)} per month</small>}
        {entry.enabled && !entry.connectionIssue && entry.job.provider && !connected[entry.job.provider] && <p className="small">Reconnect this provider before the next run.</p>}
      </div>
      <button aria-label={"Remove schedule for " + (projects.find((project) => project.id === entry.job.projectId)?.domain ?? "website")} className="icon-button" disabled={saving || !ready} onClick={() => void mutate(async () => {
        await api("/schedules/" + entry.id, undefined, "DELETE"); scheduleList.retry(); setMessage("Schedule removed.");
      })}><Trash2 size={17} /></button>
    </div>)}
    <FormFeedback feedback={feedback} />
    {message && <p className="panel-padding" role="status">{message}</p>}
    {adding && <form className="settings-form" onChange={event => { if (event.target instanceof HTMLInputElement && event.target.name) onChanged(true); }} onSubmit={(event) => {
      event.preventDefault(); const data = new FormData(event.currentTarget);
      void mutate(async () => {
        const request = {
          job: { projectId: data.get("project"), kind, ...(!local ? { provider, model: model || undefined, platform: answerPlatform } : {}),
            ...(kind === "content" ? { topic: data.get("topic") } : {}), maxCostUsd: local || provider === "chatgpt" ? 0 : Number(data.get("budget")) },
          frequency, hour: Number(data.get("hour")), weekday: Number(data.get("weekday") ?? 1), timezone: data.get("timezone"),
          monthlyBudgetUsd: local || provider === "chatgpt" ? 0 : Number(data.get("monthly")),
        };
        if (connection.changed || !ready || !website || needsPrompts || estimateMissing) return;
        const fingerprint = JSON.stringify(request);
        if (submission.current?.fingerprint !== fingerprint) submission.current = { fingerprint, key: crypto.randomUUID() };
        await api("/schedules", { ...request, expectedConnections: connection.expectedConnections }, "POST", submission.current.key);
        scheduleList.retry(); closeSchedule(); setMessage("Schedule saved.");
      });
    }}>
      <fieldset className="form-fields" disabled={saving}>
        <div className="form-grid">
          <label>Website<Select label="Scheduled website" value={websiteId} onChange={value => { onChanged(true); setWebsiteId(value); }} name="project" {...feedback.field("projectId")} options={projects.map((project) => ({ value: project.id, label: project.domain, detail: project.brand }))} placeholder="Choose a website" /></label>
          <label>Workflow<Select label="Scheduled workflow" {...feedback.field("kind")} value={kind} onChange={changeWorkflow} searchable={false} options={workflows} /></label>
          {!local && choices.length > 0 && <><label>Connection<Select label="Schedule connection" {...feedback.field("provider")} value={provider} onChange={(value) => { onChanged(true); setProvider(value as Provider); setPlatform("chat_gpt"); }} options={choices} placeholder="Connect a provider first" /></label>
            {["dataforseo", "console"].includes(provider) && kind !== "content" && <label>Answer platform<Select label="Schedule answer platform" {...feedback.field("platform")} value={answerPlatform} onChange={value => { onChanged(true); setPlatform(value); }} options={(provider === "console" ? platforms : [{ key: "chat_gpt", name: "ChatGPT" }, { key: "gemini", name: "Gemini" }, { key: "perplexity", name: "Perplexity" }]).map((entry) => ({ value: entry.key, label: entry.name, icon: <ProviderIcon provider={entry.key} size={18} /> }))} /></label>}
            {provider !== "console" && <ModelSelector models={models} value={model} onChange={value => { onChanged(true); setModel(value); }} loading={loading} validation={feedback.field("model")} />}
          </>}
          <label>Frequency<Select label="Schedule frequency" {...feedback.field("frequency")} value={frequency} onChange={value => { onChanged(true); setFrequency(value); }} searchable={false} options={[{ value: "weekly", label: "Weekly" }, { value: "daily", label: "Daily" }]} /></label>
          <label>Time<Select label="Schedule time" onChange={() => onChanged(true)} name="hour" {...feedback.field("hour")} defaultValue="9" options={Array.from({ length: 24 }, (_,hour) => ({ value: String(hour), label: String(hour).padStart(2,"0") + ":00" }))} /></label>
          {frequency === "weekly" && <label>Day<Select label="Schedule day" onChange={() => onChanged(true)} name="weekday" {...feedback.field("weekday")} defaultValue="1" searchable={false} options={["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"].map((day,index) => ({ value: String(index), label: day }))} /></label>}
          <label>Time zone<Select label="Schedule time zone" onChange={() => onChanged(true)} name="timezone" {...feedback.field("timezone")} defaultValue={Intl.DateTimeFormat().resolvedOptions().timeZone} options={[...new Set([Intl.DateTimeFormat().resolvedOptions().timeZone, ...Intl.supportedValuesOf("timeZone")])].map((zone) => ({ value: zone, label: zone.replaceAll("_", " ") }))} /></label>
          {!local && choices.length > 0 && provider !== "chatgpt" && <><label>Maximum per run (USD)<input name="budget" {...feedback.field("maxCostUsd")} type="number" min="0.01" step="0.01" required placeholder="Your approved maximum" /></label><label>Monthly maximum (USD)<input name="monthly" {...feedback.field("monthlyBudgetUsd")} type="number" min="0.01" step="0.01" required placeholder="Your approved maximum" /></label></>}
        </div>
        {kind === "content" && <label>Topic<input name="topic" {...feedback.field("topic")} required placeholder="What should this scheduled content help readers understand?" /></label>}
      </fieldset>
      {ready && !website && <p role="alert">The selected website is no longer available. Choose another website before saving.</p>}
      {ready && needsPrompts && <p role="alert" className="inline-error">Save at least one question in Prompts for {website?.domain} before scheduling a visibility check.</p>}
      {!local && choices.length > 0 && !choices.some(choice => choice.value === provider) && !availability.loading && <p role="alert" className="inline-error">This connection is unavailable. Choose another provider or reconnect in Settings.</p>}
      {connected[provider] && connection.notice}
      {!local && !choices.length && <p role="status">Connect a provider in Connections before scheduling AI work.</p>}
      {availability.loading && <p className="small" role="status">Checking SurfacedBy workflows…</p>}
      {availability.error && <div><p className="inline-error" role="alert">SurfacedBy availability could not be checked.</p><button type="button" className="secondary" disabled={saving} onClick={availability.retry}>Retry SurfacedBy availability</button></div>}
      {!local && discoveryError && <div><p className="inline-error" role="alert">{discoveryError}</p><button type="button" className="secondary" disabled={loading || saving} onClick={() => setDiscoveryRevision(value => value + 1)}>Retry availability check</button></div>}
      {!local && provider === "chatgpt" && <p className="small">Uses your ChatGPT plan within its limits. Affected work pauses if access is unavailable.</p>}
      {needsEstimate && <p className="small" role="status">{estimate.error ? <>Couldn’t load the DataForSEO estimate. <button className="text-button" type="button" onClick={estimate.retry}>Retry</button></>
        : estimate.loading ? "Checking your price per answer…" : !estimate.data?.measurementRequestEstimateUsd ? "Set your price per answer under Connections, then manage DataForSEO."
        : "DataForSEO estimate of " + usd(estimate.data.measurementRequestEstimateUsd) + " per answer."}</p>}
      {kind === "content" && provider === "console" && <p className="small">Scheduled drafts run automatically only when their estimate fits both approved maximums. Unused credits are returned after completion.</p>}
      <div className="button-row"><button className="primary" disabled={saving || connection.changed || !ready || estimateMissing || !website || needsPrompts || loading || (!local && (!!discoveryError || !choices.length || !choices.some(choice => choice.value === provider) || (provider !== "console" && !model) || (provider === "console" && kind !== "content" && !answerPlatform)))}>{saving ? "Saving schedule..." : "Save schedule"}</button><button type="button" disabled={saving} className="secondary" onClick={closeSchedule}>Cancel</button></div>
    </form>}
  </section>;
}
