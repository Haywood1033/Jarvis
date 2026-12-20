// The record: P&L math, each grader on real-shaped results, and (with TEST_DATABASE_URL) the
// whole path through Postgres: locked brief → nightly grade → hand settle.
const test = require('node:test');
const assert = require('node:assert/strict');

const { computeRecord, profit } = require('../lib/record');
const { gradeBet, makeCtx, overUnder } = require('../lib/grade');

const E = x => ({ date: '2026-12-01', cls: 'bet', app: 'nhl', sport: 'NHL', title: 't', stake: 0.01, bankroll: 1000, bookDec: 2, minDec: null, believed: 0.55, ev: 0.1, conviction: 'high', result: null, priceTaken: null, ...x });

test('profit: won pays the price taken, else the brief\'s; push and void are flat', () => {
  assert.equal(profit(E({ result: 'won' })), 0.01);
  assert.ok(Math.abs(profit(E({ result: 'won', priceTaken: 2.5 })) - 0.015) < 1e-12);
  assert.equal(profit(E({ result: 'lost' })), -0.01);
  assert.equal(profit(E({ result: 'push' })), 0);
  assert.equal(profit(E({ result: 'void' })), 0);
  assert.equal(overUnder(3, 'over', 2.5), 'won');
  assert.equal(overUnder(3, 'under', 3), 'push');
});

test('computeRecord: totals, ROI, luck band, groups, curve, paper record', () => {
  const entries = [
    E({ id: 'a', date: '2026-12-01', result: 'won' }),
    E({ id: 'b', date: '2026-12-01', result: 'lost', sport: 'UFC', conviction: 'low' }),
    E({ id: 'c', date: '2026-12-02', result: 'won', priceTaken: 3 }),
    E({ id: 'd', date: '2026-12-02', result: 'void' }),
    E({ id: 'e', date: '2026-12-03', result: null, start: new Date(Date.now() - 86400e3).toISOString() }),
    E({ id: 'f', date: '2026-12-20', result: null, start: new Date(Date.now() + 86400e3).toISOString() }),
    E({ id: 'g', cls: 'check', stake: 0, minDec: 1.8, believed: 0.6, result: 'won' }),
    E({ id: 'h', cls: 'check', stake: 0, minDec: 1.8, believed: 0.6, result: 'lost' }),
    E({ id: 'i', cls: 'lean', stake: 0, believed: 0.4, result: 'won' }),
  ];
  const r = computeRecord(entries, { today: '2026-12-20' });
  const b = r.bets;
  assert.equal(b.n, 6); assert.equal(b.settled, 4); assert.equal(b.won, 2); assert.equal(b.lost, 1); assert.equal(b.void, 1);
  assert.ok(Math.abs(b.pnl - (0.01 - 0.01 + 0.02)) < 1e-12, `pnl ${b.pnl}`);
  assert.ok(Math.abs(b.staked - 0.03) < 1e-12);
  assert.ok(Math.abs(b.roi - 0.02 / 0.03) < 1e-9);
  assert.ok(Math.abs(b.expected - 0.003) < 1e-12);
  assert.ok(b.luck.low < b.expected && b.luck.high > b.expected);
  assert.equal(b.needsSettling, 1, 'started yesterday, no result');
  assert.equal(b.pending, 1, 'tomorrow');
  assert.deepEqual(r.curve.map(c => c.date), ['2026-12-01', '2026-12-02']);
  assert.ok(Math.abs(r.curve[1].total - 0.02) < 1e-12);
  assert.equal(r.bySport.find(s => s.key === 'UFC').lost, 1);
  assert.equal(r.byConviction.find(s => s.key === 'high').won, 2);
  assert.equal(r.checks.won, 1); assert.equal(r.checks.paperN, 2);
  assert.ok(Math.abs(r.checks.paperUnits - (0.8 - 1)) < 1e-12);
  assert.equal(r.leans.hitRate, 1);
});

// NHL box score in the API's own shape (as nhlprob's fixtures and parser read it).
const box = (state = 'OFF') => ({
  id: 2026020500, gameState: state, homeTeam: { abbrev: 'BOS', score: 4 }, awayTeam: { abbrev: 'TOR', score: 2 },
  playerByGameStats: {
    homeTeam: { forwards: [{ playerId: 1, name: { default: 'Scorer One' }, goals: 2, sog: 5, toi: '18:00' }], defense: [], goalies: [{ playerId: 9, name: { default: 'Goalie Nine' }, toi: '60:00', saves: 30, shotsAgainst: 32 }] },
    awayTeam: { forwards: [{ playerId: 2, name: { default: 'Blank Two' }, goals: 0, sog: 2, toi: '15:00' }], defense: [], goalies: [{ playerId: 8, toi: '00:00', saves: 0, shotsAgainst: 0 }, { playerId: 7, toi: '60:00', saveShotsAgainst: '25/29' }] },
  },
});

