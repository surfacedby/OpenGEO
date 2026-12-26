import assert from 'node:assert/strict';
import test from 'node:test';
import { parsePage } from '../server/audit.js';

const url = 'https://example.com/docs/';

test('browser-repaired markup keeps metadata and discovery separate from the visible article', () => {
  const page = parsePage(url, 200, `<title>Setup &amp; support</title>
    <meta name="description" content="  Get started.  "><link rel="canonical" href="/docs/">
    <meta name="robots" content="index"><meta name="googlebot" content="none">
    <nav><a href="/contact">Contact</a></nav>
    <div role="main"><main><h1>Set<br>up</h1><p>Connect Foo<strong>Bar</strong>.</p>
    <p role="status menu">Menu</p><div hidden><a href="/contact">Hidden</a></div>
    </main></div><main>Next steps</main><main>Support</main>
    <footer><a href="./faq">FAQ</a><script type="application/ld+json">{"@context":"https://schema.org","@type":"FAQPage"}</script></footer>`);
  assert.equal(page.title, 'Setup & support');
  assert.equal(page.description, 'Get started.');
  assert.equal(page.canonical, '/docs/');
  assert.equal(page.noindex, true);
  assert.deepEqual(page.schemaTypes, ['FAQPage']);
  assert.deepEqual(page.links, ['https://example.com/contact', 'https://example.com/docs/faq']);
  assert.deepEqual(page.h1, ['Set up']);
  assert.equal(page.text, 'Set up Connect FooBar. Next steps Support');
});

test('only self-contained teaser lists are omitted, preserving a linked guide and self-references', () => {
  const page = parsePage(url, 200, `<article><p>Open the guide.</p>
    <h2>Recent articles</h2><ol><li><a href="/a">A</a></li><li><a href="/b">B</a></li></ol>
    <p><a href="/blog">See all articles</a></p>
    <h2>Read next</h2><div><div class="post-card"><a href="/a">A</a></div>
    <div class="post-card"><a href="/b">B</a></div><p>Keep this advice.</p></div>
    <h2>More posts</h2><ul><li><a href="/docs/">This guide</a></li><li><a href="/b">B</a></li></ul></article>`);
  assert.deepEqual(page.links, ['https://example.com/a', 'https://example.com/b', 'https://example.com/blog', url]);
  assert.equal(page.text, 'Open the guide. Read next A B Keep this advice. More posts This guide B');
});

test('a deeply nested article is read once, with intact inline words and bounded evidence', () => {
  const nested = '<div>'.repeat(1200) + '<article><p>Read <em>Open</em>GEO.</p></article>' + '</div>'.repeat(1200);
  const page = parsePage(url, 200, '<article><h1>Guide</h1>' + nested + '<p>' + 'x'.repeat(31000) + '</p></article>');
  assert.deepEqual(page.h1, ['Guide']);
  assert.equal(page.text, 'Guide Read OpenGEO. '.padEnd(30000, 'x'));
});
