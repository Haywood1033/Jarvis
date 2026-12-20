// lib/extract.js — pulls single bets out of a sibling app's Best-plays JSON without knowing its
// exact layout. Every app marks a bet the same way: an object with a chance (`prob`) and a name
// (`title`, or a player `name`), and, when a sportsbook price is known, `book.dec`. Parlays and
// the "risks & fades" lists are skipped: Jarvis only ever bets singles, and a fade is not a bet.
const { asProb } = require('./odds');

const SKIP_KEYS = new Set(['parlays', 'parlay', 'sgp', 'bySize', 'risks', 'fades', 'legs', 'book', 'lock', 'record', 'signals', 'season', 'last10', 'detail', 'all']);

function walk(node, ctx, out) {
  if (Array.isArray(node)) { node.forEach(x => walk(x, ctx, out)); return; }
  if (!node || typeof node !== 'object') return;
  const here = { ...ctx, label: typeof node.label === 'string' ? node.label : ctx.label };
  const prob = asProb(node.prob);
  const name = node.title || node.name;
  if (prob !== null && typeof name === 'string') out.push({ node, section: here.path.join('.'), label: here.label });
  for (const [k, v] of Object.entries(node)) {
    if (SKIP_KEYS.has(k) || (v === null || typeof v !== 'object')) continue;
    walk(v, { ...here, path: [...here.path, k] }, out);
  }
}

// Market name for an item that only carries a player name: "Top 10", "Win", a matchup, …
function describe(node, section, label) {
  if (node.title) return node.title;
  if (node.oppName) return `${node.name} over ${node.oppName}`;
  if (node.group && Array.isArray(node.group.opponents) && node.group.opponents.length) return `${node.name} to beat ${node.group.opponents.join(' & ')} (R${node.round || 1})`;
  return label ? `${node.name} ${label.toLowerCase()}` : node.name;
}

// What grading needs to find this bet again in the app's results: game / bout / player ids and
// the market, side and line, as the app named them. Only plain values are kept.
const REF_KEYS = ['game', 'player', 'market', 'side', 'line', 'team', 'bout', 'id', 'opp', 'round', 'kind'];
function refOf(node, label) {
  const r = {};
  for (const k of REF_KEYS) if (node[k] !== undefined && node[k] !== null && typeof node[k] !== 'object') r[k] = node[k];
  if (label) r.label = label;
  return r;
}

// → [{ key, title, sub, prob, price, section, raw }] with one entry per distinct bet (the same
// bet often appears in several lists; the first sighting wins, and the lists it sat in are kept).
function extractPlays(payload) {
  const found = [];
  walk(payload, { path: [], label: null }, found);
  const byKey = new Map();
  for (const { node, section, label } of found) {
    const title = describe(node, section, label);
    const key = title.toLowerCase().replace(/\s+/g, ' ').trim();
    const dec = node.book && Number(node.book.dec) > 1 ? Number(node.book.dec) : null;
    const prev = byKey.get(key);
    if (prev) { prev.lists.add(section.split('.')[0]); if (!prev.price && dec) prev.price = { dec, raw: node.book.raw || null, source: node.book.source || null }; continue; }
    byKey.set(key, {
      key, title, sub: node.sub || null, prob: asProb(node.prob), section, lists: new Set([section.split('.')[0]]),
      price: dec ? { dec, raw: node.book.raw || null, source: node.book.source || null } : null,
      tier: node.tier || node.badge || null, sharp: node.sharp === true, count: Number.isFinite(node.count) ? node.count : null,
      reasons: Array.isArray(node.reasons) ? node.reasons.slice(0, 4) : [],
      flags: Array.isArray(node.flags) ? node.flags.map(f => f.text || f.key || String(f)).slice(0, 3) : [],
      marketWarn: node.marketWarn ? (node.marketWarn.text || String(node.marketWarn)) : null,
      ref: refOf(node, label),
    });
  }
  return [...byKey.values()].map(p => ({ ...p, lists: [...p.lists] }));
}

module.exports = { extractPlays };
