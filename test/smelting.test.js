import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeAction } from '../src/protocol.js';
import {
  FUELS,
  MAX_SMELT_COUNT,
  SMELTABLE_ITEMS,
  SMELTS,
  fuelFor,
  planSmelt,
  smeltMessages,
  smeltRoom,
} from '../src/smelting.js';

const stack = (name, count) => ({ name: `minecraft:${name}`, count });
const charcoal = SMELTS['minecraft:charcoal'];
const stone = SMELTS['minecraft:stone'];
const at = { x: 10, y: 64, z: -3 };

test('smelt actions name an allowlisted output and 1 to 16 items', () => {
  assert.deepEqual(normalizeAction({ type: 'smelt', item: 'charcoal', count: 16 }), {
    type: 'smelt',
    item: 'minecraft:charcoal',
    count: 16,
  });
  assert.equal(normalizeAction({ type: 'smelt', item: 'minecraft:stone', count: 1 }).item, 'minecraft:stone');
  for (const count of [0, MAX_SMELT_COUNT + 1, 1.5, undefined])
    assert.throws(() => normalizeAction({ type: 'smelt', item: 'stone', count }));
  for (const item of ['cobblestone', 'gold_ingot', 'Stone', 'minecraft:'])
    assert.throws(() => normalizeAction({ type: 'smelt', item, count: 1 }), undefined, item);
  assert.throws(() => normalizeAction({ type: 'smelt', item: 'stone', count: 1, fuel: 'coal' }));
});

test('every smeltable output has inputs, and the names match the allowlist', () => {
  assert.deepEqual(
    Object.keys(SMELTS),
    SMELTABLE_ITEMS.map((name) => `minecraft:${name}`),
  );
  for (const recipe of Object.values(SMELTS)) {
    assert.ok(recipe.inputs.length > 0, recipe.output);
    assert.ok(!recipe.inputs.includes(recipe.output), recipe.output);
  }
  assert.equal(charcoal.inputs.length, 8);
});

test('fuel counts round up to whole items', () => {
  assert.deepEqual(
    [1, 8, 9, 16].map((count) => fuelFor(count, 1600)),
    [1, 1, 2, 2],
  );
  assert.deepEqual(
    [1, 2, 3, 8, 16].map((count) => fuelFor(count, 300)),
    [1, 2, 2, 6, 11],
  );
});

test('a plan takes the first input held in full and the fuel that wastes the least burn time', () => {
  // Eight items use exactly one coal; six planks would waste 200 ticks.
  assert.deepEqual(planSmelt(stone, 8, [stack('cobblestone', 8), stack('oak_planks', 64), stack('coal', 1)]), {
    ok: true,
    input: stack('cobblestone', 8),
    fuel: stack('coal', 1),
  });
  // Three items use exactly two planks; a coal would waste most of its burn time.
  assert.deepEqual(planSmelt(stone, 3, [stack('cobblestone', 3), stack('coal', 1), stack('birch_planks', 2)]).fuel, {
    name: 'minecraft:birch_planks',
    count: 2,
  });
  // A furnace does not burn Nether planks, though they craft like any other.
  assert.equal(
    planSmelt(stone, 1, [stack('cobblestone', 1), stack('warped_planks', 4), stack('coal', 1)]).fuel.name,
    'minecraft:coal',
  );
  assert.match(planSmelt(stone, 1, [stack('cobblestone', 1), stack('crimson_planks', 4)]).message, /^Missing fuel/);
  // Equal waste: coal is listed before charcoal, and planks before logs.
  assert.equal(
    planSmelt(stone, 8, [stack('cobblestone', 8), stack('charcoal', 1), stack('coal', 1)]).fuel.name,
    'minecraft:coal',
  );
  assert.equal(
    planSmelt(stone, 3, [stack('cobblestone', 3), stack('oak_log', 2), stack('oak_planks', 2)]).fuel.name,
    'minecraft:oak_planks',
  );
  // Stacks of one type add up, and the first listed input held in full wins.
  const plan = planSmelt(charcoal, 4, [
    stack('birch_log', 3),
    stack('spruce_log', 4),
    stack('birch_log', 1),
    stack('coal', 1),
  ]);
  assert.deepEqual(plan.input, stack('birch_log', 4));
});

test('fuel never comes out of the items chosen as input', () => {
  // Four logs smelt and three more burn: seven of one type are enough, six are not.
  assert.deepEqual(planSmelt(charcoal, 4, [stack('oak_log', 7)]), {
    ok: true,
    input: stack('oak_log', 4),
    fuel: stack('oak_log', 3),
  });
  assert.equal(
    planSmelt(charcoal, 4, [stack('oak_log', 6)]).message,
    'Missing fuel for 4 charcoal: need 1 coal or charcoal, or 3 planks or logs of one type beyond the input.',
  );
  // Another log type can burn instead.
  assert.deepEqual(planSmelt(charcoal, 4, [stack('oak_log', 4), stack('birch_log', 3)]).fuel, stack('birch_log', 3));
});

