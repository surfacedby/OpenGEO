import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { comparisonKey, presence, summarize } from '../server/analysis.js';
import { explicitPicks, supportedAlternatives } from '../server/named-alternatives.js';
import { type Job, type Observation, projectInput } from '../server/contracts.js';
import corpus from './fixtures/visibility-benchmark.json';

const labels = z.object({ id: z.string().min(1), mentioned: z.boolean(), cited: z.boolean(), picks: z.array(z.string()) });
const attribution = z.object({
  namedInAnswer: z.boolean(), ambiguousName: z.boolean(), explicitRecommendation: z.boolean().nullable(), otherChoices: z.array(z.string()),
});
const sample = labels.extend({
  answer: z.string(), urls: z.array(z.string().url()).default([]),
  brand: z.string().default('Northloom'), domain: z.string().default('northloom.example'), aliases: z.array(z.string()).default(['LoomWorks']),
  locale: z.string().default('en-US'), strictBrandMatching: z.boolean().optional(),
});

test('labelled answer benchmark reports misses and false positives per metric', t => {
  const file = process.env.OPENGEO_BENCHMARK_FILE;
  const cases = file
    ? z.array(sample.extend(attribution.partial().shape)).min(1).parse(JSON.parse(readFileSync(file, 'utf8')))
    : z.array(sample.extend(attribution.shape)).min(1).parse(corpus);
  assert.equal(new Set(cases.map(item => item.id)).size, cases.length, 'Duplicate answer ID');
  // Score a blind review against the same labels without exposing them to the reviewer.
  const predictionFile = process.env.OPENGEO_BENCHMARK_PREDICTIONS;
  const predictions = predictionFile ? z.array(labels.strict())
    .parse(JSON.parse(readFileSync(predictionFile, 'utf8'))) : null;
  const blind = new Map(predictions?.map(item => [item.id, item]));
  if (predictions) assert.deepEqual(predictions.map(item => item.id).sort(), cases.map(item => item.id).sort(), 'Include every labelled ID exactly once');
  const metrics = new Map<string, { cases: number; hit: number; extra: number; missed: number }>();
  const errors: string[] = [];
  function compare(metric: string, id: string, expected: string[], actual: string[]) {
    const score = metrics.get(metric) ?? { cases: 0, hit: 0, extra: 0, missed: 0 };
    score.cases++;
    for (const value of new Set([...expected, ...actual])) {
      if (actual.includes(value) && expected.includes(value)) score.hit++;
      else if (actual.includes(value)) { score.extra++; errors.push(id + ': unexpected ' + metric + ' ' + value); }
      else { score.missed++; errors.push(id + ': missed ' + metric + ' ' + value); }
    }
    metrics.set(metric, score);
  }
  const flag = (value: boolean) => value ? ['yes'] : [];
  let unavailable = 0;
  for (const row of cases) {
    const project = { ...projectInput.parse({ domain: row.domain, brand: row.brand, aliases: row.aliases,
      locale: row.locale, strictBrandMatching: row.strictBrandMatching }), id: 'benchmark', createdAt: '' };
    const prediction = blind.get(row.id);
    const result = prediction ?? presence(project, row.answer, row.urls);
    for (const metric of ['mentioned', 'cited'] as const) compare(metric, row.id, flag(row[metric]), flag(result[metric]));
    if ('picks' in result) {
      compare('reviewed name-only picks', row.id, row.picks, result.picks);
      continue;
    }
    const picks = explicitPicks(project, { ...row, citations: row.urls.map(url => ({ url })) }).map(item => item.name);
    if (row.namedInAnswer !== undefined) compare('named in prose', row.id, flag(row.namedInAnswer), flag(result.namedInAnswer));
    if (row.ambiguousName !== undefined) compare('ambiguous name', row.id, flag(row.ambiguousName), flag(result.ambiguousName === true));
    // Unsupported languages must stay unmeasured. A false value would lower the displayed rate.
    if (row.explicitRecommendation === null) {
      unavailable++;
      if (row.picks.length || row.otherChoices?.length) errors.push(row.id + ': cannot label picks as unmeasured and present');
      if (result.explicitRecommendation !== undefined || result.otherChoices !== undefined || picks.length)
        errors.push(row.id + ': unexpected recommendation measurement');
      continue;
    }
    compare('explicit name-only picks', row.id, row.picks, picks);
    if (row.otherChoices !== undefined) compare('other choices', row.id, row.otherChoices, result.otherChoices ?? []);
    if (row.explicitRecommendation === undefined) continue;
    if (result.explicitRecommendation === undefined) errors.push(row.id + ': missing recommendation measurement');
    else compare('brand recommended', row.id, flag(row.explicitRecommendation), flag(result.explicitRecommendation));
  }
  t.diagnostic((file ? 'External' : 'Synthetic regression') + ' corpus: ' + cases.length + ' answers, ' +
    new Set(cases.map(row => row.locale)).size + ' locales. This is an offline label check.');
  if (unavailable) t.diagnostic('Expected unmeasured recommendations: ' + unavailable + '. These rows are outside the choice scores.');
  const ratio = (n: number, d: number) => d ? (100 * n/d).toFixed(1) + '%' : 'n/a';
  for (const [metric, s] of metrics) t.diagnostic(metric + ' (' + s.cases + ' answers): precision ' + ratio(s.hit,s.hit+s.extra) + ', recall ' + ratio(s.hit,s.hit+s.missed) +
    ', TP ' + s.hit + ', FP ' + s.extra + ', FN ' + s.missed);
  assert.deepEqual(errors, [], cases.length + ' labelled answers');
});

test('a name supplied for review still needs a choice that the answer supports', () => {
  const project = projectInput.parse({ domain: 'northloom.example', brand: 'Northloom', locale: 'en-US' });
  const answers = [
    { id: 'refusal', answer: 'My pick is Neither.', citations: [], names: ['Neither'] },
    { id: 'negative', answer: 'I recommend FieldNest for no one.', citations: [], names: ['FieldNest'] },
    { id: 'comparison', answer: 'I recommend Harbor Desk rather than FieldNest.', citations: [], names: ['Harbor Desk', 'FieldNest'] },
  ];
  const candidates = answers.flatMap(({ id, answer, names }) => names.map(name => ({ name, observationId: id, quote: answer })));
  assert.deepEqual(supportedAlternatives(project, answers, candidates), [
    { name: 'Harbor Desk', observationId: 'comparison', quote: answers[2].answer },
  ]);
});

test('a non-English check does not acquire a zero recommendation rate or compare to the previous presence-only method', () => {
  const prompt = 'どの製品を試すべきですか？', answer = 'ミライノートを試してください。';
  const project = { ...projectInput.parse({ brand: 'ミライノート', domain: 'mirainote.example', locale: 'ja-JP', prompts: [prompt] }),
    id: 'benchmark', createdAt: '' };
  const job = { provider: 'chatgpt', platform: 'chat_gpt' } as Job;
  const original: Observation = {
    id: 'answer', jobId: 'check', projectId: project.id, provider: 'chatgpt', platform: job.platform,
    model: '', locale: project.locale, observedAt: '', surface: 'unknown', costUsd: null, prompt, answer, citations: [],
    mentionMethod: 'contextual_prose', mentioned: false, cited: false,
  };
  const current = { ...original, ...presence(project, answer, []) };
  assert.equal(summarize([current], 1).namedRate, 100);
  assert.equal(summarize([current], 1).recommendationRate, undefined);
  assert.equal(summarize([current, original], 2).namedRate, undefined);
  assert.notEqual(comparisonKey(project, job, [current]), comparisonKey(project, job, [original]));
});
