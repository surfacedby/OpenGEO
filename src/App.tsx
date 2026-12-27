import { ConnectionReview } from "./ConnectionReview";
import type { ConnectionRevisions } from "../server/contracts";
import { answerMatches, outcomeFilters, type AnswerFilter } from './answer-groups';
import { focusResults } from './ui/focusResults';
import { useEffect, useLayoutEffect, useState, useRef, useSyncExternalStore, type ReactNode } from "react";
import { Quote, ChevronRight, LayoutDashboard, ScanSearch, History, ChartNoAxesCombined, MessagesSquare, Link, Lightbulb, FileText, FilePenLine, Users, ChartColumn, Settings, Plus, ArrowUpRight, Play, RefreshCw, ChevronDown, Check, Search, Globe, ArrowRight, Download, X, Menu } from "lucide-react";
import { percent, shortDate } from "./format";
import { useRemotePrivacy } from "./WorkspaceLock";
import { api, download, subscribeWorkspaceLock, workspaceLock } from "./api";
import { ConnectionSettings, type ChatGPTProfiles } from "./ConnectionSettings";
import { Onboarding } from "./Onboarding";
import { PromptWorkspace } from "./PromptWorkspace";
import { BrandSettings } from "./BrandSettings";
import { WebsiteDiscovery } from './WebsiteDiscovery';
import { DesktopUpdates } from './DesktopUpdates';
import { useCloseProtection, type EditState } from './useCloseProtection';
import { Select } from "./Select";
import { AuditPages } from './AuditPages';
import { SourceWorkspace } from './SourceWorkspace';
import { ProviderIcon, providerLabels, providerOptions, providerOrder } from "./provider-ui";
import { AnswerList, AnswerDistribution, AuditEssentials, CheckHistory, CitationComparison, MeasurementScope, PromptTable, VisibilityChart } from "./DataPresentation";
import { SiteIcon } from "./SiteIcon";
import { AuditSummary } from "./AuditSummary";
import { AuditCoverageDetails } from "./AuditCoverageDetails";
import { Findings } from "./Findings";
import { findingGroups, opportunityFindings } from "./finding-groups";
import { ContentWorkspace } from "./ContentWorkspace";
import { ErrorBoundary } from "./ErrorBoundary";
import { runsNeedingAttention } from "./runs";
import { Competitors } from "./Competitors";
import { AskBar, AskDrawer, AskMobileTrigger } from "./ask/AskBar";
import { AskPage } from "./ask/AskPage";
import { useAskController } from "./ask/useAsk";
import { PageHeader, EmptyState, emptyIcon, Disclosure, MetricCard as Metric } from './ui/Primitives';
import { OverviewSummary, overviewCaption } from './OverviewSummary';
import { ReportSummary, DownloadCSV } from './ReportSummary';
import { ActivityNotice } from './ui/ActivityNotice';
import { Dialog as Modal } from './ui/Dialog';
import { portableJobResult, completedBrandMeasurement, completedMeasurement, completedAnalysisResult, analysisInProgress, analysisMeasurementId, analysisBasisCheck, completedAnalysisBasis } from "../server/portable-results";
import type { TopicSummary } from "../server/topics";
import { TopicLens, Topics, TopicVisibility, useTopicView, type TopicCheckAction } from "./Topics";
import type { PublicObservation as Observation } from '../server/public-results';
import { TopicDialog } from "./TopicDialog";
import type { Presentation } from "../server/presentation";
import type { Topic, Project, Job, PageSummary, Finding, Provider, SetupDraft, AuditCoverage } from "../server/contracts";
import identity from "../brand/identity.json";
import { JobDialog } from './JobDialog';
import { isActiveCheck, checkProgressLabel, Jobs, RunsPanel } from './RunActivity';

