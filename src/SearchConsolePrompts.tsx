import { useState } from 'react';
import { Plus, Search } from 'lucide-react';
import type { Project } from '../server/contracts';
import type { SearchQuery } from '../server/search-console';
import { api } from './api';
import { Section } from './ui/Primitives';
import { importSearchQueries } from './search-query-import';

export function SearchConsolePrompts({ project, refresh }: { project: Project; refresh: () => Promise<void> }) {
  const [properties, setProperties] = useState<string[]>([]), [property, setProperty] = useState('');
  const [report, setReport] = useState<{ label: string; queries: SearchQuery[] } | null>(null);
  const [edits, setEdits] = useState<Record<string, string>>({}), [selected, setSelected] = useState<string[]>([]);
  const [query, setQuery] = useState(''), [limit, setLimit] = useState(20);
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  async function run(action: () => Promise<void>) {
    setBusy(true); setError(''); setNotice('');
    try { await action(); } catch (error) { setError((error as Error).message); } finally { setBusy(false); }
  }
  function preview(label: string, queries: SearchQuery[]) {
    setReport({ label, queries: [...queries].sort((a,b) => b.impressions - a.impressions || b.clicks - a.clicks || a.query.localeCompare(b.query)) });
    setEdits({}); setSelected([]); setLimit(20); setQuery('');
  }
  const rows = report?.queries.filter(row => row.query.toLowerCase().includes(query.trim().toLowerCase())) ?? [];
  const tracked = new Set(project.prompts.map(prompt => prompt.toLowerCase()));
  const text = (value: string) => (edits[value] ?? value).trim();
  const prompts = [...new Map(selected.map(text).filter(value => !tracked.has(value.toLowerCase())).map(value => [value.toLowerCase(), value])).values()];
  return <Section title="Discover prompts from Google searches" description={'Find searches that already bring ' + project.domain + ' into Google results. Choose the wording you want to test in AI answers.'}>
    <fieldset disabled={busy} className="search-console-form" aria-label="Google query discovery">
      <p>Open the Search results report for this website in Google Search Console. Export it as CSV, unzip the download and select Queries.csv.</p>
      <div className="button-row"><label>Import queries for {project.domain}<input type="file" accept=".csv,text/csv" onChange={event => {
        const file = event.target.files?.[0]; event.target.value = '';
        if (file) void run(async () => { if (file.size > 2_000_000) throw new Error('Choose a Queries.csv under 2 MB.'); preview(file.name, importSearchQueries(await file.text())); });
      }} /></label><button className="secondary" onClick={() => void run(async () => {
        const result = await api<{ configured: boolean; properties: string[] }>('/projects/' + project.id + '/search-console');
        setProperties(result.properties); setProperty(result.properties[0] ?? '');
        if (!result.configured) setNotice('This installation has no Google connection yet. Import a CSV above or follow the connection guide.');
        else if (!result.properties.length) setNotice('Google returned no matching properties. Check the website and the service account’s property access.');
      })}>Find connected properties</button></div>
      {properties.length > 0 && <div className="button-row"><label>Google property<select value={property} onChange={event => setProperty(event.target.value)}>{properties.map(site => <option key={site}>{site}</option>)}</select></label>
        <button className="secondary" onClick={() => void run(async () => {
          const result = await api<{ property: string; startDate: string; endDate: string; queries: SearchQuery[] }>('/projects/' + project.id + '/search-console', { property });
          preview(result.property + ' · ' + result.startDate + ' to ' + result.endDate, result.queries);
        })}>Load recent queries</button></div>}
      {report && <><h3>{report.label}</h3><p>{report.queries.length} Google search queries, sorted by impressions. These counts describe Google Search traffic for the report period.</p>
        <label className="search"><Search size={16}/><input placeholder="Find a query" aria-label="Find a Google query" value={query} onChange={event => { setQuery(event.target.value); setLimit(20); }} /></label>
        {!rows.length && <p>{query ? 'No matching queries.' : 'This report contains no visible queries. Try another date range in Search Console.'}</p>}
        <div className="prompt-suggestions">{rows.slice(0, limit).map(row => <div className="prompt-suggestion" key={row.query}>
          <label><input type="checkbox" checked={selected.includes(row.query)} disabled={!selected.includes(row.query) && tracked.has(text(row.query).toLowerCase())} onChange={event => setSelected(event.target.checked ? [...selected, row.query] : selected.filter(value => value !== row.query))}/><span>{row.query}<small>{row.impressions.toLocaleString()} impressions · {row.clicks.toLocaleString()} clicks{tracked.has(text(row.query).toLowerCase()) && ' · Already tracked'}</small></span></label>
          {selected.includes(row.query) && <label>Prompt to track<input maxLength={500} value={edits[row.query] ?? row.query} onChange={event => setEdits({ ...edits, [row.query]: event.target.value })}/></label>}
        </div>)}</div>
        {rows.length > limit && <button className="text-button" onClick={() => setLimit(limit + 20)}>Show more queries</button>}
        <button className="primary" disabled={!prompts.length || prompts.length > 200 || prompts.some(value => value.length < 3 || value.length > 500)} onClick={() => void run(async () => {
          await api('/projects/' + project.id + '/prompts', { prompts }); setSelected([]); await refresh(); setNotice('Selected prompts are now tracked.');
        })}><Plus size={16}/>Track selected prompts{prompts.length > 0 && ' (' + prompts.length + ')'}</button></>}
    </fieldset>{error && <p role="alert" className="inline-error">{error}</p>}{notice && <p role="status">{notice}</p>}
    <a href="https://github.com/surfacedby/OpenGEO/blob/develop/docs/search-console.md" target="_blank" rel="noreferrer">Search Console connection guide</a>
  </Section>;
}
