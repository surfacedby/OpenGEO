import assert from 'node:assert/strict';
import test from 'node:test';
import { summarize } from '../server/analysis.js';
import { historyPoint } from '../server/presentation.js';
import { checks, presentation } from '../website/scenario.js';
import { displayPlatformKey, platformName } from '../server/platforms.js';

test('demo trends reconcile to the same metrics as a complete workspace check', () => {
  assert.equal(checks.length, 16);
  for (const {point,rows} of checks) {
    assert.equal(new Set(rows.map(r => r.prompt)).size, 20);
    assert.equal(new Set(rows.map(r => r.platform)).size, 9);
    assert.equal(new Set(rows.map(r => JSON.stringify([r.platform,r.prompt]))).size, 180);
    const metrics = summarize(rows.map(row => ({...row, model:'illustration', surface:'unknown'})),180);
    const expected = historyPoint(point.jobId,point.at,metrics);
    for (const key of ['namedRate','recommendationRate','citationRate','mentionRate'] as const) {
      assert.ok(Math.abs(point[key]! - expected[key]!) < 1e-10);
    }
    assert.deepEqual(point.otherChoices,expected.otherChoices);
  }
  assert.ok(presentation.domains.every(row => row.answers === new Set(row.observationIds).size));
});
test('different Google results and emerging platforms stay separate', () => {
  assert.equal(displayPlatformKey('google_ai_mode'), 'ai_mode');
  assert.notEqual(displayPlatformKey('google_ai_overview'), 'ai_mode');
  assert.equal(platformName('meta_ai'), 'Meta AI');
  assert.equal(platformName('deepseek'), 'DeepSeek');
  assert.equal(platformName('grok'), 'Grok');
  assert.equal(platformName('future_engine'), 'Future Engine');
});
