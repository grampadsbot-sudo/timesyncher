import { buildSha } from '../../routes/version.mjs';
import { vkWordmarkHtml } from '../vacation/vk-brand-lockup.mjs';

const VK_LOCKUP = vkWordmarkHtml({ onDark: true });
const VK_LOCKUP_HEAD = '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Literata:ital,opsz,wght@0,7..72,500;1,7..72,400&family=Source+Sans+3:wght@600&display=swap" /><link rel="stylesheet" href="/brand/vk-wordmark.css" />';

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function stamped(html) {
  const meta = `<meta name="timesyncher-build" content="${buildSha()}">`;
  return html.replace('<head>', `<head>${meta}`);
}

export function renderAcceptPage(session) {
  const redirect = escapeHtml(String(session.google?.returnUrl || '').trim());
  const collaborator = String(session.clientKey || '').startsWith('vacation-collaborator:')
    || String(session.sessionId || '').startsWith('vacation-collaborator-');
  const intro = collaborator
    ? 'Please review Vacay Keepsake\'s terms and advisory-only limits before joining this vacation chat.'
    : 'Please review Vacay Keepsake\'s terms, privacy, and advisory-only service limits before opening your onboarding conversation.';
  const accessSection = collaborator
    ? ''
    : `<section class="card"><h2>Access policy</h2><pre>${escapeHtml(JSON.stringify(session.google || {}, null, 2))}</pre></section>`;
  return stamped(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Vacay Keepsake Terms & Privacy</title>${VK_LOCKUP_HEAD}<style>body{font-family:system-ui,sans-serif;line-height:1.55;margin:0;background:#0b1020;color:#eef3ff}.shell{max-width:960px;margin:auto;padding:28px 18px}.card{background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.12);border-radius:8px;padding:20px;margin:16px 0}.terms{white-space:pre-wrap;max-height:45vh;overflow:auto;background:#07101f;border:1px solid #2b3758;border-radius:8px;padding:16px}input[type=text]{width:100%;padding:12px;border-radius:8px;border:1px solid #2b3758;background:#07101f;color:#eef3ff}.btn{border:0;border-radius:8px;padding:13px 18px;font-weight:800;background:#7dd3fc;color:#07101f}.muted{color:#bfd0f3}.notice{border-color:rgba(125,211,252,.42);background:rgba(125,211,252,.1)}pre{white-space:pre-wrap;overflow:auto}</style></head><body><main class="shell">${VK_LOCKUP}<h1>Review & continue</h1><p class="muted">${intro}</p><section class="card notice"><h2>Advisory-only service</h2><p>Vacay Keepsake can research, compare, summarize, draft, and organize travel planning. It cannot book, buy, send messages, modify calendars or email, accept third-party terms, cancel, reschedule, or change accounts for you.</p></section><section class="card"><h2>Client</h2><p>${escapeHtml(session.clientLabel)} (${escapeHtml(session.clientKey)})</p><p class="muted">${escapeHtml(session.contact?.email)} · ${escapeHtml(session.contact?.phone)}</p><p>Terms version: <strong>${escapeHtml(session.eula.version)}</strong></p></section><section class="card"><h2>Included assistance</h2><ul>${(session.selectedFunctionality || []).map((f) => `<li>${escapeHtml(String(f).replaceAll('_', ' '))}</li>`).join('')}</ul></section>${accessSection}<section class="card"><h2>Full terms</h2><div class="terms">${escapeHtml(session.eula.text)}</div></section><form id="form" class="card"><h2>Continue</h2><label>Your name<input id="name" required value="${escapeHtml(session.clientLabel || '')}"></label><p><label><input id="agree" type="checkbox" required> I agree to Vacay Keepsake's Terms and Privacy Policy and understand the service is advisory-only.</label></p><button class="btn">Agree and continue</button></form><section id="result" class="card" hidden><h2>Saved</h2><p>Your acceptance receipt was saved server-side. Thank you - Vacay Keepsake has recorded your terms acceptance.</p></section></main><script>const redirectUrl=${JSON.stringify(redirect)};document.getElementById('form').addEventListener('submit', async (e)=>{e.preventDefault(); const r=await fetch('/api/eula?action=accept&sessionId=${encodeURIComponent(session.sessionId)}',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({acceptedByName:document.getElementById('name').value,checkboxConfirmed:document.getElementById('agree').checked})}); const j=await r.json(); if(!j.ok){alert(j.error||'Acceptance failed'); return;} if(j.redirectUrl||redirectUrl){window.location.assign(j.redirectUrl||redirectUrl); return;} document.getElementById('result').hidden=false; document.getElementById('form').hidden=true;});</script></body></html>`);
}

export function renderUnavailableAcceptPage(reason = 'unavailable') {
  const expired = reason === 'expired';
  const title = expired ? 'This review link expired' : 'This review link is unavailable';
  const detail = expired
    ? 'For security, TimeSyncher review links expire. Please use the latest purchase email or ask support@timesyncher.com for a fresh link.'
    : 'Please check the link from your latest TimeSyncher email or contact support@timesyncher.com.';
  return stamped(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)}</title>${VK_LOCKUP_HEAD}<style>body{font-family:system-ui,sans-serif;line-height:1.55;margin:0;background:#0b1020;color:#eef3ff}.shell{max-width:720px;margin:auto;padding:42px 18px}.card{background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.12);border-radius:8px;padding:24px}.muted{color:#bfd0f3}</style></head><body><main class="shell">${VK_LOCKUP}<section class="card"><h1>${escapeHtml(title)}</h1><p class="muted">${escapeHtml(detail)}</p></section></main></body></html>`);
}
