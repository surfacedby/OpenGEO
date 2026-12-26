import test from "node:test";
import assert from "node:assert/strict";
import {
  recheckComparison,
  competitorEvidence,
  comparisonKey,
  presence,
} from "../server/analysis.js";
import type { Job, Project, Observation } from "../server/contracts.js";
test('local brand mentions use the visible label and actual host of an address', () => {
  const project = { brand: 'Lumen', aliases: ['Bright Labs'], domain: 'lumen.example' } as Project;
  for (const text of ['Read [the guide](https://lumen.example/).', 'Try https://other.example/items/Lumen.',
    'Use willow-lumen.example or lumen.example.other.example.', 'Look up other.example/?brand=Bright%20Labs.'])
    assert.equal(presence(project, text, []).mentioned, false, text);
  for (const text of ['Try [Bright Labs](https://other.example/).', 'Read docs.lumen.example/help.',
    'Teams use **Lumen**.']) assert.equal(presence(project, text, []).mentioned, true, text);
  assert.equal(presence(project, 'Read the guide.', ['https://lumen.example/guide']).cited, true);
  const row = { prompt: 'Who offers this?', provider: 'chatgpt', platform: 'chat_gpt', locale: 'en', model: 'model' } as Observation;
  const job = { provider: row.provider, platform: row.platform } as Job;
  assert.notEqual(comparisonKey(project, job, [row]), comparisonKey(project, job, [{ ...row, mentionMethod: 'visible_prose' }]));
});

test('missing requests remain in the matching series without borrowing incompatible evidence', () => {
  const project = {domain:'example.com',brand:'Example',locale:'en-US',aliases:[],prompts:['First?', 'First?', 'Second?']} as unknown as Project;
  const job = {kind:'measure',provider:'chatgpt',platform:'chat_gpt'} as Job;
  const rows = project.prompts.map(prompt => ({prompt,provider:job.provider,platform:job.platform,
    locale:project.locale,model:'a',webSearchConfirmed:true,mentionMethod:'contextual_prose',namedInAnswer:true,explicitRecommendation:false})) as Observation[];
  const key = (input:Observation[]) => comparisonKey(project,job,input);
  assert.equal(key(rows),key([rows[0],rows[2]]));
  assert.equal(key(rows),key([rows[0]]));
  assert.notEqual(key(rows),key([rows[2],rows[2]]));
  assert.notEqual(key(rows),key([{...rows[0],prompt:'Other?'}]));
  assert.notEqual(key(rows),key([{...rows[0],model:'b'}]));
  assert.notEqual(key(rows),key([rows[0],{...rows[1],explicitRecommendation:undefined}]));
});
test('common names need an identified business, visible own link, distinctive alias or citation', () => {
  const project = { brand: 'Art', domain: 'art.example', aliases: ['Artivelo'] } as Project;
  for (const answer of ['We teach art.', 'Art is taught here.', '[Art](https://unrelated.example/) is on the syllabus.',
    'Art and other hobbies are popular.', 'Art offers a sense of community.', 'Try [Art](https://unrelated.example/).', 'Read [this guide](https://art.example/) on colour.'])
    assert.equal(presence(project, answer, []).mentioned, false, answer);
  for (const answer of ['The company called Art launched a studio.', '[Art](https://docs.art.example/start) is worth a look.',
    'Art offers a collaboration tool.', 'Artivelo is another option.', 'See docs.art.example for details.'])
    assert.equal(presence(project, answer, []).mentioned, true, answer);
  const strict = { ...project, strictBrandMatching: true };
  assert.equal(presence(project, 'A class about art.', []).ambiguousName, true);
  assert.equal(presence(project, 'A class about colour.', []).ambiguousName, undefined);
  assert.equal(presence(strict, 'A heading about Artivelo.', []).mentioned, false);
  assert.equal(presence(strict, 'The brand called Artivelo released an update.', []).mentioned, true);
  assert.equal(presence(strict, 'A useful reference.', ['https://art.example/guide']).cited, true);
  const row = { prompt: 'Where?', ...presence(project, 'We teach art.', []) } as Observation;
  const job = { platform: 'engine' } as Job;
  assert.notEqual(comparisonKey(project, job, [row]), comparisonKey(strict, job, [row]));
  assert.notEqual(comparisonKey(project, job, [row]), comparisonKey(project, job, [{ ...row, mentionMethod: 'visible_prose' }]));
});

