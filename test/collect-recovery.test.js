import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import {
  CollectRecoveryError,
  collectWithRecovery,
  isInventoryFull,
  isToolLoss,
  MAX_STORE_TRIPS,
  recoveryOptions,
  recoverySummary,
  replacementCraftPlan,
} from '../src/collect-recovery.js';
import { runAgent } from '../src/agent.js';
import { projectRoot } from '../src/config.js';
import { DemoDriver } from '../src/demo-driver.js';
import { Harness } from '../src/harness.js';
import { startBridge } from '../src/bridge-server.js';
import { previewCraft } from '../src/recipes.js';
import { testDirectory } from './helpers.js';

const LOG = 'minecraft:oak_log';
const COBBLE = 'minecraft:cobblestone';
const WOODEN = 'minecraft:wooden_pickaxe';
const STONE = 'minecraft:stone_pickaxe';
const FULL = (got, of, item = 'oak_log') =>
  `Inventory full; collected ${got} of ${of} ${item}. Inventory: 64/70. Returned to the starting point.`;
const LOSS = 'Collection stopped because no pickaxe remains. Inventory: 2/5. Returned to the starting point.';
const CHEST = { name: 'minecraft:chest', x: 3, y: 64, z: 0 };

const held = (state, name) => state.inventory.filter((item) => item.name === name).reduce((n, s) => n + s.count, 0);
function add(state, name, count) {
  const stack = state.inventory.find((item) => item.name === name);
  if (stack) stack.count += count;
  else state.inventory.push({ name, count });
  state.inventory = state.inventory.filter((item) => item.count > 0);
}
const fail = (message, extra = {}) => Object.assign(new Error(message), extra);

/** A controlled adapter whose actions run scripted behaviours against an observable state. */
function fakeAdapter({ inventory = [], containers = [], behaviors = {} } = {}) {
  const state = {
    connected: true,
    mode: 'agent',
    backend: 'mineflayer',
    player: { uuid: 'test', dimension: 'minecraft:overworld', health: 20, position: { x: 0, y: 64, z: 0 } },
    inventory: structuredClone(inventory),
    containers: structuredClone(containers),
  };
  const adapter = {
    state,
    calls: [],
    leaseId: 'lease',
    leaseError: null,
    acquired: 0,
    async acquire() {
      this.acquired++;
      if (state.mode !== 'agent') state.mode = 'agent';
    },
    async release() {
      state.mode = 'manual';
    },
    async observe() {
      return structuredClone(state);
    },
    async execute(action, { signal } = {}) {
      signal?.throwIfAborted();
      if (state.mode !== 'agent') throw new Error('Control was returned to the player.');
      this.calls.push(action);
      const index = this.calls.filter((call) => call.type === action.type).length - 1;
      const behavior = behaviors[action.type];
      if (!behavior) throw new Error(`Unexpected ${action.type}.`);
      const result = await behavior(action, state, index);
      return { status: 'completed', message: `${action.type} done.`, ...result };
    },
  };
  return adapter;
}

// Deposits every held log into the chest and reports it like the bridge does.
const depositAll = (action, state) => {
  const count = held(state, action.item);
  const before = structuredClone(state.containers[0]?.items ?? []);
  add(state, action.item, -count);
  return { message: `Deposited ${count} oak_log.`, container: { ...CHEST, before } };
};
// Crafts with the shared dry-run preview, consuming and producing like the backends.
const craftLikeBackend = (action, state) => {
  const preview = previewCraft(action.item, action.count, state.inventory);
  if (preview.missingIngredients.length) throw new Error(`Missing ingredients for ${action.item}.`);
  for (const { name, count } of preview.ingredientsFromInventory) add(state, name, -count);
  add(state, action.item, preview.plannedOutput);
  return { message: `Crafted ${preview.plannedOutput} ${action.item}.` };
};
const types = (adapter) => adapter.calls.map((call) => call.type);

test('message classifiers and option normalization', () => {
  assert.ok(isInventoryFull(FULL(6, 8)));
  assert.ok(!isInventoryFull('Inventory full; withdrew 4 of 8 oak_log.'));
  assert.ok(isToolLoss(LOSS));
  assert.ok(!isToolLoss('A suitable harvesting tool is required to collect cobblestone; cobblestone needs a pickaxe.'));
  assert.equal(recoveryOptions(), null);
  assert.equal(recoveryOptions({ storeWhenFull: false, replaceTool: false }), null);
  assert.deepEqual(recoveryOptions({ replaceTool: true }), { storeWhenFull: false, replaceTool: true });
  assert.throws(() => recoveryOptions({ storeWhenFull: 'yes' }), /booleans/);
  assert.throws(() => recoveryOptions({ ensurePickaxe: 'yes' }), /booleans/);
});

test('store-when-full stores every held stack of the item, then collects the remainder', async () => {
  const logs = [];
  const adapter = fakeAdapter({
    inventory: [{ name: LOG, count: 58 }],
    containers: [{ ...CHEST, items: [] }],
    behaviors: {
      collect(action, state, index) {
        if (index === 0) {
          assert.equal(action.count, 16);
          add(state, LOG, 6);
          throw fail(FULL(6, 16));
        }
        assert.equal(action.count, 10);
        add(state, LOG, 10);
        return { message: 'Collected requested items.' };
      },
      deposit(action, state) {
        assert.deepEqual(action, { type: 'deposit', item: LOG });
        return depositAll(action, state);
      },
    },
  });
  const report = await collectWithRecovery(
    adapter,
    { type: 'collect', block: 'oak_log', count: 16 },
    { storeWhenFull: true, log: (line) => logs.push(line) },
  );
  assert.deepEqual(types(adapter), ['collect', 'deposit', 'collect']);
  assert.equal(report.status, 'completed');
  assert.equal(report.collected, 16);
  assert.equal(report.stored, 64);
  assert.equal(report.storeTrips, 1);
  assert.deepEqual(report.containers, [{ ...CHEST, before: [] }]);
  assert.deepEqual(report.stores, [{ count: 64, container: { ...CHEST, before: [] } }]);
  assert.equal(report.replacement, null);
  assert.match(report.message, /^Collected 16 oak_log; stored 64 oak_log in 1 trip to chest at 3 64 0\.$/);
  assert.ok(logs.some((line) => /storing 64 oak_log \(trip 1 of 3\)/.test(line)));
  assert.ok(logs.includes('Collecting the remaining 10 oak_log.'));
  assert.equal(held(adapter.state, LOG), 10);
  assert.deepEqual(recoverySummary(report).containers, [CHEST]);
});

