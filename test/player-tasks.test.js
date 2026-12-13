import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { FabricAdapter } from '../src/fabric-adapter.js';
import { Harness } from '../src/harness.js';
import { DemoDriver } from '../src/demo-driver.js';
import { startBridge } from '../src/bridge-server.js';
import { heldCount } from '../src/building.js';
import { planTask, parseTask } from '../src/task-plan.js';
import { runTask } from '../src/tasks.js';
import { testDirectory } from './helpers.js';

const gather = 'Gather and store 64 oak logs and return home';
const options = { plot: '9,67,7:6,64,4', storage: '3,64,3' };
const workshop = () => new DemoDriver({ scenario: 'workshop' });
async function fixture(t) {
  const driver = workshop();
  const harness = new Harness(driver);
  const discoveryPath = join(await testDirectory(t), 'bridge.json');
  const bridge = await startBridge(harness, { discoveryPath });
  const adapter = await FabricAdapter.connect(discoveryPath);
  t.after(async () => {
    await adapter.close();
    await bridge.close();
  });
  return { driver, harness, adapter };
}

test('the entire task must match, including agreed counts and duration', () => {
  assert.deepEqual(parseTask('Collect eight additional oak logs, deposit eight and return home'), {
    kind: 'gather',
    count: 8,
  });
  assert.deepEqual(parseTask('Get me 32 oak logs, put them away and come home.'), { kind: 'gather', count: 32 });
  assert.deepEqual(parseTask('Guard for 30 minutes'), { kind: 'guard', seconds: 1800 });
  for (const goal of [
    'Gather 16 oak logs',
    'Collect 8 oak logs, deposit 7',
    'Guard for 61 minutes',
    'Make 17 charcoal',
    'Make 8 charcoal then dig down',
    'Build a small storage shed near my house',
    'Gather and store 0 oak logs',
  ])
    assert.throws(() => parseTask(goal));
});

test('preview rejects unbounded requests, protected targets and impossible material reserves', () => {
  const state = workshop().observe();
  for (const patch of [
    { plot: undefined },
    { storage: undefined },
    { plot: '0,64,0:20,90,20' },
    { radius: 8 },
    { protect: ['2,64,3:4,64,3'] },
    { keep: ['oak_log:2'] },
    { storage: '3.5,64,3' },
  ])
    assert.throws(() => planTask(gather, { ...options, ...patch }, state));
  assert.throws(() => planTask('make 16 charcoal', { station: '2,64,-1' }, state), /16 more oak_log/);
  state.inventory.push({ name: 'minecraft:oak_log', count: 16 }, { name: 'minecraft:charcoal', count: 2 });
  const plan = planTask('make 16 charcoal', { station: '2,64,-1', storage: options.storage }, state);
  assert.deepEqual(plan.stock, [{ name: 'minecraft:coal', count: 2 }]);
  assert.throws(() => planTask('guard for 30 minutes', { minutes: 30 }, state));
});

test('an acquired task cannot change home, move freely or open another container', () => {
  const driver = workshop();
  const harness = new Harness(driver);
  const id = randomUUID();
  const { area } = planTask(gather, options, driver.observe());
  harness.acquire(id, area);
  try {
    for (const action of [
      { type: 'goto', x: 2, y: 64, z: 2 },
      { type: 'set_home' },
      { type: 'inspect_storage' },
      { type: 'collect', block: 'birch_log', count: 1 },
      { type: 'deposit', item: 'oak_log' },
      { type: 'withdraw', item: 'diamond', count: 1 },
      { type: 'inspect_storage', containers: [area.home] },
      { type: 'build', block: 'cobblestone', cells: [area.home] },
    ])
      assert.throws(() => harness.start(id, action), /permissions/);
    driver.player.position.x = area.radius;
    assert.equal(harness.observe().mode, 'manual');
    assert.throws(() => harness.heartbeat(id), /expired/);
  } finally {
    harness.close();
  }
});

test('one lease gathers new items, reopens the named chest and restores control', async (t) => {
  const { adapter, driver } = await fixture(t);
  driver.inventory.push({ slot: 1, name: 'minecraft:oak_log', count: 4 });
  const plan = planTask(gather, options, await adapter.observe());
  assert.equal((await adapter.observe()).mode, 'manual');
  const result = await runTask(adapter, gather, options, { approved: plan });
  assert.equal(result.status, 'verified', result.reason);
  assert.equal(result.manualControl, true);
  assert.deepEqual(result.inventoryChanges, []);
  assert.deepEqual(result.storageChanges, [{ name: 'minecraft:oak_log', delta: 64 }]);
  assert.equal(heldCount(driver.chest.items, 'minecraft:oak_log'), 80);
  assert.equal(driver.blockAt({ x: 5, y: 64, z: 5 }).name, 'minecraft:oak_log');
  assert.equal(driver.blockAt({ x: 6, y: 64, z: 4 }).name, 'minecraft:air');
});

