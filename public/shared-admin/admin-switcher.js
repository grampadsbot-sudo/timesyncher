// Shared Admin run switcher helpers (AI Scan + VK Admin):
// - model version / family formatting (no hard-coded concrete model IDs)
// - short Pacific/Honolulu timestamp or short scan ID
// - collision-free group header labels for multiple runs of the same business
// - ?scan=<id>&view=<view> deep-link parsing and serialization

const FAMILY_LABELS = {
  gemini: 'Gemini',
  claude: 'Claude',
  gpt: 'GPT',
  grok: 'Grok',
};

const FAMILY_ONLY_RE = /^(?:gemini|claude|gpt|grok)$/i;
const PROVIDER_PREFIX_RE = /^(?:anthropic|openai|google|x-ai|xai|openrouter)\//i;
const TRAILING_EFFORT_RE = /-(?:high|medium|low|default|latest)$/i;
const TRAILING_DATE_RE = /-20\d{6}$/;
const PAREN_MODEL_RE = /\(([^()]+)\)/g;
const RAN_ON_RE = /\bran on\s+([A-Za-z0-9._\-\s]+)/i;

function clean(value) {
  return String(value ?? '').trim();
}

export function runModelFamilyLabel(raw) {
  const s = clean(raw);
  if (!s) return '';
  if (/gemini/i.test(s)) return 'Gemini';
  if (/claude|anthropic/i.test(s)) return 'Claude';
  if (/gpt|openai|codex/i.test(s)) return 'GPT';
  if (/grok|xai/i.test(s)) return 'Grok';
  return '';
}

function titleToken(token) {
  if (!token) return '';
  if (/^[0-9]+(?:\.[0-9]+)*$/.test(token)) return token;
  const lower = token.toLowerCase();
  if (lower === 'gpt') return 'GPT';
  if (lower === 'ai') return 'AI';
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

function mergeNumericTokens(tokens) {
  const out = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const cur = tokens[i];
    const next = tokens[i + 1];
    if (/^\d{1,2}$/.test(cur) && /^\d{1,2}$/.test(next || '')) {
      out.push(`${cur}.${next}`);
      i += 1;
    } else {
      out.push(cur);
    }
  }
  return out;
}

function formatConcreteModelId(raw) {
  let s = clean(raw);
  if (!s) return '';
  s = s.replace(PROVIDER_PREFIX_RE, '').trim();
  if (!s) return '';

  // Already a clean human-readable version label (e.g. family + version/variant).
  if (/\s/.test(s)) {
    if (
      /^[A-Za-z0-9.\-\s]+$/.test(s)
      && /^(?:gemini|claude|gpt|grok)\b/i.test(s)
      && !FAMILY_ONLY_RE.test(s)
      && /(?:\d|\b(?:opus|sonnet|haiku|neon|argon|pro|flash|lite|astra|sol|mini|nano|max)\b)/i.test(s)
    ) {
      const normalized = s.replace(/\s+/g, ' ').trim();
      if (/^gpt\s+\d/i.test(normalized)) {
        return normalized.replace(/^gpt\s+/i, 'GPT-');
      }
      return normalized;
    }
    return '';
  }

  const fam = runModelFamilyLabel(s);
  if (!fam) return '';
  if (FAMILY_ONLY_RE.test(s)) return '';

  let slug = s;
  let prev = '';
  while (slug !== prev) {
    prev = slug;
    slug = slug.replace(TRAILING_DATE_RE, '').replace(TRAILING_EFFORT_RE, '');
  }

  const parts = slug.split(/[-_]+/).filter(Boolean);
  if (parts.length <= 1) return '';
  const head = parts[0].toLowerCase();
  const rest = mergeNumericTokens(parts.slice(1));
  if (!rest.length) return '';

  if (head === 'gpt') {
    const [first, ...tail] = rest;
    if (/^\d/.test(first)) {
      const suffix = tail.map(titleToken).join(' ');
      return suffix ? `GPT-${first} ${suffix}` : `GPT-${first}`;
    }
    return `GPT ${rest.map(titleToken).join(' ')}`;
  }

  const familyHead = FAMILY_LABELS[head] || fam;
  return `${familyHead} ${rest.map(titleToken).join(' ')}`.trim();
}