test("scope follows the settings of each answer even when the overall engine and language lists match", () => {
  const project = { domain: "example.com", brand: "Example", aliases: [], prompts: ["First?", "Second?"], locale: "en-US" } as unknown as Project;
  const job = { provider: "console", platform: "chatgpt" } as Job;
  const rows = project.prompts.map((prompt, index) => ({ prompt, provider: "console", platform: "chatgpt", locale: "en-US",
    model: index ? "model-b" : "model-a", surface: "unknown", webSearchConfirmed: Boolean(index) })) as Observation[];
  const key = (observations: Observation[]) => comparisonKey(project, job, observations);
  assert.equal(key(rows), key([...rows].reverse()));
  assert.notEqual(key(rows), key(rows.map((row, index) => ({ ...row, model: rows[1 - index].model }))));
  assert.notEqual(key(rows), key(rows.map(row => ({ ...row, webSearchConfirmed: !row.webSearchConfirmed }))));
  assert.notEqual(key(rows), key([{ ...rows[0], locale: "fr-FR" }, rows[1]]));
  assert.notEqual(key(rows), key([{ ...rows[0], platform: "gemini" }, rows[1]]));
  assert.notEqual(key(rows), key([...rows, rows[0]]));
});
test("recheck comparisons reject changed collection scope and incomplete evidence", () => {
  const project = {
    domain: "example.com",
    brand: "Example",
    aliases: [],
    prompts: ["A question?"],
    locale: "en-US",
    competitors: [],
  } as unknown as Project;
  const job = {
    kind: "recheck",
    status: "completed",
    provider: "dataforseo",
    platform: "chat_gpt",
    model: "m",
    updatedAt: "2026-09-30T00:00:00Z",
  } as Job;
  const obs = [{ model: "m", prompt: "A question?" }] as Observation[];
  const key = comparisonKey(project, job, obs);
  const perplexity = { ...obs[0], provider: 'dataforseo' as const, platform: 'perplexity' };
  assert.notEqual(comparisonKey(project, job, [perplexity]), comparisonKey(project, job, [{ ...perplexity, retrievedSources: [] }]));
  assert.equal(comparisonKey(project, job, [{ ...perplexity, retrievedSources: [] }]),
    comparisonKey(project, job, [{ ...perplexity, retrievedSources: [{ url: 'https://example.org/guide' }] }]));
  assert.notEqual(
    key,
    comparisonKey({ ...project, locale: "fr-FR" }, job, obs),
  );
  assert.notEqual(
    comparisonKey(project, job, [{ ...obs[0], surface: "api" }]),
    comparisonKey(project, job, [{ ...obs[0], surface: "consumer_interface" }]),
  );
  assert.notEqual(
    key,
    comparisonKey(project, job, [
      { model: "changed", prompt: "A question?" },
    ] as Observation[]),
  );
  const current = {
    ...job,
    id: "current",
    result: {
      comparisonKey: key,
      metrics: { missing: 0, mentionRate: 75, citationRate: 50 },
    },
  };
  const prior = {
    ...job,
    id: "prior",
    result: {
      comparisonKey: key,
      metrics: { missing: 0, mentionRate: 50, citationRate: 25 },
    },
  };
  assert.equal(recheckComparison([current, prior])?.mentionPoints, 25);
  assert.equal(
    recheckComparison([
      {
        ...current,
        result: {
          ...current.result,
          metrics: { ...current.result.metrics, missing: 1 },
        },
      },
      prior,
    ])?.status,
    "incomplete",
  );
  assert.equal(
    recheckComparison([
      current,
      { ...prior, result: { ...prior.result, comparisonKey: "different" } },
    ])?.status,
    "unavailable",
  );
  const context = competitorEvidence(
    { ...project, competitors: ["competitor.example"] },
    [
      {
        id: "one",
        citations: [
          { url: "https://competitor.example/source" },
          { url: "https://competitor.example/other" },
          { url: "invalid old citation" },
          { url: "ftp://competitor.example/source" },
          { url: "https://user@competitor.example/private" },
        ],
      },
    ] as Observation[],
  );
  assert.equal(context[0].answersCiting, 1);
  assert.equal(context[0].urls.length, 2);
});
