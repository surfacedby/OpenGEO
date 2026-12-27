import { answerMatches } from './answer-groups';
import { displayPlatformKey } from '../server/platforms.js';
import { useState } from 'react';
import { analysisInProgress } from '../server/portable-results';
import { ArrowRight, ChevronRight, Lightbulb, Quote } from 'lucide-react';
import type { Presentation } from '../server/presentation';
import type { Finding, Job, Project } from '../server/contracts';
import type { PublicObservation as Answer } from '../server/public-results';
import { availableMeasures, groupAnswers, matching, measures, type Measure } from './visibility-model';
import { OverviewDecisions } from './OverviewDecisions';
import { EngineRates } from './EngineRates';
import { CheckTrend } from './CheckTrend';
import { platformLabel, ProviderIcon } from './provider-ui';
import { SiteIcon } from './SiteIcon';
import './overview.css';

type Snapshot = { project: Pick<Project, 'brand' | 'topics'>; presentation: Pick<Presentation, 'history' | 'domains'>; observations: Answer[]; measurementId?: string };
type Dashboard = Snapshot & (
  { project: Project; openCheck?: never } |
  { project: Snapshot['project'] & {id?: never}; openCheck(jobId: string): void }
) & {
  active?: Job; pausedAnalysis?: Job; analyzing: boolean;
  evidence(ids: string[], label: string): void; visit(page: string): void;
} & ({ next?: Finding; openAction(finding: Finding): void } | { next?: never; openAction?: never });

export function overviewCaption(rows: Answer[], missing: number, collecting: boolean) {
  const n = new Set(rows.map(r => r.prompt)).size;
  const platforms = [...new Set(rows.map(r => platformLabel(r.platform)))];
  const coverage = missing ? ' ' + missing + (collecting ? ' pending.' : ' missing from this check.') : '';
  return n + (n === 1 ? ' question' : ' questions') + (platforms.length > 1 ? ' across ' + platforms.length + ' platforms' : ' on ' + platforms[0]) + '.' + coverage;
}

function NextStep({project, observations, next, active, pausedAnalysis, analyzing, openAction, evidence, visit}: Dashboard) {
  const prompt = next?.consoleEvidence?.prompt ?? observations.find(row => next?.evidenceIds.includes(row.id))?.prompt;
  const answers = observations.filter(r => next?.evidenceIds.includes(r.id));
  const missing = observations.filter(row => answerMatches(row, 'absent'));
  const hasAlternative = missing.some(row => row.explicitRecommendation !== undefined && row.otherChoices?.length);
  const example = prompt ?? (!next && missing[0]?.prompt);
  const rows = next ? answers : missing;
  const followUp = active && analysisInProgress(active);
  const busy = !!active || !!pausedAnalysis || analyzing;
  return <article className="studio-panel next-action" aria-label={active ? "Current activity" : undefined}>
    <div className="next-copy">
      <span className="next-step-label"><Lightbulb size={17}/>{busy ? 'Current activity' : 'Next step'}</span>
      <h2>{busy ? active?.status === 'paused' ? 'Your visibility check needs attention' : pausedAnalysis ? 'Your analysis is paused' : 'Your check is in progress' :
        next?.title ?? (missing.length ? hasAlternative ? 'See who gets picked instead' : 'Review missed questions' : 'Check how your brand comes across')}</h2>
      <p>{busy ? active?.status === 'paused' && followUp ? 'Review the paused check to continue your recommendations' : active?.progress || pausedAnalysis?.progress || 'Reviewing answers and pages for changes you can make.' :
        next?.opportunity?.benefit ?? next?.description ?? (missing.length ?
          `${missing.length} of ${observations.length} answers left out ${project.brand}. Check what information those answers relied on.` :
          'Open the answers to see which features come up, what people might misunderstand and which pages support the claims.')}</p>
      {!busy && example && <blockquote>{example}</blockquote>}
      {!busy && rows.length > 0 && (next || hasAlternative) && <button className="text-button" onClick={() => evidence(rows.map(r => r.id), next?.title ?? 'Brand absent')}>
        <Quote size={15} />Read {rows.length} {next && 'supporting '}{rows.length === 1 ? 'answer' : 'answers'}</button>}
      <button className="primary" onClick={() => busy ? visit(active && !followUp ? 'Visibility' : 'Opportunities') : next ? openAction(next) : missing.length && !hasAlternative ? evidence(missing.map(row => row.id), 'Brand absent') : visit(hasAlternative ? 'Competitors' : 'Responses')}>
        {busy ? active?.status === 'paused' ? 'Review paused check' : pausedAnalysis ? 'Review paused analysis' : 'View current check' : next ? 'Review action' : hasAlternative ? 'Compare competitors' : 'Read answers'}<ArrowRight size={15} />
      </button>
    </div>
  </article>;
}

