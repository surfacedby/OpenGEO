import { load } from 'cheerio';
import { markdownHtml } from './markdown.js';

const normalize = (text: string) => text.normalize('NFKC').replace(/[\u2018\u2019\u02bc]/g, "'").replace(/\s+/g, ' ').trim();
const address = /(?<![\p{L}\p{N}_-])(?:[a-z][a-z\d+.-]*:\/\/[^\s<>()\[\]]+|(?:[\w.%+-]+@)?(?:[\p{L}\p{N}-]+\.)+[\p{L}][\p{L}\p{N}-]*(?::\d+)?(?:[/?#][^\s<>()\[\]]*)?)/giu;

/** A link destination, code sample or word in a URL path cannot credit a brand in the displayed prose. */
export function visibleAnswer(answer: string) {
  const document = load(markdownHtml(answer.replace(/^[ \t]{0,3}\[[^\]\n]+\]:[ \t]+\S+.*$/gm, '')), null, false);
  document('pre, code').replaceWith(' ');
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
  return { words, hosts };
}

export function namesBrand(prose: ReturnType<typeof visibleAnswer>, name: string) {
  const term = normalize(name);
  if (!term) return false;
  if (/^(?:[\p{L}\p{N}-]+\.)+[\p{L}\p{N}-]+$/u.test(term)) {
    let host: string;
    try { host = new URL('https://' + term).hostname.replace(/^www\./, ''); } catch { return false; }
    return [...prose.hosts].some(value => value === host || value.endsWith('.' + host));
  }
  return new RegExp('(?<![\\p{L}\\p{N}])' + term.replace(/[.*+?^$()|[\]{}\\]/g, '\\$&') + '(?![\\p{L}\\p{N}])', 'iu').test(prose.words);
}