test(`store-when-full stops after ${MAX_STORE_TRIPS} trips with the progress so far`, async () => {
  const adapter = fakeAdapter({
    inventory: [{ name: LOG, count: 62 }],
    behaviors: {
      collect(action, state) {
        add(state, LOG, 2);
        throw fail(FULL(2, action.count));
      },
      deposit: depositAll,
    },
  });
  await assert.rejects(
    collectWithRecovery(adapter, { type: 'collect', block: 'oak_log', count: 16 }, { storeWhenFull: true }),
    (error) => {
      assert.ok(error instanceof CollectRecoveryError);
      assert.match(error.message, /^Inventory full; collected 2 of 10 oak_log\./);
      assert.match(error.message, /The inventory filled again after 3 store trips\./);
      assert.match(
        error.message,
        /Progress: collected 8 of 16 oak_log; stored 68 oak_log in 3 trips \(chest at 3 64 0\)\.$/,
      );
      assert.equal(error.recovery.stores.length, 3);
      return true;
    },
  );
  assert.deepEqual(types(adapter), ['collect', 'deposit', 'collect', 'deposit', 'collect', 'deposit', 'collect']);
});

test('store-when-full fails cleanly without storage, with full storage, or when nothing moves', async () => {
  const collectSix = (_action, state, index) => {
    if (index > 0) throw new Error('collect must not run again');
    add(state, LOG, 6);
    throw fail(FULL(6, 16));
  };
  const run = (deposit, inventory = [{ name: LOG, count: 58 }]) => {
    const adapter = fakeAdapter({ inventory, behaviors: { collect: collectSix, deposit } });
    return {
      adapter,
      result: collectWithRecovery(adapter, { type: 'collect', block: 'oak_log', count: 16 }, { storeWhenFull: true }),
    };
  };
  const none = run(() => {
    throw new Error('No chest or barrel within 16 blocks. Move near storage first.');
  });
  await assert.rejects(none.result, (error) => {
    assert.match(
      error.message,
      /^Inventory full; collected 6 of 16 oak_log\..* Could not store oak_log: No chest or barrel within 16 blocks\. Move near storage first\. Progress: collected 6 of 16 oak_log; stored 0 oak_log in 1 trip \(no container\)\.$/,
    );
    return true;
  });
  assert.deepEqual(types(none.adapter), ['collect', 'deposit']);

  const full = run(() => {
    throw fail('The chest at 3 64 0 is full; deposited 0 of 64 oak_log.', { container: { ...CHEST, before: [] } });
  });
  await assert.rejects(full.result, (error) => {
    assert.match(error.message, /Could not store oak_log: The chest at 3 64 0 is full; deposited 0 of 64 oak_log\./);
    assert.deepEqual(error.container, { ...CHEST, before: [] });
    assert.deepEqual(error.recovery.stores, [{ count: 0, container: { ...CHEST, before: [] } }]);
    assert.deepEqual(error.recovery.containers, []);
    return true;
  });

  // A partly full container keeps what it took in the report.
  const partial = run((_action, state) => {
    add(state, LOG, -20);
    throw fail('The chest at 3 64 0 is full; deposited 20 of 64 oak_log.', { container: { ...CHEST, before: [] } });
  });
  await assert.rejects(partial.result, (error) => {
    assert.match(error.message, /stored 20 oak_log in 1 trip \(chest at 3 64 0\)/);
    assert.equal(error.recovery.stored, 20);
    return true;
  });

  const nothing = run(() => ({ container: { ...CHEST, before: [] } }));
  await assert.rejects(nothing.result, /The deposit moved no oak_log\./);

  const noneHeld = fakeAdapter({
    inventory: [{ name: COBBLE, count: 64 }],
    behaviors: {
      collect() {
        throw fail(FULL(0, 8));
      },
    },
  });
  await assert.rejects(
    collectWithRecovery(noneHeld, { type: 'collect', block: 'oak_log', count: 8 }, { storeWhenFull: true }),
    /No oak_log is held to store; storing other items is not attempted\. Progress: collected 0 of 8 oak_log\.$/,
  );
  assert.deepEqual(types(noneHeld), ['collect']);
});

test('a recovery that is not enabled fails with the collect message and the progress', async () => {
  const adapter = fakeAdapter({
    inventory: [{ name: LOG, count: 58 }],
    behaviors: {
      collect(_action, state) {
        add(state, LOG, 6);
        throw fail(FULL(6, 8));
      },
    },
  });
  await assert.rejects(
    collectWithRecovery(adapter, { type: 'collect', block: 'oak_log', count: 8 }, { replaceTool: true }),
    /Inventory full; collected 6 of 8 oak_log\. .* Progress: collected 6 of 8 oak_log\.$/,
  );
  assert.deepEqual(types(adapter), ['collect']);
});

const breakPickaxe =
  (after = 2) =>
  (action, state, index) => {
    if (index === 0) {
      add(state, WOODEN, -1);
      add(state, COBBLE, after);
      throw fail(LOSS);
    }
    add(state, COBBLE, action.count);
    return { message: 'Collected requested items.' };
  };

test('pickaxe setup is opt-in, only for cobblestone, and skips an existing pickaxe', async () => {
  for (const [block, options, inventory] of [
    [COBBLE, { replaceTool: true }, []],
    [LOG, { ensurePickaxe: true }, []],
    [COBBLE, { ensurePickaxe: true }, [{ name: WOODEN, count: 1 }]],
  ]) {
    const adapter = fakeAdapter({
      inventory,
      containers: [{ ...CHEST, items: [{ name: STONE, count: 1 }] }],
      behaviors: {
        collect(action, state) {
          add(state, action.block, action.count);
        },
      },
    });
    await collectWithRecovery(adapter, { block, count: 2 }, options);
    assert.deepEqual(types(adapter), ['collect']);
  }
});

test('setup makes up the cobblestone it crafts with, even across the 64-item limit', async () => {
  const adapter = fakeAdapter({
    inventory: [
      { name: COBBLE, count: 3 },
      { name: 'minecraft:stick', count: 2 },
    ],
    behaviors: {
      craft: craftLikeBackend,
      collect(action, state) {
        add(state, COBBLE, action.count);
      },
    },
  });
  const report = await collectWithRecovery(adapter, { block: COBBLE, count: 64 }, { ensurePickaxe: true });
  assert.deepEqual(
    adapter.calls.map(({ type, count }) => [type, count]),
    [
      ['craft', 1],
      ['collect', 64],
      ['collect', 3],
    ],
  );
  assert.equal(report.initialPickaxe.consumed, 3);
  assert.equal(held(adapter.state, COBBLE), 67);
});

