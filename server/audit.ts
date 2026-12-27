import { isTag, isText, type Document, type Element } from 'domhandler';
import { findAll, nextElementSibling } from 'domutils';
import { appendSpace, attr, elements, firstElement, matches, parseHtml, removeElement, textContent } from './markup.js';
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { CrawlBackoff, crawlFetch, publicUrl, sameSiteHost } from "./network.js";
import { loadRobots } from "./robots.js";
import { sitemapPages } from "./sitemap.js";
import { structuredTypes } from './structured-data.js';
import { isAccessGate } from './page-classification.js';
import type { PageEvidence, Finding, Project, AuditCoverage } from "./contracts.js";
export type CrawlCheckpoint = {
  base: string; maxPages: number; queue: string[]; seen: string[]; visited: string[];
  fetched: number; errors: { url: string; reason: string }[]; excluded: string[]; skippedNonHtml: string[];
  savedResponses?: [string, number][];
};
export type CrawlPolicies = Map<string, { expiresAt: number; policy: ReturnType<typeof loadRobots> }>;

function hasAncestor(node: Element, candidates: Set<Element>) {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (isTag(parent) && candidates.has(parent)) return true;
  }
  return false;
}

function outermost(nodes: Element[]) {
  if (nodes.length < 2) return nodes;
  const candidates = new Set(nodes);
  return nodes.filter(node => !hasAncestor(node, candidates));
}

const furniture = new Set(['script', 'style', 'nav', 'footer', 'aside', 'noscript', 'template', 'form', 'button',
  'input', 'select', 'textarea', 'iframe', 'svg', 'dialog']);
const interfaceRoles = new Set(['banner', 'navigation', 'complementary', 'contentinfo', 'dialog', 'alertdialog', 'menu', 'menubar']);

/** Discover links and structured data before removing navigation, invisible text and site-wide banners. */
function pageSources(document: Document, url: string) {
  const links = new Set<string>(), structuredBlocks: string[] = [];
  const exclude: Element[] = [];
  for (const node of elements(document, '*')) {
    if (node.name === 'script' && attr(node, 'type')?.trim().toLowerCase() === 'application/ld+json') {
      structuredBlocks.push(textContent(node));
    }
    if (node.name === 'a') {
      const href = attr(node, 'href');
      if (href !== undefined) {
        try { links.add(publicUrl(new URL(href, url).href).href); }
        catch { /* Skip malformed or non-public destinations. */ }
      }
    }
    if (furniture.has(node.name) || attr(node, 'hidden') !== undefined ||
      attr(node, 'aria-hidden')?.toLowerCase() === 'true' ||
      attr(node, 'role')?.toLowerCase().split(/\s+/).some(role => interfaceRoles.has(role)) ||
      /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\s*(?:!important\s*)?(?:;|$)/i.test(attr(node, 'style') ?? '')) {
      exclude.push(node);
    }
  }
  for (const node of exclude.reverse()) removeElement(node);
  return { links: [...links], structured: structuredTypes(structuredBlocks) };
}

function contentRegions(document: Document) {
  const regions = elements(document, 'main, [role="main"], article, body');
  const mains = regions.filter(node => node.name === 'main' || attr(node, 'role') === 'main');
  if (mains.length) return outermost(mains);
  const articles = outermost(regions.filter(node => node.name === 'article'));
  return articles.length === 1 ? articles : regions.filter(node => node.name === 'body');
}

const teaser = 'article,.post,.post-card,.wp-block-post,.loop-item';

/** Only discard a complete group of links to other pages. A guide can have a real list of instructions here. */
function teaserGroup(group: Element, explicitPosts: boolean, url: string) {
  const siblings = matches(group, teaser);
  const children = siblings ? [] : group.children.filter(isTag);
  const cards = siblings ? [group] : children.filter(child => matches(child, teaser));
  if (siblings) {
    for (let next = nextElementSibling(group); next && matches(next, teaser); next = nextElementSibling(next)) cards.push(next);
  }
  if (!explicitPosts && !cards.length) return;
  const itemSelector = matches(group, 'ul,ol') ? 'li' : 'a[href]';
  const items = cards.length ? cards : children.filter(child => matches(child, itemSelector));
  if (items.length < 2) return;
  if (!siblings && (children.length !== items.length || group.children.some(child => isText(child) && child.data.trim()))) return;
  for (const item of items) {
    const link = matches(item, 'a[href]') ? item : firstElement(item, 'a[href]');
    const href = attr(link, 'href');
    if (!link || !href || (!cards.length && textContent(item).trim() !== textContent(link).trim())) return;
    try {
      if (publicUrl(new URL(href, url).href).href === publicUrl(url).href) return;
    } catch { return; }
  }
  const list = siblings ? cards : [group];
  if (!list.some(node => firstElement(node, 'h1'))) return list;
}

