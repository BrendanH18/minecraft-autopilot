import test from 'node:test';
import assert from 'node:assert/strict';
import { SPATIAL_GROUPS } from '../src/planning-spatial.js';
import { SPATIAL_EXAMPLES } from '../src/planning-examples-spatial.js';
import { close } from './assert-close.js';
import { calculateOffline } from '../src/offline-kit.js';

const calculation = (group, command, args) =>
  calculateOffline(
    SPATIAL_GROUPS.find((g) => g.name === group),
    command,
    args,
  ).result;

for (const [groupName, command, args, expected] of SPATIAL_EXAMPLES) {
  test(`${groupName} ${command}: expected arithmetic`, () => close(calculation(groupName, command, args), expected));
}

test('zero directions, invalid shapes and integer-cell errors fail explicitly', () => {
  assert.throws(() => calculation('vector', 'normalize', ['[[0,0,0]]']));
  assert.throws(() => calculation('vector', 'triangle-normal', ['[[0,0,0],[1,0,0],[2,0,0]]']));
  assert.throws(() => calculation('vector', 'dot', ['[[1,0,0]]', '[[1,0,0],[0,1,0]]']));
  assert.throws(() => calculation('voxel', 'unique', ['[[0.5,0,0]]']));
  assert.throws(() => calculation('voxel', 'fill-box', ['[[1,0,0],[0,0,0]]']));
  assert.deepEqual(calculation('voxel', 'fill-box', ['[[0,0,0],[0,0,0]]']), [[0, 0, 0]]);
  assert.throws(() => calculation('voxel', 'fill-box', ['[[0,0,0],[1000,0,0]]']));
  assert.throws(() => calculation('spiral', 'helix-samples', ['2', '3', '2', '1000']));
  assert.throws(() => calculation('spiral', 'arch-samples', ['1', '-2', '2', '3']));
  assert.throws(() => calculation('landmark', 'trilaterate-flat', ['20', '2', '2']));
  assert.throws(() => calculation('landmark', 'bearing-cross', ['[[0,0],[2,2]]', '0', '180']));
});

test('voxel growth, connectivity, duplicates and erosion retain cell semantics', () => {
  const cross = [
    [0, 0, 0],
    [1, 0, 0],
    [-1, 0, 0],
    [0, 1, 0],
    [0, -1, 0],
    [0, 0, 1],
    [0, 0, -1],
  ];
  assert.deepEqual(calculation('voxel', 'erode', [JSON.stringify(cross)]), [[0, 0, 0]]);
  assert.equal(calculation('voxel', 'face-count', ['[[0,0,0],[0,0,0]]']), 6);
  assert.equal(calculation('voxel', 'components', ['[[0,0,0],[1,1,0]]']).length, 2);
  const line = JSON.stringify(Array.from({ length: 1000 }, (_, i) => [i, 0, 0]));
  assert.throws(() => calculation('voxel', 'dilate', [line]));
  assert.throws(() => calculation('voxel', 'union', [line, '[[1001,0,0]]']));
});

test('fractional count rounding and construction dimensions are bounded', () => {
  assert.equal(calculation('roofplan', 'tile-order', ['0', '2', '0.1']), 0);
  assert.throws(() => calculation('tunnel', 'clear-width', ['4', '2']));
  assert.throws(() => calculation('bridgeplan', 'post-count', ['0', '1', '1']));
  assert.throws(() => calculation('roofplan', 'hip-ridge', ['10', '5']));
  assert.throws(() => calculation('district', 'setback-area', ['4', '5', '3']));
  assert.throws(() => calculation('facade', 'net-wall', ['4', '5', '21']));
});

test('rotation, helix and survey calculations use meaningful nonzero angles', () => {
  close(calculation('symmetry', 'rotate-y', ['[[1,2,0]]', '90']), [[0, 2, -1]]);
  close(calculation('symmetry', 'radial-orbit', ['[[1,0,0]]', '4']), [
    [1, 0, 0],
    [0, 0, -1],
    [-1, 0, 0],
    [0, 0, 1],
  ]);
  close(calculation('spiral', 'helix-point', ['2', '3', '0.25']), [0, 0.75, 2]);
  close(calculation('spiral', 'arch-point', ['2', '2', '0.25']), [0, 2.5]);
  close(calculation('landmark', 'bearing-cross', ['[[0,0],[2,0]]', '45', '135']), [1, 1]);
  close(calculation('landmark', 'height-from-angle', ['10', '45', '4']), 14);
  assert.equal(calculation('symmetry', 'x-symmetric', ['[[1,0,0]]', '0', '0']), false);
});

test('hip roofs account for all faces and tunnel passages exclude both endpoints', () => {
  assert.equal(calculation('roofplan', 'hip-surface', ['6', '10', '0']), 60);
  assert.equal(calculation('roofplan', 'hip-surface', ['6', '6', '4']), 60);
  assert.equal(calculation('tunnel', 'cross-passages', ['12', '5', '3', '2', '3']), 24);
  assert.equal(calculation('tunnel', 'cross-passages', ['1', '5', '3', '2', '3']), 0);
  assert.equal(calculation('tunnel', 'cross-passages', ['2', '1', '3', '2', '3']), 0);
});

test('nonzero subnormal vectors normalize without reciprocal overflow', () => {
  assert.deepEqual(calculation('vector', 'normalize', ['[[1e-320,0,0]]']), [[1, 0, 0]]);
});

test('voxel overlap scalar accepts individually bounded sets with larger unions', () => {
  const first = JSON.stringify(Array.from({ length: 1000 }, (_, i) => [i, 0, 0]));
  const second = JSON.stringify(Array.from({ length: 1000 }, (_, i) => [i + 1000, 0, 0]));
  assert.equal(calculation('voxel', 'overlap-fraction', [first, second]), 0);
  assert.equal(calculation('voxel', 'overlap-fraction', [first, first]), 1);
});
