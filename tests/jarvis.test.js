// Offline tests: the adapters on response shapes captured from each app's own synthetic world
// (scripts/capture-fixtures.js), the money rules, and the analyst guardrails. No network.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const fx = name => JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', `${name}.json`), 'utf8'));
const { extractPlays } = require('../lib/extract');
const { APPS, scanAll, readRecord, devig } = require('../lib/sources');
const { rank, evaluate, trustWeight, kelly, CFG } = require('../lib/rank');
const { applyVerdicts, boardForModel } = require('../lib/brain');
const odds = require('../lib/odds');

test('odds: conversions and the spread curve', () => {
  assert.equal(odds.americanToDecimal('+150'), 2.5);
  assert.ok(Math.abs(odds.americanToDecimal('−110') - 1.9091) < 1e-3, 'unicode minus');
  assert.equal(odds.americanToDecimal('50'), null);
  assert.equal(odds.decimalToAmerican(2.5), '+150');
  assert.equal(odds.asProb(34.5), 0.345);
  assert.equal(odds.asProb(0.2), 0.2);
  assert.ok(Math.abs(odds.normalCdf(0) - 0.5) < 1e-7);
  assert.ok(Math.abs(odds.normalCdf(1.96) - 0.975) < 1e-3);
  assert.ok(odds.spreadToProb(-7, 13.5) > 0.65 && odds.spreadToProb(-7, 13.5) < 0.75, 'a 7-point NFL favourite wins about 70%');
  const d = devig(odds.americanToDecimal(-150), odds.americanToDecimal(130));
  assert.ok(Math.abs(d.a + d.b - 1) < 1e-9 && d.a > 0.57 && d.a < 0.59);
});

test('extract: singles only, no parlays or fades, one entry per bet', () => {
  for (const name of ['nhl-plays', 'ufc-plays', 'golf-plays', 'nascar-plays']) {
    const plays = extractPlays(fx(name));
    assert.ok(plays.length > 5, `${name}: ${plays.length} plays`);
    for (const p of plays) {
      assert.ok(p.prob > 0 && p.prob < 1, `${name}: ${p.title} prob ${p.prob}`);
      assert.ok(!/parlays|risks|sgp/.test(p.section), `${name}: ${p.section}`);
    }
    assert.equal(new Set(plays.map(p => p.key)).size, plays.length, `${name}: duplicates`);
  }
  const ufc = extractPlays(fx('ufc-plays'));
  assert.ok(ufc.some(p => p.price && p.price.dec > 1), 'UFC plays carry the card\'s book prices');
  const nascar = extractPlays(fx('nascar-plays'));
  assert.ok(nascar.some(p => / over /.test(p.title)), 'head-to-heads are named "A over B"');
  assert.ok(nascar.some(p => /top 10$/.test(p.title)), 'finishing markets carry their label');
  const nhlRisk = fx('nhl-plays').sharp.risks[0];
  assert.ok(!extractPlays({ sharp: { risks: [nhlRisk] } }).length, 'a fade is never a bet');
});

test('records: each app\'s grades read loosely, and trust follows sample size', () => {
  for (const [app, f] of [['nhl', 'nhl-grades'], ['ufc', 'ufc-grades'], ['nascar', 'nascar-grades'], ['golf', 'golf-grades'], ['cfb', 'cfb-accuracy']]) {
    const r = readRecord(app, fx(f));
    assert.equal(r.n, 0, `${app}: empty synthetic record`);
    assert.ok(r.note, app);
  }
  assert.equal(readRecord('nhl', { totals: { games: 300, favoritesWon: 180, favoritePredicted: 0.6 } }).n, 300);
  assert.equal(readRecord('ufc', { totals: { bouts: 120, accuracy: 0.64 } }).n, 120);
  assert.equal(trustWeight('nhl', { n: 0 }), CFG.W_MIN);
  assert.ok(trustWeight('nhl', { n: 600 }) === 0.5);
  assert.equal(trustWeight('nhl', { n: 1e9 }), CFG.W_MAX);
});

