import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { analysisState, projectFindings } from '../server/console-report.js';
import { managedJob, matchesApproval, validateManagedResult } from '../server/console-receipt.js';
import { editPlan, matchesEditTarget } from '../server/page-edits.js';
import { contentTask } from '../server/contracts.js';
import { Vault } from '../server/vault.js';

test('a managed receipt must balance and identify the approved work even if another job costs the same', () => {
  const approved = { request_key: randomUUID(), estimate_id: randomUUID(), domain_id: randomUUID(), operation: 'content' };
  const receipt = { status: 'completed', charged_credits: 2, refunded_credits: 1 };
  const paid = managedJob.parse({ ...approved, id: randomUUID(), status: 'completed', cancel_requested: false,
    estimated_credits: 3, approved_credits: 3, receipt });
  validateManagedResult(paid, paid);
  for (const change of [{ request_key: randomUUID() }, { estimate_id: randomUUID() }, { domain_id: randomUUID() }, { operation: 'questions' }]) {
    assert.equal(matchesApproval(approved, { ...paid, ...change }), false);
    assert.throws(() => validateManagedResult(paid, { ...paid, ...change }), /final charge/);
  }
  assert.throws(() => validateManagedResult(paid, { ...paid, receipt: { ...paid.receipt!, charged_credits: 1, refunded_credits: 2 } }), /final charge/);
  for (const invalid of [{...receipt, charged_credits: 3}, {...receipt, refunded_credits: 0}, {...receipt, status: 'cancelled'}])
    assert.equal(managedJob.safeParse({ ...paid, receipt: invalid }).success, false);
});

test('report state belongs to one completed check, regardless of its preview', () => {
  const scanId = randomUUID();
  const analysis = { scan_id: scanId, measurement_status: 'completed', analysis_status: 'available' };
  for (const status of ['available', 'unavailable', 'pending'])
    assert.equal(analysisState({ analysis: { ...analysis, analysis_status: status }, opportunities: [] }, scanId), status);
  for (const report of [undefined, {}, analysis, { analysis: { ...analysis, measurement_status: 'running' } },
    { analysis: { ...analysis, scan_id: randomUUID() } }, { analysis: { ...analysis, analysis_status: null } }])
    assert.throws(() => analysisState(report, scanId), /answers are saved/);
});

test('one change retains both its supporting and lead prompts without fabricating evidence or a target', () => {
  const job = { id: randomUUID(), projectId: randomUUID() };
  const answerId = randomUUID(), scanId = randomUUID();
  const row = { id: randomUUID(), scan_id: scanId, evidence_as_of: '2026-01-15T16:30:00Z', evidence_period: null, scope: 'prompt',
    type: null, failure_mode: null, title: null, description: null, priority: 'high', country: 'CA', prompt: 'What does a plan cost?',
    target_url: null, action_type: 'content_create', recommendation_eligible: true, competitors: [], steps: ['Compare both plans.'],
    evidence: [{ observation_id: 'confirmed' }, { observation_id: 'confirmed' }, { observation_id: 'unavailable' }],
    change: { id: 'one-change', lead: true, prompts: 2 } };
  const parse = (rows: unknown[]) => projectFindings(job, scanId, 'opportunity', rows, new Map([['confirmed', answerId]]));
  const support = { ...row, id: randomUUID(), prompt: 'Can I try it first?', change: { ...row.change, lead: false } };
  const findings = parse([support, row, { ...row, id: randomUUID(), recommendation_eligible: false }]);
  assert.equal(findings.length, 2);
  for (const [index, original] of [support, row].entries()) {
    const finding = findings[index];
    assert.equal(finding.title, original.prompt);
    assert.equal(finding.targetUrl, '');
    assert.deepEqual(finding.evidenceIds, [answerId]);
    assert.deepEqual(finding.consoleEvidence, { kind: 'opportunity', action: 'content_create', prompt: original.prompt,
      change: original.change, unresolvedAnswers: 1 });
  }
  for (const rows of [[row, row], [{ ...row, scan_id: randomUUID() }], [{ ...row, evidence: null }], [{ ...row, target_url: 'file:///private' }]])
    assert.throws(() => parse(rows), /incomplete, duplicate or unrelated/);
});

test('a page plan cannot switch targets, represent an article or include duplicate edits', () => {
  const proposal = { id: 'one', placement: 'flag', kind_label: 'Verify', anchor_heading: 'Plans', current_text: '',
    proposed_text: '', what: 'Verify the price', reason: 'Two prices appear.', risk: 'safe', risk_note: null, evidence: [] };
  const plan = editPlan.parse({ page_url: 'https://example.com/plans?region=us', page_title: 'Plans', review_state: 'current',
    search: { state: 'disconnected', data_through: null, connected: false, ranks: false, queries: [], ranking_queries: [] },
    changes: [proposal], declined: [], provider_debug: 'private-fixture' });
  assert.ok(!('provider_debug' in plan));
  const finding = { findingId: randomUUID(), recommendation: { title: 'Plans', description: 'Compare', steps: [] } };
  const task = contentTask.parse({ ...finding, mode: 'page_update', targetUrl: plan.page_url + '&utm_source=search' });
  assert.equal(matchesEditTarget(task, plan), true);
  assert.equal(matchesEditTarget(task, { ...plan, page_url: 'https://example.com/plans?region=ca' }), false);
  assert.equal(matchesEditTarget(contentTask.parse({ ...finding, mode: 'article' }), plan), false);
  assert.equal(editPlan.safeParse({ ...plan, changes: [proposal, proposal] }).success, false);
  assert.equal(editPlan.safeParse({ ...plan, changes: [], review_state: 'unavailable' }).success, true);
});

test('a connection reference survives reload and token refresh, and changes on account replacement', () => {
  const directory = mkdtempSync(join(tmpdir(), 'opengeo-connections-'));
  const protector = { encrypt: (s: string) => Buffer.from(s), decrypt: (bytes: Buffer) => bytes.toString() };
  try {
    const vault = new Vault(directory, protector);
    vault.set('console', { key: 'synthetic-console-key' });
    const id = vault.connectionId('console');
    assert.ok(id && !id.includes('synthetic'));
    const reopened = new Vault(directory, protector);
    reopened.set('console', { key: 'synthetic-console-key' });
    assert.equal(reopened.connectionId('console'), id);
    reopened.set('console', { key: 'replacement' });
    assert.notEqual(reopened.connectionId('console'), id);
    reopened.remove('console');
    assert.equal(reopened.connectionId('console'), undefined);
    reopened.set('chatgpt', { active: 'first', profiles: [{ id: 'first', access_token: 'old', scopes: ['chatgpt.tokens.use.direct'] }] });
    reopened.set('chatgpt', { active: 'first', profiles: [{ id: 'first', access_token: 'new', scopes: ['chatgpt.tokens.use.direct'] }] });
    assert.equal(reopened.connectionId('chatgpt'), 'first');
    reopened.set('chatgpt', { active: 'second', profiles: [{ id: 'second', access_token: 'new', scopes: ['chatgpt.tokens.use.direct'] }] });
    assert.equal(reopened.connectionId('chatgpt'), 'second');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
