import test from 'node:test';
import assert from 'node:assert/strict';
import type { Topic } from '../server/contracts';
import { promptPatch } from '../src/prompt-edit.js';

const initial = [
  { id: 'a', text: 'What fits?', selected: true },
  { id: 'b', text: 'What lasts?', selected: true },
];

test('renaming a question updates every containing topic without moving deleted rows into new topics', () => {
  const topics = [
    { id: '1', prompts: ['What fits?', 'What lasts?'] },
    { id: '2', prompts: ['What fits?'] },
    { id: '3', prompts: ['What lasts?'] },
  ] as Topic[];
  const patch = promptPatch(initial, [
    { id: 'c', text: 'New prompt', selected: true },
    { ...initial[0], text: ' What fits an infant? ' },
    { ...initial[1], selected: false },
  ], topics);
  assert.deepEqual(patch.prompts, ['New prompt', 'What fits an infant?']);
  assert.deepEqual(patch.topics?.map(topic => topic.prompts), [['What fits an infant?'], ['What fits an infant?'], []]);
  assert.deepEqual(topics[0].prompts, ['What fits?', 'What lasts?']);
});

test('blank, short and overlong selected prompts are rejected instead of dropping them', () => {
  for (const text of ['', 'ab', 'a'.repeat(501)]) assert.throws(() => promptPatch(initial, [{ ...initial[0], text }], []));
  assert.deepEqual(promptPatch(initial, [...initial, { id: 'c', text: '', selected: false }], []), { prompts: ['What fits?', 'What lasts?'] });
});

test('duplicate question edits cannot silently combine topic memberships', () => {
  const rows = [initial[0], { ...initial[1], text: ' What fits? ' }];
  assert.throws(() => promptPatch(initial, rows, []), /Questions 1 and 2 match/);
  const swap = [{ ...initial[0], text: initial[1].text }, { ...initial[1], text: initial[0].text }];
  const topics = [{ prompts: ['What fits?'] }, { prompts: ['What lasts?'] }] as Topic[];
  assert.deepEqual(promptPatch(initial, swap, topics).topics?.map(topic => topic.prompts), [['What lasts?'], ['What fits?']]);
});

test('reusing a deleted question’s wording does not inherit the deleted topic membership', () => {
  const topics = [{ prompts: ['What fits?'] }, { prompts: ['What lasts?'] }] as Topic[];
  const reused = { ...initial[0], text: initial[1].text };
  assert.deepEqual(promptPatch(initial, [reused], topics).topics?.map(topic => topic.prompts), [['What lasts?'], []]);
  const added = { ...initial[1], id: 'new' };
  assert.deepEqual(promptPatch(initial, [initial[0], added], topics).topics?.map(topic => topic.prompts), [['What fits?'], []]);
});
