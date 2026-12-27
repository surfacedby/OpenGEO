import test from 'node:test';
import assert from 'node:assert/strict';
import { questionsToReview } from '../src/report-insights.js';

const prompt = 'Where should we book a room?';
const alternative = { id: 'first', prompt, explicitRecommendation: false, otherChoices: ['North'] };

test('report drilldown excludes shared recommendations and no-choice answers but counts both in coverage', () => {
  const rows = questionsToReview([
    alternative,
    { ...alternative, id: 'shared', explicitRecommendation: true, otherChoices: ['South'] },
    { id: 'neutral', prompt, explicitRecommendation: false },
    { ...alternative, id: 'second', otherChoices: ['NORTH', 'West'] },
  ]);
  assert.deepEqual(rows, [{prompt, total: 4, ids: ['first', 'second'], names: ['North', 'West']}]);
});

test('unconfirmed names and blank picks never count as another brand winning', () => {
  assert.deepEqual(questionsToReview([{...alternative, ambiguousName: true}, {...alternative, otherChoices: [' ']}]), []);
});

test('report review ranks by answers with other choices, regardless of how many names each contains', () => {
  const other = 'Which hotel has family rooms?';
  const rows = questionsToReview([
    { ...alternative, otherChoices: ['North', 'South', 'East'] },
    { ...alternative, prompt: other, id: 'two' },
    { ...alternative, prompt: other, id: 'three' },
  ]);
  assert.deepEqual(rows.map(row => [row.prompt, row.ids]), [[other, ['two', 'three']], [prompt, ['first']]]);
});

test('unclassified, empty and no-alternative checks do not claim someone else won', () => {
  assert.deepEqual(questionsToReview([alternative, { id: 'old', prompt }]), []);
  assert.deepEqual(questionsToReview([]), []);
  assert.deepEqual(questionsToReview([{ ...alternative, explicitRecommendation: true }]), []);
});
