import test from 'node:test';
import assert from 'node:assert/strict';
import type { PublicObservation } from '../server/public-results.js';
import type { HistoryPoint } from '../server/presentation.js';
import { runsNeedingAttention } from '../src/runs.js';
import type { Finding, Topic, Job } from '../server/contracts.js';
import { availableMeasures, groupAnswers, historyCsv, matching, peerRate, previousCheck } from '../src/visibility-model.js';
import { canDraft, findingGroups } from '../src/finding-groups.js';

test('older and mixed measurements never silently classify an unknown answer', () => {
  const legacy = { id:'a', mentioned:true, cited:true, prompt:'Who?' } as PublicObservation;
  const current = { ...legacy, id:'b', namedInAnswer:false, explicitRecommendation:false };
  assert.deepEqual(availableMeasures([legacy, current]), ['mentionRate','citationRate']);
  assert.deepEqual(availableMeasures([current]), ['namedRate','recommendationRate','citationRate']);
  assert.deepEqual(matching([current], 'namedRate'), []);
  assert.deepEqual(matching([current], 'citationRate'), [current]);
  const other = {...legacy, id:'c', prompt:'Another question?'};
  const {groups} = groupAnswers([legacy,current,other], [{status:'active',name:'Research',prompts:['Who?']}] as Topic[]);
  assert.deepEqual(groups.map(g => g.rows.map(a=>a.id)), [['a','b'], ['c']]);
});

test('an incomplete check is a gap in the report and cannot be the previous comparison', () => {
  const first: HistoryPoint = { jobId:'1', at:'2026-12-01T00:00:00Z', collected:4, requested:4, missing:0, namedRate:75, recommendationRate:50, citationRate:25, mentionRate:75, otherChoices:[{name:'Brand X', answers:1}] };
  const gap = {...first, jobId:'2', collected:3, missing:1};
  const current = {...first,jobId:'3'};
  assert.equal(previousCheck([first,gap,current],current.jobId),undefined);
  assert.equal(previousCheck([first,current],current.jobId),first);
  assert.equal(peerRate(first,'brand x'),25);
  assert.equal(peerRate(gap,'brand x'),null);
  assert.equal(peerRate({...first,recommendationRate:undefined},'brand x'),null);
  const csv = historyCsv([first,gap]).trim().split('\r\n');
  assert.equal(csv.length,3);
  assert.equal(csv[1], '2026-12-01T00:00:00.000Z,4,4,0,75.00,75.00,50.00,25.00');
  assert.equal(csv[2], '2026-12-01T00:00:00.000Z,4,3,1,,,,');
});

test('Console actions preserve lead question and cannot create a draft from a diagnosis or invalid target', () => {
  const change = {id:'common',lead:false,prompts:2};
  const item = { kind:'console', id:'a', jobId:'1', title:'Related', priority:'medium', remoteId:'action',remoteScanId:'check',targetUrl:'https://example.com',
    consoleEvidence:{ kind:'opportunity', action:'content_update', prompt:'How?', change } } as Finding;
  const lead = {...item,id:'b',title:'Start here',consoleEvidence:{ ...item.consoleEvidence!, change:{...change,lead:true} }};
  const groups = findingGroups([item,lead,{...item,jobId:'2'}]);
  assert.equal(groups.length,2);
  const pair = groups.find(g=>g.findings.length===2)!;
  assert.equal(pair.title,lead.title);
  assert.equal(pair.findings[0],lead);
  assert.ok(canDraft(item));
  assert.equal(canDraft({...item,targetUrl:''}),false);
  assert.equal(canDraft({...item,consoleEvidence:{...item.consoleEvidence!,kind:'diagnosis'}}),false);
  assert.equal(canDraft({...item,remoteId:undefined}),false);
  assert.ok(canDraft({...item,targetUrl:'',consoleEvidence:{...item.consoleEvidence!,action:'content_create'}}));
});

test('the dedicated suggestion controls retain approval and cancellation without duplicating setup in Overview', () => {
  const waiting = { id:'quote', kind:'discover', status:'paused', error:'approval' } as Job;
  const active = { ...waiting,id:'started', status:'running' as const };
  const audit = { ...active,id:'audit', kind:'audit' as const };
  const history = [waiting, active, audit, {...waiting,id:'old',status:'completed' as const}];
  assert.deepEqual(runsNeedingAttention(history), [audit]);
  assert.deepEqual(runsNeedingAttention(history, ['discover']), [waiting, active]);
});
