import test from 'node:test';
import assert from 'node:assert/strict';
import { checked, demand, read, same, scalar, sum } from '../src/resource-inputs.js';

test('scalar validates supported kinds and numeric input', () => {
  assert.equal(scalar('5', 'N'), 5);
  assert.equal(scalar(5, 'N'), 5);
  for (const value of ['', ' ']) {
    assert.throws(() => scalar(value, 'N'), { message: 'Expected a finite numeric value.' });
  }
  for (const value of [NaN, -1, 1_000_001]) {
    assert.throws(() => scalar(value, 'N'), { message: 'Quantity outside the supported finite range.' });
  }
  for (const value of [null, true, [], {}, 1n, Symbol('value')]) {
    assert.throws(() => scalar(value, 'N'), { message: 'Expected a finite numeric value.' });
  }
  assert.throws(() => scalar(0, 'P'), { message: 'Quantity outside the supported finite range.' });
  assert.throws(() => scalar(1.5, 'I'), { message: 'Quantity outside the supported finite range.' });
  assert.throws(() => scalar(1.5, 'J'), { message: 'Quantity outside the supported finite range.' });
  assert.throws(() => scalar(0, 'J'), { message: 'Quantity outside the supported finite range.' });
  assert.equal(scalar(1, 'R'), 1);
  assert.throws(() => scalar(1.01, 'R'), { message: 'Quantity outside the supported finite range.' });
});

test('read validates scalar and list kinds', () => {
  assert.deepEqual(read('1,2', 'L'), [1, 2]);
  assert.throws(() => read('1,0', 'W'), { message: 'Quantity outside the supported finite range.' });
  assert.throws(() => read('1.5', 'C'), { message: 'Quantity outside the supported finite range.' });
  assert.throws(() => read(Array(1001).fill('1').join(','), 'L'), {
    message: 'Lists are limited to 1000 entries.',
  });
  assert.throws(() => read([1, 2], 'L'), { message: 'Expected a comma-separated list.' });
  assert.equal(read('3', 'N'), 3);
});

test('sum, same, and demand preserve their validation behavior', () => {
  assert.equal(sum([1, 2, 3]), 6);
  assert.equal(sum([]), 0);
  assert.doesNotThrow(() => same([1], [2]));
  assert.throws(() => same([1], [1, 2]), { message: 'Lists must have equal lengths.' });
  assert.doesNotThrow(() => demand(true, 'unused'));
  assert.throws(() => demand(false, 'Demand is required.'), { message: 'Demand is required.' });
});

test('checked validates nested outputs and returns the original value', () => {
  const value = { nested: [{ quantity: 3 }, [4, 5]] };
  assert.equal(checked(value), value);
  assert.throws(() => checked(Infinity), { message: 'Result exceeds supported numeric range.' });
  assert.throws(() => checked(Number.MAX_SAFE_INTEGER + 1), {
    message: 'Result exceeds supported numeric range.',
  });
  assert.throws(() => checked(Array(1001).fill(0)), { message: 'Output is limited to 1000 entries.' });
});