const C = x => ({ app: 'ufc', sport: 'UFC', event: 'Card', sub: 'A vs B', lists: ['sides'], reasons: [], flags: [], tier: null, sharp: false, start: null, ...x });

test('evaluate: the trust discount decides; prices, spreads and model-only plays each get their class', () => {
  // Model 65%, book −110 (52.4%). Fully trusted it's a big edge; at 15% trust it's 54.2% → EV 3.5%.
  const book = { prob: 1 / 1.909, source: 'book', price: { dec: 1.909, american: '-110' } };
  const low = evaluate(C({ id: 'x', title: 'X', modelProb: 0.65, market: book }), 0.15);
  assert.equal(low.class, 'bet');
  assert.ok(low.ev > 0.03 && low.ev < 0.05, `EV ${low.ev}`);
  const tiny = evaluate(C({ id: 'y', title: 'Y', modelProb: 0.58, market: book }), 0.15);
  assert.equal(tiny.class, 'pass', 'a 6-point model edge shrinks below the bar at low trust');
  const spread = evaluate(C({ id: 'z', title: 'Z', modelProb: 0.75, market: { prob: 0.6, source: 'spread -4', price: null } }), 0.3);
  assert.equal(spread.class, 'price-check');
  assert.ok(spread.minPrice.dec > 1 && Math.abs(spread.minPrice.dec - 1.03 / spread.adjProb) < 1e-3);
  const lean = evaluate(C({ id: 'l', title: 'L', modelProb: 0.4, tier: 'Elite', market: null }), 0.3);
  assert.equal(lean.class, 'lean');
  assert.equal(lean.minPrice.dec, +(1.1 / 0.4).toFixed(3));
  assert.equal(evaluate(C({ id: 'm', title: 'M', modelProb: 0.4, market: null }), 0.3).class, 'pass', 'untagged model-only play');
  const assumed = evaluate(C({ id: 'a', title: 'A', modelProb: 0.8, market: { prob: 0.5, source: 'line', price: { dec: 1.909, american: '-110', assumed: true } } }), 0.6);
  assert.equal(assumed.class, 'price-check', 'an assumed −110 is never staked');
  const started = evaluate(C({ id: 's', title: 'S', modelProb: 0.8, start: '2020-01-01T00:00:00Z', market: book }), 0.6);
  assert.equal(started.class, 'pass');
});

test('rank: quarter Kelly under every cap', () => {
  assert.ok(Math.abs(kelly(0.55, 2) - 0.1) < 1e-9);
  const mk = (i, sub, p = 0.7) => C({ id: `b${i}`, title: `B${i}`, sub, modelProb: p, market: { prob: 0.5, source: 'book', price: { dec: 2, american: '+100' } } });
  const scans = [{ app: 'ufc', sport: 'UFC', record: { n: 100000 }, plays: [mk(1, 'G1'), mk(2, 'G1'), mk(3, 'G1'), ...Array.from({ length: 12 }, (_, i) => mk(10 + i, `G${10 + i}`))] }];
  const b = rank(scans);
  assert.ok(b.bets.length <= CFG.MAX_BETS);
  assert.ok(b.bets.filter(x => x.sub === 'G1').length <= CFG.MAX_PER_EVENT);
  for (const x of b.bets) assert.ok(x.stake <= CFG.MAX_STAKE + 1e-9 && x.stake > 0);
  assert.ok(b.totals.exposure <= CFG.MAX_DAY + 1e-9, `exposure ${b.totals.exposure}`);
  const long = rank([{ app: 'ufc', sport: 'UFC', record: { n: 100000 }, plays: [C({ id: 'lg', title: 'Long', modelProb: 0.3, market: { prob: 0.1, source: 'book', price: { dec: 10, american: '+900' } } })] }]);
  assert.equal(long.bets[0].stake, CFG.MAX_STAKE_LONGSHOT);
});