function withFetch(routes, fn) {
  return async () => {
    const real = global.fetch;
    global.fetch = async url => { const u = new URL(url), k = Object.keys(routes).find(k => `${u.host}${u.pathname}${u.search}`.startsWith(k)); return k ? new Response(JSON.stringify(routes[k])) : new Response('no', { status: 404 }); };
    try { await fn(); } finally { global.fetch = real; }
  };
}

test('graders: NHL from the box score', withFetch({ 'api-web.nhle.com/v1/gamecenter/2026020500/boxscore': box(), 'api-web.nhle.com/v1/gamecenter/2026020501/boxscore': box('LIVE') }, async () => {
  const g = ref => gradeBet({ ref: { kind: 'nhl', game: 2026020500, ...ref } }, makeCtx());
  assert.equal((await g({ market: 'goal', player: 1 })).result, 'won');
  assert.equal((await g({ market: 'goal2', player: 1 })).result, 'won');
  assert.equal((await g({ market: 'goal', player: 2 })).result, 'lost');
  assert.equal((await g({ market: 'goal', player: 555 })).result, 'void', 'scratched');
  assert.equal((await g({ market: 'sog', player: 1, side: 'over', line: 4.5 })).result, 'won');
  assert.equal((await g({ market: 'sog', player: 2, side: 'over', line: 2.5 })).result, 'lost');
  assert.equal((await g({ market: 'saves', player: 9, side: 'over', line: 28.5 })).result, 'won');
  assert.equal((await g({ market: 'saves', player: 7, side: 'under', line: 25.5 })).result, 'won', 'older "25/29" format');
  assert.equal((await g({ market: 'saves', player: 8, side: 'over', line: 20.5 })).result, 'void', 'backup who never played');
  assert.equal((await g({ market: 'ml', side: 'home' })).result, 'won');
  assert.equal((await g({ market: 'ml', side: 'away' })).result, 'lost');
  assert.equal((await g({ market: 'pl', side: 'home', line: -1.5 })).result, 'won');
  assert.equal((await g({ market: 'pl', side: 'home', line: -2 })).result, 'push');
  assert.equal((await g({ market: 'total', side: 'under', line: 6 })).result, 'push');
  assert.equal((await g({ market: 'first', player: 1 })).manual, true, 'first goal waits for a hand settle');
  assert.equal(await gradeBet({ ref: { kind: 'nhl', game: 2026020501, market: 'goal', player: 1 } }), null, 'still live');
}));

test('graders: UFC, CFB, NFL, MLB from the sibling apps; unknown markets wait for a hand settle', withFetch({
  'ufcprob.vercel.app/api/plays?event=77': { sides: { items: [{ bout: 'b1', market: 'win', side: 'A', outcome: 'won' }] }, props: { items: [{ bout: 'b1', market: 'ko', side: 'B', outcome: 'lost' }, { bout: 'b2', market: 'dec', side: 'A', outcome: null }] } },
  'cfbprob.vercel.app/api/slate?date=2026-12-19': { games: [{ id: '5', state: 'post', hp: 31, ap: 17 }, { id: '6', state: 'in', hp: null, ap: null }] },
  'nflprob.vercel.app/api/team-model?week=16': { games: [{ gameId: 'g1', completed: true, homeScore: 20, awayScore: 23 }, { gameId: 'g2', completed: true, homeScore: 17, awayScore: 17 }] },
  'hrprob-9rx8.vercel.app/api/history': { records: [{ date: '2026-07-04', resultsAdded: true, predictions: [{ name: 'Ronald Acuña Jr.', hit: 1 }, { name: 'Pat Out', hit: null, dnp: true }, { name: 'No Pop', hit: 0, pa: 4 }] }, { date: '2026-07-05', resultsAdded: false, predictions: [] }] },
}, async () => {
  const g = ref => gradeBet({ ref }, makeCtx());
  assert.equal((await g({ kind: 'ufc', event: '77', bout: 'b1', market: 'win', side: 'A' })).result, 'won');
  assert.equal((await g({ kind: 'ufc', event: '77', bout: 'b1', market: 'ko', side: 'B' })).result, 'lost');
  assert.equal(await g({ kind: 'ufc', event: '77', bout: 'b2', market: 'dec', side: 'A' }), null, 'fight not decided');
  assert.equal((await g({ kind: 'cfb', date: '2026-12-19', gameId: '5', side: 'home' })).result, 'won');
  assert.equal((await g({ kind: 'cfb', date: '2026-12-19', gameId: '5', side: 'away' })).result, 'lost');
  assert.equal(await g({ kind: 'cfb', date: '2026-12-19', gameId: '6', side: 'home' }), null);
  assert.equal((await g({ kind: 'nfl-ml', week: 16, gameId: 'g1', side: 'home' })).result, 'lost');
  assert.equal((await g({ kind: 'nfl-ml', week: 16, gameId: 'g2', side: 'away' })).result, 'push', 'tie refunds');
  assert.equal((await g({ kind: 'mlb', date: '2026-07-04', name: 'Ronald Acuna Jr' })).result, 'won', 'names match through accents and punctuation');
  assert.equal((await g({ kind: 'mlb', date: '2026-07-04', name: 'Pat Out' })).result, 'void');
  assert.equal((await g({ kind: 'mlb', date: '2026-07-04', name: 'No Pop' })).result, 'lost');
  assert.equal(await g({ kind: 'mlb', date: '2026-07-05', name: 'No Pop' }), null, 'not graded yet');
  assert.equal((await g({ kind: 'golf', market: 'top10' })).manual, true);
  assert.equal((await g({ kind: 'nfl-yards', name: 'X' })).manual, true);
}));

