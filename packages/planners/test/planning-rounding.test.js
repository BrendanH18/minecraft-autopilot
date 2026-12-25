import test from 'node:test';
import assert from 'node:assert/strict';
import { close as assertClose } from './assert-close.js';
import { calculateOffline } from '../src/offline-kit.js';
import { ALL_PLANNING_GROUPS } from '../src/planning-tools.js';
import { differenceFits, fitCeil, fitFloor, stepsToReach, stepsWithin } from '../src/resource-rounding.js';

const run = (group, command, ...args) =>
  calculateOffline(
    ALL_PLANNING_GROUPS.find(({ name }) => name === group),
    command,
    args,
  ).result;
const invalid = 'invalid';

// Each row has a decimal input that meets its limit exactly, the result, then an input just past the limit and its result.
const boundaries = [
  // Readings on a bin edge or threshold.
  ['distribution', 'tail-mean', ['0,1,2,3,4,5,6,7,8,9,10', 0.7], 6.5, ['0,1,2,3,4,5,6,7,8,9,10', 0.699], 7],
  ['anomaly', 'jump-flags', ['0.2,0.6,0.9', 0.3], [true, false], ['0.2,0.6,0.901', 0.3], [true, true]],
  ['anomaly', 'mad-flags', ['0.1,0.3', 1], [false, false], ['0.1,0.3', 0.999], [true, true]],
  ['trend', 'best-mean-split', ['4,0,5,1', 1], { split: 1, error: 14 }, ['4,0,5,0.9', 1], { split: 3, error: 14 }],
  // Closed distances and strict slopes.
  ['pointcloud', 'within', ['[[0.8,0]]', 1.1, 0, 0.3], [0], ['[[0.799,0]]', 1.1, 0, 0.3], []],
  ['pointcloud', 'outside', ['[[0.8,0]]', 1.1, 0, 0.3], [], ['[[0.799,0]]', 1.1, 0, 0.3], [0]],
  ['pointcloud', 'isolated', ['[[0.8,0],[1.1,0]]', 0.3], [], ['[[0.799,0],[1.1,0]]', 0.3], [0, 1]],
  ['pointcloud', 'radius-counts', ['[[0.8,0],[1.1,0]]', 0.3], [1, 1], ['[[0.799,0],[1.1,0]]', 0.3], [0, 0]],
  ['elevation', 'steep-legs', ['0.8,1.1', 1, 0.3], [], ['0.8,1.101', 1, 0.3], [0]],
  ['interval-set', 'shrink', ['[[1.1,1.4]]', 0.15], [[1.25, 1.25]], ['[[1.1,1.4]]', 0.151], []],
  // Parts that add up to the whole.
  ['facade', 'equal-gaps', [3.3, 3, 1.1], 0, [3.299, 3, 1.1], invalid],
  ['facade', 'centered-start', [3.3, 3, 1.1, 0], 0, [3.299, 3, 1.1, 0], invalid],
  ['facade', 'spandrel-height', [3.3, 1.1, 2.2], 0, [3.299, 1.1, 2.2], invalid],
  ['facade', 'lintel-order', [0.2, 0.2, 1, 0.6], { stocks: 1, waste: 0 }, [0.2, 0.2, 1, 0.599], invalid],
  ['facade', 'net-wall', [3, 0.7, 2.1], 0, [3, 0.7, 2.101], invalid],
  ['facade', 'window-rows', [3.3, 1.1, 2.2, 1, 0], 0, [3.299, 1.1, 2.2, 1, 0], invalid],
  ['district', 'green-area', [0.3, 0.1, 0.2], 0, [0.299, 0.1, 0.2], invalid],
  ['blending', 'replace-component', [3, 0.1, 0.2, 0.2], 3, [3, 0.1, 0.2, 0.201], invalid],
  ['blending', 'remove-proportional', ['0.7,0.1', 0.8], [0, 0], ['0.7,0.1', 0.801], invalid],
  ['project-cost', 'marginal-tiers', [0.8, '0.7,0.1', '2,1'], 1.5, [0.801, '0.7,0.1', '2,1'], invalid],
  // Equal priorities, stages and waits.
  ['apportion', 'dhondt', ['0.3,0.1', 3], [3, 0], ['0.3,0.101', 3], [2, 1]],
  ['apportion', 'dhondt-prefix', ['0.3,0.1', 3], [1, 1, 1], ['0.3,0.101', 3], [1, 1, 2]],
  ['apportion', 'webster', ['0.3,0.1', 2], [2, 0], ['0.3,0.101', 2], [1, 1]],
  ['apportion', 'cap-dhondt', ['0.3,0.1', '3,3', 3], [3, 0], ['0.3,0.101', '3,3', 3], [2, 1]],
  ['apportion', 'next-dhondt', ['0.3,0.1', '2,0'], 1, ['0.3,0.101', '2,0'], 2],
  ['apportion', 'next-webster', ['0.3,0.1', '1,0'], 1, ['0.3,0.101', '1,0'], 2],
  ['batchflow', 'limiting-stages', ['1.1,3.3', '1,3'], [1, 2], ['1.1,3.301', '1,3'], [2]],
  [
    'queueplan',
    'maximum-wait',
    ['0,0,0.1', '0.2,0.1,1'],
    { wait: 0.2, job: 2 },
    ['0,0,0.1', '0.2,0.101,1'],
    { wait: 0.201, job: 3 },
  ],
  // Supply that meets demand.
  [
    'bufferplan',
    'outage-bridge',
    [0.3, 0.1, 3],
    { remaining: 0, shortage: 0 },
    [0.299, 0.1, 3],
    { remaining: 0, shortage: 0.001 },
  ],
  ['bufferplan', 'minimum-initial', ['0.3,0', '0.1,0.2'], 0, ['0.299,0', '0.1,0.2'], 0.001],
  ['haul', 'fleet-capacity-gap', [0.8, '0.7,0.1'], 0, [0.801, '0.7,0.1'], 0.001],
  ['haul', 'split-haulers', [0.8, '0.2,0.6,0.9'], [0.2, 0.6, 0], [0.801, '0.2,0.6,0.9'], [0.2, 0.6, 0.001]],
  // Whole counts from a rounded difference.
  ['herd', 'pen-capacity', [10, 10, 0.9975, 0.25], 1, [10, 10, 0.9976, 0.25], 0],
  ['herd', 'pen-capacity', [10, 10, 0.9825, 0.25], 7, [10, 10, 0.9826, 0.25], 6],
  ['herd', 'pen-capacity', [100, 100, 0.9713, 1], 287, [100, 100, 0.9714, 1], 286],
  ['project-cost', 'break-even-units', [2, 5, 4.9], 20, [2.001, 5, 4.9], 21],
  ['harvest', 'quota-cycles', [4.2, 2.3, 2.2], 42, [4.201, 2.3, 2.2], 43],
  ['durability', 'action-budget', [2.3, 0.1, 2.2], 1, [2.299, 0.1, 2.2], 0],
  ['scaffold-plan', 'deck-crew', [1, 1, 10.7, 10.6], 10, [1, 1, 10.699, 10.6], 11],
  ['ice-road', 'material-budget', [95, 0, 0.9905, 0], 10000, [96, 0, 0.9905, 0], 10106],
];

