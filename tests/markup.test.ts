import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDocument } from 'htmlparser2';
import { appendSpace, attr, elements, firstElement, matches, parseFragment, parseHtml, removeElement, replaceText, textContent } from '../server/markup.js';

test('sitemap XML preserves case, CDATA, direct child selectors and encoded URL characters', () => {
  const xml = parseDocument('<urlset><url><loc>https://example.org/?a=1&amp;b=2</loc><LOC>ignore</LOC>' +
    '<image><loc>https://example.org/image.jpg</loc></image></url>' +
    '<url><loc><![CDATA[https://example.org/?b=1&c=2]]></loc></url></urlset>', { xmlMode: true });
  assert.deepEqual(elements(xml, 'urlset > url > loc', true).map(node => textContent(node)),
    ['https://example.org/?a=1&b=2', 'https://example.org/?b=1&c=2']);
});

test('document repair, fragment boundaries and selector results track mutations', () => {
  const page = parseHtml('<title>SEO &amp; more</title><p>Read <a href="/guide">guide</a></p><p>Next');
  const title = firstElement(page, 'head > title')!;
  assert.equal(textContent(title), 'SEO & more');
  const [first, last] = elements(page, 'body > p');
  const link = firstElement(first, 'a')!;
  assert.ok(matches(link, 'a[href]'));
  assert.equal(attr(link, 'href'), '/guide');
  replaceText(link, 'more');
  assert.equal(firstElement(first, 'a'), null);
  appendSpace(first);
  removeElement(last);
  assert.equal(textContent(firstElement(page, 'body')!), 'Read more ');
  const fragment = parseFragment('<p>One<p>Two');
  assert.equal(firstElement(fragment, 'body'), null);
  assert.equal(elements(fragment, 'p').length, 2);
});
