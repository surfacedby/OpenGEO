import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, verify } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { searchConsoleProperties, searchConsoleQueries, matchingProperty } from '../server/search-console.js';
import { importSearchQueries } from '../src/search-query-import.js';

test('Search Console import preserves query wording and rejects other report tables and broken metrics', () => {
  assert.deepEqual(importSearchQueries('\uFEFFTop queries,Clicks,Impressions,Position\r\n"boots, size ""M""",3,"1,200",2.1\r\n'), [{ query: 'boots, size "M"', clicks: 3, impressions: 1200 }]);
  assert.deepEqual(importSearchQueries('Query,Impressions,Clicks\n'), []);
  assert.throws(() => importSearchQueries('Top pages,Clicks,Impressions\n/home,4,120'), /Queries.csv/);
  assert.throws(() => importSearchQueries('Query,Clicks,Impressions\nterm,-,1'), /count/);
  assert.throws(() => importSearchQueries('Query,Clicks,Impressions\n"unfinished,1,2'), /quoted/);
});

test('read-only Google requests are signed locally and scoped to the selected site and reporting window', async () => {
  const previous = process.env.OPENGEO_SEARCH_CONSOLE_KEY_FILE, original = globalThis.fetch;
  const dir = mkdtempSync(join(tmpdir(), 'opengeo-gsc-test-'));
  try {
    delete process.env.OPENGEO_SEARCH_CONSOLE_KEY_FILE;
    assert.deepEqual(await searchConsoleProperties('example.com'), { configured: false, properties: [] });
    const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const file = join(dir, 'account.json');
    writeFileSync(file, JSON.stringify({ type: 'service_account', client_email: 'readonly@example.com', private_key: keys.privateKey.export({ type: 'pkcs8', format: 'pem' }) }));
    process.env.OPENGEO_SEARCH_CONSOLE_KEY_FILE = file;
    let queries = 0;
    globalThis.fetch = async (url, init) => {
      assert.equal(init?.redirect, 'error');
      if (String(url) === 'https://oauth2.googleapis.com/token') {
        const [header, body, signature] = (init!.body as URLSearchParams).get('assertion')!.split('.');
        assert.ok(verify('RSA-SHA256', Buffer.from(header + '.' + body), keys.publicKey, Buffer.from(signature, 'base64url')));
        assert.equal(JSON.parse(Buffer.from(body, 'base64url').toString()).scope, 'https://www.googleapis.com/auth/webmasters.readonly');
        return Response.json({ access_token: 'fixture' });
      }
      assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer fixture');
      if (String(url).endsWith('/sites')) return Response.json({ siteEntry: ['sc-domain:example.com', 'sc-domain:elsewhere.example', 'https://www.example.com/catalog/'].map(siteUrl => ({ siteUrl, permissionLevel: 'siteRestrictedUser' })) });
      assert.equal(String(url), 'https://www.googleapis.com/webmasters/v3/sites/sc-domain%3Aexample.com/searchAnalytics/query');
      const input = JSON.parse(String(init?.body));
      assert.deepEqual([input.startDate, input.endDate], ['2026-01-29','2026-02-25']);
      const filter = new RegExp(input.dimensionFilterGroups[0].filters[0].expression);
      assert.ok(filter.test('https://www.example.com/path'));
      assert.equal(filter.test('https://unrelated.example.com/path'), false);
      queries++;
      return Response.json({ rows: [{ keys: ['test query'], clicks: 2, impressions: 40 }] });
    };
    assert.deepEqual((await searchConsoleProperties('example.com')).properties, ['sc-domain:example.com', 'https://www.example.com/catalog/']);
    assert.equal(matchingProperty('https://example.com.evil.example/', 'example.com'), false);
    await assert.rejects(searchConsoleQueries('example.com','sc-domain:elsewhere.example'), /this website/);
    assert.deepEqual((await searchConsoleQueries('example.com','sc-domain:example.com',new Date('2026-03-01T01:00:00Z'))).queries, [{ query: 'test query', clicks: 2, impressions: 40 }]);
    assert.equal(queries, 1);
  } finally {
    globalThis.fetch = original;
    if (previous === undefined) delete process.env.OPENGEO_SEARCH_CONSOLE_KEY_FILE; else process.env.OPENGEO_SEARCH_CONSOLE_KEY_FILE = previous;
    rmSync(dir, { recursive: true, force: true });
  }
});
