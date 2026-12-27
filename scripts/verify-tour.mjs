// Run after node website/build.mjs. Only serve the allowlisted site build, never a local workspace.
import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
import { extname } from 'node:path';
import assert from 'node:assert/strict';

const types = { '.html':'text/html', '.css':'text/css', '.js':'text/javascript', '.woff2':'font/woff2', '.svg':'image/svg+xml', '.webp':'image/webp' };
const browser = await chromium.launch(process.env.OPENGEO_TEST_BROWSER ? { executablePath:process.env.OPENGEO_TEST_BROWSER } : { channel:'chrome' });
try {
  const context = await browser.newContext({serviceWorkers:'block', locale:'ar-EG', timezoneId:'Pacific/Kiritimati'});
  const page = await context.newPage();
  const issues = [];
  const preview = Promise.withResolvers();
  const held = Promise.withResolvers();
  const fonts = Promise.withResolvers();
  page.on('console', message => {
    if (message.type() === 'error') issues.push(message.text());
  });
  await context.addInitScript(() => {
    window.layoutShifts = [];
    new PerformanceObserver(entries => {
      for (const entry of entries.getEntries()) if (!entry.hadRecentInput) window.layoutShifts.push(entry.value);
    }).observe({type:'layout-shift',buffered:true});
  });
  page.on('pageerror', error => issues.push(error.message));
  await context.route('**/*', async route => {
    const { origin, pathname } = new URL(route.request().url());
    const file = pathname === '/' ? '/index.html' : pathname === '/demo' ? '/demo.html' : pathname;
    if (origin !== 'https://tour.invalid' || !/^\/(platforms\/)?[\w-]+\.[a-z0-9]+$/.test(file) || !types[extname(file)]) {
      issues.push(pathname);
      return route.abort();
    }
    if (file === '/tour.js') await preview.promise;
    if (file === '/demo.js') await held.promise;
    if (file.endsWith('.woff2')) await fonts.promise;
    return route.fulfill({contentType:types[extname(file)], body:readFileSync('release/website' + file)});
  });
  // Both pages must reserve their final layout even if fonts and interaction arrive late.
  const layout = view => view.evaluate(() => [...document.querySelectorAll(
    'header:first-child, .tour-head, #screen, .demo-nav, .demo-heading, .overview-grid > section, .trend-foot'
  )].filter(node => node.getClientRects().length).map(node => {
    const r = node.getBoundingClientRect();
    return [node.classList[0] || node.id, r.x, r.y, r.width, r.height];
  }));
  const settle = view => view.evaluate(() => new Promise(done =>
    requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  await page.goto('https://tour.invalid/',{waitUntil:'commit'});
  await page.waitForSelector('#views a');
  await page.locator('#screen').evaluate(image => image.decode());
  await settle(page);
  const staticPreview = await layout(page);
  preview.resolve();
  await page.waitForSelector('#views button');
  await settle(page);
  assert.deepEqual(await layout(page),staticPreview, 'Preview moved when the tabs became interactive');
  assert.deepEqual(await page.evaluate(() => window.layoutShifts), []);
  const phone = await context.newPage();
  await phone.setViewportSize({width:390,height:900});
  await phone.emulateMedia({reducedMotion:'reduce'});
  phone.on('pageerror', error => issues.push(error.message));
  phone.on('console', message => { if (message.type() === 'error') issues.push(message.text()); });
  await phone.goto('https://tour.invalid/demo',{waitUntil:'domcontentloaded'});
  await page.getByRole('link', { name:'Try the demo' }).click();
  const views = [page,phone];
  for (const view of views) {
    await view.locator('.demo-controls[disabled] .pick-rates').waitFor();
    assert.equal(await view.getByRole('link',{name:'Get AsCited'}).getAttribute('href'), '/#download');
    assert.equal(await view.locator('.engine-rates button').first().isDisabled(),true);
    await settle(view);
    assert.equal(await view.locator('.engine-rates button').count(),9);
    assert.equal(await view.locator('.trend-column button:visible').count(),view === phone ? 8 : 16);
    assert.equal(await view.locator('.pick-rates img').evaluateAll(images => images.every(i => i.complete && i.naturalWidth > 0 && getComputedStyle(i).opacity==='1')),true);
  }
  const before = await Promise.all(views.map(layout));
  fonts.resolve();
  held.resolve();
  for (const [index,view] of views.entries()) {
    await view.locator('.demo-controls:enabled').waitFor();
    await view.evaluate(() => document.fonts.ready);
    await settle(view);
    assert.deepEqual(issues,[]);
    assert.deepEqual(await view.evaluate(() => window.layoutShifts), [], "Unexpected layout shift");
    assert.deepEqual(await layout(view),before[index], 'Dashboard moved during hydration');
    await view.locator('.engine-rates button').first().click();
    await view.locator('.demo-answer').first().waitFor();
    await view.keyboard.press('Escape');
    await view.locator('dialog').waitFor({state:'hidden'});
  }
  await phone.close();
  const interrupted = await context.newPage();
  await interrupted.route('**/demo.js', route => route.abort());
  await interrupted.goto('https://tour.invalid/demo');
  await interrupted.getByRole('alert').waitFor();
  assert.equal(await interrupted.locator('.engine-rates button').first().isDisabled(),true);
  await interrupted.unroute('**/demo.js');
  await interrupted.getByRole('link', { name:'Try again' }).click();
  await interrupted.locator('.demo-controls:enabled').waitFor();
  await interrupted.close();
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
