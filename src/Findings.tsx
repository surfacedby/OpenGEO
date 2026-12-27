import { focusResults } from './ui/focusResults';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, ExternalLink, Lightbulb, Search, Check, ArrowRight, FilePenLine, ScanSearch, Link, BookOpen, Wrench } from 'lucide-react';
import type { PublicObservation } from '../server/public-results';
import type { Project, Finding, Job } from '../server/contracts';
import { analysisMeasurementId } from '../server/portable-results';
import { api } from './api';
import { FindingEvidence } from './WorkflowControls';
import { Select } from './Select';
import { findingType, canDraft, findingGroups, targetLabel, targetDomain } from './finding-groups';
import { SiteIcon } from './SiteIcon';
import './findings.css';
import { shortDate } from './format';
import { Guide } from './ui/Guide';
import { Disclosure, EmptyState } from './ui/Primitives';

function ActionHeading({ project, items, answers }: { project: Project; items: Finding[]; answers: Map<string, PublicObservation> }) {
  const refs = [...new Set(items.flatMap(item => item.evidenceIds))].flatMap(id => answers.get(id) ?? []);
  const domains = [...new Set(refs.flatMap(row => row.citations.flatMap(c => targetDomain(c.url) ?? [])))].slice(0,3);
  const topic = project.topics.find(t => refs.some(row => t.prompts.includes(row.prompt)));
  const first = items[0];
  return <>
    <span className={'opportunity-symbol ' + first.priority}>{findingType(first) === 'new_content' ? <BookOpen size={18} /> :
      first.consoleEvidence?.kind === 'diagnosis' ? <ScanSearch size={18} /> : <FilePenLine size={18} />}</span>
    <span className="opportunity-heading">
      <small>{topic ? topic.name + ' · ' : ''}{refs.length ? refs.length + (refs.length === 1 ? ' supporting answer' : ' supporting answers') :
        findingType(first) === 'new_content' ? 'New content' : first.consoleEvidence?.kind === 'diagnosis' ? 'Site assessment' : targetLabel(first.targetUrl)}
        {items.length > 1 && ' · ' + items.length + ' related suggestions'}{first.priority === 'high' && ' · High priority'}</small>
      <strong>{first.title}</strong><span className="opportunity-description">{first.opportunity?.benefit || first.description}</span>
    </span>
    <span className="action-citations">{domains.map(domain => <SiteIcon key={domain} projectId={project.id} domain={domain} size={28}/>)}</span>
    <span className="opportunity-expand"><span className="visually-hidden">View plan</span><ChevronDown size={16} /></span>
  </>;
}

