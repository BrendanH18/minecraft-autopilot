import test from 'node:test';
import assert from 'node:assert/strict';
import { shapeCalculation, registerShapeTools } from '../src/shape-tools.js';
import { testGeometryCalculator } from './calculator-suite.js';
const cases = [
  ['signed-area', ['0,0;2,0;2,2;0,2'], 4],
  ['winding', ['0,0;2,0;2,2;0,2'], 'counterclockwise'],
  [
    'centroid',
    ['0,0;2,0;2,2;0,2'],
    {
      x: 1,
      z: 1,
    },
  ],
  ['edge-lengths', ['0,0;2,0;2,2;0,2'], [2, 2, 2, 2]],
  ['compactness', ['0,0;2,0;2,2;0,2'], 0.7853981633974483],
  ['bounds-fill', ['0,0;2,0;2,2;0,2'], 1],
  ['contains', ['0,0;2,0;2,2;0,2', '1', '1'], true],
  [
    'translate',
    ['0,0;2,0;2,2;0,2', '1', '-1'],
    [
      {
        x: 1,
        z: -1,
      },
      {
        x: 3,
        z: -1,
      },
      {
        x: 3,
        z: 1,
      },
      {
        x: 1,
        z: 1,
      },
    ],
  ],
  [
    'scale-centroid',
    ['0,0;2,0;2,2;0,2', '2'],
    [
      {
        x: -1,
        z: -1,
      },
      {
        x: 3,
        z: -1,
      },
      {
        x: 3,
        z: 3,
      },
      {
        x: -1,
        z: 3,
      },
    ],
  ],
  [
    'rotate-centroid',
    ['0,0;2,0;2,2;0,2', '0'],
    [
      {
        x: 0,
        z: 0,
      },
      {
        x: 2,
        z: 0,
      },
      {
        x: 2,
        z: 2,
      },
      {
        x: 0,
        z: 2,
      },
    ],
  ],
  [
    'reverse-winding',
    ['0,0;2,0;2,2;0,2'],
    [
      {
        x: 0,
        z: 0,
      },
      {
        x: 0,
        z: 2,
      },
      {
        x: 2,
        z: 2,
      },
      {
        x: 2,
        z: 0,
      },
    ],
  ],
  [
    'vertex-mean',
    ['0,0;2,0;2,2;0,2'],
    {
      x: 1,
      z: 1,
    },
  ],
  ['convex', ['0,0;2,0;2,2;0,2'], true],
  ['edge-headings', ['0,0;2,0;2,2;0,2'], [270, 0, 90, 180]],
  [
    'edge-midpoints',
    ['0,0;2,0;2,2;0,2'],
    [
      {
        x: 1,
        z: 0,
      },
      {
        x: 2,
        z: 1,
      },
      {
        x: 1,
        z: 2,
      },
      {
        x: 0,
        z: 1,
      },
    ],
  ],
  ['prism-volume', ['0,0;2,0;2,2;0,2', '3'], 12],
  ['side-area', ['0,0;2,0;2,2;0,2', '3'], 24],
  ['surface-area', ['0,0;2,0;2,2;0,2', '3'], 32],
  ['extrusion-material', ['0,0;2,0;2,2;0,2', '3', '2'], 24],
  ['paint-budget', ['0,0;2,0;2,2;0,2', '2', '3'], 3],
  [
    'raster-centers',
    ['0,0;2,0;2,2;0,2'],
    [
      {
        x: 0,
        z: 0,
      },
      {
        x: 1,
        z: 0,
      },
      {
        x: 0,
        z: 1,
      },
      {
        x: 1,
        z: 1,
      },
    ],
  ],
  [
    'nearest-vertex',
    ['0,0;2,0;2,2;0,2', '-1', '0'],
    {
      vertex: 1,
      distance: 1,
    },
  ],
  ['nearest-edge', ['0,0;2,0;2,2;0,2', '1', '1'], 1],
  ['diagonals', ['0,0;2,0;2,2;0,2'], 2],
  ['vertex-angle-sum', ['0,0;2,0;2,2;0,2'], 360],
];
testGeometryCalculator('shape', shapeCalculation, registerShapeTools, cases);
test('shape rejects bow-tie, degenerate, repeated and excessive polygons', () => {
  for (const p of [
    '0,0;2,2;0,2;2,0',
    '0,0;1,0;2,0',
    '0,0;2,0;2,2;0,0',
    Array.from({ length: 101 }, (_, i) => `${i},${i * i}`).join(';'),
  ])
    assert.throws(() => shapeCalculation('centroid', [p]));
  assert.throws(() => shapeCalculation('raster-centers', ['0,0;100,0;100,100;0,100']));
});
