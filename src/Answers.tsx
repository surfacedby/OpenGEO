import { BrandIcon, BrandNames } from './BrandIcon';
import { focusResults } from './ui/focusResults';
import { useId, useRef, useState } from 'react';
import { ArrowRight, ChartNoAxesColumn, ChevronLeft, ChevronDown, ChevronRight, CircleCheck, CircleHelp, CircleMinus, FileText, Link, MessagesSquare, Search } from 'lucide-react';
import type { Finding, Topic } from '../server/contracts';
import type { PublicObservation as Observation } from '../server/public-results';
import { markdownHtml, markdownSummary } from '../server/markdown';
import { Select } from './Select';
import { AnswerSources } from './AnswerSources';
import { SiteIcon } from './SiteIcon';
import { targetDomain } from './finding-groups';
import { dateTime } from './format';
import { platformLabel, ProviderIcon } from './provider-ui';
import { Dialog } from './ui/Dialog';
import { Pagination, Tabs } from './ui/Primitives';
import { answerGroups, otherPicks, platformReadings, signal } from './answer-groups';
import { availableMeasures, matching, measures } from './visibility-model';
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

export function AnswerList({ observations, summaryAnswers = observations, topics = [], compact = false, ...context }: Context & {
  observations: Observation[]; summaryAnswers?: Observation[]; topics?: Topic[]; compact?: boolean;
}) {
  const [page, setPage] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const [sort, setSort] = useState('original');
  // Group before paginating so a question always has one home across platforms.
  const groups = [...answerGroups(observations, 'prompt')];
  const grouped = groups.length < observations.length;
  const pageSize = compact ? 15 : grouped ? 5 : 10;
  const [reading, setReading] = useState<string | null>(null);
  const metrics = availableMeasures(observations);
  const measure = metrics.includes('recommendationRate') ? 'recommendationRate' : metrics[0];
  if (compact && sort !== 'original') {
    const field = sort === 'links' ? 'citationRate' : measure;
    const rates = new Map(groups.map(([prompt, rows]) => [prompt, matching(rows, field).length / rows.length]));
    groups.sort(([a], [b]) => (rates.get(a)! - rates.get(b)!) * (sort === 'high' ? -1 : 1));
  }
  const ordered = groups.flatMap(([, rows]) => rows);
  const index = reading ? ordered.findIndex(row => row.id === reading) : -1;
  const selected = ordered[index];
  const current = Math.min(page, Math.max(0, Math.ceil(groups.length / pageSize) - 1));
  const related = answerGroups(summaryAnswers, 'prompt');
  return <div ref={list} tabIndex={-1} className="answer-list">
    <div className="answer-tally">
      <strong>{observations.length} {observations.length === 1 ? 'answer' : 'answers'}</strong>
      {compact && <span className="question-total"> across {groups.length} {groups.length === 1 ? 'question' : 'questions'}</span>}
      {compact && groups.length > 1 && <div className="question-sort">
        <Select label="Sort questions" value={sort} searchable={false} options={[
          {value:'original',label:'Original order'},
          {value:'low',label:measure === 'recommendationRate' ? 'Least recommended first' : 'Lowest visibility first'},
          {value:'high',label:measure === 'recommendationRate' ? 'Most recommended first' : 'Highest visibility first'},
          {value:'links',label:'Fewest site links first'},
        ]} onChange={value => { setSort(value); setPage(0); }}/>
      </div>}
      <PlatformStrip answers={summaryAnswers} />
    </div>
    {summaryAnswers.length !== observations.length && <p className="answer-caption">Platform rates include all outcomes. Showing {observations.length} of {summaryAnswers.length} answers below.</p>}
    {compact && <div className="answer-summary-head" aria-hidden="true">
      <span>Question</span><span>{measures[measure].name}</span><span>Your site cited</span><span>Other picks</span>
    </div>}
    {groups.slice(current * pageSize, (current + 1) * pageSize).map(([prompt, answers]) => {
      const names = topics.filter(t => t.status === 'active' && t.prompts.includes(prompt)).map(t => t.name);
      const label = names.join(' · ');
      const rows = <AnswerRows answers={answers} open={setReading}/>;
      return compact
        ? <QuestionRow key={prompt} answers={answers} label={label} measure={measure}>{rows}</QuestionRow>
        : <section className="answer-cluster" key={prompt}>
          <header><h3 dir="auto">{prompt}</h3>{label && <span>{label}</span>}</header>
          {rows}
        </section>;
    })}
    {selected && <AnswerReader {...context} answer={selected} peers={related.get(selected.prompt) ?? [selected]}
      position={index} total={ordered.length} move={next => setReading(ordered[next].id)} close={() => setReading(null)} />}
    <Pagination page={current} total={groups.length} pageSize={pageSize} label="Collected" unit={grouped ? "prompts" : "answers"} onChange={next => { setPage(next); focusResults(list.current); }} />
  </div>;
}