function removeRelatedReading(region: Element, url: string) {
  let paragraphs: Set<Element> | undefined;
  for (const heading of elements(region, 'h2,h3,h4,h5,h6')) {
    const label = textContent(heading).trim();
    const explicitPosts = /^(?:related|recent|latest|more)\s+(?:posts|articles|stories)(?:\s+from our blog)?$/i.test(label);
    if (!explicitPosts && !/^(?:you may also like|read next|further reading)$/i.test(label)) continue;
    const group = nextElementSibling(heading);
    if (!group || /^h[1-6]$/.test(group.name)) continue;
    const list = teaserGroup(group, explicitPosts, url);
    if (!list) continue;
    // Keep actual index pages where the list itself supplies all the substantive text.
    paragraphs ??= new Set(elements(region, 'p').filter(p => textContent(p).trim() && !firstElement(p, 'a')));
    const eligible = paragraphs;
    const inside = findAll(node => eligible.has(node), list);
    if (inside.length === paragraphs.size) continue;
    for (const p of inside) paragraphs.delete(p);
    const more = nextElementSibling(list[list.length - 1]);
    if (more && /^(?:view|see|browse) all (?:posts|articles|stories)$/i.test(textContent(more).trim())) {
      const links = elements(more, 'a[href]');
      if (matches(more, 'a[href]') || (links.length === 1 && textContent(links[0]).trim() === textContent(more).trim())) removeElement(more);
    }
    for (const node of list.reverse()) removeElement(node);
    removeElement(heading);
  }
}

const blocks = new Set(['p', 'div', 'section', 'article', 'header', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'td', 'th',
  'br', 'dt', 'dd', 'summary', 'details', 'blockquote', 'pre', 'figcaption']);

export function parsePage(
  url: string,
  status: number,
  html: string,
  robotsHeader = '',
): PageEvidence {
  const document = parseHtml(html);
  const { links, structured } = pageSources(document, url);
  const content = contentRegions(document);
  const headings: Element[] = [];
  for (const region of content) {
    removeRelatedReading(region, url);
    // Article headers can carry the actual page heading; generic site headers cannot.
    for (const header of elements(region, 'header')) if (!firstElement(header, 'h1')) removeElement(header);
    // Block boundaries need spaces, while inline words (e.g. "Woo<strong>Commerce</strong>") stay intact.
    for (const node of findAll(node => blocks.has(node.name), region.children)) {
      appendSpace(node);
      if (node.name === 'h1') headings.push(node);
    }
  }
  const metadata = elements(document, 'head > title, meta[name], link[rel="canonical"]');
  const title = metadata.find(node => node.name === 'title');
  return {
    id: randomUUID(),
    url,
    fetchedAt: new Date().toISOString(),
    status,
    title: title ? textContent(title).trim() : '',
    description: attr(metadata.find(node => attr(node, 'name')?.toLowerCase() === 'description' && node.name === 'meta'), 'content')?.trim() ?? '',
    h1: headings.map(node => textContent(node).trim()),
    canonical: attr(metadata.find(node => node.name === 'link'), 'href') ?? '',
    noindex: /(?:^|[\s,:])(?:noindex|none)(?:$|[\s,])/i.test(robotsHeader) || metadata.some(element => element.name === 'meta' &&
      /^(robots|googlebot)$/i.test(attr(element, 'name') ?? '') && /(?:^|[\s,])(?:noindex|none)(?:$|[\s,])/i.test(attr(element, 'content') ?? '')),
    schemaTypes: structured.types,
    structuredDataLimitations: structured.limitations,
    text: content.map(region => textContent(region)).join(' ').replace(/\s+/g, " ").trim().slice(0, 30000),
    links,
  };
}
/** Discovery and targeted rereads must enforce the same policy on every redirect hop. */
export function websitePermissions(base: URL, signal: AbortSignal, metadataFetcher = crawlFetch, policies: CrawlPolicies = new Map()) {
  const policy = (url: URL) => {
    const cached = policies.get(url.origin);
    if (cached && cached.expiresAt > Date.now()) return cached.policy;
    const pending = loadRobots(url, signal, metadataFetcher).catch(error => { policies.delete(url.origin); throw error; });
    policies.set(url.origin, { expiresAt: Date.now() + 3600000, policy: pending });
    return pending;
  };
  const allowed = async (value: string) => {
    const url = publicUrl(value);
    return sameSiteHost(url, base) && (await policy(url))(url.href);
  };
  return { allowed, policy };
}

