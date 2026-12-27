import { Loading } from './ui/Loading';
import { focusResults } from './ui/focusResults';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { ArrowUpRight, BookOpen, Building2, Check, ChevronDown, ChevronRight, FileText, House, Layers3, Scale, Search, ShoppingBag, Tags, X } from 'lucide-react';
import type { Finding, PageSummary } from '../server/contracts';
import { pageAvailable, pageSearchExclusion, pageType, pageTypeLabels, type PageType } from '../server/page-classification';
import type { PageFocus } from '../server/page-focus';
import type { PageCatalog } from '../server/page-catalog';
import { useApiResource as usePageRequest } from './useApiResource';
import { shortDate } from './format';
import { EmptyState, Pagination, Tabs, Toolbar } from './ui/Primitives';
import { Dialog } from './ui/Dialog';
import { Select } from './Select';
import { targetLabel } from './finding-groups';
import { Findings } from './Findings';
import './pages.css';
import './insight-tabs.css';

const pageIcons = { home: House, product: ShoppingBag, pricing: Tags, article: FileText, documentation: BookOpen, company: Building2, legal: Scale, other: Layers3 } satisfies Record<PageType, typeof FileText>;
const focusLabels: Record<PageFocus, string> = {
  missingTitle: 'Missing a title', missingDescription: 'Missing a description', missingSchema: 'No structured data',
  noindex: 'Marked to stay out of search', unavailable: 'Unavailable pages',
};
type Group = ReturnType<PageCatalog['list']>['groups'][number];

function PageCollection({ group, active, choose }: { group: Group; active: boolean; choose: () => void }) {
  const type = group.name as PageType, Icon = pageIcons[type], label = pageTypeLabels[type];
  return <button type="button" className="page-collection" data-type={type} aria-pressed={active} onClick={choose} aria-label={'Filter by ' + label}>
    <span className="page-type-symbol"><Icon size={20} aria-hidden="true" /></span>
    <span><strong>{label}</strong><small>{group.count.toLocaleString()} {group.count === 1 ? 'page' : 'pages'}</small></span>
    {active ? <Check size={17} /> : <ChevronRight size={17} />}
  </button>;
}

type CatalogProps = {
  focus?: PageFocus; clearFocus: () => void; checkId: string; revision: string; projectId: string;
  run: (action: () => Promise<unknown>) => Promise<void>;
};

/** Keep the keyboard destination stable while resetting stale search, tabs and pagination. */
export function AuditPages(props: CatalogProps) {
  const catalog = useRef<HTMLElement>(null);
  const previous = useRef(props.focus);
  useEffect(() => {
    if (previous.current || props.focus) focusResults(catalog.current);
    previous.current = props.focus;
  }, [props.focus]);
  return <section className="panel page-catalog" ref={catalog} tabIndex={-1} aria-label="Page results">
    <Catalog key={props.focus ?? 'all'} {...props} catalog={catalog} />
  </section>;
}