test('a plan that cannot run says what is missing', () => {
  assert.equal(
    planSmelt(stone, 8, [stack('cobblestone', 5)]).message,
    'Missing input for 8 stone: 3 more cobblestone.',
  );
  assert.equal(planSmelt(stone, 8, []).message, 'Missing input for 8 stone: 8 more cobblestone.');
  // The furnace's input slot holds one type, so the shortfall names the type held most.
  assert.equal(
    planSmelt(charcoal, 8, [stack('oak_log', 5), stack('birch_log', 6), stack('coal', 1)]).message,
    'Missing input for 8 charcoal: 2 more birch_log. One smelt uses a single input type.',
  );
  assert.match(
    planSmelt(charcoal, 2, [stack('coal', 1)]).message,
    /^Missing input for 2 charcoal: 2 more of oak_log\/birch_log\/.*mangrove_log\. One smelt uses a single input type\.$/,
  );
  assert.equal(
    planSmelt(stone, 16, [stack('cobblestone', 16), stack('coal', 1), stack('oak_planks', 10)]).message,
    'Missing fuel for 16 stone: need 2 coal or charcoal, or 11 planks or logs of one type beyond the input.',
  );
  assert.equal(planSmelt(stone, 16, [stack('cobblestone', 16)]).ok, false);
});

test('every listed fuel is an item ID with a positive burn time', () => {
  for (const { items, ticks } of FUELS) {
    assert.ok(ticks > 0);
    for (const item of items) assert.match(item, /^minecraft:[a-z_]+$/);
  }
});

test('output room counts only slots the plan certainly frees', () => {
  const filler = Array.from({ length: 34 }, () => stack('dirt', 64));
  const plan = { input: stack('cobblestone', 8), fuel: stack('coal', 1) };
  // 36 slots used; the input and fuel stacks are used up entirely, so both slots free.
  assert.equal(smeltRoom(plan, 'minecraft:stone', [...filler, stack('cobblestone', 8), stack('coal', 1)]), 128);
  // Larger stacks keep their slots.
  assert.equal(smeltRoom(plan, 'minecraft:stone', [...filler, stack('cobblestone', 9), stack('coal', 2)]), 0);
  // A partial stack of the output has room.
  assert.equal(
    smeltRoom(plan, 'minecraft:stone', [
      ...filler.slice(1),
      stack('stone', 60),
      stack('cobblestone', 9),
      stack('coal', 2),
    ]),
    4,
  );
  // Charcoal burned to make charcoal leaves that much room in its own stacks.
  const own = { input: stack('oak_log', 8), fuel: stack('charcoal', 1) };
  assert.equal(smeltRoom(own, 'minecraft:charcoal', [...filler, stack('charcoal', 57), stack('oak_log', 64)]), 8);
  assert.equal(smeltRoom(own, 'minecraft:charcoal', [...filler, stack('charcoal', 1), stack('oak_log', 64)]), 64);
  // Input and fuel of one type free their slots only when together they use every item held.
  const logs = { input: stack('oak_log', 4), fuel: stack('oak_log', 3) };
  assert.equal(smeltRoom(logs, 'minecraft:charcoal', [...filler, stack('oak_log', 4), stack('oak_log', 3)]), 128);
  assert.equal(smeltRoom(logs, 'minecraft:charcoal', [...filler, stack('oak_log', 4), stack('oak_log', 4)]), 0);
  assert.equal(smeltRoom(plan, 'minecraft:stone', []), 36 * 64);
});

test('smelt job messages share one wording', () => {
  assert.equal(
    smeltMessages.noFurnace('minecraft:stone'),
    'Smelting stone needs a furnace; none is within 16 blocks and none is held.',
  );
  assert.equal(smeltMessages.placed(at), 'Placed a furnace at 10 64 -3. ');
  assert.equal(
    smeltMessages.inUse(at, [stack('cobblestone', 3), stack('coal', 1), stack('stone', 64)]),
    'The furnace at 10 64 -3 is in use (3 cobblestone, 1 coal, 64 stone). Empty it first.',
  );
  assert.equal(smeltMessages.done(8, 'minecraft:stone', at), 'Smelted 8 stone in the furnace at 10 64 -3.');
  assert.equal(
    smeltMessages.done(8, 'minecraft:stone', at, true),
    'Smelted 8 stone in the furnace at 10 64 -3. Unburned fuel stays in the furnace.',
  );
  assert.equal(
    smeltMessages.stalled(at, 2, 8, 'minecraft:stone') + smeltMessages.keeps(at, 6),
    'The furnace at 10 64 -3 stopped smelting; smelted 2 of 8 stone. The furnace at 10 64 -3 still holds the other 6, smelted or not, and any unburned fuel.',
  );
  assert.equal(smeltMessages.inventoryFull(0, 4, 'minecraft:glass'), 'Inventory full; smelted 0 of 4 glass.');
});

test('an interrupted smelt reports only what it had done', () => {
  const job = { count: 8, item: 'minecraft:charcoal', at };
  assert.equal(smeltMessages.interrupted(job), '');
  assert.equal(smeltMessages.interrupted({ ...job, placed: at }), 'Placed a furnace at 10 64 -3.');
  assert.equal(
    smeltMessages.interrupted({ ...job, placed: at, loaded: true, taken: 3 }),
    'Placed a furnace at 10 64 -3. Smelted 3 of 8 charcoal. The furnace at 10 64 -3 still holds the other 5, smelted or not, and any unburned fuel.',
  );
  assert.equal(
    smeltMessages.interrupted({ ...job, loaded: true, taken: 8 }),
    'Smelted 8 of 8 charcoal. The furnace at 10 64 -3 may still hold unburned fuel.',
  );
});
