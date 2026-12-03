import { load } from 'cheerio';
import { markdownHtml } from './markdown.js';
import type { Observation, Project } from './contracts.js';

export type AlternativePassage = { name: string; observationId: string; quote: string };
const key = (value: string) => value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();

/** Preserve a complete visible statement so a selected fragment cannot reverse its meaning. */
function passages(answer: Pick<Observation, 'answer' | 'citations'>, locale: string) {
  const text = answer.answer;
  const document = load(markdownHtml(text), null, false);
  document('blockquote, pre').remove();
  const compact = (value: string) => key(value).replace(/[ -]/g, '');
  const linkedNames = new Set(document('a').toArray().map(node => compact(document(node).text())));
  const urls = [...answer.citations.map(link => link.url), ...document('a').toArray().map(node => document(node).attr('href') ?? ''),
    ...(document.root().text().match(/https?:\/\/[^\s<>]+/gi) ?? [])];
  for (const url of urls) {
    try { for (const part of new URL(url).hostname.split('.').slice(0, -1)) linkedNames.add(compact(part)); } catch { /* No usable destination. */ }
  }
  const sentences = new Intl.Segmenter(locale, { granularity: 'sentence' });
  const results = new Set<string>();
  for (const node of document('p, li, th, td, h1, h2, h3, h4, h5, h6').toArray()) {
    if (document(node).find('code').length) continue;
    const value = document(node).text().trim();
    for (const { segment } of sentences.segment(value)) results.add(segment.trim());
  }
  return { sentences: results, isLinked: (name: string) => linkedNames.has(compact(name)) };
}

export function supportedAlternatives(project: Pick<Project, 'brand' | 'aliases' | 'domain' | 'locale'>,
  answers: Pick<Observation, 'id' | 'answer' | 'citations'>[], candidates: AlternativePassage[]) {
  const own = new Set([project.brand, project.domain, ...project.aliases].map(key));
  const source = new Map(answers.map(answer => [answer.id, answer]));
  const byAnswer = new Map<string, ReturnType<typeof passages>>();
  const unique = new Map<string, AlternativePassage>();
  for (const candidate of candidates) {
    const name = key(candidate.name), answer = source.get(candidate.observationId);
    if (!answer || !name || own.has(name)) continue;
    const words = key(candidate.quote);
    const at = new RegExp('(?<![\\p{L}\\p{N}])' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![\\p{L}\\p{N}])', 'u');
    if (!at.test(words) || words.endsWith('?')) continue;
    // Reject an explicit refusal even if the model returns the entire sentence as support.
    const mention = at.exec(words)!;
    const preceding = words.slice(0, mention.index), following = words.slice(mention.index + mention[0].length);
    if (project.locale.toLowerCase().startsWith('en') &&
      (/\b(?:avoid|against|instead of|rather than|(?:not|never|cannot|can['’]t|wouldn['’]t|don['’]t) (?:recommend|choose|use|suggest)(?: using)?)\s*$/i.test(preceding) ||
       /^\s+(?:is not|isn['’]t|should never be|should not be) (?:recommended|a fit|suitable|a good choice)/i.test(following))) continue;
    let evidence = byAnswer.get(candidate.observationId);
    if (!evidence) {
      evidence = passages(answer, project.locale);
      byAnswer.set(candidate.observationId, evidence);
    }
    if (!evidence.isLinked(name) && evidence.sentences.has(candidate.quote))
      unique.set(JSON.stringify([candidate.observationId, name]), candidate);
  }
  return [...unique.values()];
}

/** Older checks and providers without role review can still show an explicit first-person pick.
 * A cited source, dependency or ordinary capitalized word by itself supplies no such evidence. */
export function explicitPicks(project: Pick<Project, 'brand' | 'aliases' | 'domain' | 'locale'>, answer: Pick<Observation, 'id' | 'answer' | 'citations'>) {
  if (!project.locale.toLowerCase().startsWith('en') || !/\b(?:recommend|pick|choose)\b/i.test(answer.answer)) return [];
  const own = new Set([project.brand, project.domain, ...project.aliases].map(key));
  const results = new Map<string, AlternativePassage>();
  const evidence = passages(answer, project.locale);
  for (const quote of evidence.sentences) {
    const match = /^(?:I recommend|We recommend|My pick is|I would choose|I'd choose) ([\p{Lu}][\p{L}\p{N}'’-]*(?: [\p{Lu}][\p{L}\p{N}'’-]*){0,4})(?= (?:for|because|if|when|as|over|instead of)\b|[.!]$)/u.exec(quote);
    if (!match || quote.endsWith('?')) continue;
    const name = match[1], label = key(name);
    if (own.has(label) || evidence.isLinked(name)) continue;
    results.set(label, { name, observationId: answer.id, quote });
  }
  return [...results.values()];
}
