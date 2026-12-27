import { StaticIcons, SiteIcon } from '../src/SiteIcon';
import { BrandDirectory, BrandIcon } from '../src/BrandIcon';
import { useEffect, useState } from 'react';
import { ArrowUpRight, ChevronRight } from 'lucide-react';
import '../src/styles.css';
import '../src/workspace.css';
import '../src/journey.css';
import '../src/ui/layout.css';
import '../src/overview-start.css';
import { OverviewSummary, overviewCaption } from '../src/OverviewSummary';
import { Dialog } from '../src/ui/Dialog';
import { ProviderIcon, platformLabel } from '../src/provider-ui';
import { recommendedAlternatives } from '../src/competitor-comparison';
import { groupAnswers } from '../src/visibility-model';
import { checks, current, presentation, project } from './scenario';
import './demo.css';

// Only the tour's fixed public examples use bundled favicons. No visitor data leaves the page.
const icons = new Map(Object.entries(import.meta.glob<string>('./favicons/*.png', {eager:true, query:'?inline', import:'default'}))
  .map(([file,url]) => [file.slice('./favicons/'.length,-4),url]));
const brands = { own:'notion.com', domains:new Map([
  ['clickup','clickup.com'], ['obsidian','obsidian.md'], ['asana','asana.com'],
  ['coda','coda.io'], ['confluence','atlassian.com'],
]) };

type Selection = { title: string; rows: typeof current.rows };
const { rows, point } = current;
function Demo() {
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  const [selection, select] = useState<Selection>();
  const [list, showList] = useState('');
  const open = (ids: string[], title: string) => {
    const wanted = new Set(ids);
    select({title, rows: rows.filter(row => wanted.has(row.id))});
  };
  const items = !list ? [] : list === 'Sources' ? presentation.domains.map(d => ({name:d.label, ids:d.observationIds})) :
    list === 'Competitors' ? recommendedAlternatives(rows).sort((a,b) => b.ids.length - a.ids.length) :
      groupAnswers(rows,[]).groups.map(g => ({name:g.name, ids:g.rows.map(row => row.id)}));
  return <>
    <nav className="demo-nav"><a href="/"><img src="/wordmark.svg" width="123" height="25" alt="AsCited"/></a>
      <span>Interactive demo</span><a href="/#download">Get AsCited <ArrowUpRight size={15}/></a>
    </nav>
    <main className="demo">
      <div className="demo-heading"><h1><BrandIcon name="Notion" own size={30}/> Notion <span>/</span> Overview</h1>
        <p>{overviewCaption(rows, 0, false)} Illustrative data.</p></div>
      <fieldset className="demo-controls" disabled={!ready} aria-label="Explore results">
        <OverviewSummary project={project} presentation={presentation} observations={rows} measurementId={point.jobId}
          analyzing={false} evidence={open} visit={showList}
          openCheck={id => {
            const check = checks.find(c => c.point.jobId === id);
            if (check) select({title:new Date(id).toLocaleDateString('en-US',{dateStyle:'long',timeZone:'UTC'}), rows:check.rows});
          }}/>
      </fieldset>
      <p className="demo-note">This demo illustrates how to read a check. It does not measure Notion or compare provider performance. Available engines depend on your connection.</p>
    </main>
    {selection ? <Dialog title={selection.title} variant="drawer" close={() => select(undefined)}>
      <p>{selection.rows.length} illustrative {selection.rows.length === 1 ? 'answer' : 'answers'} · Written for this demo</p>
      {selection.rows.map(r => <article key={r.id} className="demo-answer">
        <span><ProviderIcon provider={r.platform} size={17}/>{platformLabel(r.platform)}</span>
        <h3>{r.prompt}</h3><p>{r.answer}</p>
        <small>Cited websites · {r.citations.map(c => new URL(c.url).hostname).join(', ')}</small>
      </article>)}
    </Dialog> : list && <Dialog title={list} variant="drawer" close={() => showList('')}>
      {items.map(item => <button className="demo-item" key={item.name} onClick={() => open(item.ids,item.name)}>
        <strong>{list === 'Competitors' ? <BrandIcon name={item.name}/> : list === 'Sources' && <SiteIcon domain={item.name}/>} {item.name}</strong><span>{item.ids.length} answers <ChevronRight size={15}/></span>
      </button>)}
    </Dialog>}
  </>;
}
export function Tour() {
  return <StaticIcons.Provider value={icons}>
    <BrandDirectory.Provider value={brands}><Demo/></BrandDirectory.Provider>
  </StaticIcons.Provider>;
}
