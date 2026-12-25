import { difference, wholeFloor } from './resource-rounding.js';

const MAX = 1_000_000;
// Scalar kinds: N finite number in [0, MAX]; P also > 0; I safe integer in [0, MAX];
// J positive safe integer; R ratio in [0, 1]. List kinds are comma-separated strings
// with at most 1000 entries: L is a list of N, W of P, and C of I.
export function scalar(value, kind) {
  if (!['number', 'string'].includes(typeof value) || String(value).trim() === '')
    throw new Error('Expected a finite numeric value.');
  const n = Number(value);
  if (
    !Number.isFinite(n) ||
    n < 0 ||
    n > MAX ||
    ('PJW'.includes(kind) && n <= 0) ||
    ('IJ'.includes(kind) && !Number.isSafeInteger(n)) ||
    (kind === 'R' && n > 1)
  )
    throw new Error('Quantity outside the supported finite range.');
  return n;
}
export function read(value, kind) {
  if (!['L', 'W', 'C'].includes(kind)) return scalar(value, kind);
  if (typeof value !== 'string') throw new Error('Expected a comma-separated list.');
  const parts = value.split(',');
  if (!parts.length || parts.length > 1000) throw new Error('Lists are limited to 1000 entries.');
  return parts.map((v) => scalar(v, kind === 'C' ? 'I' : kind === 'W' ? 'P' : 'N'));
}
export const sum = (values) => values.reduce((n, v) => n + v, 0);
// Split a whole total by weight, giving the leftovers to the largest remainders.
// Remainders that differ only by roundoff tie, and ties go to the earlier entry.
export function apportion(total, weights) {
  const all = sum(weights),
    ideal = weights.map((v) => (total * v) / all),
    counts = ideal.map(wholeFloor),
    order = ideal
      .map((v, i) => ({ i, r: v - counts[i] }))
      .sort((x, y) => difference(total + y.r, total + x.r) || x.i - y.i);
  for (let n = total - sum(counts), i = 0; i < n; i++) counts[order[i].i]++;
  return counts;
}
export function same(a, b) {
  if (a.length !== b.length) throw new Error('Lists must have equal lengths.');
}
export function demand(ok, message) {
  if (!ok) throw new Error(message);
}
export function checked(value) {
  if (typeof value === 'number' && (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER))
    throw new Error('Result exceeds supported numeric range.');
  if (Array.isArray(value)) {
    if (value.length > 1000) throw new Error('Output is limited to 1000 entries.');
    value.forEach(checked);
  } else if (value && typeof value === 'object') Object.values(value).forEach(checked);
  return value;
}
