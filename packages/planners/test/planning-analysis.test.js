import test from 'node:test';
import assert from 'node:assert/strict';
import { ANALYSIS_GROUPS } from '../src/planning-analysis.js';
import { ANALYSIS_CASES } from './planning-analysis-cases.js';
import { close } from './assert-close.js';
import { calculateOffline } from '../src/offline-kit.js';

for (const [name, command, args, expected] of ANALYSIS_CASES) {
  test(`${name} ${command}: independent expected result`, () => close(run(name, command, args), expected));
}

function run(name, command, args) {
  return calculateOffline(
    ANALYSIS_GROUPS.find((g) => g.name === name),
    command,
    args,
  ).result;
}

test('analysis rejects undefined statistics and inconsistent measurements', () => {
  for (const args of [
    ['series', 'standardize', ['2,2']],
    ['series', 'minmax-scale', ['2,2']],
    ['series', 'unit-sum', ['0,0']],
    ['series', 'unit-length', ['0,0']],
    ['series', 'ratios', ['0,2']],
    ['series', 'trim', ['1,2', '1']],
    ['association', 'pearson', ['1,1', '2,3']],
    ['association', 'covariance', ['1', '1']],
    ['association', 'linear-fit', ['1,1', '2,3']],
    ['association', 'weighted-fit', ['1,2', '2,3', '0,0']],
    ['distribution', 'bin-counts', ['1,2', '2,1']],
    ['distribution', 'gini', ['0,0']],
    ['distribution', 'central-moment', ['1,2', '7']],
    ['smooth', 'trailing-sum', ['1,2', '3']],
    ['smooth', 'holt', ['1', '.5', '.5']],
    ['trend', 'rates', ['1,1', '2,3']],
    ['trend', 'segment-slopes', ['0,1,2', '1,2,3', '1']],
    ['probability', 'binomial-mass', ['2', '3', '.5']],
    ['probability', 'expected-value', ['1,2', '.2,.2']],
    ['probability', 'conditional', ['.8', '.5']],
    ['probability', 'union', ['.8', '.8', '.1']],
    ['experiment', 'cohen-d', ['1,1', '3,3']],
    ['scorecard', 'weighted-average', ['1,2', '0,0']],
    ['forecast', 'inventory-path', ['1', '0,1', '2,0']],
    ['forecast', 'time-to-target', ['1', '3', '-1']],
    ['forecast', 'seasonal-drift', ['1,2,3', '2', '1']],
  ])
    assert.throws(() => run(...args), args.join(' '));
});

test('analysis bounded output and edge probabilities', () => {
  assert.equal(run('probability', 'binomial-mass', ['0', '0', '.5']), 1);
  assert.equal(run('probability', 'binomial-mass', ['4', '0', '0']), 1);
  assert.equal(run('probability', 'binomial-mass', ['4', '4', '1']), 1);
  assert.equal(run('probability', 'exactly-one', ['1,0,0']), 1);
  assert.equal(run('probability', 'exactly-one', ['1,1,0']), 0);
  assert.deepEqual(run('forecast', 'last-value', ['1,2', '0']), []);
  assert.deepEqual(run('series', 'trim', ['1,2', '0']), [1, 2]);
  assert.equal(run('trend', 'recovery-time', ['0,1', '5,6', '4']), null);
  assert.equal(run('trend', 'recovery-time', ['0,1', '1,2', '4']), null);
  assert.deepEqual(run('smooth', 'centered-mean', ['2', '1000000']), [2]);
  assert.throws(() => run('forecast', 'last-value', ['1', '1001']));
  assert.throws(() => run('distribution', 'quantile-grid', ['1,2', '1000']));
  assert.throws(() => run('probability', 'binomial-mass', ['1001', '1', '.5']));
  assert.throws(() => run('series', 'absolute', [Array(1001).fill('1').join(',')]));
  assert.throws(() => run('series', 'absolute', ['1e7']));
  assert.throws(() => run('forecast', 'compound', ['1000000', '1000000', '3']));
});

test('analysis handles full 1000-trial sums and exact probability boundaries', () => {
  assert.equal(run('probability', 'binomial-at-most', ['1000', '1000', '1']), 1);
  assert.equal(run('probability', 'binomial-at-least', ['1000', '0', '0']), 1);
  assert.equal(run('probability', 'trials-for-success', ['.19', '.1']), 2);
  assert.equal(run('probability', 'geometric-quantile', ['.19', '.1']), 2);
  assert.throws(() => run('distribution', 'lorenz', [Array(1000).fill('1').join(',')]));
});

test('forecast inventory paths allow decimal depletion but reject real shortages', () => {
  close(run('forecast', 'inventory-path', ['.3', '0,0', '.1,.2']), [0.2, 0]);
  assert.throws(() => run('forecast', 'inventory-path', ['.3', '0,0', '.1,.21']));
  for (const [count, use] of [
    [20, '.05'],
    [1000, '.001'],
  ]) {
    const receipts = Array(count).fill('0').join(',');
    const uses = Array(count).fill(use).join(',');
    assert.equal(run('forecast', 'inventory-path', ['1', receipts, uses]).at(-1), 0);
    assert.throws(() => run('forecast', 'inventory-path', ['.999', receipts, uses]));
  }
});

test('constant decimal measurements have no variance without erasing real variation', () => {
  assert.throws(() => run('series', 'standardize', ['.1,.1,.1']));
  assert.throws(() => run('association', 'pearson', ['.1,.1,.1', '.1,.1,.1']));
  close(run('series', 'center', ['.1,.1,.1']), [0, 0, 0]);
  const values = run('series', 'standardize', ['.1,.100000000001,.100000000002']);
  assert.ok(values[0] < 0 && values[2] > 0 && values.every(Number.isFinite));
});

test('probability arithmetic respects zero-weight outcomes and consistent boundaries', () => {
  close(run('probability', 'expected-utility', ['-1000,1', '0,1', '1']), -Math.exp(-1));
  assert.equal(run('probability', 'union', ['.8', '.4', '.2']), 1);
  assert.throws(() => run('probability', 'union', ['.8', '.4', '.19']));
});

test('zero quantity remains zero even when its unused growth factor overflows', () => {
  assert.deepEqual(run('forecast', 'compound', ['0', '2', '1024']), [0]);
  assert.deepEqual(run('forecast', 'doubling', ['0', '1', '1024']), [0]);
  assert.throws(() => run('forecast', 'compound', ['1', '2', '1024']));
});
