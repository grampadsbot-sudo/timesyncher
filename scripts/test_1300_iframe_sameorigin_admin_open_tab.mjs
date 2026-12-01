#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { LocalVkAdminStore } from '../src/vacation/vk-admin-review-storage.mjs';
import { buildAdminReviewBFixture } from './harness/admin-review-b-fixture.mjs';
import { startVkAdminLocalServer } from './qa/vk-admin-local-server.mjs';
import { loadVkAdminPlaywright } from './qa/vk-admin-playwright.mjs';

const vercel = JSON.parse(await fs.readFile(new URL('../vercel.json', import.meta.url), 'utf8'));

function routeHeadersFor(pathname) {
  const result = {};
  for (const route of vercel.routes || []) {
    if (route.continue !== true || !route.headers) continue;
    const src = route.src.startsWith('^') ? route.src : `^${route.src}$`;
    if (!new RegExp(src).test(pathname)) continue;
    for (const [key, value] of Object.entries(route.headers)) {
      result[key.toLowerCase()] = value;
    }
  }
  return result;
}

function headerRuleFor(pathname) {
  const result = {};
  for (const rule of vercel.headers || []) {
    if (!new RegExp(`^${rule.source}$`).test(pathname)) continue;
    for (const header of rule.headers || []) {
      result[header.key.toLowerCase()] = header.value;
    }
  }
  return result;
}

assert.equal(JSON.stringify(vercel).includes('"DENY"'), false, 'vercel.json must not emit X-Frame-Options: DENY');

const samplePaths = [
  '/',
  '/vacation-app',
  '/vacation-app.html',
  '/vacation-app/admin',
  '/shared/creek-road-week/',
  '/shared/creek-road-week/journey',
  '/api/version',
  '/assets/index-Abcd1234.js',
];
for (const pathname of samplePaths) {
  const fromRoutes = routeHeadersFor(pathname);
  assert.equal(fromRoutes['x-frame-options'], 'SAMEORIGIN', `routes x-frame-options for ${pathname}`);
  assert.equal(fromRoutes['content-security-policy'], "frame-ancestors 'self'", `routes csp for ${pathname}`);
  assert.equal(fromRoutes['x-content-type-options'], 'nosniff', `routes nosniff for ${pathname}`);

  const fromHeaders = headerRuleFor(pathname);
  assert.equal(fromHeaders['x-frame-options'], 'SAMEORIGIN', `headers x-frame-options for ${pathname}`);
  assert.equal(fromHeaders['content-security-policy'], "frame-ancestors 'self'", `headers csp for ${pathname}`);
  assert.equal(fromHeaders['x-content-type-options'], 'nosniff', `headers nosniff for ${pathname}`);
}

const { chromium } = loadVkAdminPlaywright();
const fixturePath = new URL('./fixtures/vk-admin-review/vacation-fixtures.json', import.meta.url);
const [fixtureTrip] = JSON.parse(await fs.readFile(fixturePath, 'utf8')).vacations;
const { db } = buildAdminReviewBFixture(fixtureTrip);
const shareSlug = fixtureTrip.shareSlug;
const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'vk-1300-iframe-open-tab-'));
const LOGIN = 'fixture-admin-sign-in';
process.env.VK_ADMIN_LOGIN = LOGIN;
process.env.VK_ADMIN_SESSION_SECRET = 'fixture-admin-signing-stand-in';
delete process.env.VERCEL_ENV;

const server = await startVkAdminLocalServer({
  adminDatabase: () => db,
  adminStore: () => new LocalVkAdminStore(workspace),
});
const { base } = server;
const browser = await chromium.launch({ headless: true });

