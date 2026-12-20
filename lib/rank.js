// lib/rank.js — the money logic. Deterministic: the language model never sizes a bet.
//
// 1. Trust. An app's number is believed over the market's only as far as its live graded record
//    has earned: weight w = n / (n + K) on the model, the rest on the market, capped at W_MAX.
//    An app with no graded record gets the floor W_MIN, so its edge is mostly discounted.
// 2. Adjusted chance. With a market reference: p = market + w × (model − market). Without one
//    there is nothing to shrink toward, so the play can't be a bet: it's a lean.
// 3. Classes.
//    bet          a real price exists and the adjusted chance still clears MIN_EV at that price
//    price-check  a market reference exists (spread, line) but no price we can see: we give the
//                 worst price at which it's a bet, the user checks their book
//    lean         the model alone likes it; shown with the price it would need, never staked
//    pass         everything else (kept for the reasoning, not shown as a play)
// 4. Stakes. Quarter Kelly on the adjusted chance, capped per bet and per day, longshots capped
//    lower, at most MAX_PER_EVENT bets on one game/race/card (correlated outcomes).
const { decimalToAmerican, clampP } = require('./odds');

const CFG = {
  MIN_EV: 0.03,            // the same 3% bar every sibling app uses for a value play
  MIN_EDGE: 0.015,         // adjusted chance at least 1.5 points above the market's (3% EV at −110 needs ~1.6)
  LEAN_CUSHION: 0.10,      // a model-only lean needs a price 10% better than fair to be worth it
  KELLY: 0.25,
  MAX_STAKE: 0.02,         // per bet, share of bankroll
  MAX_STAKE_LONGSHOT: 0.0075, // decimal price ≥ 6 (+500 or longer)
  MAX_DAY: 0.08,           // all of today's bets together
  MAX_PER_EVENT: 2,
  MAX_BETS: 8,
  W_MIN: 0.15, W_MAX: 0.6,
  K: { nhl: 600, nfl: 300, cfb: 400, ufc: 300, mlb: 3000, golf: 400, nascar: 400 },
};

function trustWeight(appKey, record) {
  const n = Math.max(0, record?.n || 0), k = CFG.K[appKey] || 500;
  return Math.min(CFG.W_MAX, Math.max(CFG.W_MIN, n / (n + k)));
}

const round = (x, d = 4) => (x === null || x === undefined ? null : +x.toFixed(d));

function evaluate(c, w) {
  const m = c.market;
  const out = { ...c, trust: round(w, 3), adjProb: null, edge: null, ev: null, minPrice: null, class: 'pass', stake: 0, why: [] };
  if (m && m.prob) {
    const p = clampP(m.prob + w * (c.modelProb - m.prob));
    out.adjProb = round(p);
    out.edge = round(p - m.prob);
    const needDec = (1 + CFG.MIN_EV) / p;
    out.minPrice = { dec: round(needDec, 3), american: decimalToAmerican(needDec) };
    if (m.price && m.price.dec) {
      out.ev = round(p * m.price.dec - 1);
      if (out.ev >= CFG.MIN_EV && out.edge >= CFG.MIN_EDGE) out.class = 'bet';
      else out.why.push(out.ev < CFG.MIN_EV ? `EV ${(out.ev * 100).toFixed(1)}% after trust discount, under the ${CFG.MIN_EV * 100}% bar` : 'edge under 1.5 points');
    } else if (out.edge >= CFG.MIN_EDGE) out.class = 'price-check';
    else out.why.push('model and market agree');
  } else {
    // Model only: the price it would need, with a cushion because nothing checks the model.
    const needDec = (1 + CFG.LEAN_CUSHION) / c.modelProb;
    out.adjProb = round(c.modelProb);
    out.minPrice = { dec: round(needDec, 3), american: decimalToAmerican(needDec) };
    out.class = (c.sharp || /elite|all-star|strong/i.test(c.tier || '') || c.lists.includes('sharp')) ? 'lean' : 'pass';
    if (out.class === 'pass') out.why.push('model only, not one of the app\'s top-tier plays');
  }
  if (out.class === 'bet' && m.price.assumed) { out.class = 'price-check'; out.why.push('price assumed at −110; confirm it'); }
  if (c.start && Date.parse(c.start) < Date.now()) { out.class = 'pass'; out.why.push('already started'); }
  return out;
}

function kelly(p, dec) {
  const b = dec - 1;
  return b > 0 ? Math.max(0, (b * p - (1 - p)) / b) : 0;
}

const eventKey = c => `${c.app}|${c.sub || c.event}`;

// Order: expected value where there's a price, else the edge over the market. Model-only plays
// have neither and sort last (leans are ordered by their own chance below).
const score = x => (x.ev !== null ? x.ev : x.edge !== null ? x.edge : -1);

function rank(scans, { bankroll = 1000 } = {}) {
  const trust = Object.fromEntries(scans.map(s => [s.app, trustWeight(s.app, s.record)]));
  const all = scans.flatMap(s => s.plays.map(c => evaluate(c, trust[s.app])));
  all.sort((a, b) => score(b) - score(a));

  // Stakes, in order of expected value, under the caps.
  const perEvent = new Map();
  let day = 0;
  const bets = [];
  for (const x of all.filter(x => x.class === 'bet')) {
    const ek = eventKey(x);
    if ((perEvent.get(ek) || 0) >= CFG.MAX_PER_EVENT || bets.length >= CFG.MAX_BETS) { x.class = 'pass'; x.why.push('cap: too many bets on this event or today'); continue; }
    const cap = x.market.price.dec >= 6 ? CFG.MAX_STAKE_LONGSHOT : CFG.MAX_STAKE;
    let f = Math.min(cap, CFG.KELLY * kelly(x.adjProb, x.market.price.dec), CFG.MAX_DAY - day);
    if (f < 0.001) { x.class = 'pass'; x.why.push('daily exposure cap reached'); continue; }
    f = Math.round(f * 10000) / 10000;
    x.stake = f; x.stakeUnits = round(f * 100, 2); x.stakeAmount = Math.round(f * bankroll * 100) / 100;
    day += f; perEvent.set(ek, (perEvent.get(ek) || 0) + 1); bets.push(x);
  }
  const priceChecks = all.filter(x => x.class === 'price-check').slice(0, 10);
  const leans = all.filter(x => x.class === 'lean').sort((a, b) => b.adjProb - a.adjProb).slice(0, 10);
  const expected = bets.reduce((s, x) => s + x.stake * x.ev, 0);
  return {
    config: { ...CFG, K: undefined },
    trust: scans.map(s => ({ app: s.app, sport: s.sport, weight: trust[s.app], record: s.record })),
    bets, priceChecks, leans,
    totals: { candidates: all.length, bets: bets.length, exposure: round(day, 4), expectedProfit: round(expected, 5), bankroll },
    passed: all.filter(x => x.class === 'pass').slice(0, 40),
  };
}

module.exports = { rank, evaluate, trustWeight, kelly, CFG };
