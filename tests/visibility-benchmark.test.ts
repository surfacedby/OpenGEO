import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { comparisonKey, presence, summarize } from '../server/analysis.js';
import { explicitPicks, supportedAlternatives } from '../server/named-alternatives.js';
import { type Job, type Observation, projectInput, providers } from '../server/contracts.js';
import corpus from './fixtures/visibility-benchmark.json';

const text = z.string().trim().min(1);
const labels = z.object({ id: text, mentioned: z.boolean(), cited: z.boolean(), picks: z.array(text) }).strict();
const attribution = z.object({
  namedInAnswer: z.boolean(), ambiguousName: z.boolean(), explicitRecommendation: z.boolean().nullable(), otherChoices: z.array(text),
});
const sample = labels.extend({
  answer: z.string().refine(value => !!value.trim()), urls: z.array(z.string().url()).default([]),
  brand: text.default('Northloom'), domain: text.default('northloom.example'), aliases: z.array(text).default([]),
  locale: text.default('en-US'), strictBrandMatching: z.boolean().optional(), provider: z.enum(providers).optional(),
});
const external = z.array(sample.extend(attribution.partial().shape)).min(1);
type Cases = z.infer<typeof external>;
type Predictions = z.infer<typeof labels>[];
type Metric = { cases: number; hit: number; extra: number; missed: number };

function score(cases: Cases, predictions?: Predictions) {
  assert.ok(cases.length, 'No labelled answers');
  assert.equal(new Set(cases.map(item => item.id)).size, cases.length, 'Duplicate answer ID');
  const blind = new Map(predictions?.map(item => [item.id, item]));
  if (predictions) assert.deepEqual(predictions.map(item => item.id).sort(), cases.map(item => item.id).sort(), 'Include every labelled ID exactly once');
  const metrics = new Map<string, Metric>();
  const errors: string[] = [];
  function compare(metric: string, row: Cases[number], expected: string[], actual: string[]) {
    const names = row.provider ? [metric, row.provider + ' / ' + row.locale + ' / ' + metric] : [metric];
    const expectedValues = new Set(expected), actualValues = new Set(actual);
    let hit = 0, extra = 0, missed = 0;
    for (const value of new Set([...expectedValues, ...actualValues])) {
      if (actualValues.has(value) && expectedValues.has(value)) hit++;
      else if (actualValues.has(value)) { extra++; errors.push(row.id + ': unexpected ' + metric + ' ' + value); }
      else { missed++; errors.push(row.id + ': missed ' + metric + ' ' + value); }
    }
    for (const name of names) {
      const total = metrics.get(name) ?? { cases: 0, hit: 0, extra: 0, missed: 0 };
      metrics.set(name, { cases: total.cases + 1, hit: total.hit + hit, extra: total.extra + extra, missed: total.missed + missed });
    }
  }
  const flag = (value: boolean) => value ? ['yes'] : [];
  let unavailable = 0;
  for (const row of cases) {
    const project = { ...projectInput.parse({ domain: row.domain, brand: row.brand, aliases: row.aliases,
      locale: row.locale, strictBrandMatching: row.strictBrandMatching }), id: 'benchmark', createdAt: '' };
    // Independent predictions are a second series, never a substitute for exercising the reader.
    const prediction = blind.get(row.id);
    const result = presence(project, row.answer, row.urls);
    for (const metric of ['mentioned', 'cited'] as const) {
      compare(metric, row, flag(row[metric]), flag(result[metric]));
      if (prediction) compare('reviewed ' + metric, row, flag(row[metric]), flag(prediction[metric]));
    }
    const picks = explicitPicks(project, { ...row, citations: row.urls.map(url => ({ url })) }).map(item => item.name);
    if (row.namedInAnswer !== undefined) compare('named in prose', row, flag(row.namedInAnswer), flag(result.namedInAnswer));
    if (row.ambiguousName !== undefined) compare('ambiguous name', row, flag(row.ambiguousName), flag(result.ambiguousName === true));
    // An unsupported language must not be reported as a true negative, even for older private labels.
    if (row.explicitRecommendation === null || (row.explicitRecommendation === undefined && result.explicitRecommendation === undefined)) {
      unavailable++;
      if (row.picks.length || row.otherChoices?.length || prediction?.picks.length) errors.push(row.id + ': cannot label picks as unmeasured and present');
      if (result.explicitRecommendation !== undefined || result.otherChoices !== undefined || picks.length)
        errors.push(row.id + ': unexpected recommendation measurement');
      continue;
    }
    compare('explicit name-only picks', row, row.picks, picks);
    if (prediction) compare('reviewed name-only picks', row, row.picks, prediction.picks);
    if (row.otherChoices !== undefined) compare('other choices', row, row.otherChoices, result.otherChoices ?? []);
    if (row.explicitRecommendation === undefined) continue;
    if (result.explicitRecommendation === undefined) errors.push(row.id + ': missing recommendation measurement');
    else compare('brand recommended', row, flag(row.explicitRecommendation), flag(result.explicitRecommendation));
  }
  return { metrics, errors, unavailable };
}

