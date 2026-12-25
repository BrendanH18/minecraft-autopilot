import test from 'node:test';
import assert from 'node:assert/strict';
import { runAgent } from '../src/agent.js';
import { createObjective, parseSmeltCriterion } from '../src/objective.js';
import { fakeAdapter, reply } from './agent-fixtures.js';

const player = { uuid: 'test', dimension: 'minecraft:overworld', health: 20, position: { x: 0, y: 64, z: 0 } };
const charcoal = (count) => [{ name: 'minecraft:charcoal', count }];

test('smelt is a planner action with flat-schema fields and the item alias repair', async () => {
  const adapter = fakeAdapter();
  // Small models name the item under `block` and add fields of other actions; both are repaired.
  const decisions = [
    { type: 'smelt', block: 'charcoal', count: 16, x: 1 },
    { type: 'done', reason: 'Done.' },
  ];
  const formats = [];
  const result = await runAgent(adapter, 'Make charcoal', {
    model: 'test',
    log() {},
    allowActions: 'smelt',
    fetchImpl: async (_url, request) => {
      formats.push(JSON.parse(request.body).format.properties.type.enum);
      return reply(decisions.shift());
    },
  });
  assert.equal(result.status, 'model_finished');
  assert.deepEqual(adapter.actions, [{ type: 'smelt', item: 'charcoal', count: 16 }]);
  assert.deepEqual(result.actionCounts, { smelt: 1 });
  assert.deepEqual(formats[0], ['smelt', 'done']);
});

test('smelt criteria parse allowlisted outputs with a count from 1 to 16', () => {
  assert.deepEqual(parseSmeltCriterion('charcoal:4'), { item: 'minecraft:charcoal', count: 4 });
  assert.deepEqual(parseSmeltCriterion('minecraft:baked_potato:16'), { item: 'minecraft:baked_potato', count: 16 });
  const listed =
    /^Use a smeltable item and a count from 1 to 16, for example charcoal:4\. Smeltable: charcoal, stone, smooth_stone, glass, iron_ingot, cooked_beef, cooked_porkchop, cooked_chicken, cooked_mutton, baked_potato\.$/;
  for (const value of ['oak_planks:1', 'charcoal', 'charcoal:0', 'charcoal:17', 'charcoal:x', 'Charcoal:1', ':4'])
    assert.throws(() => parseSmeltCriterion(value), { message: listed }, value);
});

test('the smelt check counts the held gain, stored items with a deposit criterion, and nothing after a player change', () => {
  const state = (inventory, extra) => ({ connected: true, player, inventory, ...extra });
  const objective = createObjective({ smelt: { item: 'charcoal', count: 4 } }, state(charcoal(2)));
  assert.deepEqual(objective.description.smelt, { item: 'minecraft:charcoal', count: 4, initialCount: 2 });
  // Charcoal burned as fuel after it was smelted no longer counts: five held is a gain of three.
  assert.equal(objective.check(state(charcoal(5))).met, false);
  assert.deepEqual(objective.check(state([...charcoal(3), ...charcoal(3)])).checks.smelt, {
    item: 'minecraft:charcoal',
    initialCount: 2,
    currentCount: 6,
    requiredAdditional: 4,
    met: true,
  });
  const elsewhere = state(charcoal(9), { player: { ...player, dimension: 'minecraft:the_nether' } });
  assert.equal(objective.check(elsewhere).checks.smelt.currentCount, null);
  assert.equal(objective.check(elsewhere).met, false);

  // With a deposit criterion for the same item, smelted charcoal the task stored still counts once.
  const chest = (count) => [{ x: 1, y: 64, z: 0, items: charcoal(count) }];
  const stored = createObjective(
    { smelt: { item: 'charcoal', count: 4 }, deposit: { item: 'charcoal', count: 3 } },
    state(charcoal(2), { containers: chest(10) }),
  );
  const check = stored.check(state(charcoal(3), { containers: chest(13) }), { storageRefreshed: true });
  assert.equal(check.met, true);
  assert.deepEqual(check.checks.smelt, {
    item: 'minecraft:charcoal',
    initialCount: 2,
    currentCount: 3,
    requiredAdditional: 4,
    storedAdditional: 3,
    met: true,
  });
  // Moving the two starting charcoal into the chest is not a smelt.
  assert.equal(stored.check(state([], { containers: chest(12) }), { storageRefreshed: true }).checks.smelt.met, false);
});

test('one item is the target of only one gain criterion, and smelt counts are bounded', () => {
  const initial = { connected: true, player, inventory: [], containers: [] };
  assert.throws(
    () => createObjective({ withdraw: { item: 'stone', count: 2 }, smelt: { item: 'stone', count: 2 } }, initial),
    /^Error: The withdraw and smelt criteria both count held minecraft:stone, so neither gain could be verified\. Choose one\.$/,
  );
  // Different items do not conflict, and a deposit of the smelted item is allowed.
  for (const criteria of [
    { withdraw: { item: 'cobblestone', count: 2 }, smelt: { item: 'stone', count: 2 } },
    {
      collect: { block: 'oak_log', count: 2 },
      craft: { item: 'stick', count: 4 },
      smelt: { item: 'charcoal', count: 1 },
    },
    { deposit: { item: 'stone', count: 2 }, smelt: { item: 'stone', count: 2 } },
  ])
    assert.ok(createObjective(criteria, initial));
  assert.throws(() => createObjective({ smelt: { item: 'charcoal', count: 17 } }, initial));
  assert.throws(() => createObjective({ smelt: { item: 'oak_planks', count: 1 } }, initial), /smeltable item/);
  assert.equal(createObjective({}, initial), null);
});
