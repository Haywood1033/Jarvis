// /api/brief — today's brief (or ?date=YYYY-MM-DD for a saved one).
//   GET                      the saved brief; never starts a new (paid) analyst run
//   GET ?run=1  + key        build today's brief if none is locked yet (the "Run now" button)
//   GET from Vercel Cron     same as ?run=1 (Vercel sends Authorization: Bearer $CRON_SECRET)
//   GET ?list=1              the last 30 days' headlines
// The key is JARVIS_KEY, sent as the x-jarvis-key header.
const { getBrief, listBriefs } = require('../lib/brief');
const { etDate } = require('../lib/sources');
const { param, send, fail } = require('./_util');

function authorized(req) {
  const h = req.headers || {};
  if (process.env.CRON_SECRET && h.authorization === `Bearer ${process.env.CRON_SECRET}`) return true;
  return !!process.env.JARVIS_KEY && h['x-jarvis-key'] === process.env.JARVIS_KEY;
}

module.exports = async (req, res) => {
  try {
    if (param(req, 'list')) return send(res, 200, await listBriefs());
    const date = param(req, 'date') || etDate();
    if (!/^\d{4}-\d\d-\d\d$/.test(date)) return send(res, 400, { error: 'date must be YYYY-MM-DD' });
    const isCron = !!(req.headers && req.headers['user-agent'] && /vercel-cron/i.test(req.headers['user-agent']));
    const wantsRun = param(req, 'run') || isCron;
    if (wantsRun && !authorized(req)) return send(res, 401, { error: 'Running the analyst needs the Jarvis key.' });
    send(res, 200, await getBrief({ date, build: !!wantsRun }));
  } catch (err) { fail(res, err); }
};
