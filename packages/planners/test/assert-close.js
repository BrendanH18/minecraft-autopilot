import assert from 'node:assert/strict';

export function close(actual, expected, tolerance = 1e-9) {
  if (typeof expected === 'number') {
    assert.equal(typeof actual, 'number');
    assert.ok(Number.isFinite(actual), `${actual} is not finite`);
    assert.ok(Math.abs(actual - expected) <= tolerance * Math.max(1, Math.abs(expected)), `${actual} != ${expected}`);
  } else if (expected !== null && typeof expected === 'object') {
    assert.deepEqual(Object.keys(actual), Object.keys(expected));
    for (const key of Object.keys(expected)) close(actual[key], expected[key], tolerance);
  } else assert.equal(actual, expected);
}
