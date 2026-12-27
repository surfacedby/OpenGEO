import test from 'node:test';
import assert from 'node:assert/strict';
import { auditFindings, parsePage } from '../server/audit.js';
import { projectInput } from '../server/contracts.js';
import { contentSources } from '../server/evidence-context.js';
import { pageAvailable, pageType, pageSearchExclusion, publicResearchPage } from '../server/page-classification.js';

test('availability treats an unresolved redirect or cached response as missing page content', () => {
  for (const status of [200, 201, 206]) assert.equal(pageAvailable({ status }), true);
  for (const status of [0, 103, 301, 304, 401, 404, 500]) assert.equal(pageAvailable({ status }), false);
});

test('page classification follows document evidence before URL guesses', () => {
  const page = parsePage('https://example.com/plugins/tool', 200, '<script type="application/ld+json">{"@context":"https://schema.org","@type":"Product"}</script><h1>Tool</h1>');
  assert.equal(pageType(page), 'product');
  assert.equal(pageType({ ...page, schemaTypes: [], url: 'https://example.com/fr-fr/pricing' }), 'pricing');
  assert.equal(pageType({ ...page, schemaTypes: [], url: 'https://example.com/docs/product-guide' }), 'documentation');
});

test('mixed markup uses the page context instead of treating a product inside a review as a storefront', () => {
  const markup = '<script type="application/ld+json">{"@context":"https://schema.org","@type":"BlogPosting","about":{"@type":"Product"}}</script>';
  const article = parsePage('https://example.com/fr/blog/review', 200, markup);
  assert.deepEqual(article.schemaTypes, ['BlogPosting', 'Product']);
  assert.equal(pageType(article), 'article');
  assert.equal(pageType({ ...article, url: 'https://example.com/products/shirt' }), 'product');
});

test('a successful response containing only an access gate is not research or page quality evidence', () => {
  const project = projectInput.parse({ domain: 'example.com', brand: 'Example' });
  const readable = parsePage('https://example.com/docs', 200, '<title>Fix an Access Denied error</title><h1>Access denied</h1>');
  assert.equal(publicResearchPage(readable), true);
  for (const title of ['Just a moment...', 'Access Denied', 'Verify you are human']) {
    const gate = parsePage('https://example.com/', 200, '<title>' + title + '</title><p>Checking your browser.</p>');
    assert.equal(pageAvailable(gate), false);
    assert.equal(publicResearchPage(gate), false);
    assert.deepEqual(auditFindings({ ...project, id: 'p', createdAt: gate.fetchedAt }, 'audit', [gate]).map(item => item.kind), ['access']);
    const { id, url, text, fetchedAt } = gate;
    const managed = { id, url, text, fetchedAt, title, provenance: 'managed_public_page' as const, jobId: 'audit' };
    assert.deepEqual(contentSources([gate, managed, readable], 'browser', 10000).sources.map(s => s.id), [readable.id]);
  }
});

test('conventional page names do not alone exclude real public content', () => {
  const page = parsePage('https://example.com/checkout', 200, '<h1>A checkout product</h1>');
  assert.equal(pageSearchExclusion(page), null);
  assert.equal(pageSearchExclusion({ ...page, noindex: true }), 'Excluded from search by noindex');
  assert.equal(pageSearchExclusion({ ...page, status: 401 }), 'Sign-in required');
  assert.equal(pageSearchExclusion({ ...page, url: 'https://example.com/wp-login.php' }), 'Account or sign-in page');
  for (const path of ['/fr-fr/account/login', '/login?next=/book', '/sign-in/', '/de/wp-admin/tools']) {
    assert.equal(publicResearchPage({ ...page, url: 'https://example.com' + path }), false);
  }
  for (const path of ['/docs/login', '/login/how-to', '/sign-in-sheets']) {
    assert.equal(publicResearchPage({ ...page, url: 'https://example.com' + path }), true);
  }
});
