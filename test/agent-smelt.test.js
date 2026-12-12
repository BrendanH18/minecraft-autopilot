import test from 'node:test';
import assert from 'node:assert/strict';
import { runAgent, decisionJsonSchema, parseAllowedActions, plannerActions } from '../src/agent.js';
import { createObjective, parseSmeltCriterion } from '../src/objective.js';

const reply = (decision) =>
  new Response(JSON.stringify({ message: { content: JSON.stringify(decision) } }), { status: 200 });
const player = { uuid: 'test', dimension: 'minecraft:overworld', health: 20, position: { x: 0, y: 64, z: 0 } };
const charcoal = (count) => [{ name: 'minecraft:charcoal', count }];

// A backend whose smelt adds the requested output, as a completed job leaves the inventory.
function smeltAdapter(inventory = []) {
  return {
    state: { connected: true, mode: 'manual', backend: 'mineflayer', player, inventory, containers: [] },
    actions: [],
    releases: 0,
    async observe() {
      return structuredClone(this.state);
    },
    async acquire() {
      this.state.mode = 'agent';
    },
    async release() {
      this.releases++;
      this.state.mode = 'manual';
    },
    async execute(action) {
      this.actions.push(action);
      if (action.type === 'smelt') {
        const name = `minecraft:${action.item.replace('minecraft:', '')}`;
        const stack = this.state.inventory.find((item) => item.name === name);
        if (stack) stack.count += action.count;
        else this.state.inventory.push({ name, count: action.count });
      }
      return { status: 'completed', message: `${action.type} completed.` };
    },
  };
}

test('smelt is a planner action with flat-schema fields and the item alias repair', async () => {
  assert.ok(decisionJsonSchema.properties.type.enum.includes('smelt'));
  assert.ok(plannerActions.includes('smelt'));
  assert.deepEqual(parseAllowedActions('craft, smelt'), ['craft', 'smelt']);
  const adapter = smeltAdapter();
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

test('smelt decisions outside the allowlist or the count range are invalid and never executed', async () => {
  for (const decision of [
    { type: 'smelt', item: 'diamond', count: 1 },
    { type: 'smelt', item: 'oak_planks', count: 1 },
    { type: 'smelt', item: 'charcoal', count: 17 },
    { type: 'smelt', item: 'charcoal', count: 0 },
    { type: 'smelt', item: 'charcoal' },
  ]) {
    const adapter = smeltAdapter();
    await assert.rejects(
      runAgent(adapter, 'Smelt', { model: 'test', log() {}, fetchImpl: async () => reply(decision) }),
      /invalid action/,
      JSON.stringify(decision),
    );
    assert.deepEqual(adapter.actions, []);
    assert.equal(adapter.releases, 1);
  }
});

test('the system prompt lists smelt, its allowlist, and its furnace rules', async () => {
  const result = await runAgent(smeltAdapter(charcoal(2)), 'Smelt charcoal', {
    model: 'test',
    dryRun: true,
    showPrompt: true,
    criteria: { smelt: { item: 'charcoal', count: 4 } },
  });
  const prompt = result.systemPrompt;
  assert.match(prompt, /craft\(item,count\), smelt\(item,count\), wait\(seconds\)/);
  const line = prompt.split('\n').find((text) => text.startsWith('smelt makes'));
  assert.equal(
    line,
    'smelt makes count (1 to 16) of: charcoal, stone, smooth_stone, glass, iron_ingot, cooked_beef, cooked_porkchop, cooked_chicken, cooked_mutton, baked_potato, about 10 seconds each. It uses one input type and one fuel type (coal, charcoal, planks, or logs) from the inventory, in a furnace within 16 blocks; a held one is placed automatically. An interrupted or failed smelt leaves its items in the furnace, which must be emptied by hand before smelting there again.',
  );
  assert.match(prompt, /Collect, withdraw, craft, and smelt criteria count the final held increase/);
  assert.deepEqual(result.criteria.smelt, { item: 'minecraft:charcoal', count: 4, initialCount: 2 });
  assert.equal(result.progress.checks.smelt.met, false);
});

test('a smelt criterion is verified from held items, not the model claim', async () => {
  const adapter = smeltAdapter(charcoal(2));
  const decisions = [
    { type: 'done', reason: 'The charcoal is smelted.' },
    { type: 'smelt', item: 'charcoal', count: 3 },
    { type: 'done', reason: 'Three more.' },
    { type: 'smelt', item: 'charcoal', count: 1 },
    { type: 'done', reason: 'Four more.' },
  ];
  const result = await runAgent(adapter, 'Smelt four charcoal', {
    model: 'test',
    log() {},
    criteria: { smelt: { item: 'charcoal', count: 4 } },
    fetchImpl: async () => reply(decisions.shift()),
  });
  assert.equal(result.status, 'criteria_met');
  assert.equal(result.steps, 5);
  assert.deepEqual(result.verification.checks.smelt, {
    item: 'minecraft:charcoal',
    initialCount: 2,
    currentCount: 6,
    requiredAdditional: 4,
    met: true,
  });
});

test('a smelt criterion item comes only from smelt, and smelt cannot supply another criterion', async () => {
  const cases = [
    [
      { smelt: { item: 'charcoal', count: 2 } },
      { type: 'withdraw', item: 'charcoal', count: 2 },
      /^The smelt criterion counts held minecraft:charcoal, so withdraw of it is refused; use smelt\.$/,
    ],
    [
      { withdraw: { item: 'stone', count: 2 } },
      { type: 'smelt', item: 'minecraft:stone', count: 2 },
      /^The withdraw criterion counts held minecraft:stone, so smelt of it is refused; use withdraw\.$/,
    ],
  ];
  for (const [criteria, decision, reason] of cases) {
    const adapter = smeltAdapter();
    const decisions = [decision, { type: 'done', reason: 'Stopping.' }];
    const inputs = [];
    await runAgent(adapter, 'Task', {
      model: 'test',
      log() {},
      criteria,
      maxSteps: 2,
      fetchImpl: async (_url, request) => {
        inputs.push(JSON.parse(JSON.parse(request.body).messages[1].content));
        return reply(decisions.shift());
      },
    });
    assert.deepEqual(adapter.actions, [], JSON.stringify(decision));
    assert.match(inputs[1].history[0].rejected, reason);
  }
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