test('a pickaxe obtained at the start can still be replaced once when both flags are on', async () => {
  const adapter = fakeAdapter({
    containers: [{ ...CHEST, items: [{ name: WOODEN, count: 2 }] }],
    behaviors: {
      withdraw(action, state) {
        add(state, action.item, 1);
      },
      collect: breakPickaxe(),
    },
  });
  const report = await collectWithRecovery(
    adapter,
    { block: COBBLE, count: 5 },
    { ensurePickaxe: true, replaceTool: true },
  );
  assert.deepEqual(types(adapter), ['withdraw', 'collect', 'withdraw', 'collect']);
  assert.equal(report.initialPickaxe.pickaxe, WOODEN);
  assert.equal(report.replacement.pickaxe, WOODEN);
  assert.equal(report.collected, 5);
});

test('replace-tool withdraws a pickaxe last seen in nearby storage and resumes for the remainder', async () => {
  const adapter = fakeAdapter({
    inventory: [{ name: WOODEN, count: 1 }],
    containers: [
      { ...CHEST, x: 40, items: [{ name: 'minecraft:diamond_pickaxe', count: 1 }] },
      { ...CHEST, items: [{ name: STONE, count: 1 }] },
    ],
    behaviors: {
      collect: breakPickaxe(),
      withdraw(action, state) {
        assert.deepEqual(action, { type: 'withdraw', item: STONE, count: 1 });
        add(state, STONE, 1);
        return { message: 'Withdrew 1 stone_pickaxe.', container: { ...CHEST, before: [{ name: STONE, count: 1 }] } };
      },
    },
  });
  const report = await collectWithRecovery(
    adapter,
    { type: 'collect', block: 'cobblestone', count: 5 },
    { replaceTool: true },
  );
  assert.deepEqual(types(adapter), ['collect', 'withdraw', 'collect']);
  assert.equal(adapter.calls[2].count, 3);
  assert.equal(report.collected, 5);
  assert.deepEqual(report.replacement, {
    pickaxe: STONE,
    source: 'storage',
    attempts: [],
    container: { ...CHEST, before: [{ name: STONE, count: 1 }] },
  });
  assert.match(report.message, /replaced the broken pickaxe with a stone_pickaxe from storage\.$/);
});

test('replace-tool opens an unopened container by asking for the broken type, then takes what it recorded', async () => {
  const adapter = fakeAdapter({
    inventory: [{ name: WOODEN, count: 1 }],
    containers: [{ ...CHEST, items: null }],
    behaviors: {
      collect: breakPickaxe(),
      withdraw(action, state, index) {
        if (index === 0) {
          assert.equal(action.item, WOODEN);
          state.containers[0].items = [{ name: 'minecraft:iron_pickaxe', count: 1 }];
          throw fail('The chest at 3 64 0 holds no wooden_pickaxe; withdrew 0 of 1 wooden_pickaxe.', {
            container: { ...CHEST, before: [{ name: 'minecraft:iron_pickaxe', count: 1 }] },
          });
        }
        assert.equal(action.item, 'minecraft:iron_pickaxe');
        add(state, action.item, 1);
        return { container: { ...CHEST, before: [{ name: 'minecraft:iron_pickaxe', count: 1 }] } };
      },
    },
  });
  const report = await collectWithRecovery(
    adapter,
    { type: 'collect', block: 'cobblestone', count: 5 },
    { replaceTool: true },
  );
  assert.deepEqual(types(adapter), ['collect', 'withdraw', 'withdraw', 'collect']);
  assert.equal(report.replacement.pickaxe, 'minecraft:iron_pickaxe');
  assert.equal(report.replacement.attempts.length, 1);
});

test('replace-tool crafts a wooden pickaxe from logs when storage has none', async () => {
  const adapter = fakeAdapter({
    inventory: [
      { name: WOODEN, count: 1 },
      { name: LOG, count: 2 },
    ],
    containers: [{ ...CHEST, items: [{ name: COBBLE, count: 5 }] }],
    behaviors: { collect: breakPickaxe(), craft: craftLikeBackend },
  });
  const report = await collectWithRecovery(
    adapter,
    { type: 'collect', block: 'cobblestone', count: 5 },
    { replaceTool: true },
  );
  assert.deepEqual(
    adapter.calls.map(({ type, item, count }) => [type, item ?? null, count]),
    [
      ['collect', null, 5],
      ['craft', 'minecraft:oak_planks', 8],
      ['craft', 'minecraft:stick', 2],
      ['craft', WOODEN, 1],
      ['collect', null, 3],
    ],
  );
  assert.equal(report.replacement.source, 'crafted');
  assert.equal(report.replacement.pickaxe, WOODEN);
  assert.equal(held(adapter.state, 'minecraft:oak_planks'), 3);
  assert.equal(held(adapter.state, 'minecraft:stick'), 2);
  assert.equal(held(adapter.state, COBBLE), 5);
});

test('a stone pickaxe crafted from collected cobblestone is made up by collecting more', async () => {
  const adapter = fakeAdapter({
    inventory: [
      { name: WOODEN, count: 1 },
      { name: 'minecraft:stick', count: 2 },
      { name: COBBLE, count: 1 },
    ],
    behaviors: { collect: breakPickaxe(), craft: craftLikeBackend },
  });
  const report = await collectWithRecovery(
    adapter,
    { type: 'collect', block: 'cobblestone', count: 5 },
    { replaceTool: true },
  );
  assert.deepEqual(
    adapter.calls.map(({ type, item, count }) => [type, item ?? null, count]),
    [
      ['collect', null, 5],
      ['craft', STONE, 1],
      ['collect', null, 6],
    ],
  );
  assert.equal(report.collected, 8);
  assert.equal(report.replacement.consumed, 3);
  // Net: 1 held before, 5 more after the command.
  assert.equal(held(adapter.state, COBBLE), 6);
});

