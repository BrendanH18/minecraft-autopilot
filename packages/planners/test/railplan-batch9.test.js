import test from 'node:test';
import assert from 'node:assert/strict';
import { railplanCalculation, registerRailplanTools } from '../src/railplan-tools.js';
import { testGeometryCalculator } from './calculator-suite.js';
const cases = [
  ['powered-layout', ['10', '4'], [0, 4, 8, 9]],
  ['powered-count', ['10', '4'], 4],
  ['regular-count', ['10', '4'], 6],
  [
    'track-batches',
    ['20', '16'],
    {
      batches: 2,
      produced: 32,
      surplus: 12,
    },
  ],
  [
    'material-shortage',
    ['20', '5', '12', '8'],
    {
      regularDeficit: 8,
      poweredDeficit: 0,
    },
  ],
  [
    'dual-track',
    ['10', '3'],
    {
      rails: 20,
      width: 4,
    },
  ],
  [
    'bed-shoulders',
    ['10', '2', '1', '2'],
    {
      bedWidth: 7,
      shoulderCells: 40,
    },
  ],
  [
    'station-platforms',
    ['10', '2', '3', '1'],
    {
      platformLength: 12,
      platformCells: 72,
    },
  ],
  ['slope-length', ['3', '4'], 5],
  [
    'grade-check',
    ['10', '2', '15'],
    {
      gradePercent: 20,
      withinLimit: false,
    },
  ],
  ['ramp-run', ['4', '25'], 16],
  [
    'ramp-blocks',
    ['4', '3'],
    {
      rising: 4,
      level: 8,
      total: 12,
    },
  ],
  ['travel-time', ['100', '5', '3'], 23],
  ['roundtrip', ['100', '5', '3'], 46],
  ['headway', ['60', '3'], 20],
  ['fleet-size', ['61', '20'], 4],
  ['throughput', ['64', '20'], 192],
  ['cargo-trips', ['1000', '9', '64'], 2],
  ['station-capacity', ['2', '30'], 4],
  ['queue-clearance', ['4', '10'], 30],
  ['signal-blocks', ['100', '30'], 4],
  ['signal-boundaries', ['100', '30'], [0, 25, 50, 75, 100]],
  ['braking-distance', ['10', '2'], 25],
  ['stopping-reserve', ['10', '2', '1'], 35],
  ['curve-arc', ['2', '180'], 6.283185307179586],
];
testGeometryCalculator('railplan', railplanCalculation, registerRailplanTools, cases);
test('railplan bounds allocations and zero divisors', () => {
  assert.throws(() => railplanCalculation('signal-boundaries', ['1000', '1']));
  assert.throws(() => railplanCalculation('fleet-size', ['10', '0']));
});
