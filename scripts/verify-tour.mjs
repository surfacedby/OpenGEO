// Run after node website/build.mjs. Only serve the allowlisted site build, never a local workspace.
import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
import { extname } from 'node:path';
import assert from 'node:assert/strict';

const types = { '.html':'text/html', '.css':'text/css', '.js':'text/javascript', '.woff2':'font/woff2', '.svg':'image/svg+xml', '.webp':'image/webp' };
const browser = await chromium.launch(process.env.OPENGEO_TEST_BROWSER ? { executablePath:process.env.OPENGEO_TEST_BROWSER } : { channel:'chrome' });
try {
  const page = await browser.newPage({serviceWorkers:'block'});
  const issues = [];
  page.on('pageerror', error => issues.push(error.message));
  await page.route('**/*', async route => {
    const { origin, pathname } = new URL(route.request().url());
    const file = pathname === '/' ? '/index.html' : pathname === '/demo' ? '/demo.html' : pathname;
    if (origin !== 'https://tour.invalid' || !/^\/(platforms\/)?[\w-]+\.[a-z0-9]+$/.test(file) || !types[extname(file)]) {
      issues.push(pathname);
      return route.abort();
    }
    return route.fulfill({contentType:types[extname(file)], body:readFileSync('release/website' + file)});
  });
  await page.goto('https://tour.invalid/');
  await page.getByRole('link', { name:'Try the demo' }).click();
  await page.locator('.pick-rates').waitFor();
  await page.evaluate(() => document.fonts.ready);
  const close = async () => {
    await page.getByRole('button', { name:'Close dialog' }).click();
    await page.locator('dialog').waitFor({ state:'hidden' });
  };
  const expectRows = async n => {
    await page.locator('.demo-answer').first().waitFor();
    assert.equal(await page.locator('.demo-answer').count(), n);
    await close();
  };
  for (const width of [1320,390,320,1100]) {
    await page.setViewportSize({width,height:900});
    await page.waitForFunction(n => document.querySelectorAll('.trend-column').length === n, width < 501 ? 8 : 16);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
      [...document.querySelectorAll('.heat-scroll,.trend-window,.measure-select,.pick-rates,.engine-rates')]
        .every(el => el.scrollWidth <= el.clientWidth + 1)), 'Content overflow at width ' + width);
    if (width >= 1100) assert.ok(await page.locator('.pick-rates,.topic-heatmap').evaluateAll(panels =>
      panels.every(panel => panel.getBoundingClientRect().bottom <= innerHeight)));
    for (const index of [0,2,1]) {
      const metric = page.locator('.measure-select button').nth(index);
      await metric.click();
      await page.waitForFunction(i => document.querySelectorAll('.measure-select button')[i].getAttribute('aria-pressed') === 'true', index);
      const hits = await page.locator('.engine-rates small').evaluateAll(values => values.reduce((sum,node) => sum + parseInt(node.textContent),0));
      assert.equal(parseInt(await metric.locator('span:last-child').innerText()), hits);
      await page.locator('.trend-foot button').click();
      await expectRows(hits);
    }
    const marks = page.locator('.pick-rates .site-icon img,.top-sources .site-icon img');
    assert.equal(await marks.count(),10);
    await marks.evaluateAll(images => Promise.all(images.map(image => { image.loading='eager'; return image.decode(); })));
    assert.equal(await marks.evaluateAll(images => new Set(images.map(image => image.src)).size), 9);
    const last = page.locator('.trend-column button').last();
    await last.hover();
    const before = await last.boundingBox();
    await last.focus();
    assert.deepEqual(await last.boundingBox(), before);
    await last.click();
    await expectRows(180);
    await page.locator('.engine-rates button').first().click();
    await expectRows(20);
    await page.locator('.topic-heatmap td button').first().click();
    await expectRows(4);
    for (const section of ['.top-sources','.question-openings','.pick-rates']) {
      await page.locator(section + ' header button').click();
      await page.locator('.demo-item').first().click();
      await page.locator('.demo-answer').first().waitFor();
      await page.keyboard.press('Escape');
      await page.locator('.demo-item').first().waitFor();
      await close();
    }
  }
  assert.deepEqual(issues,[]);
  console.log('Demo verified at four viewport sizes, with local assets only.');
} finally {
  await browser.close();
}
