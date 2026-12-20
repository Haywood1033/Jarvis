// lib/sources.js — the seven sibling apps Jarvis scans, and how each one's answer becomes the same
// candidate shape. Every app is reached over HTTP at its own deployment; the base URLs come from
// environment variables so a renamed Vercel project needs no code change.
//
// Candidate: { id, app, sport, event, title, sub, start, modelProb,
//              market: { prob, source, price: { dec, american, assumed } | null } | null,
//              tier, sharp, lists, reasons, flags }
//   market.prob   what the market thinks (a price with its margin removed, or a spread turned into
//                 a chance); null when the app has no market reference at all.
//   market.price  a real price someone can bet at. `assumed: true` marks the standard −110 on a
//                 yardage line, which books hang on both sides but ESPN's feed doesn't carry.
const { extractPlays } = require('./extract');
const { americanToDecimal, decimalToAmerican, asProb, spreadToProb } = require('./odds');
const { getJson } = require('./http');

const APPS = [
  { key: 'nhl', sport: 'NHL', label: 'nhlprob', env: 'NHLPROB_URL', fallback: 'https://nhlprob-spgb.vercel.app' },
  { key: 'nfl', sport: 'NFL', label: 'nflprob', env: 'NFLPROB_URL', fallback: 'https://nflprob.vercel.app' },
  { key: 'cfb', sport: 'College football', label: 'cfbprob', env: 'CFBPROB_URL', fallback: 'https://cfbprob.vercel.app' },
  { key: 'ufc', sport: 'UFC', label: 'ufcprob', env: 'UFCPROB_URL', fallback: 'https://ufcprob.vercel.app' },
  { key: 'mlb', sport: 'MLB home runs', label: 'hrprob', env: 'HRPROB_URL', fallback: 'https://hrprob-9rx8.vercel.app' },
  { key: 'golf', sport: 'PGA Tour', label: 'golfprob', env: 'GOLFPROB_URL', fallback: 'https://golfprob.vercel.app' },
  { key: 'nascar', sport: 'NASCAR', label: 'nascarprob', env: 'NASCARPROB_URL', fallback: 'https://nascarprob.vercel.app' },
];

const baseUrl = app => (process.env[app.env] || app.fallback).replace(/\/+$/, '');
const price = (dec, assumed = false) => (dec && dec > 1 ? { dec, american: decimalToAmerican(dec), assumed } : null);
// Two prices for the two sides of one bet → each side's chance with the book's margin removed.
function devig(decA, decB) {
  if (!decA || !decB) return null;
  const a = 1 / decA, b = 1 / decB;
  return { a: a / (a + b), b: b / (a + b) };
}
const cand = (app, x) => ({ app: app.key, sport: app.sport, tier: null, sharp: false, lists: [], reasons: [], flags: [], sub: null, start: null, market: null, ...x, id: `${app.key}:${x.id}`.replace(/\s+/g, '-').toLowerCase().slice(0, 120) });

// Generic plays (nhl, ufc, golf, nascar): the app's own Best-plays list. A price on the item is
// the book's; its implied chance (single-sided, so margin included) is the market reference.
function fromPlays(app, payload, event, refExtra = {}) {
  return extractPlays(payload).map(p => cand(app, {
    ref: { ...refExtra, ...p.ref, playKind: p.ref.kind || null, kind: app.key },
    id: p.key, event, title: p.title, sub: p.sub, modelProb: p.prob, tier: p.tier, sharp: p.sharp, lists: p.lists,
    reasons: p.reasons, flags: [...p.flags, ...(p.marketWarn ? [p.marketWarn] : [])],
    market: p.price ? { prob: 1 / p.price.dec, source: p.price.source || 'book price (margin included)', price: price(p.price.dec) } : null,
  }));
}