test('database: locked brief → nightly grade → hand settle, hand settles win', { skip: !process.env.TEST_DATABASE_URL && 'set TEST_DATABASE_URL to run' }, async () => {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  const db = require('../lib/db');
  const { getRecord, autoGrade, settle } = require('../lib/record');
  await db.query('DROP TABLE IF EXISTS jarvis_results'); await db.query('DELETE FROM jarvis_briefs');
  const past = new Date(Date.now() - 2 * 86400e3).toISOString();
  const bet = (id, ref, stake = 0.01, dec = 2) => ({ id, app: ref.kind, sport: 'NHL', title: id, start: past, stake, adjProb: 0.55, ev: 0.1, market: { price: { dec } }, ref, verdict: { decision: 'keep', conviction: 'high' } });
  const brief = { bankroll: 1000, board: {
    bets: [bet('goal-1', { kind: 'nhl', game: 2026020500, market: 'goal', player: 1 }), bet('goal-2', { kind: 'nhl', game: 2026020500, market: 'goal', player: 2 }), bet('golf-1', { kind: 'golf', market: 'top10' }), { ...bet('vetoed', { kind: 'nhl', game: 2026020500, market: 'ml', side: 'away' }), vetoed: true, stake: 0 }],
    priceChecks: [{ ...bet('check-ml', { kind: 'nhl', game: 2026020500, market: 'ml', side: 'home' }), stake: 0, minPrice: { dec: 1.7 } }], watchlist: [],
  } };
  await db.query('INSERT INTO jarvis_briefs (date, brief) VALUES ($1, $2)', ['2026-12-18', brief]);

  const real = global.fetch;
  global.fetch = async url => (String(url).includes('/gamecenter/2026020500/boxscore') ? new Response(JSON.stringify(box())) : new Response('no', { status: 404 }));
  try {
    // Price taken on goal-2 before grading: the grader must still settle it.
    await settle({ date: '2026-12-18', id: 'goal-2', priceDec: 2.2 });
    const run = await autoGrade();
    assert.equal(run.settled, 3, JSON.stringify(run)); // goal-1, goal-2, check-ml
    assert.equal(run.manual, 1); // golf
    let rec = (await getRecord()).record;
    assert.equal(rec.bets.won, 1); assert.equal(rec.bets.lost, 1);
    assert.equal(rec.bets.needsSettling, 1);
    assert.equal(rec.checks.won, 1);
    assert.ok(!(await getRecord()).entries.some(e => e.id === 'vetoed'), 'vetoed bets are not on the record');
    // Hand settle the golf bet at the price actually taken; then overrule goal-2's auto grade.
    await settle({ date: '2026-12-18', id: 'golf-1', result: 'won', priceDec: 3 });
    await settle({ date: '2026-12-18', id: 'goal-2', result: 'void' });
    await autoGrade(); // must not overwrite either
    const out = await getRecord();
    rec = out.record;
    assert.equal(rec.bets.won, 2); assert.equal(rec.bets.void, 1); assert.equal(rec.bets.needsSettling, 0);
    assert.ok(Math.abs(rec.bets.pnl - (0.01 * 1 + 0.01 * 2)) < 1e-9, `pnl ${rec.bets.pnl}`);
    assert.equal(out.entries.find(e => e.id === 'goal-2').priceTaken, 2.2);
    await assert.rejects(settle({ date: '2026-12-18', id: 'invented', result: 'won' }), /No such play/);
    await assert.rejects(settle({ date: '2026-12-18', id: 'golf-1', result: 'maybe' }), /result must be/);
  } finally { global.fetch = real; }
});