test('analyst guardrails: vetoes zero a stake, unknown ids are dropped, nothing gets added', () => {
  const play = (id, p) => C({ id, title: id, sub: id, modelProb: p, market: { prob: 0.5, source: 'book', price: { dec: 2, american: '+100' } } });
  const board = rank([{ app: 'ufc', sport: 'UFC', record: { n: 5000 }, plays: [play('keep-me', 0.7), play('veto-me', 0.7), C({ id: 'lean-1', title: 'L', modelProb: 0.4, tier: 'Elite', market: null })] }]);
  assert.equal(board.bets.length, 2);
  const out = applyVerdicts(board, {
    verdicts: [{ id: 'keep-me', decision: 'keep', conviction: 'high', rationale: 'ok' }, { id: 'veto-me', decision: 'veto', conviction: 'low', rationale: 'injury' }, { id: 'made-up', decision: 'keep', conviction: 'high', rationale: 'invented' }],
    watchlist: [{ id: 'lean-1', note: 'check' }, { id: 'ghost', note: 'invented' }],
  });
  assert.equal(out.totals.bets, 1);
  assert.equal(out.totals.vetoed, 1);
  assert.equal(out.bets.find(x => x.id === 'veto-me').stake, 0);
  assert.equal(out.dropped, 1);
  assert.deepEqual(out.watchlist.map(w => w.id), ['lean-1']);
  assert.ok(Math.abs(out.totals.exposure - board.bets.find(x => x.id === 'keep-me').stake) < 1e-9);
  const input = boardForModel(board, [{ label: 'ufcprob', sport: 'UFC', status: 'ok', plays: [], record: { n: 5000 } }], '2026-12-20');
  assert.ok(JSON.stringify(input).length < 60000, 'the board sent to the analyst stays compact');
});

test('scan end to end: every app over a mocked network, a down app reported not fatal', async () => {
  const realFetch = global.fetch;
  const today = require('../lib/sources').etDate();
  const routes = {
    'nhlprob-spgb.vercel.app/api/plays': fx('nhl-plays'), 'nhlprob-spgb.vercel.app/api/grades': fx('nhl-grades'),
    'ufcprob.vercel.app/api/plays': fx('ufc-plays'), 'ufcprob.vercel.app/api/grades': fx('ufc-grades'),
    'golfprob.vercel.app/api/plays': fx('golf-plays'), 'golfprob.vercel.app/api/grades': fx('golf-grades'),
    'nascarprob.vercel.app/api/plays': fx('nascar-plays'), 'nascarprob.vercel.app/api/grades': fx('nascar-grades'),
    'cfbprob.vercel.app/api/slate': { date: today, games: [{ id: '1', date: new Date(Date.now() + 3600e3).toISOString(), state: 'pre', home: { name: 'Home U' }, away: { name: 'Away St' }, line: { homeSpread: -3 }, pick: { side: 'home', team: { name: 'Home U' }, prob: 0.71, tier: 'Elite', sharp: true, flags: [] } }] },
    'cfbprob.vercel.app/api/accuracy': fx('cfb-accuracy'),
    'nflprob.vercel.app/api/current-week': { week: 16, year: 2026 },
    'nflprob.vercel.app/api/team-model': { games: [{ gameId: 'g1', date: new Date(Date.now() + 3600e3).toISOString(), homeTeam: 'Bills', awayTeam: 'Jets', homeAbbr: 'BUF', awayAbbr: 'NYJ', model: { homeWinProb: 78.5, homeImplied: 27.1, awayImplied: 17.3 }, market: { homeMoneyline: -250, awayMoneyline: 205, homeSpread: -6 } }] },
    'nflprob.vercel.app/api/rec-props': { players: [{ name: 'Some Receiver', team: 'Bills', projected: 71, kickoff: new Date(Date.now() + 3600e3).toISOString(), line: { line: 58.5, modelOver: 66, bookOver: null, overPrice: null, underPrice: null } }] },
    'nflprob.vercel.app/api/history': { records: [] },
    'hrprob-9rx8.vercel.app/api/history': { records: [] },
  };
  global.fetch = async (url) => {
    const u = new URL(url), hit = routes[`${u.host}${u.pathname}`];
    if (u.host === 'nflprob.vercel.app' && /(rush|pass)-props/.test(u.pathname)) return new Response(JSON.stringify({ players: [] }));
    return hit ? new Response(JSON.stringify(hit), { status: 200 }) : new Response('nope', { status: 503 });
  };
  try {
    const scans = await scanAll();
    const by = Object.fromEntries(scans.map(s => [s.app, s]));
    assert.equal(scans.length, APPS.length);
    for (const k of ['nhl', 'ufc', 'golf', 'nascar', 'cfb', 'nfl']) assert.equal(by[k].status, 'ok', `${k}: ${by[k].error || by[k].note}`);
    assert.equal(by.mlb.status, 'empty', 'offseason: no board saved');
    const nfl = by.nfl.plays;
    assert.ok(nfl.find(p => p.title === 'Bills moneyline' && p.market.price && p.market.source.includes('moneyline')));
    assert.ok(nfl.find(p => /over 58.5 receiving/.test(p.title) && p.market.price.assumed));
    const board = rank(scans);
    assert.ok(board.totals.candidates > 50);
    for (const x of [...board.bets, ...board.priceChecks, ...board.leans]) assert.ok(x.id && x.title && x.minPrice, x.id);
    // One app down: still a brief.
    delete routes['ufcprob.vercel.app/api/plays'];
    const again = await scanAll(['ufc', 'nhl']);
    assert.equal(again.find(s => s.app === 'ufc').status, 'error');
    assert.equal(again.find(s => s.app === 'nhl').status, 'ok');
  } finally { global.fetch = realFetch; }
});

