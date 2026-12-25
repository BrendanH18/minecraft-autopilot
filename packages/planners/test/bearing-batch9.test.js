import test from 'node:test';
import assert from 'node:assert/strict';
import { bearingCalculation, registerBearingTools } from '../src/bearing-tools.js';
import { testGeometryCalculator } from './calculator-suite.js';
const cases = [
  [
    'yaw-vector',
    ['0'],
    {
      x: 0,
      z: 1,
    },
  ],
  [
    'pitch-vector',
    ['0', '0'],
    {
      x: 0,
      y: 0,
      z: 1,
    },
  ],
  ['vector-yaw', ['0', '1'], 0],
  ['vector-pitch', ['1', '0'], 0],
  ['signed-turn', ['350', '10'], 20],
  ['turn-time', ['350', '10', '10'], 2],
  ['step-yaw', ['350', '10', '5'], 355],
  ['compass-sector', ['90', '4'], 1],
  ['sector-center', ['1', '4'], 90],
  [
    'forward-offset',
    ['0', '3'],
    {
      x: 0,
      z: 3,
    },
  ],
  [
    'right-offset',
    ['0', '3'],
    {
      x: -3,
      z: 0,
    },
  ],
  [
    'local-offset',
    ['0', '2', '3'],
    {
      x: -3,
      z: 2,
    },
  ],
  [
    'world-offset',
    ['0', '2', '3'],
    {
      forward: 3,
      right: -2,
    },
  ],
  ['cone-test', ['0', '20', '15'], false],
  ['cone-width', ['4', '0'], 0],
  ['angular-size', ['2', '1'], 90],
  ['heading-average', ['350', '10'], 0],
  ['heading-blend', ['350', '10', '0.5'], 0],
  ['turn-samples', ['350', '10', '2'], [350, 0, 10]],
  ['slope-angle', ['1', '1'], 45],
  ['rise-from-angle', ['0', '10'], 0],
  ['run-from-angle', ['45', '2'], 2],
  ['pitch-limit', ['50', '-20', '20'], 20],
  [
    'crosswind',
    ['0', '0', '5'],
    {
      forward: 5,
      right: 0,
    },
  ],
  ['sweep-count', ['90', '0'], 4],
];
testGeometryCalculator('bearing', bearingCalculation, registerBearingTools, cases);
test('bearing rejects undefined directions and means', () => {
  assert.throws(() => bearingCalculation('vector-yaw', ['0', '0']));
  assert.throws(() => bearingCalculation('heading-average', ['0', '180']));
  assert.throws(() => bearingCalculation('turn-samples', ['0', '90', '1000']));
});
