import { useRef, useState } from 'react';
import { Globe, Play, Square } from 'lucide-react';
import type { Job } from '../server/contracts';
import { api } from './api';
import { jobSummary } from './RunActivity';
import { Select } from './Select';

/** Discovery controls act on the durable crawl, so stopping never discards saved pages. */
export function WebsiteDiscovery({ projectId, jobs, run, activeAudit }: { activeAudit?: Job; projectId: string; jobs: Job[]; run: (action: () => Promise<unknown>) => Promise<void> }) {
  const [busy, setBusy] = useState(false), [limit, setLimit] = useState('10000');
  const discoveries = jobs.filter(job => job.projectId === projectId && job.kind === 'audit' && job.background);
  const discovery = discoveries.find(job => ['queued', 'running'].includes(job.status)) ?? discoveries.find(job => job.status === 'paused') ?? discoveries[0];
  const pending = useRef(false);
  if (activeAudit && !activeAudit.background) return null;
  const active = discovery && ['queued', 'running'].includes(discovery.status);
  const resumable = discovery && ['paused', 'cancelled'].includes(discovery.status);
  async function change(action: () => Promise<unknown>) {
    if (pending.current) return;
    pending.current = true; setBusy(true);
    try { await run(action); } finally { pending.current = false; setBusy(false); }
  }
  return <section className="panel discovery-bar" aria-label="Automatic page discovery">
    <div className="website-discovery-controls">
      <div className="website-discovery-description"><Globe size={20} /><div><strong>{active ? discovery.status === 'queued' ? 'Page discovery is queued' : 'Discovering pages in the background' : resumable ? 'Discovery is stopped' : discovery?.status === 'failed' ? 'Discovery could not finish' : discovery ? 'Discovery finished' : 'Automatic page discovery'}</strong><p>{discovery ? jobSummary(discovery) : 'For larger sites, follow public links and sitemaps gradually while AsCited is open.'}</p></div></div>
      {!active && !resumable && <Select label="Page discovery limit" compact searchable={false} value={limit} onChange={setLimit} options={[{ value: '1000', label: 'Up to 1,000 pages' }, { value: '10000', label: 'Up to 10,000 pages' }, { value: '100000', label: 'Up to 100,000 pages' }]} />}
      {active ? <button className="secondary" disabled={busy} onClick={() => void change(() => api('/jobs/' + discovery.id + '/cancel', {}))}><Square size={15} />Stop discovery</button> : <button className="secondary" disabled={busy} onClick={() => void change(() => resumable ? api('/jobs/' + discovery.id + '/resume', { reviewed: false }) : api('/jobs', { projectId, kind: 'audit', background: true, maxPages: Number(limit) }))}><Play size={15} />{resumable ? 'Resume discovery' : discovery ? 'Check pages again' : 'Start discovery'}</button>}
    </div>
    {discovery && (active || resumable) && <p className="small">Up to {discovery.maxPages.toLocaleString()} pages. Keep AsCited open while discovery runs. Stopping keeps the pages already checked.</p>}
  </section>;
}