test('free by default: the brief is written by rules and never calls the paid analyst', async () => {
  const brief = require('../lib/brief'), brain = require('../lib/brain'), writeup = require('../lib/writeup');
  const saved = { ANALYST: process.env.ANALYST, ANALYST_MODEL: process.env.ANALYST_MODEL, ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY };
  // Even with a key and a model set, the analyst stays off without ANALYST=on.
  process.env.ANALYST_MODEL = 'some-model'; process.env.ANTHROPIC_API_KEY = 'dummy'; delete process.env.ANALYST;
  assert.equal(brief.analystOn(), false);
  const realThink = brain.think, realFetch = global.fetch;
  let paid = 0;
  brain.think = async () => { paid++; throw new Error('should not be called'); };
  global.fetch = async () => new Response('down', { status: 503 });
  try {
    const b = await brief.buildBrief({ only: ['ufc'] });
    assert.equal(paid, 0);
    assert.equal(b.analyst.writtenBy, 'rules');
    assert.equal(b.analyst.ok, true, 'a rules brief is complete, so it can lock');
    assert.ok(b.analysis.headline && b.analysis.executive_summary && b.analysis.bottom_line);
  } finally {
    brain.think = realThink; global.fetch = realFetch;
    for (const [k, v] of Object.entries(saved)) (v === undefined ? delete process.env[k] : (process.env[k] = v));
  }
  // The rules keep every bet and give each a conviction.
  const play = (id, p) => C({ id, title: id, sub: id, modelProb: p, market: { prob: 0.5, source: 'book', price: { dec: 2, american: '+100' } } });
  const board = rank([{ app: 'ufc', sport: 'UFC', record: { n: 5000 }, plays: [play('a', 0.7), play('b', 0.6)] }]);
  const scans = [{ app: 'ufc', label: 'ufcprob', sport: 'UFC', status: 'ok', plays: [1, 2] }];
  const a = writeup.write(board, scans), out = applyVerdicts(board, a);
  assert.equal(out.totals.vetoed, 0);
  assert.equal(out.totals.bets, board.bets.length);
  for (const v of a.verdicts) assert.ok(['high', 'medium', 'low'].includes(v.conviction));
  assert.match(a.headline, /bet/);
  const quiet = writeup.write(rank([{ app: 'ufc', sport: 'UFC', record: { n: 0 }, plays: [] }]), [{ ...scans[0], status: 'empty', plays: [] }]);
  assert.match(quiet.headline, /Quiet day/);
  assert.equal(quiet.bottom_line, 'Bet nothing today.');
});
