// lib/writeup.js — the free write-up. Same shape as the analyst's output (lib/brain.js), written
// by fixed rules from the ranked board, so a brief costs nothing to produce. It never vetoes a
// bet: every bet that cleared the bar in lib/rank.js is kept. Conviction is a rule too:
//   high   = 8%+ expected value from an app believed at least 40% over the market
//   medium = 5%+ expected value
//   low    = everything else that cleared the bar
const pct = (x, d = 0) => `${(x * 100).toFixed(d)}%`;
const list = xs => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function conviction(x) {
  if (x.ev >= 0.08 && (x.trust || 0) >= 0.4) return 'high';
  if (x.ev >= 0.05) return 'medium';
  return 'low';
}

function rationale(x) {
  const bits = [`Model ${pct(x.modelProb)} vs market ${x.market ? pct(x.market.prob) : '—'}; after the record discount ${pct(x.adjProb)}`];
  if (x.ev !== null && x.ev !== undefined) bits.push(`${pct(x.ev, 1)} expected value at ${x.market?.price?.american || 'the listed price'}`);
  if (x.flags && x.flags.length) bits.push(`watch: ${x.flags.join(', ')}`);
  return bits.join('; ') + '.';
}

function write(board, scans) {
  const t = board.totals, bets = board.bets, checks = board.priceChecks, leans = board.leans;
  const live = scans.filter(s => s.status === 'ok'), down = scans.filter(s => s.status === 'error');
  const sports = [...new Set(bets.map(x => x.sport))];
  const best = bets.slice().sort((a, b) => b.ev - a.ev)[0];
  const proven = board.trust.filter(x => x.weight >= 0.4).map(x => x.sport);
  const unproven = board.trust.filter(x => x.weight < 0.25).map(x => x.sport);

  const headline = bets.length
    ? `${plural(bets.length, 'bet')} today${sports.length ? ` (${list(sports)})` : ''}, ${pct(t.exposure, 1)} of bankroll at risk`
    : checks.length ? `No bets at today's prices; ${plural(checks.length, 'price')} worth checking` : 'Quiet day: nothing clears the bar';

  const summary = [
    `${plural(live.length, 'app')} had a slate today${down.length ? ` and ${down.length} could not be reached (${list(down.map(s => s.sport))})` : ''}; ${t.candidates} plays were priced.`,
    bets.length
      ? `${plural(bets.length, 'bet')} clear ${pct(board.config.MIN_EV)} expected value after each app's edge is discounted by its track record, risking ${pct(t.exposure, 1)} of the bankroll for an average expected profit of ${pct(t.expectedProfit, 2)}.`
      : `Nothing clears ${pct(board.config.MIN_EV)} expected value once each app's edge is discounted by its track record, so nothing is staked.`,
    best ? `The strongest is ${best.title} at ${pct(best.ev, 1)} expected value.` : null,
    checks.length ? `${plural(checks.length, 'play')} beat the market's line but have no price in the feed: bet them only at the listed price or better.` : null,
    'Expected value is an average over many bets; losing days are normal.',
  ].filter(Boolean).join(' ');

  const steps = [
    { title: 'How far each app is believed', detail: proven.length ? `${list(proven)} ${proven.length === 1 ? 'has' : 'have'} enough graded results to be believed 40%+ over the market.${unproven.length ? ` ${list(unproven)} ${unproven.length === 1 ? 'is' : 'are'} still mostly unproven, so ${unproven.length === 1 ? 'its' : 'their'} edges are cut hard.` : ''}` : 'No app has a long graded record yet, so every edge is cut hard toward the market price.' },
    { title: 'Where the money is', detail: bets.length ? bets.map(x => `${x.title}: ${pct(x.ev, 1)} EV, stake ${pct(x.stake, 2)}`).join(' · ') : 'No play is worth money at today\'s prices after the discount.' },
  ];
  const corr = Object.entries(bets.reduce((m, x) => ((m[x.sub || x.event || x.id] = (m[x.sub || x.event || x.id] || 0) + 1), m), {})).filter(([, n]) => n > 1);
  if (corr.length) steps.push({ title: 'Correlation', detail: `${corr.map(([g, n]) => `${n} bets on ${g}`).join(' · ')}: they tend to win or lose together, so the cap of 2 per event applies.` });
  if (leans.length) steps.push({ title: 'Model-only leans', detail: `${plural(leans.length, 'play')} have no market to compare with. They are not staked; the top ones are on the watchlist at a price 10% better than the model's fair odds.` });

  const risks = [];
  if (down.length) risks.push(`Unreachable today: ${list(down.map(s => s.sport))}. Those plays are missing, not passed.`);
  if (unproven.length && bets.some(x => unproven.includes(x.sport))) risks.push(`Some bets come from apps with little graded history (${list(unproven.filter(s => bets.some(x => x.sport === s)))}); treat them as small and unproven.`);
  if (bets.some(x => x.flags && x.flags.length)) risks.push('Some bets carry warnings in their details; read them before placing.');
  if (bets.some(x => x.market?.price && x.market.price.dec >= 6)) risks.push('Long-odds bets are capped at 0.75% each: they lose most of the time even when they are good bets.');
  risks.push('Prices move. Re-check each price before betting; if it is worse than the one shown, skip the bet.');

  return {
    headline,
    executive_summary: summary,
    thought_process: steps,
    verdicts: [...bets, ...checks].map(x => ({ id: x.id, decision: 'keep', conviction: conviction(x), rationale: rationale(x) })),
    watchlist: leans.slice(0, 5).map(x => ({ id: x.id, note: `Model ${pct(x.modelProb)}; worth a bet only at ${x.minPrice?.american || 'a better price'} or longer.` })),
    risk_notes: risks,
    bottom_line: bets.length ? `Place the ${plural(bets.length, 'bet')} at the listed stakes, only at the shown price or better.` : 'Bet nothing today.',
  };
}

module.exports = { write, conviction };
