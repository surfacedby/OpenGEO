import { SiteIcon } from "./SiteIcon";
import { Check, Sparkles, Users } from "lucide-react";
import { useState } from "react";
import type { DiscoveredWebsite, Job } from "../server/contracts";
import type { AlternativePassage } from "../server/named-alternatives";
import { completedMeasurement } from "../server/portable-results";
import { promptKey } from "../server/prompt-origins";
import type { QuestionRow } from "./QuestionRows";

type Suggestion = { text: string };

export function suggestionRows(questions: Suggestion[]): QuestionRow[] {
  return questions.map(({ text }) => ({ id: crypto.randomUUID(), text, selected: true, source: "suggestion" }));
}

export function suggestionResults(job: Job | null) {
  return job?.status === "completed" ? job.result as { pagesRead?: number; questions: Suggestion[] } : null;
}

/** Suggestions that arrive during an edit never replace or reselect the owner's questions. */
export function SuggestionReview({ result, rows, busy, onChange }: {
  result: NonNullable<ReturnType<typeof suggestionResults>>; rows: QuestionRow[]; busy: boolean; onChange: (rows: QuestionRow[]) => void;
}) {
  const { pagesRead, questions } = result;
  const reviewed = pagesRead === undefined ? "" : `${pagesRead} ${pagesRead === 1 ? "page" : "pages"} reviewed`;
  const known = new Set(rows.map(row => promptKey(row.text)));
  const available = questions.filter(item => !known.has(promptKey(item.text)));
  const [dismissed, setDismissed] = useState(!available.length);
  const [skipped, setSkipped] = useState<string[]>([]);
  if (!available.length || dismissed) return <div className="setup-suggestions-status">
    <p role="status">{reviewed && reviewed + ". "}{!questions.length
      ? "No new questions came through. Add one you hear from customers or try again after checking more pages."
      : "Edit the wording or uncheck questions to leave them out."}</p>
    {!!available.length && <button type="button" className="text-button" onClick={() => setDismissed(false)}>Review suggestions ({available.length})</button>}
  </div>;
  const selected = available.filter(item => !skipped.includes(item.text));
  const remaining = 200 - rows.length;
  return <section className="suggestion-preview" aria-label="Suggested questions">
    <header><Sparkles size={17} /><h2>Suggested questions</h2><small role="status">{reviewed}</small></header>
    <ol>{available.map(item => <li key={item.text}><label>
      <input type="checkbox" disabled={busy} checked={!skipped.includes(item.text)} onChange={event => setSkipped(event.target.checked
        ? skipped.filter(text => text !== item.text) : [...skipped, item.text])} />{item.text}
    </label></li>)}</ol>
    <footer><p role="status">{selected.length > remaining ? `You can add ${remaining} more. Uncheck some suggestions or remove questions from your list.`
      : selected.length ? "Your existing questions and selections will stay in place." : "Select a suggestion to add it."}</p><div>
      <button type="button" className="secondary" onClick={() => setDismissed(true)}>Keep my questions</button>
      <button type="button" className="primary" disabled={busy || !selected.length || selected.length > remaining} onClick={() => {
        onChange([...rows, ...suggestionRows(selected)]);
        setDismissed(true);
      }}>Add {selected.length} {selected.length === 1 ? "question" : "questions"}<Check size={15} /></button>
    </div></footer>
  </section>;
}

/** A recommendation without a link is useful evidence, but can't identify a website to follow. */
export function competitorResults(check: Job | null) {
  const result = check?.result as { competitors?: DiscoveredWebsite[]; namedAlternatives?: AlternativePassage[] } | null;
  if (!check || !completedMeasurement(check) || !Array.isArray(result?.competitors)) return null;
  const names = new Map<string, AlternativePassage>();
  for (const item of result.namedAlternatives ?? []) {
    const key = item.name.normalize("NFKC").toLowerCase();
    if (!names.has(key)) names.set(key, item);
  }
  return { projectId:check.projectId, sites: result.competitors, names: [...names.values()] };
}

export function CompetitorReview({ results, selected, busy, onChange }: {
  results: NonNullable<ReturnType<typeof competitorResults>>; selected: string[]; busy: boolean; onChange: (domains: string[]) => void;
}) {
  const { sites, names } = results;
  const domains = new Set(sites.map(site => site.domain));
  const allSelected = sites.every(site => selected.includes(site.domain));
  return <>
    <h2><Users size={19} />{sites.length ? "Choose competitors to follow" : names.length ? "Brands recommended in your answers" : "No competitors found in these answers"}</h2>
    {sites.length > 0 && <>
      <p>We found these alternatives in your answers. Select the websites you want to compare with your brand.</p>
      {sites.length > 1 && <button type="button" className="text-button" disabled={busy} onClick={() => onChange(allSelected
        ? selected.filter(domain => !domains.has(domain)) : [...new Set([...selected, ...domains])])}>{allSelected ? "Unselect all" : "Select all"} ({sites.length})</button>}
      {sites.map(item => <label className="competitor-choice" key={item.domain}>
        <input type="checkbox" disabled={busy} checked={selected.includes(item.domain)} onChange={event => onChange(event.target.checked
          ? [...selected, item.domain] : selected.filter(domain => domain !== item.domain))} />
        <div><strong className="brand-token"><SiteIcon projectId={results.projectId} domain={item.domain} size={22}/>{item.name}</strong><small>{item.domain}</small>{item.reason && <p>{item.reason}</p>}</div>
      </label>)}
    </>}
    {names.length > 0 && <div className="setup-named">
      {sites.length > 0 && <h3>Recommended without a link</h3>}
      <p>These answers named a brand without linking to its website. Check the wording below or see the full answers in Competitors.</p>
      {names.map(item => <details key={item.name}>
        <summary><SiteIcon label={item.name} size={20}/> {item.name}</summary>
        <blockquote>{item.quote}</blockquote>
      </details>)}
    </div>}
    {!sites.length && !names.length && <p>You can add websites in Competitors or review the next set of answers.</p>}
  </>;
}
