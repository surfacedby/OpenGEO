import { focusResults } from './ui/focusResults';
import { useId, useRef, useState } from 'react';
import { ArrowRight, ChartNoAxesColumn, ChevronDown, ChevronRight, FileText, Link, MessagesSquare, Search } from 'lucide-react';
import type { Finding, Topic } from '../server/contracts';
import type { PublicObservation as Observation } from '../server/public-results';
import { markdownHtml, markdownSummary } from '../server/markdown';
import { AnswerSources } from './AnswerSources';
import { SiteIcon } from './SiteIcon';
import { targetDomain } from './finding-groups';
import { dateTime } from './format';
import { platformLabel, ProviderIcon } from './provider-ui';
import { Dialog } from './ui/Dialog';
import { Pagination, Tabs } from './ui/Primitives';
import { answerGroups, platformReadings, signal } from './answer-groups';
import { measures } from './visibility-model';
import './answers.css';
import './insight-tabs.css';

type Context = { brand?: string; findings?: Finding[]; openFinding?: (finding: Finding) => void };

function PlatformStrip({ answers }: { answers: Observation[] }) {
  const platforms = platformReadings(answers);
  if (!platforms.length) return null;
  return <details className="answer-breakdown">
    <summary><ChartNoAxesColumn size={16}/> {measures[platforms[0].measure].name} by platform <ChevronDown size={15}/></summary>
    <section className="answer-strip" aria-label="AI platform results">
    {platforms.map(({ platform, measure, count, total, parts }) =>
      <div key={platform} title={measures[measure].explanation}>
        <strong><ProviderIcon provider={platform} size={19} />{platformLabel(platform)}</strong>
        <p><b>{Math.round(count / total * 100)}%</b>{measures[measure].name}</p>
        <div className="answer-ticks" aria-hidden="true">{parts.map((ratio, index) =>
          <span key={index}><i style={{ height: ratio * 100 + '%' }} /></span>)}</div>
        <small>{count} of {total} {total === 1 ? 'answer' : 'answers'}</small>
      </div>)}
    </section>
  </details>;
}

export function AnswerList({ observations, summaryAnswers = observations, topics = [], ...context }: Context & {
  observations: Observation[]; summaryAnswers?: Observation[]; topics?: Topic[];
}) {
  const [page, setPage] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  // Keep the answers to one prompt on one page even when several platforms answered.
  const groups = [...answerGroups(observations, 'prompt')];
  const grouped = groups.length < observations.length;
  const pageSize = grouped ? 5 : 10;
  const current = Math.min(page, Math.max(0, Math.ceil(groups.length / pageSize) - 1));
  const related = answerGroups(summaryAnswers, 'prompt');
  return <div ref={list} tabIndex={-1} className="answer-list">
    <div className="answer-tally">
      <strong>{observations.length} {observations.length === 1 ? 'answer' : 'answers'}</strong>
      <PlatformStrip answers={summaryAnswers} />
    </div>
    {summaryAnswers.length !== observations.length && <p className="answer-caption">Platform rates include all outcomes. Showing {observations.length} of {summaryAnswers.length} answers below.</p>}
    {groups.slice(current * pageSize, (current + 1) * pageSize).map(([prompt, answers]) => {
      const names = topics.filter(t => t.status === 'active' && t.prompts.includes(prompt)).map(t => t.name);
      return <section className="answer-cluster" key={prompt}>
        <header><h3 dir="auto">{prompt}</h3>{names.length > 0 && <span>{names.join(' · ')}</span>}</header>
        <div className="answer-peers">{answers.map(answer => <AnswerCard key={answer.id} observation={answer}
          peers={related.get(prompt)} grouped {...context} />)}</div>
      </section>;
    })}
    <Pagination page={current} total={groups.length} pageSize={pageSize} label="Collected" unit={grouped ? "prompts" : "answers"} onChange={next => { setPage(next); focusResults(list.current); }} />
  </div>;
}

function AnswerDate({ answer }: { answer: Observation }) {
  if (answer.cached && !answer.capturedAt) return <span>Reused answer, original date unknown</span>;
  const date = answer.capturedAt ?? answer.observedAt;
  return <time dateTime={date}>{answer.cached ? 'Reused from ' : ''}{dateTime(date)}</time>;
}

function Outcome({ answer }: { answer: Observation }) {
  const { label, tone } = signal(answer);
  return <span className="answer-outcomes">
    <span className={'outcome ' + tone}>{label}</span>
    {answer.cited && tone !== 'cited' && <span className="outcome cited"><Link size={12} />Website cited</span>}
    {!answer.cited && <span className="visually-hidden">Website not cited</span>}
  </span>;
}

