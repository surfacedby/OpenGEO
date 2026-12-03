import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { load } from 'cheerio';
import { Store } from '../server/storage.js';
import { projectInput, jobInput, type Observation } from '../server/contracts.js';
import { summarize } from '../server/analysis.js';
import { reportMarkdown } from '../server/export.js';
import { htmlDocument } from '../server/markdown.js';

test('printed question changes and publisher examples use only comparable saved brand evidence', () => {
  const dir = mkdtempSync(join(tmpdir(), 'opengeo-report-')), store = new Store(dir);
  try {
    const prompt = 'Choose A | B or `C` [label](https://unrelated.example)?';
    const project = store.createProject(projectInput.parse({ brand: 'Example', domain: 'example.com', prompts: [prompt] }));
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
    record(4, false, 'a', [prompt], randomUUID());
    const report = () => load(htmlDocument('Visibility', reportMarkdown(store, project.id)));
    const $ = report();
    assert.deepEqual($('table').first().find('tbody td').map((_, el) => $(el).text()).get(),
      [prompt, '1 of 1', '100.0% (+100 pp)', '100.0% (+100 pp)']);
    assert.equal($('a').length, 1);
    assert.equal($('a').attr('href'), page);
    assert.match($('article').text(), /ChatGPT/);
    assert.match($('article').text(), /Brand at the time of this check: Original brand/);
    assert.doesNotMatch($('article').text(), /Private full response|private-test-model/);
    assert.match($('table').last().text(), /1 of 1/);
    record(5, true, 'a', [prompt, 'Unanswered question?']);
    const incomplete = report();
    const last = incomplete('table').first().find('tbody tr').last();
    assert.deepEqual(last.find('td').map((_, el) => incomplete(el).text()).get(),
      ['Unanswered question?', '0 of 1', 'No collected evidence', 'No collected evidence']);
    assert.doesNotMatch(incomplete('article').text(), /percentage points|\+100 pp/);
  } finally { store.close(); rmSync(dir, {recursive:true, force:true}); }
});
