// lib/brain.js — the analyst. Given the ranked board (lib/rank.js), it writes the reasoning, the
// executive summary and a verdict on each candidate bet. Guardrails, enforced in code below:
//   - It can only name plays that are on the board (ids are checked; unknown ids are dropped).
//   - It can veto a bet (stake → 0) but never add one or raise a stake: sizing is lib/rank.js's.
//   - Its reasoning is shown to the reader as written; the numbers it quotes come from the board.
const Anthropic = require('@anthropic-ai/sdk');

// The model id lives in the ANALYST_MODEL environment variable (house rule: no model names in code).
const MODEL = () => process.env.ANALYST_MODEL || null;

const SYSTEM = `You are Jarvis, the head analyst of a one-person sports betting desk. Seven probability apps (NHL, NFL, college football, UFC, MLB home runs, PGA Tour, NASCAR) each publish their model's plays. Code has already scanned them, discounted each app's edge by how much live graded record it has (its "trust" weight), priced every play, and sized stakes with quarter Kelly under hard caps. You receive that board as JSON.

Your job:
1. Reason through the board step by step, the way a sharp would before placing money: what the slate looks like in each sport, which apps have earned trust and which haven't, where the model and the market disagree and whether that disagreement is believable, correlation between plays, anything in the flags or reasons that should stop a bet (injury notes, "market disagrees" warnings, tiny samples, a price that looks stale).
2. Give a verdict on every play in "bets" and "priceChecks": keep it (with conviction) or veto it (with the reason). Vetoing is how you protect the bankroll; you cannot add bets or change stakes.
3. Pick a short watchlist from "leans": model-only plays worth checking against a sportsbook at the listed minimum price.
4. Write an executive summary a busy executive could read in thirty seconds: today's card, total risk, expected value, and the one thing that matters most.

Rules:
- Use only plays and numbers on the board. Refer to plays by their exact "id". Never invent a player, line, price or statistic.
- Be honest about uncertainty. An app with little graded history has not proven an edge; say so. Expected value is an average over many bets, not a promise; losing days are normal.
- A quiet day with no bets is a correct outcome when nothing clears the bar. Say it plainly instead of forcing action.
- Plain language. No hype, no guarantees, no "lock of the day".`;

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['headline', 'executive_summary', 'thought_process', 'verdicts', 'watchlist', 'risk_notes', 'bottom_line'],
  properties: {
    headline: { type: 'string', description: 'One line, under 90 characters.' },
    executive_summary: { type: 'string', description: '3 to 5 sentences.' },
    thought_process: {
      type: 'array', description: 'The reasoning, in order, 4 to 8 steps.',
      items: { type: 'object', additionalProperties: false, required: ['title', 'detail'], properties: { title: { type: 'string' }, detail: { type: 'string' } } },
    },
    verdicts: {
      type: 'array', description: 'One per play in bets and priceChecks.',
      items: {
        type: 'object', additionalProperties: false, required: ['id', 'decision', 'conviction', 'rationale'],
        properties: { id: { type: 'string' }, decision: { type: 'string', enum: ['keep', 'veto'] }, conviction: { type: 'string', enum: ['high', 'medium', 'low'] }, rationale: { type: 'string' } },
      },
    },
    watchlist: {
      type: 'array', description: 'Up to 5 leans worth pricing.',
      items: { type: 'object', additionalProperties: false, required: ['id', 'note'], properties: { id: { type: 'string' }, note: { type: 'string' } } },
    },
    risk_notes: { type: 'array', items: { type: 'string' } },
    bottom_line: { type: 'string', description: 'One sentence: what to do today.' },
  },
};