export function OverviewSummary(props: Dashboard) {
  const { project, presentation, observations, measurementId, evidence, visit } = props;
  const options = availableMeasures(observations);
  const [choice, select] = useState<Measure>(options.includes("recommendationRate") ? "recommendationRate" : options[0]);
  const selected = options.includes(choice) ? choice : options[0];
  const [expanded, setExpanded] = useState(false);
  const open = (rows: Answer[], label: string) => evidence(rows.map(r => r.id), label);
  const {groups, byTopic} = groupAnswers(observations, project.topics);
  const platforms = [...new Set(observations.map(r => displayPlatformKey(r.platform)))];
  const metric = measures[selected].name;
  const priority = props.active || props.pausedAnalysis || props.analyzing || props.next;
  return <div className="overview-grid">
    {priority && <NextStep {...props} />}
    <CheckTrend openCheck={props.openCheck} rows={observations} history={presentation.history} measurementId={measurementId} projectId={project.id} open={open} selected={selected} select={select} />
    <EngineRates rows={observations} selected={selected} open={open} />
    <section className="studio-panel topic-heatmap">
      <header><h2>{metric} by {byTopic ? 'topic' : 'prompt'}</h2>
        <button className="text-button" aria-label="Manage prompts" onClick={() => visit('Prompts')}>Prompts <ArrowRight size={14} /></button></header>
      <div className="heat-scroll" data-dense={platforms.length > 4}>
        <table aria-label={metric + " by question and engine"}><thead><tr><th>{byTopic ? 'Topic / prompt' : 'Prompt'}</th>
          {platforms.map(platform => <th key={platform} scope="col" title={platformLabel(platform)} aria-label={platformLabel(platform)}><span><ProviderIcon provider={platform} size={16} />{platforms.length < 5 && platformLabel(platform)}</span></th>)}
          <th>Total</th></tr></thead>
          <tbody>{groups.slice(0, expanded ? groups.length : 5).map(({name,rows},i) => <tr key={i}>
            <th scope="row"><button onClick={() => open(rows,name)}><span>{name}</span></button></th>
            {platforms.map(platform => {
              const cell = rows.filter(r => displayPlatformKey(r.platform) === platform);
              const count = matching(cell,selected).length;
              return <td key={platform} data-platform={platformLabel(platform)}>{cell.length ?
                <button data-tone={Math.ceil(count * 4 / cell.length)} aria-label={name + ', ' + platformLabel(platform) + ', ' + metric + ' in ' + count + ' of ' + cell.length + ' answers'}
                  onClick={() => open(cell, name + ' · ' + platformLabel(platform))}><span className="cell-brand"><ProviderIcon provider={platform} size={15}/></span>{count}/{cell.length}</button> : <span aria-label="No answers">—</span>}</td>;
            })}
            <td data-platform="Total">{Math.round(matching(rows, selected).length * 100 / rows.length)}%</td>
          </tr>)}</tbody>
        </table>
      </div>
      {groups.length > 5 && <button className="text-button" onClick={() => setExpanded(v => !v)}>{expanded ? 'Show less' : 'Show all ' + groups.length}</button>}
    </section>
    <OverviewDecisions observations={observations} brand={project.brand} evidence={evidence} visit={visit} />
    <section className="studio-panel top-sources">
      <header><h2>Most cited websites</h2><button className="text-button" onClick={() => visit('Sources')}>All sources <ArrowRight size={14}/></button></header>
      {presentation.domains.slice(0,5).map(source => <button key={source.key} onClick={() => evidence(source.observationIds,source.label)}>
        <SiteIcon projectId={project.id} domain={source.key} size={22}/><strong>{source.label}</strong>
        <span className="cite-meter"><i style={{width:source.answerRate + '%'}} /></span>
        <span>{source.answers} {source.answers === 1 ? 'answer' : 'answers'}</span><ChevronRight size={14}/>
      </button>)}
      {!presentation.domains.length && <p>No website links appeared in these answers.</p>}
    </section>
    {!priority && !observations.some(row => answerMatches(row, "absent")) && <NextStep {...props} />}
  </div>;
}
