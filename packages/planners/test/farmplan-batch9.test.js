import test from 'node:test';
import assert from 'node:assert/strict';
import { farmplanCalculation, registerFarmplanTools } from '../src/farmplan-tools.js';
import { testResourceCalculator } from './calculator-suite.js';
const cases = [
  [
    'rows',
    [10, 8, 2],
    {
      rows: 4,
      plants: 32,
      unusedCells: 48,
    },
  ],
  [
    'beds',
    [10, 8, 3, 1],
    {
      plantingColumns: 8,
      plants: 64,
      pathCells: 16,
    },
  ],
  [
    'grid-spacing',
    [10, 8, 3, 2],
    {
      columns: 4,
      rows: 4,
      plants: 16,
    },
  ],
  [
    'edge-margin',
    [10, 8, 1],
    {
      plantingWidth: 8,
      plantingLength: 6,
      plants: 48,
      borderCells: 32,
    },
  ],
  [
    'seed-budget',
    [30, 2, 10],
    {
      plantingSeeds: 60,
      totalSeeds: 70,
    },
  ],
  [
    'harvest',
    [30, 4, 0.75],
    {
      gross: 120,
      expectedUsable: 90,
    },
  ],
  [
    'replant',
    [80, 30, 2],
    {
      required: 60,
      missing: 0,
      surplus: 20,
    },
  ],
  [
    'cycles',
    [100, 20, 3],
    {
      perCycle: 60,
      cycles: 2,
      expectedSurplus: 20,
    },
  ],
  [
    'growth-schedule',
    [3, 10, 2],
    {
      minutes: 36,
      completions: [12, 24, 36],
    },
  ],
  [
    'stagger',
    [4, 20],
    {
      intervalMinutes: 5,
      offsets: [0, 5, 10, 15],
    },
  ],
  [
    'steady-yield',
    [30, 4, 20],
    {
      perMinute: 6,
      perHour: 360,
    },
  ],
  [
    'target-area',
    [360, 4, 20],
    {
      cells: 30,
    },
  ],
  [
    'water-lattice',
    [20, 12, 9, 9],
    {
      columns: 3,
      rows: 2,
      sources: 6,
    },
  ],
  [
    'path-share',
    [10, 12, 4],
    {
      pathRows: 3,
      pathCells: 30,
      plantingCells: 90,
    },
  ],
  [
    'fertilizer',
    [30, 2, 1.5],
    {
      applications: 60,
      units: 90,
    },
  ],
  [
    'compost',
    [100, 0.5, 7],
    {
      expectedLevels: 50,
      expectedOutputs: 7.142857142857143,
    },
  ],
  [
    'seed-multiply',
    [10, 1.5, 3],
    {
      expectedSeeds: 33.75,
    },
  ],
  [
    'loss-buffer',
    [90, 0.25, 4],
    {
      plants: 30,
    },
  ],
  [
    'rotation',
    ['10,20', '3,4'],
    {
      harvest: [30, 80],
      total: 110,
    },
  ],
  [
    'harvest-work',
    [30, 2, 4],
    {
      waves: 8,
      seconds: 16,
    },
  ],
  [
    'storage',
    [30, 4, 3, 64],
    {
      expectedItems: 360,
      slots: 6,
    },
  ],
  [
    'consumption-balance',
    [120, 20, 5],
    {
      consumed: 100,
      net: 20,
      sustainable: true,
    },
  ],
  [
    'expansion',
    [30, 50, 2],
    {
      additionalPlants: 20,
      seeds: 40,
    },
  ],
  [
    'season',
    [65, 20, 30, 4],
    {
      cycles: 3,
      expectedItems: 360,
      unusedMinutes: 5,
    },
  ],
  [
    'bed-allocation',
    [10, '1,2,1'],
    {
      plants: [3, 5, 2],
    },
  ],
];
testResourceCalculator('farmplan', farmplanCalculation, registerFarmplanTools, cases);
test('farmplan validates fractional loss and deterministic crop apportionment', () => {
  assert.equal(farmplanCalculation('edge-margin', [2, 2, 2]).plants, 0);
  assert.deepEqual(farmplanCalculation('bed-allocation', [1, '1,1,1']).plants, [1, 0, 0]);
  assert.equal(farmplanCalculation('seed-multiply', [10, 1.5, 0]).expectedSeeds, 10);
  assert.throws(() => farmplanCalculation('loss-buffer', [10, 1, 4]));
  assert.throws(() => farmplanCalculation('seed-multiply', [1000000, 1000000, 1000]));
});