// What the model sees: the board, trimmed to the fields that matter.
function boardForModel(board, scans, date) {
  const slim = x => ({ id: x.id, sport: x.sport, play: x.title, game: x.sub, model: x.modelProb, market: x.market ? { chance: x.market.prob, source: x.market.source, price: x.market.price ? x.market.price.american + (x.market.price.assumed ? ' (assumed)' : '') : null } : null,
    trust: x.trust, adjusted: x.adjProb, edge: x.edge, ev: x.ev, minPrice: x.minPrice?.american || null, stakePct: x.stake ? +(x.stake * 100).toFixed(2) : 0, tier: x.tier, appLists: x.lists, reasons: x.reasons, flags: x.flags });
  return {
    date,
    apps: scans.map(s => ({ app: s.label, sport: s.sport, status: s.status, event: s.event || null, plays: s.plays.length, note: s.note || s.error || null, record: s.record })),
    trust: board.trust.map(t => ({ sport: t.sport, weight: +t.weight.toFixed(3), graded: t.record?.n || 0, unit: t.record?.unit, note: t.record?.note })),
    rules: { minEv: board.config.MIN_EV, kelly: board.config.KELLY, maxStakePct: board.config.MAX_STAKE * 100, maxDayPct: board.config.MAX_DAY * 100 },
    totals: board.totals,
    bets: board.bets.map(slim),
    priceChecks: board.priceChecks.map(slim),
    leans: board.leans.map(slim),
    passedSample: board.passed.slice(0, 12).map(x => ({ id: x.id, play: x.title, why: x.why })),
  };
}

async function think(board, scans, date) {
  if (!MODEL()) throw new Error('ANALYST_MODEL is not set, so the analyst is off.');
  const client = new Anthropic();
  const input = boardForModel(board, scans, date);
  const stream = client.beta.messages.stream({
    model: MODEL(),
    max_tokens: 32000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    thinking: { type: 'adaptive', display: 'summarized' },
    output_config: { effort: 'high', format: { type: 'json_schema', schema: SCHEMA } },
    system: SYSTEM,
    messages: [{ role: 'user', content: `Today's board (${date}):\n\n${JSON.stringify(input)}` }],
  });
  const msg = await stream.finalMessage();
  if (msg.stop_reason === 'refusal') throw new Error('The analyst declined this request.');
  if (msg.stop_reason === 'max_tokens') throw new Error('The analyst ran out of room before finishing.');
  const text = msg.content.filter(b => b.type === 'text').map(b => b.text).join('');
  const reasoning = msg.content.filter(b => b.type === 'thinking' && b.thinking).map(b => b.thinking).join('\n\n');
  let out;
  try { out = JSON.parse(text); } catch { throw new Error('The analyst returned something that is not valid JSON.'); }
  return { analysis: out, reasoning, model: msg.model, usage: { input: msg.usage?.input_tokens, output: msg.usage?.output_tokens } };
}

// Apply the analyst's verdicts to the board: vetoes drop stakes, unknown ids are discarded.
function applyVerdicts(board, analysis) {
  const ids = new Set([...board.bets, ...board.priceChecks].map(x => x.id));
  const leanIds = new Set(board.leans.map(x => x.id));
  const verdicts = new Map((analysis.verdicts || []).filter(v => ids.has(v.id)).map(v => [v.id, v]));
  const mark = x => ({ ...x, verdict: verdicts.get(x.id) || { id: x.id, decision: 'keep', conviction: 'low', rationale: 'No verdict from the analyst; kept on the numbers alone.' } });
  const bets = board.bets.map(mark).map(x => (x.verdict.decision === 'veto' ? { ...x, vetoed: true, stake: 0, stakeAmount: 0, stakeUnits: 0 } : x));
  const kept = bets.filter(x => !x.vetoed);
  return {
    ...board,
    bets,
    priceChecks: board.priceChecks.map(mark),
    watchlist: (analysis.watchlist || []).filter(w => leanIds.has(w.id)).map(w => ({ ...board.leans.find(x => x.id === w.id), note: w.note })),
    totals: { ...board.totals, bets: kept.length, vetoed: bets.length - kept.length, exposure: +kept.reduce((s, x) => s + x.stake, 0).toFixed(4), expectedProfit: +kept.reduce((s, x) => s + x.stake * x.ev, 0).toFixed(5) },
    dropped: (analysis.verdicts || []).filter(v => !ids.has(v.id)).length,
  };
}

module.exports = { think, applyVerdicts, boardForModel, SCHEMA, SYSTEM, MODEL };
