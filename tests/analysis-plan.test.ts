import assert from 'node:assert/strict';
import test from 'node:test';
import { checkPlan, orderedTasks, prepareTasks } from '../server/analysis-plan.js';

const base = { targetPageId: 'pricing', title: 'Explain pricing', description: 'Include monthly fees.',
  priority: 'medium' as const, evidenceIds: ['pricing', 'monthly'], steps: ['Show monthly fees.'],
  opportunity: { type: 'page_update', benefit: 'Buyers can compare plans.' } };
const annual = { ...base, description: 'Show yearly savings.', evidenceIds: ['pricing', 'annual'], steps: ['Show yearly savings.'] };
const seats = { ...base, title: 'Add team pricing', description: 'Show additional seat charges.' };
const reject = (reason: string): never => { throw new Error(reason); };

test('different work on the same page survives similar wording, identical headings and a common plan group', () => {
  const { candidates, additional } = prepareTasks([base, annual, seats,
    { ...base, opportunity: { ...base.opportunity, benefit: 'Buyers can spot regional fees.' } }]);
  assert.equal(candidates.length, 4);
  const groups = [{ primaryIndex: 2, indices: [0, 2] }, { primaryIndex: 1, indices: [1] }, { primaryIndex: 3, indices: [3] }];
  checkPlan(candidates, candidates.map((_, index) => ({ index })), groups, reject);
  const planned = orderedTasks(candidates, additional, groups);
  assert.deepEqual(planned.map(task => [task.title, task.planGroup]), [[seats.title, 2], [base.title, 2], [annual.title, 1], [base.title, 3]]);
  assert.equal(planned[2].description, annual.description);
  assert.deepEqual(planned[2].evidenceIds, annual.evidenceIds);
  assert.equal(planned[3].opportunity.benefit, 'Buyers can spot regional fees.');
});

test('resuming a stored plan preserves paid indices and retains tasks that older plans folded into a heading', () => {
  const { candidates, additional } = prepareTasks([base, annual, seats], 2);
  assert.deepEqual(candidates, [base, seats]);
  const groups = [{ primaryIndex: 1, indices: [0, 1] }];
  checkPlan(candidates, [{ index: 0 }, { index: 1 }], groups, reject);
  const planned = orderedTasks(candidates, additional, groups);
  assert.deepEqual(planned.map(task => task.description), [seats.description, base.description, annual.description]);
  assert.deepEqual(planned.map(task => task.planGroup), [1, 1, 2]);
});

test('action grouping rejects omissions, duplicates, invalid leads and incompatible tasks', () => {
  const tasks = [base, annual, { ...seats, opportunity: { ...seats.opportunity, type: 'new_content' } }];
  const batch = [{ index: 0 }, { index: 1 }];
  const plan = (indices: number[], primaryIndex = 0) => [{ primaryIndex, indices }];
  assert.throws(() => checkPlan(tasks, batch, plan([0]), reject), /omitted/);
  assert.throws(() => checkPlan(tasks, batch, plan([0, 1, 0]), reject), /repeated/);
  assert.throws(() => checkPlan(tasks, batch, plan([0, 1], 2), reject), /primary/);
  assert.throws(() => checkPlan(tasks, batch, plan([0, 2]), reject), /different kinds/);
});
