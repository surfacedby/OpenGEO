import { Loading } from './ui/Loading';
import { BrandIcon } from './BrandIcon';
import { useId, useState, useRef, useLayoutEffect, useEffect, useSyncExternalStore } from 'react';
import { ArrowDown, ArrowUp, ChevronRight, Info } from 'lucide-react';
import type { PublicObservation as Answer } from '../server/public-results';
import type { HistoryPoint } from '../server/presentation';
import { availableMeasures, brandHistory, matching, measures, previousCheck, peerRate, type Measure } from './visibility-model';
import { answerGroups } from './answer-groups';
import { dateTime, shortDate } from './format';
import { useApiResource } from './useApiResource';
import { Dialog } from './ui/Dialog';
import { AnswerList } from './DataPresentation';

const useChartLayout = typeof window === 'undefined' ? useEffect : useLayoutEffect;
const rate = (n: number) => Math.round(n) + '%';
function HistoryAnswers({ projectId, point, close }: { projectId: string; point: HistoryPoint; close(): void }) {
  const {data, error, retry} = useApiResource<Answer[]>('/projects/' + projectId + '/checks/' + point.jobId + '/answers', point.at);
  return <Dialog variant="drawer" title={dateTime(point.at)} close={close}>
    {error ? <div role="alert">{error} <button className="secondary" onClick={retry}>Try again</button></div>
      : !data ? <Loading label="Opening answers" shape="rows"/> : !data.length ? <p>No answers were saved for this check.</p> : <AnswerList observations={data} />}
  </Dialog>;
}

/** Checks are discrete observations. Missing measurements break both the line and its fill. */
function series(points: HistoryPoint[], metric: Measure) {
  let line = '', fill = '', start: number | undefined;
  const values = points.map(p => p[metric]);
  values.forEach((value, i) => {
    if (value == null) return;
    const x = i * 100 / (points.length - 1), y = 100 - value;
    if (start === undefined) {
      start = x;
      line += 'M' + x + ' ' + y;
      fill += 'M' + x + ' 100L' + x + ' ' + y;
    } else {
      const half = x - 50 / (points.length - 1);
      const curve = 'C' + half + ' ' + (100 - values[i - 1]!) + ' ' + half + ' ' + y + ' ' + x + ' ' + y;
      line += curve;
      fill += curve;
    }
    if (values[i + 1] == null) { fill += 'L' + x + ' 100Z'; start = undefined; }
  });
  return {line, fill};
}

type TrendProps = {
  openCheck?(jobId: string): void;
  rows: Answer[]; history: HistoryPoint[]; projectId?: string; measurementId?: string;
  selected: Measure; select(key: Measure): void; open(rows: Answer[], label: string): void;
};

const compactQuery = '(max-width: 500px)';
function watchWidth(changed: () => void) {
  const media = window.matchMedia(compactQuery);
  media.addEventListener('change', changed);
  return () => media.removeEventListener('change', changed);
}

// Static HTML has no viewport. CSS selects the correct history range before hydration,
// then only the active chart stays mounted. Resizing preserves the user's chosen range.
export function CheckTrend(props: TrendProps) {
  const compact = useSyncExternalStore(watchWidth, () => window.matchMedia(compactQuery).matches, () => null);
  if (compact === null) return <>
    <Trend {...props} compact={false} initialClass=" wide-trend"/>
    <Trend {...props} compact initialClass=" narrow-trend"/>
  </>;
  return <Trend {...props} compact={compact}/>;
}

