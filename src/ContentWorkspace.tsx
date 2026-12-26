import { FileText, FilePenLine, Plus, ShieldCheck, BookOpen, ChevronDown, Search, ArrowUpRight, ArrowLeft, ArrowRight, History, Copy, CircleAlert } from 'lucide-react';
import { useState } from 'react';
import { ContentEditor, ContentBrief, ContentReview } from './WorkflowControls';
import type { ContentTask } from '../server/contracts';
import type { EditPlan } from '../server/page-edits';
import { SiteIcon } from './SiteIcon';
import { targetDomain } from './finding-groups';
import { contentHistory } from './content-history';
import { Select } from './Select';
import './content.css';
import { dateTime } from './format';
import { EmptyState } from './ui/Primitives';

type Draft = {
  id: string; topic: string; markdown: string; brief: string; createdAt: string;
  locale: string; status?: string; reviewCurrent?: boolean; derivedFrom?: string;
  review?: { issues?: unknown[]; coverageComplete?: boolean };
  sourceEvidence?: { id: string; url: string; title: string }[];
  task?: ContentTask;
  editPlan?: EditPlan;
};
type Edit = { id: string; markdown: string; baseMarkdown: string; recoverySession: string };

function needsReview(draft: Draft) {
  return !!draft.editPlan || draft.reviewCurrent === false || !!draft.review?.issues?.length || draft.review?.coverageComplete === false || !draft.review;
}

const searchNotes: Record<EditPlan['search']['state'], string> = {
  available: 'Check which searches bring people here before changing your wording.',
  stale: 'These search results are out of date. Check recent traffic before editing.',
  insufficient: 'There is too little search data to judge how a change might affect traffic.',
  disconnected: 'Search Console was disconnected when this page was reviewed.',
  unavailable: 'Search traffic could not be checked. The impact on rankings is unknown.',
};
const placement = { replace: 'Replace this passage', insert: 'Add a passage', page: 'Page change', flag: 'Check this first' };

function PageEdits({ plan, readAt }: { plan: EditPlan; readAt: string }) {
  const [copyStatus, setCopyStatus] = useState<{ id: string; text: string }>();
  const current = plan.review_state === 'current';
  async function copy(id: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopyStatus({ id, text: 'Copied' });
    } catch {
      setCopyStatus({ id, text: 'Select the suggested text and copy it manually.' });
    }
  }
  const { search } = plan;
  return <section className="page-edit-plan" aria-label="Page suggestions">
    <div className={'page-edit-note' + (current ? '' : ' caution')}>
      {current ? <ShieldCheck size={19} /> : <CircleAlert size={19} />}
      <div><strong>{current ? 'Matched the page when saved' : plan.review_state === 'page_changed' ? 'The page has changed' : 'The page could not be verified'}</strong>
        <p>{dateTime(readAt)} · {current ? 'Compare each passage with your live page before editing.' : 'Review the live page and request a fresh review before using these edits. Suggested wording is hidden.'}</p>
      </div>
    </div>
    {plan.changes.length === 0 && <p>No edits were recommended for this page. Your original text is unchanged.</p>}
    {plan.changes.map(change => {
      const proposed = current && change.placement !== 'flag' && change.proposed_text.trim();
      return <section className="page-edit-change" key={change.id}>
        <div className="page-edit-meta"><strong>{placement[change.placement]}</strong>
          {change.anchor_heading && <span>{change.anchor_heading}</span>}
          {change.risk === 'experiment' && <span className="draft-state needs-review">Experiment</span>}
        </div>
        <h4>{change.what || change.kind_label}</h4>
        <p>{change.reason}</p>
        {change.risk_note && <p className="page-edit-risk">{change.risk_note}</p>}
        {change.current_text && <blockquote><strong>Original passage</strong><p>{change.current_text}</p></blockquote>}
        {proposed && <blockquote className="page-edit-proposed">
          <strong>Suggested wording</strong><p>{change.proposed_text}</p>
          <div className="button-row"><button className="secondary compact" onClick={() => void copy(change.id, change.proposed_text)}><Copy size={15} />Copy text</button>
            <small role="status">{copyStatus?.id === change.id && copyStatus.text}</small></div>
        </blockquote>}
        {change.evidence.map((evidence, i) => <p key={i}><strong>{evidence.label}</strong> {evidence.detail}</p>)}
      </section>;
    })}
    <div className="draft-context">
      <details><summary><Search size={16} />Search traffic {search.data_through && 'through ' + search.data_through}<ChevronDown size={14} /></summary>
        <section><p>{searchNotes[search.state]}</p>
          {search.queries.map((q, i) => <p key={i}><strong>{q.query}</strong> · {q.clicks} clicks · {q.impressions} impressions · Average position {q.position.toFixed(1)}</p>)}
        </section>
      </details>
      {plan.declined.length > 0 && <details><summary><CircleAlert size={16} />Why other edits were left out<ChevronDown size={14} /></summary>
        <section>{plan.declined.map((row, i) => <p key={i}><strong>{row.change}</strong> {row.reason}</p>)}</section>
      </details>}
    </div>
  </section>;
}