try {
  for (const pathname of [
    `/shared/${encodeURIComponent(shareSlug)}/?embed=1`,
    `/shared/${encodeURIComponent(shareSlug)}/journey?style=2&printMode=report&pdfReport=keepsake-style-2`,
  ]) {
    const res = await fetch(`${base}${pathname}`);
    assert.equal(res.status, 200, pathname);
    assert.equal(res.headers.get('x-frame-options'), 'SAMEORIGIN', pathname);
    assert.equal(res.headers.get('content-security-policy'), "frame-ancestors 'self'", pathname);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff', pathname);
  }

  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  try {
    const embedHost = await context.newPage();
    await embedHost.goto(`${base}/vacation-app/admin`);
    await embedHost.setContent(
      `<iframe id="embedSite" src="/shared/${encodeURIComponent(shareSlug)}/?embed=1" style="width:100%;height:700px;border:0"></iframe>`,
    );
    const embedFrame = embedHost.frameLocator('#embedSite');
    await embedFrame.locator('[data-ts-timeline-title]').first().waitFor({ timeout: 40000 });
    const embedText = await embedFrame.locator('body').innerText();
    assert.ok(embedText.trim().length > 0, 'same-origin embedded vacation site must render non-blank content');
    await embedHost.close();

    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    const openMenu = async () => {
      await page.locator('#tripButton').click();
      await page.waitForFunction(() => document.getElementById('vacationDropdown')?.classList.contains('open'));
    };
    const chooseView = async (name) => {
      await openMenu();
      await page.getByRole('option', { name, exact: true }).click();
    };

    await page.goto(`${base}/vacation-app/admin`);
    await page.fill('#adminLoginInput', LOGIN);
    await page.locator('#adminLogin button').click();
    await page.getByRole('checkbox', { name: /Show test customers/ }).check();
    await page.getByRole('button', { name: 'Open Sofia Lopez', exact: true }).click();

    await chooseView('Vacation site');
    const tripFrame = page.frameLocator('[data-trip-frame="1"]');
    await tripFrame.locator('[data-ts-timeline-title]').first().waitFor({ timeout: 40000 });
    assert.ok((await tripFrame.locator('body').innerText()).trim().length > 0, 'admin Vacation site iframe must render non-blank content');

    await openMenu();
    const tripOpenTab = page.locator('#vacationDropdown [data-trip-open-tab="1"]');
    assert.equal(await tripOpenTab.textContent(), 'Open in new tab');
    assert.equal(await tripOpenTab.getAttribute('href'), `/shared/${shareSlug}/`);
    assert.equal(await tripOpenTab.getAttribute('target'), '_blank');
    assert.equal(await tripOpenTab.getAttribute('rel'), 'noopener noreferrer');
    const tripPopupPromise = context.waitForEvent('page');
    await tripOpenTab.click();
    const tripPopup = await tripPopupPromise;
    await tripPopup.waitForLoadState('domcontentloaded');
    assert.equal(new URL(tripPopup.url()).pathname, `/shared/${shareSlug}/`);
    await tripPopup.locator('[data-ts-timeline-title]').first().waitFor({ timeout: 40000 });
    await tripPopup.close();

    await page.route('**/ts-timeline-icon-patch.js', async (route) => {
      await new Promise((resolve) => setTimeout(resolve, 150));
      await route.continue();
    });
    await chooseView('Keepsake');
    const keepsakeFrame = page.frameLocator('[data-keepsake-frame]');
    await keepsakeFrame.locator('[data-ae-print="1"]').first().waitFor({ timeout: 40000, state: 'attached' });
    await page.unroute('**/ts-timeline-icon-patch.js');
    assert.deepEqual(pageErrors, [], 'shared iframe must wait for #root before mounting cached bundle');

    await openMenu();
    const keepsakeOpenTab = page.locator('#vacationDropdown [data-keepsake-open-tab="1"]');
    assert.equal(await keepsakeOpenTab.textContent(), 'Open in new tab');
    const expectedKeepsakeHref = `/shared/${shareSlug}/journey?style=2&printMode=report&pdfReport=keepsake-style-2`;
    assert.equal(await keepsakeOpenTab.getAttribute('href'), expectedKeepsakeHref);
    assert.equal(await keepsakeOpenTab.getAttribute('target'), '_blank');
    assert.equal(await keepsakeOpenTab.getAttribute('rel'), 'noopener noreferrer');
    const keepsakePopupPromise = context.waitForEvent('page');
    await keepsakeOpenTab.click();
    const keepsakePopup = await keepsakePopupPromise;
    await keepsakePopup.waitForLoadState('domcontentloaded');
    const keepsakeUrl = new URL(keepsakePopup.url());
    assert.equal(`${keepsakeUrl.pathname}${keepsakeUrl.search}`, expectedKeepsakeHref);
    await keepsakePopup.locator('[data-ae-print="1"]').first().waitFor({ timeout: 40000, state: 'attached' });
    await keepsakePopup.close();

    await chooseView('All Customers');
    await page.getByRole('button', { name: 'Open Second fixture', exact: true }).click();
    await chooseView('Vacation site');
    await openMenu();
    assert.equal(await page.locator('#vacationDropdown [data-trip-open-tab]').count(), 0);
    await page.keyboard.press('Escape');
    await chooseView('Keepsake');
    await openMenu();
    assert.equal(await page.locator('#vacationDropdown [data-keepsake-open-tab]').count(), 0);
    await page.keyboard.press('Escape');
  } finally {
    await context.close();
  }
} finally {
  await browser.close();
  await server.close();
  await fs.rm(workspace, { recursive: true, force: true });
}

console.log('test_1300_iframe_sameorigin_admin_open_tab: ok');
