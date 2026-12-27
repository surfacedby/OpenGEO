import { ArrowRight, ArrowUpRight, CircleCheck, FileSearch, Globe, MessagesSquare, ScanSearch } from "lucide-react";
import type { PageFocus } from "../server/page-focus";
import type { Presentation } from "../server/presentation";
import type { Project } from "../server/contracts";
import identity from "../brand/identity.json";
import "./overview-start.css";

type Setup = {
  project: Project;
  canMeasure: boolean;
  action: { label: string; action: () => void };
  busy: boolean;
  checkSite?: () => void;
};

/** The same decision that starts a check drives its explanation and the sole next action. */
export function FirstCheck({ project, canMeasure, action, busy, checkSite }: Setup) {
  const count = project.prompts.length;
  const subject = count === 1 ? "1 question" : count.toLocaleString() + " questions";
  const title = !count ? "What would a customer ask?" : !canMeasure ? "Choose where to ask" : "See who gets recommended";
  const detail = !count
    ? "Start with a question someone would ask before choosing a business like " + project.brand + ". Track it to see who gets recommended and which websites get cited."
    : !canMeasure ? "You’ve saved " + subject + ". Connect an AI service to see its answers and the websites it cites."
    : "You’ve saved " + subject + ". Review the answers side by side to see when " + project.brand + " makes the shortlist.";
  return <section className="first-check" aria-labelledby="first-heading">
    <div>
      <h2 id="first-heading"><MessagesSquare size={16} />Your next steps</h2>
      <h3>{title}</h3>
      <p>{detail}</p>
      <div className="first-controls">
        <button className="primary" disabled={busy} onClick={action.action}>{action.label}<ArrowRight size={16} /></button>
        {checkSite && <button className="text-button" disabled={busy} onClick={checkSite}><ScanSearch size={16} />Check website health</button>}
      </div>
    </div>
    <svg className="first-orbit" viewBox="0 0 340 230" aria-hidden="true">
      <g fill="none" stroke="currentColor" transform="rotate(-23 170 115)">
        {Array.from({length: 19}, (_, i) => <ellipse key={i} cx={177+i*2} cy="115" rx={76+i*9} ry={60+i*3} opacity={.48-i*.019}/>)}
        <circle cx="301" cy="73" r="6" fill="currentColor"/><circle cx="73" cy="142" r="4" fill="currentColor"/>
      </g>
      <g transform="translate(135 83) scale(.74)" fill="currentColor">
        {[0,54].map(x => <path key={x} transform={'translate(' + x + ' 0)'} d={identity.quote}/>)}
      </g>
    </svg>
  </section>;
}

type Audit = Presentation["audit"];
type Review = { title: string; detail: string; count: number; focus: PageFocus };

function priorities(audit: Audit): Review[] {
  const missing = audit.pages - audit.available;
  return [
    { title: "Check unavailable pages", count: missing, detail: "Look for broken links or a server error before changing the content.", focus: "unavailable" },
    { title: "Confirm search exclusions", count: audit.noindex, detail: "Check whether these pages should stay out of search results.", focus: "noindex" },
    { title: "Add missing page titles", count: audit.available - audit.titles, detail: "Name the product, service or question each page covers.", focus: "missingTitle" },
    { title: "Write page descriptions", count: audit.available - audit.descriptions, detail: "Summarize what a visitor will find in one specific sentence.", focus: "missingDescription" },
    { title: "Review structured data", count: audit.available - audit.structuredData, detail: "Structured data can identify products, events or articles. Skip it if nothing fits.", focus: "missingSchema" },
  ] satisfies Review[];
}

/** Never count an inaccessible page as a page missing a title or description. */
export function AuditSummary({ audit, domain, findingCounts, openAudit }: {
  audit: Audit; domain: string; findingCounts: { total: number; done: number }; openAudit: (focus?: PageFocus) => void;
}) {
  const rows = [{ label: "Page titles", count: audit.titles }, { label: "Page descriptions", count: audit.descriptions }, { label: "Structured data", count: audit.structuredData }];
  const issues = priorities(audit).filter(item => item.count > 0).slice(0, 3);
  const percent = audit.available / audit.pages * 100;
  return <div className="site-brief">
    <section className="studio-panel">
      <header><h2>Your website at a glance</h2><button className="text-button" onClick={() => openAudit()}>Explore pages <ArrowUpRight size={15}/></button></header>
      <div className="site-tally">
        <div className="page-visual-body">
          <svg viewBox="0 0 100 100" aria-hidden="true">
            <circle cx="50" cy="50" r="44" pathLength="100"/>
            <circle cx="50" cy="50" r="44" pathLength="100" strokeDasharray={percent + ' 100'} transform="rotate(-90 50 50)"/>
          </svg>
          <Globe size={19}/><strong>{audit.pages.toLocaleString()}</strong><span>{audit.pages === 1 ? "page inspected" : "pages inspected"}</span>
        </div>
        <div><strong>{domain}</strong><p>{audit.available.toLocaleString()} of {audit.pages.toLocaleString()} available</p>
          {audit.noindex > 0 && <p>{audit.noindex} marked to stay out of search</p>}
        </div>
      </div>
      {audit.available > 0 && <div className="site-checks">{rows.map(({ label, count }) =>
        <div key={label}><span>{label}</span><span className="coverage-track" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={audit.available} aria-valuenow={count} aria-valuetext={count + " of " + audit.available + " available pages"}>
          <span style={{width: count / audit.available * 100 + "%"}}/>
        </span><strong>{count.toLocaleString()} / {audit.available.toLocaleString()}</strong></div>)}</div>}
    </section>
    <section className="studio-panel review-order">
      <header><h2><FileSearch size={17}/>Where to start</h2></header>
      {issues.map(item => <button key={item.title} onClick={() => openAudit(item.focus)}>
        <span><strong>{item.title}</strong><small>{item.detail}</small></span>
        <span>{item.count.toLocaleString()} {item.count === 1 ? "page" : "pages"}</span><ArrowRight size={15}/>
      </button>)}
      {!issues.length && <p><CircleCheck size={20}/>All inspected pages are available and include titles, descriptions and structured data. Review the individual pages for other findings.</p>}
      {findingCounts.total > 0 && <footer>
        <span>{findingCounts.done.toLocaleString()} of {findingCounts.total.toLocaleString()} page findings resolved</span>
        <button className="text-button" onClick={() => openAudit()}>Review findings <ArrowRight size={14}/></button>
      </footer>}
    </section>
  </div>;
}