function AnswerRows({ answers, open }: { answers: Observation[]; open: (id: string) => void }) {
  const [page, setPage] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const size = 10;
  return <div className="answer-peers" ref={list} tabIndex={-1}>
    {answers.slice(page * size, (page + 1) * size).map(answer =>
      <AnswerCard key={answer.id} observation={answer} grouped read={open} />)}
    {answers.length > size && <Pagination page={page} total={answers.length} pageSize={size}
      label="Question" unit="answers" onChange={next => { setPage(next); focusResults(list.current); }}/>}
  </div>;
}

function PlatformMarks({ platforms }: { platforms: string[] }) {
  return <>{platforms.slice(0, 4).map(key =>
    <span className="platform-mark" key={key}><ProviderIcon provider={key} size={16}/></span>)}</>;
}

function QuestionRow({ answers, label, measure, children }: {
  answers: Observation[]; label: string; measure: keyof typeof measures; children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const picks = otherPicks(answers);
  const hits = matching(answers, measure);
  const platforms = [...answerGroups(hits, 'platform').keys()];
  const platformNames = platforms.map(platformLabel).join(', ');
  const links = answers.filter(a => a.cited).length;
  return <section className="answer-cluster question-summary">
    <button type="button" className="answer-summary" aria-expanded={open} onClick={() => setOpen(!open)}>
      <span className="question-text"><strong dir="auto">{answers[0].prompt}</strong>
        {label && <small>{label}</small>}
      </span>
      <span className="question-rate"><span className="question-label">{measures[measure].name} </span><span>{hits.length} of {answers.length}</span>
        {platforms.length > 0 && <span className="question-platforms" title={platformNames}>
          <span className="visually-hidden"> on {platformNames}</span>
          <PlatformMarks platforms={platforms}/>
          {platforms.length > 4 && <small aria-hidden="true">+{platforms.length - 4}</small>}
        </span>}
      </span>
      <span className="question-links"><span className="question-label">Your site cited </span>
        <span><Link size={14} aria-hidden="true"/>{links} of {answers.length}</span>
      </span>
      <span className="question-picks"><span className="question-label">Other picks </span>
        {picks.length ? <><BrandNames names={picks.slice(0,2).map(pick => pick.name)}/>{picks.length > 2 && ' +' + (picks.length - 2)}</> :
          answers.some(a => a.explicitRecommendation === undefined) ? 'Unknown' : 'None detected'}
      </span>
      <ChevronDown size={16}/>
    </button>
    {open && children}
  </section>;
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

export function AnswerCard({ observation, peers = [observation], grouped = false, read, ...context }: Context & {
  observation: Observation; peers?: Observation[]; grouped?: boolean; read?: (id: string) => void;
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
      <button className="answer-open" aria-describedby={id} aria-label="Read full answer and sources" onClick={() => read ? read(observation.id) : setOpen(true)}><ChevronRight size={17} /></button>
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

function AnswerReader({ answer, peers, brand = 'your brand', findings, openFinding, close, position = 0, total = 1, move }: Context & {
  answer: Observation; peers: Observation[]; close: () => void; position?: number; total?: number; move?: (next: number) => void;
}) {
  const [detailTab, setDetailTab] = useState<'answer' | 'sources' | 'searches' | 'compare'>('answer');
  const detailId = useId();
  const reader = useRef<HTMLDivElement>(null);
  const sources = answer.citations.filter(c => targetDomain(c.url));
  const retrieved = answer.retrievedSources?.filter(c => targetDomain(c.url)) ?? [];
  const searches = answer.searchQueries ?? [];
  const picks = otherPicks([answer]);
  const domains = [...new Set(sources.map(c => targetDomain(c.url)!))];
  const jump = (next: number) => {
    setDetailTab('answer');
    move?.(next);
    reader.current?.closest('dialog')?.scrollTo(0, 0);
  };
  const StatusIcon = answer.explicitRecommendation ? CircleCheck : answer.ambiguousName ? CircleHelp
    : answer.cited ? Link : answer.mentioned || answer.namedInAnswer ? MessagesSquare : CircleMinus;
  const related = findings?.filter(finding => finding.status !== 'done' && finding.evidenceIds.includes(answer.id));
  return <Dialog title="Answer and sources" close={close} variant="drawer"><div ref={reader} className="answer-reader">
    {move && total > 1 && <div className="answer-stepper">
      <span role="status">Answer {position + 1} of {total}</span>
      <button className="icon-button" type="button" disabled={!position} aria-label="Previous answer" onClick={() => jump(position - 1)}><ChevronLeft size={18} /></button>
      <button className="icon-button" type="button" disabled={position === total - 1} aria-label="Next answer" onClick={() => jump(position + 1)}><ChevronRight size={18} /></button>
    </div>}
    <div className="answer-reader-heading">
      <span><ProviderIcon provider={answer.platform} size={23} /><strong>{platformLabel(answer.platform)}</strong><AnswerDate answer={answer} /></span>
      <h3>{answer.prompt}</h3>
      <p className={'reader-signal ' + signal(answer).tone}><StatusIcon size={17} aria-hidden="true"/>{description(answer, brand)}</p>
    </div>
    <Tabs label="Answer details" panelId={detailId} value={detailTab} onChange={setDetailTab} items={[
      { value: 'answer', label: 'Answer', icon: FileText },
      { value: 'sources', label: 'Sources', icon: Link, count: sources.length + retrieved.length },
      { value: 'searches', label: 'Searches', icon: Search, count: searches.length || undefined },
      ...(peers.length > 1 ? [{ value: 'compare' as const, label: 'Compare', icon: MessagesSquare, count: peers.length }] : []),
    ]} />
    <div className="answer-detail-panel" id={detailId} role="tabpanel" aria-label={{ answer: 'Answer', sources: 'Sources', searches: 'Searches', compare: 'Compare' }[detailTab]}>
      {detailTab === 'answer' && <>
        <div className="reader-columns">
          <AnswerDocument answer={answer} />
          {(picks.length > 0 || domains.length > 0) && <aside className="reader-context">
            {picks.length > 0 && <section><h4>Other picks</h4>
              {picks.map(pick => <span key={pick.name}><BrandIcon name={pick.name}/>{pick.name}</span>)}</section>}
            {domains.length > 0 && <section><h4>Websites cited</h4>
              {domains.slice(0, 5).map(domain => <span key={domain}><SiteIcon projectId={answer.projectId} domain={domain} size={18}/>{domain}</span>)}
              <button className="text-button" onClick={() => {
                setDetailTab('sources');
                reader.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[1]?.focus();
              }}>View sources <ArrowRight size={14}/></button></section>}
          </aside>}
        </div>
        {peers.length > 1 && <button className="secondary compare-answers" onClick={() => {
          setDetailTab('compare');
          reader.current?.querySelector<HTMLButtonElement>('[role="tab"]:last-child')?.focus();
        }}><span className="question-platforms" aria-hidden="true">
          <PlatformMarks platforms={[...answerGroups(peers, 'platform').keys()]}/>
        </span>Compare {peers.length} answers <ArrowRight size={16}/></button>}
        {openFinding && related?.map(finding => <button key={finding.id} className="text-button answer-action" onClick={() => { close(); openFinding(finding); }}>Review action · {finding.title}<ArrowRight size={15} /></button>)}
      </>}
      {detailTab === 'sources' && <AnswerSources projectId={answer.projectId} citations={sources} retrieved={retrieved} />}
      {detailTab === 'searches' && (searches.length ? <ul className="answer-searches">{searches.map((query, index) =>
        <li key={index}><Search size={15} aria-hidden="true" /><span>{query}</span></li>)}</ul> :
        <p>{answer.webSearchConfirmed ? 'This answer used web search, but no queries were reported.' : 'No search queries were reported for this answer.'}</p>)}
      {detailTab === 'compare' && <Comparison answer={answer} peers={peers}/>}
    </div>
  </div></Dialog>;
}

/** Pin the open answer so a long second response can be changed without scrolling past every platform. */
function Comparison({ answer, peers }: { answer: Observation; peers: Observation[] }) {
  const [choice, setChoice] = useState('');
  const others = peers.filter(row => row.id !== answer.id);
  const selected = others.find(row => row.id === choice) ?? others[0];
  return <>
    {others.length > 1 && <div className="comparison-select">
      <span>Compare {platformLabel(answer.platform)} with</span>
      <Select label="Compare with" value={selected.id} onChange={setChoice} searchable={others.length > 10}
        options={others.map((row, i) => ({ value: row.id, label: platformLabel(row.platform),
          detail: 'Answer ' + (i + 1) + ' · ' + signal(row).label, icon: <ProviderIcon provider={row.platform} size={16}/> }))}/>
    </div>}
    <div className="answer-comparison">{[answer,selected].map(row => <section className="compare-answer" key={row.id}>
        <div className="answer-meta"><span><ProviderIcon provider={row.platform} size={16} />{platformLabel(row.platform)}</span><AnswerDate answer={row} /></div>
        <Outcome answer={row} />
        <AnswerDocument answer={row} />
      </section>)}</div>
  </>;
}

function AnswerDocument({ answer }: { answer: Observation }) {
  return <div className="document-preview answer-document" lang={answer.locale} dir="auto" dangerouslySetInnerHTML={{ __html: markdownHtml(answer.answer) }} />;
}
