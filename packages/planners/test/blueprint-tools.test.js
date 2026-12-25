import test from 'node:test';
import assert from 'node:assert/strict';
import { BLUEPRINT_COMMANDS, blueprintCalculation as calc } from '../src/blueprint-tools.js';

test('blueprint rejects missing, malformed, fractional, negative, and unbounded count inputs', () => {
  for (const [signature] of BLUEPRINT_COMMANDS) {
    const [name, ...params] = signature.split(' ');
    const rest = params.slice(1).fill('1');
    assert.doesNotThrow(() => calc(name, ['1', ...rest]), name);
    assert.throws(() => calc(name), undefined, name);
    for (const value of ['', '-1', 'Infinity', 'NaN', '1.5', '1000001', '1e3'])
      assert.throws(() => calc(name, [value, ...rest]), undefined, `${name} ${value}`);
  }
  assert.throws(() => calc('unknown'), /Unknown/);
  assert.throws(() => calc('wall-opening', ['4', '3', '2', '2', '3']), /fit/);
  assert.throws(() => calc('wall-opening', ['10', '3', '2', '4', '1']), /fit/);
  assert.throws(() => calc('floor', ['1000000', '1000000', '1000000']), /safe integer/);
  assert.throws(() => calc('pyramid', ['1000000', '1000000']), /safe integer/);
  assert.throws(() => calc('room', ['1000000', '1000000', '1000000', '1000000']), /safe integer/);
  assert.throws(() => calc('solid-stairs', ['1000000', '1000000', '1000000', '1000000']), /safe integer/);
  assert.throws(() => calc('spaced-posts', ['1001', '1', '1']), /1000/);
  assert.throws(() => calc('grid-pillars', ['1', '1001', '1', '1', '1']), /1000/);
  assert.throws(() => calc('layer-plan', ['1', '1', '1001']), /1000/);
  assert.throws(() => calc('material-split', ['10', '1001']), /1000/);
  assert.throws(() => calc('material-stacks', ['10', '65']), /64/);
  for (const value of ['-1', 'Infinity', '1001', '']) assert.throws(() => calc('material-waste', ['10', value]));
  for (const value of ['0', '-1', 'Infinity', '1000001', '']) assert.throws(() => calc('build-time', ['10', value]));
});
test('thin structures count shared cells once and clamp nonexistent interiors', () => {
  for (const name of ['floor-border', 'perimeter-walls', 'closed-shell', 'open-box', 'cuboid-frame']) {
    const args =
      name === 'floor-border' ? ['1', '1', '4'] : name === 'cuboid-frame' ? ['1', '1', '1'] : ['1', '1', '1', '4'];
    assert.equal(calc(name, args).blocks, 1, name);
  }
  assert.equal(calc('cuboid-frame', ['1', '4', '4']).blocks, 12);
  assert.equal(calc('cuboid-frame', ['2', '4', '4']).blocks, 24);
  assert.equal(calc('closed-shell', ['5', '4', '3', '2']).blocks, 60);
  assert.equal(calc('open-box', ['5', '4', '3', '3']).blocks, 60);
  assert.deepEqual(calc('spaced-posts', ['1', '4', '2']).offsets, [0]);
  assert.equal(calc('grid-pillars', ['1', '1', '4', '4', '3']).blocks, 3);
  assert.equal(calc('wall-opening', ['4', '3', '2', '3', '2']).blocks, 0);
});
test('patterns and layer counts agree with explicitly enumerated small integer cells', () => {
  for (let width = 1; width <= 8; width++)
    for (let depth = 1; depth <= 8; depth++) {
      const values = [String(width), String(depth)];
      let first = 0;
      for (let x = 0; x < width; x++) for (let z = 0; z < depth; z++) if ((x + z) % 2 === 0) first++;
      assert.equal(calc('checkerboard', values).firstColor, first);
      let expectedPyramid = 0,
        expectedGable = 0;
      for (let w = width, d = depth; w > 0 && d > 0; w -= 2, d -= 2) expectedPyramid += w * d;
      for (let w = width; w > 0; w -= 2) expectedGable += w * depth;
      assert.equal(calc('pyramid', values).blocks, expectedPyramid);
      assert.equal(calc('gable-fill', values).blocks, expectedGable);
      for (let stripe = 1; stripe <= 4; stripe++) {
        let columns = 0;
        for (let x = 0; x < width; x++) if (Math.floor(x / stripe) % 2 === 0) columns++;
        const result = calc('stripes', [...values, String(stripe)]);
        assert.equal(result.firstColor, columns * depth);
        assert.equal(result.firstColor + result.secondColor, width * depth);
      }
    }
});
test('zero materials preserve empty budgets without requesting a batch or stack', () => {
  assert.equal(calc('material-stacks', ['0', '64']).occupiedStacks, 0);
  assert.equal(calc('batch-output', ['0', '4', '3']).batches, 0);
  assert.equal(calc('material-waste', ['0', '20']).total, 0);
  assert.equal(calc('material-waste', ['10', '0']).total, 10);
  assert.equal(
    calc('material-split', ['0', '3']).allocations.reduce((n, a) => n + a.blocks, 0),
    0,
  );
  assert.equal(calc('build-time', ['0', '1']).minutes, 0);
  assert.equal(calc('batch-output', ['8', '4', '3']).surplus, 0);
});
test('decimal waste allowances round the decimal quantity without floating-point drift', () => {
  assert.equal(calc('material-waste', ['1250', '0.56']).allowance, 7);
  assert.equal(calc('material-waste', ['1250', '0.56000001']).allowance, 8);
  assert.equal(calc('material-waste', ['1', '5e-324']).allowance, 1);
  assert.equal(calc('material-waste', ['0', '5e-324']).allowance, 0);
});
