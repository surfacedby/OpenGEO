import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import worker from '../website/worker.mjs';

const read = file => readFileSync(new URL('../website/' + file, import.meta.url), 'utf8');
const home = 'https://ascited.com/';
test('the canonical, crawler discovery, social preview and software identities agree', () => {
  const html = read('index.html');
  assert.ok(html.includes('<link rel="canonical" href="' + home + '">'));
  assert.ok(html.includes('<meta property="og:url" content="' + home + '">'));
  assert.equal(html.match(/<h1>/g)?.length, 1);
  const graph = JSON.parse(html.split('application/ld+json">')[1].split('</script>')[0])['@graph'];
  assert.deepEqual(graph.map(item => [item['@type'], item.url]), [['WebSite',home],['SoftwareApplication',home]]);
  assert.ok(read('robots.txt').includes('Sitemap: ' + home + 'sitemap.xml'));
  assert.deepEqual([...read('sitemap.xml').matchAll(/<loc>(.*?)<\/loc>/g)].map(m => m[1]), [home]);
  const config = JSON.parse(read('wrangler.jsonc'));
  assert.equal(config.assets.run_worker_first, true);
  assert.equal(config.assets.binding, 'ASSETS');
});
test('redirects preserve paths and queries and leave the canonical origin to static assets', async () => {
  for (const host of ['http://ascited.com', 'http://www.ascited.com', 'https://www.ascited.com']) {
    const response = await worker.fetch(new Request(host + '/guide?q=one%20two'), {});
    assert.equal(response.status, 301);
    assert.equal(response.headers.get('Location'), home + 'guide?q=one%20two');
  }
  const request = new Request(home);
  assert.equal(await worker.fetch(request, { ASSETS: { fetch: req => req } }), request);
});
