// lib/odds.js — price conversions and the normal curve. Pure functions.

const clampP = p => Math.min(0.999, Math.max(0.001, p));

// American (+150, -110, "−190" with a unicode minus) → decimal. Null when it can't be read.
function americanToDecimal(a) {
  if (a === null || a === undefined || a === '') return null;
  const n = typeof a === 'number' ? a : Number(String(a).replace(/[−–]/g, '-').replace(/[^\d.+-]/g, ''));
  if (!Number.isFinite(n) || Math.abs(n) < 100) return null;
  return n > 0 ? 1 + n / 100 : 1 + 100 / -n;
}

function decimalToAmerican(d) {
  if (!d || d <= 1) return null;
  return d >= 2 ? `+${Math.round((d - 1) * 100)}` : `-${Math.round(100 / (d - 1))}`;
}

const probToDecimal = p => 1 / clampP(p);
const probToAmerican = p => decimalToAmerican(probToDecimal(p));

// Probabilities come as 0–1 from most apps and as percents (34.5) from nflprob and hrprob.
function asProb(x) {
  const n = Number(x);
  if (!Number.isFinite(n) || n <= 0) return null;
  const p = n > 1 ? n / 100 : n;
  return p > 0 && p < 1 ? p : null;
}

// Abramowitz & Stegun 7.1.26, max error ~1.5e-7.
function normalCdf(z) {
  const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(z * z) / 2);
  return z >= 0 ? (1 + y) / 2 : (1 - y) / 2;
}

// A point spread → the market's win chance for that side. `spread` is the side's own number
// (−3.5 = a 3.5-point favourite). Final margins around the spread are roughly normal; the
// standard deviations are the long-run ones (NFL ~13.5, college ~16).
function spreadToProb(spread, sd) {
  if (spread === null || spread === undefined || !Number.isFinite(Number(spread))) return null;
  return clampP(normalCdf(-Number(spread) / sd));
}

module.exports = { americanToDecimal, decimalToAmerican, probToDecimal, probToAmerican, asProb, normalCdf, spreadToProb, clampP };