export async function crawl(
  domain: string,
  signal: AbortSignal,
  save: (p: PageEvidence) => void,
  progress: (s: string) => void,
  fetcher = crawlFetch,
  maxPages = 100,
  metadataFetcher = fetcher,
  recovery?: { initial?: CrawlCheckpoint; batchSize?: number; policies?: CrawlPolicies; commit: (state: CrawlCheckpoint, page?: PageEvidence) => void },
): Promise<AuditCoverage> {
  const base = publicUrl(domain);
  const { policy, allowed } = websitePermissions(base, signal, metadataFetcher, recovery?.policies);
  const basePolicy = await policy(base);
  progress("Discovering your website pages");
  const initial = recovery?.initial;
  if (initial && (initial.base !== base.href || initial.maxPages !== maxPages)) throw new Error('The saved crawl belongs to a different scope');
  const discovered = initial ? [] : await sitemapPages(base, basePolicy.sitemaps, allowed, signal, maxPages * 4, metadataFetcher);
  const queue = initial ? [...initial.queue] : [...new Set([base.href, ...discovered])],
    seen = new Set<string>(initial?.seen);
  const queued = new Set([...queue, ...seen]),
    errors = [...(initial?.errors ?? [])];
  const visited = new Set<string>(initial?.visited);
  // An alias can redirect to a page saved in an earlier batch. A changed HTTP status is new evidence.
  const savedResponses = new Map(initial?.savedResponses);
  let fetched = initial?.fetched ?? 0;
  const excluded = new Set(initial?.excluded), skippedNonHtml = [...(initial?.skippedNonHtml ?? [])];
  // Older checkpoints counted robots exclusions as attempts. Those addresses never received a page request.
  for (const url of excluded) seen.delete(url);
  // The frontier and its page evidence are committed together; a restart never discards discovery or duplicates saved pages.
  const checkpoint = (page?: PageEvidence) => {
    if (recovery) recovery.commit({ base: base.href, maxPages, queue: [...queue], seen: [...seen], visited: [...visited], fetched, errors: [...errors], excluded: [...excluded], skippedNonHtml: [...skippedNonHtml], savedResponses: [...savedResponses] }, page);
    else if (page) save(page);
  };
  checkpoint();
  let batchRemaining = recovery?.batchSize ?? Infinity;
  while (queue.length && seen.size < maxPages && batchRemaining > 0) {
    signal.throwIfAborted();
    batchRemaining--;
    const url = queue[0];
    if (visited.has(url)) { queue.shift(); checkpoint(); continue; }
    visited.add(url);
    if (!await allowed(url)) {
      excluded.add(url); queue.shift(); checkpoint();
      continue;
    }
    // Pace actual page requests, including the first request after a resumed batch.
    if (seen.size) await delay(500, undefined, { signal });
    seen.add(url);
    progress("Checking page " + seen.size + ": " + new URL(url).pathname);
    let page: PageEvidence | undefined;
    try {
      const r = await fetcher(url, signal, allowed);
      const origin = publicUrl(r.url);
      if (!sameSiteHost(origin, base)) throw new Error("The response is outside the website's permitted crawl scope");
      const pagePolicy = await policy(origin);
      if (!pagePolicy(origin.href)) throw new Error("The response is outside the website's permitted crawl scope");
      visited.add(r.url);
      if (!r.contentType.includes("text/html") && !r.contentType.includes("application/xhtml+xml")) skippedNonHtml.push(url);
      else if (savedResponses.get(r.url) !== r.status) {
        page = parsePage(r.url, r.status, r.text, r.robotsHeader);
        savedResponses.set(r.url, r.status);
        fetched++;
        for (const link of page.links) {
          if (visited.has(link) || queued.has(link)) continue;
          const next = new URL(link);
          if (!sameSiteHost(next, base)) continue;
          // A menu of excluded links must not fill the discovery queue ahead of the article links.
          if (next.origin === origin.origin && !pagePolicy(link)) {
            excluded.add(link);
            visited.add(link);
          } else if (queue.length < maxPages * 4) {
            queued.add(link);
            queue.push(link);
          }
        }
      }
    } catch (e) {
      if (signal.aborted || e instanceof CrawlBackoff) throw e;
      if (url === base.href) throw e;
      errors.push({
        url,
        reason: "The page could not be retrieved. This is missing evidence.",
      });
    }
    queue.shift(); checkpoint(page);
  }
  return {
    attempted: seen.size,
    fetched,
    failed: errors,
    excludedByRobots: [...excluded],
    skippedNonHtml,
    truncated: queue.length > 0,
    remainingDiscovered: queue.length,
    maxPages,
  };
}
/** Saved findings keep their identity and progress while current explanations use the original page evidence. */
export function auditFindingPresentation(project: Project, finding: Finding, page: PageEvidence): Finding {
  const current = auditFindings(project, finding.jobId, [page]).find(item => item.kind === finding.kind);
  return current ? { ...finding, title: current.title, description: current.description, steps: current.steps } : finding;
}

