// Deterministic signal classifiers for live research analysis (#282):
// - Owner answer hit/miss classification (Confirmed / Corrected or Not applicable / Unanswered / Unclear)
// - Research-driven promise detection and delivery verification
// - Report sources & PDF text matching
// Shared between server and browser — zero Node built-ins.

import {
  GENERIC_PUBLISHER_NAMES,
  cleanText,
  containsPhrase,
  normalizeTitleForMatch,
  normalizeUrlForMatch,
  titlesMatch,
} from './live-research-analysis-text.js';

const GENERIC_TITLE_TOKENS = new Set([
  'best', 'top', 'guide', 'list', 'reviews', 'review', 'near', 'phoenix',
  'mesa', 'scottsdale', 'tucson', 'tempe', 'chandler', 'glendale', 'arizona',
  'restaurants', 'restaurant', 'tacos', 'taqueria', 'mexican', 'food', 'dining',
  'official', 'website', 'homepage', 'home', 'menu', 'order', 'online',
]);

// Deterministic owner-answer classification cues (criterion d).
const CORRECTION_CUES = [
  { label: 'starts with no', re: /^\s*(?:no(?:\b(?=\s*[,.!—–-]|\s+(?:we|i|that|it|actually|not|never|don't|dont|haven't|havent|doesn't|doesnt|really)\b)|$)|nope\b|nah\b)/i },
  { label: 'not really', re: /\bnot really\b/i },
  { label: 'does not apply', re: /\b(?:doesn't|doesnt|does not|don't|dont|do not)\s+(?:really\s+)?apply\b|\bnot applicable\b|\bn\/a\b/i },
  { label: 'not an issue', re: /\b(?:not|never|hardly|barely)\s+(?:really\s+)?(?:an?\s+)?(?:big\s+)?(?:issue|problem|concern|bottleneck|slowdown|headache|challenge)\b|\b(?:aren't|arent|isn't|isnt|hasn't|hasnt|haven't|havent)\s+(?:really\s+)?(?:been\s+)?(?:an?\s+)?(?:big\s+)?(?:issue|problem|concern)\b/i },
  { label: 'haven\'t noticed or seen', re: /\b(?:haven't|havent|have not|never)\s+(?:really\s+)?(?:noticed|seen|had|experienced|run into|dealt with)\b/i },
  { label: 'doesn\'t happen', re: /\b(?:doesn't|doesnt|does not|never|rarely)\s+(?:really\s+)?happen\b/i },
  { label: 'denies premise', re: /\b(?:we\s+(?:don't|dont|do not|never)\s+(?:actually\s+)?(?:make|do|offer|run|use|serve|have\s+(?:that|those|any\s+of\s+those))|that's\s+not\s+(?:us|our|how|really|true|accurate|the\s+case)|thats\s+not\s+(?:us|our|how|really|true|accurate|the\s+case)|not\s+(?:our\s+(?:model|focus|style|situation|setup)|something\s+we\s+(?:do|make|offer|face|deal\s+with)|what\s+we\s+(?:do|offer|sell)|from\s+scratch|house[- ]?made))\b/i },
  { label: 'explicit correction', re: /\b(?:actually,?\s+(?:no|we\s+(?:don't|dont|buy|outsource|use\s+a)|it's\s+not|its\s+not|that's\s+not|thats\s+not)|missed\s+the\s+mark|off\s+base|that's\s+more\s+for|thats\s+more\s+for|we\s+buy\s+(?:them|those|our))\b/i },
];

const CONFIRM_CUES = [
  { label: 'affirmative opening', re: /^\s*(?:yes\b|yeah\b|yep\b|yup\b|definitely\b|absolutely\b|exactly\b|totally\b|100%\b|for sure\b|right\b|true\b)/i },
  { label: 'strong agreement', re: /\b(?:spot on|you're right|youre right|that's right|thats right|very true|definitely true|that applies|hits home|nailed it)\b/i },
  { label: 'confirms pain or pattern', re: /\b(?:big|huge|major|real|constant)\s+(?:issue|problem|pain|challenge|bottleneck|headache|part|driver|opportunity)\b|\b(?:happens\s+all\s+the\s+time|all\s+the\s+time|we\s+(?:definitely|constantly|really)\s+(?:struggle|deal|see|get|need)|every\s+(?:day|week|weekend|friday|saturday))\b/i },
];

// Detects research-driven promises in APP turns (criterion e).
const PROMISE_COMMIT_RE = /\b(?:i'll|i will|we'll|we will|going to|let me)\s+(?:come\s+back|circle\s+back|follow\s+up|bring\s+back|pull\s+(?:up|together)|share|bring|check\s+and\s+share|grab)\b|\b(?:come\s+back|circle\s+back|follow\s+up|bring\s+back)\s+(?:to\s+you\s+)?with\b/i;
const PROMISE_RESEARCH_TARGET_RE = /\b(?:competitors?|local\s+(?:restaurants?|taquerias?|shops?|cafes?|bars?|salons?|clinics?|businesses?|peers?|rivals?|options?|names?)|real\s+local\s+[a-z][a-z\s-]{0,24}\bnames?|specific\s+local\s+(?:names?|competitors?|businesses?)|(?:competitor|restaurant|business|local)\s+names?\s+(?:for\s+you|to\s+weigh\s+in|to\s+react|to\s+compare|shortly|soon))\b/i;
const REPORT_PREP_EXCLUSION_RE = /\b(?:preparing\s+your\s+(?:ai\s+scan\s+)?(?:report|results|two-minute\s+video)|report\s+and\s+(?:two-minute\s+)?video\s+(?:now|shortly)|appear\s+at\s+the\s+top\s+of\s+this\s+page)\b/i;

export function classifyFindingAnswer(ownerAnswer, { hasResponseTurn = false } = {}) {
  const text = cleanText(ownerAnswer);
  if (!text) {
    return {
      signal: 'unanswered',
      label: 'Unanswered',
      unclear: false,
      cue: hasResponseTurn ? 'response turn recorded with no text' : 'no owner response recorded',
      matchedCues: { confirm: [], correction: [] },
    };
  }

  const correctionMatches = CORRECTION_CUES.filter((c) => c.re.test(text)).map((c) => c.label);
  const confirmMatches = CONFIRM_CUES.filter((c) => c.re.test(text)).map((c) => c.label);

  if (correctionMatches.length > 0 && confirmMatches.length > 0) {
    return {
      signal: 'unclear',
      label: 'Unclear',
      unclear: true,
      cue: `mixed cues (${confirmMatches[0]} + ${correctionMatches[0]})`,
      matchedCues: { confirm: confirmMatches, correction: correctionMatches },
    };
  }
  if (correctionMatches.length > 0) {
    return {
      signal: 'corrected',
      label: 'Corrected or Not applicable',
      unclear: false,
      cue: correctionMatches[0],
      matchedCues: { confirm: [], correction: correctionMatches },
    };
  }
  if (confirmMatches.length > 0) {
    return {
      signal: 'confirmed',
      label: 'Confirmed',
      unclear: false,
      cue: confirmMatches[0],
      matchedCues: { confirm: confirmMatches, correction: [] },
    };
  }
  return {
    signal: 'confirmed',
    label: 'Confirmed',
    unclear: false,
    cue: 'owner engaged without correcting premise',
    matchedCues: { confirm: [], correction: [] },
  };
}

export function extractCompetitorCandidates(run, liveResearch) {
  const ownNames = new Set(
    [run?.business, run?.name]
      .map((s) => normalizeTitleForMatch(s))
      .filter((s) => s.length >= 3),
  );
  const isOwn = (name) => {
    const norm = normalizeTitleForMatch(name);
    if (!norm || norm.length < 3) return true;
    for (const own of ownNames) {
      if (norm === own || (own.length >= 6 && (norm.includes(own) || own.includes(norm)))) return true;
    }
    return false;
  };

  const candidates = [];
  const seen = new Set();
  const pushName = (raw, source) => {
    const name = cleanText(raw).replace(/^["'“”]+|["'“”]+$/g, '').trim();
    if (!name || name.length < 3 || name.length > 64) return;
    if (/^https?:\/\//i.test(name)) return;
    const norm = normalizeTitleForMatch(name);
    if (!norm || seen.has(norm) || GENERIC_PUBLISHER_NAMES.has(norm) || isOwn(name)) return;
    const words = norm.split(' ').filter(Boolean);
    if (words.every((w) => GENERIC_TITLE_TOKENS.has(w))) return;
    seen.add(norm);
    candidates.push({ name, source });
  };

  const discovered = Array.isArray(liveResearch?.discovered) ? liveResearch.discovered : [];
  for (const item of discovered) {
    if (typeof item === 'string') pushName(item, 'discovered');
    else if (item && typeof item === 'object') pushName(item.name || item.about, 'discovered');
  }

  const managerTurns = Array.isArray(run?.conversationManagers?.turns) ? run.conversationManagers.turns : [];
  for (const mt of managerTurns) {
    const proposed = mt?.app?.proposedCompetitors;
    if (Array.isArray(proposed)) {
      for (const name of proposed) pushName(name, 'proposedCompetitors');
    }
  }
  const latestProposed = run?.conversationManagers?.app?.proposedCompetitors;
  if (Array.isArray(latestProposed)) {
    for (const name of latestProposed) pushName(name, 'proposedCompetitors');
  }

  const sources = Array.isArray(liveResearch?.sources) ? liveResearch.sources : [];
  for (const src of sources) {
    const title = cleanText(src?.title);
    if (!title) continue;
    const segments = title.split(/\s*(?:\||—|–| - |:)\s*/).map((s) => s.trim()).filter(Boolean);
    if (segments.length) {
      const lead = segments[0].replace(/\s+(?:reviews?|menu|hours|phoenix|mesa|scottsdale|tempe|glendale|az|arizona)$/i, '').trim();
      const wordCount = lead.split(/\s+/).filter(Boolean).length;
      if (wordCount >= 1 && wordCount <= 5 && !/^(?:best|top|the\s+\d+|\d+\s+best|how|why|what|where)\b/i.test(lead)) {
        pushName(lead, 'live_source_title');
      }
    }
  }

  return candidates;
}

export function detectBrokenPromises(turns, competitorCandidates) {
  const items = [];
  const appTurns = (Array.isArray(turns) ? turns : []).filter((t) => t.speaker === 'APP' && t.text);
  const candidateNames = (Array.isArray(competitorCandidates) ? competitorCandidates : []).map((c) => c.name);

  for (let i = 0; i < appTurns.length; i += 1) {
    const turn = appTurns[i];
    if (turn.tag === 'confirmed' || REPORT_PREP_EXCLUSION_RE.test(turn.text)) continue;
    if (!PROMISE_COMMIT_RE.test(turn.text) || !PROMISE_RESEARCH_TARGET_RE.test(turn.text)) continue;

    let deliveredTurn = null;
    let matchedNames = [];
    for (let j = i + 1; j < appTurns.length; j += 1) {
      const later = appTurns[j];
      const hits = candidateNames.filter((name) => containsPhrase(later.text, name));
      if (hits.length > 0) {
        deliveredTurn = later.turn;
        matchedNames = hits;
        break;
      }
    }

    items.push({
      turn: turn.turn,
      text: turn.text,
      kind: 'competitor_names',
      status: deliveredTurn != null ? 'delivered' : 'never_delivered',
      deliveredTurn,
      statusLabel: deliveredTurn != null ? `Delivered on turn ${deliveredTurn}` : 'Never delivered',
      matchedNames,
    });
  }

  return {
    count: items.length,
    unfulfilledCount: items.filter((item) => item.status === 'never_delivered').length,
    items,
  };
}

function sourceTitleTokensForPdf(title) {
  const cleaned = cleanText(title);
  if (!cleaned) return [];
  const out = [];
  const full = normalizeTitleForMatch(cleaned);
  if (full.length >= 10 && !GENERIC_PUBLISHER_NAMES.has(full)) out.push(cleaned);
  const lead = cleaned.split(/\s*(?:\||—|–| - )\s*/)[0]?.trim() || '';
  const leadNorm = normalizeTitleForMatch(lead);
  if (leadNorm.length >= 6 && !GENERIC_PUBLISHER_NAMES.has(leadNorm) && lead !== cleaned) {
    out.push(lead);
  }
  return out;
}

export function analyzeReportImpact(run, liveResearch, competitorCandidates, reportPdf = null) {
  const liveSources = Array.isArray(liveResearch?.sources) ? liveResearch.sources : [];
  const reportSources = Array.isArray(run?.sources) ? run.sources : [];
  const hasReport = Boolean(run?.report?.versions?.length);
  const pdfTextRaw = reportPdf?.checked && typeof reportPdf.text === 'string' ? reportPdf.text : '';
  const pdfChecked = Boolean(reportPdf?.checked && pdfTextRaw.length > 0);
  const normalizedPdfText = pdfChecked ? normalizeTitleForMatch(pdfTextRaw) : '';

  const reportUrlMap = new Map();
  for (const rs of reportSources) {
    const key = normalizeUrlForMatch(rs?.url);
    if (key && !reportUrlMap.has(key)) reportUrlMap.set(key, rs);
  }

  const matchedSources = [];
  const unmatchedSources = [];

  for (const ls of liveSources) {
    const matchedIn = [];
    let matchReason = '';
    const urlKey = normalizeUrlForMatch(ls?.url);

    if (urlKey && reportUrlMap.has(urlKey)) {
      matchedIn.push('report_sources');
      matchReason = 'URL match in report sources list';
    } else if (ls?.title) {
      const titleHit = reportSources.find((rs) => titlesMatch(ls.title, rs?.title));
      if (titleHit) {
        matchedIn.push('report_sources');
        matchReason = 'Title match in report sources list';
      }
    }

    if (pdfChecked) {
      const titleCandidates = sourceTitleTokensForPdf(ls?.title);
      const pdfTitleHit = titleCandidates.find((cand) => {
        const norm = normalizeTitleForMatch(cand);
        return norm.length >= 6 && normalizedPdfText.includes(norm);
      });
      const pdfUrlHit = urlKey && urlKey.length >= 10 && pdfTextRaw.toLowerCase().includes(urlKey);
      if (pdfTitleHit || pdfUrlHit) {
        matchedIn.push('report_pdf');
        matchReason = matchReason
          ? `${matchReason} + report PDF`
          : (pdfTitleHit ? `Cited in report PDF ("${pdfTitleHit}")` : 'URL cited in report PDF');
      }
    }

    const row = {
      id: ls?.id || null,
      title: cleanText(ls?.title) || cleanText(ls?.url) || ls?.id || 'Untitled source',
      url: ls?.url || null,
      matchedIn,
      matchReason,
    };
    if (matchedIn.length > 0) matchedSources.push(row);
    else unmatchedSources.push(row);
  }

  const matchedFactsInPdf = [];
  if (pdfChecked) {
    for (const cand of competitorCandidates || []) {
      if (containsPhrase(pdfTextRaw, cand.name)) {
        matchedFactsInPdf.push({ label: cand.name, kind: 'competitor_name' });
      }
    }
  }

  let status;
  let note;
  let pdfNote;

  if (!hasReport) {
    pdfNote = 'report not available';
  } else if (pdfChecked) {
    pdfNote = Number.isInteger(reportPdf?.pages)
      ? `report PDF checked (${reportPdf.pages} ${reportPdf.pages === 1 ? 'page' : 'pages'})`
      : 'report PDF checked';
  } else {
    pdfNote = cleanText(reportPdf?.reason) || 'report text not checked';
  }

  if (!liveSources.length) {
    status = 'no_live_sources';
    note = hasReport
      ? `No live research sources were recorded to match against the report (${pdfNote}).`
      : 'No live research sources were recorded, and report not available.';
  } else if (!hasReport && !reportSources.length) {
    status = 'report_unavailable';
    note = `Report not available — ${liveSources.length} live research ${liveSources.length === 1 ? 'source' : 'sources'} could not be checked against a final report.`;
  } else if (pdfChecked) {
    status = 'checked_with_pdf';
    note = `${matchedSources.length} of ${liveSources.length} live research sources matched in the report (${pdfNote}).`;
  } else {
    status = 'sources_only';
    note = `${matchedSources.length} of ${liveSources.length} live research sources matched against the report sources list (${pdfNote}).`;
  }

  return {
    status,
    note,
    hasReport,
    pdfChecked,
    pdfNote,
    reportSourcesCount: reportSources.length,
    totalLiveSources: liveSources.length,
    matchedCount: matchedSources.length,
    unmatchedCount: unmatchedSources.length,
    matchedSources,
    unmatchedSources,
    matchedFactsInPdf,
  };
}