function extractSpecificFromFreeText(raw) {
  const s = clean(raw);
  if (!s) return '';
  const ranOn = s.match(RAN_ON_RE);
  if (ranOn) {
    const formatted = formatConcreteModelId(ranOn[1]);
    if (formatted) return formatted;
  }
  PAREN_MODEL_RE.lastIndex = 0;
  let match;
  while ((match = PAREN_MODEL_RE.exec(s)) !== null) {
    const formatted = formatConcreteModelId(match[1]);
    if (formatted) return formatted;
  }
  return formatConcreteModelId(s);
}

export function runModelDisplayLabel(run) {
  if (!run || typeof run !== 'object') return '';
  const concreteCandidates = [
    run.e2eModel?.model,
    run.e2eModel?.replyModel,
    run.e2eModel?.writerModel,
    run.conversationModelMeta?.model,
    ...(Array.isArray(run.conversationModelMeta?.models) ? run.conversationModelMeta.models : []),
    typeof run.conversationModel === 'string' ? run.conversationModel : run.conversationModel?.model,
    run.writerModel?.model,
    ...(Array.isArray(run.writerModel?.models) ? run.writerModel.models : []),
    ...(Array.isArray(run.telemetrySummary?.models) ? run.telemetrySummary.models : []),
    ...(Array.isArray(run.telemetry?.models) ? run.telemetry.models : []),
    ...(Array.isArray(run.writerTelemetry) ? run.writerTelemetry.map((entry) => entry?.model) : []),
    run.report?.versions?.[0]?.model,
    run.conversationModelLabel,
    run.writer,
    run.writerModel?.label,
  ];
  for (const candidate of concreteCandidates) {
    const specific = extractSpecificFromFreeText(candidate);
    if (specific) return specific;
  }

  const familyCandidates = [
    run.e2eModel?.family,
    run.conversationModelMeta?.family,
    run.conversationModelLabel,
    typeof run.conversationModel === 'string' ? run.conversationModel : run.conversationModel?.family,
    run.writerModel?.family,
    run.telemetrySummary?.models?.[0],
    run.telemetry?.models?.[0],
    run.writer,
  ];
  for (const candidate of familyCandidates) {
    const fam = runModelFamilyLabel(candidate);
    if (fam) return fam;
  }

  const explicit = clean(run.conversationModelLabel);
  if (explicit) return explicit;
  const writer = clean(run.writer);
  if (writer) return writer;
  return '';
}

function formatShortHst(iso) {
  const ms = Date.parse(iso || '');
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Pacific/Honolulu',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).formatToParts(ms);
  const pick = (type) => parts.find((part) => part.type === type)?.value || '';
  const month = pick('month');
  const day = pick('day');
  const hour = pick('hour');
  const minute = pick('minute');
  const dayPeriod = pick('dayPeriod');
  if (!month || !day || !hour || !minute) return '';
  return `${month} ${day} ${hour}:${minute}${dayPeriod ? ` ${dayPeriod}` : ''}`;
}

function shortScanId(id) {
  const raw = clean(id);
  if (!raw) return '';
  const trimmed = raw.replace(/^scan[_-]/i, '');
  const base = trimmed || raw;
  if (base.length <= 10) return `#${base}`;
  return `#${base.slice(-8)}`;
}

export function runTimeOrIdLabel(run) {
  if (!run || typeof run !== 'object') return '';
  const timestamps = [
    run.sortAt,
    run.createdAt,
    run.scanFinishedAt,
    run.review?.scanFinishedAt,
    run.report?.versions?.[0]?.producedAt,
  ];
  for (const ts of timestamps) {
    const formatted = formatShortHst(ts);
    if (formatted) return formatted;
  }
  return shortScanId(run.id);
}

