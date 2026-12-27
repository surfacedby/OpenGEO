import test from 'node:test';
import assert from 'node:assert/strict';
import { sourceCoverage } from '../server/presentation.js';
import { answerMatches, answerGroups, platformReadings, signal } from '../src/answer-groups.js';
import { platformSources, sourceFlow } from '../src/source-platforms.js';
import { brandDomains, comparisonGrid, comparisonRows, competitorComparison, outcome, recommendedAlternatives } from '../src/competitor-comparison.js';
import type { PublicObservation } from '../server/public-results.js';

test('a recommended name gets a website and product label only with matching review evidence', () => {
  const row = { ...a, explicitRecommendation: false, otherChoices: ['Pine'] };
  const site = { domain: 'pine.example', name: 'Pine', observationIds: [a.id], category: 'product' as const,
    categoryEvidence: { observationId: a.id, source: 'answer' as const, quote: 'Pine' } };
  const snap = { id:'check', kind:'measure', result:{competitors:[site]}, status:'completed' } as const;
  assert.equal(brandDomains([row],[snap],'check').get('pine'), site.domain);
  assert.equal(brandDomains([row],[snap],'different').size, 0);
  assert.equal(brandDomains([row],[{ ...snap, result: {competitors:[site,{...site,domain:'other.example'}]} }],'check').size, 0);
  assert.deepEqual(recommendedAlternatives([row], [site]), [{name:'Pine', domain:site.domain, ids:[a.id], category:'product'}]);
  for (const unconfirmed of [[{...site, observationIds: [b.id]}], [{ ...site, role: 'reference' as const }], [site, {...site, domain:'other.example'}]]) {
    assert.deepEqual(recommendedAlternatives([row], unconfirmed), [{name:'Pine', ids:[a.id]}]);
  }
});
function answer(id: string, platform: string, prompt: string, ...domains: string[]): PublicObservation {
  return { id, platform, prompt, projectId: 'project', jobId: 'check', provider: 'console', locale: 'en-US',
    observedAt: '2026-10-01T00:00:00Z', costUsd: 0, answer: 'Example answer', mentioned: false, cited: false,
    citations: domains.map(domain => ({ url: 'https://' + domain })) };
}
const a = answer('a', 'chat_gpt', 'Which tool?', 'example.org', 'www.example.org/guide', 'example.com');
const b = answer('b', 'gemini', 'Which tool?', 'example.org');
const c = answer('c', 'chat_gpt', 'What else?', 'example.com');
const d = answer('d', 'chat_gpt', 'Which tool?');
const e = answer('e', 'other', 'What else?');

test('legacy brand presence without name classification remains an other reference', () => {
  const legacy = { ...d, answer: 'Visit example.com for details.', mentioned: true };
  assert.equal(answerMatches(legacy, 'named'), false);
  assert.equal(answerMatches(legacy, 'presence'), true);
  assert.equal(answerMatches({ ...legacy, cited: true }, 'presence'), false);
  const named = { ...legacy, answer: 'Workshop offers day passes.', namedInAnswer: true };
  assert.equal(answerMatches(named, 'named'), true);
  assert.equal(answerMatches(named, 'presence'), false);
});

test('a named or recommended answer never appears in the absent group, even with a different managed presence score', () => {
  assert.equal(answerMatches(a, 'absent'), true);
  assert.equal(answerMatches({ ...a, namedInAnswer: true }, 'absent'), false);
  assert.equal(answerMatches({ ...a, namedInAnswer: true, explicitRecommendation: true }, 'absent'), false);
  assert.equal(answerMatches({ ...a, ambiguousName: true }, 'absent'), false);
});

test('recommendation mode compares exact saved names without inferring picks from citations', () => {
  const rows = [
    { ...a, explicitRecommendation: true },
    { ...b, explicitRecommendation: false, otherChoices: ['Pine', 'pine'] },
    { ...c, explicitRecommendation: true, otherChoices: ['PINE', 'Pine Pro'] },
    { ...d, explicitRecommendation: false, otherChoices: ['Pine'] },
    { ...e, explicitRecommendation: false },
  ];
  const choices = recommendedAlternatives(rows);
  assert.deepEqual(choices, [{ name: 'Pine', ids: ['b', 'c', 'd'] }, { name: 'Pine Pro', ids: ['c'] }]);
  const result = comparisonRows(rows, ['a', 'c'], choices[0].ids);
  assert.deepEqual(result.map(outcome), ['ownOnly', 'otherOnly', 'both', 'otherOnly', 'neither']);
  assert.equal(comparisonGrid(result).total, 5);
  assert.deepEqual(recommendedAlternatives([...rows, d]), []);
});

