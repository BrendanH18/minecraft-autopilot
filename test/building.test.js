import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeAction } from '../src/protocol.js';
import {
  BUILD_BLOCKS,
  MAX_BUILD_CELLS,
  buildMessages,
  isBuildable,
  overlapsPlayer,
  planBuild,
  shapeCells,
} from '../src/building.js';

const stack = (name, count) => ({ name: `minecraft:${name}`, count });
const origin = { x: 10, y: 64, z: -3 };
const player = { x: 5.5, y: 64, z: -2.5 };
/** A flat world: solid stone below y 64, air from 64 up, with optional overrides by "x,y,z". */
const world =
  (overrides = {}) =>
  ({ x, y, z }) =>
    overrides[`${x},${y},${z}`] ??
    (y < 64 ? { name: 'minecraft:stone', solid: true } : { name: 'minecraft:air', solid: false });

test('build actions take cells or a shape and always normalize to absolute cells', () => {
  assert.deepEqual(normalizeAction({ type: 'build', block: 'cobblestone', shape: 'pillar', height: 2, ...origin }), {
    type: 'build',
    block: 'minecraft:cobblestone',
    cells: [
      { x: 10, y: 64, z: -3 },
      { x: 10, y: 65, z: -3 },
    ],
  });
  const cells = [{ x: 1, y: 64, z: 1 }];
  assert.deepEqual(normalizeAction({ type: 'build', block: 'minecraft:oak_planks', cells }), {
    type: 'build',
    block: 'minecraft:oak_planks',
    cells,
  });
  // Normalizing twice is a no-op, which the Fabric adapter and the harness both rely on.
  const once = normalizeAction({ type: 'build', block: 'dirt', shape: 'floor', width: 2, depth: 2, ...origin });
  assert.deepEqual(normalizeAction(once), once);
  assert.equal(once.cells.length, 4);
});

test('build actions refuse unsupported blocks, mixed forms, duplicates and oversize shapes', () => {
  const bad = [
    { block: 'sand', cells: [origin] },
    { block: 'chest', cells: [origin] },
    { block: 'cobblestone' },
    { block: 'cobblestone', shape: 'floor', width: 2, depth: 2 },
    { block: 'cobblestone', cells: [origin], shape: 'pillar', height: 1, ...origin },
    { block: 'cobblestone', cells: [origin, origin] },
    { block: 'cobblestone', cells: [{ x: 1.5, y: 64, z: 0 }] },
    { block: 'cobblestone', cells: Array.from({ length: MAX_BUILD_CELLS + 1 }, (_, x) => ({ x, y: 64, z: 0 })) },
    { block: 'cobblestone', shape: 'floor', width: 9, depth: 8, ...origin },
    { block: 'cobblestone', shape: 'box', width: 1, depth: 4, height: 1, ...origin },
    { block: 'cobblestone', shape: 'wall', width: 3, height: 2, axis: 'y', ...origin },
    { block: 'cobblestone', shape: 'pillar', height: 4, x: 0, y: 318, z: 0 },
    { block: 'cobblestone', shape: 'wall', width: 3, height: 1, x: 29_999_983, y: 64, z: 0 },
  ];
  for (const action of bad) assert.throws(() => normalizeAction({ type: 'build', ...action }), undefined, action);
  assert.throws(() => normalizeAction({ type: 'build', block: 'sand', cells: [origin] }), /not a supported building/);
});

test('inspect_blocks lists 1 to 64 integer positions', () => {
  assert.deepEqual(normalizeAction({ type: 'inspect_blocks', cells: [origin] }), {
    type: 'inspect_blocks',
    cells: [origin],
  });
  assert.throws(() => normalizeAction({ type: 'inspect_blocks', cells: [] }));
});

test('the allowlist has no gravity blocks and accepts names with or without the namespace', () => {
  for (const name of ['sand', 'red_sand', 'gravel', 'chest', 'furnace']) assert.equal(isBuildable(name), false);
  for (const name of ['cobblestone', 'minecraft:oak_log', 'spruce_planks', 'glass'])
    assert.equal(isBuildable(name), true);
  assert.equal(new Set(BUILD_BLOCKS).size, BUILD_BLOCKS.length);
});

test('shapes grow from their lowest corner', () => {
  assert.equal(shapeCells({ shape: 'floor', width: 3, depth: 2 }, origin).length, 6);
  assert.deepEqual(shapeCells({ shape: 'wall', width: 2, height: 1, axis: 'z' }, origin), [
    origin,
    { x: 10, y: 64, z: -2 },
  ]);
  const box = shapeCells({ shape: 'box', width: 3, depth: 3, height: 2 }, origin);
  assert.equal(box.length, 16);
  assert.ok(!box.some((cell) => cell.x === 11 && cell.z === -2), 'a box is hollow');
});