test('replace-tool fails clearly with no replacement, a failed craft, or a second broken pickaxe', async () => {
  const bare = fakeAdapter({ inventory: [{ name: WOODEN, count: 1 }], behaviors: { collect: breakPickaxe() } });
  await assert.rejects(
    collectWithRecovery(bare, { type: 'collect', block: 'cobblestone', count: 5 }, { replaceTool: true }),
    (error) => {
      assert.match(
        error.message,
        /^Collection stopped because no pickaxe remains\..* No replacement pickaxe: no chest or barrel is within 16 blocks, and none can be crafted: a stone_pickaxe needs 1 more of cobblestone\/blackstone\/cobbled_deepslate and 2 more stick, and a wooden_pickaxe needs 3 more planks and 2 more stick, which held logs cannot make up\. Progress: collected 2 of 5 cobblestone\.$/,
      );
      return true;
    },
  );
  assert.deepEqual(types(bare), ['collect']);

  const emptyStorage = fakeAdapter({
    inventory: [{ name: WOODEN, count: 1 }],
    containers: [{ ...CHEST, items: [] }],
    behaviors: { collect: breakPickaxe() },
  });
  await assert.rejects(
    collectWithRecovery(emptyStorage, { type: 'collect', block: 'cobblestone', count: 5 }, { replaceTool: true }),
    /No replacement pickaxe: no chest or barrel within 16 blocks was seen holding a pickaxe, and none can be crafted/,
  );

  const noTable = fakeAdapter({
    inventory: [
      { name: WOODEN, count: 1 },
      { name: LOG, count: 2 },
    ],
    behaviors: {
      collect: breakPickaxe(),
      craft(action, state) {
        if (action.item === WOODEN)
          throw new Error('Crafting wooden_pickaxe needs a crafting table; none is within 16 blocks and none is held.');
        return craftLikeBackend(action, state);
      },
    },
  });
  await assert.rejects(
    collectWithRecovery(noTable, { type: 'collect', block: 'cobblestone', count: 5 }, { replaceTool: true }),
    (error) => {
      assert.match(
        error.message,
        /Could not craft a replacement wooden_pickaxe: Crafting wooden_pickaxe needs a crafting table/,
      );
      assert.deepEqual(error.recovery.replacement.crafted, [
        { item: 'minecraft:oak_planks', count: 8 },
        { item: 'minecraft:stick', count: 2 },
      ]);
      return true;
    },
  );

  const twice = fakeAdapter({
    inventory: [{ name: WOODEN, count: 1 }],
    containers: [{ ...CHEST, items: [{ name: WOODEN, count: 1 }] }],
    behaviors: {
      collect(_action, state) {
        add(state, WOODEN, -1);
        add(state, COBBLE, 1);
        throw fail(LOSS);
      },
      withdraw(action, state) {
        add(state, action.item, 1);
        return { container: { ...CHEST, before: [{ name: WOODEN, count: 1 }] } };
      },
    },
  });
  await assert.rejects(
    collectWithRecovery(twice, { type: 'collect', block: 'cobblestone', count: 5 }, { replaceTool: true }),
    /The replacement pickaxe broke too; at most 1 replacement is made per command\. Progress: collected 2 of 5 cobblestone; replaced the pickaxe with a wooden_pickaxe from storage\.$/,
  );
  assert.deepEqual(types(twice), ['collect', 'withdraw', 'collect']);
});

test('a deposit cancelled partway still reports what it stored', async () => {
  const adapter = fakeAdapter({
    inventory: [{ name: LOG, count: 64 }],
    containers: [{ ...CHEST, items: [] }],
    behaviors: {
      collect(_action, state) {
        add(state, LOG, 6);
        throw fail(FULL(6, 16));
      },
      deposit(_action, state) {
        add(state, LOG, -64);
        throw fail('Cancelled by agent.', { status: 'cancelled', container: { ...CHEST, before: [] } });
      },
    },
  });
  await assert.rejects(
    collectWithRecovery(adapter, { type: 'collect', block: 'oak_log', count: 16 }, { storeWhenFull: true }),
    (error) => {
      assert.match(error.message, /Cancelled by agent\./);
      assert.equal(error.recovery.stored, 64);
      assert.deepEqual(
        error.recovery.stores.map(({ count, container }) => [count, container?.x]),
        [[64, CHEST.x]],
      );
      return true;
    },
  );
  assert.deepEqual(types(adapter), ['collect', 'deposit']);
});

test('recovery skips a stored pickaxe the agent rules refuse and withdraws another', async () => {
  const adapter = fakeAdapter({
    inventory: [{ name: WOODEN, count: 1 }],
    containers: [
      {
        ...CHEST,
        items: [
          { name: STONE, count: 1 },
          { name: WOODEN, count: 1 },
        ],
      },
    ],
    behaviors: {
      collect: breakPickaxe(),
      withdraw(action, state) {
        add(state, action.item, 1);
        return { container: { ...CHEST, before: [] } };
      },
    },
  });
  const refuse = (action) => (action.item === STONE ? 'The craft criterion counts held stone_pickaxe.' : null);
  const report = await collectWithRecovery(
    adapter,
    { type: 'collect', block: 'cobblestone', count: 5 },
    { replaceTool: true, refuse },
  );
  assert.equal(report.replacement.pickaxe, WOODEN);
  assert.deepEqual(types(adapter), ['collect', 'withdraw', 'collect']);
});

test('a tool loss that still met the quota completes without a replacement', async () => {
  const adapter = fakeAdapter({ inventory: [{ name: WOODEN, count: 1 }], behaviors: { collect: breakPickaxe(5) } });
  const report = await collectWithRecovery(
    adapter,
    { type: 'collect', block: 'cobblestone', count: 5 },
    { replaceTool: true },
  );
  assert.equal(report.status, 'completed');
  assert.equal(report.collected, 5);
  assert.deepEqual(types(adapter), ['collect']);
});

test('a failed return stops recovery even if the last drop met the quota', async () => {
  for (const [block, failure, gain, reason] of [
    [LOG, FULL(2, 5), 2, 'Could not return to the starting point; stuck at 8 61 0.'],
    [COBBLE, LOSS, 2, 'Could not return to the starting point in time.'],
    [COBBLE, LOSS, 5, 'Could not return to the starting point.'],
  ]) {
    const message = failure.replace('Returned to the starting point.', reason);
    const adapter = fakeAdapter({
      containers: [{ ...CHEST, items: [{ name: STONE, count: 1 }] }],
      behaviors: {
        collect(_action, state) {
          add(state, block, gain);
          throw fail(message);
        },
      },
    });
    await assert.rejects(
      collectWithRecovery(adapter, { block, count: 5 }, { storeWhenFull: true, replaceTool: true }),
      (error) => {
        assert.equal(error.message, `${message} Progress: collected ${gain} of 5 ${block.replace('minecraft:', '')}.`);
        assert.equal(error.recovery.collected, gain);
        return true;
      },
    );
    assert.deepEqual(types(adapter), ['collect']);
  }
});

