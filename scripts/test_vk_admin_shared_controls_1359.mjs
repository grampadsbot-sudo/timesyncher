#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LocalVkAdminStore } from '../src/vacation/vk-admin-review-storage.mjs';
import { startVkAdminLocalServer } from './qa/vk-admin-local-server.mjs';
import { loadVkAdminPlaywright } from './qa/vk-admin-playwright.mjs';

const tripOne = '13590000-0000-0000-0000-000000000001';
const tripTwo = '13590000-0000-0000-0000-000000000002';
const tripThree = '13590000-0000-0000-0000-000000000003';
const nowIso = '2026-12-25T18:00:00.000Z';
const vacations = [
  { trip_id: tripOne, title: 'Autumn Kyoto', destination: 'Kyoto, Japan', customer_id: 'fixture-cust-1', display_name: 'Elena Martinez', customer_email: 'fixture-one@gmail.com', created_at: nowIso },
  { trip_id: tripTwo, title: 'Summer Reykjavik', destination: 'Reykjavik, Iceland', customer_id: 'fixture-cust-2', display_name: 'Noah Patel', customer_email: 'fixture-two@gmail.com', created_at: '2026-12-24T18:00:00.000Z' },
  { trip_id: tripThree, title: 'Winter Quebec', destination: 'Quebec City, Canada', customer_id: 'fixture-cust-3', display_name: 'Ana Silva', customer_email: 'fixture-three@gmail.com', created_at: '2026-12-23T18:00:00.000Z' },
];

const db = async (parts, id) => {
  const query = parts.join('?');
  if (query.includes('from transcript_turns')) return [];
  if (query.includes('from onboarding_clicks') || query.includes('from onboarding_sessions')) return [];
  if (query.includes('lower(c.email) like')) return vacations.filter((row) => row.customer_email?.includes(id.split('%')[1]));
  if (query.includes('from trips where customer_id')) return vacations.filter((row) => row.customer_id === id);
  if (query.includes('from trips')) return id ? vacations.filter((row) => row.trip_id === id) : vacations;
  throw new Error(`Unknown fixture query: ${query}`);
};

const storeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vk-admin-1359-store-'));
const LOGIN = 'fixture-admin-1359-login';
process.env.VK_ADMIN_LOGIN = LOGIN;
process.env.VK_ADMIN_SESSION_SECRET = 'fixture-admin-1359-secret';
delete process.env.VERCEL_ENV;

const { chromium } = loadVkAdminPlaywright();
const server = await startVkAdminLocalServer({ adminDatabase: () => db, adminStore: () => new LocalVkAdminStore(storeDir) });
const browser = await chromium.launch({ headless: true });

const rowBox = (page, tripId) => page.locator(`[data-select-run="${tripId}"]`);
const bulkButton = (page) => page.locator('[data-bulk-delete="customers"]');

