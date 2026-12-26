import { useReviewedConnection } from "./ConnectionReview";
import { useEffect, useState, useRef } from "react";
import { ModelSelector } from "./WorkflowControls";
import { MessagesSquare, Link, Lightbulb, FileText, FilePenLine, ArrowUpRight, ChevronDown, Check, ArrowRight, Sparkles } from "lucide-react";
import { shortDate, usd } from "./format";
import { multiplyUsd } from "../server/usd";
import { deepseekAnswerEstimate, deepseekCheckBudget } from "../server/deepseek-pricing";
import { api } from "./api";
import { Select } from "./Select";
import { FormFeedback, useFormFeedback } from "./FormFeedback";
import { ProviderIcon, providerOptions } from "./provider-ui";
import { SiteIcon } from "./SiteIcon";
import { targetDomain } from "./finding-groups";
import { Dialog as Modal } from './ui/Dialog';
import type { Project, Job, Finding, Model, Provider } from "../server/contracts";

export function JobDialog({
  requestEstimate,
  preselectedProvider,
  kind,
  project,
  connected,
  revision,
  initialTopic,
  finding,
  measurementJobId,
  previousMeasurement,
  run,
  close,
  openConnections,
  openPrompts,
  onStarted,
  topicId,
  projectRevision,
}: {
  requestEstimate?: number;
  preselectedProvider?: Provider;
  kind: Job["kind"];
  project: Project;
  connected: Record<string, boolean>;
  revision: any;
  initialTopic: string;
  finding: Finding | null;
  measurementJobId?: string;
  previousMeasurement: Job | null;
  run: (f: () => Promise<unknown>) => Promise<void>;
  close: () => void;
  openConnections: () => void;
  openPrompts: () => void;
  onStarted: (job: Job) => void;
  topicId: string | null;
  projectRevision: string;
}) {
  const [review] = useState(() => ({ projectRevision, measurementJobId, previousMeasurement }));
  const topic = project.topics.find(item => item.id === topicId);
  const changed = review.projectRevision !== projectRevision ||
    (topicId && (!topic || topic.status === 'closed' || !topic.prompts.length)) ||
    (kind === 'diagnose' && review.measurementJobId !== measurementJobId) ||
    (kind === 'recheck' && review.previousMeasurement?.id !== previousMeasurement?.id);
  const managedDraft = kind === 'content' && finding?.kind === 'console';
  const newResource = managedDraft ? finding.consoleEvidence?.action === 'content_create' : finding?.opportunity?.type === 'new_content';
  const choices: Provider[] = managedDraft ? ['console'] :
    ["diagnose", "content", "revise", "competitors"].includes(kind)
        ? ["chatgpt", "console", "openrouter"]
        : ["chatgpt", "console", "dataforseo", "openrouter", "deepseek"];
  const baseline = kind === 'recheck' ? previousMeasurement : null;
  const initialProvider: Provider = baseline?.provider ?? preselectedProvider ?? choices.find((p) => connected[p]) ?? choices[0];
  const [provider, setProvider] = useState<Provider>(
      initialProvider,
    ),
    [models, setModels] = useState<(Model & { previous?: boolean })[]>([]),
    [model, setModel] = useState(""),
    [platform, setPlatform] = useState(baseline?.platform ?? (initialProvider === "deepseek" ? "deepseek" : "chat_gpt")),
    [consolePlatforms, setConsolePlatforms] = useState<{ key: string; name: string; enabled: boolean }[]>([]),
    [loading, setLoading] = useState(false),
    [budget, setBudget] = useState(0),
    budgetEdited = useRef(false),
    [contentMode, setContentMode] = useState<'article' | 'page_update'>(finding && !newResource ? 'page_update' : 'article'),
    [discoveryError, setDiscoveryError] = useState(""),
    [discoveryRevision, setDiscoveryRevision] = useState(0),
    [submitting, setSubmitting] = useState(false);
  // DeepSeek is paid per answer: suggest a budget that lets the whole check finish, until the person edits it.
  const questionCount = (topic ? topic.prompts : project.prompts).length;
  const connection = useReviewedConnection(kind === 'audit' ? undefined : provider);
  const missingPrice = kind !== 'audit' && provider === 'dataforseo' && !(requestEstimate && Number.isFinite(requestEstimate) && requestEstimate > 0);
  const deepseekModel = provider === "deepseek" && ['measure', 'recheck'].includes(kind) ? models.find((entry) => entry.id === model) : undefined;
  const deepseekWorst = deepseekModel ? deepseekAnswerEstimate(deepseekModel, 1700, 4096) : null;
  useEffect(() => {
    if (deepseekModel && !budgetEdited.current) setBudget(deepseekCheckBudget(questionCount, deepseekModel));
  }, [deepseekModel?.id, questionCount]);
  // A lost response must not turn retrying the same approval into another paid run.
  const submission = useRef<{ fingerprint: string; key: string } | null>(null);
  const feedback = useFormFeedback(), { setError } = feedback;
  useEffect(() => {
    let stopped = false;
    setModels([]);
    setModel("");
    setConsolePlatforms([]);
    setDiscoveryError("");
    setLoading(false);
    if (kind === "audit" || !connected[provider])
      return;
    setLoading(true);
    if (provider === 'console') {
      void api('/providers/console/capabilities').then((capability) => {
        if (stopped) return;
        if (["content", "revise", "competitors", "diagnose"].includes(kind)) {
          const operation = kind === "competitors" ? "competitors" : kind === "diagnose" ? "local_opportunities" : "content";
          if (!capability.operations?.includes(operation) || operation === "content" && !capability.content_available)
            setDiscoveryError(managedDraft ? "Drafts are unavailable on this SurfacedBy connection." : "This task is unavailable on this SurfacedBy connection. Choose ChatGPT or OpenRouter.");
          return;
        }
        const enabled = (capability.platforms ?? []).filter((p: any) => p.enabled === true);
        setConsolePlatforms(enabled);
        if (!enabled.some((p: any) => p.key === platform)) setPlatform(baseline ? '' : enabled[0]?.key ?? '');
        if (!enabled.length) setDiscoveryError('No answer platforms are available on this connection.');
      }).catch((e) => { if (!stopped) setDiscoveryError(e.message); }).finally(() => { if (!stopped) setLoading(false); });
      return () => { stopped = true; };
    }
    if (provider === 'dataforseo' && !['chat_gpt', 'gemini', 'perplexity'].includes(platform)) {
      setPlatform(baseline ? '' : 'chat_gpt');
      setLoading(false);
      return;
    }
    if (!platform) { setLoading(false); return; }
    void api<(Model & { previous?: boolean })[]>("/providers/" + provider + "/models?platform=" + platform + (baseline ? '&previousCheck=' + baseline.id : ''))
      .then((ms) => {
        if (!stopped) {
          setModels(ms);
          setModel(baseline ? ms.find(entry => entry.previous)?.id ?? '' : ms[0]?.id ?? "");
          if (!ms.length) setDiscoveryError("No supported models are available on this connection.");
        }
      })
      .catch((e) => {
        if (!stopped) setDiscoveryError(e.message);
      })
      .finally(() => {
        if (!stopped) setLoading(false);
      });
    return () => {
      stopped = true;
    };
  }, [provider, platform, connected[provider], connection.expectedConnections[provider], discoveryRevision]);
  if (changed && !submitting) return (
    <Modal title="Review the latest changes" close={close}>
      <p role="alert">Your website, prompts or results changed while this window was open. Close it and review the updated details before starting.</p>
      <button className="primary" onClick={close}>Back to workspace</button>
    </Modal>
  );
  if (['measure', 'recheck'].includes(kind) && !project.prompts.length) return <Modal title="Choose what to check" close={close}><div className="empty"><MessagesSquare size={30} /><h3>Let's find your first prompts</h3><p>We can suggest questions from your website, or you can add your own. Choose a few to start measuring how AI recommends your brand.</p><button className="primary" onClick={openPrompts}><Sparkles size={16} />Discover prompts<ArrowRight size={16} /></button></div></Modal>;
  if (kind !== "audit" && !choices.some((choice) => connected[choice])) return <Modal title="Connect a provider to continue" close={close}><div className="empty"><Link size={25} /><h3>Choose a connection for this task</h3><p>{managedDraft ? 'Reconnect SurfacedBy to draft this change from your saved report.' : 'ChatGPT powers AI work through your plan. Other providers are optional. Website health checks work without any connection.'}</p><button className="primary" onClick={openConnections}>Open connections <ArrowRight size={15} /></button></div></Modal>;
  return (
    <Modal
      title={
        kind === "audit"
          ? "Check website health"
          : kind === "revise"
            ? "Revise content"
          : kind === "content"
            ? finding ? newResource ? "Draft a new resource" : "Draft a page improvement" : "Create content"
            : kind === "competitors"
              ? "Review competitor evidence"
            : kind === "diagnose"
              ? "Find opportunities to improve"
              : kind === 'recheck' ? 'Recheck AI visibility' : topic ? 'Check ' + topic.name : "Measure AI visibility"
      }
      close={close}
      dismissible={!submitting}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (connection.changed || missingPrice || submitting || loading || discoveryError) return;
          const d = new FormData(e.currentTarget);
          setSubmitting(true);
          setError("");
          void run(async () => {
            try {
              const request = {
              projectId: project.id,
              expectedProjectRevision: review.projectRevision,
              kind,
              ...(kind !== "audit"
                ? { provider, model: model || undefined, platform }
                : {}),
              maxCostUsd: kind === "audit" || provider === "chatgpt" ? 0 : budget,
              topic: managedDraft ? initialTopic : d.get("topic") ?? undefined,
              ...(kind === 'content' ? { contentMode, ...(finding ? { findingId: finding.id } : {}) } : {}),
              ...(kind === 'revise' ? { contentId: revision.id, revisionInstructions: d.get('instructions') } : {}),
              ...(kind === 'competitors' || kind === 'diagnose' ? { measurementJobId } : {}),
              ...(topic ? { topicId: topic.id } : {}),
              render: d.get("render") === "on",
              webSearch: true,
              ...(['measure', 'recheck'].includes(kind) && ['chatgpt', 'openrouter'].includes(provider) ? { prepareRecommendations: true } : {}),
              maxPages: kind === "audit" ? Number(d.get("maxPages")) : 100,
              };
              const fingerprint = JSON.stringify(request);
              if (submission.current?.fingerprint !== fingerprint) submission.current = { fingerprint, key: crypto.randomUUID() };
              const started = await api<Job>("/jobs", { ...request, expectedConnections: connection.expectedConnections }, "POST", submission.current.key);
              onStarted(started);
            close(); } catch (failure) { setError(failure); }
          }).finally(() => setSubmitting(false));
        }}
      >
        {kind === "audit" ? (
          <div>
            Retrieve public pages from this website. Provider accounts are not
            required.
            <details className="advanced-settings"><summary>Audit options <ChevronDown size={16} /></summary><div className="advanced-fields"><label>
              Pages per audit
              <input
                name="maxPages"
                {...feedback.field("maxPages")}
                type="number"
                min="1"
                max="100000"
                defaultValue="100"
                required
              />
            </label>
            <label className="checkbox-field">
              <input type="checkbox" name="render" /> Render pages that need
              JavaScript
            </label>
            </div></details>
          </div>
        ) : (
          <>
            {kind === 'diagnose' && previousMeasurement && <p className="small">Reviews answers collected {shortDate(previousMeasurement.createdAt)} alongside {provider === 'console' ? 'freshly read website pages.' : 'your audited pages.'}</p>}
            {kind === 'content' && finding && <section className="draft-origin" aria-label="Selected opportunity">
              <span className="draft-origin-icon"><Lightbulb size={19} /></span><div><strong>{finding.title}</strong>{targetDomain(finding.targetUrl) && <a href={finding.targetUrl} target="_blank" rel="noreferrer"><SiteIcon projectId={project.id} domain={targetDomain(finding.targetUrl)!} size={18} /><span>{newResource ? 'View context page' : 'View the existing page'}</span><ArrowUpRight size={13} /></a>}</div>
              <p>{newResource ? 'Create a separate resource supported by your website and saved answers.' : 'Draft focused copy for this improvement.'}</p>
            </section>}
            {kind === 'content' && finding && !managedDraft && !newResource && <fieldset className="content-purpose"><legend>What would you like to write?</legend>{[
              { value: 'page_update' as const, title: 'Improve this page', detail: 'Focused copy for the existing page', Icon: FilePenLine },
              { value: 'article' as const, title: 'Write a new article', detail: 'A separate article informed by this opportunity', Icon: FileText },
            ].map(({ value, title, detail, Icon }) => <label key={value} className={contentMode === value ? 'selected' : ''}><input type="radio" name="contentMode" value={value} checked={contentMode === value} onChange={() => setContentMode(value)} /><Icon size={21} /><span><strong>{title}</strong><small>{detail}</small></span><Check size={16} aria-hidden="true" /></label>)}</fieldset>}
            <label>
              Connection
              <Select label="Connection" {...feedback.field("provider")} value={provider} placeholder="Choose a connected provider" options={providerOptions(connected, choices)} onChange={(value) => { setProvider(value as Provider); setPlatform(value === baseline?.provider ? baseline.platform : value === 'deepseek' ? 'deepseek' : 'chat_gpt'); setError(""); }} />
            </label>
            <p className="small">
              {kind === "competitors" ? "Reviews your saved answers and website evidence. No visibility questions are asked again. Your connection's usage limits or charges apply." : provider === "chatgpt"
                ? "Uses your ChatGPT plan within its limits. Answers can differ from the ChatGPT website."
                : provider === "console"
                  ? kind === "content" ? "A researched draft with source links and review notes. Pay as you go, within your approved maximum." : kind === "diagnose" ? "Find useful page improvements and new content ideas from your saved evidence. Pay as you go, within your approved maximum." : "Managed measurement and analysis through one connection. Pay as you go."
                  : provider === "dataforseo"
                    ? "Collect visibility evidence for local analysis. Provider charges apply."
                    : provider === "deepseek"
                      ? "Checks answers from DeepSeek with web search. Recommendations use your other connections. DeepSeek usage charges apply."
                      : "Checks answers from your chosen model. OpenRouter usage charges apply."}
            </p>
            {topic && <p className="small" role="note">Asks this topic's {topic.prompts.length} {topic.prompts.length === 1 ? 'question' : 'questions'}. Your other {project.prompts.length - topic.prompts.length} are not asked. The answers count in this topic and in your brand's check history, where this check shows as a partial check.</p>}
            {provider === 'console' && ['measure', 'recheck'].includes(kind) && !loading && !discoveryError && <p className="small">
              Runs a managed visibility check with answers and analysis for your selected questions. The estimate covers the full check.
            </p>}
            {!connected[provider] && (
              <p role="alert">{baseline ? 'The previous connection is unavailable. Reconnect it in Settings or choose another connection.' : 'Connect this provider in Settings first.'}</p>
            )}
            {baseline && connected[provider] && !loading && !discoveryError && <p className="small" role="status">{provider === baseline.provider && platform === baseline.platform && (provider === 'console' || models.some(entry => entry.id === model && entry.previous)) && (provider !== 'chatgpt' || baseline.webSearch !== false) ? 'Uses the previous provider and answer settings. Changes to your questions or website settings start a separate comparison.' : !model && provider !== 'console' ? 'Choose an available model. Different answer settings start a separate comparison.' : 'Different answer settings start a separate comparison.'}</p>}
            {["dataforseo", "console"].includes(provider) && ['measure', 'recheck'].includes(kind) && (
              <label>
                Answer platform
                <Select label="Answer platform" {...feedback.field("platform")} value={platform} options={(provider === "console" ? consolePlatforms : [{ key: "chat_gpt", name: "ChatGPT" }, { key: "gemini", name: "Gemini" }, { key: "perplexity", name: "Perplexity" }]).map((platform) => ({ value: platform.key, label: platform.name, icon: <ProviderIcon provider={platform.key} size={18} /> }))} onChange={setPlatform} />
              </label>
            )}
            {provider !== "console" && (
              <ModelSelector
                models={models}
                value={model}
                onChange={setModel}
                loading={loading}
                validation={feedback.field("model")}
              />
            )}
            {discoveryError && <div className="button-row"><p className="inline-error" role="alert">{discoveryError}</p><button type="button" className="secondary" disabled={loading || submitting} onClick={() => setDiscoveryRevision(value => value + 1)}>Retry availability check</button></div>}
            {kind === "content" && (
              <label>
                {finding ? 'Focus of the draft' : 'Topic'}
                <input
                  name="topic"
                  readOnly={managedDraft}
                  defaultValue={initialTopic}
                  {...feedback.field("topic")}
                  required
                  placeholder="What should this content help readers understand?"
                />
              </label>
            )}
            {kind === 'revise' && <label>What should change?<textarea name="instructions" {...feedback.field("revisionInstructions")} required minLength={3} maxLength={2000} rows={4} placeholder="Describe the improvement. Supported facts and citations will be checked again." /></label>}
            {['measure', 'recheck'].includes(kind) && ['chatgpt', 'openrouter'].includes(provider) && <p className="small">Your check also reviews your website and prepares recommendations from {topic ? "this topic's answers" : 'the answers'}. You can explore saved answers while it works.{provider === 'openrouter' ? ' Answer collection and recommendations share the total budget below.' : ' It uses your connected ChatGPT account.'}</p>}
            {provider !== "chatgpt" && (
              <label>
                Approved run budget (USD)
                <input
                  type="number"
                  {...feedback.field("maxCostUsd")}
                  min="0.01"
                  step="0.01"
                  required
                  value={budget || ""}
                  onChange={(e) => { budgetEdited.current = true; setBudget(Number(e.target.value)); }}
                />
                <small>
                  {provider === "dataforseo"
                    ? <>{!missingPrice && requestEstimate && <>Your estimate is {usd(requestEstimate)} per answer, {usd(multiplyUsd(requestEstimate, questionCount))} for {questionCount === 1 ? 'one prompt' : questionCount + ' prompts'}. </>}The check pauses if the next estimate exceeds your remaining budget. Actual charges can be higher. Set a limit with DataForSEO too.</>
                    : deepseekWorst !== null
                    ? `Suggested for ${questionCount} ${questionCount === 1 ? "question" : "questions"}. Allow up to ${usd(Math.ceil(deepseekWorst * 100) / 100)} per answer. The check pauses before exceeding your limit; actual usage may cost less.`
                    : "The workflow stops before a step that exceeds its estimated budget."}
                </small>
              </label>
            )}
          </>
        )}
        {missingPrice && <p role="alert">Set your estimated price per answer in <button type="button" className="text-button" onClick={openConnections}>DataForSEO settings</button> before starting a paid check.</p>}
        {connected[provider] && connection.notice}
        <FormFeedback feedback={feedback} />
        <button
          className="primary"
          disabled={
            connection.changed || missingPrice || submitting ||
            loading ||
            !!discoveryError ||
            (provider === 'console' && ['measure', 'recheck'].includes(kind) && !platform) ||
            (kind !== "audit" &&
              (!connected[provider] ||
                (provider !== "console" && !model) ||
                (["measure", "recheck"].includes(kind) &&
                  !project.prompts.length)))
          }
        >
          {submitting
            ? "Starting..."
            : kind === "audit"
              ? "Start website health check"
              : kind === 'content' ? contentMode === 'page_update' ? 'Draft page copy' : 'Create draft' : kind === 'revise' ? 'Revise draft' : kind === 'diagnose' ? 'Find opportunities' : kind === 'competitors' ? 'Review competitors' : kind === 'recheck' ? 'Recheck visibility' : 'Start visibility check'}
        </button>
      </form>
    </Modal>
  );
}