test('a completed collect with a short inventory gain fails with the observed progress', async () => {
  const adapter = fakeAdapter({
    inventory: [{ name: LOG, count: 10 }],
    behaviors: {
      collect(_action, state) {
        add(state, LOG, 2);
      },
    },
  });
  await assert.rejects(
    collectWithRecovery(adapter, { block: LOG, count: 5 }, { storeWhenFull: true }),
    /Progress: collected 2 of 5 oak_log\./,
  );
  assert.deepEqual(types(adapter), ['collect']);
});

test('control lost right after a deposit keeps the report of what was stored', async () => {
  const adapter = fakeAdapter({
    inventory: [{ name: LOG, count: 64 }],
    containers: [{ ...CHEST, items: [] }],
    behaviors: {
      collect(_action, state) {
        add(state, LOG, 6);
        throw fail(FULL(6, 16));
      },
      deposit(_action, state) {
        add(state, LOG, -70);
        state.mode = 'manual';
        return { container: { ...CHEST, before: [] } };
      },
    },
  });
  await assert.rejects(
    collectWithRecovery(adapter, { type: 'collect', block: 'oak_log', count: 16 }, { storeWhenFull: true }),
    (error) => {
      assert.match(error.message, /Control returned to the player/);
      assert.equal(error.recovery.stored, 70);
      assert.equal(error.recovery.stores[0].container.x, CHEST.x);
      return true;
    },
  );
});

test('an unopened chest is probed with a pickaxe the agent rules allow', async () => {
  const adapter = fakeAdapter({
    inventory: [{ name: WOODEN, count: 1 }],
    containers: [{ ...CHEST }],
    behaviors: {
      collect: breakPickaxe(),
      withdraw(action, state) {
        assert.equal(action.item, STONE);
        add(state, STONE, 1);
        return { container: { ...CHEST, before: [] } };
      },
    },
  });
  const refuse = (action) => (action.item === WOODEN ? 'The craft criterion counts held wooden_pickaxe.' : null);
  const report = await collectWithRecovery(
    adapter,
    { type: 'collect', block: 'cobblestone', count: 5 },
    { replaceTool: true, refuse },
  );
  assert.equal(report.replacement.pickaxe, STONE);
  assert.deepEqual(types(adapter), ['collect', 'withdraw', 'collect']);
});

test('a probe that finds an empty chest still lets a later probe withdraw that type from another', async () => {
  const contents = { 3: [], 5: [{ name: WOODEN, count: 1 }] };
  const adapter = fakeAdapter({
    inventory: [{ name: WOODEN, count: 1 }],
    containers: [{ ...CHEST }, { ...CHEST, x: 5 }],
    behaviors: {
      collect: breakPickaxe(),
      withdraw(action, state) {
        const holds = (container) => container.items?.some((stack) => stack.name === action.item);
        const container = state.containers.find(holds) ?? state.containers.find((each) => !Array.isArray(each.items));
        if (!Array.isArray(container.items)) container.items = contents[container.x];
        if (!holds(container)) throw fail(`No ${action.item} in the chest at ${container.x}.`);
        add(state, action.item, 1);
        container.items = [];
        return { container: { ...container, before: contents[container.x] } };
      },
    },
  });
  const report = await collectWithRecovery(
    adapter,
    { type: 'collect', block: 'cobblestone', count: 5 },
    { replaceTool: true },
  );
  assert.equal(report.replacement.pickaxe, WOODEN);
  assert.deepEqual(types(adapter), ['collect', 'withdraw', 'withdraw', 'collect']);
});

test('a refused recovery step counts as failed and is never executed', async () => {
  const adapter = fakeAdapter({
    inventory: [
      { name: WOODEN, count: 1 },
      { name: LOG, count: 2 },
    ],
    behaviors: { collect: breakPickaxe() },
  });
  const refuse = (action) => (action.type === 'craft' ? 'Refused by the craft criterion.' : null);
  await assert.rejects(
    collectWithRecovery(adapter, { type: 'collect', block: 'cobblestone', count: 5 }, { replaceTool: true, refuse }),
    /Could not craft a replacement wooden_pickaxe: Refused by the craft criterion\./,
  );
  assert.deepEqual(types(adapter), ['collect'], 'the refused craft never reached the bridge');
});

test('a cancelled step ends the whole sequence even while the agent keeps control', async () => {
  const adapter = fakeAdapter({
    inventory: [
      { name: WOODEN, count: 1 },
      { name: LOG, count: 2 },
    ],
    containers: [{ ...CHEST, items: [{ name: STONE, count: 1 }] }],
    behaviors: {
      collect: breakPickaxe(),
      withdraw() {
        throw fail('Cancelled by agent.', { status: 'cancelled' });
      },
    },
  });
  await assert.rejects(
    collectWithRecovery(adapter, { type: 'collect', block: 'cobblestone', count: 5 }, { replaceTool: true }),
    /: Cancelled by agent\. Progress: collected 2 of 5 cobblestone\.$/,
  );
  assert.deepEqual(types(adapter), ['collect', 'withdraw'], 'no further withdrawal or craft');
});

test('on Fabric a pickaxe withdrawn into the main inventory is used: the mod moves it into the hotbar', async () => {
  const adapter = fakeAdapter({
    inventory: [{ name: WOODEN, count: 1 }],
    containers: [{ ...CHEST, items: [{ name: STONE, count: 1 }] }],
    behaviors: {
      collect: breakPickaxe(),
      withdraw(action, state) {
        state.inventory.push({ slot: 9, name: action.item, count: 1 });
        return { container: { ...CHEST, before: [{ name: STONE, count: 1 }] } };
      },
    },
  });
  adapter.state.backend = 'fabric';
  const report = await collectWithRecovery(
    adapter,
    { type: 'collect', block: 'cobblestone', count: 5 },
    { replaceTool: true },
  );
  assert.equal(report.replacement.pickaxe, STONE);
  assert.equal(report.replacement.source, 'storage');
  assert.deepEqual(types(adapter), ['collect', 'withdraw', 'collect']);
});