export function ContentWorkspace({ drafts, selected, select, projectId, run, revise, onDraftChange, create, pending }: {
  drafts: Draft[]; selected: string; select: (id: string) => void; projectId: string;
  run: (action: () => Promise<unknown>) => Promise<void>; revise: (draft: Draft) => void;
  onDraftChange: (edit: Edit | null) => void; create: () => void; pending: boolean;
}) {
  const [query, setQuery] = useState(''), [reviewFilter, setReviewFilter] = useState(false);
  const draft = drafts.find(item => item.id === selected);
  const library = contentHistory(drafts);
  const versions = library.find(group => group.some(item => item.id === draft?.id)) ?? [];
  const reviewCount = library.filter(group => needsReview(group[0])).length;
  const shown = library.filter(group => (!reviewFilter || needsReview(group[0])) && group.some(item => item.topic.toLowerCase().includes(query.toLowerCase())));
  if (!drafts.length) return <section className="panel content-empty">
    <div className="content-illustration" aria-hidden="true"><FileText size={82} strokeWidth={1} /><FilePenLine size={38} strokeWidth={1.5} /></div>
    <h2>{pending ? 'Your draft is on its way' : 'Create your first content draft'}</h2>
    <p>{pending ? 'Research, writing and review progress appears above.' : 'Start with an opportunity or a topic. Get a researched draft, a clear brief and source links to review.'}</p>
    {!pending && <button className="primary" onClick={create}><Plus size={16} />Create your first draft</button>}
    <div className="content-process"><span><BookOpen size={16} />Research</span><span><FilePenLine size={16} />Write</span><span><ShieldCheck size={16} />Review</span></div>
  </section>;
  if (!draft) return <section className="panel draft-library" aria-label="Draft library">
      <div className="draft-library-heading"><h2>Your drafts <span>{library.length}</span></h2><button className="icon-button" aria-label="Create a draft" onClick={create}><Plus size={17} /></button></div>
      <div className="draft-library-summary"><p>Keep the brief, sources and revision history together. Open a draft to review its claims before publishing.</p><div className="filter-chips" role="group" aria-label="Filter draft review"><button aria-pressed={!reviewFilter} onClick={() => setReviewFilter(false)}>All drafts <span>{library.length}</span></button><button aria-pressed={reviewFilter} onClick={() => setReviewFilter(true)}>Needs review <span>{reviewCount}</span></button></div></div>
      <label className="search"><Search size={15} /><input aria-label="Search drafts" placeholder="Find a draft" value={query} onChange={event => setQuery(event.target.value)} /></label>
      <div className="draft-list-heading" aria-hidden="true"><span>Content</span><span>Type</span><span>Review</span><span>Updated</span><span /></div>
      <div className="draft-list">{shown.map(group => {
        const item = group[0], reviewNeeded = needsReview(item);
        return <button key={item.id} className="draft-card" aria-label={'Open draft: ' + item.topic} onClick={() => select(item.id)}>
          <span className="draft-list-title"><span className="draft-file-icon">{item.task?.mode === 'page_update' ? <FilePenLine size={21} /> : <FileText size={21} />}</span><span><strong>{item.topic}</strong>{item.task?.targetUrl && <small>{targetDomain(item.task.targetUrl)}</small>}{group.length > 1 && <small className="draft-version-count"><History size={12} />{group.length} versions</small>}</span></span>
          <span className="draft-type">{item.task?.mode === 'page_update' ? 'Page update' : 'Article'}</span>
          <span className={'draft-state' + (reviewNeeded ? ' needs-review' : '')}>{item.reviewCurrent === false ? 'Review outdated' : reviewNeeded ? 'Needs review' : 'Draft'}</span>
          <time dateTime={item.createdAt}>{dateTime(item.createdAt)}</time><ArrowRight size={17} />
        </button>;
      })}</div>
      {!shown.length && <EmptyState icon={Search} title={reviewFilter && !query ? 'No drafts waiting for review' : 'No matching drafts'} action={<button className="secondary" onClick={() => { setQuery(''); setReviewFilter(false); }}>Show all drafts</button>}>{reviewFilter && !query ? 'Your latest drafts have no outstanding review flags. Read the final copy and sources before publishing.' : 'Try another topic or clear your filters.'}</EmptyState>}
  </section>;
  return <section className="panel content-workspace" aria-label="Content workspace">
    <div className="draft-document-toolbar"><button className="secondary compact" onClick={() => select('')}><ArrowLeft size={15} />All drafts</button><span>{draft.task?.mode === 'page_update' ? 'Page update' : 'Article'}</span></div>
    <article className="draft-document" key={draft.id}>
      <header className="draft-document-heading"><span className="badge">{draft.editPlan ? 'Page suggestions' : draft.status === 'needs_review' || draft.reviewCurrent === false ? 'Needs review' : 'Draft'}</span><h3>{draft.topic}</h3><p>{draft.editPlan ? 'Review each suggestion. Nothing has changed on your website.' : 'Review the content and its sources before publishing.'}</p></header>
      {versions.length > 1 && <div className="draft-history"><History size={16} /><Select label="Draft version" value={draft.id} onChange={select} compact searchable={false} options={versions.map((item, index) => ({ value: item.id, label: index === 0 ? 'Latest version' : 'Version ' + (versions.length - index), detail: dateTime(item.createdAt) }))} /></div>}
      {draft.task?.targetUrl && <div className="draft-target"><span>{draft.editPlan ? 'Reviewed page' : draft.task.mode === 'page_update' ? 'Copy for' : 'Inspired by'}</span><a href={draft.task.targetUrl} target="_blank" rel="noreferrer">{targetDomain(draft.task.targetUrl) && <SiteIcon projectId={projectId} domain={targetDomain(draft.task.targetUrl)!} size={22} />}<span>{draft.editPlan?.page_title || draft.sourceEvidence?.find(source => source.url === draft.task!.targetUrl)?.title || targetDomain(draft.task.targetUrl)}</span><ArrowUpRight size={14} /></a></div>}
      {draft.editPlan ? <PageEdits plan={draft.editPlan} readAt={draft.createdAt} /> : <>
      <div className="draft-context">
        <details><summary><BookOpen size={16} />Content brief <ChevronDown size={14} /></summary><ContentBrief brief={draft.brief} sources={draft.sourceEvidence} /></details>
        <details className={'draft-review' + (draft.review?.issues?.length || draft.review?.coverageComplete === false || draft.reviewCurrent === false || !draft.review ? ' needs-review' : '')}>
          <summary><ShieldCheck size={16} />{!draft.review ? 'Review not available' : draft.reviewCurrent === false ? 'Review outdated after edits' : draft.review?.issues?.length ? draft.review.issues.length + (draft.review.issues.length === 1 ? ' claim needs review' : ' claims need review') : draft.review.coverageComplete === false ? 'Review incomplete' : 'Verification notes'}<ChevronDown size={14} /></summary><ContentReview content={draft} />
        </details>
      </div>
      <ContentEditor content={draft} projectId={projectId} run={run} revise={() => revise(draft)} onDraftChange={edit => onDraftChange(edit ? { id: draft.id, ...edit } : null)} />
      </>}
    </article>
  </section>;
}
