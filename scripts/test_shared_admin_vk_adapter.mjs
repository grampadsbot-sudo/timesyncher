import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MANIFEST, SHARED_FILES, checkLocal, compareWith, copyTo, manifestText } from './shared-admin-sync.mjs';
import { SHARED_ADMIN_VIEWS, SHARED_MANAGEMENT_CONTROLS, validateAdminAppConfig } from '../public/shared-admin/admin-app-config.js';
import { VK_ADMIN_PRESET } from '../public/shared-admin/admin-app-presets.js';
import {
  VK_ADMIN_APP, VK_ADMIN_TRIGGER_LABELS, VK_SHARED_VIEW_RENDERERS, vkAdminShell, vkAdminUnboundSharedViews, vkAdminViewId, vkAdminViews,
} from '../public/vk-admin-app-config.js';
import { createVkAdminHandler } from '../routes/vk-admin.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const read = (rel) => fs.readFileSync(path.join(root, rel));
const UPSTREAM_MANIFEST_SHA256 = 'd55f2c85e818936d483ea92e67b31a31a86fdf03f7fbd7c0eeafa22927d208fc';

assert.deepEqual(checkLocal(root), [], 'shared Admin copy matches its manifest');
assert.equal(read(MANIFEST).toString('utf8'), manifestText(root), 'manifest is current');
assert.equal(createHash('sha256').update(read(MANIFEST)).digest('hex'), UPSTREAM_MANIFEST_SHA256, 'manifest matches business-signal-ai preview 65db446');
const listed = SHARED_FILES.filter((f) => f.startsWith('public/shared-admin/')).map((f) => path.basename(f)).sort();
const onDisk = fs.readdirSync(path.join(root, 'public/shared-admin')).filter((f) => f !== 'SHA256SUMS').sort();
assert.deepEqual(listed, onDisk, 'every public/shared-admin/ file is in the sync manifest');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shared-admin-'));
try {
  copyTo(tmp, root);
  assert.deepEqual(checkLocal(tmp), [], 'copied tree passes the manifest check');
  assert.deepEqual(await compareWith(tmp, root), { found: true, problems: [] }, 'copy is byte-identical');
  fs.appendFileSync(path.join(tmp, 'public/shared-admin/admin-app-config.js'), '\nexport const drift = 1;\n');
  assert.deepEqual(checkLocal(tmp), [`public/shared-admin/admin-app-config.js differs from ${MANIFEST}`], 'edited copy fails the manifest check');
  assert.ok((await compareWith(tmp, root)).problems.some((p) => p.includes('admin-app-config.js differs')), 'edited copy fails the byte compare');
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

assert.deepEqual(validateAdminAppConfig(VK_ADMIN_APP), [], 'VK config passes the shared contract');
assert.ok(Object.isFrozen(VK_ADMIN_APP) && Object.isFrozen(VK_ADMIN_APP.sections), 'VK config is frozen');
assert.equal(VK_ADMIN_APP.appId, VK_ADMIN_PRESET.appId);
assert.equal(VK_ADMIN_APP.theme.brandClass, 'vk-admin');
for (const control of SHARED_MANAGEMENT_CONTROLS) assert.equal(VK_ADMIN_APP.management[control], true, `VK turns on ${control}`);
const kinds = VK_ADMIN_APP.sections.map((s) => s.kind);
for (const view of SHARED_ADMIN_VIEWS) assert.ok(kinds.includes(view.kind), `VK lists shared view ${view.kind}`);
for (const d of VK_ADMIN_PRESET.deliverables) assert.ok(VK_ADMIN_APP.deliverables.some((v) => v.kind === d.kind && v.renderer === d.renderer), `VK keeps preset deliverable ${d.kind}`);
assert.ok(!VK_ADMIN_APP.deliverables.some((d) => ['report', 'video', 'summary'].includes(d.kind)), 'no AI Scan deliverables');
for (const value of Object.values(VK_ADMIN_APP.api)) assert.match(value, /^\/api\/admin\/[a-z-]+$/);

assert.deepEqual(vkAdminViews().map(([view, label]) => [view, label]), [
  ['dialog', 'Dialog'], ['conversation', 'Conversation'], ['turns', 'Turns'], ['travel-summary', 'Vacation Summary'], ['feedback', 'Feedback & QA'],
  ['trip', 'Vacation site'], ['keepsake', 'Keepsake'], ['onboarding', 'Onboarding'], ['captures', 'Chat screenshots'], ['vacations', 'All vacations'],
], 'VK view menu comes from the shared config in VK order');
assert.equal(vkAdminViewId('managers'), 'conversation');
assert.equal(vkAdminViewId('itinerary'), 'trip');
assert.equal(vkAdminViewId('mystery'), '');
assert.deepEqual(Object.keys(VK_SHARED_VIEW_RENDERERS).filter((k) => !kinds.includes(k)), [], 'bound shared views are all sections');
assert.deepEqual(vkAdminUnboundSharedViews(), ['answers', 'run-analysis', 'overall-analysis', 'research-analysis', 'mobile-journey']);
assert.equal(VK_ADMIN_TRIGGER_LABELS.feedback, 'Feedback');
const shell = vkAdminShell();
assert.equal(shell.brandClass, 'vk-admin');
assert.deepEqual(shell.views, vkAdminViews());
for (const name of ['bindBulkSelect', 'bulkDeleteConfirmHtml', 'pruneSelectedIds', 'rowSelectHtml', 'sectionHeadHtml', 'openedRemoveButtonHtml', 'remainingOpenedAfterClear']) {
  assert.equal(typeof shell.controls[name], 'function', `shell hands VK Admin the shared ${name}`);
}
assert.match(shell.controls.openedRemoveButtonHtml({ runId: 't1', business: 'Ana', esc: String }), /data-remove-opened="t1" aria-label="Remove Ana from dropdown"/);

const handler = createVkAdminHandler();
const res = { statusCode: 0, headers: {}, body: '', setHeader(k, v) { this.headers[k.toLowerCase()] = v; }, end(b) { this.body = String(b ?? ''); } };
await handler({ method: 'GET', url: '/vacation-app/admin', headers: { host: 'localhost' }, query: {} }, res);
assert.equal(res.statusCode, 200, 'admin page renders');
assert.match(res.body, /<script type="module">import \{ vkAdminShell \} from '\/vk-admin-app-config\.js'; window\.startVkAdminReview\(document\.getElementById\('root'\), vkAdminShell\(\)\);<\/script>/);
assert.doesNotMatch(res.body, /<script>window\.startVkAdminReview/, 'no second bootstrap path');
const reviewJs = read('public/vk-admin-review.js').toString('utf8');
assert.doesNotMatch(reviewJs, /\['dialog', 'Dialog'\]/, 'VK view list lives only in the app config adapter');
console.log('test_shared_admin_vk_adapter: ok');