export function AnswerCard({ observation, peers = [observation], grouped = false, ...context }: Context & {
  observation: Observation; peers?: Observation[]; grouped?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const sources = observation.citations.filter(c => targetDomain(c.url));
  const domains = [...new Set(sources.map(c => targetDomain(c.url)!))];
  const id = useId();
  // Keep link targets and complex formatting in the reader. The row itself opens one answer.
  const preview = markdownHtml(markdownSummary(observation.answer)).replace(/<[^>]+>/g, ' ').trim();
  return <article className="answer compact-answer">
    {!grouped && <div className="answer-heading"><h3>{observation.prompt}</h3></div>}
    <div className="answer-line">
      <div className="answer-meta" id={id}><span><ProviderIcon provider={observation.platform} size={18} />{platformLabel(observation.platform)}</span>
        <span className="visually-hidden">{observation.prompt}</span>
        <span className={observation.cached ? 'answer-reuse' : 'visually-hidden'}><AnswerDate answer={observation}/></span>
      </div>
      <span className="answer-preview" dir="auto" dangerouslySetInnerHTML={{ __html: preview || 'Open the full answer' }} />
      <Outcome answer={observation} />
      <span className="source-stack" role="img" aria-label={sources.length + (sources.length === 1 ? ' source' : ' sources')}>
        {domains.slice(0, 3).map(domain => <SiteIcon key={domain} projectId={observation.projectId} domain={domain} size={22} />)}
        {sources.length ? <span>{sources.length}<span className="source-unit">{sources.length === 1 ? ' source' : ' sources'}</span></span> : <span>No sources</span>}
      </span>
      <button className="answer-open" aria-describedby={id} aria-label="Read full answer and sources" onClick={() => setOpen(true)}><ChevronRight size={17} /></button>
    </div>
    {open && <AnswerReader answer={observation} peers={peers} close={() => setOpen(false)} {...context} />}
  </article>;
}

function description(answer: Observation, brand: string) {
  if (answer.explicitRecommendation) return 'This answer explicitly recommends ' + brand + '.';
  if (answer.ambiguousName) return 'The name appears, but the answer gives too little context to identify your business. It is excluded from your mention rate.';
  if (answer.namedInAnswer) return 'This answer names ' + brand + (answer.cited ? ' and links to your website.' : ' without linking to your website.');
  if (answer.cited) return 'This answer links to your website.';
  return answer.mentioned ? 'Your brand or domain appears without a link to your website.' : 'Your brand was not detected in this answer.';
}

function AnswerReader({ answer, peers, brand = 'your brand', findings, openFinding, close }: Context & {
  answer: Observation; peers: Observation[]; close: () => void;
}) {
  const [detailTab, setDetailTab] = useState<'answer' | 'sources' | 'searches' | 'compare'>('answer');
  const detailId = useId();
  const reader = useRef<HTMLDivElement>(null);
  const sources = answer.citations.filter(c => targetDomain(c.url));
  const retrieved = answer.retrievedSources?.filter(c => targetDomain(c.url)) ?? [];
  const searches = answer.searchQueries ?? [];
  const related = findings?.filter(finding => finding.status !== 'done' && finding.evidenceIds.includes(answer.id));
  return <Dialog title="Answer and sources" close={close} variant="drawer"><div ref={reader} className="answer-reader">
    <div className="answer-reader-heading">
      <span><ProviderIcon provider={answer.platform} size={20} />{platformLabel(answer.platform)}<AnswerDate answer={answer} /></span>
      <h3>{answer.prompt}</h3>
      <p>{description(answer, brand)}</p>
    </div>
    <Tabs label="Answer details" panelId={detailId} value={detailTab} onChange={setDetailTab} items={[
      { value: 'answer', label: 'Answer', icon: FileText },
      { value: 'sources', label: 'Sources', icon: Link, count: sources.length + retrieved.length },
      { value: 'searches', label: 'Searches', icon: Search, count: searches.length || undefined },
      ...(peers.length > 1 ? [{ value: 'compare' as const, label: 'Compare', count: peers.length }] : []),
    ]} />
    <div className="answer-detail-panel" id={detailId} role="tabpanel" aria-label={{ answer: 'Answer', sources: 'Sources', searches: 'Searches', compare: 'Compare' }[detailTab]}>
      {detailTab === 'answer' && <>
        <AnswerDocument answer={answer} />
        {peers.length > 1 && <button className="secondary compare-answers" onClick={() => {
          setDetailTab('compare');
          reader.current?.querySelector<HTMLButtonElement>('[role="tab"]:last-child')?.focus();
        }}><MessagesSquare size={16} />Compare {peers.length} answers</button>}
        {openFinding && related?.map(finding => <button key={finding.id} className="text-button answer-action" onClick={() => { close(); openFinding(finding); }}>Review action · {finding.title}<ArrowRight size={15} /></button>)}
      </>}
      {detailTab === 'sources' && <AnswerSources projectId={answer.projectId} citations={sources} retrieved={retrieved} />}
      {detailTab === 'searches' && (searches.length ? <ul className="answer-searches">{searches.map((query, index) =>
        <li key={index}><Search size={15} aria-hidden="true" /><span>{query}</span></li>)}</ul> :
        <p>{answer.webSearchConfirmed ? 'This answer used web search, but no queries were reported.' : 'No search queries were reported for this answer.'}</p>)}
      {detailTab === 'compare' && peers.map(row => <section className="compare-answer" key={row.id}>
        <div className="answer-meta"><span><ProviderIcon provider={row.platform} size={16} />{platformLabel(row.platform)}</span><AnswerDate answer={row} /></div>
        <Outcome answer={row} />
        <AnswerDocument answer={row} />
      </section>)}
    </div>
  </div></Dialog>;
}

function AnswerDocument({ answer }: { answer: Observation }) {
  return <div className="document-preview answer-document" lang={answer.locale} dir="auto" dangerouslySetInnerHTML={{ __html: markdownHtml(answer.answer) }} />;
}
