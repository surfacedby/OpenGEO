import { useReviewedConnection } from './ConnectionReview';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowRight, Flag, Globe, LoaderCircle, MessagesSquare, Plus, Save, Search, Sparkles } from 'lucide-react';
import type { Topic, Job, Project, Provider, PromptSource } from '../server/contracts';
import { promptKey } from '../server/prompt-origins';
import type { PublicObservation as Observation } from '../server/public-results';
import type { TopicSummary } from '../server/topics';
import { api, RequestError } from './api';
import { QuestionRows, QuestionSaveButton, type QuestionRow } from './QuestionRows';
import { FormFeedback, useFormFeedback } from './FormFeedback';
import { Select } from './Select';
import { platformLabel, ProviderIcon, providerOptions } from './provider-ui';
import { OutcomeStrip } from './ui/OutcomeStrip';
import { Guide } from './ui/Guide';
import { EmptyState, Section, Tabs, Toolbar } from './ui/Primitives';
import { focusResults } from './ui/focusResults';
import type { EditState } from './useCloseProtection';
import { PromptGroups, type PromptGroup, type TopicCheckAction } from './Topics';
import { SearchConsolePrompts } from './SearchConsolePrompts';
import { PromptSearches } from './PromptSearches';
import { dateTime } from './format';
import { targetDomain } from './finding-groups';
import { promptPatch, promptRows, promptSnapshot, selectedOrigins } from './prompt-edit';
import { useSuggestionAccess } from './useConsoleCapabilities';
import { promptResults } from './prompt-results';
import { availableMeasures, matching } from './visibility-model';

type Suggestion = { text: string; sources?: { url: string; title: string }[] };
export type PromptTab = 'tracked' | 'suggested' | 'searches' | 'topics' | 'google';
const originLabels: Record<PromptSource | 'unknown', string> = {
  manual: 'Added manually', suggestion: 'From AI suggestions', search_console: 'From Search Console',
  ai_search: 'From an AI search', ask: 'From Ask', unknown: 'Source not recorded',
};

