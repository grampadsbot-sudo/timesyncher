import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadVkAdminPlaywright } from './qa/vk-admin-playwright.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const html = fs.readFileSync(path.join(ROOT, 'vacation-app.html'), 'utf8');
const css = fs.readFileSync(path.join(ROOT, 'public/vacation-app-shell.css'), 'utf8');

assert.doesNotMatch(html, /id="tsTyping"[^>]*><small>Vacay Keepsake<\/small>…/);
assert.match(
  html,
  /id="tsTyping"[^>]*><small>Vacay Keepsake<\/small><span class="typing-dots" aria-hidden="true"><span class="typing-dot"><\/span><span class="typing-dot"><\/span><span class="typing-dot"><\/span><\/span><\/article>/,
);
assert.match(css, /@keyframes\s+vk-typing-dot\b/);
assert.match(css, /@media\s*\(prefers-reduced-motion:\s*reduce\)/);

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
};

let releaseReply = null;
const replyGate = new Promise((resolve) => { releaseReply = resolve; });

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://127.0.0.1');
  if (url.pathname === '/api/vacation-itinerary' && req.method === 'GET') {
    res.writeHead(200, { 'content-type': TYPES['.json'] });
    res.end(JSON.stringify({
      ok: true,
      session: { token: 'typing-fixture', status: 'active', customerName: 'Sam', currentTripId: 'trip-typing', seat: null },
      eula: { accepted: true, text: 'Terms' },
      vacations: [{ id: 'trip-typing', title: 'Kyoto', destination: 'Kyoto, Japan', startDate: '2027-04-01', endDate: '2027-04-05', publicUrl: '' }],
      turns: [{ speaker: 'app', direction: 'outbound', authorLabel: 'Vacay Keepsake', body: 'Where are we headed?', payload: {} }],
      itinerary: [],
    }));
    return;
  }
  if (url.pathname === '/api/vacation-itinerary' && req.method === 'POST') {
    for await (const chunk of req) void chunk;
    await replyGate;
    res.writeHead(200, { 'content-type': TYPES['.json'] });
    res.end(JSON.stringify({
      ok: true,
      reply: 'Sounds great — let us build your Kyoto plan.',
      itinerary: [],
    }));
    return;
  }
  const bases = url.pathname.startsWith('/src/') || url.pathname === '/vacation-app.html'
    ? [ROOT]
    : [path.join(ROOT, 'public')];
  for (const base of bases) {
    const full = path.resolve(base, `.${url.pathname}`);
    if (full.startsWith(base + path.sep) && fs.existsSync(full) && fs.statSync(full).isFile()) {
      res.writeHead(200, { 'content-type': TYPES[path.extname(full)] || 'application/octet-stream' });
      fs.createReadStream(full).pipe(res);
      return;
    }
  }
  res.writeHead(404, { 'content-type': TYPES['.json'] });
  res.end(JSON.stringify({ ok: false }));
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const { chromium } = loadVkAdminPlaywright();
const browser = await chromium.launch({ headless: true });

try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));

  await page.goto(`${base}/vacation-app.html?session=typing-fixture`);
  await page.waitForSelector('#messageText');
  await page.fill('#messageText', 'Five days in Kyoto in April');
  await page.click('#sendButton');
  await page.waitForSelector('#tsTyping .typing-dots .typing-dot');

  const typing = await page.evaluate(() => {
    const bubble = document.getElementById('tsTyping');
    const dots = [...bubble.querySelectorAll('.typing-dots .typing-dot')];
    return {
      busy: bubble.getAttribute('aria-busy'),
      live: bubble.getAttribute('aria-live'),
      text: bubble.textContent.trim(),
      dotCount: dots.length,
      dots: dots.map((dot) => {
        const style = getComputedStyle(dot);
        const rect = dot.getBoundingClientRect();
        return {
          width: rect.width,
          height: rect.height,
          animationName: style.animationName,
          animationDuration: parseFloat(style.animationDuration),
          animationDelay: parseFloat(style.animationDelay),
          animationIterationCount: style.animationIterationCount,
        };
      }),
    };
  });

  assert.equal(typing.busy, 'true');
  assert.equal(typing.live, 'polite');
  assert.equal(typing.text, 'Vacay Keepsake');
  assert.equal(typing.dotCount, 3);
  for (const [idx, dot] of typing.dots.entries()) {
    assert.ok(dot.width > 0 && dot.height > 0, `dot ${idx + 1} visible`);
    assert.equal(dot.animationName, 'vk-typing-dot');
    assert.ok(dot.animationDuration > 0);
    assert.equal(dot.animationIterationCount, 'infinite');
  }
  assert.ok(
    typing.dots[0].animationDelay < typing.dots[1].animationDelay
      && typing.dots[1].animationDelay < typing.dots[2].animationDelay,
    `staggered delays (${typing.dots.map((d) => d.animationDelay).join(', ')})`,
  );

  const samples = [];
  for (let i = 0; i < 6; i += 1) {
    samples.push(await page.evaluate(() => (
      [...document.querySelectorAll('#tsTyping .typing-dot')].map((dot) => Number(getComputedStyle(dot).opacity))
    )));
    await page.waitForTimeout(120);
  }
  const ranges = [0, 1, 2].map((idx) => {
    const values = samples.map((sample) => sample[idx]);
    return Math.max(...values) - Math.min(...values);
  });
  assert.ok(ranges.some((range) => range > 0.2), 'dots animate opacity while pending');
  assert.ok(samples.some((sample) => Math.max(...sample) - Math.min(...sample) > 0.15), 'dots animate out of phase');

  await page.emulateMedia({ reducedMotion: 'reduce' });
  const reduced = await page.evaluate(() => (
    [...document.querySelectorAll('#tsTyping .typing-dot')].map((dot) => {
      const style = getComputedStyle(dot);
      return { animationName: style.animationName, opacity: Number(style.opacity) };
    })
  ));
  assert.equal(reduced.length, 3);
  assert.ok(reduced.every((dot) => dot.animationName === 'none' && dot.opacity >= 0.5));

  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const resumed = await page.evaluate(() => (
    [...document.querySelectorAll('#tsTyping .typing-dot')].map((dot) => getComputedStyle(dot).animationName)
  ));
  assert.ok(resumed.every((name) => name === 'vk-typing-dot'));

  releaseReply();
  await page.waitForFunction(() => !document.getElementById('tsTyping') && document.body.innerText.includes('build your Kyoto plan'));
  assert.equal(await page.locator('#tsTyping').count(), 0);
  assert.deepEqual(errors, []);
  await page.close();
} finally {
  releaseReply?.();
  await browser.close();
  await new Promise((resolve) => server.close(resolve));
}

console.log('ok - VK animated sequential typing dots');
