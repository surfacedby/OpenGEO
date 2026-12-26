import { parseDocument } from "htmlparser2";
import { elements, textContent } from "./markup.js";
import { CrawlBackoff, crawlFetch, publicUrl, sameSiteHost, type CrawlPermission } from "./network.js";

/** Sitemaps supply discovery URLs, not factual evidence. Every page still passes crawl policy and network checks. */
export async function sitemapPages(base: URL, declared: string[], allowed: CrawlPermission, signal: AbortSignal, limit: number, fetcher = crawlFetch) {
  const queue = [...declared, new URL("/sitemap.xml", base).href];
  const seen = new Set<string>(), pages = new Set<string>();
  for (let index = 0; index < queue.length && seen.size < 16 && pages.size < limit; index++) {
    signal.throwIfAborted();
    let url: URL;
    try { url = publicUrl(queue[index]); } catch { continue; }
    if (!sameSiteHost(url, base) || seen.has(url.href) || !await allowed(url.href)) continue;
    seen.add(url.href);
    try {
      const response = await fetcher(url.href, signal, allowed);
      if (response.status !== 200 || !sameSiteHost(publicUrl(response.url), base) || !await allowed(response.url) || !response.text.trim().startsWith("<")) continue;
      const xml = parseDocument(response.text, { xmlMode: true });
      const isIndex = elements(xml, "sitemapindex", true).length > 0;
      for (const element of elements(xml, isIndex ? "sitemap > loc" : "urlset > url > loc", true)) {
        let entry: URL;
        try { entry = publicUrl(textContent(element).trim()); } catch { continue; }
        if (!sameSiteHost(entry, base) || !await allowed(entry.href)) continue;
        if (isIndex) { if (queue.length < 64) queue.push(entry.href); }
        else { pages.add(entry.href); if (pages.size >= limit) break; }
      }
    } catch (error) { if (signal.aborted || error instanceof CrawlBackoff) throw error; /* Optional discovery failures do not replace page evidence. */ }
  }
  return [...pages];
}
