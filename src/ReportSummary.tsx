import { useLayoutEffect, useRef } from 'react';
import { ArrowRight, FileDown, MessagesSquare, Link, CircleCheck } from 'lucide-react';
import type { Presentation } from '../server/presentation';
import type { PublicObservation as Answer } from '../server/public-results';
import type { Project } from '../server/contracts';
import { availableMeasures, brandHistory, matching, measures, previousCheck, historyCsv, peerRate } from './visibility-model';
import { dateTime, shortDate } from './format';

export function DownloadCSV({ presentation }: {presentation: Presentation}) {
  if (!brandHistory(presentation.history).length) return null;
  function download() {
    const url = URL.createObjectURL(new Blob([historyCsv(presentation.history)], {type:'text/csv;charset=utf-8'}));
    const link = document.createElement('a');
    link.download = 'opengeo-visibility.csv';
    link.href = url;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  return <button className="primary" onClick={download}><FileDown size={15}/>Download CSV</button>;
}

export function ReportSummary({project, presentation, observations, measurementId, evidence}: {
  project: Project; presentation: Presentation; observations: Answer[]; measurementId: string;
  evidence(ids: string[], label: string): void;
}) {
  const history = presentation.history;
  const previous = previousCheck(history, measurementId);
  const current = history.find(point => point.jobId === measurementId);
  const options = availableMeasures(observations);
  const lead = options.includes('recommendationRate') ? 'recommendationRate' : options[0];
  const count = matching(observations, lead).length;
  const peer = lead === 'recommendationRate' && current?.otherChoices?.[0];
  const comparison = peer ? peer.name : measures.citationRate.name;
  const points = brandHistory(history).slice(-16);
  const chart = useRef<HTMLDivElement>(null);
  const latestId = points.at(-1)?.jobId;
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
    <section className="studio-panel report-story">
      <div><strong>{project.domain}{current && ' · ' + shortDate(current.at)}</strong>
        <h2>{project.brand} {lead === 'recommendationRate' ? 'was recommended' : lead === 'namedRate' ? 'was named' : 'appeared'} in {count} of {observations.length} {observations.length === 1 ? 'answer' : 'answers'}.</h2>
        <p>{matching(observations,'citationRate').length} linked to your website. {current?.missing ? current.missing === 1 ? 'One missing answer is excluded.' : current.missing + ' missing answers are excluded.' : previous ? 'Compare the results with ' + shortDate(previous.at) + ' below.' : ''}</p>
        <button className="text-button" onClick={() => evidence(observations.map(r => r.id), 'Latest check')}>Read the answers <ArrowRight size={14}/></button>
      </div>
    </section>
    {points.length >= 2 && <section className="studio-panel report-history">
      <header><h2>{peer ? 'How often each name was recommended' : 'How often you appeared in answers'}</h2></header>
      <div className="trend-tools"><span><i />{peer ? project.brand : measures[lead].name}</span><span><i className="secondary-key" />{comparison}</span></div>
      <div ref={chart} className="report-scroll" role="region" aria-label="History by check, most recent on the right" tabIndex={0}><div className="report-bars-by-check">
        {points.map(p => {
          const value = p[lead], second = peer ? peerRate(p, peer.name) : p.citationRate;
          const description = dateTime(p.at) + (value == null || second == null ? ' · Incomplete data' : ' · ' + measures[lead].name + ' ' + Math.round(value) + '%, ' + comparison + ' ' + Math.round(second) + '%');
          return <div key={p.jobId} aria-label={description} title={description} role="img">
            {value != null && second != null ? <><i style={{height:value+'%'}}/><i style={{height:second+'%'}}/></> : <small>Gap</small>}
            <span>{shortDate(p.at)}</span>
          </div>;
        })}
      </div></div>
    </section>}
    <section className="studio-panel report-summary">
      <header><h2>{previous ? 'Change since ' + shortDate(previous.at) : 'Results by measure'}</h2></header>
      {options.map(key => {
        const hits = matching(observations,key);
        const percent = hits.length * 100 / observations.length;
        const old = previous?.[key];
        const Icon = key === 'recommendationRate' ? CircleCheck : key === 'citationRate' ? Link : MessagesSquare;
        return <button key={key} onClick={() => evidence((hits.length ? hits : observations).map(row=>row.id),hits.length ? measures[key].name : 'All answers')}>
          <Icon size={17}/><strong>{measures[key].name}</strong><span>{hits.length} of {observations.length}</span>
          <div className="report-bars"><i style={{width: percent + '%'}} />{old != null && <i style={{width: old+'%'}} />}</div>
          <strong>{Math.round(percent)}%</strong>{old != null && <span>Was {Math.round(old)}%</span>}
        </button>;
      })}
    </section>
  </>;
}