const ADAPTERS = {
  async nhl(app, base) {
    const p = await getJson(`${base}/api/plays`);
    return { event: `NHL ${p.date}`, plays: fromPlays(app, p, `NHL ${p.date}`, { date: p.date }), note: p.sharp?.slateRead || null };
  },
  async ufc(app, base) {
    const p = await getJson(`${base}/api/plays`, { method: 'POST', body: { book: '' } });
    const event = p.event?.name || 'UFC card';
    return { event, start: p.event?.start || null, plays: fromPlays(app, p, event, { event: p.event?.id || null }).map(c => ({ ...c, start: p.event?.start || null })) };
  },
  async golf(app, base) {
    const p = await getJson(`${base}/api/plays?tour=pga`, { method: 'POST', body: {} });
    return { event: p.event?.name || 'PGA Tour event', plays: fromPlays(app, p, p.event?.name || 'PGA Tour', { event: p.event?.id || null }) };
  },
  async nascar(app, base) {
    const p = await getJson(`${base}/api/plays`, { method: 'POST', body: {} });
    return { event: p.race?.name || 'NASCAR race', plays: fromPlays(app, p, p.race?.name || 'NASCAR', { event: p.race?.id || null }) };
  },

  // College football: one pick per game, a win chance. The spread is the market reference (no
  // moneyline price in the app), so these come out as "take it at this price or better".
  async cfb(app, base) {
    const s = await getJson(`${base}/api/slate`);
    const plays = (s.games || []).filter(g => g.state === 'pre' && g.pick).map(g => {
      const home = g.pick.side === 'home', spread = g.line && g.line.homeSpread != null ? (home ? g.line.homeSpread : -g.line.homeSpread) : null;
      const mp = spreadToProb(spread, 16);
      return cand(app, {
        id: `${g.id}-${g.pick.team?.name}`, event: `CFB ${s.date}`, ref: { kind: 'cfb', date: s.date, gameId: g.id, side: g.pick.side }, title: `${g.pick.team?.name} to win`, sub: `${g.away?.name} @ ${g.home?.name}`, start: g.date,
        modelProb: g.pick.prob, tier: g.pick.tier || null, sharp: !!g.pick.sharp, lists: [g.pick.sharp ? 'sharp' : 'slate'],
        flags: (g.pick.flags || []).map(f => f.text || f.key).slice(0, 3),
        market: mp ? { prob: mp, source: `spread ${spread > 0 ? '+' : ''}${spread}`, price: null } : null,
      });
    });
    return { event: `CFB ${s.date}`, plays };
  },

  // NFL: moneyline sides from the team model (priced by the real moneylines when they exist),
  // and yardage overs/unders against the book's line. Anytime TD has no market in the feed.
  async nfl(app, base) {
    const cw = await getJson(`${base}/api/current-week`);
    const week = cw.week || cw.currentWeek || cw.number;
    if (!week) return { event: 'NFL', plays: [], note: 'No current week' };
    const [tm, ...yards] = await Promise.all([
      getJson(`${base}/api/team-model?week=${week}`),
      ...['rec-props', 'rush-props', 'pass-props'].map(r => getJson(`${base}/api/${r}?week=${week}`).catch(() => ({ players: [] }))),
    ]);
    const event = `NFL week ${week}`, plays = [];
    for (const g of tm.games || []) {
      if (!g.model || g.state === 'in' || g.state === 'post' || g.completed) continue;
      const m = g.market || {}, pHome = asProb(g.model.homeWinProb);
      if (pHome === null) continue;
      const home = pHome >= 0.5, team = home ? (g.homeTeam || g.homeAbbr) : (g.awayTeam || g.awayAbbr);
      const decH = americanToDecimal(m.homeMoneyline), decA = americanToDecimal(m.awayMoneyline), fair = devig(decH, decA);
      const spread = home ? m.homeSpread : m.awaySpread;
      const market = fair ? { prob: home ? fair.a : fair.b, source: 'moneyline (margin removed)', price: price(home ? decH : decA) }
        : spread != null ? { prob: spreadToProb(spread, 13.5), source: `spread ${spread > 0 ? '+' : ''}${spread}`, price: null } : null;
      plays.push(cand(app, { id: `${g.id || g.gameId}-ml`, event, ref: { kind: 'nfl-ml', week, year: tm.year || cw.year || null, gameId: g.id || g.gameId, side: home ? 'home' : 'away' }, title: `${team} moneyline`, sub: `${g.awayAbbr} @ ${g.homeAbbr}`, start: g.date || null, modelProb: home ? pHome : 1 - pHome, lists: ['team model'], market,
        reasons: [`Model ${g.model.homeImplied}–${g.model.awayImplied} (home–away implied points)`, m.homeQbStatus && m.homeQbStatus !== 'starter' ? `Home QB status: ${m.homeQbStatus}` : null].filter(Boolean) }));
    }
    const kinds = ['receiving yards', 'rushing yards', 'passing yards'];
    yards.forEach((r, i) => {
      for (const p of (r.players || [])) {
        const l = p.line;
        if (!l || l.line == null || l.modelOver == null || (p.kickoff && Date.parse(p.kickoff) < Date.now())) continue;
        const over = l.modelOver >= 50, pm = (over ? l.modelOver : 100 - l.modelOver) / 100;
        const pr = americanToDecimal(over ? l.overPrice : l.underPrice);
        const mkt = l.bookOver != null ? (over ? l.bookOver : 100 - l.bookOver) / 100 : 0.5;
        plays.push(cand(app, { id: `${p.name}-${kinds[i]}-${over ? 'o' : 'u'}`, event, ref: { kind: 'nfl-yards', week, name: p.name, stat: kinds[i], side: over ? 'over' : 'under', line: l.line }, title: `${p.name} ${over ? 'over' : 'under'} ${l.line} ${kinds[i]}`, sub: p.team || null, start: p.kickoff || null, modelProb: pm, lists: [kinds[i]],
          reasons: [`Projected ${p.projected} vs the book's ${l.line}`], market: { prob: mkt, source: l.bookOver != null ? 'book line, both sides priced' : 'book line (hung near 50/50)', price: pr ? price(pr) : price(americanToDecimal(-110), true) } }));
      }
    });
    return { event, plays };
  },

  // MLB home runs: the app computes its board in the browser and saves the day's tracked set to
  // its history. Jarvis reads today's saved set; a day nobody has opened the app has none.
  async mlb(app, base) {
    const h = await getJson(`${base}/api/history`);
    const today = etDate();
    const rec = (h.records || []).find(r => r.date === today);
    if (!rec || !Array.isArray(rec.predictions) || !rec.predictions.length) return { event: `MLB ${today}`, plays: [], note: 'No home-run board saved for today (offseason, or the app has not been opened yet today).' };
    const lock = rec.signalLock || {};
    const plays = rec.predictions.map(p => {
      const dec = americanToDecimal(p.bookOdds), sig = lock[p.name] || {};
      return cand(app, { id: `${p.name}-hr`, event: `MLB ${today}`, ref: { kind: 'mlb', date: today, name: p.name }, title: `${p.name} to hit a home run`, sub: p.team, modelProb: asProb(p.hrp), tier: sig.badge || null, lists: [p.sel || 'board'],
        reasons: sig.count ? [`${sig.count} of 8 signals: ${(sig.signals || []).join(', ')}`.slice(0, 160)] : [],
        market: dec ? { prob: 1 / dec, source: 'book price (margin included)', price: price(dec) } : null });
    }).filter(c => c.modelProb !== null);
    return { event: `MLB ${today}`, plays };
  },
};