function Catalog({ checkId, revision, projectId, run, focus, clearFocus, catalog }: CatalogProps & { catalog: RefObject<HTMLElement> }) {
  const [query, setQuery] = useState(''), [tab, setTab] = useState<'all' | 'attention' | 'unavailable' | 'excluded'>('all');
  const [grouping, setGrouping] = useState('type'), [selected, setSelected] = useState<PageSummary | null>(null), [groupPage, setGroupPage] = useState(0);
  const [category, setCategory] = useState('');
  const [showAll, setShowAll] = useState(false);
  const selectCategory = (name: string) => {
    setCategory(name);
    focusResults(catalog.current);
  };
  const base = `/projects/${projectId}/checks/${checkId}/pages`;
  const filter: Record<string, string> = focus ? { focus } : {};
  const params = new URLSearchParams({ ...filter, query, tab, grouping, groupOffset: String(groupPage * 20) });
  const request = usePageRequest<ReturnType<PageCatalog['list']>>(base + '?' + params, revision, 150);
  const detail = usePageRequest<{ page: PageSummary; findings: Finding[] }>(selected ? base + '/' + selected.id : null, revision);
  const opened = detail.data?.page ?? selected;
  const counts = request.data?.counts;
  useEffect(() => {
    if (request.data) setGroupPage(current => Math.min(current, Math.max(0, Math.ceil(request.data!.groupCount / 20) - 1)));
  }, [request.data?.groupCount]);
  const changeTab = (value: typeof tab) => { setTab(value); setGroupPage(0); setCategory(''); };
  const collections = grouping === 'type' && !query ? [...(request.data?.groups ?? [])].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)) : [];
  const visible = collections.length > 1 ? collections.find(group => group.name === category) : undefined;
  const groups: Group[] | undefined = visible ? [visible] : request.data?.groups;
  return <>
    {focus && <div className="focus-notice"><span>Showing pages · <strong>{focusLabels[focus]}</strong></span>
      <button className="text-button" onClick={clearFocus}>Show all pages<X size={15}/></button>
    </div>}
    <div className="pages-navigation"><Tabs label="Website pages" panelId="website-pages" value={tab} onChange={changeTab} items={[
      { value: 'all', label: focus ? 'Matching pages' : 'All pages', count: counts?.allPages },
      { value: 'attention', label: 'Needs attention', count: counts?.attention },
      { value: 'unavailable', label: 'Unavailable', count: counts?.unavailable },
      { value: 'excluded', label: 'Not for search', count: counts?.excluded },
    ]} /></div>
    <div id="website-pages" role="tabpanel" className="pages-hub">
      {tab === 'attention' && <p className="small">Unavailable pages and pages with unresolved checks. Pages excluded from search are listed separately.</p>}
      <Toolbar actions={<Select label="Group pages" compact searchable={false} value={grouping} onChange={value => { setGrouping(value); setGroupPage(0); setCategory(''); }} options={[{ value: 'type', label: 'Group by page type' }, { value: 'folder', label: 'Group by folder' }, { value: 'none', label: 'No grouping' }]} />}>
        <label className="search"><Search size={16} /><input aria-label="Search audited pages" placeholder="Find a page" maxLength={300} value={query} onChange={event => { setQuery(event.target.value); setGroupPage(0); setCategory(''); }} /></label>
      </Toolbar>
      {tab === 'excluded' && <p className="pages-note">These pages ask search engines to skip them or require sign-in. Keep private pages private; change an exclusion only when you intend the page to be public.</p>}
      {collections.length > 1 && <div className="page-collections">
        {collections.slice(0, showAll ? undefined : 3).map(group => <PageCollection key={group.name} group={group} active={group === visible}
          choose={() => selectCategory(group === visible ? '' : group.name)} />)}
        {collections.length > 3 && <button className="text-button" aria-expanded={showAll} onClick={() => setShowAll(!showAll)}>{showAll ? 'Show fewer groups' : 'Show all ' + collections.length + ' groups'}<ChevronDown size={15} /></button>}
      </div>}
      <PageRequestStatus request={request} />
      {visible && <button className="text-button page-clear" onClick={() => selectCategory('')}><X size={15} />Show all page types</button>}
      {groups?.map(group => <PageGroup key={JSON.stringify([focus, grouping, tab, query, category, group.name])} label={grouping === 'type' ? pageTypeLabels[group.name as keyof typeof pageTypeLabels] : group.name} group={group} path={base + '?' + new URLSearchParams({ ...filter, query, tab, grouping, group: group.name })} revision={revision} open={setSelected} />)}
      {request.data && <Pagination page={groupPage} total={request.data.groupCount} pageSize={20} label="Page groups" unit="groups" onChange={next => { setGroupPage(next); focusResults(catalog.current); }} />}
      {request.data && !request.data.total && <EmptyState icon={FileText} title={query || focus ? 'No matching pages' : tab === 'attention' ? 'No open issues on these public pages' : tab === 'unavailable' ? 'No unavailable pages in this audit' : tab === 'excluded' ? 'No search exclusions found' : 'Your pages will appear here'} action={query ? <button className="secondary" onClick={() => setQuery('')}>Clear search</button> : !focus && tab !== 'all' ? <button className="secondary" onClick={() => changeTab('all')}>Show all pages</button> : undefined}>
        {query ? 'Try a different page title or address.' : 'This view includes only pages AsCited checked. It does not measure visits or prove that AI can read every page.'}
      </EmptyState>}
    </div>
    {opened && <Dialog title={opened.title || targetLabel(opened.url)} variant="drawer" close={() => setSelected(null)}>
      <div className="page-reader">
        <a className="page-reader-url" href={opened.url} target="_blank" rel="noreferrer">{opened.url}<ArrowUpRight size={15} /></a>
        <div className="page-reader-facts"><span>{pageTypeLabels[pageType(opened)]}</span><span>HTTP {opened.status}</span><span>Checked {shortDate(opened.fetchedAt)}</span></div>
        {pageSearchExclusion(opened) && <p className="pages-note">{pageSearchExclusion(opened)}. This page is not included in the public-page attention list.</p>}
        {!pageSearchExclusion(opened) && <section><h3>Page improvements</h3><PageRequestStatus request={detail} />{detail.data && <Findings findings={detail.data.findings} projectId={projectId} run={run} mode="audit" emptyTitle="No open page improvements" emptyMessage="No unfinished findings from this saved check. Search rankings and AI citations are measured separately." />}</section>}
        <section><h3>Page details</h3><dl className="page-detail-list">
          <dt>Page title</dt><dd>{opened.title || 'Not found'}</dd>
          <dt>Search description</dt><dd>{opened.description || 'Not found'}</dd>
          <dt>Main headings</dt><dd>{opened.h1.length ? <ul>{opened.h1.map((heading, index) => <li key={index}>{heading}</li>)}</ul> : 'Not found'}</dd>
          <dt>Preferred address</dt><dd>{opened.canonical || 'No canonical declared'}</dd>
          <dt>Structured data</dt><dd>{opened.schemaTypes.length ? opened.schemaTypes.join(', ') : 'No Schema.org types identified'}{opened.structuredDataLimitations?.map(note => <p className="small" key={note}>{note}</p>)}</dd>
        </dl></section>
      </div>
    </Dialog>}
  </>;
}

