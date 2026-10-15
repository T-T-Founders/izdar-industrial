"use strict";
// Frozen physical quantities: exact rational arithmetic, never binary floats.
const VERSION = "physical-quantity-v1";
function gcd(a, b) { while (b) [a,b] = [b,a%b]; return a < 0n ? -a : a; }
function rational(n, d = 1n) {
  if (!d) throw new Error("core.invalidQuantity");
  if (d < 0n) { n = -n; d = -d; }
  const g = gcd(n,d); return { n:n/g, d:d/g };
}
function decimal(value) {
  if (typeof value !== "string" || value.length > 80) throw new Error("core.invalidQuantity");
  const m = value.trim().replace(",", ".").match(/^([+]?)(\d{1,40})(?:\.(\d{1,40}))?(?:[eE]([+-]?\d{1,2}))?$/);
  if (!m || m[2].length + (m[3] || "").length > 40 || Math.abs(Number(m[4] || 0)) > 40) throw new Error("core.invalidQuantity");
  const fraction = m[3] || "", power = Number(m[4] || 0) - fraction.length;
  const digits = BigInt(m[2] + fraction);
  return power >= 0 ? rational(digits * 10n**BigInt(power)) : rational(digits,10n**BigInt(-power));
}
const add = (a,b) => rational(a.n*b.d+b.n*a.d,a.d*b.d);
const sub = (a,b) => rational(a.n*b.d-b.n*a.d,a.d*b.d);
const mul = (a,b) => rational(a.n*b.n,a.d*b.d);
const compare = (a,b) => a.n*b.d < b.n*a.d ? -1 : a.n*b.d > b.n*a.d ? 1 : 0;
const encode = q => ({ numerator:q.n.toString(), denominator:q.d.toString() });
function display(q) {
  const sign = q.n < 0n ? "-" : "", n = q.n < 0n ? -q.n : q.n, scale = 1000000000000n;
  const rounded = (n*scale*2n/q.d+1n)/2n;
  return sign + (rounded/scale) + ((rounded%scale) ? "."+(rounded%scale).toString().padStart(12,"0").replace(/0+$/,"") : "");
}
const UNITS = Object.freeze({
  kg:["mass","kg","1"], g:["mass","kg","0.001"], t:["mass","kg","1000"],
  "g/s":["mass_rate","kg/s","0.001"], "kg/h":["mass_rate","kg/s","1"], "kg/s":["mass_rate","kg/s","1"],
  "mg/m3":["concentration","kg/m3","0.000001"], "mg/m³":["concentration","kg/m3","0.000001"],
  "g/m3":["concentration","kg/m3","0.001"], "kg/m3":["concentration","kg/m3","1"],
  "m3/s":["flow","m3/s","1"], "m³/s":["flow","m3/s","1"], "m3/h":["flow","m3/s","1"],
});
function normalize(value, unit) {
  const definition = UNITS[unit]; if (!definition) throw new Error("core.incompatibleUnit");
  // Hour conversion is exactly 1/3600, never a rounded decimal factor.
  const factor = unit === "kg/h" || unit === "m3/h" ? rational(1n,3600n) : decimal(definition[2]);
  return { dimension:definition[0], unit:definition[1], value:mul(decimal(value),factor) };
}
module.exports = { VERSION, UNITS, rational, decimal, add, sub, mul, compare, encode, display, normalize };
