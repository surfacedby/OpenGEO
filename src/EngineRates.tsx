import { useState } from 'react';
import { ChevronRight } from 'lucide-react';
import type { PublicObservation as Answer } from '../server/public-results';
import { answerGroups } from './answer-groups';
import { platformLabel, ProviderIcon } from './provider-ui';
import { availableMeasures, matching, measures, type Measure } from './visibility-model';

/** Compare rates on the answers actually returned. An engine without answers has no rate. */
export function EngineRates({ rows, selected, open }: {
  rows: Answer[];
  selected: Measure;
  open: (group: Answer[], label: string) => void;
}) {
  const [all, setAll] = useState(false);
  const engines = [...answerGroups(rows, 'platform')].map(([key, group]) => {
    const count = matching(group, selected).length;
    return { key, group, count, share: count / group.length };
  }).sort((a,b) => b.share - a.share || b.group.length - a.group.length || a.key.localeCompare(b.key));
  if (engines.length === 1) {
    const [{key,group,count,share}] = engines;
    return <section className="studio-panel single-engine">
      <header><h2><ProviderIcon provider={key} size={19}/>{platformLabel(key)}</h2>
        <button className="text-button" onClick={() => open(group,platformLabel(key))}>All answers <ChevronRight size={14}/></button></header>
      <div className="engine-ring" style={{background:'conic-gradient(var(--primary) '+share * 100+'%,var(--surface-3) 0)'}}>
        <div><strong>{count} / {group.length}</strong>{measures[selected].name}</div>
      </div>
      {availableMeasures(group).map(key => {
        const hits = matching(group, key);
        const rate = Math.round(hits.length * 100 / group.length);
        return <button key={key} onClick={() => open(hits.length ? hits : group, hits.length ? measures[key].name : "All answers")}>
          {measures[key].name}<span className="engine-track"><i style={{width:rate+'%'}}/></span><strong>{rate}%</strong><ChevronRight size={14}/>
        </button>;
      })}
    </section>;
  }
  return <section className="studio-panel engine-rates">
    <header><h2>{measures[selected].name} by engine</h2><span>{engines.length} {engines.length === 1 ? 'engine' : 'engines'}</span></header>
    {engines.slice(0, all ? undefined : 9).map(({key, group, count, share}) =>
      <button key={key} onClick={() => open(group, platformLabel(key))} title={platformLabel(key) + ' · ' + count + ' of ' + group.length + ' answers'}>
        <ProviderIcon provider={key} size={17}/><span>{platformLabel(key)}</span>
        <span className="engine-track" aria-hidden="true"><i style={{width: share * 100 + '%'}}/></span>
        <small>{count}/{group.length}</small><strong>{Math.round(share * 100)}%</strong><ChevronRight size={13}/>
      </button>)}
    {engines.length > 9 && <button className="text-button" aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Show less' : 'All ' + engines.length + ' engines'}</button>}
  </section>;
}