export function auditFindings(
  project: Project,
  jobId: string,
  pages: PageEvidence[],
): Finding[] {
  const out: Finding[] = [];
  for (const p of pages) {
    const add = (
      kind: string,
      title: string,
      description: string,
      priority: Finding["priority"],
      steps: string[],
    ) =>
      out.push({
        id: randomUUID(),
        projectId: project.id,
        jobId,
        title,
        description,
        priority,
        targetUrl: p.url,
        evidenceIds: [p.id],
        steps,
        confidence: "known",
        status: "open",
        kind,
      });
    if (p.status < 200 || p.status >= 300) {
      add(
        "http",
        "Page could not be retrieved",
        "The page returned HTTP " + p.status + ".",
        "high",
        ["Confirm whether this URL should still exist. Restore the page or update links to its replacement.", "Recheck the URL."],
      );
      continue;
    }
    if (isAccessGate(p.title)) {
      add(
        "access",
        "The website showed an access check",
        "AsCited received a security or waiting screen. We could not assess the page behind it.",
        "high",
        ["Open the URL in your browser to check access.", "If the page is public, try a website check with browser rendering before editing the page."],
      );
      continue;
    }
    if (!p.title)
      add(
        "title",
        "Add a descriptive page title",
        "This page has no HTML title. A clear title helps people recognize it in search results and browser tabs.",
        "medium",
        ["Describe the page topic and brand in a unique title."],
      );
    if (!p.description)
      add(
        "description",
        "Add a useful search-result description",
        "This page has no meta description. Search engines may write their own snippet, but a specific summary gives them a useful starting point.",
        "low",
        ["Summarize what someone will find on this page and why it is useful. Make the description specific to this page."],
      );
    if (p.h1.length !== 1)
      add(
        "heading",
        "Clarify the main heading",
        "The retrieved page contains " +
          p.h1.length +
          " H1 headings. This is a structure finding, not proof of ranking impact.",
        "medium",
        ["Use one clear main heading that describes the page."],
      );
    if (p.noindex)
      add(
        "indexing",
        "Review the indexing instruction",
        "A noindex instruction is present. Confirm whether the exclusion is intentional.",
        "high",
        [
          "Check the intended visibility of this page.",
          "Remove noindex only if the page should be indexed.",
        ],
      );
    if (!p.canonical)
      add(
        "canonical",
        "Declare a canonical URL",
        "No canonical URL was found. Duplicate URL variants may need an explicit canonical.",
        "low",
        [
          "Review duplicate URL variants.",
          "Declare the preferred URL if appropriate.",
        ],
      );
    if (p.text.split(/\s+/).length < 100)
      add(
        "content",
        "Check what readers can see on this page",
        "This check retrieved fewer than 100 words of page content. That does not mean the page needs more words: a contact page, tool or short answer may already serve its purpose.",
        "medium",
        [
          "Open the page and check whether its main content is visible. If it loads with JavaScript, enable rendering in a website health check before editing it.",
          "Check whether a visitor can complete the purpose of this page. Add an explanation or example only where something they need is missing; leave a useful short page short.",
        ],
      );
  }
  return out;
}
