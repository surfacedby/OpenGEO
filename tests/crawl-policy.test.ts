import test from "node:test";
import assert from "node:assert/strict";
import { robotsPolicy, loadRobots } from "../server/robots.js";
import { crawl, parsePage } from "../server/audit.js";
test('a refused robots read stops before any sitemap or page request', async () => {
  for (const status of [401, 403]) {
    const reads: string[] = [];
    const fetcher = async (url: string) => {
      reads.push(url);
      return { url, status, contentType: 'text/html', text: 'Access denied' };
    };
    await assert.rejects(crawl('example.com', new AbortController().signal, () => {}, () => {}, fetcher),
      error => error instanceof Error && error.message.includes('robots.txt (HTTP ' + status + ')'));
    assert.deepEqual(reads, ['https://example.com/robots.txt']);
  }
});
test("crawl discovery retains navigation while evidence omits navigation text", () => {
  const page = parsePage(
    "https://example.com/",
    200,
    '<html><body><nav><a href="/about">Navigation only</a></nav><main><h1>Example</h1><p>Useful information</p></main><footer><a href="/contact">Contact navigation</a></footer></body></html>',
  );
  assert.deepEqual(page.links, [
    "https://example.com/about",
    "https://example.com/contact",
  ]);
  assert.equal(page.text.includes("Navigation only"), false);
  assert.ok(page.text.includes("Useful information"));
});
test('related article teasers remain discoverable without supplying facts about the current page', () => {
  const cards = '<article><a href="/first">Pricing</a><p>Another product costs $45.</p></article><article><a href="/second">Migration</a></article>';
  const page = parsePage('https://example.com/guide', 200, '<main><h1>Install</h1><p>Download the application.</p>' +
    '<section><h2>Latest posts</h2>' + cards + '<p><a href="/blog">View all posts</a></p></section>' +
    '<h2>You may also like</h2><div>' + cards + '</div><h2>Support</h2><p>Contact support.</p></main>');
  assert.equal(page.text, 'Install Download the application. Support Contact support.');
  assert.deepEqual(page.links, ['https://example.com/first', 'https://example.com/second', 'https://example.com/blog']);
  const listing = parsePage('https://example.com/blog', 200, '<main><h1>Blog</h1><h2>Recent posts</h2>' + cards + '</main>');
  assert.match(listing.text, /Another product costs/);
  const advice = parsePage('https://example.com/guides', 200, '<main><p>Our guide.</p><h2>Related articles</h2><ul>' +
    '<li>Start by reading <a href="/one">step one</a>.</li><li>Then install <a href="/two">step two</a>.</li></ul></main>');
  assert.match(advice.text, /Then install/);
});
test("crawl policy merges specific groups, honors longest match and handles encoded octets", () => {
  const allowed = robotsPolicy(
    "User-agent: *\nDisallow: /\nUser-agent: OpenGEO\nDisallow: /private\nAllow: /private/public\nDisallow: /*.pdf$\nUser-agent: opengeo\nDisallow: /encoded%2Fpart\nAllow: /equal\nDisallow: /equal",
  );
  assert.equal(allowed("https://example.com/"), true);
  assert.equal(allowed("https://example.com/private/a"), false);
  assert.equal(allowed("https://example.com/private/public/a"), true);
  assert.equal(allowed("https://example.com/a.pdf"), false);
  assert.equal(allowed("https://example.com/a.pdf?q=1"), true);
  assert.equal(allowed("https://example.com/encoded%2fpart"), false);
  assert.equal(allowed("https://example.com/encoded/part"), true);
  assert.equal(allowed("https://example.com/equal"), true);
  const unicode = robotsPolicy('User-agent: *\nDisallow: /\u{1F310}');
  assert.equal(unicode('https://example.com/%F0%9F%8C%90'), false);
});
test("unreachable robots stops the crawl, while a missing robots file permits it", async () => {
  const result = (status: number) => async (url: string) => ({
    url,
    status,
    contentType: "text/plain",
    text: "",
  });
  await assert.rejects(
    loadRobots(
      new URL("https://example.com"),
      new AbortController().signal,
      result(503),
    ),
  );
  assert.equal(
    (
      await loadRobots(
        new URL("https://example.com"),
        new AbortController().signal,
        result(404),
      )
    )("https://example.com/a"),
    true,
  );
});