function PageGroup({ label, group, path, revision, open }: { label: string; group: Group; path: string; revision: string; open: (page: PageSummary) => void }) {
  const heading = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState(true), [pageIndex, setPageIndex] = useState(0);
  const currentPage = Math.min(pageIndex, Math.max(0, Math.ceil(group.count / 10) - 1));
  const request = usePageRequest<ReturnType<PageCatalog['list']>>(expanded && currentPage ? path + '&offset=' + currentPage * 10 : null, revision);
  const shown: { page: PageSummary; openChecks: number }[] = currentPage ? request.data?.rows ?? [] : group.rows;
  return <section className="page-group">
    <button ref={heading} className="page-group-heading" onClick={() => setExpanded(value => !value)} aria-expanded={expanded}>{expanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}<strong>{label}</strong><span>{group.count} {group.count === 1 ? 'page' : 'pages'}</span></button>
    {expanded && <><PageRequestStatus request={request} /><div className="table-wrap"><table className="analytics-table responsive-evidence-table page-inventory-table"><caption className="visually-hidden">{label}</caption>
      <thead><tr><th>Page</th><th>Access</th><th>Open checks</th><th>Last checked</th></tr></thead>
      <tbody>{shown.map(({ page, openChecks }) => {
        const type = pageType(page), Icon = pageIcons[type];
        return <tr key={page.id}>
        <td><div className="page-title-group" data-type={type}>
          <span className="page-type-symbol"><Icon size={19} aria-hidden="true" /></span>
          <div><button className="page-title-button" onClick={() => open(page)}>{page.title || targetLabel(page.url)}</button><small className="page-address" title={page.url}>{targetLabel(page.url)}</small></div>
        </div></td>
        <td data-label="Access"><span className={'badge ' + (pageSearchExclusion(page) ? 'low' : pageAvailable(page) ? 'good' : 'high')}>{pageSearchExclusion(page) ? 'Not for search' : pageAvailable(page) ? 'Available' : 'Unavailable'}</span></td>
        <td data-label="Open checks"><button className="text-button" onClick={() => open(page)}>{pageSearchExclusion(page) ? 'View details' : openChecks ? `${openChecks} to review` : !pageAvailable(page) ? 'Review access' : 'View details'}<ChevronRight size={14} /></button></td>
        <td data-label="Last checked">{shortDate(page.fetchedAt)}</td>
      </tr>;
      })}</tbody>
    </table></div><Pagination page={currentPage} total={group.count} pageSize={10} label={label} unit="pages" onChange={next => { setPageIndex(next); focusResults(heading.current); }} /></>}
  </section>;
}

function PageRequestStatus({ request }: { request: { data: unknown; loading: boolean; error: string; retry: () => void } }) {
  if (request.error) return <p role="alert">Could not load these pages. <button className="text-button" onClick={request.retry}>Try again</button></p>;
  return request.loading && request.data == null ? <Loading label="Loading page details" shape="rows"/> : null;
}
