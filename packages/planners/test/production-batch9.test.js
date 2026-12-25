import test from 'node:test';
import assert from 'node:assert/strict';
import { productionCalculation, registerProductionTools } from '../src/production-tools.js';
import { testResourceCalculator } from './calculator-suite.js';
const cases = [
  [
    'recipe',
    [17, 4, 3],
    {
      batches: 5,
      input: 15,
      output: 20,
      surplus: 3,
    },
  ],
  [
    'stock-batches',
    [17, 3, 4],
    {
      batches: 5,
      output: 20,
      leftover: 2,
    },
  ],
  [
    'bottleneck',
    ['20,9', '3,2'],
    {
      batches: 4,
      remaining: [8, 1],
      limitingItems: [2],
    },
  ],
  [
    'shortfall',
    [10, 4, '5,2', '3,1'],
    {
      batches: 3,
      missing: [4, 1],
    },
  ],
  [
    'chain',
    [10, 4, 3, 2],
    {
      firstBatches: 4,
      secondBatches: 5,
      intermediateSurplus: 1,
      finalSurplus: 0,
    },
  ],
  [
    'byproduct',
    [5, 4, 2],
    {
      main: 20,
      byproduct: 10,
    },
  ],
  [
    'recycle',
    [100, 0.5, 3],
    {
      recovered: 87.5,
      remaining: 12.5,
    },
  ],
  [
    'cycle-time',
    [10, 8, 3],
    {
      waves: 4,
      seconds: 32,
      unusedBatchSlots: 2,
    },
  ],
  [
    'rate',
    [4, 8, 3],
    {
      perSecond: 1.5,
      perMinute: 90,
    },
  ],
  [
    'deadline',
    [10, 8, 25],
    {
      batchesPerMachine: 3,
      machines: 4,
    },
  ],
  [
    'batch-cap',
    [30, 4, 5],
    {
      batches: 5,
      output: 20,
      missing: 10,
    },
  ],
  [
    'startup',
    [5, 10, 3],
    {
      seconds: 25,
    },
  ],
  [
    'setup-runs',
    [10, 4, 5, 2],
    {
      runs: 3,
      seconds: 35,
    },
  ],
  [
    'input-rate',
    [20, 3, 4],
    {
      inputPerMinute: 15,
    },
  ],
  [
    'utilization',
    [30, 4, 8, 2],
    {
      capacityPerMinute: 60,
      utilization: 0.5,
      overloaded: false,
    },
  ],
  [
    'parallel-lines',
    [10, 3],
    {
      batches: [4, 3, 3],
    },
  ],
  [
    'output-stock',
    [3, 4, 5, 20],
    {
      available: 17,
      missing: 3,
      surplus: 0,
    },
  ],
  [
    'loss-allowance',
    [9, 4, 0.75],
    {
      batches: 3,
      grossOutput: 12,
      expectedUsable: 9,
    },
  ],
  [
    'change-yield',
    [20, 3, 5],
    {
      oldBatches: 7,
      newBatches: 4,
      savedBatches: 3,
    },
  ],
  [
    'shared-input',
    [30, 4, 3, 4],
    {
      secondBatches: 4,
      leftover: 2,
    },
  ],
  [
    'quota-order',
    ['10,7', '4,3', '2,5'],
    {
      batches: [3, 3],
      sharedInput: 21,
    },
  ],
  [
    'work-in-progress',
    [10, 6, 3, 4],
    {
      unfinished: 4,
      tiedInput: 12,
      finishedOutput: 24,
    },
  ],
  [
    'reorder-point',
    [2.5, 4, 3],
    {
      reorderAt: 13,
    },
  ],
  [
    'campaign',
    ['10,7', '4,3', '2,5'],
    {
      batches: [3, 3],
      seconds: 21,
    },
  ],
  [
    'completion-window',
    [10, 2, 5, 3],
    {
      earliestSeconds: 8,
      latestSeconds: 20,
    },
  ],
];
testResourceCalculator('production', productionCalculation, registerProductionTools, cases);
test('production recycling conserves original stock across repeated passes', () => {
  assert.equal(productionCalculation('recycle', [100, 0.75, 2]).recovered, 93.75);
  assert.equal(productionCalculation('recycle', [100, 0.75, 2]).remaining, 6.25);
  assert.equal(productionCalculation('recycle', [100, 1, 3]).recovered, 100);
  assert.equal(productionCalculation('recycle', [100, 0, 3]).remaining, 100);
  assert.throws(() => productionCalculation('loss-allowance', [10, 4, 0]));
  assert.throws(() => productionCalculation('deadline', [1, 10, 5]));
});
