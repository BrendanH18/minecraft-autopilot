// Normalize only roundoff next to a nonzero integer before whole-count
// rounding. The cap keeps the tolerance narrow even for large estimates.
const tolerance = (value) => Math.min(1e-7, 8 * Number.EPSILON * Math.abs(value));
function integerBoundary(value) {
  const nearest = Math.round(value);
  return nearest !== 0 && Math.abs(value - nearest) <= tolerance(value) ? nearest : value;
}
export const wholeFloor = (value) => Math.floor(integerBoundary(value));
export const wholeCeil = (value) => Math.ceil(integerBoundary(value));
export const budgetFits = (cost, available) =>
  cost <= available || cost - available <= tolerance(Math.max(Math.abs(cost), Math.abs(available)));
// Roundoff in a computed difference scales with its operands, not with the
// difference, so compare it with a limit at the operands' scale.
export function differenceFits(value, limit, ...operands) {
  if (value <= limit) return true;
  const scale = Math.max(...operands.map(Math.abs));
  return budgetFits(value + scale, limit + scale);
}
// Treat only floating-point roundoff at an arithmetic equality as zero.
export const difference = (a, b) => (budgetFits(a, b) && budgetFits(b, a) ? 0 : a - b);
// Round down a quotient of a difference of inputs, whose subtraction roundoff
// scales with the inputs rather than the quotient and can leave the floor one
// unit off. The roundoff-tolerant limit test fits(n) settles that one unit: the
// count rises by one when the quotient lies within a half below the next whole
// number and that number fits, and falls by one when the floor does not fit.
// Moving by at most one unit keeps a divisor below the inputs' roundoff from
// inventing counts. fits(0) is known to pass.
export function fitFloor(quotient, fits) {
  const n = wholeFloor(quotient);
  if (n > 0 && !fits(n)) return n - 1;
  return quotient > n + 0.5 && fits(n + 1) ? n + 1 : n;
}
// The same for rounding up to the first whole count that covers(n) accepts.
export function fitCeil(quotient, covers) {
  const n = wholeCeil(quotient);
  if (!covers(n)) return n + 1;
  return n > 0 && quotient < n - 0.5 && covers(n - 1) ? n - 1 : n;
}
// Whole steps from start that stay within limit, and that are needed to reach target.
export const stepsWithin = (start, step, limit) =>
  fitFloor(Math.max(0, limit - start) / step, (n) =>
    differenceFits(start + n * step, Math.max(start, limit), start, limit),
  );
export const stepsToReach = (start, step, target) =>
  fitCeil(Math.max(0, target - start) / step, (n) => differenceFits(target, start + n * step, start, target));

export function decimalParts(value) {
  const [mantissa, exponent = '0'] = String(value).split('e');
  const [whole, fraction = ''] = mantissa.split('.');
  return { units: BigInt(whole + fraction), exponent: Number(exponent) - fraction.length };
}

export const unitsAtExponent = (decimal, exponent) => decimal.units * 10n ** BigInt(decimal.exponent - exponent);

// The part of an amount above a limit, zero at a tie.
export const excess = (amount, limit) => (budgetFits(amount, limit) ? 0 : amount - limit);
