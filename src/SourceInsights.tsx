import { useState, type CSSProperties } from 'react';
import { ArrowRight, ChevronDown, MessagesSquare } from 'lucide-react';
import type { SourceRow } from '../server/presentation';
import { SiteIcon } from './SiteIcon';
import { CoverageRing, Pagination, Section } from './ui/Primitives';
import { platformLabel, ProviderIcon } from './provider-ui';
import { sourceFlow, type PlatformSources } from './source-platforms';

type Shared = { projectId: string; evidence: (ids: string[], label: string) => void };
const palette = ['var(--primary)', '#2486cc', '#159889', '#d66b44', '#b45190', '#63779b'];
const color = (index: number) => palette[index % palette.length];
const countLabel = (n: number, label = 'answer') => n + ' ' + label + (n === 1 ? '' : 's');

export function SourceInsights({ firstIsOwn, groups, sites, projectId, evidence, ownAnswers, open }: Shared & {
  firstIsOwn: boolean; sites: SourceRow[]; groups: PlatformSources[]; ownAnswers: Set<string>; open: (site: SourceRow) => void;
}) {
  const [focus, setFocus] = useState<{ column: 'i' | 'j'; index: number }>();
  const [help, setHelp] = useState(false);
  const top = sites.slice(0, 6), first = top[0];
  const flow = sourceFlow(groups, top);
  const total = groups.reduce((n, group) => n + group.ids.length, 0);
  const without = first.observationIds.filter(id => !ownAnswers.has(id));
  function highlight(column: 'i' | 'j', index: number) {
    const show = () => setFocus({ column, index });
    const clear = () => setFocus(undefined);
    return { onMouseEnter: show, onMouseLeave: clear, onFocus: show, onBlur: clear };
  }
  return <div className="source-insights">
    <Section className="source-diagram" title="Websites cited in AI answers" action={<button className="text-button" aria-expanded={help} onClick={() => setHelp(!help)}>How we count<ArrowRight size={14} /></button>}>
      {help && <p className="source-help">Two links to the same website in one answer count once. An answer can cite several websites. Percentages include answers without links.</p>}
      <div className="source-flow" style={{ height: flow.height }}>
        <div className="source-nodes">{groups.map(({ platform }, i) => {
          const ids = flow.answerIds[i];
          const label = platformLabel(platform);
          const subject = top.length === 1 ? top[0].label : 'the websites shown';
          const action = ids.length ? 'Read ' + countLabel(ids.length) + ' from ' + label + ' citing ' + subject : label + ' did not cite ' + subject;
          return <button key={platform} {...highlight('i', i)} title={action} aria-label={action} disabled={!ids.length}
            onClick={() => evidence(ids, label + ' citing ' + subject)}>
            <span className="platform-mark"><ProviderIcon provider={platform} size={18} /></span>
            <span className="source-node-name">{label}<small>{countLabel(flow.left[i], 'citation')}</small></span>
          </button>;
        })}</div>
        <svg aria-hidden="true" viewBox={'0 0 100 ' + flow.height} preserveAspectRatio="none">
          {flow.bands.map(band => <path key={band.i + '-' + band.j} d={band.path} fill={color(band.i)} opacity={focus ? band[focus.column] === focus.index ? .88 : .1 : .43} />)}
        </svg>
        <div className="source-nodes">{top.map((site, j) =>
          <button key={site.key} {...highlight('j', j)} title={site.label} aria-label={'See citations for ' + site.label} onClick={() => open(site)}>
            <SiteIcon projectId={projectId} domain={site.key} size={30} /><span className="source-node-name">{site.label}</span><small>{flow.right[j]}</small>
          </button>)}</div>
      </div>
      <p className="chart-note">{countLabel(flow.total, 'citation')} to {sites.length > top.length ? 'the top ' + top.length + ' websites' : countLabel(top.length, 'website')} across {countLabel(total)}. Wider bands mean more answers link to the same site.</p>
      <details className="chart-data citation-breakdown">
        <summary>See exact counts by platform<ChevronDown size={14} /></summary>
        {groups.map(({ platform, links }) => {
          const visible = links.filter(link => top.some(site => site.key === link.site.key));
          const label = platformLabel(platform);
          return <section key={platform}>
            <h3><ProviderIcon provider={platform} size={16} />{label}</h3>
            {visible.length ? visible.map(({ site, ids }) =>
              <button key={site.key} onClick={() => evidence(ids, label + ' citing ' + site.label)}>
                <span>{site.label}</span><strong>{countLabel(ids.length)}</strong><ArrowRight size={14} />
              </button>) : <p className="small">No citations to these websites.</p>}
          </section>;
        })}
      </details>
    </Section>
    <Section className="source-leader" title={sites[1]?.answers === first.answers ? 'Tied for most cited' : 'Most cited website'} action={<SiteIcon projectId={projectId} domain={first.key} size={32} />}>
      <div className="source-reach"><CoverageRing count={first.answers} total={total} label="answers" /><div><strong>{first.label}</strong><p>Cited in {first.answers} of {countLabel(total)}.</p></div></div>
      <div className="source-opportunity">
        {firstIsOwn
          ? <button className="secondary" onClick={() => open(first)}>See your cited pages and prompts<ArrowRight size={16} /></button>
          : <>
            <p>{without.length ? countLabel(without.length) + (without.length === 1 ? ' links' : ' link') + ' to this site without citing yours.' : 'Every answer citing this site also links to your website.'}</p>
            <button className="secondary" onClick={() => evidence(without.length ? without : first.observationIds, first.label + (without.length ? ' without a link to your site' : ''))}><MessagesSquare size={16} />{without.length ? 'See where your link is missing' : 'Read the answers'}</button>
          </>}
      </div>
    </Section>
  </div>;
}

export function PlatformCard({ group, index, projectId, evidence }: Shared & { group: PlatformSources; index: number }) {
  const [page, setPage] = useState(0);
  const { platform, links, ids } = group;
  const label = platformLabel(platform);
  const current = Math.min(page, Math.max(0, Math.ceil(links.length / 6) - 1));
  return <Section className="platform-card">
    <header><span className="platform-mark"><ProviderIcon provider={platform} size={19} /></span><h2>{label}</h2>
      <button className="text-button" onClick={() => evidence(ids, label)}>All {countLabel(ids.length)}<ArrowRight size={14} /></button>
    </header>
    <div className="platform-sources" style={{ '--platform-color': color(index) } as CSSProperties}>
      {links.slice(current * 6, current * 6 + 6).map(link => <button key={link.site.key} onClick={() => evidence(link.ids, label + ' citing ' + link.site.label)} title={link.site.label}>
        <SiteIcon projectId={projectId} domain={link.site.key} size={30} />
        <span>{link.site.label}</span><span className="platform-track" aria-hidden="true"><span style={{ width: link.ids.length * 100 / ids.length + '%' }} /></span>
        <strong>{link.ids.length}/{ids.length}</strong>
      </button>)}
      {!links.length && <p>No websites were cited in these answers.</p>}
    </div>
    <Pagination page={current} total={links.length} pageSize={6} label={label} unit="websites" onChange={setPage} />
  </Section>;
}
