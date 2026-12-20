// lib/brief.js — one day's brief: scan every app, rank, ask the analyst, lock.
//
// Picks lock (house rule): the first complete brief of a day is saved write-once and every later
// request returns that saved copy. A database that doesn't answer writes nothing and the page
// shows "unconfirmed". If the analyst is unavailable the brief still goes out on the numbers
// alone, marked as such, and is not locked, so a later run can complete it.
const { scanAll, etDate } = require('./sources');
const { rank } = require('./rank');
const { think, applyVerdicts } = require('./brain');
const db = require('./db');

const bankroll = () => Number(process.env.BANKROLL) || 1000;

async function loadSaved(date) {
  if (!db.hasDb()) return { state: 'no-db' };
  try {
    const r = await db.query('SELECT brief, saved_at FROM jarvis_briefs WHERE date = $1', [date]);
    return r.rows[0] ? { state: 'locked', brief: r.rows[0].brief, savedAt: r.rows[0].saved_at } : { state: 'none' };
  } catch (e) { return { state: 'db-error', error: e.message }; }
}

async function save(date, brief) {
  // ON CONFLICT DO NOTHING keeps it write-once even when two runs race; whatever is stored wins.
  await db.query('INSERT INTO jarvis_briefs (date, brief) VALUES ($1, $2) ON CONFLICT (date) DO NOTHING', [date, brief]);
  return loadSaved(date);
}

async function buildBrief({ date = etDate(), only = null } = {}) {
  const t0 = Date.now();
  const scans = await scanAll(only);
  const board = rank(scans, { bankroll: bankroll() });
  const steps = [
    { title: 'Scanned the apps', detail: scans.map(s => `${s.sport}: ${s.status === 'ok' ? `${s.plays.length} plays${s.event ? ` (${s.event})` : ''}` : s.status === 'empty' ? `nothing today${s.note ? ` (${s.note})` : ''}` : `unreachable (${s.error})`}`).join(' · ') },
    { title: 'Weighed each app by its record', detail: board.trust.map(t => `${t.sport} ${Math.round(t.weight * 100)}% model / ${100 - Math.round(t.weight * 100)}% market (${t.record?.n || 0} ${t.record?.unit || 'graded'})`).join(' · ') },
    { title: 'Priced and filtered', detail: `${board.totals.candidates} candidates → ${board.bets.length} bets clear ${board.config.MIN_EV * 100}% EV after the trust discount, ${board.priceChecks.length} need a price check, ${board.leans.length} model-only leans.` },
  ];
  let analyst = null, final = board, analystError = null;
  try {
    analyst = await think(board, scans, date);
    final = applyVerdicts(board, analyst.analysis);
  } catch (e) { analystError = e.message; }

  return {
    date, generatedAt: new Date().toISOString(), ms: Date.now() - t0, bankroll: bankroll(),
    apps: scans.map(({ plays, ...s }) => ({ ...s, plays: plays.length })),
    pipeline: steps,
    analysis: analyst ? analyst.analysis : null,
    reasoning: analyst ? analyst.reasoning : null,
    analyst: analyst ? { ok: true, usage: analyst.usage } : { ok: false, error: analystError },
    board: { ...final, passed: final.passed.slice(0, 25) },
  };
}

// The page's entry point. `force` (the cron, or a manual run with the key) builds even when a
// copy exists, but still never overwrites a locked one.
async function getBrief({ date = etDate(), build = true } = {}) {
  const saved = await loadSaved(date);
  if (saved.state === 'locked') return { ...saved.brief, lock: { state: 'locked', savedAt: saved.savedAt } };
  if (!build || date !== etDate()) return { date, lock: { state: saved.state === 'db-error' ? 'unconfirmed' : 'none' }, empty: true, note: date !== etDate() ? 'No brief was saved for that day.' : null };
  const brief = await buildBrief({ date });
  if (!brief.analyst.ok) return { ...brief, lock: { state: 'draft', note: 'Analyst unavailable: numbers only, not locked.' } };
  if (saved.state === 'no-db') return { ...brief, lock: { state: 'unconfirmed', note: 'No database: this brief is not saved.' } };
  try {
    const r = await save(date, brief);
    return r.state === 'locked' ? { ...r.brief, lock: { state: 'locked', savedAt: r.savedAt } } : { ...brief, lock: { state: 'unconfirmed' } };
  } catch (e) { return { ...brief, lock: { state: 'unconfirmed', note: 'The database did not answer, so nothing was saved.' } }; }
}

async function listBriefs(limit = 30) {
  if (!db.hasDb()) return { connected: false, days: [] };
  try {
    const r = await db.query(`SELECT date, saved_at, brief->'analysis'->>'headline' AS headline, brief->'board'->'totals' AS totals FROM jarvis_briefs ORDER BY date DESC LIMIT $1`, [limit]);
    return { connected: true, days: r.rows.map(x => ({ date: x.date, savedAt: x.saved_at, headline: x.headline, totals: x.totals })) };
  } catch (e) { return { connected: false, error: e.message, days: [] }; }
}

module.exports = { getBrief, buildBrief, listBriefs, loadSaved };
