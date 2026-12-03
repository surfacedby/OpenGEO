import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { presence } from '../server/analysis.js';
import { explicitPicks } from '../server/named-alternatives.js';
import { projectInput } from '../server/contracts.js';
import corpus from './fixtures/visibility-benchmark.json';

test('labelled answer benchmark reports misses and false positives per metric', t => {
  const input = process.env.OPENGEO_BENCHMARK_FILE ? JSON.parse(readFileSync(process.env.OPENGEO_BENCHMARK_FILE, 'utf8')) : corpus;
  const cases = z.array(z.object({ id: z.string().min(1), answer: z.string(), urls: z.array(z.string().url()).default([]),
    brand: z.string().default('Northloom'), domain: z.string().default('northloom.example'), aliases: z.array(z.string()).default(['LoomWorks']),
    locale: z.string().default('en-US'), mentioned: z.boolean(), cited: z.boolean(), picks: z.array(z.string()) })).min(1).parse(input);
  assert.equal(new Set(cases.map(item => item.id)).size, cases.length, 'Duplicate answer ID');
  // Score a blind review against the same labels without exposing them to the reviewer.
  const predictionFile = process.env.OPENGEO_BENCHMARK_PREDICTIONS;
  const predictions = predictionFile ? z.array(z.object({ id: z.string(), mentioned: z.boolean(), cited: z.boolean(), picks: z.array(z.string()) }).strict())
    .parse(JSON.parse(readFileSync(predictionFile, 'utf8'))) : null;
  const blind = new Map(predictions?.map(item => [item.id, item]));
  if (predictions) assert.deepEqual(predictions.map(item => item.id).sort(), cases.map(item => item.id).sort(), 'Include every labelled ID exactly once');
  const metrics = new Map<string, { hit: number; extra: number; missed: number }>();
  const errors: string[] = [];
  function compare(metric: string, id: string, expected: string[], actual: string[]) {
    const score = metrics.get(metric) ?? { hit: 0, extra: 0, missed: 0 };
    for (const value of new Set([...expected, ...actual])) {
      if (actual.includes(value) && expected.includes(value)) score.hit++;
      else { if (actual.includes(value)) score.extra++; else score.missed++; errors.push(id + ': ' + metric + ' ' + value); }
    }
    metrics.set(metric, score);
  }
  for (const row of cases) {
    const project = { ...projectInput.parse({ domain: row.domain, brand: row.brand, aliases: row.aliases, locale: row.locale }), id: 'benchmark', createdAt: '' };
    const prediction = blind.get(row.id);
    const result = prediction ?? presence(project, row.answer, row.urls);
    for (const metric of ['mentioned', 'cited'] as const) compare(metric, row.id, row[metric] ? ['yes'] : [], result[metric] ? ['yes'] : []);
    compare(prediction ? 'reviewed name-only picks' : 'explicit name-only picks', row.id, row.picks,
      prediction?.picks ?? explicitPicks(project, { ...row, citations: row.urls.map(url => ({ url })) }).map(item => item.name));
  }
  const ratio = (n: number, d: number) => d ? (100 * n/d).toFixed(1) + '%' : 'n/a';
  for (const [metric, s] of metrics) t.diagnostic(metric + ': precision ' + ratio(s.hit,s.hit+s.extra) + ', recall ' + ratio(s.hit,s.hit+s.missed) +
    ', TP ' + s.hit + ', FP ' + s.extra + ', FN ' + s.missed);
  assert.deepEqual(errors, [], cases.length + ' labelled answers');
});
