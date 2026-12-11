import assert from 'node:assert/strict';
import test from 'node:test';
import { close } from './assert-close.js';

test('close accepts values within the default tolerance', () => {
  close(1 + 5e-10, 1);
});

test('close supports an explicit tolerance', () => {
  assert.throws(() => close(1 + 2e-9, 1));
  close(1 + 2e-9, 1, 1e-8);
});

test('close scales tolerance relative to the expected value', () => {
  close(1e6 + 5e-4, 1e6);
});

test('close compares nested objects and arrays and propagates tolerance', () => {
  close({ a: [1 + 5e-9] }, { a: [1] }, 1e-8);
  assert.throws(() => close({ a: [1 + 5e-9] }, { a: [1] }));
});

test('close rejects mismatched object keys', () => {
  assert.throws(() => close({ a: 1 }, { b: 1 }));
});

test('close rejects non-finite numeric actual values', () => {
  assert.throws(() => close(Number.NaN, 0));
  assert.throws(() => close(Number.POSITIVE_INFINITY, 0));
  assert.throws(() => close(Infinity, Infinity));
});

test('close compares non-numbers with strict equality', () => {
  close('a', 'a');
  close(null, null);
  assert.throws(() => close('a', 'b'));
});