test('planBuild orders cells bottom-up, each against a solid block or an earlier cell', () => {
  const cells = shapeCells({ shape: 'wall', width: 2, height: 2 }, origin);
  const plan = planBuild(
    { block: 'minecraft:cobblestone', cells, inventory: [stack('cobblestone', 4)], position: player },
    world(),
  );
  assert.equal(plan.ok, true);
  assert.deepEqual(
    plan.order.map(({ x, y, z, against }) => [x, y, z, against.y]),
    [
      [10, 64, -3, 63],
      [11, 64, -3, 63],
      [10, 65, -3, 64],
      [11, 65, -3, 64],
    ],
  );
});

test('planBuild bridges sideways from support when a cell has nothing below it', () => {
  // A one-wide bridge at y 70 starting from a pillar of stone at x 10.
  const pillar = { '10,70,-3': { name: 'minecraft:stone', solid: true } };
  const cells = [
    { x: 12, y: 70, z: -3 },
    { x: 11, y: 70, z: -3 },
  ];
  const plan = planBuild(
    { block: 'minecraft:dirt', cells, inventory: [stack('dirt', 2)], position: { x: 11.5, y: 66, z: -2.5 } },
    world(pillar),
  );
  assert.equal(plan.ok, true);
  assert.deepEqual(
    plan.order.map(({ x, against }) => [x, against.x]),
    [
      [11, 10],
      [12, 11],
    ],
  );
});

test('planBuild refuses before anything moves, in a fixed order', () => {
  const cells = [origin, { x: 10, y: 65, z: -3 }];
  const base = { block: 'minecraft:cobblestone', cells, inventory: [stack('cobblestone', 2)], position: player };
  assert.equal(
    planBuild({ ...base, inventory: [stack('cobblestone', 1)] }, world()).message,
    'Building needs 2 cobblestone; 1 held.',
  );
  assert.equal(planBuild({ ...base, position: { x: 40, y: 64, z: 0 } }, world()).message, buildMessages.tooFar(origin));
  assert.equal(planBuild(base, () => null).message, 'The cell at 10 64 -3 is not loaded.');
  assert.equal(
    planBuild(base, world({ '10,65,-3': { name: 'minecraft:water', solid: false } })).message,
    'The cell at 10 65 -3 holds water; a build fills only empty cells.',
  );
  const floating = [{ x: 10, y: 70, z: -3 }];
  assert.equal(
    planBuild({ ...base, cells: floating }, world()).message,
    'Nothing to place the block at 10 70 -3 against.',
  );
  // Grass and other non-solid blocks are not something a placement can click.
  assert.equal(
    planBuild({ ...base, cells: [origin] }, world({ '10,63,-3': { name: 'minecraft:short_grass', solid: false } }))
      .message,
    'Nothing to place the block at 10 64 -3 against.',
  );
});

test('interrupted builds say how many blocks were placed and name at most four cells left', () => {
  const remaining = shapeCells({ shape: 'pillar', height: 6 }, origin);
  assert.equal(
    buildMessages.interrupted({ placed: 3, count: 9, block: 'minecraft:cobblestone', remaining }),
    'Placed 3 of 9 cobblestone. 6 cells left: 10 64 -3, 10 65 -3, 10 66 -3, 10 67 -3 and 2 more.',
  );
  assert.equal(
    buildMessages.interrupted({ placed: 1, count: 2, block: 'minecraft:dirt', remaining: [origin] }),
    'Placed 1 of 2 dirt. 1 cell left: 10 64 -3.',
  );
  assert.equal(
    buildMessages.interrupted({ placed: 2, count: 2, block: 'minecraft:dirt', remaining: [] }),
    'Placed 2 of 2 dirt.',
  );
});

test('inspect_blocks counts cells in the singular and plural', () => {
  assert.equal(buildMessages.inspected(1), 'Inspected 1 cell.');
  assert.equal(buildMessages.inspected(3), 'Inspected 3 cells.');
});

test('overlapsPlayer covers the cells of the feet and head, not the neighbours', () => {
  const at = { x: 0.5, y: 64, z: 0.5 };
  assert.equal(overlapsPlayer({ x: 0, y: 64, z: 0 }, at), true);
  assert.equal(overlapsPlayer({ x: 0, y: 65, z: 0 }, at), true);
  assert.equal(overlapsPlayer({ x: 0, y: 66, z: 0 }, at), false);
  assert.equal(overlapsPlayer({ x: 1, y: 64, z: 0 }, at), false);
  // Standing on a block edge puts the hitbox in two cells.
  assert.equal(overlapsPlayer({ x: 1, y: 64, z: 0 }, { x: 0.9, y: 64, z: 0.5 }), true);
});