function benchmark(t: TestContext, source: string, cases: Cases, predictions?: Predictions) {
  const { metrics, errors, unavailable } = score(cases, predictions);
  const locales = new Set(cases.map(row => row.locale)).size;
  t.diagnostic(source + ' corpus: ' + cases.length + ' answers, ' +
    locales + (locales === 1 ? ' locale' : ' locales') + '. This is an offline label check.');
  if (unavailable) t.diagnostic('Expected unmeasured recommendations: ' + unavailable + '. These rows are outside the choice scores.');
  const ratio = (n: number, d: number) => d ? (100 * n/d).toFixed(1) + '%' : 'n/a';
  for (const [metric, s] of metrics) t.diagnostic(metric + ' (' + s.cases + ' answers): precision ' + ratio(s.hit,s.hit+s.extra) + ', recall ' + ratio(s.hit,s.hit+s.missed) +
    ', TP ' + s.hit + ', FP ' + s.extra + ', FN ' + s.missed);
  assert.deepEqual(errors, [], cases.length + ' labelled answers');
}

const file = process.env.OPENGEO_BENCHMARK_FILE;
function readPredictions() {
  const path = process.env.OPENGEO_BENCHMARK_PREDICTIONS;
  if (path === undefined) return;
  return z.array(labels).min(1).parse(JSON.parse(readFileSync(path, 'utf8')));
}

test('labelled answer benchmark reports misses and false positives per metric', t => {
  const cases = z.array(sample.extend(attribution.shape)).min(1).parse(corpus);
  benchmark(t, 'Synthetic regression', cases, file === undefined ? readPredictions() : undefined);
});
if (file !== undefined) test('independent answers are scored separately from the bundled examples', t => {
  benchmark(t, 'External', external.parse(JSON.parse(readFileSync(file, 'utf8'))), readPredictions());
});

test('the benchmark cannot replace measured results with matching reviewer predictions', () => {
  const review = { id: 'only', mentioned: false, cited: false, picks: [] };
  const row = { ...review, provider: 'chatgpt', brand: 'OtherDesk', answer: 'I recommend OtherDesk for this.', explicitRecommendation: false };
  const cases = external.parse([row]);
  const result = score(cases, [review]);
  assert.deepEqual(result.errors, ['only: unexpected mentioned yes', 'only: unexpected brand recommended yes']);
  assert.equal(result.metrics.get('chatgpt / en-US / brand recommended')?.extra, 1);
  assert.equal(result.metrics.get('reviewed mentioned')?.extra, 0);
  assert.throws(() => score(cases, [review, review]), /every labelled ID/);
  assert.throws(() => score(cases, []), /every labelled ID/);
  assert.throws(() => score([...cases, ...cases]), /Duplicate answer ID/);
  for (const invalid of [[], [{ ...row, id: ' ' }], [{ ...row, answer: ' ' }], [{ ...row, picks: [' '] }], [{ ...row, nameInAnswer: false }]])
    assert.equal(external.safeParse(invalid).success, false);
  const unsupported = score(external.parse([{ ...review, locale: 'fr-FR', answer: 'Rien.', explicitRecommendation: null }]), [review]);
  assert.equal(unsupported.unavailable, 1);
  assert.ok(!unsupported.metrics.has('reviewed name-only picks'));
  assert.deepEqual(unsupported.errors, []);
  assert.deepEqual(score(external.parse([{ ...review, brand: 'OtherDesk', answer: 'I recommend LoomWorks.' }])).errors,
    ['only: unexpected explicit name-only picks LoomWorks']);
});

test('a name supplied for review still needs a choice that the answer supports', () => {
  const project = projectInput.parse({ domain: 'northloom.example', brand: 'Northloom', locale: 'en-US' });
  const answers = [
    { id: 'refusal', answer: 'My pick is Neither.', citations: [], names: ['Neither'] },
    { id: 'negative', answer: 'I recommend FieldNest for no one.', citations: [], names: ['FieldNest'] },
    { id: 'over', answer: 'I recommend Harbor Desk over FieldNest.', citations: [], names: ['Harbor Desk', 'FieldNest'] },
    { id: 'rejected', answer: 'I would never pick Harbor Desk for that job.', citations: [], names: ['Harbor Desk'] },
    { id: 'comparison', answer: 'I recommend Harbor Desk rather than FieldNest.', citations: [], names: ['Harbor Desk', 'FieldNest'] },
    { id: 'trial', answer: 'I would not start with a trial of Harbor Desk.', citations: [], names: ['Harbor Desk'] },
    { id: 'fr', answer: 'Je déconseille Harbor Desk.', citations: [], names: ['Harbor Desk'] },
    { id: 'es', answer: 'No te recomiendo Harbor Desk para gestionar ventas.', citations: [], names: ['Harbor Desk'] },
  ];
  const candidates = answers.flatMap(({ id, answer, names }) => names.map(name => ({ name, observationId: id, quote: answer })));
  assert.deepEqual(supportedAlternatives(project, answers, candidates), [
    { name: 'Harbor Desk', observationId: 'over', quote: answers[2].answer },
    { name: 'Harbor Desk', observationId: 'comparison', quote: answers[4].answer },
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
