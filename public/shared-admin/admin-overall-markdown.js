// Safe Markdown rendering and line diffs for the Admin Overall analysis view.
const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}[c]));

function inlineMd(escaped) {
  return escaped
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/__([^_]+)__/g, '<strong>$1</strong>');
}

function headingText(line) {
  const hashed = /^(#{1,6})\s+(.+)$/.exec(line);
  if (hashed) return hashed[2].replace(/^\*\*|\*\*$/g, '').trim();
  const bold = /^\*\*([^*]+)\*\*:?\s*$/.exec(line);
  return bold ? bold[1].trim() : '';
}

export function renderOverallMarkdown(text) {
  const raw = String(text || '').replace(/\r\n/g, '\n').trim();
  if (!raw) return '';
  const lines = raw.split('\n');
  const html = [];
  let list = null;
  const closeList = () => {
    if (!list) return;
    html.push(list === 'ol' ? '</ol>' : '</ul>');
    list = null;
  };
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      closeList();
      continue;
    }
    const heading = headingText(trimmed);
    if (heading) {
      closeList();
      html.push(`<h3 class="admin-overall-heading">${inlineMd(esc(heading))}</h3>`);
      continue;
    }
    const numbered = /^(\d+)[.)]\s+(.+)$/.exec(trimmed);
    if (numbered) {
      if (list !== 'ol') {
        closeList();
        html.push('<ol class="admin-overall-list">');
        list = 'ol';
      }
      html.push(`<li>${inlineMd(esc(numbered[2]))}</li>`);
      continue;
    }
    const bullet = /^[-*]\s+(.+)$/.exec(trimmed);
    if (bullet) {
      if (list !== 'ul') {
        closeList();
        html.push('<ul class="admin-overall-list">');
        list = 'ul';
      }
      html.push(`<li>${inlineMd(esc(bullet[1]))}</li>`);
      continue;
    }
    closeList();
    html.push(`<p>${inlineMd(esc(trimmed))}</p>`);
  }
  closeList();
  return html.join('');
}

function lcsTable(a, b) {
  const rows = a.length;
  const cols = b.length;
  const dp = Array.from({ length: rows + 1 }, () => Array(cols + 1).fill(0));
  for (let i = rows - 1; i >= 0; i -= 1) {
    for (let j = cols - 1; j >= 0; j -= 1) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  return dp;
}

function diffLines(before, after) {
  const a = String(before || '').replace(/\r\n/g, '\n').split('\n');
  const b = String(after || '').replace(/\r\n/g, '\n').split('\n');
  const dp = lcsTable(a, b);
  const out = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      out.push({ kind: 'same', text: a[i] });
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({ kind: 'removed', text: a[i] });
      i += 1;
    } else {
      out.push({ kind: 'added', text: b[j] });
      j += 1;
    }
  }
  while (i < a.length) {
    out.push({ kind: 'removed', text: a[i] });
    i += 1;
  }
  while (j < b.length) {
    out.push({ kind: 'added', text: b[j] });
    j += 1;
  }
  return out;
}

export function diffHtml(before, after, label) {
  const rows = diffLines(before, after);
  if (!String(before || '').trim() && !String(after || '').trim()) {
    return `<p class="admin-meta" data-overall-diff-empty="${esc(label)}">No ${esc(label)} text is saved for this comparison.</p>`;
  }
  return `<div class="admin-overall-diff" data-overall-diff="${esc(label)}">${rows.map((row) => {
    const mark = row.kind === 'added' ? '+' : row.kind === 'removed' ? '−' : ' ';
    return `<div class="admin-overall-diff-line" data-diff-kind="${row.kind}"><span aria-hidden="true">${mark}</span> ${esc(row.text) || '&nbsp;'}</div>`;
  }).join('')}</div>`;
}
