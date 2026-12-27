import { BrandIcon, BrandNames } from './BrandIcon';
import { ArrowRight, ChevronRight, MessagesSquare } from 'lucide-react';
import type { PublicObservation as Answer } from '../server/public-results';
import { answerGroups, answerMatches } from './answer-groups';
import { recommendedAlternatives } from './competitor-comparison';

type Props = {
  observations: Answer[];
  brand: string;
  evidence(ids: string[], label: string): void;
  visit(page: string): void;
};

/** Group by the whole prompt before counting gaps. A mixed result isn't a lost question. */
export function overviewGaps(rows: Answer[]) {
  return [...answerGroups(rows, 'prompt')]
    .filter(([, group]) => group.every(answer => answerMatches(answer, 'absent')))
    .map(([prompt, group]) => ({ prompt, ids: group.map(row => row.id), choices: recommendedAlternatives(group) }))
    .sort((a,b) => Number(!!b.choices.length) - Number(!!a.choices.length) || b.ids.length - a.ids.length);
}

export function OverviewDecisions({ observations, brand, evidence, visit }: Props) {
  const peers = recommendedAlternatives(observations).sort((a,b) => b.ids.length - a.ids.length || a.name.localeCompare(b.name));
  const gaps = overviewGaps(observations);
  if (!peers.length && !gaps.length) return null;
  const total = observations.length;
  const own = observations.filter(row => row.explicitRecommendation).map(row => row.id);
  const ranks = [own.length, ...peers.map(peer => peer.ids.length)].sort((a,b) => b-a);
  const plural = (n: number) => n.toLocaleString('en-US') + (n === 1 ? ' answer' : ' answers');
  return <>
    {peers.length > 0 && <section className="studio-panel overview-list pick-rates">
      <header><h2>Recommended brands</h2><button className="text-button" onClick={() => visit('Competitors')}>Compare <ArrowRight size={14}/></button></header>
      <p>Share of {plural(total)} that picked each brand.</p>
      {[{ name: brand, ids: own, ownBrand: true }, ...peers.slice(0,4).map(peer => ({...peer, ownBrand: false}))].sort((a,b) => b.ids.length - a.ids.length).map(({name, ids, ownBrand}, index) => {
        const row = <><small>{ranks.indexOf(ids.length)+1}</small><strong className="brand-token"><BrandIcon name={name} own={ownBrand} size={23}/><span>{name}{ownBrand && <small> · You</small>}</span></strong><span className="coverage-track"><span style={{width: ids.length * 100 / total + '%'}}/></span>
          <span title={plural(ids.length)}>{Math.round(ids.length * 100 / total)}%</span>{!!ids.length && <ChevronRight size={15}/>}</>;
        return ids.length ? <button data-peer={!ownBrand} key={name} title={name + " · " + plural(ids.length)} onClick={() => evidence(ids, 'Recommended · ' + name)}>{row}</button>
          : <div key={index}>{row}</div>;
      })}
    </section>}
    {gaps.length > 0 && <section className="studio-panel overview-list question-openings">
      <header><h2>Where you’re missing</h2><button className="text-button" onClick={() => visit('Prompts')}>View prompts <ArrowRight size={14}/></button></header>
      <p>None of the saved answers to these questions mentioned or linked to {brand}.</p>
      {gaps.slice(0,4).map(({prompt, ids, choices}) =>
        <button key={prompt} onClick={() => evidence(ids, prompt)}>
          <MessagesSquare size={17}/><span><strong>{prompt}</strong>
            {choices.length > 0 && <small>Recommended <BrandNames names={choices.slice(0,2).map(choice => choice.name)}/>{choices.length > 2 ? ' and ' + (choices.length-2) + ' more' : ''}</small>}
          </span><span>{plural(ids.length)}</span><ChevronRight size={15}/>
        </button>)}
      {gaps.length > 4 && <button className="text-button" onClick={() => evidence(gaps.flatMap(row => row.ids), 'Prompts with no brand mentions')}>Read answers for all {gaps.length} prompts <ArrowRight size={15}/></button>}
    </section>}
  </>;
}
