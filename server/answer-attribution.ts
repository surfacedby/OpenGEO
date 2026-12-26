import { parseFragment, elements, attr, textContent, replaceText, appendSpace } from './markup.js';
import { markdownHtml } from './markdown.js';
import commonWordRows from './common-english-words.json';

/** Count a comparison as a name mention only when both parties have their own source.
 * A capitalized noun, a path on a third-party site or a subdomain alone is insufficient. */
export function comparesCitedName(prose: ReturnType<typeof visibleAnswer>, name: string, hosts: string[]) {
  const pair = /(?<![\p{L}\p{N}-])(\p{Lu}[\p{L}\p{N}-]{1,62})\s+and\s+(\p{Lu}[\p{L}\p{N}-]{1,62})\s+both\s+(?:have|support|offer|provide|integrate|include)\b/gu;
  const target = name.toLowerCase();
  for (const [, left, right] of prose.unlinked.matchAll(pair)) {
    const peer = left.toLowerCase() === target ? right : right.toLowerCase() === target ? left : undefined;
    if (!peer || peer.toLowerCase() === target) continue;
    if (hosts.some(host => {
      const parts = host.split('.');
      return parts.length >= 2 && parts.at(-2) === peer.toLowerCase() && parts.at(-1)!.length >= 2;
    })) return true;
  }
  return false;
}
// Lowercase headwords from Alan Beale's public-domain 3esl list (12Dicts).
const ordinaryWords = new Set(commonWordRows.flatMap(row => row.split(' ')));

const normalize = (text: string) => text.normalize('NFKC').replace(/[\u2018\u2019\u02bc]/g, "'").replace(/\s+/g, ' ').trim();
const address = /(?<![\p{L}\p{N}_-])(?:[a-z][a-z\d+.-]*:\/\/[^\s<>()\[\]]+|(?:[\w.%+-]+@)?(?:[\p{L}\p{N}-]+\.)+[\p{L}][\p{L}\p{N}-]*(?::\d+)?(?:[/?#][^\s<>()\[\]]*)?)/giu;

/** A link destination, code sample or word in a URL path cannot credit a brand in the displayed prose. */
export function visibleAnswer(answer: string) {
  const document = parseFragment(markdownHtml(answer.replace(/^[ \t]{0,3}\[[^\]\n]+\]:[ \t]+\S+.*$/gm, '')));
  for (const node of elements(document, 'pre, code')) replaceText(node, ' ');
  const anchors = elements(document, 'a');
  const links = anchors.map(link => ({ host: new URL(attr(link, 'href')!).hostname,
    label: normalize(textContent(link)) }));
  for (const node of elements(document, 'p,li,th,td,h1,h2,h3,h4,h5,h6,blockquote')) appendSpace(node);
  const hosts = new Set<string>();
  const words = normalize(textContent(document)).replace(address, value => {
    try {
      const clean = value.replace(/[.,!?:;'"]+$/, '').replace(/'s$/i, '');
      const url = new URL(clean.includes('://') ? clean : 'https://' + clean);
      if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) hosts.add(url.hostname);
    } catch { /* An unreadable address still cannot establish a prose mention. */ }
    return ' ';
  });
  for (const node of anchors) replaceText(node, ' ');
  const unlinked = links.length ? normalize(textContent(document)).replace(address, ' ') : words;
  return { words, hosts, links, unlinked };
}

function sameBrandHost(host: string, domain: string) {
  const expected = domain.toLowerCase().replace(/^www\./, '');
  return host === expected || host.endsWith('.' + expected);
}

/** Chinese and Japanese names can touch adjacent words. A dictionary boundary
 * alone can also split a longer product name, so require a surrounding verb
 * or particle wherever the name is not separated by punctuation or whitespace. */
function adjacentName(words: string, term: string) {
  if (!/^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]{3,}$/u.test(term) || !words.includes(term)) return false;
  const language = /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(words) ? 'ja' : 'zh';
  const segments = new Intl.Segmenter(language, { granularity: 'word' }).segment(words);
  const before = language === 'ja' ? /^(?:で|は|と|に|が|や)$/u : /^(?:推荐|推薦|使用|选择|選擇|通过|透過|查看)$/u;
  const after = language === 'ja' ? /^(?:を|は|で|と|が|の|に|も|から|なら)$/u : /^(?:提供|支持|支援|拥有|擁有|可以|适合|適合|包含|允许|允許|的)$/u;
  for (let start = words.indexOf(term); start >= 0; start = words.indexOf(term, start + term.length)) {
    const end = start + term.length;
    const left = segments.containing(start - 1), right = segments.containing(end);
    if (left && (left.index + left.segment.length !== start || left.isWordLike && !before.test(left.segment))) continue;
    if (right && (right.index !== end || right.isWordLike && !after.test(right.segment))) continue;
    return true;
  }
  return false;
}

/** Ordinary words need evidence that the writer is naming a business or product. */
export function brandNameEvidence(prose: ReturnType<typeof visibleAnswer>, name: string, options: {
  domain?: string; requireContext?: boolean; citation?: 'in_answer' | 'source_title' | 'brand_site';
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
  if (!pattern.test(prose.words) && !adjacentName(prose.words, term)) return 'absent';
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
      if (options.citation === 'brand_site') {
        if (/^\s+(?:supports|integrates with|provides|offers)\s+(?:[\p{L}\p{N}-]+\s+){0,3}(?:integrations?|projects?|workspaces?|accounts?|browsers?|features?|plugins?|extensions?|subscriptions?|retries|plans?|APIs?)\b/iu.test(after)) return 'confirmed';
      }
      // A publisher's name in its own source title can establish a reference. Its subject alone cannot establish a competitor.
      if (options.citation === 'source_title' || options.citation === 'in_answer' && /^\s+(?:(?:can\s+)?(?:supports?|organizes?|hosts?|provides?|sells?|integrates?|tracks?)\b|is\s+(?:an?|the)\s+(?:[^.!?\n]+\s)?(?:option|alternative|product|workspace|platform|service|provider|company|tool)\b)/iu.test(after)) return 'confirmed';
    }
    if (/\b(?:built by|published by|powered by|sign up (?:for|with)|teams use|subscribe to)\s+$/iu.test(before) ||
        /^\s+(?:(?:offers|sells|publishes|launched|released)\s+(?:[^.!?\n]+\s)?(?:tool|platform|product|service|app|software|plan|edition|subscription|version)s?|is (?:a|an|the) (?:company|provider|platform|tool|app|brand|vendor))\b/iu.test(after)) return 'confirmed';
  }
  return 'ambiguous';
}
