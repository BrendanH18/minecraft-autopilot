import test from 'node:test';
import assert from 'node:assert/strict';
import { fuelplanCalculation, registerFuelplanTools } from '../src/fuelplan-tools.js';
import { testResourceCalculator } from './calculator-suite.js';
const cases = [
  [
    'fuel-count',
    [10, 10, 80],
    {
      fuel: 2,
      requiredSeconds: 100,
      wastedSeconds: 60,
    },
  ],
  [
    'capacity',
    [2, 80, 10],
    {
      items: 16,
      leftoverSeconds: 0,
    },
  ],
  [
    'furnace-split',
    [10, 3, 10, 80],
    {
      loads: [4, 3, 3],
      fuel: [1, 1, 1],
      totalFuel: 3,
      seconds: 40,
    },
  ],
  [
    'continuous-vs-split',
    [10, 3, 10, 80],
    {
      continuousFuel: 2,
      separateFuel: 3,
      extraFuel: 1,
    },
  ],
  [
    'burn-credit',
    [10, 10, 30, 80],
    {
      newFuel: 1,
      creditedSeconds: 30,
      uncoveredSeconds: 70,
    },
  ],
  [
    'fuel-cost',
    [10, 10, 80, 3],
    {
      fuel: 2,
      cost: 6,
      costPerOutput: 0.6,
    },
  ],
  [
    'compare',
    [10, 10, '80,40', '3,1'],
    {
      options: [
        {
          option: 1,
          fuel: 2,
          cost: 6,
        },
        {
          option: 2,
          fuel: 3,
          cost: 3,
        },
      ],
    },
  ],
  [
    'efficiency',
    [100, 160],
    {
      utilization: 0.625,
      wasteSeconds: 60,
    },
  ],
  [
    'finish-time',
    [10, 3, 10, 5],
    {
      seconds: 45,
    },
  ],
  [
    'deadline-furnaces',
    [10, 10, 35],
    {
      itemsPerFurnace: 3,
      furnaces: 4,
    },
  ],
  [
    'feed-rate',
    [3, 10],
    {
      itemsPerSecond: 0.3,
      itemsPerMinute: 18,
    },
  ],
  [
    'fuel-rate',
    [4, 80],
    {
      fuelPerMinute: 3,
    },
  ],
  [
    'stock-duration',
    [9, 80, 3],
    {
      seconds: 240,
      minutes: 4,
    },
  ],
  [
    'reserve',
    [10, 10, 80, 3],
    {
      operating: 2,
      reserve: 3,
      total: 5,
    },
  ],
  [
    'refill',
    [1, 10, 10, 80],
    {
      required: 2,
      missing: 1,
      surplus: 0,
    },
  ],
  [
    'mixed-burn',
    ['2,3', '80,15', 10],
    {
      burnSeconds: 205,
      items: 20,
    },
  ],
  [
    'substitute',
    [3, 80, 50],
    {
      count: 5,
      excessSeconds: 10,
    },
  ],
  [
    'restart-loss',
    [4, 10, 80],
    {
      lostSeconds: 40,
      replacementFuel: 1,
    },
  ],
  [
    'preheat',
    [30, 80, 3],
    {
      burnSeconds: 90,
      fuelPerFurnace: 1,
      totalFuel: 3,
    },
  ],
  [
    'loading-window',
    [30, 3, 10],
    {
      seconds: 100,
    },
  ],
  [
    'output-buffer',
    [2, 64, 4, 10],
    {
      capacity: 128,
      seconds: 320,
    },
  ],
  [
    'collect-interval',
    [128, 20, 18],
    {
      remainingCapacity: 108,
      minutes: 6,
    },
  ],
  [
    'throughput-cap',
    [20, 15, 4, 10],
    {
      itemsPerMinute: 15,
      furnaceRate: 24,
    },
  ],
  [
    'batch-checkpoints',
    [10, 4, 10],
    {
      checkpoints: [
        {
          items: 4,
          seconds: 40,
        },
        {
          items: 8,
          seconds: 80,
        },
        {
          items: 10,
          seconds: 100,
        },
      ],
    },
  ],
  [
    'net-fuel',
    [10, 6, 80],
    {
      netItems: 4,
      netBurnSeconds: 320,
    },
  ],
];
testResourceCalculator('fuelplan', fuelplanCalculation, registerFuelplanTools, cases);
test('fuelplan independently rounds empty and split furnace loads', () => {
  assert.deepEqual(fuelplanCalculation('furnace-split', [0, 3, 10, 80]).fuel, [0, 0, 0]);
  assert.throws(() => fuelplanCalculation('efficiency', [20, 10]));
  assert.throws(() => fuelplanCalculation('furnace-split', [10, 1001, 10, 80]));
  assert.throws(() => fuelplanCalculation('compare', [10, 10, '80,40', '3']));
});