test('both recoveries combine in one command', async () => {
  const adapter = fakeAdapter({
    inventory: [
      { name: WOODEN, count: 1 },
      { name: COBBLE, count: 60 },
    ],
    containers: [{ ...CHEST, items: [{ name: STONE, count: 1 }] }],
    behaviors: {
      collect(action, state, index) {
        if (index === 0) {
          add(state, COBBLE, 4);
          throw fail(FULL(4, 10, 'cobblestone'));
        }
        if (index === 1) {
          add(state, WOODEN, -1);
          add(state, COBBLE, 2);
          throw fail(LOSS);
        }
        add(state, COBBLE, action.count);
        return {};
      },
      deposit: depositAll,
      withdraw(action, state) {
        add(state, action.item, 1);
        return { container: { ...CHEST, before: [] } };
      },
    },
  });
  const report = await collectWithRecovery(
    adapter,
    { type: 'collect', block: 'cobblestone', count: 10 },
    { storeWhenFull: true, replaceTool: true },
  );
  assert.deepEqual(types(adapter), ['collect', 'deposit', 'collect', 'withdraw', 'collect']);
  assert.deepEqual(
    adapter.calls.filter((call) => call.type === 'collect').map((call) => call.count),
    [10, 6, 4],
  );
  assert.equal(report.collected, 10);
  assert.equal(report.stored, 64);
});

test('cancel, takeover, and lease loss between steps end the sequence before the next step', async () => {
  const controller = new AbortController();
  const cancelled = fakeAdapter({
    inventory: [{ name: LOG, count: 58 }],
    behaviors: {
      collect(_action, state) {
        add(state, LOG, 6);
        controller.abort(new Error('Stopped by user.'));
        throw fail(FULL(6, 16));
      },
      deposit: depositAll,
    },
  });
  await assert.rejects(
    collectWithRecovery(
      cancelled,
      { type: 'collect', block: 'oak_log', count: 16 },
      { storeWhenFull: true, signal: controller.signal },
    ),
    /Stopped by user\.$/,
  );
  assert.equal(controller.signal.reason.recovery.collected, 6);
  assert.deepEqual(types(cancelled), ['collect']);

  const takenOver = fakeAdapter({
    inventory: [{ name: LOG, count: 58 }],
    behaviors: {
      collect(_action, state) {
        add(state, LOG, 6);
        state.mode = 'manual';
        throw fail('Control was returned to the player.');
      },
      deposit: depositAll,
    },
  });
  await assert.rejects(
    collectWithRecovery(takenOver, { type: 'collect', block: 'oak_log', count: 16 }, { storeWhenFull: true }),
    /Control was returned to the player\. Progress: collected 6 of 16 oak_log\.$/,
  );
  assert.deepEqual(types(takenOver), ['collect']);

  // F8 after an inventory-full failure: the failure is real, but no deposit starts without control.
  const f8 = fakeAdapter({
    inventory: [{ name: LOG, count: 58 }],
    behaviors: {
      collect(_action, state) {
        add(state, LOG, 6);
        state.mode = 'manual';
        throw fail(FULL(6, 16));
      },
      deposit: depositAll,
    },
  });
  await assert.rejects(
    collectWithRecovery(f8, { type: 'collect', block: 'oak_log', count: 16 }, { storeWhenFull: true }),
    (error) => {
      assert.match(
        error.message,
        /^Inventory full; collected 6 of 16 oak_log\..*Progress: collected 6 of 16 oak_log\.$/,
      );
      assert.match(error.cause.message, /Control returned to the player/);
      return true;
    },
  );
  assert.deepEqual(types(f8), ['collect']);

  // Lease expiry after a store trip stops before collection resumes.
  const expired = fakeAdapter({
    inventory: [{ name: LOG, count: 58 }],
    behaviors: {
      collect(_action, state) {
        add(state, LOG, 6);
        throw fail(FULL(6, 16));
      },
      deposit(action, state) {
        expired.leaseError = new Error('Control was released or expired. Explicitly start a new session.');
        return depositAll(action, state);
      },
    },
  });
  await assert.rejects(
    collectWithRecovery(expired, { type: 'collect', block: 'oak_log', count: 16 }, { storeWhenFull: true }),
    /expired/,
  );
  assert.deepEqual(types(expired), ['collect', 'deposit']);

  // Death between crafts: the next craft never starts.
  const died = fakeAdapter({
    inventory: [
      { name: WOODEN, count: 1 },
      { name: LOG, count: 2 },
    ],
    behaviors: {
      collect: breakPickaxe(),
      craft(action, state) {
        const result = craftLikeBackend(action, state);
        state.mode = 'manual';
        state.player.health = 0;
        return result;
      },
    },
  });
  await assert.rejects(
    collectWithRecovery(died, { type: 'collect', block: 'cobblestone', count: 5 }, { replaceTool: true }),
    /Control returned to the player/,
  );
  assert.deepEqual(types(died), ['collect', 'craft']);
});

test('handoff after crafting records the observed tool and cobblestone cost without starting mining', async () => {
  const adapter = fakeAdapter({
    inventory: [
      { name: COBBLE, count: 3 },
      { name: 'minecraft:stick', count: 2 },
    ],
    behaviors: {
      craft(action, state) {
        const result = craftLikeBackend(action, state);
        state.mode = 'manual';
        return result;
      },
    },
  });
  await assert.rejects(collectWithRecovery(adapter, { block: COBBLE, count: 5 }, { ensurePickaxe: true }), (error) => {
    assert.match(error.message, /Control returned to the player/);
    assert.equal(error.recovery.status, 'interrupted');
    assert.equal(error.recovery.initialPickaxe.consumed, 3);
    assert.equal(error.recovery.initialPickaxe.pickaxe, STONE);
    return true;
  });
  assert.deepEqual(types(adapter), ['craft']);
});

test('replacement craft plans prefer stone, craft sticks and planks first, and explain a shortfall', () => {
  assert.deepEqual(
    replacementCraftPlan([
      { name: COBBLE, count: 3 },
      { name: 'minecraft:stick', count: 2 },
    ]),
    { pickaxe: STONE, steps: [{ item: STONE, count: 1 }] },
  );
  assert.deepEqual(
    replacementCraftPlan([
      { name: 'minecraft:cobbled_deepslate', count: 3 },
      { name: 'minecraft:birch_planks', count: 2 },
    ]),
    {
      pickaxe: STONE,
      steps: [
        { item: 'minecraft:stick', count: 2 },
        { item: STONE, count: 1 },
      ],
    },
  );
  // Two logs of different woods make the five planks a wooden pickaxe and its sticks need.
  assert.deepEqual(
    replacementCraftPlan([
      { name: LOG, count: 1 },
      { name: 'minecraft:spruce_log', count: 1 },
    ]).steps,
    [
      { item: 'minecraft:oak_planks', count: 4 },
      { item: 'minecraft:spruce_planks', count: 4 },
      { item: 'minecraft:stick', count: 2 },
      { item: WOODEN, count: 1 },
    ],
  );
  assert.deepEqual(replacementCraftPlan([{ name: 'minecraft:oak_planks', count: 5 }]).steps, [
    { item: 'minecraft:stick', count: 2 },
    { item: WOODEN, count: 1 },
  ]);
  const none = replacementCraftPlan([{ name: 'minecraft:oak_planks', count: 4 }]);
  assert.equal(none.pickaxe, null);
  assert.match(none.reason, /a stone_pickaxe needs 3 more of cobblestone/);
});

