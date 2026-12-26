import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Plus, Search } from 'lucide-react';
import type { Project } from '../server/contracts';
import { promptKey } from '../server/prompt-origins';
import type { PublicObservation as Observation } from '../server/public-results';
import { EmptyState, Section, Toolbar } from './ui/Primitives';
import { Dialog } from './ui/Dialog';
import { api } from './api';
import { reportedSearches } from '../server/prompt-searches';
import { platformLabel, ProviderIcon } from './provider-ui';

/** Searches are provider-reported evidence, not inferred from an answer's prose or citations. */
export function PromptSearches({ project, refresh, onPending, observations, evidence }: {
  project: Project; refresh: () => Promise<void>; onPending: (busy: boolean, dirty: boolean) => void;
  observations: Observation[]; evidence: (ids: string[], label: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [review, setReview] = useState<string | null>(null), [text, setText] = useState('');
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const inFlight = useRef(false);
  const rows = useMemo(() => reportedSearches(observations), [observations]);
  const platforms = useMemo(() => new Map(observations.map(answer => [answer.id, answer.platform])), [observations]);
  const shown = rows.filter(row => (row.query + ' ' + row.prompts.join(' ')).toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const tracked = new Set(project.prompts.map(promptKey));
  const prompt = text.trim();
  const problem = tracked.has(promptKey(prompt)) ? 'You already track this question. Edit it to add a different one.'
    : prompt.length < 3 || prompt.length > 500 ? 'Use 3 to 500 characters for your prompt.' : '';
  useEffect(() => {
    onPending(busy, review !== null && review !== text);
    return () => onPending(false, false);
  }, [busy, review, text, onPending]);
  async function track() {
    if (problem || inFlight.current) return;
    inFlight.current = true;
    setBusy(true); setError('');
    try {
      await api('/projects/' + project.id + '/prompts', { prompts: [prompt], source: 'ai_search' });
      await refresh();
      setReview(null); setNotice('Your question is in Tracked prompts. No check has started.');
    } catch (error) { setError((error as Error).message); }
    finally { inFlight.current = false; setBusy(false); }
  }
  return <Section title="What AI searched for" description="See the searches behind your collected answers and the prompts that led to them.">
    {notice && <p role="status" className="save-notice">{notice}</p>}
    {rows.length ? <>
      <Toolbar actions={<span>{shown.length} {shown.length === 1 ? 'search' : 'searches'}</span>}><label className="search"><Search size={16} /><input value={query} onChange={event => setQuery(event.target.value)} placeholder="Find a search or prompt" aria-label="Find an AI search" /></label></Toolbar>
      <div className="table-wrap"><table className="analytics-table responsive-evidence-table stacked-mobile-table">
        <caption className="visually-hidden">Actual searches reported by AI</caption>
        <thead><tr><th>Search</th><th>Prompt</th><th>Reported by</th><th>Answers</th><th>Tracking</th></tr></thead>
        <tbody>{shown.map(row => <tr key={row.query.toLocaleLowerCase()}>
          <td>{row.query}</td><td data-label="Prompt">{row.prompts.map(prompt => <p key={prompt}>{prompt}</p>)}</td>
          <td data-label="Reported by"><span className="prompt-platforms">{[...new Set(row.observationIds.map(id => platforms.get(id)!))].map(platform =>
            <span key={platform} title={platformLabel(platform)} aria-label={platformLabel(platform)} role="img"><ProviderIcon provider={platform} size={17} /></span>)}</span></td>
          <td data-label="Answers"><button className="text-button evidence-button" onClick={() => evidence(row.observationIds, row.query)}>{row.observationIds.length} {row.observationIds.length === 1 ? 'answer' : 'answers'}<ArrowRight size={14} /></button></td>
          <td data-label="Tracking">{tracked.has(promptKey(row.query)) ? 'Already tracked' :
            <button className="text-button evidence-button" aria-label={'Review prompt: ' + row.query} onClick={() => {
              setText(row.query); setReview(row.query); setError(''); setNotice('');
            }}><Plus size={14} />Review prompt</button>}</td>
        </tr>)}</tbody>
      </table></div>
      {!shown.length && <p>No searches match this filter.</p>}
    </> : <EmptyState icon={Search} title="No search queries reported yet">Some engines share the searches behind an answer. Others keep them private, even when they use the web.</EmptyState>}
    {review !== null && <Dialog title="Turn an AI search into a prompt" dismissible={!busy} close={() => setReview(null)}>
      <form onSubmit={event => { event.preventDefault(); void track(); }}>
        <p>AI searched for “{review}”. Edit the wording to match how a customer would ask. Saving adds it to {project.domain} without running a check.</p>
        <label>Prompt to track<textarea value={text} rows={3} disabled={busy} autoFocus onChange={event => { setText(event.target.value); setError(''); }}/></label>
        {problem && <p role="status">{problem}</p>}
        {error && <p role="alert" className="inline-error">{error}</p>}
        <div className="button-row">
          <button type="submit" className="primary" disabled={busy || !!problem}><Plus size={16} />{busy ? 'Saving…' : 'Track prompt'}</button>
          <button type="button" className="secondary" disabled={busy} onClick={() => setReview(null)}>Cancel</button>
        </div>
      </form>
    </Dialog>}
  </Section>;
}