// The live record each app keeps: how many graded games/events it has, and (where it says)
// how its predicted rate compares with what happened. Jarvis uses this to decide how far to
// believe an app over the market. Endpoints and shapes differ per app; read them loosely.
const RECORD_ROUTES = { nhl: '/api/grades', ufc: '/api/grades', golf: '/api/grades', nascar: '/api/grades', cfb: '/api/accuracy', nfl: '/api/history', mlb: '/api/history' };

function readRecord(key, r) {
  if (!r || typeof r !== 'object') return { n: 0, unit: 'graded', note: 'No record' };
  const t = r.totals || r.summary || {};
  switch (key) {
    case 'nhl': return { n: t.games || 0, unit: 'games', note: t.games ? `Favorites won ${t.favoritesWon} of ${t.games} (model expected ${pctOf(t.favoritePredicted, t.games)})` : (r.note || 'No graded games yet') };
    case 'ufc': return { n: t.bouts || 0, unit: 'bouts', note: t.bouts ? `Picked ${Math.round((t.accuracy || 0) * 100)}% of ${t.bouts} bouts right` : (r.note || 'No graded cards yet') };
    case 'nascar': return { n: (t.races || 0) * 8, unit: 'driver results', note: t.races ? `${t.races} races graded; winner in the model's top 5 in ${t.winnerInModelTop5}` : (r.note || 'No graded races yet') };
    case 'golf': return { n: (r.eventsGraded || 0) * 10, unit: 'player results', note: r.eventsGraded ? `${r.eventsGraded} events graded` : (r.note || 'No graded events yet') };
    case 'cfb': { const g = t.games || t.all || {}; return { n: g.n || 0, unit: 'games', note: g.n ? `Picks won ${g.won} of ${g.n} (model expected ${Math.round((g.predicted || 0) * 100)}%)` : (r.note || 'No graded picks yet') }; }
    case 'mlb': { const recs = (r.records || []).filter(x => x.resultsAdded); const rows = recs.flatMap(x => x.predictions || []).filter(p => p.hit === 0 || p.hit === 1);
      const hit = rows.filter(p => p.hit === 1).length, exp = rows.reduce((s, p) => s + (asProb(p.hrp) || 0), 0);
      return { n: rows.length, unit: 'batter-games', note: rows.length ? `${hit} homers vs ${exp.toFixed(0)} predicted over ${recs.length} days` : 'No graded days yet' }; }
    case 'nfl': { const recs = (Array.isArray(r.records) ? r.records : []).filter(x => x.resultsAdded); return { n: recs.length * 14, unit: 'games (approx.)', note: recs.length ? `${recs.length} graded weeks` : 'No graded weeks yet' }; }
    default: return { n: 0, unit: 'graded', note: 'No record' };
  }
}
const pctOf = (pred, n) => (pred == null ? '—' : pred <= 1 ? `${Math.round(pred * 100)}%` : `${Math.round((pred / n) * 100)}%`);