// End to end through the CLI and a demo bridge whose 36 slots are full.
function cli(args) {
  return new Promise((resolve) =>
    execFile(
      process.execPath,
      [join(projectRoot, 'src/cli.js'), ...args],
      { timeout: 20_000 },
      (error, stdout, stderr) =>
        resolve({
          code: error ? (error.code ?? 1) : 0,
          stdout,
          stderr,
          json: stdout.trim() ? JSON.parse(stdout) : null,
        }),
    ),
  );
}
async function fullDemo(t) {
  const directory = await testDirectory(t, 'recovery-');
  const driver = new DemoDriver({ scenario: 'full' });
  const harness = new Harness(driver, { leaseMs: 60_000 });
  const discoveryPath = join(directory, 'bridge.json');
  const bridge = await startBridge(harness, { discoveryPath });
  t.after(() => bridge.close());
  return { driver, harness, discoveryPath };
}

test('collect --store-when-full stores and continues through the CLI, and fails cleanly with nothing to store', {
  timeout: 30_000,
}, async (t) => {
  const { driver, harness, discoveryPath } = await fullDemo(t);
  const run = (...args) => cli(['--bridge', discoveryPath, ...args]);
  const stored = await run('collect', 'sand', '8', '--store-when-full');
  assert.equal(stored.code, 0, stored.stderr);
  assert.equal(stored.json.status, 'completed');
  assert.equal(stored.json.collected, 8);
  assert.equal(stored.json.stored, 5 * 64);
  assert.deepEqual(
    stored.json.containers.map(({ name, x, y, z }) => ({ name, x, y, z })),
    [{ name: 'minecraft:chest', x: 3, y: 64, z: 3 }],
  );
  assert.match(stored.stderr, /storing 320 sand \(trip 1 of 3\)/);
  assert.equal(harness.observe().mode, 'manual');
  assert.equal(driver.inventory.find((stack) => stack.name === 'minecraft:sand').count, 8);

  // Fill the freed slot again, then collect an item that is not held.
  driver.inventory.find((stack) => stack.name === 'minecraft:sand').count = 64;
  const used = new Set(driver.inventory.map((stack) => stack.slot));
  for (let slot = 0; slot < 36; slot++)
    if (!used.has(slot)) driver.inventory.push({ slot, name: 'minecraft:dirt', count: 64 });
  const refused = await run('--json', 'collect', 'oak_log', '8', '--store-when-full');
  assert.equal(refused.code, 1);
  assert.match(
    refused.stderr,
    /No oak_log is held to store; storing other items is not attempted\. Progress: collected 0 of 8 oak_log\./,
  );
  assert.equal(harness.observe().mode, 'manual');

  // Without the flag the plain job result is unchanged.
  const plain = await run('collect', 'oak_log', '1');
  assert.equal(plain.code, 1);
  assert.match(plain.stderr, /\nError: Inventory full; collected 0 of 1 oak_log\.\n$/);
  assert.doesNotMatch(plain.stderr, /Progress:/);
});

test('collect --ensure-pickaxe obtains a pickaxe through the CLI and fails before mining without supplies', async (t) => {
  const { driver, harness, discoveryPath } = await fullDemo(t);
  driver.inventory = [];
  const run = () => cli(['--bridge', discoveryPath, 'collect', 'cobblestone', '5', '--ensure-pickaxe']);
  const refused = await run();
  assert.equal(refused.code, 1);
  assert.match(refused.stderr, /Progress: collected 0 of 5 cobblestone\./);
  assert.equal(harness.observe().mode, 'manual');
  driver.chest.items = [{ name: STONE, count: 1 }];
  const result = await run();
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.json.initialPickaxe.source, 'storage');
  assert.equal(result.json.collected, 5);
  assert.equal(harness.observe().mode, 'manual');
});

test('pickaxe setup only frees full inventory slots with --store-when-full', async (t) => {
  const { driver, discoveryPath } = await fullDemo(t);
  driver.chest.items = [{ name: STONE, count: 1 }];
  const args = ['--bridge', discoveryPath, 'collect', 'cobblestone', '5', '--ensure-pickaxe'];
  const full = await cli(args);
  assert.equal(full.code, 1);
  assert.match(full.stderr, /Inventory full; withdrew 0 of 1 stone_pickaxe/);
  assert.deepEqual(driver.chest.items, [{ name: STONE, count: 1 }]);

  const result = await cli([...args, '--store-when-full']);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.json.storeTrips, 1);
  assert.equal(result.json.stored, 20 * 64);
  assert.deepEqual(driver.chest.items, [{ name: COBBLE, count: 20 * 64 }]);
  assert.equal(result.json.initialPickaxe.pickaxe, STONE);
  assert.equal(result.json.collected, 5);
  assert.equal(held(driver, COBBLE), 5);
});

test('setup keeps a single cobblestone stack for crafting when a withdrawal would leave no mining room', async (t) => {
  const { driver, discoveryPath } = await fullDemo(t);
  driver.inventory = Array.from({ length: 34 }, (_, slot) => ({ slot, name: 'minecraft:dirt', count: 64 }));
  driver.inventory.push({ slot: 34, name: COBBLE, count: 3 }, { slot: 35, name: 'minecraft:stick', count: 2 });
  driver.chest.items = [{ name: STONE, count: 1 }];
  driver.craftingTable = { x: 1, y: 64, z: 0 };

  const result = await cli([
    '--bridge',
    discoveryPath,
    'collect',
    'cobblestone',
    '5',
    '--ensure-pickaxe',
    '--store-when-full',
  ]);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.json.storeTrips, 0);
  assert.deepEqual(driver.chest.items, [{ name: STONE, count: 1 }]);
  assert.equal(result.json.initialPickaxe.source, 'crafted');
  assert.equal(result.json.collected, 8);
  assert.equal(held(driver, COBBLE), 8);
});

