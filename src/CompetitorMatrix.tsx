import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight, Folder, Link, Minus, ThumbsUp } from 'lucide-react';
import type { DiscoveredWebsite, Project, Topic, WebsiteCategory } from '../server/contracts';
import type { PublicObservation as Observation } from '../server/public-results';
import { comparisonGrid, comparisonRows, outcome, recommendedAlternatives, type ComparisonOutcome } from './competitor-comparison';
import { platformLabel, ProviderIcon } from './provider-ui';
import { SiteIcon } from './SiteIcon';
import { websiteCategoryLabels } from './website-category';
import { AnswerCard } from './DataPresentation';
import { Select } from './Select';
import { Dialog } from './ui/Dialog';
import { Pagination, Section } from './ui/Primitives';

type Site = { domain?: string; name: string; ids: string[]; category?: WebsiteCategory };
const keyFor = (site: Site) => site.domain ?? site.name;
type Open = (title: string, ids: string[]) => void;
type TopicGroup = Pick<Topic, 'id' | 'name' | 'prompts'>;
const countLabel = (n: number) => n + (n === 1 ? ' answer' : ' answers');

export function CompetitorMatrix({ project, answers, sites, topics, reviewed }: { reviewed: DiscoveredWebsite[]; project: Pick<Project, 'id' | 'brand'> & { domain?: string }; answers: Observation[]; sites: Site[]; topics: TopicGroup[] }) {
  const choices = recommendedAlternatives(answers, reviewed);
  const [citations, setCitations] = useState(false);
  const recommended = choices.length > 0 && !citations;
  const [selected, setSelected] = useState('');
  const [reading, setReading] = useState<{ title: string; ids: string[] } | null>(null);
  const open: Open = (title, ids) => setReading({ title, ids });
  const readingIds = new Set(reading?.ids);
  const own: Site = recommended ? { name: project.brand, domain: project.domain, ids: answers.filter(a => a.explicitRecommendation).map(a => a.id) } : sites[0];
  const others: Site[] = (recommended ? choices : sites.slice(1)).sort((a, b) => b.ids.length - a.ids.length || a.name.localeCompare(b.name));
  const rival = others.find(site => keyFor(site) === selected) ?? others[0];
  const featured = [own, ...others.slice(0, 3)];
  if (rival && !featured.includes(rival)) featured[featured.length - 1] = rival;
  const ranked = featured.sort((a, b) => b.ids.length - a.ids.length);
  const all = [own, ...others];
  const ownIds = new Set(own.ids);
  const gaps = others.map(site => ({ ...site, ids: site.ids.filter(id => !ownIds.has(id)) })).filter(site => site.ids.length).sort((a, b) => b.ids.length - a.ids.length);
  const [gapPage, setGapPage] = useState(0);
  const gapIndex = Math.min(gapPage, Math.max(0, Math.ceil(gaps.length / 4) - 1));
  const matching = answers.filter(answer => readingIds.has(answer.id));
  const changeMetric = (links: boolean) => { setCitations(links); setSelected(''); setGapPage(0); };
  return <>
    {choices.length > 0 ? <div className="rival-measure">
      <div className="segmented-control" role="group" aria-label="Compare results by">
        <button type="button" aria-pressed={recommended} onClick={() => changeMetric(false)}><ThumbsUp size={15} />Recommendations</button>
        <button type="button" aria-pressed={!recommended} onClick={() => changeMetric(true)}><Link size={15} />Website citations</button>
      </div>
      <p>{recommended ? 'Names recommended in English answers, with or without a link. One answer can recommend several options.' : 'Each website counts once per answer, including links to its subdomains. A citation alone doesn’t mean a recommendation.'}</p>
    </div> : <div className="rival-measure"><p>Website citations count answers linking to each site or its subdomains. A citation alone doesn’t mean a recommendation.</p></div>}
    <div className="rival-gallery" data-single={ranked.length === 1}>
      {ranked.map(site => {
        const rate = Math.round(site.ids.length * 100 / answers.length);
        const me = site === own;
        const rank = 1 + all.filter(item => item.ids.length > site.ids.length).length;
        const role = me ? (recommended ? 'Your brand' : 'Your website') :
          site.category ? websiteCategoryLabels[site.category] : recommended ? 'Named choice' : 'Website';
        return <article className={me ? 'rival-card competitor-own-benchmark' : 'rival-card'} data-selected={site === rival} key={(me ? 'own:' : 'peer:') + keyFor(site)}>
          <button type="button" className="rival-data" aria-label={me ? 'Inspect answers for ' + site.name : 'Compare with ' + site.name} aria-pressed={me ? undefined : site === rival}
            title={me || site === rival ? 'Read answers' : 'Compare with ' + site.name}
            onClick={() => {
              if (!me && site !== rival) return setSelected(keyFor(site));
              if (!site.ids.length) return open('All answers in this view', answers.map(answer => answer.id));
              open((recommended ? 'Answers recommending ' : 'Answers citing ') + site.name, site.ids);
            }}>
            <span className="rival-meta"><span>{role}</span>{site.ids.length > 0 && all.length > 1 && <b title={'Ranked ' + rank + ' of ' + all.length}>#{rank}</b>}</span>
            <strong><SiteIcon projectId={project.id} domain={site.domain} label={site.name} size={22}/>{site.name}</strong>
            <span className="rival-percent"><b>{rate}%</b><small>{site.ids.length} of {countLabel(answers.length)}</small></span>
            <span className="rival-track"><span style={{ width: site.ids.length * 100 / answers.length + '%' }} /></span>
          </button>
        </article>;
      })}
    </div>
    {rival && <Matchup projectId={project.id} answers={answers} own={own} rival={rival} others={others} change={setSelected} recommended={recommended} topics={topics} open={open} />}
    {gaps.length > 0 && <Section className="rival-gaps" title={recommended ? 'Who gets recommended instead?' : 'Which sites get the link instead?'}>
      {gaps.slice(gapIndex * 4, gapIndex * 4 + 4).map(site => <button key={keyFor(site)} onClick={() => open(site.name + (recommended ? ' recommended instead' : ' cited without you'), site.ids)}>
        <SiteIcon projectId={project.id} domain={site.domain} label={site.name} size={36}/>
        <span><strong>{site.name}</strong><small>{recommended ? 'Recommended when ' + own.name + ' wasn’t' : 'Cited when ' + (own.domain ?? 'your site') + ' wasn’t'}</small></span>
        <span>{countLabel(site.ids.length)}</span><ChevronRight size={15} /></button>)}
      <Pagination page={gapIndex} pageSize={4} total={gaps.length} label={recommended ? 'Recommendation gaps' : 'Citation gaps'} unit={recommended ? 'alternatives' : 'websites'} onChange={setGapPage} />
    </Section>}
    {reading && <Dialog title={reading.title} variant="drawer" close={() => setReading(null)}>
      <ComparisonAnswers answers={matching} />
    </Dialog>}
  </>;
}

function ComparisonAnswers({ answers }: { answers: Observation[] }) {
  const [page, setPage] = useState(0);
  return <>
    {answers.slice(page * 5, page * 5 + 5).map(answer => <AnswerCard key={answer.id} observation={answer} />)}
    <Pagination page={page} pageSize={5} total={answers.length} label="Comparison" unit="answers" onChange={setPage} />
  </>;
}

function Matchup({ projectId, answers, own, rival, others, change, recommended, topics, open }: {
  projectId:string; answers: Observation[]; own: Site; rival: Site; others: Site[]; change: (key: string) => void; recommended: boolean; topics: TopicGroup[]; open: Open;
}) {
  const [topic, setTopic] = useState('');
  const [offset, setOffset] = useState(0), [focused, setFocused] = useState('');
  const viewport = useRef<HTMLDivElement>(null);
  const [pageSize, setPageSize] = useState(6);
  useLayoutEffect(() => {
    const element = viewport.current!;
    // Reserve room for platform labels and keep each result readable across drawer and window sizes.
    const resize = () => setPageSize(Math.max(1, Math.min(6, Math.floor((element.clientWidth - 122) / 94))));
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const rows = useMemo(() => comparisonRows(answers, own.ids, rival.ids), [answers, own.ids, rival.ids]);
  const prompts = new Set(answers.map(answer => answer.prompt));
  const groups = topics.filter(group => group.prompts.some(prompt => prompts.has(prompt)));
  const selected = groups.find(group => group.id === topic);
  const included = selected && new Set(selected.prompts);
  const grid = comparisonGrid(included ? rows.filter(row => included.has(row.answer.prompt)) : rows);
  const current = Math.min(Math.floor(offset / pageSize), Math.max(0, Math.ceil(grid.prompts.length / pageSize) - 1));
  const columns = grid.prompts.slice(current * pageSize, (current + 1) * pageSize);
  const labels = { ownOnly: own.name + ' only', both: 'Both', otherOnly: rival.name + ' only', neither: 'Neither' };
  const codes = { ownOnly: 'You', otherOnly: 'Rival', both: 'Both', neither: 'Neither' };
  const highlighted = columns.includes(focused) ? focused : columns[0];
  const pick = (id: string) => { setTopic(id); setOffset(0); setFocused(''); };
  const icon = (site:Site) => <SiteIcon projectId={projectId} domain={site.domain} label={site.name} size={20}/>;
  const compareLabel = recommended ? 'Compare recommendations' : 'Compare websites';
  return <Section className="rival-matrix" title={recommended ? 'Who gets recommended?' : 'Who gets cited?'}>
    <div className="rival-picker"><span>{icon(own)} {own.name} compared with</span>
      {others.length === 1 ? <strong>{icon(rival)} {rival.name}</strong> : others.length <= 3 ? <div className="segmented-control" role="group" aria-label={compareLabel}>
        {others.map(site => <button type="button" key={keyFor(site)} onClick={() => change(keyFor(site))} aria-pressed={site === rival}>{icon(site)} {site.name}</button>)}
      </div> : <Select label={compareLabel} compact value={keyFor(rival)} onChange={change} options={others.map(site => ({ value: keyFor(site), label: site.name, icon:icon(site) }))} />}
    </div>
    <div className="rival-legend">{(Object.keys(labels) as ComparisonOutcome[]).map(key =>
      <span key={key}><i data-result={key} />{key === 'otherOnly' ? 'Rival: ' + rival.name : key === 'ownOnly' ? 'You: ' + own.name : labels[key]} · {grid[key]}</span>)}</div>
    {groups.length > 0 && <div className="rival-topics" role="group" aria-label="Comparison topic">
      <button className="secondary" aria-pressed={!selected} onClick={() => pick('')}>All prompts</button>
      {groups.map(group => <button type="button" className="secondary" key={group.id} aria-pressed={group === selected} onClick={() => pick(group.id)}><Folder size={15} />{group.name}</button>)}
    </div>}
    <div className="rival-scroll" ref={viewport}><table className="rival-grid">
      <caption className="visually-hidden">{recommended ? 'Recommendations' : 'Website citations'} in {countLabel(grid.total)}. Missing platform answers are shown with a dash.</caption>
      <thead><tr><th scope="col">AI platform</th>{columns.map(prompt =>
        <th key={prompt} scope="col"><button aria-pressed={prompt === highlighted} title={prompt} onClick={() => setFocused(prompt)} onFocus={() => setFocused(prompt)} onMouseEnter={() => setFocused(prompt)}>{prompt}</button></th>)}</tr></thead>
      <tbody>{grid.platforms.map(({ platform, cells }) => <tr key={platform}>
        <th scope="row"><span><ProviderIcon provider={platform} size={17} />{platformLabel(platform)}</span></th>
        {columns.map(prompt => {
          const rows = cells.get(prompt);
          if (!rows) return <td key={prompt} title="No saved answer" aria-label="No saved answer"><Minus size={13} /></td>;
          const key = outcome(rows[0]);
          const mixed = rows.some(row => outcome(row) !== key);
          const title = [platformLabel(platform), prompt, mixed ? 'Mixed results' : labels[key], countLabel(rows.length)].join(' · ');
          return <td key={prompt}><button data-result={mixed ? 'mixed' : key} aria-label={title} title={title}
            onMouseEnter={() => setFocused(prompt)} onFocus={() => setFocused(prompt)}
            onClick={() => open(platformLabel(platform) + ' · ' + prompt, rows.map(row => row.answer.id))}>
            {mixed ? 'Mixed' : codes[key]}{rows.length > 1 && ' ×' + rows.length}
          </button></td>;
        })}
      </tr>)}</tbody>
    </table></div>
    <p className="rival-prompt">{highlighted}</p>
    <Pagination page={current} total={grid.prompts.length} pageSize={pageSize} label="Comparison" unit="prompts" onChange={next => setOffset(next * pageSize)} />
  </Section>;
}
