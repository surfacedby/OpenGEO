import { Loading } from './ui/Loading';
import { displayPlatformKey } from '../server/platforms.js';
import { useEffect, useState, type ReactNode } from 'react';
import { ArrowRight, BookOpen, ExternalLink, Plus, RefreshCw, Search, Users, X } from 'lucide-react';
import type { DiscoveredWebsite, Job, Project } from '../server/contracts';
import type { TopicView } from '../server/topics';
import type { PublicObservation } from '../server/public-results';
import { completedBrandMeasurement, completedMeasurement, measurementTime } from '../server/portable-results';
import { api } from './api';
import { useApiResource } from './useApiResource';
import { citationUrl } from '../server/presentation';
import { CompetitorMatrix } from './CompetitorMatrix';
import { Select } from './Select';
import { SiteIcon } from './SiteIcon';
import { CompetitorProfile } from './CompetitorProfile';
import type { AlternativePassage } from '../server/named-alternatives';
type Observation = PublicObservation & { picks?: AlternativePassage[]; checkedBrand?: Pick<Project, 'brand' | 'domain'> & { matchesProject: boolean } };
import { AnswerCard } from './DataPresentation';
import { websiteCategoryLabels } from './website-category';
import { platformLabel, ProviderIcon } from './provider-ui';
import './competitors.css';
import { dateTime } from './format';
import { Guide } from './ui/Guide';
import { EmptyState } from './ui/Primitives';

function hostname(value: string) {
  try { return new URL(value.includes('://') ? value : 'https://' + value).hostname.replace(/^www\./, ''); }
  catch { return ''; }
}

