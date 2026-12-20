// /api/scan — the numbers without the analyst: every app scanned, ranked and sized. Free to run
// (no model call), so it's open; the page uses it for the "Live board" view and as a health check.
//   ?apps=nhl,ufc   only those apps
const { scanAll } = require('../lib/sources');
const { rank } = require('../lib/rank');
const { param, send, fail } = require('./_util');

module.exports = async (req, res) => {
  try {
    const only = param(req, 'apps') ? String(param(req, 'apps')).split(',').map(s => s.trim()) : null;
    const scans = await scanAll(only);
    const board = rank(scans, { bankroll: Number(process.env.BANKROLL) || 1000 });
    send(res, 200, { generatedAt: new Date().toISOString(), apps: scans.map(({ plays, ...s }) => ({ ...s, plays: plays.length })), board: { ...board, passed: board.passed.slice(0, 25) } }, 120);
  } catch (err) { fail(res, err); }
};
