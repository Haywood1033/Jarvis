// lib/record.js — Jarvis's own track record, built only from locked briefs (nothing can be added
// after the fact) and their results.
//   bets     the staked plays the analyst kept: real P&L, at the price taken if one was entered,
//            else at the brief's price
//   checks   "check these prices" plays: hit rate against the chance Jarvis believed, and what
//            they'd have returned at the minimum price Jarvis asked for (hypothetical)
//   leans    watchlist plays: hit rate only
// Results: auto from lib/grade.js (nightly), or settled by hand. A hand settle is never
// overwritten by the grader.
const db = require('./db');
const { gradeBet, makeCtx } = require('./grade');
const { etDate } = require('./sources');

const RESULTS_SQL = `CREATE TABLE IF NOT EXISTS jarvis_results (
  date        VARCHAR(10) NOT NULL,
  bet_id      VARCHAR(160) NOT NULL,
  result      VARCHAR(8),
  price_dec   NUMERIC,
  detail      TEXT,
  settled_by  VARCHAR(8),
  settled_at  TIMESTAMPTZ DEFAULT NOW(),
  PRIMARY KEY (date, bet_id)
)`;
let ensured = false;
async function q(text, params) {
  if (!ensured) { await db.query(RESULTS_SQL); ensured = true; }
  return db.query(text, params);
}

// Every graded entry the locked briefs hold, with whatever result is saved for it.
function entriesFrom(briefs, results) {
  const res = new Map(results.map(r => [`${r.date}|${r.bet_id}`, r]));
  const out = [];
  for (const { date, brief } of briefs) {
    const b = brief.board || {}, bankroll = brief.bankroll || 1000;
    const push = (x, cls) => {
      const r = res.get(`${date}|${x.id}`) || {};
      out.push({
        date, id: x.id, cls, app: x.app, sport: x.sport, title: x.title, sub: x.sub || null, start: x.start || null, ref: x.ref || null,
        stake: cls === 'bet' ? x.stake || 0 : 0, bankroll,
        bookDec: x.market?.price?.dec || null, minDec: x.minPrice?.dec || null, believed: x.adjProb, ev: x.ev,
        conviction: x.verdict?.conviction || null,
        result: r.result || null, priceTaken: r.price_dec != null ? Number(r.price_dec) : null, detail: r.detail || null, settledBy: r.settled_by || null,
      });
    };
    (b.bets || []).filter(x => !x.vetoed && x.stake > 0).forEach(x => push(x, 'bet'));
    (b.priceChecks || []).filter(x => !(x.verdict && x.verdict.decision === 'veto')).forEach(x => push(x, 'check'));
    (b.watchlist || []).forEach(x => push(x, 'lean'));
  }
  return out;
}

const DECIDED = new Set(['won', 'lost', 'push', 'void']);
// Profit on one bet as a share of bankroll.
function profit(e) {
  const dec = e.priceTaken || e.bookDec;
  if (e.result === 'won') return e.stake * (dec - 1);
  if (e.result === 'lost') return -e.stake;
  return 0;
}

function tally(list) {
  const graded = list.filter(e => e.result === 'won' || e.result === 'lost');
  const won = graded.filter(e => e.result === 'won').length;
  return {
    n: list.length, settled: list.filter(e => DECIDED.has(e.result)).length, won, lost: graded.length - won,
    push: list.filter(e => e.result === 'push').length, void: list.filter(e => e.result === 'void').length,
    hitRate: graded.length ? won / graded.length : null,
    believed: graded.length ? graded.reduce((s, e) => s + (e.believed || 0), 0) / graded.length : null,
  };
}

// The record. Pure: entries in, numbers out.
function computeRecord(entries, { today = etDate() } = {}) {
  const bets = entries.filter(e => e.cls === 'bet');
  const settled = bets.filter(e => DECIDED.has(e.result));
  const graded = settled.filter(e => e.result === 'won' || e.result === 'lost');
  const staked = graded.reduce((s, e) => s + e.stake, 0);
  const pnl = settled.reduce((s, e) => s + profit(e), 0);
  // What the brief expected from these same bets, and the spread luck alone gives around it:
  // each bet's profit has variance (stake × price)² × p(1 − p) at the believed chance p.
  const expected = graded.reduce((s, e) => s + e.stake * (e.ev || 0), 0);
  const sd = Math.sqrt(graded.reduce((s, e) => { const d = e.priceTaken || e.bookDec, p = e.believed || 0; return s + (e.stake * d) ** 2 * p * (1 - p); }, 0));
  const awaiting = bets.filter(e => !DECIDED.has(e.result));
  const isPast = e => (e.start ? Date.parse(e.start) < Date.now() - 4 * 3600e3 : e.date < today);

  // Running total by day, for the chart.
  const byDay = new Map();
  for (const e of settled) byDay.set(e.date, (byDay.get(e.date) || 0) + profit(e));
  let run = 0;
  const curve = [...byDay.keys()].sort().map(d => ({ date: d, day: byDay.get(d), total: (run += byDay.get(d)) }));

  const group = key => {
    const m = new Map();
    for (const e of settled) { const k = e[key] || '—'; if (!m.has(k)) m.set(k, []); m.get(k).push(e); }
    return [...m].map(([k, list]) => {
      const g = list.filter(e => e.result === 'won' || e.result === 'lost'), st = g.reduce((s, e) => s + e.stake, 0), pl = list.reduce((s, e) => s + profit(e), 0);
      return { key: k, ...tally(list), staked: st, pnl: pl, roi: st ? pl / st : null };
    }).sort((a, b) => b.settled - a.settled);
  };

  const checks = entries.filter(e => e.cls === 'check'), leans = entries.filter(e => e.cls === 'lean');
  const checkGraded = checks.filter(e => (e.result === 'won' || e.result === 'lost') && e.minDec);
  const paperPnl = checkGraded.reduce((s, e) => s + (e.result === 'won' ? e.minDec - 1 : -1), 0);

  return {
    bets: { ...tally(bets), staked, pnl, roi: staked ? pnl / staked : null, expected, luck: { low: expected - 2 * sd, high: expected + 2 * sd },
      pending: awaiting.filter(e => !isPast(e)).length, needsSettling: awaiting.filter(isPast).length },
    bySport: group('sport'),
    byConviction: group('conviction'),
    curve,
    checks: { ...tally(checks), paperUnits: paperPnl, paperN: checkGraded.length },
    leans: tally(leans),
    days: new Set(entries.map(e => e.date)).size,
  };
}