test('protecting a tree leaves it intact even when the quota becomes impossible', async (t) => {
  const { adapter, driver } = await fixture(t);
  const result = await runTask(adapter, gather, { ...options, protect: ['6,64,4:6,67,4'] });
  assert.match(result.reason, /60 of 64/);
  assert.equal(result.status, 'stopped');
  assert.deepEqual(result.inventoryChanges, [{ name: 'minecraft:oak_log', delta: 60 }]);
  assert.equal(driver.blockAt({ x: 6, y: 64, z: 4 }).name, 'minecraft:oak_log');
  assert.equal(heldCount(driver.chest.items, 'minecraft:oak_log'), 16);
});

test('full storage fails before mining and a changed preview never acquires', async (t) => {
  const { adapter, driver } = await fixture(t);
  driver.chest.items = [{ name: 'minecraft:stone', count: 27 * 64 }];
  const result = await runTask(adapter, gather, options);
  assert.match(result.reason, /too little room/);
  assert.equal(driver.blockAt({ x: 6, y: 64, z: 4 }).name, 'minecraft:oak_log');
  const approved = planTask(gather, options, await adapter.observe());
  await assert.rejects(runTask(adapter, gather, { ...options, storage: '4,64,4' }, { approved }), /plan changed/);
  assert.equal((await adapter.observe()).mode, 'manual');
});

test('fresh inspection detects stolen logs even when the deposit job completed', async (t) => {
  const { adapter, driver } = await fixture(t);
  const original = driver.execute.bind(driver);
  let reads = 0;
  driver.execute = async (action, opts) => {
    if (action.type === 'inspect_storage' && ++reads === 2) driver.chest.items = [];
    return original(action, opts);
  };
  const report = await runTask(adapter, gather, options);
  assert.equal(report.status, 'stopped');
  assert.equal(report.checks.deposit.met, false);
});

test('an emergency stop after gathering cannot trigger another acquire or a late transfer', async (t) => {
  const { driver, adapter, harness } = await fixture(t);
  const original = driver.execute.bind(driver);
  driver.execute = async (action, opts) => {
    const result = await original(action, opts);
    if (action.type === 'collect') harness.release();
    return result;
  };
  const report = await runTask(adapter, gather, options);
  assert.equal(report.status, 'stopped');
  assert.equal(heldCount(driver.chest.items, 'minecraft:oak_log'), 16);
  assert.equal(heldCount(driver.inventory, 'minecraft:oak_log'), 64);
  assert.equal(harness.observe().mode, 'manual');
});

for (const [goal, settings] of [
  ['replenish my stone tools', { station: '2,64,1' }],
  ['make 16 charcoal', { station: '2,64,-1' }],
  ['build a small storage shed', { at: '-5,64,0' }],
  ['guard for 1 second', {}],
])
  test(`end to end through the authenticated bridge: ${goal}`, async (t) => {
    const { adapter, driver } = await fixture(t);
    const result = await runTask(adapter, goal, { storage: options.storage, ...settings });
    assert.equal(result.status, 'verified', result.reason);
    assert.equal(result.manualControl, true);
    if (result.guard) assert.ok(result.guard.samples >= 2 && result.guard.seconds >= 1);
    if (result.plan.tools) for (const name of result.plan.tools) assert.equal(heldCount(driver.inventory, name), 1);
    if (result.plan.criteria.smelt) assert.equal(heldCount(driver.inventory, 'minecraft:charcoal'), 16);
    if (result.plan.criteria.build) {
      assert.equal(result.plan.area.build.length, 23);
      assert.equal(driver.blockAt({ x: -4, y: 64, z: 0 }).name, 'minecraft:air');
      assert.equal(driver.blockAt({ x: -4, y: 66, z: 1 }).name, 'minecraft:cobblestone');
    }
  });

test('occupied sites, missing stations, insufficient stock and missing roofs stop without spending materials', async (t) => {
  const { adapter, driver } = await fixture(t);
  driver.built.delete('0,67,0');
  driver.chest.items = [];
  for (const [goal, patch, reason] of [
    ['build a small storage shed', { at: '2,64,3' }, /empty space/],
    ['make 16 charcoal', { station: '3,64,3' }, /Expected furnace/],
    ['replenish my stone tools', { station: '2,64,1' }, /needs at least 7/],
    ['guard for 2 seconds', {}, /roof/],
  ]) {
    const report = await runTask(adapter, goal, { storage: options.storage, ...patch });
    assert.equal(report.status, 'stopped');
    assert.match(report.reason, reason);
    assert.deepEqual(report.inventoryChanges, []);
  }
});
