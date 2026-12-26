import { test } from 'node:test';
import assert from 'node:assert/strict';
import { presence, summarize, comparisonKey } from '../server/analysis.js';
import type { Observation, Job, Project } from '../server/contracts.js';

const project = {brand:'Northloom', domain:'northloom.example', aliases:['LoomWorks'], locale:'en-US'} as Project;

test('common-word brands in a sourced comparison get a mention without a recommendation', () => {
  const site = { ...project, brand: 'Playwright', aliases: [], domain: 'playwright.dev' };
  const sources = ['https://playwright.dev/docs/', 'https://docs.cypress.io/'];
  const art = { ...site, brand: 'Art', domain: 'art.example' };
  assert.equal(presence(art, 'Art supports imagination.', ['https://art.example']).namedInAnswer, false);
  const comparison = 'Playwright and Cypress both have a test runner.';
  for (const text of [comparison, 'Cypress and Playwright both support retries.', 'Playwright supports retries.']) {
    const row = presence(site, text, sources);
    assert.equal(row.namedInAnswer, true, text);
    assert.equal(row.explicitRecommendation, false, text);
  }
  for (const urls of [sources.slice(1), sources.slice(0,1), [sources[0], 'https://cypress.io.other.org'],
    [sources[0], 'https://cypress.playwright.dev'], [sources[0], 'https://other.org/cypress.io']])
    assert.equal(presence(site, comparison, urls).namedInAnswer, false);
  assert.equal(presence(site, '[Playwright](https://other.org/) and Cypress both have a test runner.', sources).namedInAnswer, false);
  assert.equal(presence(site, 'The playwright and Cypress both have scripts.', sources).namedInAnswer, false);
  assert.equal(presence({...site, strictBrandMatching: true}, comparison, sources).namedInAnswer, false);
});

test('linking a comparison to its chosen competitor preserves the full pick without endorsing us', () => {
  const row = presence(project, 'I recommend [AlpineDesk over Northloom](https://alpinedesk.example/).', []);
  assert.equal(row.explicitRecommendation, false);
  assert.deepEqual(row.otherChoices, ['AlpineDesk']);
  const art = { ...project, brand: 'Art', domain: 'art.example', aliases: [] };
  const studio = presence(art, 'I recommend [Art Studio](https://artstudio.example/).', ['https://art.example']);
  assert.equal(studio.explicitRecommendation, false);
  assert.deepEqual(studio.otherChoices, ['Art Studio']);
});
test('separate visible names, direct choices and website citations', () => {
  const cases: [string, string[], boolean, boolean, boolean][] = [
    ['Read [the guide](https://northloom.example/).',['https://northloom.example'],false,false,true],
    ['Northloom offers a free trial.',[],true,false,false],
    ['I recommend **LoomWorks** for smaller teams.',[],true,true,false],
    ['I do not recommend Northloom.',[],true,false,false],
    ['I recommend AlpineDesk over Northloom.',[],true,false,false],
    ['I recommend Northloom because it is not expensive.',[],true,true,false],
    ['Would I recommend Northloom?',[],true,false,false],
    ['I recommend The Best.',[],false,false,false],
    ['I recommend Northloom.', ['https://northloom.example/'],true,true,true],
  ];
  for (const [answer,urls,named,chosen,cited] of cases) {
    const reading = presence(project,answer,urls);
    assert.deepEqual([reading.namedInAnswer,reading.explicitRecommendation,reading.cited],[named,chosen,cited],answer);
  }
  assert.equal(presence({...project,locale:'fr'},'Je recommande Northloom.',[]).explicitRecommendation,undefined);
});

test('a common name needs both an explicit choice and matching website evidence', () => {
  const site = { ...project, brand: 'Playwright', aliases: [], domain: 'playwright.dev' };
  const docs = ['https://playwright.dev/docs/intro'];
  const text = 'I recommend Playwright for testing your checkout.';
  for (const url of [docs[0], 'https://docs.playwright.dev/guide']) {
    const observation = presence(site, text, [url]);
    assert.equal(observation.namedInAnswer, true);
    assert.equal(observation.explicitRecommendation, true);
    assert.equal(observation.cited, true);
  }
  for (const [answer, links] of [
    ['Talk to a playwright about the script.', docs],
    ['I recommend a playwright for the workshop.', docs],
    ['I recommend Playwright?', docs],
    ['I recommend [Playwright](https://unrelated.example/) for the team.', docs],
    ['I recommend [Playwright for teams](https://other.org/).', docs],
    ['[I recommend Playwright](https://other.org/).', docs],
    [text, []], [text, ['https://playwright.dev.example.org/intro']],
    ['I would not recommend Playwright.', docs],
    ['> I recommend Playwright for testing your checkout.', docs],
  ] as const) {
    assert.equal(presence(site,answer,links.slice()).explicitRecommendation, false, answer);
  }
  assert.equal(presence({...site,brand:'playwright'},text,docs).explicitRecommendation, true);
  const conflict = 'Teams use Playwright. I recommend [Playwright](https://unrelated.example/) for staging.';
  assert.equal(presence(site, conflict, docs).namedInAnswer, true);
  assert.equal(presence(site, conflict, docs).explicitRecommendation, false);
  assert.equal(presence(site, conflict + ' ' + text, docs).explicitRecommendation, true);
  assert.equal(presence({...site, strictBrandMatching:true},text,docs).explicitRecommendation, false);
  assert.equal(presence({...site, domain:'example.org'},text,['https://example.org']).explicitRecommendation, false);
});

test('recommendations are counted once per answer and never backfilled across versions', () => {
  const answer = 'I recommend AlpineDesk. I recommend AlpineDesk for teams.';
  const row: Observation = {
    id:'answer',projectId:'project',jobId:'check',provider:'chatgpt',platform:'chat_gpt',
    model:'',locale:project.locale,observedAt:'2026-12-01T00:00:00Z',surface:'unknown',costUsd:null,
    answer,citations:[],prompt:'Which one?',...presence(project,answer,[]),
  };
  const legacy = {...row,namedInAnswer:undefined, explicitRecommendation:undefined,otherChoices:undefined};
  const metrics = summarize([row],2);
  assert.equal(metrics.recommendationRate,0);
  assert.equal(metrics.missing,1);
  assert.deepEqual(metrics.otherChoices,[{name:'AlpineDesk',answers:1}]);
  assert.equal(summarize([legacy,row],2).recommendationRate,undefined);
  assert.notEqual(comparisonKey(project,{} as Job,[row]), comparisonKey(project,{} as Job,[legacy]));
});