async function load(days = 120) {
  if (!db.hasDb()) return null;
  const [b, r] = await Promise.all([
    db.query(`SELECT date, brief FROM jarvis_briefs WHERE date >= to_char(NOW() - ($1 || ' days')::interval, 'YYYY-MM-DD') ORDER BY date`, [String(days)]),
    q(`SELECT date, bet_id, result, price_dec, detail, settled_by FROM jarvis_results`),
  ]);
  return entriesFrom(b.rows, r.rows);
}

async function getRecord({ days = 120 } = {}) {
  if (!db.hasDb()) return { connected: false, note: 'The record needs the database: briefs are only graded once they are saved.' };
  const entries = await load(days);
  const order = { bet: 0, check: 1, lean: 2 };
  return {
    connected: true, record: computeRecord(entries),
    entries: entries.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : order[a.cls] - order[b.cls])).slice(0, 300)
      .map(({ ref, ...e }) => ({ ...e, manualOnly: !ref || !['nhl', 'ufc', 'cfb', 'nfl-ml', 'mlb'].includes(ref.kind) || undefined })),
  };
}

// The nightly run: every unsettled entry whose game should be over. Hand settles are kept.
async function autoGrade({ maxDays = 21 } = {}) {
  if (!db.hasDb()) return { connected: false };
  const entries = await load(maxDays);
  const today = etDate(), ctx = makeCtx(), out = { checked: 0, settled: 0, manual: 0, waiting: 0, errors: [] };
  for (const e of entries) {
    if (DECIDED.has(e.result)) continue;
    if (e.start ? Date.parse(e.start) > Date.now() - 3 * 3600e3 : e.date >= today) continue;
    out.checked++;
    try {
      const g = await gradeBet(e, ctx);
      if (!g) { out.waiting++; continue; }
      if (!g.result) { out.manual++; continue; }
      await q(`INSERT INTO jarvis_results (date, bet_id, result, detail, settled_by) VALUES ($1, $2, $3, $4, 'auto')
               ON CONFLICT (date, bet_id) DO UPDATE SET result = EXCLUDED.result, detail = EXCLUDED.detail, settled_by = 'auto', settled_at = NOW()
               WHERE jarvis_results.settled_by IS DISTINCT FROM 'manual' AND jarvis_results.result IS NULL`, [e.date, e.id, g.result, g.detail || null]);
      out.settled++;
    } catch (err) { out.errors.push(`${e.title}: ${String(err.message).slice(0, 120)}`); }
  }
  return out;
}

// A hand settle, or the price actually taken (either or both). Only for entries on a locked brief.
async function settle({ date, id, result, priceDec }) {
  if (!db.hasDb()) throw Object.assign(new Error('No database'), { status: 409 });
  if (result != null && result !== '' && !DECIDED.has(result)) throw Object.assign(new Error('result must be won, lost, push or void'), { status: 400 });
  const price = priceDec == null || priceDec === '' ? null : Number(priceDec);
  if (price !== null && !(price > 1 && price < 1000)) throw Object.assign(new Error('price must be a decimal price above 1'), { status: 400 });
  const entries = await load(400);
  if (!entries.some(e => e.date === date && e.id === id)) throw Object.assign(new Error('No such play on a locked brief'), { status: 404 });
  // Recording only the price taken leaves the result to the grader (settled_by stays empty).
  await q(`INSERT INTO jarvis_results (date, bet_id, result, price_dec, settled_by) VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (date, bet_id) DO UPDATE SET
             result = COALESCE(EXCLUDED.result, jarvis_results.result),
             price_dec = COALESCE(EXCLUDED.price_dec, jarvis_results.price_dec),
             settled_by = CASE WHEN EXCLUDED.result IS NOT NULL THEN 'manual' ELSE jarvis_results.settled_by END,
             settled_at = NOW()`, [date, id, result || null, price, result ? 'manual' : null]);
  return { ok: true };
}

module.exports = { computeRecord, entriesFrom, profit, getRecord, autoGrade, settle };