function Trend({ openCheck, rows, history, projectId, measurementId, selected, select, open, compact, initialClass = '' }: TrendProps & {compact: boolean; initialClass?: string}) {
  const id = useId();
  const [compare, setCompare] = useState(true);
  const [requestedLimit, setLimit] = useState<number>();
  const limit = requestedLimit ?? (compact ? 8 : 16);
  const [highlight, setHighlight] = useState<string>();
  const [detail, setDetail] = useState<HistoryPoint>();
  const options = availableMeasures(rows);
  const second = selected === 'citationRate' ? options[0] : 'citationRate';
  const checks = brandHistory(history);
  const end = checks.findIndex(point => point.jobId === measurementId);
  const points = checks.slice(0, end + 1).slice(-limit);
  const chart = useRef<HTMLDivElement>(null);
  const peer = selected === 'recommendationRate' ? points.at(-1)?.otherChoices?.[0]?.name : undefined;
  const compared = peer ? points.map(row => ({...row, [second]: peerRate(row,peer)})) : points;
  const secondName = peer || measures[second].name;
  const previous = previousCheck(history, measurementId);
  const trend = points.length >= 2 && points.filter(p => p[selected] != null).length >= 2;
  useChartLayout(() => {
    const viewport = chart.current;
    if (viewport) viewport.scrollLeft = viewport.scrollWidth;
  }, [measurementId, limit, trend]);
  const active = compared.find(p => p.jobId === highlight);
  const hits = matching(rows, selected);
  const label = measures[selected].name;
  // Demo dates represent a fixed reporting calendar, even across time zones.
  const stamp = openCheck ? (at: string) => new Date(at).toLocaleString('en-US', {timeZone:'UTC', month:'short', day:'numeric', hour:'numeric', minute:'2-digit'}) : dateTime;
  const day = openCheck ? (at: string) => new Date(at).toLocaleDateString('en-US', {timeZone:'UTC', month:'short', day:'numeric'}) : shortDate;
  const lines = trend ? series(points, selected) : null;
  return <section className={"studio-panel check-trend" + initialClass} aria-label="Your visibility at a glance">
    <div className="measure-select">
      {options.map(key => {
        const count = matching(rows, key).length;
        const delta = previous?.[key] != null && previous.collected === rows.length ?
          count - Math.round(previous[key] * previous.collected / 100) : null;
        return <button key={key} aria-pressed={selected === key} onClick={() => select(key)}>
          <span>{measures[key].name}</span>
          {trend && points.filter(p => p[key] != null).length >= 2 && <svg className="mini-series" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
            <path d={series(points,key).line} fill="none" stroke="currentColor" strokeWidth="1.6" vectorEffect="non-scaling-stroke"/>
          </svg>}
          <strong>{rate(count * 100 / rows.length)}
            {delta !== null && delta !== 0 && <small className={delta > 0 ? 'positive' : 'negative'}>
              {delta > 0 ? <ArrowUp size={13} /> : <ArrowDown size={13} />}{Math.abs(delta)} {Math.abs(delta) === 1 ? 'answer' : 'answers'}
            </small>}
          </strong>
          <span>{count} of {rows.length} answers</span>
        </button>;
      })}
    </div>
    <div className="trend-tools">
      <span><i />{label}</span>
      {compare && trend && <span><i className="secondary-key" />{peer && <BrandIcon name={peer} size={18}/>}{secondName}</span>}
      {trend && <button className="secondary" aria-pressed={compare} onClick={() => setCompare(!compare)}>{compare ? 'Hide comparison' : peer ? 'Compare with ' + peer : second === 'citationRate' ? 'Compare with citations' : 'Compare with brand presence'}</button>}
      {points.length > 8 || end >= 8 ? <select aria-label="Check history length" value={limit === 32 && end < 16 ? 16 : limit} onChange={e => setLimit(Number(e.target.value))}>
        {[8,16,32].filter(n => n === 8 || end >= n/2).map(n => <option key={n} value={n}>Last {Math.min(n, end+1)} checks</option>)}
      </select> : null}
    </div>
    {lines ? <div className="trend-window" ref={chart}><div className="trend-plot" style={{ minWidth: (points.length - 1) * 24 }} onMouseLeave={() => setHighlight(undefined)}>
      {[0,25,50,75,100].map(n => <span className="trend-grid" key={n} style={{bottom:n+'%'}}><span>{n}%</span></span>)}
      <svg aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none">
        <defs><linearGradient id={id} x1="0" y1="0" x2="0" y2="1"><stop stopColor="currentColor" stopOpacity=".29"/><stop offset="1" stopColor="currentColor" stopOpacity=".015"/></linearGradient></defs>
        <path d={lines.fill} fill={'url(#'+id+')'} />
        {compare && <path d={series(compared,second).line} stroke="var(--violet)" strokeDasharray="5 4" strokeWidth="2" vectorEffect="non-scaling-stroke" fill="none" />}
        <path d={lines.line} stroke="currentColor" strokeWidth="3" vectorEffect="non-scaling-stroke" fill="none" />
      </svg>
      {points.map((p,i) => {
        const left = 100*i/(points.length - 1) + '%';
        const value = p[selected], other = compared[i][second];
        const reading = value == null ? 'Incomplete check' : rate(value);
        return <div key={p.jobId} className="trend-column" style={{left}}>
          {compare && other != null && <i style={{bottom: other + '%'}} />}
          <button style={{bottom: value == null ? '50%' : value + '%'}} aria-label={stamp(p.at) + ', ' + label + ' · ' + reading + '. Read answers'}
            onMouseEnter={() => setHighlight(p.jobId)} onFocus={() => setHighlight(p.jobId)} onBlur={() => setHighlight(undefined)}
            onClick={() => openCheck ? openCheck(p.jobId) : setDetail(p)}>{value == null ? <Info size={15}/> : <i />}</button>
          {(i === points.length - 1 || (i % Math.ceil((points.length - 1) / (points.length <= 8 ? 3 : 4)) === 0 && points.length - 1 - i >= (points.length - 1)/6)) && <span>{day(p.at)}</span>}
        </div>;
      })}
    </div>
      {active && <div className="trend-tooltip"><output>{stamp(active.at)} · {label} {active[selected] == null ? 'unavailable' : rate(active[selected])}
        {compare && active[second] != null && ' · ' + secondName + ' ' + rate(active[second])}</output></div>}
    </div> : <div className="trend-breakdown">
      {[...answerGroups(rows,'prompt')].slice(0,6).map(([prompt, group], i) => <button key={prompt} onClick={() => open(group, prompt)}>
        <span>{i + 1}</span><span>{prompt}</span><strong className={matching(group,selected).length ? 'hit' : ''}>{matching(group,selected).length} of {group.length}</strong><ChevronRight size={14} />
      </button>)}
    </div>}
    <div className="trend-foot"><span>{measures[selected].explanation}</span>
      <button className="text-button" onClick={() => open(hits.length ? hits : rows, hits.length ? label : 'All answers')}>Read {hits.length || rows.length} {(hits.length || rows.length) === 1 ? 'answer' : 'answers'} <ChevronRight size={14} /></button>
    </div>
    {detail && projectId && <HistoryAnswers point={detail} projectId={projectId} close={() => setDetail(undefined)} />}
  </section>;
}
