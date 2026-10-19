"use strict";
/** Exact decimal arithmetic on BigInt so tolerance boundaries and sums never suffer binary floating-point error. */
const POW = new Map();
const pow10 = n => { if (!POW.has(n)) POW.set(n, 10n ** BigInt(n)); return POW.get(n); };

/** Parses "-12.50", "1e-7", "+3" into { n: BigInt, s: scale }; returns null when not a plain decimal. */
function parseDecimal(text) {
  const m = /^([+-])?(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(String(text).trim());
  if (!m) return null;
  const frac = m[3] || "";
  let n = BigInt(m[2] + frac), scale = frac.length - (m[4] ? Number(m[4]) : 0);
  if (scale < 0) { n *= pow10(-scale); scale = 0; }
  return { n: m[1] === "-" ? -n : n, s: scale };
}
const fromNumber = value => parseDecimal(String(value));
function align(a, b) {
  const s = Math.max(a.s, b.s);
  return [a.n * pow10(s - a.s), b.n * pow10(s - b.s), s];
}
const add = (a, b) => { const [x, y, s] = align(a, b); return { n: x + y, s }; };
const sub = (a, b) => { const [x, y, s] = align(a, b); return { n: x - y, s }; };
const abs = a => ({ n: a.n < 0n ? -a.n : a.n, s: a.s });
const mul = (a, b) => ({ n: a.n * b.n, s: a.s + b.s });
const cmp = (a, b) => { const [x, y] = align(a, b); return x < y ? -1 : x > y ? 1 : 0; };
const max = (a, b) => (cmp(a, b) >= 0 ? a : b);
const ZERO = { n: 0n, s: 0 };
function toString(a) {
  let n = a.n, s = a.s;
  while (s > 0 && n % 10n === 0n) { n /= 10n; s--; }
  const negative = n < 0n, digits = (negative ? -n : n).toString().padStart(s + 1, "0");
  const text = s === 0 ? digits : digits.slice(0, digits.length - s) + "." + digits.slice(digits.length - s);
  return (negative ? "-" : "") + text;
}
module.exports = { parseDecimal, fromNumber, add, sub, abs, mul, cmp, max, toString, ZERO };