// Today's date in US Eastern, the calendar every app uses (the slate day rolls over at 6am ET).
function etDate(d = new Date()) {
  const shifted = new Date(d.getTime() - 6 * 3600e3);
  return shifted.toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
}

// Scan one app: its plays and its record. Never throws: a down app is reported, not fatal.
async function scanApp(app) {
  const base = baseUrl(app), t0 = Date.now();
  const [plays, rec] = await Promise.allSettled([ADAPTERS[app.key](app, base), getJson(`${base}${RECORD_ROUTES[app.key]}`)]);
  const record = readRecord(app.key, rec.status === 'fulfilled' ? rec.value : null);
  if (plays.status === 'rejected') return { app: app.key, sport: app.sport, label: app.label, base, status: 'error', error: String(plays.reason?.message || plays.reason).slice(0, 200), plays: [], record, ms: Date.now() - t0 };
  const v = plays.value;
  const list = (v.plays || []).filter(c => c.modelProb !== null && c.modelProb > 0 && c.modelProb < 1);
  return { app: app.key, sport: app.sport, label: app.label, base, status: list.length ? 'ok' : 'empty', event: v.event || null, note: v.note || null, plays: list, record, ms: Date.now() - t0 };
}

async function scanAll(only = null) {
  const apps = only ? APPS.filter(a => only.includes(a.key)) : APPS;
  return Promise.all(apps.map(scanApp));
}

module.exports = { APPS, ADAPTERS, scanAll, scanApp, readRecord, fromPlays, etDate, baseUrl, devig };
