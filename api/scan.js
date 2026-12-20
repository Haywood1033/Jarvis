// /api/scan — every app scanned, ranked, sized and written up by rules, right now. Free to run
// (no model call) and never saved, so it's open; the page uses it for "Live numbers" and as a
// health check.
//   ?apps=nhl,ufc   only those apps
const { scanAll } = require('../lib/sources');
const { rank } = require('../lib/rank');
const writeup = require('../lib/writeup');
const { applyVerdicts } = require('../lib/brain');
const { param, send, fail } = require('./_util');

module.exports = async (req, res) => {
  try {
    const only = param(req, 'apps') ? String(param(req, 'apps')).split(',').map(s => s.trim()) : null;
    const scans = await scanAll(only);
    const ranked = rank(scans, { bankroll: Number(process.env.BANKROLL) || 1000 });
    const analysis = writeup.write(ranked, scans), board = applyVerdicts(ranked, analysis);
    send(res, 200, { generatedAt: new Date().toISOString(), apps: scans.map(({ plays, ...s }) => ({ ...s, plays: plays.length })), board: { ...board, passed: board.passed.slice(0, 25) }, analysis }, 120);
  } catch (err) { fail(res, err); }
};
