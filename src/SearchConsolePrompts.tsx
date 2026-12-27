import { useEffect, useRef, useState } from 'react';
import { Plus, Search, Upload } from 'lucide-react';
import type { Project } from '../server/contracts';
import { promptKey } from '../server/prompt-origins';
import type { SearchQuery } from '../server/search-console';
import { api } from './api';
import { Select } from './Select';
import { Section } from './ui/Primitives';
import { importSearchQueries } from './search-query-import';

export function SearchConsolePrompts({ project, refresh, onPending }: { project: Project; refresh: () => Promise<void>; onPending: (busy: boolean, editing: boolean) => void }) {
  const [properties, setProperties] = useState<string[]>([]), [property, setProperty] = useState('');
  const [report, setReport] = useState<{ label: string; queries: SearchQuery[] } | null>(null);
  const [edits, setEdits] = useState(new Map<string, string>()), [selected, setSelected] = useState<string[]>([]);
  const [query, setQuery] = useState(''), [limit, setLimit] = useState(20);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const [sort, setSort] = useState('impressions');
  const inFlight = useRef(false);
  useEffect(() => {
    onPending(busy, selected.length > 0);
    return () => onPending(false, false);
  }, [busy, selected.length, onPending]);
  async function run(action: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true); setError(''); setNotice('');
    try { await action(); } catch (error) { setError((error as Error).message); } finally { inFlight.current = false; setBusy(false); }
  }
  function preview(label: string, queries: SearchQuery[]) {
    setReport({ label, queries });
    setEdits(new Map()); setSelected([]); setLimit(20); setQuery('');
  }
  const rows = (report?.queries.filter(row => row.query.toLowerCase().includes(query.trim().toLowerCase())) ?? []).sort((a,b) =>
    (sort === 'clicks' ? b.clicks - a.clicks : b.impressions - a.impressions) || a.query.localeCompare(b.query));
  const tracked = new Set(project.prompts.map(promptKey));
  const text = (value: string) => (edits.get(value) ?? value).trim();
  const prompts = [...new Map(selected.map(text).filter(value => !tracked.has(promptKey(value))).map(value => [promptKey(value), value])).values()];
  const invalid = prompts.some(value => value.length < 3 || value.length > 500);
  const visibleRows = rows.slice(0, limit);
  const visibleQueries = new Set(visibleRows.map(row => row.query));
  const hiddenCount = selected.filter(value => !visibleQueries.has(value)).length;
  return <Section title="Discover prompts from Google searches" description={'Find searches that already bring ' + project.domain + ' into Google results. Choose the wording you want to test in AI answers.'}>
    <fieldset disabled={busy} className="search-console-form" aria-label="Google query discovery">
      <p>Open the Search results report for this website in Google Search Console. Export it as CSV, unzip the download and select Queries.csv.</p>
      <div className="button-row"><label className="secondary file-upload"><Upload size={15} />Import queries for {project.domain}<input className="visually-hidden" disabled={!!selected.length} type="file" accept=".csv,text/csv" onChange={event => {
        const file = event.target.files?.[0]; event.target.value = '';
        if (file) void run(async () => { if (file.size > 2_000_000) throw new Error('Choose a Queries.csv under 2 MB.'); preview(file.name, importSearchQueries(await file.text())); });
      }} /></label><button className="secondary" disabled={!!selected.length} onClick={() => void run(async () => {
        const result = await api<{ configured: boolean; properties: string[] }>('/projects/' + project.id + '/search-console');
        setProperties(result.properties); setProperty(result.properties[0] ?? '');
        if (!result.configured) setNotice('This installation has no Google connection yet. Import a CSV above or follow the connection guide.');
        else if (!result.properties.length) setNotice('Google returned no matching properties. Check the website and the service account’s property access.');
      })}>Find connected properties</button></div>
      {properties.length > 0 && <div className="button-row"><label>Google property<Select label="Google property" value={property} onChange={setProperty} options={properties.map(value => ({ label: value, value }))} /></label>
        <button className="secondary" disabled={!!selected.length} onClick={() => void run(async () => {
          const result = await api<{ property: string; startDate: string; endDate: string; queries: SearchQuery[] }>('/projects/' + project.id + '/search-console', { property });
          preview(result.property + ' · ' + result.startDate + ' to ' + result.endDate, result.queries);
        })}>Load recent queries</button></div>}
      {report && <><h3>{report.label}</h3><p>{report.queries.length} Google searches. Select a query to turn it into a question in your own words.</p>
        <div className="button-row"><label className="search"><Search size={16}/><input placeholder="Find a query" aria-label="Find a Google query" value={query} onChange={event => { setQuery(event.target.value); setLimit(20); }} /></label>
          <Select compact searchable={false} label="Sort queries" value={sort} onChange={value => { setSort(value); setLimit(20); }} options={[{value:'impressions', label:'Most impressions'},{value:'clicks', label:'Most clicks'}]} />
        </div>
        {selected.length > 0 && <div className="button-row"><span role="status">{selected.length} selected{hiddenCount > 0 && ', including ' + hiddenCount + ' hidden'}. Track or clear these before loading another report.</span><button className="text-button" onClick={() => { setSelected([]); setEdits(new Map()); }}>Clear selection</button></div>}
        {!rows.length && <p>{query ? 'No matching queries.' : 'This report contains no visible queries. Try another date range in Search Console.'}</p>}
        <div className="prompt-suggestions">{visibleRows.map(row => <div className="prompt-suggestion" key={row.query}>
          <label><input type="checkbox" checked={selected.includes(row.query)} disabled={!selected.includes(row.query) && tracked.has(promptKey(text(row.query)))} onChange={event => setSelected(event.target.checked ? [...selected, row.query] : selected.filter(value => value !== row.query))}/><span>{row.query}<small>{row.impressions.toLocaleString()} impressions · {row.clicks.toLocaleString()} clicks{tracked.has(promptKey(text(row.query))) && ' · Already tracked'}</small></span></label>
          {selected.includes(row.query) && <label>Prompt to track<input maxLength={500} value={edits.get(row.query) ?? row.query} onChange={event => setEdits(new Map(edits).set(row.query, event.target.value))}/></label>}
        </div>)}</div>
        {rows.length > limit && <button className="text-button" onClick={() => setLimit(limit + 20)}>Show more queries</button>}
        {invalid && <p role="alert">Use 3 to 500 characters for each prompt.</p>}
        {prompts.length > 200 && <p role="alert">Choose up to 200 prompts at a time.</p>}
        <button className="primary" disabled={!prompts.length || prompts.length > 200 || invalid} onClick={() => void run(async () => {
          await api('/projects/' + project.id + '/prompts', { prompts, source: 'search_console' }); setSelected([]); setEdits(new Map()); await refresh(); setNotice('Selected prompts are now tracked.');
        })}><Plus size={16}/>Track selected prompts{prompts.length > 0 && ' (' + prompts.length + ')'}</button></>}
    </fieldset>{error && <p role="alert" className="inline-error">{error}</p>}{notice && <p role="status">{notice}</p>}
    <a href="https://github.com/surfacedby/AsCited/blob/develop/docs/search-console.md" target="_blank" rel="noreferrer">Search Console connection guide</a>
  </Section>;
}
