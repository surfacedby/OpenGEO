import { BrandIcon, BrandNames } from './BrandIcon';
import { useLayoutEffect, useRef, useState } from 'react';
import { ArrowRight, ChevronRight, FileDown } from 'lucide-react';
import type { Presentation } from '../server/presentation';
import type { PublicObservation as Answer } from '../server/public-results';
import type { Project } from '../server/contracts';
import { availableMeasures, brandHistory, matching, measures, previousCheck, historyCsv, peerRate } from './visibility-model';
import { dateTime, percent, shortDate } from './format';
import { CheckRateTable } from './CheckRateTable';
import { questionsToReview } from './report-insights';
import './reports.css';

export function DownloadCSV({ presentation }: {presentation: Presentation}) {
  if (!brandHistory(presentation.history).length) return null;
  function download() {
    const url = URL.createObjectURL(new Blob([historyCsv(presentation.history)], {type:'text/csv;charset=utf-8'}));
    const link = document.createElement('a');
    link.download = 'ascited-visibility.csv';
    link.href = url;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  return <button className="primary" onClick={download}><FileDown size={15}/>Download CSV</button>;
}

type Evidence = (ids: string[], label: string) => void;

function ReviewQuestions({ observations, evidence }: { observations: Answer[]; evidence: Evidence }) {
  const [expanded, setExpanded] = useState(false);
  const questions = questionsToReview(observations);
  if (!questions.length) return null;
  return <section className="studio-panel report-questions">
    <header>
      <div>
        <h2>Where AI recommended other brands instead</h2>
        <p>Open a question to read the answers. This list excludes answers that also recommended your brand.</p>
      </div>
      {questions.length > 3 && <button className="text-button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? 'Show fewer' : 'Show all ' + questions.length + ' questions'}
      </button>}
    </header>
    {(expanded ? questions : questions.slice(0, 3)).map(({prompt, names, ids, total}) =>
      <button key={prompt} className="report-question" onClick={() => evidence(ids, 'Other brands recommended')}>
        <span><strong>{prompt}</strong><small><BrandNames names={names.slice(0,3)}/>{names.length > 3 && ' and ' + (names.length - 3) + ' more'}</small></span>
        <span>{ids.length} of {total} {total === 1 ? 'answer' : 'answers'}</span>
        <ArrowRight size={16} aria-hidden="true"/>
      </button>)}
  </section>;
}

type ReportProps = {
  measurementBrand: string | null;
  project: Project; presentation: Presentation; observations: Answer[]; measurementId: string;
  evidence: Evidence;
};

export function ReportSummary(props: ReportProps) {
  return props.observations.length > 0 ? <ReportResults {...props}/> : null;
}

function ReportResults({project, measurementBrand, presentation, observations, measurementId, evidence}: ReportProps) {
  const history = presentation.history;
  const previous = previousCheck(history, measurementId);
  const current = history.find(point => point.jobId === measurementId);
  const options = availableMeasures(observations);
  const lead = options.includes('recommendationRate') ? 'recommendationRate' : options[0];
  const rates = [lead, ...options.filter(key => key !== lead)].map(key => {
    const hits = matching(observations, key);
    return { key, hits, rate: hits.length * 100 / observations.length, old: previous?.[key] };
  });
  const { hits, old } = rates[0];
  const peer = lead === 'recommendationRate' && current?.otherChoices?.[0];
  const subject = measurementBrand && measurementBrand !== project.brand ? measurementBrand : 'Your brand';
  const first = peer ? subject : measures[lead].name;
  const second = peer ? peer.name : measures.citationRate.name;
  const points = brandHistory(history).slice(-16).map(point => ({
    point,
    value: point[lead] ?? null,
    comparison: peer ? peerRate(point, peer.name) : point.citationRate,
  }));
  const chart = useRef<HTMLDivElement>(null);
  const latestId = points.at(-1)?.point.jobId;
  useLayoutEffect(() => {
    const viewport = chart.current;
    if (!viewport) return;
    // Show complete groups at both edges, including after a phone rotates.
    const fit = () => {
      const visible = Math.max(1, Math.floor(viewport.clientWidth / 64));
      viewport.style.setProperty('--checks-in-view', String(visible));
      viewport.scrollLeft = viewport.scrollWidth;
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [latestId, points.length]);
  return <>
    <section className="studio-panel report-brief">
      <div className="report-takeaway">
        <strong><BrandIcon name={project.domain} own/> {project.domain}{current && ' · ' + dateTime(current.at)}</strong>
        <h2>{subject} {lead === 'recommendationRate' ? 'was recommended' : lead === 'namedRate' ? 'was named' : 'appeared'} in {hits.length} of {observations.length} {observations.length === 1 ? 'answer' : 'answers'}.</h2>
        {current?.missing ? <p>{current.missing === 1 ? 'One missing answer is excluded.' : current.missing + ' missing answers are excluded.'} Only complete checks are compared.</p>
          : previous && old != null ? <p>That’s {percent(rates[0].rate)}, compared with {percent(old)} on {dateTime(previous.at)}.</p>
          : <p>{measures[lead].explanation}</p>}
        <button className="text-button" onClick={() => evidence(observations.map(r => r.id), 'Latest check')}>Read the answers <ArrowRight size={14}/></button>
      </div>
      <div className="report-snapshot">
        <div className="report-rings" aria-hidden="true">
          <svg viewBox="0 0 180 180" fill="none" strokeWidth="10">
            {rates.map(({key, rate}, index) => <g key={key} transform="rotate(-90 90 90)">
              <circle cx="90" cy="90" r={82 - index * 15} stroke="var(--border)"/>
              <circle cx="90" cy="90" r={82 - index * 15} stroke="currentColor" pathLength="100" strokeDasharray={rate + ' 100'}/>
            </g>)}
          </svg>
          <span><strong>{observations.length.toLocaleString()}</strong>{observations.length === 1 ? 'answer' : 'answers'}</span>
        </div>
        <div>
          {rates.map(({key, hits, rate, old}) => {
            const label = measures[key].name;
            const detail = <>
              <i aria-hidden="true"/>
              <span>{label}<small>{hits.length} of {observations.length}{old != null && ' · Was ' + percent(old)}</small></span>
              <strong>{percent(rate)}</strong>
            </>;
            return hits.length
              ? <button key={key} className="report-rate" onClick={() => evidence(hits.map(row => row.id), label)}>{detail}<ChevronRight size={14} aria-hidden="true"/></button>
              : <div key={key} className="report-rate">{detail}</div>;
          })}
        </div>
      </div>
    </section>
    {points.length >= 2 && <section className="studio-panel report-history">
      <header><h2>{peer ? 'Recommendations by check' : 'Visibility by check'}</h2></header>
      <div className="trend-tools"><span><i />{first}</span><span><i className="secondary-key" />{peer && <BrandIcon name={peer.name} size={18}/>}{second}</span></div>
      <div className="report-plot">
        <div className="report-scale" aria-hidden="true">
          {[100, 75, 50, 25, 0].map(tick => <span key={tick}>{tick}%</span>)}
        </div>
        <div ref={chart} className="report-scroll" role="region" aria-label="History by check, most recent on the right" tabIndex={0}>
          <div className="report-bars-by-check">
            {points.map(({ point, value, comparison }) => {
              const description = [dateTime(point.at), first + ' ' + percent(value), second + ' ' + percent(comparison)].join(' · ');
              return <div key={point.jobId} aria-label={description} title={description} role="img">
                {value == null || comparison == null ? <small>Gap</small>
                  : value === 0 && comparison === 0 ? <small>Both 0%</small>
                  : <><i style={{height:value+'%'}}/><i style={{height:comparison+'%'}}/></>}
                <span className="report-day">{shortDate(point.at)}</span>
              </div>;
            })}
          </div>
        </div>
      </div>
      {points.some(row => row.value == null || row.comparison == null) &&
        <p className="chart-note">A gap means this check lacks a complete pair of rates. View the data to see which rates were recorded.</p>}
      <CheckRateTable caption={peer ? 'Recommendations by check' : 'Visibility by check'} first={first} second={second} rows={points} />
    </section>}
    <ReviewQuestions key={measurementId} observations={observations} evidence={evidence}/>
  </>;
}
