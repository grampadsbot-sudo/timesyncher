import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
function loadPuppeteer() {
  try {
    return require('puppeteer-core');
  } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error;
    return require('/tmp/pptr/node_modules/puppeteer-core');
  }
}
const fixture = JSON.parse(await readFile(join(root, 'scripts/fixtures/acceptance-994-copy-trip.json')));
const title = fixture.trip.title;
const alternateTitle = `${title} Two`;
const trip = '/shared/demo-acceptance-994-local/';
const alternateTrip = '/shared/demo-acceptance-994-alternate/';
const screenshotDir = process.argv[2];
const mime = {
  '.css': 'text/css',
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.mjs': 'text/javascript',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
};

const server = createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://127.0.0.1');
  if (pathname === `/api${trip}` || pathname === `/api${alternateTrip}`) {
    const tripTitle = pathname === `/api${trip}` ? title : alternateTitle;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ...fixture, trip: { ...fixture.trip, title: tripTitle } }));
    return;
  }
  if (pathname.startsWith('/api/')) {
    res.writeHead(404).end();
    return;
  }
  const file = pathname === '/' ? 'index.html'
    : [trip, alternateTrip].includes(pathname) ? 'shared-app.html'
      : `public${pathname}`;
  try {
    const body = await readFile(join(root, file));
    res.writeHead(200, { 'content-type': mime[extname(file)] || 'application/octet-stream' }).end(body);
  } catch (error) {
    res.writeHead(error.code === 'ENOENT' ? 404 : 500).end();
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${server.address().port}`;

const header = '[data-shared-trip-header]';
const switcher = '[data-trip-switcher]';
const fontOrigins = ['https://fonts.googleapis.com', 'https://fonts.gstatic.com'];
const failures = [];
let browser;
try {
  browser = await loadPuppeteer().launch({
    executablePath: process.env.CHROME_PATH || process.env.PUPPETEER_EXECUTABLE_PATH || '/usr/bin/chromium-browser',
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const page = await browser.newPage();
  await page.setRequestInterception(true);
  page.on('request', (request) => {
    const requestOrigin = new URL(request.url()).origin;
    return requestOrigin === origin || (screenshotDir && fontOrigins.includes(requestOrigin))
      ? request.continue() : request.abort();
  });
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });

  async function visitTrip(path, expectedTitle) {
    await page.goto(`${origin}${path}`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction((selector, name) => document.querySelector(selector)?.selectedOptions[0]?.text === name,
      { timeout: 15000 }, switcher, expectedTitle);
    await page.evaluate(() => document.fonts.ready.then(() => true));
  }

  await visitTrip(alternateTrip, alternateTitle);
  await visitTrip(trip, title);
  await page.waitForFunction(selector => document.querySelector(selector)?.options.length === 2, {}, switcher);

  if (screenshotDir) await mkdir(screenshotDir, { recursive: true });
  const widths = screenshotDir ? [320, 360, 390, 430, 1280] : [320, 360, 390, 430];
  for (const width of widths) {
    const mobile = width < 480;
    await page.setViewport({ width, height: mobile ? 844 : 800, deviceScaleFactor: mobile ? 2 : 1,
      isMobile: mobile, hasTouch: mobile });
    if (!mobile) await visitTrip(trip, title);
    const size = await page.$eval(header, (row) => {
      const brand = row.querySelector('[data-vk-wordmark]');
      const name = brand.querySelector('.vk-wordmark-name');
      const select = row.querySelector('[data-trip-switcher]');
      const range = document.createRange();
      range.selectNodeContents(name);
      const { left: textLeft, right: textRight } = range.getBoundingClientRect();
      const { left: brandLeft, right: brandRight } = brand.getBoundingClientRect();
      const { left: selectLeft, right: selectRight } = select.getBoundingClientRect();
      return { clientWidth: brand.clientWidth, scrollWidth: brand.scrollWidth, textLeft, textRight,
        brandLeft, brandRight, selectLeft, selectRight, rowRight: row.getBoundingClientRect().right,
        name: name.textContent, selected: select.selectedOptions[0]?.text };
    });
    assert.equal(size.name, 'vacay keepsake');
    assert.equal(size.selected, title);
    const clipped = size.scrollWidth > size.clientWidth || size.textLeft < size.brandLeft || size.textRight > size.brandRight + 0.5;
    if (mobile && clipped) {
      failures.push(`${width}px: ${JSON.stringify(size)}`);
    }
    if (size.selectLeft < size.brandRight || size.selectRight > size.rowRight || size.selectRight <= size.selectLeft) {
      failures.push(`${width}px: switcher does not fit beside the wordmark`);
    }
    console.log(`${width}px: wordmark ${size.clientWidth}/${size.scrollWidth}px, switcher ${size.selectRight - size.selectLeft}px`);
    if (screenshotDir && [390, 1280].includes(width)) {
      await (await page.$(header)).screenshot({ path: join(screenshotDir, `shared-${width}.png`) });
    }
    if (width === 390) {
      await Promise.all([
        page.waitForNavigation({ waitUntil: 'domcontentloaded' }),
        page.select(switcher, alternateTitle),
      ]);
      assert.equal(new URL(page.url()).pathname, alternateTrip);
      await visitTrip(trip, title);
    }
  }

  if (screenshotDir) {
    for (const width of [390, 1280]) {
      const mobile = width === 390;
      await page.setViewport({ width, height: mobile ? 844 : 800, deviceScaleFactor: mobile ? 2 : 1,
        isMobile: mobile, hasTouch: mobile });
      await page.goto(origin, { waitUntil: 'domcontentloaded' });
      await page.evaluate(() => document.fonts.ready.then(() => true));
      await (await page.$('header.topbar')).screenshot({ path: join(screenshotDir, `home-${width}.png`) });
    }
  }
  assert.deepEqual(failures, [], failures.join('\n'));
} finally {
  await browser?.close();
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
}
