export const VK_VISIBLE_NAME = 'Vacay Keepsake';
const VK_ICON_SRC = '/brand/vk-icon.svg';
const VK_LOCKUP_PNG = '/brand/vk-lockup.png';

const ICON_INNER = `<img class="vk-wordmark-icon vk-book-logo" src="${VK_ICON_SRC}" alt="" width="31" height="33" />`;
const TEXT_INNER = '<span class="vk-wordmark-text"><span class="vk-wordmark-name vk-print-wordmark">vacay <em>keepsake</em></span><span class="vk-wordmark-tag">The art of remembering</span></span>';

function vkWordmarkInner() {
  return `${ICON_INNER}${TEXT_INNER}`;
}

export function vkWordmarkHtml({
  href = '/',
  compact = false,
  onDark = false,
  linked = true,
  extraClass = '',
  attrs = '',
} = {}) {
  const classes = ['vk-wordmark', compact ? 'compact' : '', onDark ? 'vk-wordmark-ondark' : '', extraClass]
    .filter(Boolean)
    .join(' ');
  const extra = attrs ? ` ${attrs}` : '';
  const inner = vkWordmarkInner();
  if (!linked) {
    return `<div class="${classes}" role="img" aria-label="${VK_VISIBLE_NAME}"${extra}>${inner}</div>`;
  }
  return `<a class="${classes}" href="${href}" aria-label="Vacay Keepsake home"${extra}>${inner}</a>`;
}

export const VK_PRINT_LAST_LOCKUP_INNER = '<span class="vk-wordmark compact" style="display:inline-flex;align-items:center;gap:10px;color:#192420"><img class="vk-wordmark-icon vk-book-logo" src="/brand/vk-icon.svg" alt="" width="26" height="28" style="font-size:19px;transform:translateY(0.17em)" /><span class="vk-wordmark-text" style="display:flex;flex-direction:column;line-height:1;text-align:left"><span class="vk-wordmark-name vk-print-wordmark" style="font-family:Literata,Georgia,serif;font-size:19px;font-weight:500;letter-spacing:-0.02em;white-space:nowrap">vacay <em style="font-style:italic;font-weight:400">keepsake</em></span><span class="vk-wordmark-tag" style="display:block;margin-top:3px;margin-right:-0.08em;font-family:&quot;Source Sans 3&quot;,Arial,sans-serif;font-size:11px;font-weight:600;letter-spacing:0.08em;text-transform:uppercase;color:#41504A;white-space:nowrap">The art of remembering</span></span></span>';

function vkSiteBase(env = process.env) {
  return String(env.TIMESYNCHER_SITE_BASE_URL || env.SITE_BASE_URL || 'https://www.timesyncher.com').replace(/\/+$/, '');
}

export function vkEmailLockupHtml(env = process.env) {
  const src = `${vkSiteBase(env)}${VK_LOCKUP_PNG}`;
  return `<img src="${src}" alt="Vacay Keepsake" width="215" height="49" style="display:block;border:0;outline:none;text-decoration:none;height:auto;max-width:280px;margin:0 0 20px;background:#f7efd9;border-radius:12px" />`;
}

export const VK_HEADER_LOCKUP_JSX = 'n.jsx("img",{className:"vk-wordmark-icon",src:"/brand/vk-icon.svg",alt:"",width:26,height:28,style:{flex:"0 0 auto",width:26,height:28,fontSize:19,transform:"translateY(0.17em)"}}),n.jsxs("span",{className:"vk-wordmark-text",style:{display:"flex",flexDirection:"column",lineHeight:1,minWidth:0},children:[n.jsxs("span",{className:"vk-print-wordmark vk-wordmark-name",style:{fontFamily:"Literata, Georgia, serif",fontSize:19,fontWeight:500,letterSpacing:"-0.02em",lineHeight:1,whiteSpace:"nowrap"},children:["vacay ",n.jsx("em",{style:{fontStyle:"italic",fontWeight:400},children:"keepsake"})]}),n.jsx("span",{className:"vk-wordmark-tag",style:{display:"block",marginTop:3,marginRight:"-0.08em",fontFamily:"Source Sans 3, Arial, sans-serif",fontSize:11,fontWeight:600,letterSpacing:"0.08em",lineHeight:1,textTransform:"uppercase",color:"#41504A",whiteSpace:"nowrap"},children:"The art of remembering"})]})';
