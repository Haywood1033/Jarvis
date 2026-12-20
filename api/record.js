// /api/record — Jarvis's own track record.
//   GET                         the record and the last 300 plays with their results
//   GET ?grade=1  + key/cron    settle every finished play that can be graded automatically
//   POST { date, id, result?, price? }  + key   settle by hand and/or record the price taken
//        (price: American like -110 / +250, or decimal like 1.91)
const { getRecord, autoGrade, settle } = require('../lib/record');
const { americanToDecimal } = require('../lib/odds');
const { param, body, send, fail } = require('./_util');

function authorized(req) {
  const h = req.headers || {};
  if (process.env.CRON_SECRET && h.authorization === `Bearer ${process.env.CRON_SECRET}`) return true;
  return !!process.env.JARVIS_KEY && h['x-jarvis-key'] === process.env.JARVIS_KEY;
}

function toDecimal(p) {
  if (p === undefined || p === null || p === '') return null;
  const s = String(p).trim();
  if (/^[+\-−]\d{3,}$/.test(s)) return americanToDecimal(s);
  const n = Number(s);
  return Number.isFinite(n) && n > 1 && n < 100 ? n : NaN;
}

module.exports = async (req, res) => {
  try {
    if (req.method === 'POST') {
      if (!authorized(req)) return send(res, 401, { error: 'Settling needs the Jarvis key.' });
      const b = body(req), price = toDecimal(b.price);
      if (Number.isNaN(price)) return send(res, 400, { error: 'Price must look like -110, +250 or 1.91' });
      if (!b.date || !b.id) return send(res, 400, { error: 'date and id are required' });
      await settle({ date: b.date, id: b.id, result: b.result || null, priceDec: price });
      return send(res, 200, await getRecord());
    }
    const isCron = /vercel-cron/i.test((req.headers && req.headers['user-agent']) || '');
    if (param(req, 'grade') || isCron) {
      if (!authorized(req)) return send(res, 401, { error: 'Grading needs the Jarvis key.' });
      return send(res, 200, await autoGrade());
    }
    send(res, 200, await getRecord(), 60);
  } catch (err) { fail(res, err); }
};
