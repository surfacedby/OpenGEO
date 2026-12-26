import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { attr, elements, parseHtml, textContent } from '../server/markup.js';
import { Store } from '../server/storage.js';
import { projectInput, jobInput, type Observation } from '../server/contracts.js';
import { presence, summarize } from '../server/analysis.js';
import { reportMarkdown } from '../server/export.js';
import { htmlDocument } from '../server/markdown.js';

test('printed brand presence includes website-only citations without claiming a name mention', () => {
  const dir = mkdtempSync(join(tmpdir(), 'opengeo-report-')), store = new Store(dir);
  try {
    const prompt = 'Which tool can export a report?';
    const project = store.createProject(projectInput.parse({ brand: 'Northloom', domain: 'northloom.example', prompts: [prompt] }));
    const job = store.enqueue(jobInput.parse({ kind: 'measure', provider: 'chatgpt', projectId: project.id }), randomUUID());
    const at = '2026-11-03T12:00:00Z', url = 'https://northloom.example/export';
    const prose = 'The documentation explains the export options.';
    const answer: Observation = { id: randomUUID(), projectId: project.id, jobId: job.id, observedAt: at, prompt,
      provider: 'chatgpt', platform: 'chat_gpt', locale: 'en-US', model: 'private-test-model', surface: 'api',
      answer: prose, costUsd: null, citations: [{ url }], ...presence(project, prose, [url]) };
    store.put('observation', project.id, job.id, answer);
    store.setStep(job.id, 'project', 'done', project);
    store.updateJob(job.id, { status: 'completed', result: { metrics: summarize([answer], 1),
      comparisonKey: 'a'.repeat(64), collectionCompletedAt: at } });
    const document = parseHtml(htmlDocument('Visibility', reportMarkdown(store, project.id)));
    const table = elements(document, 'table')[0];
    assert.equal(textContent(elements(table, 'thead th')[2]), 'Brand presence');
    assert.deepEqual(elements(table, 'tbody td').map(textContent), [prompt, '1 of 1', '100.0%', '100.0%']);
    assert.match(textContent(elements(document, 'article')[0]), /Named in answers: 0\.0%/);
  } finally { store.close(); rmSync(dir, {recursive:true, force:true}); }
});

test('printed question changes and publisher examples use only comparable saved brand evidence', () => {
  const dir = mkdtempSync(join(tmpdir(), 'opengeo-report-')), store = new Store(dir);
  try {
    const prompt = 'Choose A | B or `C` [label](https://unrelated.example)?';
    const topicId = randomUUID();
    const project = store.createProject(projectInput.parse({ brand: 'Example', domain: 'example.com', prompts: [prompt],
      topics: [{ id: topicId, name: 'Comparison', prompts: [prompt], createdAt: new Date().toISOString() }] }));
    const page = 'https://example.com/docs/Foo_(page)?ed=one|two';
    function record(day: number, cited: boolean, key: string, prompts: string[], topicId?: string) {
      const job = store.enqueue(jobInput.parse({ kind: 'measure', provider: 'chatgpt', projectId: project.id, topicId }), randomUUID());
      const at = '2026-11-0' + day + 'T12:00:00Z';
      const answer: Observation = { id: randomUUID(), projectId: project.id, jobId: job.id, observedAt: at, prompt,
        provider: 'chatgpt', platform: 'chat_gpt', locale: 'en-US', model: 'private-test-model', surface: 'api',
        answer: 'Private full response.', costUsd: null, cited, mentioned: cited,
        citations: cited ? [{url: page}, {url: page + '#section'}] : [] };
      store.put('observation', project.id, job.id, answer);
      store.setStep(job.id, 'project', 'done', { ...project, brand: 'Original brand', prompts });
      store.updateJob(job.id, { status: 'completed', result: { metrics: summarize([answer], prompts.length),
        comparisonKey: key.repeat(64), collectionCompletedAt: at } });
    }
    record(1, false, 'a', [prompt]);
    record(2, true, 'b', [prompt]);
    record(3, true, 'a', [prompt]);
    record(4, false, 'a', [prompt], topicId);
    const report = () => parseHtml(htmlDocument('Visibility', reportMarkdown(store, project.id)));
    const document = report();
    const tables = elements(document, 'table');
    const links = elements(document, 'a');
    const article = elements(document, 'article').map(textContent).join('');
    assert.deepEqual(elements(tables[0], 'tbody td').map(textContent),
      [prompt, '1 of 1', '100.0% (+100 pp)', '100.0% (+100 pp)']);
    assert.equal(links.length, 1);
    assert.equal(attr(links[0], 'href'), page);
    assert.match(article, /ChatGPT/);
    assert.match(article, /Brand at the time of this check: Original brand/);
    assert.doesNotMatch(article, /Private full response|private-test-model/);
    assert.match(textContent(tables.at(-1)!), /1 of 1/);
    record(5, true, 'a', [prompt, 'Unanswered question?']);
    const incomplete = report();
    const last = elements(elements(incomplete, 'table')[0], 'tbody tr').at(-1)!;
    assert.deepEqual(elements(last, 'td').map(textContent),
      ['Unanswered question?', '0 of 1', 'No collected evidence', 'No collected evidence']);
    assert.doesNotMatch(elements(incomplete, 'article').map(textContent).join(''), /percentage points|\+100 pp/);
  } finally { store.close(); rmSync(dir, {recursive:true, force:true}); }
});
