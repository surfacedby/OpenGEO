import { parseFragment, elements, firstElement, attr, textContent, removeElement, replaceText } from './markup.js';
import { citationMatchesDomain } from './presentation.js';
import { markdownHtml } from './markdown.js';
import type { Observation, Project } from './contracts.js';

export type AlternativePassage = { name: string; observationId: string; quote: string };
const key = (value: string) => value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
const nonChoice = /^(?:neither|either|none|nobody|nothing|no one|no-one|both)$/iu;
const english = /^en(?:-|$)/iu;
const choiceTerms = /\b(?:recommend|pick|choose|go with|trial of)\b/iu;
const negativeAudience = /^\s+for\s+(?:nobody|no[ -]one|none of (?:them|you))\b/iu;

const termPattern = (name: string) => new RegExp('(?<![\\p{L}\\p{N}])' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![\\p{L}\\p{N}])', 'u');

/** Preserve a complete visible statement so a selected fragment cannot reverse its meaning. */
function passages(answer: Pick<Observation, 'answer' | 'citations'>, locale: string,
  tracked?: { domain: string; names: Set<string> }) {
  const text = answer.answer;
  const document = parseFragment(markdownHtml(text));
  for (const node of elements(document, 'blockquote, pre')) removeElement(node);
  const anchors = elements(document, 'a');
  const compact = (value: string) => key(value).replace(/[ -]/g, '');
  const linkedNames = new Set(anchors.map(node => compact(textContent(node))));
  const urls = [...answer.citations.map(link => link.url), ...anchors.map(node => attr(node, 'href') ?? ''),
    ...(textContent(document).match(/https?:\/\/[^\s<>]+/gi) ?? [])];
  for (const url of urls) {
    try { for (const part of new URL(url).hostname.split('.').slice(0, -1)) linkedNames.add(compact(part)); } catch { /* No usable destination. */ }
  }
  const segmenter = new Intl.Segmenter(locale, { granularity: 'sentence' });
  const blocks = elements(document, 'p, li, th, td, h1, h2, h3, h4, h5, h6').filter(node => !firstElement(node, 'code'));
  function readSentences() {
    const results = new Map<string, boolean>();
    for (const node of blocks) {
      let rejected = false;
      for (const { segment } of segmenter.segment(textContent(node).trim())) {
        const sentence = segment.trim();
        results.set(sentence, rejected || results.get(sentence) === true);
        const refused = sentence.replace(/^(?:I|we) (?:would not|wouldn['’]t|cannot|can['’]t|do not|don['’]t) (?:recommend|choose|pick|use)\s+/iu, '');
        rejected = refused !== sentence && choiceSubject(refused) !== null;
      }
    }
    return results;
  }
  // A link may name both companies. Preserve the writer's complete pick for other
  // brands, then separately verify that our own pick isn't a link to someone else.
  const sentences = readSentences();
  let conflictingLink = false;
  if (tracked && anchors.length) {
    const trackedTerms = [...tracked.names].filter(Boolean).map(termPattern);
    for (const link of anchors) {
      if (citationMatchesDomain(attr(link, 'href') ?? '', tracked.domain)) continue;
      const label = key(textContent(link));
      if (!trackedTerms.some(term => term.test(label))) continue;
      replaceText(link, '\uFFFC');
      conflictingLink = true;
    }
  }
  return { sentences, ownSentences: conflictingLink ? readSentences() : sentences, isLinked: (name: string) => linkedNames.has(compact(name)) };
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
    const at = termPattern(name);
    if (!at.test(words) || words.endsWith('?')) continue;
    // Reject an explicit refusal even if the model returns the entire sentence as support.
    const mention = at.exec(words)!;
    const preceding = words.slice(0, mention.index), following = words.slice(mention.index + mention[0].length);
    if (/\b(?:no (?:te )?recomiendo|je déconseille|je ne recommande pas)\s*$/iu.test(preceding)) continue;
    if (english.test(project.locale) &&
      (nonChoice.test(name) || invalidChoice(words) || negativeAudience.test(following) ||
       /\b(?:avoid|against|over|instead of|rather than|(?:not|never|cannot|can['’]t|wouldn['’]t|don['’]t) (?:recommend|choose|pick|go with|start with a trial of|use|suggest)(?: using)?)\s*$/i.test(preceding) ||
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

const choiceOpening = /^(?:I recommend|We recommend|My pick is|(?:I|we)(?: would|['’]d) (?:choose|pick|go with|start with a trial of)|Go with)\s+/iu;
const audience = /^(?:If|When|For)\s+(?!example\b|instance\b)[^,;:!?"“”]{1,140},\s+/iu;

function invalidChoice(quote: string) {
  return quote.endsWith('?') ||
    /^(?:for (?:an? )?(?:(?:bad|poor|negative|wrong) )?(?:counter)?example|for instance|when (?:prompted|asked to)|if prompted)\b/iu.test(quote) ||
    /\b(?:as (?:the |a )?(?:worst|least|last|bad|poor|wrong|destination|source|format|output|input|example)\b|if (?:only |(?:it|they) (?:were|weren['’]t|had|didn['’]t)\b))/iu.test(quote);
}

function choiceSubject(choice: string) {
  const subject = choice.split(/\s+(?:for|because|if|when|as|over|instead(?: of)?|rather than)(?:\s+|[.!]?$)/iu, 1)[0].replace(/[.!]$/, '');
  if (nonChoice.test(subject) || /^(?:The|An?|This|That|Best|My|Using|Buying|No|Not)\b/i.test(subject)) return null;
  if (!/^(?:\p{Lu}|[a-z](?=\p{Lu}))[\p{L}\p{N}.'’&-]*(?: [\p{Lu}\p{N}][\p{L}\p{N}.'’&-]*){0,5}$/u.test(subject)) return null;
  return subject;
}

function statedChoice(quote: string, followsRefusal: boolean, tracked?: Set<string>) {
  if (invalidChoice(quote)) return null;
  // Separate a short audience qualifier from the actual endorsement. Keep
  // the full sentence as evidence and never search arbitrary quoted clauses.
  const statement = quote.replace(audience, '');
  const opening = choiceOpening.exec(statement) ??
    (statement !== quote ? /^choose\s+/iu.exec(statement) : null);
  if (!opening) return null;
  const choice = statement.slice(opening[0].length);
  const subject = choiceSubject(choice);
  if (!subject) return null;
  // Menu labels also look like products. Limit commands to a known brand in
  // an audience-specific choice, or an alternative to a rejected option.
  if (/^choose/i.test(opening[0]) && (!tracked?.has(key(subject)) || !/^For /i.test(quote))) return null;
  if (/^go with/i.test(opening[0]) && !followsRefusal) return null;
  if (negativeAudience.test(choice.slice(subject.length))) return null;
  return subject;
}

/** Save the names actually chosen, so later comparisons never infer endorsement from a link. */
function statedChoices(sentences: Map<string, boolean>, tracked: Set<string>) {
  const choices = new Map<string,string>();
  for (const [quote, followsRefusal] of sentences) {
    const name = statedChoice(quote, followsRefusal, tracked);
    if (name && name.length <= 100) choices.set(key(name), name);
  }
  return [...choices.values()];
}

export function recommendationFacts(answer: string, project: Pick<Project, "domain" | "locale" | "brand" | "aliases">, names: string[], supportedName?: string): Pick<Observation, 'explicitRecommendation' | 'otherChoices'> {
  if (!english.test(project.locale)) return {};
  const confirmed = new Set(names.map(key));
  const own = new Set([project.domain, project.brand, ...project.aliases].map(key));
  if (!choiceTerms.test(answer)) return { explicitRecommendation: false };
  const { sentences, ownSentences } = passages({ answer, citations: [] }, project.locale, { domain: project.domain, names: own });
  const choices = statedChoices(sentences, own);
  const eligible = ownSentences === sentences ? choices : statedChoices(ownSentences, own);
  if (supportedName) confirmed.add(key(supportedName));
  const otherChoices = choices.filter(name => !own.has(key(name)));
  return { explicitRecommendation: eligible.some(name => confirmed.has(key(name))),
    ...(otherChoices.length > 0 && { otherChoices }) };
}

/** Older checks and providers without role review can still show an explicit pick.
 * A cited source, dependency or ordinary capitalized word by itself supplies no such evidence. */
export function explicitPicks(project: Pick<Project, 'brand' | 'aliases' | 'domain' | 'locale'>, answer: Pick<Observation, 'id' | 'answer' | 'citations'>) {
  if (!english.test(project.locale) || !choiceTerms.test(answer.answer)) return [];
  const own = new Set([project.brand, project.domain, ...project.aliases].map(key));
  const results = new Map<string, AlternativePassage>();
  const evidence = passages(answer, project.locale);
  for (const [quote, followsRefusal] of evidence.sentences) {
    const name = statedChoice(quote, followsRefusal);
    if (!name) continue;
    const label = key(name);
    if (own.has(label) || evidence.isLinked(name)) continue;
    results.set(label, { name, observationId: answer.id, quote });
  }
  return [...results.values()];
}