for (const [group, command, exact, atLimit, past, beyond] of boundaries) {
  test(`${group} ${command} ${exact.join(' ')} treats an exact decimal fit as a fit`, () => {
    for (const [args, expected] of [
      [exact, atLimit],
      [past, beyond],
    ]) {
      if (expected === invalid) assert.throws(() => run(group, command, ...args));
      else assertClose(run(group, command, ...args), expected);
    }
  });
}

test('exact fits report zero rather than roundoff', () => {
  for (const args of [
    ['facade', 'spandrel-height', 3.3, 1.1, 2.2],
    ['facade', 'equal-gaps', 3.3, 3, 1.1],
    ['district', 'green-area', 0.3, 0.1, 0.2],
    ['bufferplan', 'minimum-initial', '0.3,0', '0.1,0.2'],
    ['haul', 'fleet-capacity-gap', 0.8, '0.7,0.1'],
  ])
    assert.equal(run(...args) + 0, 0, args.join(' '));
  assert.equal(run('bufferplan', 'outage-bridge', 0.3, 0.1, 3).shortage, 0);
  assert.deepEqual(run('blending', 'remove-proportional', '0.7,0.1', 0.8), [0, 0]);
  assert.equal(run('haul', 'split-haulers', 0.8, '0.2,0.6,0.9')[2], 0);
});

test('burst room counts a buffer that fills exactly as no spill', () => {
  assert.equal(run('bufferplan', 'burst-room', 0.1, 0.3, 0.2).spill, 0);
  assertClose(run('bufferplan', 'burst-room', 0.1, 0.3, 0.201).spill, 0.001);
});

test('equal-width counts a reading on a lower edge in that bin', () => {
  const whole = Array.from({ length: 101 }, (_, i) => i).join(',');
  assert.deepEqual(run('distribution', 'equal-width', whole, 100).counts, [...Array(99).fill(1), 2]);
  assert.equal(run('distribution', 'equal-width', '0,29,100', 100).counts[29], 1);
  assert.equal(run('distribution', 'equal-width', '0,28.999,100', 100).counts[28], 1);
});

test('trilaterate-flat accepts tangent ranges at ordinary world distances only', () => {
  assertClose(run('landmark', 'trilaterate-flat', 13829.7, 3457.4, 10372.3), [
    [3457.4, 0],
    [3457.4, 0],
  ]);
  assert.throws(() => run('landmark', 'trilaterate-flat', 13829.7, 3457.4, 10372.2));
  assert.throws(() => run('landmark', 'trilaterate-flat', 13829.7, 3457.4, 24000));
});

test('difference helpers tolerate operand roundoff and nothing larger', () => {
  assert.equal(differenceFits(1.1 - 0.8, 0.3, 1.1, 0.8), true);
  assert.equal(differenceFits(1.1 - 0.8 + 1e-9, 0.3, 1.1, 0.8), false);
  assert.equal(
    fitFloor(0.25 / 0.25 - 1e-14, () => true),
    1,
  );
  assert.equal(
    fitFloor(1, () => false),
    0,
  );
  assert.equal(
    fitCeil(20 + 1e-13, () => true),
    20,
  );
  assert.equal(
    fitCeil(20, () => false),
    21,
  );
  assert.equal(stepsWithin(0.8, 0.1, 1.1), 3);
  assert.equal(stepsWithin(0.8, 0.1, 1.0999), 2);
  assert.equal(stepsWithin(2, 0.1, 1), 0);
  assert.equal(stepsToReach(0.8, 0.1, 1.1), 3);
  assert.equal(stepsToReach(0.8, 0.1, 1.1001), 4);
  assert.equal(stepsToReach(2, 0.1, 1), 0);
});
