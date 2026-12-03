import { load } from 'cheerio';
import { markdownHtml } from './markdown.js';
import commonWordRows from './common-english-words.json';

// Lowercase headwords from Alan Beale's public-domain 3esl list (12Dicts).
const ordinaryWords = new Set(commonWordRows.flatMap(row => row.split(' ')));

const normalize = (text: string) => text.normalize('NFKC').replace(/[\u2018\u2019\u02bc]/g, "'").replace(/\s+/g, ' ').trim();
const address = /(?<![\p{L}\p{N}_-])(?:[a-z][a-z\d+.-]*:\/\/[^\s<>()\[\]]+|(?:[\w.%+-]+@)?(?:[\p{L}\p{N}-]+\.)+[\p{L}][\p{L}\p{N}-]*(?::\d+)?(?:[/?#][^\s<>()\[\]]*)?)/giu;

/** A link destination, code sample or word in a URL path cannot credit a brand in the displayed prose. */
export function visibleAnswer(answer: string) {
  const document = load(markdownHtml(answer.replace(/^[ \t]{0,3}\[[^\]\n]+\]:[ \t]+\S+.*$/gm, '')), null, false);
  document('pre, code').replaceWith(' ');
  const links = document('a').toArray().map(link => ({ host: new URL(document(link).attr('href')!).hostname,
    label: normalize(document(link).text()) }));
  document('p,li,th,td,h1,h2,h3,h4,h5,h6,blockquote').append(' ');
  const hosts = new Set<string>();
  const words = normalize(document.root().text()).replace(address, value => {
    try {
      const clean = value.replace(/[.,!?:;'"]+$/, '').replace(/'s$/i, '');
      const url = new URL(clean.includes('://') ? clean : 'https://' + clean);
      if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) hosts.add(url.hostname);
    } catch { /* An unreadable address still cannot establish a prose mention. */ }
    return ' ';
  });
  document('a').replaceWith(' ');
  const unlinked = links.length ? normalize(document.root().text()).replace(address, ' ') : words;
  return { words, hosts, links, unlinked };
}

function sameBrandHost(host: string, domain: string) {
  const expected = domain.toLowerCase().replace(/^www\./, '');
  return host === expected || host.endsWith('.' + expected);
}

/** Ordinary words need evidence that the writer is naming a business or product. */
export function brandNameEvidence(prose: ReturnType<typeof visibleAnswer>, name: string, options: {
  domain?: string; requireContext?: boolean; citation?: 'in_answer' | 'source_title';
} = {}): 'confirmed' | 'ambiguous' | 'absent' {
  const term = normalize(name);
  if (!term) return 'absent';
  if (/^(?:[\p{L}\p{N}-]+\.)+[\p{L}\p{N}-]+$/u.test(term)) {
    let host: string;
    try { host = new URL('https://' + term).hostname.replace(/^www\./, ''); } catch { return 'absent'; }
    return [...prose.hosts].some(value => sameBrandHost(value, host)) ? 'confirmed' : 'absent';
  }
  const pattern = new RegExp('(?<![\\p{L}\\p{N}])' + term.replace(/[.*+?^$()|[\]{}\\]/g, '\\$&') + '(?![\\p{L}\\p{N}])', 'giu');
  const ordinary = term.toLowerCase().split(/[\s-]+/u).every(word => ordinaryWords.has(word));
  if (!pattern.test(prose.words)) return 'absent';
  if (!options.requireContext && !ordinary) return 'confirmed';
  if (options.domain && prose.links.some(link => sameBrandHost(link.host, options.domain!) && link.label.toLowerCase() === term.toLowerCase())) return 'confirmed';
  pattern.lastIndex = 0;
  for (const hit of prose.unlinked.matchAll(pattern)) {
    const before = prose.unlinked.slice(Math.max(0, hit.index! - 80), hit.index);
    const after = prose.unlinked.slice(hit.index! + hit[0].length, hit.index! + hit[0].length + 80);
    if (/\b(?:company|brand|vendor|platform|product|service|app|software)\s+(?:(?:named|called)\s+)?$/iu.test(before)) return 'confirmed';
    if (!/\p{Lu}/u.test(hit[0])) continue;
    if (/^\s+(?:and|or)\s+other\s+(?:brands|companies|tools|providers|vendors|apps|platforms)\b/iu.test(after)) return 'confirmed';
    if (options.citation && options.domain?.split('.').slice(0, -1).includes(term.toLowerCase().replace(/[\s-]+/g, ''))) {
      // A publisher's name in its own source title can establish a reference. Its subject alone cannot establish a competitor.
      if (options.citation === 'source_title' || /^\s+(?:(?:can\s+)?(?:supports?|organizes?|hosts?|provides?|sells?|integrates?|tracks?)\b|is\s+(?:an?|the)\s+(?:[^.!?\n]+\s)?(?:option|alternative|product|workspace|platform|service|provider|company|tool)\b)/iu.test(after)) return 'confirmed';
    }
    if (/\b(?:built by|published by|powered by|sign up (?:for|with)|teams use|subscribe to)\s+$/iu.test(before) ||
        /^\s+(?:(?:offers|sells|publishes|launched|released)\s+(?:[^.!?\n]+\s)?(?:tool|platform|product|service|app|software|plan|edition|subscription|version)s?|is (?:a|an|the) (?:company|provider|platform|tool|app|brand|vendor))\b/iu.test(after)) return 'confirmed';
  }
  return 'ambiguous';
}