export function Findings({ view, project, observations, findings, projectId, run, mode = 'opportunities', openFinding, createContent, drafts = [], openContent, focusedFinding, onFocused, jobs = [], measurementId, emptyMessage, emptyAction, emptyTitle = 'No recommendations yet' }: {
  view?: 'review' | 'done';
  project?: Project;
  observations?: PublicObservation[];
  findings: Finding[];
  projectId: string;
  run: (action: () => Promise<unknown>) => Promise<void>;
  mode?: 'opportunities' | 'audit';
  openFinding?: (finding: Finding) => void;
  createContent?: (finding: Finding) => void;
  drafts?: { id: string; task?: { findingId?: string } }[];
  openContent?: (id: string) => void;
  focusedFinding?: string | null;
  onFocused?: () => void;
  jobs?: Job[];
  measurementId?: string;
  emptyMessage?: string;
  emptyTitle?: string;
  emptyAction?: ReactNode;
}) {
  const compact = !!openFinding;
  const [status, setStatus] = useState(view === 'done' ? 'done' : 'active'), [query, setQuery] = useState(''), [type, setType] = useState('all');
  const [saving, setSaving] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!focusedFinding) return;
    setStatus(view === 'done' ? 'done' : view ? 'active' : 'all'); setQuery(''); setType('all');
  }, [focusedFinding, view]);
  const statusCounts = {
    active: findingGroups(findings.filter(finding => finding.status !== 'done')).length,
    doing: findingGroups(findings.filter(finding => finding.status === 'doing')).length,
    done: findingGroups(findings.filter(finding => finding.status === 'done')).length,
    all: findingGroups(findings).length,
  };
  // Type and text filters only earn their place once the list is too long to scan.
  const detailedFilters = statusCounts.all > 6;
  const shown = findings.filter(finding => (compact ? finding.status !== 'done' : status === 'all' || (status === 'active' ? finding.status !== 'done' : finding.status === status))
    && (!detailedFilters || type === 'all' || findingType(finding) === type)
    && (!detailedFilters || (finding.title + ' ' + finding.description + ' ' + (finding.consoleEvidence?.prompt ?? '') + ' ' + (finding.targetUrl ?? '')).toLowerCase().includes(query.trim().toLowerCase())));
  const groups = findingGroups(shown);
  const answers = new Map(observations?.map(row => [row.id, row]));
  useEffect(() => {
    if (!focusedFinding) return;
    const item = root.current?.querySelector<HTMLElement>('[data-finding="' + CSS.escape(focusedFinding) + '"]');
    const group = item?.closest('details');
    if (!item || !group) return;
    group.open = true;
    focusResults(item, group.querySelector('summary'));
    onFocused?.();
  }, [focusedFinding, status, query, type]);
  if (openFinding && groups.length) return <div className="opportunity-preview">{groups.slice(0, 3).map(group => <button key={group.key} onClick={() => openFinding(group.findings[0])}>
    <span className={'opportunity-symbol ' + group.priority}>{findingType(group.findings[0]) === 'new_content' ? <BookOpen size={18} /> : group.findings[0].opportunity?.type === 'site_change' ? <Wrench size={18} /> : <FilePenLine size={18} />}</span>
    <span className="opportunity-preview-copy"><strong>{group.title}</strong>
      <small>{findingType(group.findings[0]) === 'new_content' ? 'Create new content' : findingType(group.findings[0]) === 'site_change' ? 'Website change' : findingType(group.findings[0]) === 'review' ? 'Review only' : group.findings.length === 1 ? 'One page to improve' : group.findings.length + ' related pages'} / {group.priority === 'high' ? 'High priority' : group.priority === 'medium' ? 'Worth reviewing' : 'Optional'}</small>
      <span className="opportunity-preview-benefit">{group.findings[0].opportunity?.benefit || group.findings[0].description}</span>
      {group.findings[0].steps[0] && <span className="opportunity-preview-step"><ArrowRight size={14} /><span><b>Start with:</b> {group.findings[0].steps[0]}</span></span>}
    </span><ArrowRight size={16} />
  </button>)}</div>;
  if (view && view !== 'done' && !findings.length && emptyAction) {
    return <Guide path="actions" title={emptyTitle} action={emptyAction}>{emptyMessage}</Guide>;
  }
  return <div className="improvement-list" ref={root}>
    {!compact && findings.length > 0 && (!view || detailedFilters) && <div className="improvement-toolbar">
      {!view && <div className="segmented-control" role="group" aria-label="Filter improvements">
        {([['active', 'Unfinished'], ['doing', 'In progress'], ['done', 'Done'], ['all', 'All']] as const).map(([value, label]) => <button key={value} aria-pressed={status === value} onClick={() => setStatus(value)}>{value === 'done' && <Check size={14} />}{label} <span>{statusCounts[value]}</span></button>)}
      </div>}
      {detailedFilters && mode !== 'audit' && findings.some(item => item.opportunity || item.consoleEvidence) && <Select label="Kind of opportunity" compact searchable={false} value={type} onChange={setType} options={[{ value: 'all', label: 'All opportunities' }, { value: 'page_update', label: 'Improve a page' }, { value: 'new_content', label: 'Create new content' }, { value: 'site_change', label: 'Website changes' }, { value: 'review', label: 'Review only' }]} />}
      {detailedFilters && <label className="search"><Search size={15} /><input aria-label="Search improvements" placeholder="Find an improvement or page" value={query} onChange={event => setQuery(event.target.value)} /></label>}
    </div>}
    {groups.length ? groups.map(group => <details className={'improvement-group ' + mode} key={group.key}>
      <summary>{project ? <ActionHeading project={project} items={group.findings} answers={answers}/> : <><span className={'opportunity-symbol ' + group.priority}>{mode === 'audit' ? <ScanSearch size={18} /> : findingType(group.findings[0]) === 'new_content' ? <BookOpen size={18} /> : group.findings[0].opportunity?.type === 'site_change' ? <Wrench size={18} /> : <FilePenLine size={18} />}</span><span className="opportunity-heading"><strong>{group.title}</strong>{mode !== 'audit' && <span className="opportunity-description">{group.findings[0].opportunity?.benefit ?? group.findings[0].description}</span>}<span className="opportunity-meta"><span className={'badge ' + group.priority}>{group.priority === 'high' ? 'High priority' : group.priority === 'medium' ? 'Worth reviewing' : 'Optional'}</span><span className="opportunity-kind">{findingType(group.findings[0]) === 'new_content' ? 'Create new content' : findingType(group.findings[0]) === 'site_change' ? 'Website change' : findingType(group.findings[0]) === 'review' ? 'Review only' : 'Improve existing page'}</span>{group.findings.length > 1 ? <span>{group.findings.length} {group.findings[0].consoleEvidence ? 'related questions' : 'related pages'}</span> : <span className={'opportunity-page' + (findingType(group.findings[0]) === 'new_content' ? ' planned' : '')} title={group.findings[0].targetUrl}>{findingType(group.findings[0]) === 'new_content' ? <><BookOpen size={13} />{group.findings[0].opportunity?.pageTitle ?? group.findings[0].consoleEvidence?.prompt}</> : <>{targetDomain(group.findings[0].targetUrl) && <SiteIcon projectId={projectId} domain={targetDomain(group.findings[0].targetUrl)!} size={16} />}{targetLabel(group.findings[0].targetUrl)}</>}</span>}</span></span><span className="opportunity-expand">View plan <ChevronDown size={16} /></span></>}</summary>
      <div className="improvement-items">{group.findings.map(finding => <article key={finding.id} data-finding={finding.id} className="improvement-item">
        {finding.title !== group.title && <h3>{finding.title}</h3>}
        <div className="improvement-item-heading"><div><span className="finding-target">{targetDomain(finding.targetUrl) && <SiteIcon projectId={projectId} domain={targetDomain(finding.targetUrl)!} size={24} />}<span>{finding.opportunity?.pageTitle ?? targetLabel(finding.targetUrl)}</span></span><small>{finding.opportunity ? (finding.opportunity.type === 'new_content' ? 'Context: ' : 'Page: ') + finding.opportunity.pageLabel : mode === 'audit' ? 'Observed page check' : finding.consoleEvidence ? finding.consoleEvidence.kind === 'diagnosis' ? 'Website assessment' : 'Suggested change' : 'Page improvement'}</small></div>
          <Select label={'Status for ' + finding.title + ' on ' + targetLabel(finding.targetUrl)} compact searchable={false} disabled={saving === finding.id} value={finding.status} options={[{ value: 'open', label: 'To do' }, { value: 'doing', label: 'In progress' }, { value: 'done', label: 'Done' }]} onChange={status => {
            setSaving(finding.id);
            void run(() => api('/projects/' + projectId + '/findings/' + finding.id, { status }, 'PATCH')).finally(() => setSaving(null));
          }} />
        </div>
        {jobs.find(job => job.id === finding.jobId) && <small className="finding-period">{(() => {
          const job = jobs.find(job => job.id === finding.jobId)!;
          const period = analysisMeasurementId(job);
          const topic = job.topicId ?? jobs.find(item => item.id === period)?.topicId;
          return (topic ? 'Topic check, analyzed ' : period && period !== measurementId ? 'From an earlier check, analyzed ' : 'Analyzed ') + shortDate(job.createdAt);
        })()}{finding.pageCheckedAt && <> · Page checked <time dateTime={finding.pageCheckedAt}>{shortDate(finding.pageCheckedAt)}</time></>}</small>}
        {finding.consoleEvidence?.prompt && <blockquote className="action-question">{finding.consoleEvidence.prompt}</blockquote>}
        <div className="finding-next-step">
          <h3>{finding.steps.length > 1 ? 'What to do' : 'Start here'}</h3>
          {finding.steps.length > 1
            ? <ol>{finding.steps.map((step, index) => <li key={index}>{step}</li>)}</ol>
            : <p>{finding.steps[0] ?? finding.description}</p>}
        </div>
        <div className="improvement-detail">
          <Disclosure label="Why this matters"><p>{finding.description}</p>{finding.opportunity && <p>{finding.opportunity.benefit}</p>}</Disclosure>
          {targetDomain(finding.targetUrl) && <a href={finding.targetUrl} target="_blank" rel="noreferrer">{findingType(finding) === 'new_content' ? 'View context page' : 'Open page'} <ExternalLink size={13} /></a>}
          <small><Link size={13} />{finding.confidence === 'known' ? 'Observed on the page' : 'Review the interpretation against its sources'}</small>
          <FindingEvidence projectId={projectId} findingId={finding.id} />
          {mode !== 'audit' && createContent && canDraft(finding) && (() => {
            const draft = drafts.find(doc => doc.task?.findingId === finding.id);
            const active = jobs.find(job => job.kind === 'content' && job.findingId === finding.id && ['queued', 'running', 'paused'].includes(job.status));
            return draft && openContent ? <button className="secondary" onClick={() => openContent(draft.id)}><FilePenLine size={15} />View draft <ArrowRight size={14} /></button>
              : active ? <small>A draft for this improvement is {active.status === 'paused' ? 'paused' : 'in progress'}. Follow it in Content.</small>
              : <button className="secondary" onClick={() => createContent(finding)}><FilePenLine size={15} />{findingType(finding) === 'new_content' ? 'Draft this resource' : 'Draft page copy'}</button>;
          })()}
        </div>
      </article>)}</div>
    </details>) : <EmptyState icon={Lightbulb} title={view === 'done' && !query && type === 'all' ? 'No changes marked as applied' : findings.length ? status === 'active' && !query && type === 'all' ? 'Your current improvements are complete' : 'No matching improvements' : emptyTitle} action={view === 'done' && !query && type === 'all' ? undefined : findings.length ? <button className="secondary" onClick={() => { setStatus(view === 'done' ? 'done' : view ? 'active' : 'all'); setQuery(''); setType('all'); }}>Clear filters</button> : emptyAction}>{view === 'done' && !query && type === 'all' ? 'Mark a change as done once it is live on your site.' : findings.length ? status === 'active' && !query && type === 'all' ? 'Review your completed work, then recheck the same questions to measure what changed.' : 'Choose another status or clear your search.' : emptyMessage ?? 'Analyze your collected answers and audited pages to prepare an improvement plan.'}</EmptyState>}
  </div>;
}