test('MCP minecraft_action takes optional collect recovery outside the bridge action', {
  timeout: 15_000,
}, async (t) => {
  const { driver, discoveryPath } = await fullDemo(t);
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(projectRoot, 'src/cli.js'), '--bridge', discoveryPath, 'mcp'],
    stderr: 'pipe',
  });
  const client = new Client({ name: 'recovery-test', version: '1.0.0' });
  t.after(() => client.close());
  await client.connect(transport);
  const tool = (await client.listTools()).tools.find(({ name }) => name === 'minecraft_action');
  assert.match(tool.description, /storeWhenFull stores every held stack/);
  assert.match(tool.description, /replaceTool withdraws a pickaxe/);
  assert.deepEqual(Object.keys(tool.inputSchema.properties.recovery.properties).sort(), [
    'ensurePickaxe',
    'replaceTool',
    'storeWhenFull',
  ]);
  await client.callTool({ name: 'minecraft_take_control', arguments: {} });
  const call = (args) => client.callTool({ name: 'minecraft_action', arguments: args });
  const wrong = await call({ action: { type: 'eat' }, recovery: { storeWhenFull: true } });
  assert.equal(wrong.isError, true);
  assert.match(wrong.content[0].text, /recovery applies to collect actions only/);
  // The SDK reports invalid arguments as a tool error or a protocol error, depending on its version.
  const strict = await call({ action: { type: 'collect', block: 'sand', count: 8 }, recovery: { other: true } }).catch(
    (error) => ({ isError: true, content: [{ text: error.message }] }),
  );
  assert.equal(strict.isError, true);
  const plain = await call({ action: { type: 'collect', block: 'sand', count: 8 } });
  assert.equal(plain.isError, true);
  assert.match(plain.content[0].text, /Inventory full; collected 0 of 8 sand/);
  const recovered = await call({
    action: { type: 'collect', block: 'sand', count: 8 },
    recovery: { storeWhenFull: true },
  });
  assert.notEqual(recovered.isError, true, recovered.content[0].text);
  const report = JSON.parse(recovered.content[0].text);
  assert.equal(report.collected, 8);
  assert.equal(report.stored, 5 * 64);
  driver.chest.items.push({ name: STONE, count: 1 });
  const mining = await call({
    action: { type: 'collect', block: 'cobblestone', count: 2 },
    recovery: { ensurePickaxe: true },
  });
  assert.notEqual(mining.isError, true, mining.content[0].text);
  assert.equal(JSON.parse(mining.content[0].text).initialPickaxe.pickaxe, STONE);
  await client.callTool({ name: 'minecraft_stop', arguments: {} });
});

const reply = (decision) =>
  new Response(JSON.stringify({ message: { content: JSON.stringify(decision) } }), { status: 200 });

test('planner counts initial pickaxe setup and requires both tool actions to be allowed', async () => {
  const adapter = fakeAdapter({
    containers: [{ ...CHEST, items: [{ name: STONE, count: 1 }] }],
    behaviors: {
      withdraw(action, state) {
        add(state, action.item, 1);
      },
      collect(action, state) {
        add(state, COBBLE, action.count);
      },
    },
  });
  const options = { model: 'test', ensurePickaxe: true };
  await assert.rejects(
    runAgent(adapter, 'Collect cobblestone.', { ...options, allowActions: 'collect' }),
    /allowed actions must include withdraw and craft/,
  );
  const result = await runAgent(adapter, 'Collect cobblestone.', {
    ...options,
    maxSteps: 1,
    log: () => {},
    fetchImpl: async () => reply({ type: 'collect', block: COBBLE, count: 5 }),
  });
  assert.deepEqual(types(adapter), ['withdraw', 'collect']);
  assert.deepEqual(result.actionCounts, { collect: 1, withdraw: 1 });
});

test('agent --store-when-full applies recovery to planner collects and tracks its deposits', async () => {
  const adapter = fakeAdapter({
    inventory: [{ name: LOG, count: 58 }],
    containers: [{ ...CHEST, items: [], sources: [{ id: 'chest', items: [] }], members: [CHEST] }],
    behaviors: {
      collect(action, state, index) {
        if (index === 0) {
          add(state, LOG, 6);
          throw fail(FULL(6, 16));
        }
        add(state, LOG, action.count);
        return {};
      },
      deposit(action, state) {
        const result = depositAll(action, state);
        state.containers[0].items = [{ name: LOG, count: 64 }];
        return result;
      },
      inspect_storage: () => ({ message: 'Refreshed.' }),
    },
  });
  adapter.state.mode = 'manual';
  const decisions = [
    { type: 'collect', block: 'oak_log', count: 16 },
    { type: 'done', reason: 'Collected.' },
  ];
  const bodies = [];
  const result = await runAgent(adapter, 'Collect sixteen oak logs and store what does not fit.', {
    model: 'test',
    storeWhenFull: true,
    criteria: { deposit: { item: LOG, count: 64 } },
    log: () => {},
    fetchImpl: async (_url, init) => {
      bodies.push(JSON.parse(init.body));
      return reply(decisions.shift());
    },
  });
  assert.equal(result.status, 'criteria_met', JSON.stringify(result.verification));
  assert.deepEqual(result.actionCounts, { collect: 1, deposit: 1 });
  assert.match(bodies[0].messages[0].content, /collect recovers from a full inventory/);
  assert.doesNotMatch(bodies[0].messages[0].content, /broken last pickaxe/);
  const history = JSON.parse(bodies[1].messages[1].content).history;
  assert.equal(history[0].result.stored, 64);
  assert.equal(history[0].result.containers[0].before, undefined);
  // The scoped final check reopened only the container the recovery stored into.
  assert.deepEqual(adapter.calls.at(-1), { type: 'inspect_storage', containers: [{ x: 3, y: 64, z: 0 }] });

  await assert.rejects(
    runAgent(adapter, 'Collect logs.', { model: 'test', replaceTool: true, allowActions: 'collect,withdraw' }),
    /Collection recovery runs craft steps, so the allowed actions must include craft\./,
  );
  const dry = await runAgent(adapter, 'Collect logs.', {
    model: 'test',
    replaceTool: true,
    dryRun: true,
    showPrompt: true,
  });
  assert.deepEqual(dry.recovery, { storeWhenFull: false, replaceTool: true });
  assert.match(dry.systemPrompt, /broken last pickaxe/);
  const plain = await runAgent(adapter, 'Collect logs.', { model: 'test', dryRun: true, showPrompt: true });
  assert.equal(plain.recovery, undefined);
  assert.doesNotMatch(plain.systemPrompt, /collect recovers/);
});
