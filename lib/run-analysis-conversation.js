// Customer-experience and steering sections of the per-run analysis (#330).
// Pure module shared between server and browser — zero model calls, zero side effects.
// Every number here is counted from saved run data; nothing is estimated.

import { clean, clip, contentWords, jaccard, lastQuestion, overlap, plural, sentences } from './run-analysis-text.js';

const OWNER_REPEAT_RE = /\b(already (told|gave|said|answered|mentioned|walked|shared|covered)|asked me that|asked (me )?(this|that) (already|before|earlier)|a (minute|moment|couple messages?) ago|you just asked|just (told|gave) you|said that already|answered that)\b/i;
const OWNER_ASK_RE = /\b(i'?d (actually |really |also )?(like|love) to (see|know|hear|understand)|i want to (see|know|understand)|can you (show|tell|give|share|compare|list)|could you (show|tell|give|share|compare|list)|show me|tell me (how|who|what|which|whether)|please (show|tell|share|compare|list))\b/i;
const NEXT_STEP_RE = /\b(what else|anything else|what'?s next|what is next|need from me)\b/i;
const COMPETITOR_RE = /\b(compet\w*|compare[sd]?|comparison|rivals?|other (companies|shops|businesses|contractors|firms)|versus|vs\.?)\b/i;
function goalRows(run) {
  const goals = Array.isArray(run?.conversationManagers?.app?.goals) ? run.conversationManagers.app.goals : [];
  return goals.filter((g) => g && typeof g === 'object' && g.id);
}

function goalPoints(run) {
  const goals = goalRows(run);
  if (!goals.length) return { stats: null, points: [{ kind: 'missing', text: 'No App Manager goal record is saved for this run, so goal coverage cannot be checked.' }] };
  const by = (status) => goals.filter((g) => g.status === status);
  const adequate = by('adequate');
  const deferred = by('deferred');
  const open = goals.filter((g) => !['adequate', 'deferred'].includes(g.status));
  const points = [{
    kind: open.length || deferred.length ? 'issue' : 'good',
    text: `${adequate.length} of ${goals.length} conversation goals were covered${deferred.length ? `, ${deferred.length} deferred` : ''}${open.length ? `, ${open.length} still open` : ''}.`,
  }];
  for (const g of deferred) {
    points.push({ kind: 'issue', text: `Deferred: ${clip(g.label || g.id, 90)} — ${clip(g.adequacyReason || 'no reason saved', 120)}` });
  }
  for (const g of open) {
    points.push({ kind: 'issue', text: `Not covered: ${clip(g.label || g.id, 90)} (${g.status || 'no status'}).` });
  }
  return { stats: { total: goals.length, covered: adequate.length, deferred: deferred.length, open: open.length }, points };
}

function repeatedQuestions(turns) {
  const flagged = turns.filter((t) => t.speaker === 'OWNER' && OWNER_REPEAT_RE.test(t.text)).map((t) => t.turn);
  const asked = turns.filter((t) => t.speaker === 'APP').map((t) => ({ turn: t.turn, q: lastQuestion(t.text) })).filter((x) => x.q);
  const similar = [];
  for (let i = 0; i < asked.length; i += 1) {
    for (let j = 0; j < i; j += 1) {
      const score = jaccard(contentWords(asked[i].q), contentWords(asked[j].q));
      if (score >= 0.5) {
        similar.push({ turn: asked[i].turn, earlierTurn: asked[j].turn, question: asked[i].q });
        break;
      }
    }
  }
  return { flagged, similar };
}

function nextAppTurn(turns, turn) {
  return turns.find((t) => t.speaker === 'APP' && t.turn > turn) || null;
}

function ownerAsks(turns, competitorNames, mentionsName) {
  const rows = [];
  for (const t of turns) {
    if (t.speaker !== 'OWNER') continue;
    for (const s of sentences(t.text)) {
      const isQuestion = s.endsWith('?') && !/^(is this right|does that)/i.test(s);
      if (!isQuestion && !OWNER_ASK_RE.test(s)) continue;
      const reply = nextAppTurn(turns, t.turn);
      const competitorAsk = COMPETITOR_RE.test(s);
      let answered;
      let why;
      if (!reply) {
        answered = false;
        why = 'the chat ended without a reply';
      } else if (competitorAsk) {
        const named = competitorNames.filter((n) => mentionsName(reply.text, n));
        const laterNamed = turns.some((x) => x.speaker === 'APP' && x.turn > reply.turn && competitorNames.some((n) => mentionsName(x.text, n)));
        answered = named.length > 0;
        why = answered
          ? `the turn ${reply.turn} reply named ${named.slice(0, 3).join(', ')}`
          : competitorNames.length
            ? `the turn ${reply.turn} reply named no competitors${laterNamed ? '' : ', and no later reply did either'}`
            : `the turn ${reply.turn} reply named no competitors (no saved competitor names to check against)`;
      } else if (NEXT_STEP_RE.test(s)) {
        answered = reply.text.includes('?') || reply.tag === 'confirmed';
        why = answered ? `the turn ${reply.turn} reply moved on to the next question` : `the turn ${reply.turn} reply gave no next step`;
      } else {
        const shared = overlap(contentWords(s), contentWords(reply.text));
        answered = shared >= 2;
        why = answered ? `the turn ${reply.turn} reply picked up the request` : `the turn ${reply.turn} reply did not pick up the request`;
      }
      rows.push({ turn: t.turn, ask: clip(s, 180), answered, why, topic: competitorAsk ? 'competitors' : 'other' });
    }
  }
  return rows;
}

// A reply is specific when it uses a number or a detail from the owner's previous message.
function genericReplies(turns, run) {
  const anchors = [run?.intake?.business_name?.value, run?.intake?.location?.value, run?.ownerFirstName]
    .map((v) => clean(v).toLowerCase().split(/[\s,]+/)[0])
    .filter((v) => v && v.length >= 3);
  const generic = [];
  let checked = 0;
  for (let i = 0; i < turns.length; i += 1) {
    const t = turns[i];
    if (t.speaker !== 'APP' || t.tag === 'confirmed') continue;
    const prevOwner = [...turns.slice(0, i)].reverse().find((x) => x.speaker === 'OWNER');
    if (!prevOwner) continue;
    checked += 1;
    const lower = t.text.toLowerCase();
    const shared = overlap(contentWords(prevOwner.text), contentWords(t.text));
    const specific = /\d/.test(t.text) || anchors.some((a) => lower.includes(a)) || shared >= 2;
    if (!specific) generic.push(t.turn);
  }
  return { checked, generic };
}

function competitorDataPoints(run) {
  const names = Array.isArray(run?.intake?.competitors?.names) ? run.intake.competitors.names.map(clean).filter(Boolean) : [];
  if (!names.length) return [];
  const fragments = names.filter((n) => /^[a-z]/.test(n) || n.split(/\s+/).length > 5 || /\b(don'?t|honestly|i |we |so it)\b/i.test(n));
  if (!fragments.length) return [{ kind: 'good', text: `Saved competitor names: ${names.slice(0, 6).join(', ')}.` }];
  return [{ kind: 'issue', text: `The saved competitor list holds sentence fragments, not businesses: ${fragments.slice(0, 3).map((n) => `"${clip(n, 50)}"`).join(', ')}.` }];
}

export function analyzeExperience(run, turns, { competitorNames = [], mentionsName = () => false, scoreboard = null } = {}) {
  const ownerTurns = turns.filter((t) => t.speaker === 'OWNER').length;
  const appTurns = turns.filter((t) => t.speaker === 'APP').length;
  if (!ownerTurns || !appTurns) {
    const reason = ownerTurns
      ? `Only the owner's ${plural(ownerTurns, 'message')} are saved for this run; the app's replies were not stored, so the conversation cannot be analyzed.${clean(run?.dialog?.note) ? ` (${clip(run.dialog.note, 160)})` : ''}`
      : 'No saved chat transcript for this run yet, so the conversation cannot be analyzed.';
    return { available: false, reason, points: [], stats: null, asks: [] };
  }
  const goals = goalPoints(run);
  const repeats = repeatedQuestions(turns);
  const asks = ownerAsks(turns, competitorNames, mentionsName);
  const generic = genericReplies(turns, run);
  const points = [{ kind: 'info', text: `${plural(ownerTurns, 'owner message')} and ${plural(appTurns, 'app reply', 'app replies')}.` }, ...goals.points];
  if (repeats.flagged.length) {
    points.push({ kind: 'issue', text: `The owner pointed out a repeated question ${plural(repeats.flagged.length, 'time')} (turn ${repeats.flagged.join(', ')}).` });
  }
  for (const r of repeats.similar.slice(0, 3)) {
    points.push({ kind: 'issue', text: `Turn ${r.turn} asked nearly the same question as turn ${r.earlierTurn}: "${clip(r.question, 120)}"` });
  }
  if (!repeats.flagged.length && !repeats.similar.length) points.push({ kind: 'good', text: 'No repeated questions found.' });
  for (const a of asks) {
    points.push({ kind: a.answered ? 'good' : 'issue', text: `Owner ask at turn ${a.turn}: "${a.ask}" — ${a.answered ? 'answered' : 'not answered'}: ${a.why}.` });
  }
  if (!asks.length) points.push({ kind: 'info', text: 'The owner made no direct requests or questions to check.' });
  points.push(generic.generic.length
    ? { kind: generic.generic.length * 4 > generic.checked ? 'issue' : 'info', text: `${generic.generic.length} of ${generic.checked} replies used no number or detail from the owner's last message (turn ${generic.generic.join(', ')}).` }
    : { kind: 'good', text: `All ${generic.checked} replies used a number or a detail from the owner's last message.` });
  points.push(...competitorDataPoints(run));
  const judgeFlags = Array.isArray(scoreboard?.customer?.flags) ? scoreboard.customer.flags.filter((f) => f?.severity === 'blocker') : [];
  for (const f of judgeFlags) {
    points.push({ kind: 'issue', text: `Customer-suite judge (${f.stage || 'run'}${f.turn ? `, turn ${f.turn}` : ''}): ${clip(f.message, 160)}` });
  }
  return {
    available: true,
    points,
    asks,
    stats: {
      ownerTurns,
      appTurns,
      goals: goals.stats,
      repeatedFlaggedByOwner: repeats.flagged.length,
      repeatedSimilar: repeats.similar.length,
      asks: asks.length,
      asksMissed: asks.filter((a) => !a.answered).length,
      genericReplies: generic.generic.length,
      repliesChecked: generic.checked,
    },
  };
}

function steeringRecord(run) {
  const s = run?.steering || run?.conversationManagers?.steering;
  return s && typeof s === 'object' ? s : null;
}

export function analyzeSteering(run, turns, { competitorNames = [], mentionsName = () => false } = {}) {
  const s = steeringRecord(run);
  const conductor = clean(run?.e2eModel?.conductor || run?.experiments?.e2eModel?.conductor);
  if (!s) {
    return {
      available: false,
      reason: conductor === 'off'
        ? 'Steering (the strong conductor) was off for this run, so no directives were issued.'
        : (conductor
          ? `Steering was set to ${conductor}, but no steering record was saved for this run.`
          : 'No steering record is saved for this run, and the run does not record steering being on.'),
      points: [],
      stats: null,
      examples: [],
    };
  }
  const directives = Array.isArray(s.directives) ? s.directives : [];
  const jobs = Array.isArray(s.jobs) ? s.jobs : [];
  const failedJobs = jobs.filter((j) => j.failureReason || j.status === 'failed');
  const perTurnBriefs = Array.isArray(s.perTurn) ? s.perTurn.filter((row) => row?.conductorBrief) : [];
  const hasBriefs = s.version === 2 || Boolean(s.conductorBrief) || perTurnBriefs.length > 0;
  if (hasBriefs && !directives.length) {
    const briefCount = Number.isInteger(s.briefCount) ? s.briefCount : perTurnBriefs.length;
    const actualModel = clean(s.actualModel || s.conductorBrief?.model || jobs.find((j) => j?.status === 'done' && j.model)?.model);
    const decisionState = clean(s.conductorBrief?.conversationDecision?.state) || 'continue';
    const points = [{
      kind: failedJobs.length ? 'issue' : 'info',
      text: `${plural(briefCount, 'Direction Note')} saved${actualModel ? ` (model: ${actualModel})` : ''}; latest decision: ${decisionState}.`,
    }];
    if (failedJobs.length) {
      points.push({ kind: 'issue', text: `${plural(failedJobs.length, 'conductor job')} failed: ${failedJobs.slice(0, 3).map((j) => clean(j.failureReason) || 'failed').join('; ')}.` });
    }
    const examples = perTurnBriefs.slice(-3).map((row) => ({
      kind: 'info',
      text: `Turn ${row.turn} (${clean(row.model || row.conductorBrief?.model) || 'unknown model'}): ${clip(row.conductorBrief?.focusNow?.guidance || row.conversationDecision?.reason || row.conversationDecision?.state || 'Direction Note saved', 140)}`,
    }));
    return {
      available: true,
      points,
      examples,
      stats: {
        issued: 0,
        applied: 0,
        followed: 0,
        ignored: 0,
        contentMissed: 0,
        briefCount,
        actualModel: actualModel || null,
        decisionState,
        jobs: jobs.length,
        failedJobs: failedJobs.length,
      },
      jobs,
    };
  }
  const counts = s.counts || s;
  const issued = Number.isInteger(counts.issued) ? counts.issued : directives.length;
  const applied = directives.filter((d) => d.status === 'applied');
  const followed = applied.filter((d) => d.followed === true);
  const ignored = applied.filter((d) => d.followed === false);
  const byTurn = new Map(turns.map((t) => [t.turn, t]));
  // Content check: a directive that names businesses is only followed when the reply names one.
  const contentMissed = [];
  for (const d of followed) {
    const expected = competitorNames.filter((n) => mentionsName(d.note, n));
    if (!expected.length) continue;
    const reply = byTurn.get(d.appliedReplyTurn) || nextAppTurn(turns, d.appliedAtTurn || 0);
    if (reply && !expected.some((n) => mentionsName(reply.text, n))) contentMissed.push({ d, reply, expected });
  }
  const points = [{
    kind: 'info',
    text: `${plural(issued, 'directive')} issued, ${applied.length} applied, ${followed.length} marked followed, ${ignored.length} not followed${counts.expired ? `, ${counts.expired} expired` : ''}${counts.dropped ? `, ${counts.dropped} dropped` : ''}${counts.pending ? `, ${counts.pending} pending` : ''}.`,
  }];
  if (contentMissed.length) {
    points.push({ kind: 'issue', text: `${plural(contentMissed.length, 'directive')} marked followed asked the app to name specific businesses, but the reply named none of them.` });
  }
  const examples = [];
  for (const d of followed.filter((x) => !contentMissed.some((m) => m.d === x)).slice(0, 2)) {
    examples.push({ kind: 'good', text: `Followed (turn ${d.appliedReplyTurn ?? d.appliedAtTurn ?? '?'}, ${d.type}): ${clip(d.note, 140)}` });
  }
  for (const m of contentMissed.slice(0, 3)) {
    examples.push({ kind: 'issue', text: `Marked followed but not in the reply (turn ${m.reply.turn}): asked for ${m.expected.slice(0, 3).join(', ')}; reply: "${clip(m.reply.text, 120)}"` });
  }
  for (const d of ignored.slice(0, 3)) {
    examples.push({ kind: 'issue', text: `Not followed (turn ${d.appliedReplyTurn ?? d.appliedAtTurn ?? '?'}, ${d.type}, ${clean(d.followedReason) || 'no reason saved'}): ${clip(d.note, 140)}` });
  }
  if (failedJobs.length) points.push({ kind: 'issue', text: `${plural(failedJobs.length, 'conductor job')} failed: ${failedJobs.slice(0, 3).map((j) => clean(j.failureReason) || 'failed').join('; ')}.` });
  return {
    available: true,
    points,
    examples,
    stats: {
      issued,
      applied: applied.length,
      followed: followed.length,
      ignored: ignored.length,
      contentMissed: contentMissed.length,
      jobs: jobs.length,
      failedJobs: failedJobs.length,
    },
    jobs,
  };
}
