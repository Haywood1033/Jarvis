// lib/grade.js — settles one bet from real results. Each grader returns
//   { result: 'won' | 'lost' | 'push' | 'void', detail }   when the bet is decided
//   null                                                   when it isn't final yet
// and throws only on a bad response (the run reports it and tries again next time).
// Markets with no machine-readable result (golf, NASCAR, NFL yardage, NHL first goal and period
// bets) return { result: null, manual: true }: they wait for a hand settle on the Record page.
//
// Sources: the NHL's own box scores for NHL bets; the sibling apps for the rest (ufcprob marks
// each play won/lost itself; cfbprob and nflprob carry final scores; hrprob grades every batter).
const { getJson } = require('./http');
const { APPS, baseUrl } = require('./sources');

const NHL_API = () => (process.env.NHL_API_BASE || 'https://api-web.nhle.com/v1').replace(/\/+$/, '');
const app = key => baseUrl(APPS.find(a => a.key === key));
const num = v => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const txt = v => (v && typeof v === 'object' ? v.default || Object.values(v)[0] : v) || '';
const normName = n => String(n || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/[.'`’]/g, '').replace(/\b(jr|sr|ii|iii|iv)\b/g, '').replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();

// Over/under against a number: exactly on the line is a push.
const overUnder = (actual, side, line) => (actual === line ? 'push' : (side === 'over') === (actual > line) ? 'won' : 'lost');

// One fetch per URL per run: many bets share a box score or a slate.
function makeCtx() {
  const cache = new Map();
  return { get: url => { if (!cache.has(url)) cache.set(url, getJson(url, { timeoutMs: 20000 })); return cache.get(url); } };
}

const GRADERS = {
  async nhl(ref, ctx) {
    const box = await ctx.get(`${NHL_API()}/gamecenter/${ref.game}/boxscore`);
    const state = String(box.gameState || '').toUpperCase();
    if (state !== 'OFF' && state !== 'FINAL') return null;
    const hs = num(box.homeTeam?.score), as = num(box.awayTeam?.score);
    const sideScore = s => (s === 'home' ? hs : as), otherScore = s => (s === 'home' ? as : hs);
    switch (ref.market) {
      case 'ml': return { result: sideScore(ref.side) > otherScore(ref.side) ? 'won' : 'lost', detail: `Final ${as}–${hs}` };
      case 'pl': { const m = sideScore(ref.side) - otherScore(ref.side) + Number(ref.line); return { result: m === 0 ? 'push' : m > 0 ? 'won' : 'lost', detail: `Final ${as}–${hs}` }; }
      case 'total': return { result: overUnder(hs + as, ref.side, Number(ref.line)), detail: `${hs + as} goals` };
    }
    const players = ['homeTeam', 'awayTeam'].flatMap(k => { const t = box.playerByGameStats?.[k] || {}; return [...(t.forwards || []), ...(t.defense || []), ...(t.goalies || [])]; });
    const p = players.find(x => String(x.playerId) === String(ref.player));
    if (['goal', 'goal2', 'sog', 'saves'].includes(ref.market)) {
      // Didn't dress, or a goalie who never got in: books void the prop.
      if (!p || (ref.market === 'saves' && (!p.toi || p.toi === '00:00'))) return { result: 'void', detail: 'Did not play' };
      const goals = num(p.goals) ?? 0, shots = num(p.sog ?? p.shots) ?? 0;
      let saves = num(p.saves);
      if (saves === null && p.saveShotsAgainst) saves = Number(String(p.saveShotsAgainst).split('/')[0]);
      if (ref.market === 'goal') return { result: goals >= 1 ? 'won' : 'lost', detail: `${goals} goal${goals === 1 ? '' : 's'}` };
      if (ref.market === 'goal2') return { result: goals >= 2 ? 'won' : 'lost', detail: `${goals} goals` };
      if (ref.market === 'sog') return { result: overUnder(shots, ref.side, Number(ref.line)), detail: `${shots} shots` };
      return { result: overUnder(saves ?? 0, ref.side, Number(ref.line)), detail: `${saves} saves` };
    }
    return { result: null, manual: true };
  },

  async ufc(ref, ctx) {
    if (!ref.event) return { result: null, manual: true };
    const p = await ctx.get(`${app('ufc')}/api/plays?event=${encodeURIComponent(ref.event)}`);
    const items = [...(p.sides?.items || []), ...(p.props?.items || [])];
    const it = items.find(x => String(x.bout) === String(ref.bout) && x.market === ref.market && (x.side || null) === (ref.side || null));
    if (!it) return { result: null, manual: true };
    return it.outcome === 'won' || it.outcome === 'lost' ? { result: it.outcome, detail: 'From the card result' } : null;
  },

  async cfb(ref, ctx) {
    const s = await ctx.get(`${app('cfb')}/api/slate?date=${ref.date}`);
    const g = (s.games || []).find(x => String(x.id) === String(ref.gameId));
    if (!g) return { result: null, manual: true };
    if (g.state !== 'post' || g.hp == null || g.ap == null) return null;
    const mine = ref.side === 'home' ? g.hp : g.ap, theirs = ref.side === 'home' ? g.ap : g.hp;
    return { result: mine === theirs ? 'push' : mine > theirs ? 'won' : 'lost', detail: `Final ${g.ap}–${g.hp}` };
  },

  async 'nfl-ml'(ref, ctx) {
    const tm = await ctx.get(`${app('nfl')}/api/team-model?week=${ref.week}${ref.year ? `&year=${ref.year}` : ''}`);
    const g = (tm.games || []).find(x => String(x.gameId || x.id) === String(ref.gameId));
    if (!g) return { result: null, manual: true };
    if (!g.completed || g.homeScore == null || g.awayScore == null) return null;
    const mine = ref.side === 'home' ? g.homeScore : g.awayScore, theirs = ref.side === 'home' ? g.awayScore : g.homeScore;
    // A tie on a two-way moneyline is refunded by most books.
    return { result: mine === theirs ? 'push' : mine > theirs ? 'won' : 'lost', detail: `Final ${g.awayScore}–${g.homeScore}` };
  },

  async mlb(ref, ctx) {
    const h = await ctx.get(`${app('mlb')}/api/history`);
    const rec = (h.records || []).find(r => r.date === ref.date);
    if (!rec || !rec.resultsAdded) return null;
    const p = (rec.predictions || []).find(x => normName(x.name) === normName(ref.name));
    if (!p) return { result: null, manual: true };
    if (p.hit === 1) return { result: 'won', detail: 'Homered' };
    if (p.hit === 0) return { result: 'lost', detail: `No home run${p.pa ? ` in ${p.pa} PA` : ''}` };
    return p.dnp ? { result: 'void', detail: 'Did not play' } : null;
  },
};

async function gradeBet(bet, ctx = makeCtx()) {
  const ref = bet.ref || {};
  const g = GRADERS[ref.kind];
  if (!g) return { result: null, manual: true };
  return g(ref, ctx);
}

module.exports = { gradeBet, makeCtx, GRADERS, overUnder, normName };
