import './page-health.css';
import { AlignLeft, Braces, ChevronRight, EyeOff, Globe, Type } from 'lucide-react';
import type { Presentation } from '../server/presentation';
import type { PageFocus } from '../server/page-focus';
import { CoverageRing } from './ui/Primitives';
import { SiteIcon } from './SiteIcon';

type Audit = Presentation['audit'];

/** Access is measured across inspected pages. Metadata is measured only on pages we could read. */
export function PageHealth({ audit, domain, projectId, focus, choose }: {
  audit: Audit; domain: string; projectId: string; focus?: PageFocus; choose: (focus: PageFocus) => void;
}) {
  const { pages, available, noindex } = audit;
  if (!pages) return null;
  const unavailable = pages - available;
  const rows = [
    { label: 'Page titles', count: audit.titles, key: 'missingTitle', Icon: Type },
    { label: 'Descriptions', count: audit.descriptions, key: 'missingDescription', Icon: AlignLeft },
    { label: 'Structured data', count: audit.structuredData, key: 'missingSchema', Icon: Braces },
  ] as const;
  return <section className="panel page-health" aria-label="Website health">
    <div className="health-access">
      <div className="health-ring"><CoverageRing count={available} total={pages} label="inspected pages available" /><span>Available</span></div>
      <div>
        <span className="health-domain"><SiteIcon domain={domain} projectId={projectId} size={21}/>{domain}</span>
        <h2>{pages.toLocaleString()} {pages === 1 ? 'page inspected' : 'pages inspected'}</h2>
        {unavailable ? <button className="text-button" aria-pressed={focus === 'unavailable'} onClick={() => choose('unavailable')}>
          Review {unavailable.toLocaleString()} unavailable <ChevronRight size={15}/>
        </button> : <span className="health-success"><Globe size={14}/>All inspected pages are available</span>}
        {!!noindex && <button className="text-button" aria-pressed={focus === 'noindex'} onClick={() => choose('noindex')}>
          <EyeOff size={15}/>{noindex.toLocaleString()} set to stay out of search <ChevronRight size={15}/>
        </button>}
      </div>
    </div>
    <div className="health-metadata">
      <header><h2>Page details</h2><span>{available.toLocaleString()} {available === 1 ? 'page available' : 'pages available'}</span></header>
      {available ? rows.map(({label, count, key, Icon}) => {
        const missing = available - count;
        const contents = <>
          <span><Icon size={15}/>{label}</span>
          <span className="health-meter" aria-hidden="true"><span style={{width: 100 * count / available + '%'}}/></span>
          <span>{count.toLocaleString()} / {available.toLocaleString()}</span>
          <strong>{missing ? <>{missing.toLocaleString()} {key === 'missingSchema' ? 'to review' : 'missing'} <ChevronRight size={15}/></> : 'Complete'}</strong>
        </>;
        return missing ? <button key={key} className="health-row" aria-pressed={focus === key} onClick={() => choose(key)}>{contents}</button>
          : <div className="health-row" key={key}>{contents}</div>;
      }) : <p>Review access first. Titles, descriptions and structured data can only be checked on available pages.</p>}
    </div>
  </section>;
}