try {
  for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 900 }]) {
    fs.rmSync(storeDir, { recursive: true, force: true });
    fs.mkdirSync(storeDir, { recursive: true });
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(String(error)));

    await page.goto(`${server.base}/vacation-app/admin`);
    await page.fill('#adminLoginInput', LOGIN);
    await page.click('#adminLogin button[type="submit"]');
    await page.waitForSelector('#sitePane[data-kind="customers"] [data-admin-customers="1"] .admin-group');
    assert.equal(await page.locator('#root').getAttribute('data-admin-app'), 'timesyncher');
    assert.ok(await page.locator('#root').evaluate((el) => el.classList.contains('vk-admin')), 'shell brand class from the VK app config');

    assert.equal(await page.locator('[data-section-head="customers"]').count(), 1, 'shared section head renders once');
    assert.equal(await page.locator('[data-select-run]').count(), 3, 'one shared row checkbox per customer');
    assert.equal(await bulkButton(page).isDisabled(), true, 'bulk delete starts disabled');

    await rowBox(page, tripOne).check();
    await rowBox(page, tripTwo).check();
    assert.equal(await bulkButton(page).isDisabled(), false);
    assert.equal(await page.locator('[data-section-selected-count]').textContent(), '2');
    assert.equal(await page.locator('[data-select-all="customers"]').evaluate((el) => el.indeterminate), true, 'partial selection shows indeterminate');

    await bulkButton(page).click();
    await page.waitForSelector('[data-confirm-action="bulk-delete"][data-bulk-delete-count="2"]');
    assert.equal(await page.locator('#adminConfirmTitle').textContent(), 'Delete 2 customers?');
    await page.click('[data-confirm-cancel]');
    await page.waitForSelector('[data-confirm-dialog]', { state: 'detached' });
    assert.equal(await rowBox(page, tripOne).isChecked(), true, 'cancel keeps the selection');

    await page.locator('[data-select-all="customers"]').check();
    assert.equal(await page.locator('[data-section-selected-count]').textContent(), '3');
    await page.locator('[data-select-all="customers"]').uncheck();
    assert.equal(await page.locator('[data-section-selected-count]').count(), 0);
    assert.equal(await bulkButton(page).isDisabled(), true);

    for (const name of ['Elena Martinez', 'Noah Patel']) {
      await page.getByRole('button', { name: `Open ${name}`, exact: true }).click();
      await page.waitForSelector('#sitePane[data-kind="dialog"]');
      await page.click('#tripButton');
      await page.click('[data-trip-id="all"]');
      await page.waitForSelector('#sitePane[data-kind="customers"] [data-admin-customers="1"]');
    }
    await page.click('#tripButton');
    const elenaRemove = page.getByRole('button', { name: 'Remove Elena Martinez from dropdown', exact: true });
    assert.equal(await elenaRemove.count(), 1, 'per-customer close comes from the shared helper');
    await elenaRemove.click();
    await page.waitForSelector(`[data-run-group="${tripOne}"]`, { state: 'detached' });
    assert.equal(await page.locator(`[data-run-group="${tripTwo}"]`).count(), 1, 'other opened customer stays');
    assert.ok(await page.locator('#vacationDropdown').evaluate((el) => el.classList.contains('open')), 'menu stays open after close');
    await page.reload();
    await page.waitForSelector('#sitePane[data-kind="customers"] [data-admin-customers="1"]');
    assert.equal(await page.locator(`[data-run-group="${tripOne}"]`).count(), 0, 'close persists in the admin session');
    assert.equal(await page.locator(`[data-run-group="${tripTwo}"]`).count(), 1);

    await rowBox(page, tripOne).check();
    await rowBox(page, tripTwo).check();
    await bulkButton(page).click();
    await page.waitForSelector('[data-confirm-action="bulk-delete"]');
    await page.click('[data-confirm-accept]');
    await page.waitForSelector('[data-confirm-dialog]', { state: 'detached' });
    await page.waitForFunction((ids) => ids.every((id) => !document.querySelector(`#sitePane [data-trip-group="${id}"]`)), [tripOne, tripTwo]);
    assert.equal(await page.locator(`#sitePane [data-trip-group="${tripThree}"]`).count(), 1, 'unselected customer stays');
    assert.equal(await page.locator(`[data-run-group="${tripTwo}"]`).count(), 0, 'deleted run leaves the opened list');
    assert.match(await page.locator('.admin-show-deleted').textContent(), /Show deleted \(2\)/);
    await page.locator('[data-show-deleted]').check();
    await page.waitForSelector(`#sitePane [data-trip-group="${tripOne}"][data-deleted="1"]`);
    assert.equal(await rowBox(page, tripOne).count(), 0, 'deleted rows are not selectable');

    assert.deepEqual(pageErrors, []);
    await context.close();
  }
} finally {
  await browser.close();
  await server.close();
  fs.rmSync(storeDir, { recursive: true, force: true });
}

console.log('ok - VK admin shared bulk select/delete and per-customer close (#1359)');