test('platform spelling aliases share a column while saved answers stay distinct', () => {
  const rows = [a, answer('f', 'chatgpt', a.prompt), answer('g', 'google_ai_mode', a.prompt), answer('h', 'ai_mode', a.prompt)];
  const columns = comparisonGrid(comparisonRows(rows, [], [])).platforms;
  assert.deepEqual(columns.map(column => column.cells.get(a.prompt)?.length), [2, 2]);
  assert.deepEqual(platformReadings(rows).map(group => group.total), [2, 2]);
  assert.deepEqual(platformSources(rows, []).map(group => group.ids), [['a','f'], ['g','h']]);
  assert.equal(rows[0].platform, 'chat_gpt');
});

test('matrix keeps mixed repeats distinct, missing cells empty and total outcomes consistent', () => {
  const data = competitorComparison([a, b, c, d, a], 'example.com', 'example.org');
  const grid = comparisonGrid(data.rows);
  assert.deepEqual(grid.prompts, ['Which tool?', 'What else?']);
  assert.deepEqual(grid.platforms[0].cells.get('Which tool?')?.map(outcome), ['both', 'neither']);
  assert.equal(grid.platforms[1].cells.has('What else?'), false);
  assert.deepEqual([grid.total, grid.both, grid.ownOnly, grid.otherOnly, grid.neither], [4, 1, 1, 1, 1]);
  const scoped = comparisonGrid(data.rows.filter(row => row.answer.prompt === 'What else?'));
  assert.equal(scoped.total, 1);
  assert.equal(scoped.platforms.length, 1);
});

test('flow conserves counts at both ends, including repeated links, uncited platforms and scoped-out evidence', () => {
  const sites = sourceCoverage([a, b, c, d, e]).domains;
  const groups = platformSources([a, a, b, c, d, e], sites);
  const flow = sourceFlow(groups, sites);
  assert.deepEqual(flow.left, [3, 1, 0]);
  assert.deepEqual(flow.right, [2, 2]);
  assert.equal(flow.total, 4);
  assert.equal(groups[0].ids.length, 3);
  assert.equal(groups[2].links.length, 0);
  assert.equal(flow.bands.length, 3);
  assert.equal(flow.bands.some(band => /NaN|Infinity/.test(band.path)), false);
  const scoped = platformSources([b, c], sites);
  assert.deepEqual(scoped[0].links[0].ids, ['b']);
  assert.deepEqual(sourceFlow(scoped, sites.slice(0, 1)).left, [0, 1]);
  assert.equal(sourceFlow([], []).total, 0);
});

test('answer summaries use one supported measure and preserve all repeats for comparison', () => {
  const named = { ...a, namedInAnswer: true, mentioned: true, explicitRecommendation: false };
  const recommended = { ...b, namedInAnswer: true, mentioned: true, explicitRecommendation: true };
  const cited = { ...d, mentioned: true, cited: true, namedInAnswer: false, explicitRecommendation: false };
  const rows = [named, recommended, cited];
  const grouped = answerGroups(rows, 'prompt');
  assert.deepEqual(grouped.get('Which tool?'), rows);
  const platforms = platformReadings(rows);
  assert.equal(platforms[0].measure, 'recommendationRate');
  assert.deepEqual(platforms.map(row => row.parts), [[0, 0], [1]]);
  assert.deepEqual(rows.map(row => signal(row).tone), ['named', 'recommended', 'cited']);
  const mixed = platformReadings([...rows, e]);
  assert.deepEqual(mixed.map(row => row.measure), ['mentionRate', 'mentionRate', 'mentionRate']);
  assert.deepEqual(mixed.map(row => row.count), [2, 1, 0]);
  assert.equal(signal({ ...e, ambiguousName: true }).label, 'Name unconfirmed');
  assert.deepEqual(platformReadings([]), []);
});