export function buildGroupHeaderMeta(groups, customerLabelFor) {
  const entries = groups.map((group) => {
    const run = group.activeRun;
    const business = customerLabelFor(run);
    const model = runModelDisplayLabel(run);
    const timeOrId = runTimeOrIdLabel(run);
    return {
      key: group.key,
      runId: clean(run?.id),
      business,
      model,
      timeOrId,
      signature: `${business.toLowerCase()}||${model.toLowerCase()}||${timeOrId.toLowerCase()}`,
    };
  });

  const counts = new Map();
  for (const entry of entries) {
    counts.set(entry.signature, (counts.get(entry.signature) || 0) + 1);
  }

  const byKey = new Map();
  const rendered = new Map();
  for (const entry of entries) {
    let timeOrId = entry.timeOrId;
    if ((counts.get(entry.signature) || 0) > 1) {
      const sid = shortScanId(entry.runId);
      if (sid && !timeOrId.includes(sid)) {
        timeOrId = timeOrId ? `${timeOrId} ${sid}` : sid;
      } else if (entry.runId && !timeOrId.includes(entry.runId)) {
        timeOrId = timeOrId ? `${timeOrId} #${entry.runId}` : `#${entry.runId}`;
      }
    }
    const finalSig = `${entry.business.toLowerCase()}||${entry.model.toLowerCase()}||${timeOrId.toLowerCase()}`;
    if (rendered.has(finalSig) && entry.runId) {
      timeOrId = timeOrId ? `${timeOrId} #${entry.runId}` : `#${entry.runId}`;
    }
    rendered.set(`${entry.business.toLowerCase()}||${entry.model.toLowerCase()}||${timeOrId.toLowerCase()}`, true);
    byKey.set(entry.key, {
      business: entry.business,
      model: entry.model,
      timeOrId,
    });
  }
  return byKey;
}

const VIEW_PARAM_MAP = {
  answers: { kind: 'answers', media: 'pdf' },
  dialog: { kind: 'dialog', media: 'pdf' },
  conversation: { kind: 'managers', media: 'pdf' },
  managers: { kind: 'managers', media: 'pdf' },
  analysis: { kind: 'run-analysis', media: 'pdf' },
  'run-analysis': { kind: 'run-analysis', media: 'pdf' },
  'overall-analysis': { kind: 'overall-analysis', media: 'pdf' },
  'research-analysis': { kind: 'research-analysis', media: 'pdf' },
  onboarding: { kind: 'onboarding', media: 'pdf' },
  captures: { kind: 'captures', media: 'pdf' },
  screenshots: { kind: 'captures', media: 'pdf' },
  report: { kind: 'report', media: 'pdf' },
  summary: { kind: 'report', media: 'summary' },
  'summary-pdf': { kind: 'report', media: 'summary' },
  video: { kind: 'report', media: 'video' },
  'mobile-journey': { kind: 'mobile-journey', media: 'pdf' },
  feedback: { kind: 'feedback', media: 'pdf' },
  compare: { kind: 'compare', media: 'pdf' },
};

export function parseAdminDeepLink(search = '') {
  const params = new URLSearchParams(String(search || ''));
  const scan = clean(params.get('scan'));
  if (!scan) return null;
  const rawView = clean(params.get('view')).toLowerCase();
  const mapped = VIEW_PARAM_MAP[rawView] || { kind: 'answers', media: 'pdf' };
  return {
    scanId: scan,
    kind: mapped.kind,
    media: mapped.media,
  };
}

export function buildAdminUrlForView(currentHref, { runId = '', kind = 'all', media = 'pdf' } = {}) {
  const url = new URL(currentHref);
  if (!runId || kind === 'all' || kind === 'campaign' || kind === 'feedback-all') {
    url.searchParams.delete('scan');
    url.searchParams.delete('view');
  } else {
    url.searchParams.set('scan', runId);
    let viewParam = kind;
    if (kind === 'report' && media === 'video') viewParam = 'video';
    else if (kind === 'report' && media === 'summary') viewParam = 'summary';
    else if (kind === 'managers') viewParam = 'conversation';
    else if (kind === 'run-analysis') viewParam = 'analysis';
    url.searchParams.set('view', viewParam);
  }
  return `${url.pathname}${url.search}${url.hash}`;
}