/** Comparison metrics and discovered roles always use the same saved check. */
export function Competitors({ project, jobs, review, run, activity, scope, firstAction }: {
  firstAction: { label: string; action: () => void };
  project: Project; jobs: Job[]; review: (measurementId: string) => void;
  run: (action: () => Promise<unknown>) => Promise<void>;
  activity: (job: Job) => ReactNode;
  /** A topic lens reads only the topic's questions, starting from its latest covering check. */
  scope?: Pick<TopicView, 'topic' | 'measurement' | 'checks'>;
}) {
  // A check that overlaps only some questions cannot stand in for a topic, even in the history picker.
  const covering = scope && new Map(scope.checks.map(row => [row.jobId, row.metrics.completed]));
  const checks = covering ? jobs.filter(job => covering.has(job.id)) :
    jobs.filter(job => ['measure', 'recheck'].includes(job.kind) && (completedMeasurement(job) || ['completed', 'paused', 'failed'].includes(job.status)));
  const latest = scope?.measurement?.id;
  const preferred = scope ? checks.find(job => job.id === latest) : checks.find(completedBrandMeasurement) ?? checks[0];
  const [checkId, setCheckId] = useState('');
  const check = checks.find(job => job.id === checkId) ?? preferred;
  const saved = useApiResource<Observation[]>(check ? '/projects/' + project.id + '/checks/' + check.id + '/answers?alternatives=1' : null,
    JSON.stringify([check?.status, check && covering?.get(check.id), project.brand, project.domain, project.locale, project.aliases]));
  const prompts = scope && new Set(scope.topic.prompts);
  const savedAnswers = [...new Map((saved.data ?? []).filter(row => !prompts || prompts.has(row.prompt)).map(answer => [answer.id, answer])).values()];
  const loading = saved.loading && !saved.data;
  const [platform, setPlatform] = useState('all');
  const platforms = [...new Set(savedAnswers.map(answer => displayPlatformKey(answer.platform)))];
  const selectedPlatform = platforms.includes(platform) ? platform : 'all';
  const answers = selectedPlatform === 'all' ? savedAnswers : savedAnswers.filter(answer => displayPlatformKey(answer.platform) === selectedPlatform);
  const [error, setError] = useState(''), [query, setQuery] = useState(''), [tab, setTab] = useState('competitors');
  const [selected, setSelected] = useState<string[]>([]), [saving, setSaving] = useState(false), [newDomain, setNewDomain] = useState('');
  const [detail, setDetail] = useState<string | null>(null), [notice, setNotice] = useState('');
  const [category, setCategory] = useState('all');
  useEffect(() => { setCheckId(''); setCategory('all'); setQuery(''); setNotice(''); setNewDomain(''); }, [project.id, latest]);
  useEffect(() => { setPlatform('all'); setDetail(null); setSelected([]); setError(''); }, [project.id, check?.id, latest]);
  if (scope && !check) return <EmptyState icon={Users} title="No check covers this topic yet">
    Choose a different topic or check all the questions in this one to compare competitors.
  </EmptyState>;
  const analysis = jobs.find(job => job.kind === 'competitors' && job.measurementJobId === check?.id && job.status === 'completed');
  const pending = jobs.find(job => job.kind === 'competitors' && job.measurementJobId === check?.id && ['queued', 'running', 'paused'].includes(job.status));
  const result = (analysis ?? check)?.result as { competitors?: DiscoveredWebsite[]; references?: DiscoveredWebsite[]; namedAlternatives?: AlternativePassage[] } | null;
  const picks = [...answers.flatMap(answer => answer.picks ?? []), ...(result?.namedAlternatives ?? [])];
  const uniquePicks = new Map(picks.map(item => [JSON.stringify([item.observationId, item.name.toLocaleLowerCase()]), item]));
  const byId = new Map(answers.map(answer => [answer.id, answer]));
  const named = [...uniquePicks.values()].flatMap(item => {
    const answer = byId.get(item.observationId);
    return answer && item.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()) ? [{ ...item, answer }] : [];
  });
  const cited = new Map<string, Set<string>>();
  for (const answer of answers) for (const citation of answer.citations) {
    const domain = citationUrl(citation.url)?.hostname.replace(/^www\./, '');
    if (!domain) continue;
    const ids = cited.get(domain) ?? new Set<string>(); ids.add(answer.id); cited.set(domain, ids);
  }
  const byDomain = new Map<string, string[]>();
  const coverage = (value: string) => {
    const domain = hostname(value), cached = byDomain.get(domain);
    if (cached) return cached;
    const ids = [...new Set([...cited.entries()].filter(([host]) => host === domain || host.endsWith('.' + domain)).flatMap(([, ids]) => [...ids]))];
    byDomain.set(domain, ids);
    return ids;
  };
  const inView = (site: DiscoveredWebsite) => ({
    ...site, domain: hostname(site.domain), observationIds: site.observationIds.filter(id => byId.has(id)),
  });
  const discovered = (result?.competitors ?? []).filter(site => site.role !== 'reference').map(inView).filter(site => site.observationIds.length);
  const checkedBrand = savedAnswers[0]?.checkedBrand;
  const canReview = !loading && !!answers.length && checkedBrand?.matchesProject && !!check && completedMeasurement(check) && !pending;
  const reviewHint = canReview ? 'Review website roles to see which sites compete with you and which provide information.'
    : !checkedBrand?.matchesProject ? 'Run a new check with your current brand settings to review these sites.'
    : pending ? 'Follow the website review above.' : 'Website roles can be reviewed once a check is complete.';
  const measured = { id: project.id, domain: checkedBrand?.domain, brand: checkedBrand?.brand ?? 'The tracked brand' };
  const own = measured.domain ? hostname(measured.domain) : undefined;
  const ownIds = own ? coverage(own) : answers.filter(answer => answer.cited).map(answer => answer.id);
  const selectedSites = scope?.topic.competitors.length ? scope.topic.competitors : undefined;
  const tracked = new Set((selectedSites ?? project.competitors).map(hostname).filter(domain => domain !== own));
  const references = new Map((result?.references ?? []).map(inView).filter(site => site.observationIds.length).map(site => [hostname(site.domain), site]));
  const unreviewed = new Map<string, DiscoveredWebsite>();
  const alternatives = new Map(discovered.filter(site => !selectedSites || tracked.has(site.domain)).map(site => [site.domain, site]));
  if (own) alternatives.delete(own);
  for (const domain of tracked) if (domain && !alternatives.has(domain) && references.get(domain)?.role !== 'reference')
    alternatives.set(domain, { name: domain, domain, observationIds: [], reason: 'Added to your comparison. Its role has not been confirmed in this check.' });
  const reviewedDomains = [...(own ? [own] : []), ...discovered.map(site => hostname(site.domain)), ...references.keys()];
  for (const domain of cited.keys()) if (!reviewedDomains.some(known => domain === known || domain.endsWith('.' + known)))
    unreviewed.set(domain, { name: domain, domain, observationIds: coverage(domain), reason: 'This site was cited in a saved answer. Its role is unconfirmed.' });
  const candidates = selectedSites ? [] : discovered.filter(site => !tracked.has(hostname(site.domain)));
  const filtered = !!query || category !== 'all';
  const rows = [...(tab === 'competitors' ? alternatives : tab === 'references' ? references : unreviewed).values()].filter(site => (category === 'all' || (site.category ?? 'unclassified') === category) && (site.name + ' ' + site.domain).toLowerCase().includes(query.trim().toLowerCase())).sort((a, b) => coverage(b.domain).length - coverage(a.domain).length || a.name.localeCompare(b.name));
  async function save(domains: string[], message: string) {
    const { id } = project;
    setSaving(true); setError('');
    await run(async () => {
      try { await api('/projects/' + id, { competitors: [...new Set(domains)] }, 'PATCH'); setSelected([]); setNewDomain(''); setNotice(message); }
      catch (error) { setError((error as Error).message); }
      finally { setSaving(false); }
    });
  }
  const recommendations = answers.filter(answer => typeof answer.explicitRecommendation === 'boolean');
  const namedAnswers = answers.filter(answer => typeof answer.namedInAnswer === 'boolean');
  const inspected = rows.find(site => site.domain === detail);
  return <div className="competitor-workspace">
    {!check ? <section className="panel">
      <Guide path="compare" title="Who makes the shortlist?"
        action={<button className="primary" onClick={firstAction.action}>{firstAction.label}<ArrowRight size={16}/></button>}>
        Check the questions customers ask before choosing {project.brand}. Compare the brands in each answer with the sites it links to. You can add competitors below.
      </Guide>
    </section> : <section className="competitor-summary" aria-label="Comparison summary">
      <div className="competitor-check">
        {check && <Select label="Comparison check" compact searchable={false} value={check.id} onChange={setCheckId} options={checks.map(job => ({ value: job.id, label: dateTime(measurementTime(job)), detail: completedMeasurement(job) ? 'Completed check' : 'Partial check' }))} />}
        {platforms.length > 0 && <Select label="Comparison platform" compact searchable={false} value={selectedPlatform} onChange={value => { setPlatform(value); setDetail(null); setSelected([]); }} options={[{ value: 'all', label: 'All platforms' }, ...platforms.map(value => ({ value, label: platformLabel(value), icon: <ProviderIcon provider={value} size={16} /> }))]} />}
      </div>
      {answers.length > 0 && <p>{answers.length} saved {answers.length === 1 ? 'answer' : 'answers'}.
        {namedAnswers.length > 0 && <> {measured.brand} was named in {namedAnswers.filter(answer => answer.namedInAnswer).length} of {namedAnswers.length}.</>}
        {recommendations.length > 0 && <> Explicitly recommended in {recommendations.filter(answer => answer.explicitRecommendation).length} of {recommendations.length}.</>}
        {!checkedBrand && <> The original brand settings weren’t saved. These counts use the results recorded at the time.</>}
        {!checkedBrand?.matchesProject && <> Run a new check with the current brand settings to review website roles.</>}
      </p>}
    </section>}
    {saved.error && <div className="inline-error" role="alert">{saved.error}<button className="secondary compact" onClick={saved.retry}>Try again</button></div>}
    {error && <div className="inline-error" role="alert">{error}</div>}
    {check && !completedMeasurement(check) && <p className="competitor-progress">This check is incomplete. You can still explore its saved answers.</p>}
    {selectedSites && <p className="small">Website comparisons use the competitors selected for this topic. Answers can also recommend other names.</p>}
    {answers.length > 0 && <CompetitorMatrix key={JSON.stringify([project.id, check?.id, selectedPlatform, scope?.topic.prompts])} project={measured} answers={answers} reviewed={discovered} topics={scope ? [] : project.topics}
      sites={[{ domain: own, name: own ?? 'Tracked website', ids: ownIds }, ...[...alternatives]
        .filter(([domain]) => domain && (tracked.has(domain) || coverage(domain).length))
        .map(([domain, site]) => ({ domain, name: domain, category: site.category, ids: coverage(domain) }))]} />}
    {loading ? <Loading label="Loading saved answers" shape="panel"/> : check && (!saved.error || saved.data) && <section className="panel competitor-ranking">
      <div className="competitor-toolbar"><div className="segmented-control" role="group" aria-label="Website roles"><button aria-pressed={tab === 'competitors'} onClick={() => { setTab('competitors'); setDetail(null); }}><Users size={14} />Competitors <span>{alternatives.size}</span></button><button aria-pressed={tab === 'references'} onClick={() => { setTab('references'); setDetail(null); }}><BookOpen size={14} />References <span>{references.size}</span></button><button aria-pressed={tab === 'unreviewed'} onClick={() => { setTab('unreviewed'); setDetail(null); }}><Search size={14} />To review <span>{unreviewed.size}</span></button></div>
        <label className="search"><Search size={15} /><input aria-label="Search comparison websites" placeholder="Find a website" value={query} onChange={event => setQuery(event.target.value)} /></label>
        <Select label="Website type" compact searchable={false} value={category} onChange={setCategory} options={[{ value: 'all', label: 'All website types' }, ...Object.entries(websiteCategoryLabels).map(([value, label]) => ({ value, label })), { value: 'unclassified', label: 'Not classified' }]} />
        <button className="secondary compact" disabled={!canReview} onClick={() => check && review(check.id)}><RefreshCw size={14} />Review website roles</button></div>
      {pending && activity(pending)}
      {tab === 'references' && <div className="competitor-table-intro"><p>These websites supply cited information. Citation frequency alone does not establish authority or competition.</p></div>}
      {tab === 'unreviewed' && <div className="competitor-table-intro"><p>These websites were cited, but their role is unconfirmed. {reviewHint}</p></div>}
      {tab === 'competitors' && candidates.length > 0 && <div className="competitor-discovery-heading"><h3>Discover competitors</h3><button className="primary compact" disabled={saving || !selected.length} onClick={() => void save([...project.competitors, ...selected], 'Competitors added to your comparison.')}><Plus size={14} />Add selected competitors</button></div>}
      <div className="competitor-ranking-head"><span>Website</span><span>Why it appears</span><span>Cited answers</span><span /></div>
      {rows.length ? rows.map(site => {
        const ids = coverage(site.domain), rate = answers.length ? ids.length / answers.length * 100 : null;
        const knownSite = tracked.has(site.domain) || ids.length > 0;
        return <div className="competitor-ranking-row" key={site.domain}>
          <div className="competitor-identity">
            {tab === 'competitors' && !tracked.has(site.domain) && <input type="checkbox" aria-label={'Follow ' + site.name} checked={selected.includes(site.domain)} disabled={saving} onChange={event => setSelected(current => event.target.checked ? [...current, site.domain] : current.filter(value => value !== site.domain))} />}
            <SiteIcon projectId={project.id} domain={knownSite ? site.domain : undefined} label={site.name} size={34}/>
            <div><strong>{site.name}</strong>
              {knownSite ? <a href={'https://' + site.domain} target="_blank" rel="noreferrer">{site.domain === site.name ? 'Open website' : site.domain}<ExternalLink size={11} /></a> : <small>{site.domain} · Unverified website</small>}
              {site.role === 'both' && <small>Competing offering and reference</small>}
            </div>
          </div>
          <div className="competitor-reason">{site.category && <small>{websiteCategoryLabels[site.category]}</small>}<p>{site.reason ?? (ids.length ? 'Cited in this check.' : 'No links in the selected answers.')}</p></div>
          <div className="competitor-rate"><strong>{rate === null ? 'No data' : rate.toFixed(0) + '%'}</strong><span>{ids.length} / {answers.length} {answers.length === 1 ? 'answer' : 'answers'}</span><div><i style={{ width: (rate ?? 0) + '%' }} /></div></div>
          <button className="secondary compact" disabled={!ids.length && !site.observationIds.length} aria-label={'View answers for ' + site.name} onClick={() => setDetail(detail === site.domain ? null : site.domain)}><ArrowRight size={16} /></button>
        </div>;
      }) : <EmptyState icon={Users} title={filtered ? 'No matching websites' : answers.length ? tab === 'competitors' ? (named.length ? 'No verified competitor websites in this check' : 'No competitors confirmed yet') : tab === 'references' ? 'No cited references in this check' : 'All cited websites have a reviewed role' : 'Start with a visibility check'} action={filtered ? <button className="secondary" onClick={() => { setQuery(''); setCategory('all'); }}>Clear filters</button> : undefined}>{filtered ? 'Try another website type or name, or clear the filters to see this group.' : answers.length ? tab === 'unreviewed' ? 'Explore competitors and references to read the supporting answers.' : reviewHint : 'Your saved answers will show which websites appear for your customers\' questions. You can add known competitors to your comparison list below.'}</EmptyState>}
      <p className="competitor-footnote">Citation rate counts answers linking to a website. Recommendations require an explicit endorsement. All values use {selectedPlatform === 'all' ? 'all platforms' : platformLabel(selectedPlatform)} in the selected check. Website role review covers the complete check.</p>
    </section>}
    {inspected && <CompetitorProfile key={inspected.domain} site={inspected} project={measured} answers={answers} close={() => setDetail(null)} />}
    {tab === 'competitors' && named.length > 0 && (category === 'all' || category === 'unclassified') && <section className="panel competitor-ranking">
      <div className="panel-heading"><h2>Recommended by name</h2></div>
      <p className="small">These answers recommend a name without a verified website. Open a passage to see what the name refers to.</p>
      {named.map(item => <details className="competitor-profile-section" key={JSON.stringify([item.name, item.observationId])}>
        <summary><SiteIcon label={item.name} size={20}/> <strong>{item.name}</strong> · {platformLabel(item.answer.platform)}</summary>
        <blockquote>{item.quote}</blockquote><AnswerCard observation={item.answer} />
      </details>)}
    </section>}
    <section className="panel competitor-manage"><div className="panel-heading"><h2>Your comparison list</h2><span>{project.competitors.length} websites</span></div><div className="tracked-competitors">{project.competitors.map(value => <div key={value}><SiteIcon projectId={project.id} domain={hostname(value)} size={25} /><span>{hostname(value)}</span><button className="text-button" aria-label={'Remove ' + hostname(value) + ' from comparison'} disabled={saving} onClick={() => void save(project.competitors.filter(item => item !== value), 'Comparison updated.')}><X size={14} /></button></div>)}</div><form onSubmit={event => { event.preventDefault(); if (newDomain.trim()) void save([...project.competitors, newDomain.trim()], 'Comparison website added.'); }}><label><span>Add a competitor website</span><input aria-label="Add a competitor website" placeholder="example.com" value={newDomain} onChange={event => setNewDomain(event.target.value)} disabled={saving} /></label><button className="secondary" disabled={saving || !newDomain.trim()}><Plus size={15} />Add website</button></form>{notice && <p className="save-notice" role="status">{notice}</p>}</section>
  </div>;
}
