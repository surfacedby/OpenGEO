import { setTimeout as delay } from 'node:timers/promises';
import type { Store } from './storage.js';
import type { Job, PageEvidence, Project } from './contracts.js';
import { ProviderError } from './contracts.js';
import { parsePage, websitePermissions, type CrawlPolicies } from './audit.js';
import { crawlFetch, publicUrl, sameSiteHost, CrawlBackoff, CrawlDeferred, CrawlScopeDenied } from './network.js';
import { publicResearchPage } from './page-classification.js';
import { renderedFetch } from './render.js';

const week = 7 * 24 * 60 * 60 * 1000;
const batchSize = 8;

/** A newer refusal or removal supersedes an older successful read, even if it has no page body. */
function editions(store: Store, projectId: string, originals: PageEvidence[], render: boolean, now: number) {
  const latest = new Map<string, PageEvidence>();
  for (const page of originals) {
    const prior = latest.get(page.url);
    if (!prior || prior.fetchedAt < page.fetchedAt) latest.set(page.url, page);
  }
  const reads = store.researchReads(projectId, [...latest.keys()], render);
  return [...latest.values()].map(original => {
    const saved = reads.get(original.url);
    const originalTime = Date.parse(original.fetchedAt);
    if (saved && (!Number.isFinite(originalTime) || originalTime > now || Date.parse(saved.checkedAt) >= originalTime))
      return { url: original.url, checked: Date.parse(saved.checkedAt), page: saved.page };
    return { url: original.url, checked: originalTime, page: original };
  });
}

/** A new draft uses the page that informed its recommendation. Historical draft revisions pin their own sources. */
export function draftPages(store: Store, projectId: string, auditId?: string, evidenceIds: string[] = []) {
  const pinned = store.evidenceRecords(projectId, evidenceIds);
  const originals = [...(auditId ? store.pages(projectId, auditId) : []), ...pinned.pages];
  const base = publicUrl(store.project(projectId).domain);
  const local = editions(store, projectId, originals, !!(auditId && store.job(auditId).render), Date.now())
    .flatMap(({ page }) => page && sameSiteHost(publicUrl(page.url), base) ? [page] : []);
  return [...local, ...pinned.sources];
}

export function researchInventory(store: Store, projectId: string, originals: PageEvidence[], render: boolean, now = Date.now()) {
  const pending = new Set<string>(), pages = new Map<string, PageEvidence>();
  for (const { url, checked, page } of editions(store, projectId, originals, render, now)) {
    if (!(checked >= now - week && checked <= now)) pending.add(url);
    else if (page && publicResearchPage(page) && page.text.trim()) {
      const prior = pages.get(page.url);
      if (!prior || prior.fetchedAt < page.fetchedAt) pages.set(page.url, page);
    }
  }
  return { pages: [...pages.values()], pending: [...pending] };
}

export async function verifyResearchPages(store: Store, job: Job, project: Project, originals: PageEvidence[] | undefined, render: boolean,
  signal: AbortSignal, policies: CrawlPolicies, fetcher = crawlFetch) {
  const phase = store.step(job.id, 'research-refresh');
  let count: number;
  if (phase?.state === 'reading') {
    const plan: { render: boolean; count: number } = JSON.parse(phase.body!);
    render = plan.render;
    count = plan.count;
  } else {
    if (!originals) throw new ProviderError('evidence', 'Choose a website check to prepare recommendations.');
    const inventory = researchInventory(store, project.id, originals, render);
    if (!inventory.pending.length) return { pages: inventory.pages, remaining: 0 };
    store.queueResearchReads(job.id, inventory.pending, render, originals);
    count = inventory.pending.length;
  }
  const site = publicUrl(project.domain);
  const retryAt = store.crawlRetryAt(site.hostname.replace(/^www\./, ''));
  if (retryAt) throw new CrawlDeferred(site.href, retryAt);
  const { allowed } = websitePermissions(site, signal, fetcher, policies);
  const read = render ? renderedFetch : fetcher;
  const batch = store.nextResearchReads(job.id, batchSize);
  const saved = store.researchReads(project.id, batch.map(row => row.url), render);
  for (const [index, { position, url }] of batch.entries()) {
    signal.throwIfAborted();
    const checked = Date.parse(saved.get(url)?.checkedAt ?? '');
    if (checked >= Date.now() - week && checked <= Date.now()) {
      store.finishResearchRead(job.id, position);
      continue;
    }
    if (index) await delay(500, undefined, { signal });
    const path = new URL(url).pathname;
    store.updateJob(job.id, { progress: 'Checking the current page before preparing advice: ' + path });
    let page: PageEvidence | null = null;
    try {
      if (await allowed(url)) {
        const result = await read(url, signal, allowed);
        if (result.status >= 500) throw new Error('Website temporarily unavailable');
        if (await allowed(result.url) && /(?:text\/html|application\/xhtml\+xml)/i.test(result.contentType))
          page = parsePage(result.url, result.status, result.text, result.robotsHeader);
      }
    } catch (error) {
      if (signal.aborted || error instanceof CrawlBackoff) throw error;
      if (!(error instanceof CrawlScopeDenied)) throw new ProviderError('evidence', 'Your answers are saved. The website could not confirm ' + path + '. Resume to check that page again.');
    }
    signal.throwIfAborted();
    store.saveResearchRead(project.id, job.id, position, url, render, page);
  }
  const next = store.nextResearchReads(job.id, 1)[0];
  if (next) return { pages: [], remaining: count - next.position };
  const ids: string[] = JSON.parse(store.step(job.id, 'research-inventory')!.body!);
  const pinned = store.evidenceRecords(project.id, ids).pages;
  if (pinned.length !== ids.length) throw new ProviderError('evidence', 'Some pages used by this review are missing. Start a new review from your saved answers.');
  const verified = researchInventory(store, project.id, pinned, render);
  // A long interruption can age another original page out of the window while the queue is paused.
  if (verified.pending.length) store.queueResearchReads(job.id, verified.pending, render);
  else store.setStep(job.id, 'research-refresh', 'done');
  return { pages: verified.pending.length ? [] : verified.pages, remaining: verified.pending.length };
}
