import test from 'node:test';
import assert from 'node:assert/strict';
import type { Job, DiscoveredWebsite, Observation } from '../server/contracts.js';
import { confirmedWebsites } from '../server/discovery.js';
import { checkWebsiteClassifications, classifiedWebsite } from '../src/website-category.js';

test('website types use only completed review from the selected check, with exact host boundaries', () => {
  const original = { domain: 'example.com', category: 'organization' } as DiscoveredWebsite;
  const reviewed = { ...original, category: 'publisher' } as DiscoveredWebsite;
  const jobs = [
    { id: 'unrelated', kind: 'competitors', measurementJobId: 'other', status: 'completed', result: { references: [original] } },
    { id: 'pending', kind: 'competitors', measurementJobId: 'check', status: 'running', result: { references: [original] } },
    { id: 'review', kind: 'competitors', measurementJobId: 'check', status: 'completed', result: { references: [reviewed] } },
    { id: 'check', kind: 'measure', status: 'completed', result: { competitors: [original] } },
  ] as Job[];
  assert.deepEqual(checkWebsiteClassifications(jobs, 'check'), [reviewed]);
  assert.deepEqual(checkWebsiteClassifications(jobs.filter(job => job.id !== 'review'), 'check'), [original]);
  assert.deepEqual(checkWebsiteClassifications(jobs, 'missing'), []);
  assert.deepEqual(checkWebsiteClassifications(jobs), []);
  assert.equal(classifiedWebsite([reviewed], 'https://www.example.com/article'), reviewed);
  assert.equal(classifiedWebsite([reviewed], 'https://other.example.com/article'), undefined);
  assert.equal(classifiedWebsite([reviewed], 'https://example.com.attacker.test/'), undefined);
});

test('two sellers on a single directory never become one recommended website', () => {
  const first = 'Cedarworks sells meeting room software.';
  const second = 'Birchboard sells scheduling software.';
  const rows = [
    { id: 'a', answer: first, citations: [{ url: 'https://directory.example/cedarworks' }] },
    { id: 'b', answer: second, citations: [{ url: 'https://directory.example/birchboard' }] },
  ] as Observation[];
  const cedar = { ...business, domain: 'directory.example', role: 'reference' as const };
  const birch = { ...business, domain: 'directory.example', name: 'Birchboard', observationIds: ['b'],
    category: 'product' as const, categoryEvidence: { observationId: 'b', source: 'answer' as const, quote: second } };
  assert.deepEqual(confirmedWebsites(project, rows, [cedar, birch, cedar]), []);
  assert.deepEqual(confirmedWebsites(project, rows, [birch, cedar]), []);
  assert.deepEqual(confirmedWebsites(project, rows, [cedar, { ...birch, observationIds: ['a'] }]), [cedar]);
  assert.equal(confirmedWebsites(project, rows, [cedar, { ...cedar, name: 'CEDARWORKS' }]).length, 1);
});

const project = { domain: 'example.com' };
const business = { name: 'Cedarworks', domain: 'cedar.example', role: 'competitor' as const, observationIds: ['a'] };

test('a site category needs visible evidence about that site, even when other sites appear in the same answer', () => {
  const quote = 'Cedarworks makes scheduling software.';
  const community = 'Birchboard hosts member discussions.';
  const classify = (answer: string, passage: string) => confirmedWebsites(project, [
    { id: 'a', answer, citations: [{ url: 'https://www.cedar.example/' }, { url: 'https://birch.example/' }] } as Observation,
  ], [{ ...business, category: 'product', categoryEvidence: { source: 'answer', observationId: 'a', quote: passage } }])[0];
  assert.equal(classify(quote + ' ' + community, quote).category, 'product');
  for (const invalid of [
    classify(quote + ' ' + community, community),
    classify('Try Cedarworks. `' + quote + '`', quote),
    classify('Try Cedarworks.', 'Cedarworks'),
  ]) {
    assert.equal(invalid.role, 'competitor');
    assert.equal(invalid.category, undefined);
    assert.equal(invalid.categoryEvidence, undefined);
  }
});

test('a hosted community cannot classify its parent or make the parent a competitor', () => {
  const url = 'https://forum.cedar.example/', title = 'Birchboard community';
  const observations = [
    { id: 'a', answer: 'Cedarworks publishes the guide.', citations: [{ url: 'https://cedar.example/' }] },
    { id: 'b', answer: 'Try Birchboard or Cedarworks.', citations: [{ url, title }] },
  ] as Observation[];
  const parent = { ...business, role: 'reference' as const };
  const forum = { name: 'Birchboard', domain: 'forum.cedar.example', role: 'competitor' as const, observationIds: ['b'],
    category: 'community' as const, categoryEvidence: { source: 'citation' as const, observationId: 'b', quote: title, url } };
  assert.deepEqual(confirmedWebsites(project, observations, [parent, forum]).map(s => [s.domain, s.role, s.category]), [
    ['cedar.example', 'reference', undefined], ['forum.cedar.example', 'competitor', 'community'],
  ]);
  assert.deepEqual(confirmedWebsites(project, observations, [{ ...forum, domain: 'cedar.example', name: 'Cedarworks' }]), []);
  const merged = confirmedWebsites(project, observations, [parent, { ...forum, name: 'Cedarworks', role: 'reference' }]);
  assert.equal(merged.length, 1);
  assert.deepEqual(merged[0].observationIds, ['a', 'b']);
  assert.equal(merged[0].category, undefined);
});
