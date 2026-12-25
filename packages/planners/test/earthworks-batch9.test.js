import test from 'node:test';
import assert from 'node:assert/strict';
import { earthworksCalculation, registerEarthworksTools } from '../src/earthworks-tools.js';
import { testGeometryCalculator } from './calculator-suite.js';
const cases = [
  ['bench-cut', ['4', '6', '2'], 24],
  ['trapezoid-cut', ['2', '4', '3', '5'], 45],
  ['side-slope-width', ['2', '3', '0.5'], 5],
  ['bank-swell', ['100', '20'], 120],
  ['compact-fill', ['100', '20'], 80],
  ['borrow-required', ['80', '20'], 100],
  [
    'cut-fill-balance',
    ['100', '90', '80'],
    {
      usable: 80,
      borrow: 10,
      surplus: 0,
    },
  ],
  ['haul-trips', ['100', '30'], 4],
  ['haul-time', ['3', '10', '2', '4', '1'], 45],
  ['dig-time', ['100', '2'], 50],
  ['crew-time', ['100', '2', '5', '0.5'], 20],
  ['lift-count', ['5', '2'], 3],
  [
    'lift-schedule',
    ['5', '2', '3'],
    [
      {
        lift: 1,
        height: 2,
        volume: 6,
      },
      {
        lift: 2,
        height: 2,
        volume: 6,
      },
      {
        lift: 3,
        height: 1,
        volume: 3,
      },
    ],
  ],
  ['overdig', ['2', '3', '4', '1'], 56],
  ['topsoil-strip', ['10', '5', '0.2'], 10],
  ['stockpile-cone', ['1', '3'], Math.PI],
  ['stockpile-height', ['0', '1'], 0],
  ['stockpile-footprint', ['12', '3'], 12],
  ['average-end-area', ['2', '6', '10'], 40],
  ['prismoidal', ['2', '3', '4', '6'], 18],
  ['retaining-pressure', ['4', '2'], 16],
  ['batter-run', ['3', '2'], 6],
  ['slope-face', ['3', '4', '2'], 10],
  ['drain-fall', ['100', '2'], 2],
  ['dewatering-time', ['100', '2', '7'], 20],
];
testGeometryCalculator('earthworks', earthworksCalculation, registerEarthworksTools, cases);
test('earthworks bounds rates and allocations', () => {
  assert.throws(() => earthworksCalculation('dewatering-time', ['10', '2', '2']));
  assert.throws(() => earthworksCalculation('lift-schedule', ['1001', '1', '1']));
  assert.throws(() => earthworksCalculation('borrow-required', ['1', '100']));
});