type Workspace = {
  projectRevision: string;
  project: Project;
  jobs: Job[];
  askActivity: ReturnType<typeof import('../server/asks').askActivity>;
  pages: PageSummary[];
  auditId: string | null;
  revision: string;
  findingCounts: { total: number; done: number };
  auditCoverage: AuditCoverage | null;
  observations: Observation[];
  findings: Finding[];
  content: any[];
  metrics: {
    requested: number;
    completed: number;
    missing: number;
    mentionRate: number | null;
    citationRate: number | null;
    citations: number;
  };
  measurement: Job | null;
  presentation: Presentation;
  comparison: any;
  competitors: {
    domain: string;
    answersCiting: number;
    answersCollected: number;
    citationRate: number | null;
    urls: string[];
    observationIds: string[];
  }[];
  topics: TopicSummary[];
};
const navigationGroups = [
  { label: '', items: [['Overview', LayoutDashboard], ['Visibility', ChartNoAxesCombined]] },
  { label: 'Research', items: [['Prompts', MessagesSquare], ['Responses', Quote], ['Competitors', Users], ['Sources', Link], ['Ask history', History]] },
  { label: 'Improvements', items: [['Opportunities', Lightbulb], ['Scans', FileText], ['Content', FilePenLine], ['Reports', ChartColumn]] },
  { label: 'Website', items: [['Brand', Globe]] },
] as const;
const pageLabels: Record<string, string> = { Responses: 'Answers', Opportunities: 'Actions', Scans: 'Pages', Settings: 'App settings', Topics: 'Prompts' };
const pageLabel = (key: string) => pageLabels[key] ?? key;
const mobileGroups = [...navigationGroups, { label: 'Workspace', items: [['Settings', Settings]] }] as const;
function Empty({ title, children }: { title: string; children: ReactNode }) {
  return <EmptyState title={title} icon={emptyIcon(title)}>{children}</EmptyState>;
}
export function App() {
  const locked = useSyncExternalStore(subscribeWorkspaceLock, workspaceLock);
  const [projects, setProjects] = useState<Project[]>([]),
    [selected, setSelected] = useState(""),
    [page, setPage] = useState("Overview"),
    [promptTab, setPromptTab] = useState<'tracked' | 'suggested' | 'searches' | 'google'>('tracked'),
    [connectionsRequest, setConnectionsRequest] = useState(0),
    [mobileNavigation, setMobileNavigation] = useState(false),
    [workspace, setWorkspace] = useState<Workspace | null>(null),
    [requestEstimate, setRequestEstimate] = useState<number>(),
    [connectionRevisions, setConnectionRevisions] = useState<ConnectionRevisions>({}),
    [editingSetup, setEditingSetup] = useState(false),
    [connected, setConnected] = useState<Record<string, boolean>>({}),
    [profiles, setProfiles] = useState<ChatGPTProfiles>({ active: null, profiles: [] }),
    [error, setError] = useState(""),
    [refreshError, setRefreshError] = useState(""),
    [refreshing, setRefreshing] = useState(false),
    [busy, setBusy] = useState(false),
    [actionView, setActionView] = useState<'review'|'drafts'|'done'>('review'),
    [activity, setActivity] = useState(false),
    [preselectedProvider, setPreselectedProvider] = useState<Provider>(),
    [newProject, setNewProject] = useState(false),
    [jobDialog, setJobDialog] = useState<Job["kind"] | null>(null),
    [revision, setRevision] = useState<any>(null),
    [query, setQuery] = useState(""),
    [answerStatus, setAnswerStatus] = useState<AnswerFilter>('all'),
    [evidenceFilter, setEvidenceFilter] = useState<{ ids: string[]; label: string } | null>(null),
    [contentTopic, setContentTopic] = useState(""),
    [contentFinding, setContentFinding] = useState<Finding | null>(null),
    [competitorCheck, setCompetitorCheck] = useState<string | undefined>(),
    [topicPage, setTopicPage] = useState<string | null>(null),
    [askId, setAskId] = useState<string | null>(null),
    [scope, setScope] = useState<string | null>(null),
    [topicEditor, setTopicEditor] = useState<{ topic: Topic | null; prompts?: string[] } | null>(null),
    [jobTopic, setJobTopic] = useState<string | null>(null),
    [focusedFinding, setFocusedFinding] = useState<string | null>(null),
    [selectedContent, setSelectedContent] = useState(""),
    [pendingContent, setPendingContent] = useState<{ projectId: string; jobId: string } | null>(null),
    [unsavedDraft, setUnsavedDraft] = useState<{ projectId: string; id: string; markdown: string; baseMarkdown: string; recoverySession: string } | null>(null),
    [pendingNavigation, setPendingNavigation] = useState<(() => void) | null>(null),
    [navigationError, setNavigationError] = useState(""),
    [editState, setEditState] = useState<EditState>({ dirty: false, busy: false }),
    [session, setSession] = useState<{ remote?: boolean } | null>(null),
    [setupState, setSetupState] = useState<{ completed: boolean; draft: SetupDraft | null } | null>(null);
  const sessionReady = !!session;
  useRemotePrivacy(!!session?.remote && !locked);
  const selectedRef = useRef(selected);
  const mainRef = useRef<HTMLElement>(null);
  const askSettings = useRef<HTMLButtonElement>(null);
  const refreshSequence = useRef(0);
  const refreshesInFlight = useRef(0);
  const hasUnsavedWork = useRef(false);
  hasUnsavedWork.current = !!workspace && (editState.dirty || !!unsavedDraft || !!topicEditor || !!jobDialog);
  selectedRef.current = selected;
  useCloseProtection(editState.dirty || editState.busy);
  async function refresh() {
    // A slower poll must not replace a newer mutation or another website's view.
    const sequence = ++refreshSequence.current;
    refreshesInFlight.current++;
    setRefreshing(true);
    try {
      const [ps, connection, setup] = await Promise.all([
        api<Project[]>("/projects"),
        api("/providers"),
        api("/onboarding"),
      ]);
      const selection = selectedRef.current;
      const id = ps.some((project) => project.id === selection) ? selection : ps[0]?.id;
      const next = id ? await api<Workspace>("/projects/" + id + "/workspace?pages=lazy") : null;
      if (sequence !== refreshSequence.current || selectedRef.current !== selection) return;
      // A second window can archive a website while this editor is still open.
      if (selection && hasUnsavedWork.current && (id !== selection || setup.draft?.projectId && setup.draft.projectId !== selection)) {
        setRefreshError("The website list changed in another window. Keep a copy of your edits and close the editor to refresh.");
        return;
      }
      setProjects(ps);
      setConnected(connection.connected);
      setConnectionRevisions(connection.connectionRevisions);
      setRequestEstimate(connection.measurementRequestEstimateUsd);
      setProfiles(connection.chatgpt);
      setSetupState(setup);
      if (selection !== (id ?? "")) { selectedRef.current = id ?? ""; setSelected(id ?? ""); }
      setWorkspace(next);
      setRefreshError("");
    } catch (failure) {
      if (!workspaceLock() && sequence === refreshSequence.current) setRefreshError((failure as Error).message);
    } finally {
      refreshesInFlight.current--;
      if (sequence === refreshSequence.current) setRefreshing(false);
    }
  }
  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try {
      await action();
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    if (locked || sessionReady) return;
    let stopped = false;
    void api("/session").then(result => {
      if (!stopped) setSession(result);
    }).catch((e) => { if (!stopped && !workspaceLock()) setError(e.message); });
    return () => {
      stopped = true;
    };
  }, [locked, sessionReady]);
  useEffect(() => {
    if (locked || !sessionReady) return;
    void refresh();
    // A poll waits for the one before it, so a response slower than the interval still lands.
    const timer = setInterval(() => {
      if (!refreshesInFlight.current) void refresh();
    }, 3000);
    return () => { clearInterval(timer); refreshSequence.current++; };
  }, [locked, sessionReady]);
  useEffect(() => { document.title = identity.name; }, []);
  useLayoutEffect(() => { mainRef.current?.scrollTo(0, 0); }, [page, selected]);
  const w = workspace?.project.id === selected ? workspace : null,
    p = w?.project;
  const connectedProviders = providerOrder.filter((provider) => connected[provider]);
  const opportunities = opportunityFindings(w?.findings ?? []);
  const topicJobs = topicPage ? (w?.jobs ?? []).filter(job => (job.topicId ?? w?.jobs.find(item => item.id === analysisMeasurementId(job))?.topicId) === topicPage) : [];
  const topicOpportunities = opportunities.filter(finding => topicJobs.some(job => job.id === finding.jobId));
  // Recommendations read the newest check from an engine that prepares them; a DeepSeek check never displaces them.
  const topicMeasurement = topicJobs.find(analysisBasisCheck);
  const topicAnalysis = topicMeasurement && topicJobs.find(job => completedAnalysisResult(job)?.measurementJobId === topicMeasurement.id);
  const topicPending = topicJobs.find(job => analysisInProgress(job) || isActiveCheck(job));
  const ownCitations = w?.presentation.outcomes.find((group) => group.kind === "cited");
  const ownWebsite = w ? { domain:w.project.domain, citationRate:w.metrics.citationRate, answersCiting:ownCitations?.count ?? 0, answersCollected:w.metrics.completed, observationIds:ownCitations?.observationIds ?? [] } : null;
  useEffect(() => { setScope(null); setTopicPage(null); setAskId(null); }, [selected]);
  const lensPage = ["Visibility", "Responses", "Sources", "Competitors"].includes(page);
  const scoped = p?.topics.some((topic) => topic.id === scope) ? scope : null;
  const viewId = page === "Topics" ? topicPage : lensPage ? scoped : null;
  const viewTopic = p?.topics.find((topic) => topic.id === viewId);
  const { view: topicView, error: topicError } = useTopicView(p?.id, viewTopic ? viewId : null, w?.revision ?? '');
  const lens = lensPage && scoped ? topicView : null, lensLoading = lensPage && !!scoped && !lens;
  const showLens = !!w && lensPage && w.project.topics.some((topic) => topic.status === "active" || topic.id === scoped);
  const chooseScope = (id: string | null) => { setScope(id); setEvidenceFilter(null); };
  const evidenceIds = evidenceFilter && new Set(evidenceFilter.ids);
  const needle = query.trim().toLowerCase();
  const scopedAnswers = page !== "Responses" ? [] : (lens ?? w)?.observations.filter(answer =>
    (!evidenceIds || evidenceIds.has(answer.id)) &&
    (!needle || answer.prompt.toLowerCase().includes(needle) || answer.answer.toLowerCase().includes(needle))) ?? [];
  const answerFilters = outcomeFilters.filter(({value}) => value === answerStatus || (value === 'recommended'
    ? scopedAnswers.some(row => row.explicitRecommendation !== undefined)
    : !['ambiguous','presence'].includes(value) || scopedAnswers.some(row => answerMatches(row,value))))
    .map(option => ({...option, count: scopedAnswers.filter(row => answerMatches(row,option.value)).length}));
  const filteredAnswers = scopedAnswers.filter(answer => answerMatches(answer, answerStatus));
  useEffect(() => {
    if (w) setSelectedContent((id) => w.content.some((draft) => draft.id === id) ? id : "");
  }, [w?.project.id, w?.content.map((draft) => draft.id).join(",")]);
  useEffect(() => {
    if (!w || !pendingContent || unsavedDraft || w.project.id !== pendingContent.projectId) return;
    const job = w.jobs.find(job => job.id === pendingContent.jobId);
    if (job?.status === 'completed') {
      const id = (job.result as { id?: string } | null)?.id;
      if (id && w.content.some(draft => draft.id === id)) setSelectedContent(id);
      setPendingContent(null);
    } else if (job && ['failed', 'cancelled'].includes(job.status)) setPendingContent(null);
  }, [w, pendingContent, unsavedDraft]);
  useEffect(() => { setEvidenceFilter(null); setAnswerStatus('all'); }, [w?.project.id, w?.measurement?.id]);
  function navigate(action: () => void) {
    if (editState.busy) { setError('Wait for your changes to finish saving.'); return; }
    if (unsavedDraft || editState.dirty) { setNavigationError(""); setPendingNavigation(() => action); }
    else action();
  }
  const changePage = (label: string, visibilityScope?: string | null) => {

    if (page === "Prompts" && label === "Prompts" && !editState.dirty && !editState.busy) setPromptTab("tracked");
    if (page === label && (visibilityScope === undefined || visibilityScope === scope)) { mainRef.current?.scrollTo(0, 0); setTopicPage(null); setAskId(null); }
    else navigate(() => {
      if (label === "Prompts") setPromptTab("tracked");
      if (label === "Opportunities") setActionView("review");
      setPage(label); setQuery(""); setAnswerStatus('all'); setEvidenceFilter(null); setTopicPage(null); setAskId(null);
      if (visibilityScope !== undefined) chooseScope(visibilityScope);
      if (label === 'Content') setSelectedContent('');
    });
  };
  // A refresh already returns the selected site and its workspace together. Only
  // an explicit switch needs to clear the old view and request a different site.
  function loadWebsite(id: string) {
    if (selectedRef.current !== id) {
      selectedRef.current = id;
      setWorkspace(null);
      setSelected(id);
    }
    return refresh();
  }
  const switchWebsite = (id: string) => {
    if (id === selected) return;
    navigate(() => {
      if (page === 'Settings') setPage('Overview');
      void loadWebsite(id);
    });
  };
  const addWebsite = () => { setPage('Overview'); setNewProject(true); };
  const openCheck = (topicId?: string) => {
    if (page !== 'Visibility' || (topicId ?? null) !== scoped) return changePage('Visibility', topicId ?? null);
    const panel = mainRef.current?.querySelector<HTMLElement>('.runs-panel');
    if (panel) focusResults(panel, panel.querySelector('button'));
  };
  const ask = useAskController(selected || undefined, (id) => navigate(() => { setPage("Ask history"); setAskId(id); }), connectionRevisions);
  const openConnections = () => navigate(() => {
    setPage("Settings");
    setQuery("");
    setEvidenceFilter(null);
    setConnectionsRequest(value => value + 1);
  });
  const openEvidence = (ids: string[], label: string) => navigate(() => {
    if (!lens) setScope(null);
    setPage("Responses"); setQuery(""); setAnswerStatus('all'); setEvidenceFilter({ ids, label });
  });
  const openOpportunity = (finding: Finding) => navigate(() => {
    if (!lens) setScope(null);
    setActionView(finding.status === 'done' ? 'done' : 'review'); setPage('Opportunities'); setFocusedFinding(finding.id);
  });
  if (!setupState) return <div className="startup-state" role="status"><img src="/logo.svg" width="40" height="40" alt="" /><h1>{identity.name}</h1>{error || refreshError ? <><p role="alert">{error || refreshError}</p><button className="secondary" disabled={refreshing} onClick={() => { setError(""); setRefreshError(""); void api("/session").then(result => { if (sessionReady) return refresh(); setSession(result); }).catch((failure) => setError(failure.message)); }}>Try again</button></> : <p>Opening your workspace...</p>}</div>;
  if (page !== "Settings" && (!setupState.completed || !projects.length || newProject || editingSetup || setupState.draft)) return <ConnectionReview.Provider value={connectionRevisions}><Onboarding onEditState={setEditingSetup} projects={projects} connected={connected} profiles={profiles} refresh={refresh} draft={setupState.draft} savedProject={projects.find((project) => project.id === setupState.draft?.projectId)} cancel={projects.length && setupState.completed ? () => { setEditingSetup(false); setNewProject(false); } : undefined} finish={async (project, startVisibility, provider) => { setPreselectedProvider(startVisibility ? provider : undefined); if (startVisibility) setJobDialog("measure"); setEditingSetup(false); setNewProject(false); changePage("Overview"); await loadWebsite(project.id); }} /></ConnectionReview.Provider>;
  const audited = !!w?.presentation.audit.pages, measured = !!w?.metrics.completed;
  const completedCheck = w?.jobs.find(completedBrandMeasurement);
  const comparison = w?.comparison?.status === "comparable" && completedCheck?.id === w.measurement?.id ? w.comparison as { previousAt: string; mentionPoints: number | null; citationPoints: number | null } : null;
  const analysisMeasurement = w?.jobs.find(completedAnalysisBasis);
  const activeMeasurement = w?.jobs.find(job => ['measure', 'recheck'].includes(job.kind) && !job.topicId && ['queued', 'running', 'paused'].includes(job.status) && !completedMeasurement(job));
  const activeScan = w?.jobs.find(job => !job.topicId && isActiveCheck(job));
  const completedAnalysis = analysisMeasurement && w!.jobs.find(job => completedAnalysisResult(job)?.measurementJobId === analysisMeasurement.id);
  const analyzed = !!completedAnalysis;
  const consoleFullCheckAnalyzed = completedAnalysis?.provider === 'console' && completedAnalysis.id === analysisMeasurement?.id;
  const analysisReceipt = completedAnalysis ? completedAnalysisResult(completedAnalysis) : null;
  const omittedSuggestions = analysisReceipt?.omittedSuggestions ?? 0;
  const activeAnalysis = w?.jobs.find(job => analysisInProgress(job) && !job.topicId && ['queued', 'running'].includes(job.status));
  const pausedAnalysis = w?.jobs.find(job => analysisInProgress(job) && !job.topicId && job.status === 'paused' && (!analysisMeasurement || job.createdAt >= analysisMeasurement.createdAt));
  const canAnalyze = connected.chatgpt || connected.console || connected.openrouter;
  const activeAudit = w?.jobs.find((job) => job.kind === "audit" && ["running", "queued"].includes(job.status));
  const canMeasure = providerOptions(connected, ["chatgpt", "console", "dataforseo", "openrouter", "deepseek"]).length > 0;
  const measurementAction = activeScan
    ? { label: checkProgressLabel(activeScan), action: () => openCheck() }
    : !p?.prompts.length && page !== 'Prompts' ? { label: 'Choose prompts', action: () => changePage('Prompts') }
    : canMeasure
    ? { label: "Check visibility", action: () => editState.dirty || editState.busy ? setError('Save your prompt changes before starting a check.') : setJobDialog("measure") }
    : { label: "Connect for AI checks", action: openConnections };
  function closeJobDialog() {
    setJobDialog(null);
    setPreselectedProvider(undefined);
    setRevision(null);
    setContentFinding(null);
    setJobTopic(null);
  }
  const activeTopicCheck = (id: string) => w?.jobs.find(job => job.topicId === id && isActiveCheck(job));
  const topicCheckAction = (topic: Topic, placement: 'heading' | 'row' = 'heading'): TopicCheckAction | null => {
    const active = activeTopicCheck(topic.id);
    if (active) return { label: checkProgressLabel(active), action: () => openCheck(topic.id) };
    if (topic.status === 'closed' || !topic.prompts.length) return null;
    if (!canMeasure) return placement === 'row' ? null : { label: 'Connect for AI checks', action: openConnections };
    return { label: 'Check this topic', action: () => {
      if (editState.dirty || editState.busy) setError('Save your prompt changes before starting a check.');
      else { setJobTopic(topic.id); setJobDialog('measure'); }
    } };
  };
  const openTopic = page === "Topics" && topicPage ? p?.topics.find((topic) => topic.id === topicPage) : undefined;
  const lensCheck = lens ? activeTopicCheck(lens.topic.id) : undefined;
  const headingAction = lensLoading ? null : page === "Topics" ? openTopic ? topicCheckAction(openTopic) : { label: "New topic", action: () => setTopicEditor({ topic: null }) }
    : lens ? page === 'Visibility' && lensCheck ? null : topicCheckAction(lens.topic)
    : page === "Scans" ? activeAudit ? null : { label: "Check website health", action: () => setJobDialog("audit") }
    : page === "Prompts" ? activeScan ? null : measurementAction
    : page === "Visibility" ? activeScan ? null : measurementAction
    : page === "Overview" ? activeScan ? null : { ...measurementAction, label: canMeasure && p?.prompts.length ? "Run check" : measurementAction.label }
    : page === "Opportunities" && measured && opportunities.length > 0 && !activeAnalysis && !pausedAnalysis && !consoleFullCheckAnalyzed ? { label: canAnalyze ? "Find opportunities" : "Connect for analysis", action: canAnalyze ? () => setJobDialog("diagnose") : openConnections }
    : page === "Content" && !!w?.presentation.audit.available && !!w?.content.length ? { label: "Create content", action: () => { setContentFinding(null); setContentTopic(""); setJobDialog("content"); } } : null;
  const openActions = findingGroups(opportunities.filter(f => f.status !== "done"));
  const featuredAction = page === 'Overview' && measured && !activeScan && !activeAnalysis && !pausedAnalysis &&
    completedAnalysis && analysisMeasurement?.id === w?.measurement?.id
    ? openActions.flatMap(group => group.findings).find(f => f.jobId === completedAnalysis.id && f.status === 'open')
    : undefined;
  const moreActions = page === 'Overview' ? openActions
    .filter(group => !featuredAction || !group.findings.includes(featuredAction))
    .flatMap(group => group.findings) : [];
  const connecting = headingAction?.action === openConnections;
  return (
    <ConnectionReview.Provider value={connectionRevisions}>
    <div className="shell">
      <a className="skip-link" href="#main-content">Skip to workspace</a>
      <aside className="sidebar">
        <a
          className="brand"
          href="#"
          onClick={(e) => {
            e.preventDefault();
            changePage("Overview");
          }}
        >
          <img src="/logo.svg" alt="" width="30" height="30" />
          <span>{identity.name}</span>
        </a>
        <div className="project-switch">
          <Select label="Website" compact showDetail placeholder="Choose a website" value={selected} onChange={switchWebsite} options={projects.map((project) => ({ value: project.id, label: project.brand, detail: project.domain, icon: <SiteIcon projectId={project.id} domain={project.domain} size={30} /> }))} />

        </div>
        <nav aria-label="Main navigation">
          {navigationGroups.map(group => <div className="nav-group" key={group.label}>
          {group.label && <p>{group.label}</p>}
          {group.items.map(([label, Icon]) => (
            <button
              key={label}
              className={page === label || page === 'Topics' && label === 'Prompts' ? "active" : ""}
              aria-current={page === label || page === 'Topics' && label === 'Prompts' ? "page" : undefined}
              aria-label={pageLabel(label)}
              onClick={() => changePage(label)}
            >
              <Icon size={18} />
              <span>{pageLabel(label)}</span>
              {label === "Opportunities" && openActions.length > 0 && <small className="action-count">{openActions.length}</small>}
            </button>
          ))}</div>)}
        </nav>
        <div className="sidebar-bottom">
          <nav aria-label="Application"><button aria-label="Add website" onClick={() => navigate(addWebsite)}><Plus size={18} /><span>Add website</span></button><button className={page === 'Settings' ? 'active' : ''} aria-current={page === 'Settings' ? 'page' : undefined} onClick={() => changePage('Settings')}><Settings size={18} /><span>App settings</span></button></nav>
        </div>
      </aside>
      <div className="main-column">
        <header className="topbar">
          <button className="icon-button mobile-navigation-trigger" aria-label="Open navigation" aria-haspopup="dialog" onClick={() => setMobileNavigation(true)}><Menu size={20} /></button>
          <div className={"mobile-project-switch" + (page === "Settings" ? " global-hidden" : "")}><Select label="Mobile website" compact value={selected} onChange={switchWebsite} options={projects.map((project) => ({ value: project.id, label: project.domain, detail: project.brand, icon: <SiteIcon projectId={project.id} domain={project.domain} size={22} /> }))} /><button className="icon-button" aria-label="Add website on mobile" onClick={() => navigate(addWebsite)}><Plus size={17} /></button></div>
          <div className="workspace-identity">{page === "Settings" ? <span>Applies to every brand in this workspace</span> : p && <a href={"https://" + p.domain} target="_blank" rel="noreferrer">{p.brand || p.domain}</a>}<ChevronRight size={14} />{pageLabel(page)}</div>
          {p && page !== 'Settings' && <AskBar ask={ask} settingsButton={askSettings} />}
          {showLens && <TopicLens topics={w!.topics} total={p!.prompts.length} value={scoped} onChange={chooseScope} onNew={() => setTopicEditor({ topic: null })} />}
          <div className="topbar-actions">{p && page !== 'Settings' && <AskMobileTrigger ask={ask} />}{w && page !== 'Settings' && <button className="activity-trigger" onClick={() => setActivity(true)} aria-label="Activity"><History size={16} /><span>Activity</span></button>}<button className="connection-shortcut" onClick={openConnections} aria-label="Manage connections" title="Manage connections"><span className={"connection-dot" + (connectedProviders.length ? "" : " off")} aria-hidden="true" />{connectedProviders.slice(0, 3).map((provider) => <ProviderIcon key={provider} provider={provider} size={16} />)}<span>{connectedProviders.length === 1 ? providerLabels[connectedProviders[0]] : connectedProviders.length ? connectedProviders.length + " connections" : "Connect a provider"}</span><ChevronDown size={13} /></button>
          <button
            className="icon-button refresh-workspace"
            aria-label="Refresh workspace"
            onClick={() => void refresh()}
            disabled={busy || refreshing}
          >
            <RefreshCw size={16} />
          </button>
          </div>
        </header>
        {activity && w && <Modal variant="drawer" title="Activity" close={() => setActivity(false)}>
          <button className="text-button" onClick={() => { setActivity(false); changePage('Ask history'); }}>Ask history <ArrowRight size={15} /></button>
          {w.jobs.length ? <Jobs jobs={w.jobs} run={run} /> : <p>No checks yet for {w.project.brand}.</p>}
        </Modal>}
        {ask.open && p && page !== 'Settings' && <AskDrawer ask={ask} brand={p.brand} domain={p.domain} locale={p.locale} />}
        <DesktopUpdates compact />
        {w && page !== 'Settings' && (() => {
          const active = w.jobs.find(isActiveCheck);
          if (!active || (page === 'Overview' && w.metrics.completed > 0 && active.id === activeScan?.id)) return null;
          const topic = p?.topics.find(topic => topic.id === active.topicId);
          return <ActivityNotice title={topic ? topic.name + ' visibility check' : 'Visibility check'} detail={active.progress || 'Waiting to start'} paused={active.status === 'paused'} open={() => openCheck(active.topicId)} />;
        })()}
        {w && page !== 'Settings' && w.askActivity?.filter(active => page !== 'Ask history' || askId !== active.askId).slice(0, 1).map(active =>
          <ActivityNotice key={active.askId} title={active.question} detail={active.paused ? 'Ask needs your attention' : `Ask: ${active.collecting} collecting${active.needsAttention ? `, ${active.needsAttention} need attention` : ''}`}
            paused={active.paused} open={() => navigate(() => { setPage('Ask history'); setAskId(active.askId); })} />)}
        <main ref={mainRef} id="main-content" tabIndex={-1}>
          {profiles.welcome && page === 'Overview' && <section className="plan-welcome" aria-label="ChatGPT plan usage"><ProviderIcon provider="chatgpt" size={20} /><div><h2>Your ChatGPT plan is connected</h2><p>Your plan limits apply.</p></div><a href="https://chatgpt.com/settings/usage" target="_blank" rel="noreferrer">Manage usage <ArrowUpRight size={14} /></a><button className="icon-button" aria-label="Dismiss ChatGPT connection notice" onClick={() => void run(() => api("/connections/chatgpt/acknowledge-plan", { expectedConnections: connectionRevisions }))}><X size={16} /></button></section>}
          <PageHeader title={openTopic?.name ?? pageLabel(page)} description={openTopic ? openTopic.goal || "Questions checked together toward one goal." : page === 'Overview' ? (w?.observations.length ? overviewCaption(w.observations, w.metrics.missing, !!activeMeasurement) : identity.tagline) : descriptions[page]}>
            {page === "Reports" && w && measured && completedCheck && completedCheck.id === w.measurement?.id && <DownloadCSV presentation={w.presentation} />}
            {openTopic ? <div className="button-row page-heading-actions"><button className="secondary" onClick={() => setTopicEditor({ topic: openTopic })}>Edit topic</button>{headingAction && <button className="primary" disabled={busy} onClick={headingAction.action}>{headingAction.label === 'Check this topic' ? <Play size={14} /> : connecting ? <Link size={15} /> : <ArrowRight size={15} />}{headingAction.label}</button>}</div>
            : p && headingAction && (
              <button
                className={connecting && measured ? "secondary" : "primary"}
                disabled={busy}
                onClick={headingAction.action}
              >
                {connecting ? <Link size={15} /> : headingAction.label.startsWith('Review') || headingAction.label.startsWith('View') ? <ArrowRight size={15} /> : headingAction.label === 'Create content' || headingAction.label === 'New topic' ? <Plus size={15} /> : page === 'Scans' ? <ScanSearch size={15} /> : <Play size={14} />}
                {headingAction.label}
              </button>
            )}
          </PageHeader>
          {showLens && <TopicLens mobile topics={w!.topics} total={p!.prompts.length} value={scoped} onChange={chooseScope} onNew={() => setTopicEditor({ topic: null })} />}
          {error && (
            <div role="alert" className="alert">
              {error}
              <button aria-label="Dismiss error" onClick={() => setError("")}>
                <X size={16} />
              </button>
            </div>
          )}
          {refreshError && <div role="alert" className="alert"><span>Could not refresh your workspace. {w && "Showing the last loaded results. "}{refreshError}</span><button className="secondary" disabled={refreshing} onClick={() => void refresh()}>Try again</button></div>}
          <ErrorBoundary resetKey={page + ":" + selected}>
          {page === "Settings" ? (
            <ConnectionSettings initialWebsite={selected} key={connectionsRequest} onEditState={setEditState} connected={connected} profiles={profiles} run={run} connectionsRequest={connectionsRequest} />
          ) : !w ? (
            <div className="workspace-loading" role="status" aria-live="polite"><span className="visually-hidden">Loading your workspace</span>
              <div className="metrics" aria-hidden="true">{[0, 1, 2, 3].map((index) => <div className="metric skeleton" key={index} />)}</div>
              <div className="panel skeleton tall" aria-hidden="true" />
            </div>
          ) : (
            <>
              {lensLoading ? <div className="workspace-loading" role="status">{topicError ? <p role="alert">{topicError}</p> : <><span className="visually-hidden">Loading this topic</span><div className="panel skeleton tall" aria-hidden="true" /></>}</div>
              : lens?.measurement && ["Visibility", "Responses", "Sources"].includes(page) ? <MeasurementScope measurement={lens.measurement} observations={lens.observations} missing={lens.metrics.missing} />
              : !lens && w.measurement && ["Visibility", "Responses", "Sources"].includes(page) && <MeasurementScope measurement={w.measurement} observations={w.observations} missing={w.metrics.missing} />}
              {page === "Ask history" && <AskPage projectId={p!.id} version={w.revision} askId={askId} setAskId={setAskId} ask={ask} refresh={refresh} />}
              {page === "Overview" && (
                <>
                  {measured ? <OverviewSummary key={p!.id} project={p!} presentation={w.presentation}
                    observations={w.observations} measurementId={w.measurement?.id}
                    next={featuredAction}
                    active={activeScan} pausedAnalysis={pausedAnalysis} analyzing={!!activeAnalysis} openAction={openOpportunity}
                    evidence={openEvidence} visit={label => changePage(label, null)} /> : !activeScan && activeAudit && <section className="next-step-card"><ScanSearch size={25} /><div><h2>{activeAudit.status === "queued" ? "Your site audit is queued" : "Your site audit is running"}</h2><p>{activeAudit.progress}</p></div></section>}
                  <RunsPanel jobs={runsNeedingAttention(w.jobs).filter((job) => measured || job.id !== activeAudit?.id)} run={run} />
                  {!measured && audited && <AuditSummary audit={w.presentation.audit} domain={p!.domain} findingCounts={w.findingCounts} openAudit={() => changePage("Scans")} />}
                  {!measured && !activeScan && <section className="panel next-steps">
                      <div className="panel-heading">
                        <h2>Your next steps</h2>
                      </div>
                      <WorkflowRow
                        n="1"
                        title="Choose your prompts"
                        description={p!.prompts.length ? `${p!.prompts.length} prompts ready to check` : "Discover questions your customers ask before choosing a business"}
                        done={!!p!.prompts.length}
                        onClick={() => changePage("Prompts")}
                      />
                      <WorkflowRow
                        n="2"
                        title="See where AI recommends you"
                        description={
                          w.metrics.completed
                            ? "Review " +
                              w.metrics.completed +
                              " collected answers"
                            : "Choose questions your customers ask"
                        }
                        done={!!w.metrics.completed}
                        onClick={measurementAction.action}
                      />
                      <WorkflowRow
                        n="3"
                        title="Turn insights into better content"
                        description={w.findingCounts.done ? "Review the improvements you've marked done" : w.content.length ? "Review your drafts and apply an improvement" : "Turn evidence into useful content"}
                        done={w.findingCounts.done > 0}
                        onClick={() => changePage("Content")}
                      />
                      <WorkflowRow
                        n="4"
                        title="Recheck the same questions"
                        description={measured ? "Compare measurements with the same scope" : "Available after your first visibility check"}
                        disabled={!measured}
                        done={w.jobs.some(
                          (j) =>
                            j.kind === "recheck" && j.status === "completed",
                        )}
                        onClick={() => setJobDialog("recheck")}
                      />
                  </section>}
                  {moreActions.length > 0 && <section className="panel">
                    <div className="panel-heading">
                      <h2>{featuredAction ? 'More actions' : 'Actions to review'}</h2>
                      <button
                        className="text-button"
                        onClick={() => changePage("Opportunities", null)}
                      >
                        View all <ArrowRight size={14} />
                      </button>
                    </div>
                    <Findings
                      findings={moreActions}
                      projectId={p!.id}
                      run={run}
                      openFinding={openOpportunity}
                    />
                  </section>}
                </>
              )}
              {page === "Scans" && (
                <><RunsPanel jobs={runsNeedingAttention(w.jobs, ["audit"])} run={run} />
                  {w.auditId && <AuditEssentials audit={w.presentation.audit} />}
                  {w.auditCoverage && <AuditCoverageDetails coverage={w.auditCoverage} />}
                  {w.presentation.audit.pages && w.auditId ? (
                    <AuditPages key={p!.id + ':' + w.auditId} checkId={w.auditId} revision={w.revision} projectId={p!.id} run={run} />
                  ) : (
                    <Empty title={w.auditCoverage ? "No pages could be inspected" : "Your website health check starts here"}>
                      {w.auditCoverage ? "Review the coverage above before starting another run. Missing pages have not been assessed." : activeAudit ? 'Pages appear here as your check finishes. Follow its progress above.' : 'Start a website health check above. Results will show which pages need attention and what to improve.'}
                    </Empty>
                  )}
                <WebsiteDiscovery key={p!.id} projectId={p!.id} jobs={w.jobs} run={run} /></>
              )}
              {page === "Visibility" && lens && <>
                <RunsPanel jobs={runsNeedingAttention(w.jobs.filter(job => job.topicId === lens.topic.id), ['measure', 'recheck'])} run={run} />
                <TopicVisibility view={lens} awaitingFirstAnswers={!!lensCheck && !lens.measurement} total={p!.prompts.length} evidence={openEvidence} open={() => navigate(() => { setPage("Topics"); setTopicPage(lens.topic.id); })} />
              </>}
              {page === "Visibility" && !lens && !lensLoading && (
                <>
                  <RunsPanel jobs={runsNeedingAttention(w.jobs.filter(job => !job.topicId), ["measure", "recheck"])} run={run} />
                  {!w.measurement && !activeScan && <section className="panel"><Empty title="Find out how AI answers your customers">
                    {p!.prompts.length ? 'Check your saved questions to see who gets recommended and which websites get cited. Repeat the check to see what changed.' : 'Choose a few questions your customers ask. We can suggest questions from your website.'}
                  </Empty></section>}
                  {measured && <div className="metrics three">
                    <Metric
                      title="Brand presence"
                      value={percent(w.metrics.mentionRate)}
                      detail="Answers that name you or reference your website"
                      points={comparison?.mentionPoints}
                      since={comparison?.previousAt}
                    />
                    <Metric
                      title="Website citations"
                      value={percent(w.metrics.citationRate)}
                      detail="Answers linking to your site"
                      tone="citation"
                      points={comparison?.citationPoints}
                      since={comparison?.previousAt}
                    />
                    <Metric
                      title={activeMeasurement ? "Answers remaining" : "Answers collected"}
                      value={activeMeasurement && activeMeasurement.id !== w.measurement?.id ? activeMeasurement.status === "paused" ? "Paused" : "Starting" : activeMeasurement ? String(w.metrics.missing) : String(w.metrics.completed)}
                      detail={activeMeasurement && activeMeasurement.id !== w.measurement?.id ? activeMeasurement.status === "paused" ? "Previous results shown. Resume the new check above." : "Previous results shown until answers arrive" : activeMeasurement ? "Saved as they arrive" : w.metrics.missing ? `${w.metrics.completed} of ${w.metrics.requested} requested. Missing answers are not counted as absent mentions.` : `All ${w.metrics.requested} requested answers`}
                    />
                  </div>}
                  {w.measurement && (measured || !activeScan) && <><VisibilityChart presentation={w.presentation} /><PromptTable rows={w.presentation.prompts} collecting={activeMeasurement?.id === w.measurement.id} evidence={openEvidence} groups={p!.topics.some((topic) => topic.status === "active") ? p!.topics.filter((topic) => topic.status === "active").map((topic) => ({ name: topic.name, prompts: topic.prompts })) : undefined} /></>}
                  {measured && <div className="analytics-grid"><AnswerDistribution presentation={w.presentation} collected={w.metrics.completed} requested={w.metrics.requested} missing={w.metrics.missing} collecting={activeMeasurement?.id === w.measurement?.id} evidence={openEvidence} /><CitationComparison projectId={p!.id} ownDomain={p!.domain} rows={[ownWebsite!,...w.competitors]} evidence={openEvidence} openCompetitors={() => changePage("Competitors")} /></div>}
                  <CheckHistory jobs={w.jobs} currentId={w.measurement?.id} recheck={measured ? { disabled: !!activeScan, start: () => setJobDialog("recheck") } : undefined} note={!comparison && w.jobs.find(completedBrandMeasurement)?.id === w.measurement?.id ? w.comparison?.message : undefined} topics={Object.fromEntries(p!.topics.map((topic) => [topic.id, topic.name]))} />
                </>
              )}
              {page === 'Brand' && <BrandSettings key={p!.id} project={p!} refresh={refresh} onEditState={setEditState} />}
              {(page === "Prompts" || page === "Topics") && <PromptWorkspace key={p!.id} project={p!} jobs={w.jobs} observations={w.observations} evidence={openEvidence} connected={connected} refresh={refresh} openConnections={openConnections} onEditState={setEditState} runControls={<RunsPanel jobs={runsNeedingAttention(w.jobs, ['discover'])} run={run} />} topics={w.topics} topicCheckAction={topic => topicCheckAction(topic, 'row')} editTopic={(topic, prompts) => setTopicEditor({ topic, prompts })}
                tab={page === 'Topics' ? 'topics' : promptTab} setTab={tab => navigate(() => { if (tab === 'topics') setPage('Topics'); else { setPromptTab(tab); setPage('Prompts'); } })}
                topicsContent={<Topics project={p!} topics={w.topics} openId={topicPage} view={topicView} error={topicError} open={setTopicPage} edit={(topic) => setTopicEditor({ topic })} activeCheck={openTopic && activeTopicCheck(openTopic.id)}
                opportunities={<>
                  <RunsPanel jobs={runsNeedingAttention(topicJobs.filter(job => job.kind === 'diagnose' || job.prepareRecommendations || isActiveCheck(job)))} run={run} />
                  <section className="panel"><Findings key={topicPage} findings={topicOpportunities} projectId={p!.id} run={run} jobs={w.jobs} measurementId={topicView?.measurement?.id}
                    emptyTitle={topicPending ? 'This topic is still being reviewed' : topicAnalysis ? 'No new recommendations for this topic' : 'Find improvements for this topic'}
                    emptyMessage={topicPending ? 'Your saved answers and progress are kept. Follow the check above.' : topicAnalysis ? 'The review did not find a supported change from these answers. You can still explore their sources and target pages.' : 'Check this topic with ChatGPT or OpenRouter to review its answers against your website. Find advice for the whole website in Actions.'}
                    drafts={w.content} openContent={id => navigate(() => { setPage('Content'); setSelectedContent(id); })}
                    createContent={finding => navigate(() => { setContentFinding(finding); setContentTopic(finding.consoleEvidence?.prompt ?? finding.opportunity?.topic ?? finding.title); setJobDialog('content'); })} /></section>
                </>}
                evidence={(topic) => (ids, label) => navigate(() => { setScope(topic.id); setPage("Responses"); setQuery(""); setAnswerStatus('all'); setEvidenceFilter({ ids, label }); })}
                openPrompts={() => navigate(() => { setPromptTab('tracked'); setPage('Prompts'); })} openCompetitors={() => navigate(() => { setScope(topicPage); setPage("Competitors"); setTopicPage(null); })} />} />}
              {page === "Responses" && !lensLoading && (
                <section className="panel answer-browser" aria-label="Collected answers">
                  {evidenceFilter && <div className="evidence-filter"><span>Answers for: {evidenceFilter.label}</span><button className="text-button" onClick={() => setEvidenceFilter(null)}>Show all answers <X size={14} /></button></div>}
                  {(lens ?? w).observations.length > 0 && <div className="response-toolbar">
                    <label className="search">
                      <Search size={15} />
                      <input
                        aria-label="Search answers"
                        placeholder="Search answers"
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                      />
                    </label>
                    <div className="filter-chips" role="group" aria-label="Filter answers by outcome">
                      {answerFilters.map(option => <button key={option.value} type="button" aria-pressed={answerStatus === option.value} onClick={() => setAnswerStatus(option.value)}>{option.label}<span>{option.count}</span></button>)}
                    </div>
                    <Select label="Filter answers by outcome" value={answerStatus} searchable={false}
                      options={answerFilters.map(o => ({value:o.value,label:o.label+' ('+o.count+')'}))}
                      onChange={key => setAnswerStatus(key as typeof answerStatus)}/>
                    <span className="visually-hidden" role="status">{filteredAnswers.length} matching {filteredAnswers.length === 1 ? 'answer' : 'answers'}</span>
                  </div>}
                  {filteredAnswers.length ? (
                    <AnswerList key={JSON.stringify([p?.id, (lens ?? w).measurement?.id, scoped, query, answerStatus, evidenceFilter?.ids])} observations={filteredAnswers} topics={p!.topics} brand={p!.brand} findings={w.findings} openFinding={openOpportunity} summaryAnswers={scopedAnswers} />
                  ) : (
                    <Empty title={(lens ?? w).observations.length ? "No matching answers" : "No collected answers"}>
                      {(lens ?? w).observations.length ? <>Try another search or clear your filters.<br /><button className="text-button" onClick={() => { setQuery(''); setAnswerStatus('all'); setEvidenceFilter(null); }}>Clear filters</button></> : (lens ? lensCheck : activeScan) ? 'Follow this check in Visibility. Saved answers will appear here.'
                        : lens ? 'This topic has no saved answers yet. A topic check asks only its questions.'
                        : <>See who gets recommended and follow the links in each answer.<br /><button className="primary" onClick={measurementAction.action}>{measurementAction.label}</button></>}
                    </Empty>
                  )}
                </section>
              )}
              {page === "Sources" && !lensLoading && (
                <SourceWorkspace key={p!.id + ':' + (scoped ?? '') + ':' + ((lens ?? w).measurement?.id ?? '')} presentation={(lens ?? w).presentation} observations={(lens ?? w).observations} evidence={openEvidence} projectId={p!.id} ownDomain={p!.domain} competitors={p!.competitors} jobs={w.jobs} measurementId={(lens ?? w).measurement?.id} openVisibility={() => changePage('Visibility', lens?.topic.id ?? null)} active={!!(lens ? lensCheck : activeScan)} />
              )}
              {page === "Opportunities" && <>
                <div className="section-tabs" role="group" aria-label="Action views">
                  {([['review','To review'],['drafts','Drafts'],['done','Applied']] as const).map(([value,label]) =>
                    <button key={value} aria-pressed={actionView === value} onClick={() => setActionView(value)}>{label}</button>)}
                </div>
                {actionView === 'drafts' ? <section className="studio-panel action-drafts"><header><h2>Saved drafts</h2>
                  <button className="text-button" onClick={() => changePage('Content')}>Open editor <ArrowRight size={15}/></button></header>
                  {!w.content.length && <Empty title="No saved drafts yet">Choose a change to review, then draft an update for that page.</Empty>}
                  {w.content.map(item => <button key={item.id} onClick={() => navigate(() => { setPage('Content'); setSelectedContent(item.id); })}>
                    <FilePenLine size={17}/>{item.title || item.topic || 'Untitled draft'}<ChevronRight size={15}/></button>)}</section> : <>
                {(analysisMeasurement || omittedSuggestions > 0) && <div className="opportunity-context">
                  {analysisMeasurement && <p className="small">Based on answers from your {shortDate(analysisMeasurement.createdAt)} visibility check.</p>}
                  {omittedSuggestions > 0 && <p className="small">{omittedSuggestions} {omittedSuggestions === 1 ? 'suggestion was' : 'suggestions were'} left out because the supporting evidence could not be verified.</p>}
                  {analysisReceipt?.pagesReviewed !== undefined && <p className="small">{analysisReceipt.pagesReviewed} {analysisReceipt.pagesReviewed === 1 ? 'public page' : 'public pages'} reviewed.</p>}
                  {!!analysisReceipt?.uncertainties?.length && <Disclosure label="Review notes"><ul>{analysisReceipt.uncertainties.map((note, index) => <li key={index}>{note}</li>)}</ul></Disclosure>}
                </div>}
                <RunsPanel jobs={runsNeedingAttention(w.jobs.filter(job => job.kind === 'diagnose' || (job.prepareRecommendations && completedMeasurement(job))))} run={run} title={pausedAnalysis ? 'Continue your saved analysis' : undefined} />
                <section className="panel"><div className="panel-heading"><h2>{actionView === 'done' ? 'Applied changes' : 'Suggested changes'}</h2></div><Findings key={actionView} view={actionView} observations={w.observations} project={p!} findings={opportunities} projectId={p!.id} run={run}
                  emptyTitle={activeAnalysis ? "Your opportunities are on their way" : pausedAnalysis ? "Waiting for the analysis to finish" : analyzed ? "No new recommendations from this check" : "Find your next content opportunity"}
                  emptyMessage={activeAnalysis ? "You can explore your answers while the analysis runs." : pausedAnalysis ? "Your saved answers and progress are kept. Resume the analysis above when you are ready." : analyzed ? "Explore your saved answers and review notes, or add prompts about other questions your customers ask." : measured ? "Find improvements by comparing AI answers with your website. AsCited reads your pages automatically when needed." : 'Start a visibility check to see what AI tells your customers. Recommendations connect those answers to the content on your website.'}
                  emptyAction={!activeAnalysis && !pausedAnalysis ? <button className="primary" onClick={() => analyzed ? changePage('Responses') : !measured ? changePage('Visibility') : canAnalyze ? setJobDialog('diagnose') : openConnections()}>{analyzed ? 'Explore your answers' : !measured ? 'Set up visibility' : canAnalyze ? 'Find opportunities' : 'Connect for analysis'}</button> : undefined}
                  jobs={w.jobs} measurementId={analysisMeasurement?.id}
                  focusedFinding={focusedFinding} onFocused={() => setFocusedFinding(null)}
                  drafts={w.content} openContent={id => navigate(() => { setPage('Content'); setSelectedContent(id); })}
                  createContent={finding => navigate(() => { setContentFinding(finding); setContentTopic(finding.consoleEvidence?.prompt ?? finding.opportunity?.topic ?? finding.title); setJobDialog('content'); })} /></section></>}
              </>}
              {page === "Content" && <>
                <RunsPanel jobs={runsNeedingAttention(w.jobs, ['content', 'revise'])} run={run} />
                <ContentWorkspace drafts={w.content} selected={selectedContent} select={id => { if (id !== selectedContent) navigate(() => setSelectedContent(id)); }} projectId={p!.id} run={run}
                  pending={w.jobs.some(job => job.kind === 'content' && ['queued', 'running'].includes(job.status))}
                  create={() => { setContentFinding(null); setContentTopic(''); setJobDialog('content'); }}
                  revise={draft => { setRevision(draft); setJobDialog('revise'); }}
                  onDraftChange={edit => setUnsavedDraft(edit === null ? null : { projectId: p!.id, ...edit })} />
              </>}
              {page === "Competitors" && !lensLoading && <Competitors topics={p!.topics} project={p!} jobs={w.jobs} scope={lens ? { prompts: lens.topic.prompts, checkId: lens.measurement?.id } : undefined} run={run} activity={job => <Jobs jobs={[job]} run={run} />} review={measurementId => { setCompetitorCheck(measurementId); setJobDialog('competitors'); }} />}
              {page === "Reports" && measured && completedCheck && completedCheck.id === w.measurement?.id && <ReportSummary project={p!} presentation={w.presentation} observations={w.observations} measurementId={completedCheck.id} evidence={openEvidence} />}
              {page === "Reports" && (
                <section className="panel">
                  <div className="panel-heading">
                    <h2>Export your work</h2>
                  </div>
                  <div className="report-overview"><div><h3>{p!.brand}</h3><p>The visibility report uses your latest completed brand-wide check. Project exports also preserve earlier checks and saved drafts. One-off Ask history stays in this workspace and is excluded from exports.</p></div><dl className="evidence-summary" aria-label="Current workspace evidence"><div><dt>Audited pages</dt><dd>{w.presentation.audit.pages}</dd></div><div><dt>Answers in report</dt><dd>{completedCheck ? portableJobResult(completedCheck)?.metrics.completed ?? (completedCheck.id === w.measurement?.id ? w.observations.length : 'Unavailable') : 0}</dd></div><div><dt>Improvements</dt><dd>{w.findingCounts.total}</dd></div><div><dt>Saved drafts</dt><dd>{w.content.length}</dd></div></dl></div>
                  <div className="report-grid">
                    <div>
                      <FileText size={25} />
                      <h3>Evidence and improvement report</h3>
                      <p>
                        See which questions mentioned your brand, which websites were cited, and what changed since a comparable check.
                      </p>
                      <ul className="report-includes"><li>Visibility measurements and their scope</li><li>Page findings and recommended improvements</li><li>Page addresses and steps for following up</li></ul>
                      <div className="button-row">
                        <a
                          className="secondary"
                          href={"/api/projects/" + p!.id + "/report"}
                        >
                          Markdown
                        </a>
                        <a
                          className="secondary"
                          href={
                            "/api/projects/" + p!.id + "/report?format=html"
                          }
                          target="_blank"
                          rel="noreferrer"
                        >
                          Print report
                        </a>
                      </div>
                    </div>
                    <div>
                      <Download size={25} />
                      <h3>Portable project</h3>
                      <p>
                        Your configuration, evidence, improvements and drafts.
                        Credentials are excluded.
                      </p>
                      <ul className="report-includes"><li>Move your project to another installation</li><li>Keep a backup before an update</li><li>Review the file before sharing private work</li></ul>
                      <a
                        className="secondary"
                        href={"/api/projects/" + p!.id + "/export"}
                      >
                        Export project
                      </a>
                    </div>
                  </div>
                  <div className="managed">
                    <h3>Need managed monitoring or a team workspace?</h3>
                    <p>
                      SurfacedBy offers hosted operation. Your local projects
                      remain yours.
                    </p>
                    <a
                      href="https://surfacedby.com"
                      rel="noreferrer"
                      target="_blank"
                    >
                      Explore managed services <ArrowUpRight size={14} />
                    </a>
                  </div>
                </section>
              )}
            </>
          )}
          </ErrorBoundary>
        </main>
      </div>
      {pendingNavigation && !unsavedDraft && <Modal title="Discard unsaved changes?" close={() => setPendingNavigation(null)}><p>Your edits have not been saved. Keep editing to save them, or discard them to continue.</p><div className="button-row"><button className="primary" onClick={() => setPendingNavigation(null)}>Keep editing</button><button className="secondary" onClick={() => { setEditState({ dirty: false, busy: false }); setPendingNavigation(null); pendingNavigation(); }}>Discard changes</button></div></Modal>}
      {pendingNavigation && unsavedDraft && <Modal title="Save your changes?" close={() => setPendingNavigation(null)}><p>You have unsaved changes to this draft.</p>{navigationError && <p className="inline-error" role="alert">{navigationError}</p>}<div className="button-row">
        <button className="primary" disabled={busy} onClick={() => void run(async () => { try { if (unsavedDraft) await api("/projects/" + unsavedDraft.projectId + "/content/" + unsavedDraft.id, { markdown: unsavedDraft.markdown, baseMarkdown: unsavedDraft.baseMarkdown, recoverySession: unsavedDraft.recoverySession }, "PATCH"); setUnsavedDraft(null); setPendingNavigation(null); pendingNavigation(); } catch (failure) { setNavigationError((failure as Error).message); } })}>Save and continue</button>
        <button className="secondary" disabled={busy} onClick={() => void run(async () => { try { if (unsavedDraft) await api("/projects/" + unsavedDraft.projectId + "/content/" + unsavedDraft.id + "/recovery", { session: unsavedDraft.recoverySession }, "DELETE"); setUnsavedDraft(null); setPendingNavigation(null); pendingNavigation(); } catch (failure) { setNavigationError((failure as Error).message); } })}>Discard changes</button>
        {navigationError && <>
          <button className="secondary" disabled={busy} onClick={() => download("ascited-unsaved-draft.md", unsavedDraft.markdown)}>Export my edits</button>
          <button className="secondary" disabled={busy} onClick={() => { setUnsavedDraft(null); setPendingNavigation(null); pendingNavigation(); }}>Leave without saving</button>
        </>}
        <button className="secondary" disabled={busy} onClick={() => setPendingNavigation(null)}>Keep editing</button>
      </div></Modal>}
      {jobDialog && w && p && (
        <JobDialog
          projectRevision={w.projectRevision}
          requestEstimate={requestEstimate}
          preselectedProvider={preselectedProvider}
          kind={jobDialog}
          openConnections={() => { closeJobDialog(); openConnections(); }}
          openPrompts={() => { closeJobDialog(); changePage('Prompts'); }}
          project={p}
          connected={connected}
          revision={revision}
          initialTopic={contentTopic}
          finding={contentFinding}
          measurementJobId={jobDialog === 'competitors' ? competitorCheck : jobDialog === 'diagnose' ? analysisMeasurement?.id : w?.measurement?.id}
          previousMeasurement={(jobDialog === 'diagnose' ? analysisMeasurement : w?.jobs.find(completedBrandMeasurement)) ?? null}
          topicId={jobDialog === "measure" ? jobTopic : null}
          run={run}
          onStarted={job => {
            if (['measure', 'recheck'].includes(job.kind)) { setScope(job.topicId ?? null); setPage('Visibility'); }
            else if (['content', 'revise'].includes(job.kind)) { setPage('Content'); setPendingContent({ projectId: p.id, jobId: job.id }); }
          }}
          close={closeJobDialog}
        />
      )}
      {topicEditor && p && w && <TopicDialog project={p} auditId={w.auditId} revision={w.revision} pageCount={w.presentation.audit.pages} topic={topicEditor.topic} initialPrompts={topicEditor.prompts} close={() => setTopicEditor(null)} saved={async (id) => {
        await refresh(); setTopicEditor(null);
        if (!id) setTopicPage(null);
        else if (!topicEditor.topic && lensPage) setScope(id);
        else if (!topicEditor.topic && page === "Topics") setTopicPage(id);
      }} />}
      {mobileNavigation && <Modal title="Navigate workspace" close={() => setMobileNavigation(false)}><div className="mobile-navigation-menu">
        {mobileGroups.map(group => <div key={group.label}>
          {group.label && <h3>{group.label}</h3>}
          {group.items.map(([label, Icon]) => <button key={label} aria-current={page === label || page === 'Topics' && label === 'Prompts' ? "page" : undefined} onClick={() => { setMobileNavigation(false); changePage(label); }}>
            <Icon size={20} /><span>{pageLabel(label)}</span><ArrowRight size={15} />
          </button>)}
        </div>)}
        <button onClick={() => { setMobileNavigation(false); openConnections(); }}><Link size={20} /><span>Manage connections</span><ArrowRight size={15} /></button>
        <button disabled={busy || refreshing} onClick={() => { setMobileNavigation(false); void refresh(); }}><RefreshCw size={20} /><span>Refresh workspace</span></button>
      </div></Modal>}
    </div>
    </ConnectionReview.Provider>
  );
}
const descriptions: Record<string, string> = {
  "Ask history": "Ask any question once and read each engine's answer. Asks stay out of your rates.",
  Scans: "See which pages are accessible and what needs attention. Website checks use no AI credits.",
  Prompts: "Choose the questions you want your brand to be found for.",
  Visibility: "Measure mentions and citations for the questions that matter.",
  Responses: "Compare how each platform answered the same question.",
  Sources: "Inspect the pages linked in collected answers.",
  Opportunities: "Changes worth making, with the questions and sources behind each one.",
  Content: "Create useful content with research, source links and a review before publishing.",
  Competitors: "Compare the names AI recommends and the websites it cites.",
  Reports: "Compare checks that used the same questions and settings.",
  Topics: "Group questions toward one goal and follow their mentions, citations and target pages.",
  Brand: "Manage this website's identity, audience and comparison list.",
  Settings: "Connections, schedules, privacy and updates for all your brands.",
};
function WorkflowRow({
  n,
  title,
  description,
  done,
  onClick,
  disabled = false,
}: {
  n: string;
  title: string;
  description: string;
  done: boolean;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button className="workflow-row" onClick={onClick} disabled={disabled}>
      <span className={done ? "step done" : "step"}>
        {done ? <Check size={16} /> : n}
      </span>
      <span>
        <strong>{title}</strong>
        <small>{description}</small>
      </span>
      <ArrowRight size={16} />
    </button>
  );
}