/** The same durable discovery jobs power setup and later prompt selection. */
export function PromptWorkspace({ project, jobs, connected, refresh, openConnections, runControls, onEditState, topics, topicCheckAction, editTopic, observations, evidence, tab, setTab, topicsContent }: {
  project: Project; jobs: Job[]; connected: Record<string, boolean>; refresh: () => Promise<void>;
  openConnections: () => void; runControls: ReactNode;
  onEditState: (state: EditState) => void;
  topics: TopicSummary[]; topicCheckAction: (topic: Topic) => TopicCheckAction | null; editTopic: (topic: Topic | null, prompts?: string[]) => void;
  observations: Observation[]; evidence: (ids: string[], label: string) => void;
  tab: PromptTab; setTab: (tab: PromptTab) => void; topicsContent: ReactNode;
}) {
  const options = providerOptions(connected, ['chatgpt', 'console', 'openrouter']);
  const [provider, setProvider] = useState<Provider>(options[0]?.value as Provider ?? 'chatgpt');
  const [budget, setBudget] = useState(''), [busy, setBusy] = useState(false), [message, setMessage] = useState('');
  const [editing, setEditing] = useState(false), [query, setQuery] = useState(''), [filter, setFilter] = useState<string | null>(null);
  const content = useRef<HTMLDivElement>(null);
  const [rows, setRows] = useState<QuestionRow[]>(() => promptRows(project));
  const original = useRef(rows);
  const baseline = useRef(promptSnapshot(project));
  const [origin, setOrigin] = useState('');
  const origins = new Map(project.promptOrigins?.map(row => [row.text, row.source]));
  const channels = [...new Set(project.prompts.map(text => origins.get(text) ?? 'unknown'))];
  const activeOrigin = channels.length > 1 && channels.some(value => value === origin) ? origin : '';
  const connection = useReviewedConnection(tab === 'suggested' ? provider : undefined);
  const access = useSuggestionAccess(provider, tab === 'suggested' && connected[provider]);
  const [picks, setPicks] = useState(new Map<string, string[]>());
  const [topicSelection, setTopicSelection] = useState<string[]>([]);
  const [suggestionRun, setSuggestionRun] = useState('');
  const request = useRef<string | null>(null), feedback = useFormFeedback();
  const inFlight = useRef(false);
  const discovery = jobs.find(job => job.kind === 'discover' && ['queued', 'running', 'paused'].includes(job.status));
  const completedDiscoveries = jobs.filter(job => job.kind === 'discover' && job.status === 'completed');
  const selectedDiscovery = completedDiscoveries.find(job => job.id === suggestionRun) ?? completedDiscoveries[0];
  const trackedQuestions = new Set(project.prompts.map(promptKey));
  const selected = (selectedDiscovery ? picks.get(selectedDiscovery.id) ?? [] : []).filter(text => !trackedQuestions.has(promptKey(text)));
  function chooseSuggestion(text: string, include: boolean) {
    // A newer discovery can finish while reviewing this list. Keep each list's selections separate.
    const id = selectedDiscovery.id;
    setSuggestionRun(id);
    setPicks(current => new Map(current).set(id, include ? [...selected, text] : selected.filter(item => item !== text)));
  }
  const reading = discovery?.auditJobId ? jobs.find(job => job.id === discovery.auditJobId) : undefined;
  const suggestions = (selectedDiscovery?.result as { questions?: Suggestion[] } | undefined)?.questions ?? [];
  const pending = Boolean(discovery);
  const [importState, setImportState] = useState({ dirty: false, busy: false });
  const onPending = useCallback((busy: boolean, dirty: boolean) => setImportState({ busy, dirty }), []);
  const dirty = editing && JSON.stringify(rows) !== JSON.stringify(original.current);
  useEffect(() => { onEditState({ dirty: dirty || importState.dirty, busy: busy || importState.busy }); return () => onEditState({ dirty: false, busy: false }); }, [dirty, busy, importState, onEditState]);
  function editPrompts() {
    original.current = promptRows(project);
    baseline.current = promptSnapshot(project);
    setRows(original.current.length ? original.current : [{ id: crypto.randomUUID(), text: '', selected: true, source: 'manual' }]);
    setEditing(true);
    feedback.setError('');
    setMessage('');
  }
  async function savePrompts() {
    if (JSON.stringify(baseline.current) !== JSON.stringify(promptSnapshot(project)))
      throw new Error('This list changed while you were editing. Copy your edits, cancel and reopen the updated list.');
    let patch;
    try { patch = promptPatch(original.current, rows, project.topics); }
    catch (failure) {
      const message = (failure as Error).message;
      throw new RequestError(message, [{ path: ['prompts'], message }]);
    }
    await api('/projects/' + project.id, { ...patch, promptOrigins: selectedOrigins(rows), expectedPrompts: baseline.current }, 'PATCH');
    setQuery(''); setFilter(null); setOrigin(''); setResultFilter('all'); setTopicSelection([]);
    setEditing(false);
    setMessage(patch.prompts.length ? 'Prompts saved. Your next visibility check will use this list.' : 'No prompts tracked. Add a question to run a visibility check.');
  }
  async function perform(action: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true); feedback.setError(''); setMessage('');
    try { await action(); await refresh(); } catch (error) { feedback.setError(error); }
    finally { inFlight.current = false; setBusy(false); }
  }
  const activeTopics = useMemo(() => project.topics.filter(topic => topic.status === 'active'), [project.topics]);
  const topicsByPrompt = useMemo(() => {
    const index = new Map<string, Topic[]>();
    for (const topic of activeTopics) {
      for (const text of new Set(topic.prompts)) index.set(text, [...(index.get(text) ?? []), topic]);
    }
    return index;
  }, [activeTopics]);
  const groups = useMemo(() => {
    if (!activeTopics.length) return [];
    const summaries = new Map(topics.map(summary => [summary.id, summary]));
    const rows: PromptGroup[] = activeTopics.map(topic => ({
      id: topic.id, name: topic.name, prompts: [...new Set(topic.prompts)], topic, summary: summaries.get(topic.id),
    }));
    const loose = [...new Set(project.prompts)].filter(text => !topicsByPrompt.has(text));
    if (loose.length) rows.push({ id: 'loose', name: 'No topic', prompts: loose, topic: null });
    return rows;
  }, [activeTopics, project.prompts, topics, topicsByPrompt]);
  const activeFilter = groups.find(group => group.id === filter)?.id ?? null;
  const [requestedResult, setResultFilter] = useState<'all' | 'answered' | 'cited' | 'unanswered'>('all');
  const resultFilter = observations.length ? requestedResult : 'all';
  const results = useMemo(() => promptResults(observations), [observations]);
  const filtering = Boolean(resultFilter !== 'all' || activeFilter || activeOrigin || query.trim());
  function showGroup(id: string | null) {
    setFilter(id); setQuery(''); setOrigin(''); setResultFilter('all');
    focusResults(content.current);
  }
  const tracked = [...new Set(project.prompts)];
  const filtered = tracked.filter(text => {
    const result = results.get(text);
    if ((resultFilter === "unanswered" && result) || (resultFilter === "answered" && !result) || (resultFilter === "cited" && !result?.citations)) return false;
    if (activeOrigin && activeOrigin !== (origins.get(text) ?? 'unknown')) return false;
    const matches = topicsByPrompt.get(text) ?? [];
    if (activeFilter && (activeFilter === 'loose' ? matches.length > 0 : !matches.some(topic => topic.id === activeFilter))) return false;
    return text.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase());
  });
  const metrics = availableMeasures(observations);
  const showRecommendations = metrics.includes('recommendationRate');
  const countsNames = metrics.includes('namedRate');
  const platformMetric = showRecommendations ? 'recommendationRate' : countsNames ? 'namedRate' : 'mentionRate';
  const answerPlatforms = useMemo(() => {
    const index = new Map<string, Set<string>>();
    for (const answer of matching(observations, platformMetric)) {
      const platforms = index.get(answer.prompt) ?? new Set<string>();
      platforms.add(answer.platform);
      index.set(answer.prompt, platforms);
    }
    return index;
  }, [observations, platformMetric]);
  const selectedPrompts = topicSelection.filter(prompt => project.prompts.includes(prompt));
  const answered = tracked.filter(text => results.has(text)).length;
  function renderPrompts(prompts: string[]) {
    return <ol className="tracked-prompt-list">{prompts.map(text => {
      const result = results.get(text);
      const engines = [...(answerPlatforms.get(text) ?? [])];
      const source = origins.get(text);
      const names = [source && originLabels[source], ...(topicsByPrompt.get(text) ?? []).map(topic => topic.name)].filter(Boolean).join(' · ');
      return <li key={text}><label className="tracked-prompt-choice"><input type="checkbox" aria-label={'Select prompt: ' + text} checked={selectedPrompts.includes(text)} onChange={event => setTopicSelection(current => event.target.checked ? [...new Set([...current, text])] : current.filter(prompt => prompt !== text))} /><span className="prompt-glyph"><MessagesSquare size={16} /></span><span>{text}{names && <small>{names}</small>}</span></label>
        {!!engines.length && <span className="prompt-platforms" aria-label={(showRecommendations ? 'Recommended by ' : countsNames ? 'Mentioned by ' : 'Present on ') + engines.map(platformLabel).join(', ')} role="img">
          {engines.map(platform => <span key={platform} title={platformLabel(platform)}><ProviderIcon provider={platform} size={17} /></span>)}
        </span>}
        <div className="prompt-result">{result ? <><button className="text-button" aria-label={'View answers for prompt: ' + text} onClick={() => evidence(result.ids, text)}>{result.ids.length} {result.ids.length === 1 ? 'answer' : 'answers'}<ArrowRight size={14} /></button><span>{result.mentions} {countsNames ? (result.mentions === 1 ? 'mention' : 'mentions') : 'with your brand or site'} / {result.citations} {result.citations === 1 ? 'citation' : 'citations'}</span></> : <span>No answer in this check</span>}</div>
      </li>;
    })}</ol>;
  }
  return <>
    <Tabs label="Prompts" panelId="prompt-content" value={tab} onChange={value => {
      if (importState.busy || importState.dirty) { feedback.setError('Finish importing or clear your selected queries before switching tabs.'); return; }
      if (busy || dirty) { feedback.setError('Save or cancel your prompt changes before switching tabs.'); return; }
      feedback.setError(''); setMessage(''); setEditing(false);
      if (value === 'tracked') { setOrigin(''); setResultFilter('all'); setFilter(null); setQuery(''); }
      setTab(value);
    }} items={[{ value: 'tracked', label: 'Tracked prompts', count: tracked.length }, { value: 'topics', label: 'Topics', icon: Flag, count: activeTopics.length }, { value: 'suggested', label: 'Suggested by AI', icon: Sparkles }, { value: 'searches', label: 'AI searches', icon: Search }, { value: 'google', label: 'Search Console', icon: Globe }]} />
    <FormFeedback feedback={feedback} />{message && <p role="status" className="save-notice">{message}</p>}
    <div ref={content} id="prompt-content" role="tabpanel" aria-label={tab === 'google' ? 'Search Console' : tab === 'topics' ? 'Topics' : tab === 'tracked' ? 'Tracked prompts' : tab === 'searches' ? 'AI searches' : 'Suggested by AI'} tabIndex={0}>
    {tab === 'google' ? <SearchConsolePrompts key={project.id} project={project} refresh={refresh} onPending={onPending} /> : tab === 'topics' ? topicsContent : tab === 'searches' ? <PromptSearches key={project.id} project={project} refresh={refresh} onPending={onPending} observations={observations} evidence={evidence} /> : tab === 'tracked' ? <>
      <Section className="prompt-panel" title={!editing && project.prompts.length ? !observations.length ? 'Your tracked prompts' : showRecommendations ? 'Who recommends you?' : countsNames ? 'Who mentions you?' : 'Where do you appear?' : undefined}>
      {!editing && !!observations.length && !!tracked.length && <OutcomeStrip label="Filter questions by result" value={resultFilter} select={setResultFilter} total={tracked.length} options={[
        { value: 'all', label: 'Unique questions', count: tracked.length },
        { value: 'answered', label: 'With answers', count: answered, tone:'purple' },
        { value: 'cited', label: 'Cited your site', count: tracked.filter(text => results.get(text)?.citations).length, tone:'blue' },
        { value: 'unanswered', label: 'Without answers', count: tracked.length - answered, tone:'amber' },
      ]}/>}
      {!editing && project.prompts.length > 0 && <Toolbar actions={<button className="secondary" disabled={busy} onClick={editPrompts}><Plus size={15} />Add or edit prompts</button>}>
        <label className="search"><Search size={16} /><input aria-label="Search tracked prompts" placeholder="Find a prompt..." value={query} onChange={event => setQuery(event.target.value)} /></label>
        {!!groups.length && <Select compact searchable={groups.length > 8} label="Prompt topic" value={activeFilter ?? ''} onChange={id => setFilter(id || null)}
          options={[{ value: '', label: 'All topics' }, ...groups.map(group => ({ value: group.id, label: group.name, detail: group.prompts.length + (group.prompts.length === 1 ? ' prompt' : ' prompts') }))]} />}
        {channels.length > 1 && <Select compact searchable={false} label="Prompt source" value={activeOrigin} onChange={setOrigin} options={[{ value: '', label: 'All sources' }, ...channels.map(value => ({ value, label: originLabels[value] }))]} />}
      </Toolbar>}
      {!editing && filtering && <div className="prompt-selection">
        <span role="status">{filtered.length} of {tracked.length} prompts shown. Filters only change this list.</span>
        <button className="text-button" onClick={() => showGroup(null)}>Clear filters</button>
      </div>}
      {!editing && selectedPrompts.length > 0 && <div className="prompt-selection">
        <span role="status">{selectedPrompts.length} selected{selectedPrompts.some(prompt => !filtered.includes(prompt)) ? ', including hidden prompts' : ''}</span>
        <button className="text-button" onClick={() => setTopicSelection([])}>Clear selection</button>
        <button className="secondary" onClick={() => editTopic(null, selectedPrompts)}><Flag size={15} />Create topic ({selectedPrompts.length})</button>
      </div>}
      {editing ? <div>
        <QuestionRows rows={rows} onChange={setRows} disabled={busy} feedback={feedback} />
        <div className="button-row">
          <QuestionSaveButton editing rows={rows} className="primary" disabled={busy || !dirty} onSave={() => void perform(savePrompts)}><Save size={16} />Save prompts</QuestionSaveButton>
          <button type="button" className="secondary" disabled={busy} onClick={() => { setEditing(false); feedback.setError(""); }}>Cancel</button>
        </div>
      </div>
      : project.prompts.length ? <>
        {observations.length > 0 && <p className="prompt-result-note">{showRecommendations ? 'Icons show which engines recommended your brand.' : countsNames ? 'Icons show who mentioned your brand.' : 'Icons show which engines named your brand or included your website.'} Citations link to your website.</p>}
        <div className="prompt-list-label">
          <button className="text-button" disabled={!filtered.length} onClick={() => setTopicSelection(current => [...new Set([...current, ...filtered])])}>Select {filtering ? 'matching' : 'all'} prompts</button>
          {!!observations.length && <span>Current check</span>}
        </div>
        {renderPrompts(filtered)}
        {!filtered.length && <p>No prompts match these filters.</p>}
      </>
      : <Guide path="prompts" title="What would your customers ask?" action={<div className="button-row">
          <button className="primary" onClick={editPrompts}><Plus size={16} />Add a question</button>
          <button className="secondary" onClick={() => setTab(options.length ? 'suggested' : 'google')}>
            {options.length ? <><Sparkles size={16} />Find suggestions</> : <><Globe size={16} />Import Google searches</>}
          </button>
        </div>}>Start with a question someone asks before choosing {project.brand}. Add more as you learn which questions lead people to your site.</Guide>}
    </Section>
    {!editing && !!groups.length && <PromptGroups groups={groups} topicCheckAction={topicCheckAction} edit={editTopic} create={prompts => editTopic(null, prompts)} filter={activeFilter} select={showGroup} />}
    </> : <Section className="prompt-panel" title="Questions to consider" description="Suggestions use your website and brand details. Nothing is tracked until you choose it.">
      {pending && discovery ? <div className="question-discovery" role="status"><LoaderCircle size={21} className={discovery.status === 'paused' ? '' : 'loading-spin'} /><div><strong>{discovery.status === 'queued' && reading && reading.status !== 'completed' ? 'Reading your website' :
        discovery.status === 'paused' ? 'Your suggestions need attention' : 'Finding questions for your website'}</strong><p>{discovery.status === 'paused' ? 'Review this saved run below to continue.' : 'Your progress is saved. You can leave this page and come back.'}</p></div></div>
      : options.length ? <form className="prompt-discovery-controls" onSubmit={event => { event.preventDefault(); void perform(async () => {
        if (connection.changed || !access.allowed) return;
        request.current ??= crypto.randomUUID();
        await api('/onboarding/questions', { projectId: project.id, provider, expectedConnections: connection.expectedConnections, maxCostUsd: provider === 'chatgpt' ? 0 : Number(budget), requestId: request.current });
        setSuggestionRun('');
        request.current = null;
      }); }}><label>Suggest with<Select label="Suggestion provider" value={provider} options={options} onChange={value => { setProvider(value as Provider); request.current = null; }} /></label>{provider !== 'chatgpt' && <label>Spending limit (USD)<input type="number" min={access.minimum} max="100" step={access.minimum} required value={budget} onChange={event => { setBudget(event.target.value); request.current = null; }} /></label>}<button className="primary" disabled={busy || connection.changed || !access.allowed}><Sparkles size={16} />{busy ? 'Starting...' : suggestions.length ? 'Find more suggestions' : 'Suggest prompts'}</button><small>{provider === 'chatgpt' ? 'Uses your connected ChatGPT plan. Its usage limits apply.' : 'Your spending limit applies. Managed work asks you to approve its price before starting.'}</small></form>
      : <EmptyState icon={Globe} title="Connect AI to discover prompts" action={<button className="primary" onClick={openConnections}>Choose a connection<ArrowRight size={15} /></button>}>Use ChatGPT, SurfacedBy or OpenRouter. You can also add prompts yourself in Tracked prompts.</EmptyState>}
      {!pending && connected[provider] && connection.notice}
      {provider === 'console' && connected.console && !pending && !access.allowed && <p className="small" role="status">{access.message} {access.retry && <button type="button" className="text-button" onClick={access.retry}>Try again</button>}</p>}
      {runControls}
      {completedDiscoveries.length > 1 && <Toolbar><Select label="Suggestion history" compact searchable={false} value={selectedDiscovery?.id ?? ''} onChange={setSuggestionRun} options={completedDiscoveries.map(job => ({ value: job.id, label: dateTime(job.createdAt), detail: ((job.result as { questions?: Suggestion[] })?.questions?.length ?? 0) + ' suggestions' }))} /></Toolbar>}
      {!!suggestions.length && <><div className="panel-heading"><h3>Based on your website</h3><span>{selected.length} selected</span></div><div className="prompt-suggestions">{suggestions.map(item => {
        const tracked = trackedQuestions.has(promptKey(item.text));
        return <div className="prompt-suggestion" key={item.text}>
          <label><input type="checkbox" disabled={tracked || busy} checked={tracked || selected.includes(item.text)} onChange={event => chooseSuggestion(item.text, event.target.checked)} />
            <span>{item.text}{tracked && <small>Already tracked</small>}</span>
          </label>
          {!!item.sources?.length && <div className="prompt-source-links">{item.sources.map(source => {
            const domain = targetDomain(source.url);
            return domain ? <a key={source.url} href={source.url} target="_blank" rel="noreferrer"><Globe size={12} />{source.title || domain}</a>
              : <span key={source.url}>Source address unavailable</span>;
          })}</div>}
        </div>;
      })}</div><button className="primary" disabled={busy || !selected.length} onClick={() => void perform(async () => {
        await api('/projects/' + project.id + '/prompts', { prompts: selected, source: 'suggestion' });
        setPicks(current => new Map(current).set(selectedDiscovery.id, []));
        setEditing(false); setFilter(null); setOrigin(''); setResultFilter('all'); setQuery(""); setTab('tracked');
        setMessage('Selected prompts added. You can start your visibility check.');
      })}><Plus size={16} />Track selected prompts</button></>}
      {selectedDiscovery && !suggestions.length && <p>We couldn't find supported suggestions from these pages. Add your own prompts, or update your brand details and try again.</p>}
    </Section>}
    </div>
  </>;
}
