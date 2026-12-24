import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { FabricAdapter } from '../src/fabric-adapter.js';
import { Harness } from '../src/harness.js';
import { DemoDriver } from '../src/demo-driver.js';
import { startBridge } from '../src/bridge-server.js';
import { heldCount } from '../src/building.js';
import { approvalCode, planTask, parseTask } from '../src/task-plan.js';
import { play, readDraft, planLines } from '../src/play.js';
import { requireTaskAction } from '../src/task-area.js';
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

test('a delivery lost during the final walk home cannot pass on a cached chest read', async (t) => {
  const { adapter, driver } = await fixture(t);
  const original = driver.execute.bind(driver);
  const actions = [];
  driver.execute = async (action, opts) => {
    if (action.type === 'home' && actions.at(-1) === 'deposit') driver.chest.items = [];
    actions.push(action.type);
    return original(action, opts);
  };
  const report = await runTask(adapter, gather, options);
  assert.deepEqual(actions.slice(-3), ['deposit', 'home', 'inspect_storage']);
  assert.equal(report.status, 'stopped');
  assert.equal(report.checks.deposit.met, false);
  assert.equal(report.checks.storedAmount.met, false);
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

// Each fixture owns a separate bridge, discovery file and workshop. Overlap their real-time waits.
describe('end to end through the authenticated bridge', { concurrency: true }, () => {
  for (const [goal, settings] of [
    ['replenish my stone tools', { station: '2,64,1' }],
    ['make 16 charcoal', { station: '2,64,-1' }],
    ['build a small storage shed', { at: '-5,64,0' }],
    ['guard for 1 second', {}],
  ])
    test(goal, async (t) => {
      const { adapter, driver } = await fixture(t);
      const result = await runTask(adapter, goal, { storage: options.storage, ...settings });
      assert.equal(result.status, 'verified', result.reason);
      assert.equal(result.manualControl, true);
      if (result.guard) assert.ok(result.guard.samples >= 2 && result.guard.seconds >= 1);
      if (result.plan.tools) for (const name of result.plan.tools) assert.equal(heldCount(driver.inventory, name), 1);
      if (result.plan.criteria.smelt) assert.equal(heldCount(driver.inventory, 'minecraft:charcoal'), 16);
      if (result.plan.criteria.build) {
        assert.equal(result.plan.area.build.length, 38);
        assert.equal(driver.blockAt({ x: -4, y: 64, z: 0 }).name, 'minecraft:air');
        assert.equal(driver.blockAt({ x: -4, y: 66, z: 1 }).name, 'minecraft:cobblestone');
      }
    });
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

test('a preview binds the exact amounts, location, fuel and control session, even before the first move', async (t) => {
  const { adapter, harness } = await fixture(t);
  const state = await adapter.observe();
  const preview = planTask(gather, options, state);
  const code = approvalCode(preview);
  assert.match(code, /^[0-9a-f]{20}$/);
  assert.equal(approvalCode(planTask(gather, options, await adapter.observe())), code);
  for (const plan of [
    planTask('Gather and store 8 oak logs', options, state),
    planTask(gather, { ...options, storage: '4,64,4' }, state),
    planTask(gather, { ...options, protect: ['6,64,4:6,64,4'] }, state),
  ])
    assert.notEqual(approvalCode(plan), code);
  const smelt = { station: '2,64,-1', storage: options.storage };
  const fuel = planTask('make 3 charcoal', smelt, state);
  state.inventory.push({ name: 'minecraft:oak_planks', count: 4 });
  assert.notEqual(approvalCode(fuel), approvalCode(planTask('make 3 charcoal', smelt, state)));
  harness.request('/v1/stop');
  assert.notEqual(approvalCode(planTask(gather, options, await adapter.observe())), code);
  await assert.rejects(adapter.acquire({ task: preview.area, controlEpoch: preview.controlEpoch }), /Control changed/);
  await assert.rejects(runTask(adapter, gather, options, { approved: preview }), /plan changed/);
  assert.equal(harness.observe().mode, 'manual');
});

test('the bridge consumes each batch once and rejects attempts to change amounts or order', () => {
  const { area, steps } = planTask(gather, options, workshop().observe());
  const action = (type) => steps.find((step) => step.action.type === type).action;
  const collect = action('collect'),
    deposit = action('deposit');
  assert.throws(() => requireTaskAction(area, deposit), /amount/);
  assert.throws(() => requireTaskAction(area, { ...collect, count: 1 }), /amount/);
  requireTaskAction(area, collect);
  assert.throws(() => requireTaskAction(area, collect), /amount/);
  requireTaskAction(area, deposit);
  assert.throws(() => requireTaskAction(area, deposit), /amount/);
});

test('the task form includes all permitted blocks and costs and keeps a distant workstation in reach', () => {
  const { goal, options: form } = readDraft({
    goal: 'Replenish my stone tools',
    storage: '-10,64,0',
    station: '10,64,0',
    protectStart: '2,64,9',
    protectEnd: '3,64,9',
    radius: '20',
  });
  const state = workshop().observe();
  const plan = planTask(goal, form, state);
  const rows = planLines(plan).join('\n');
  for (const message of [
    '-10,64,0',
    '10,64,0',
    '2,64,9 to 3,64,9',
    'Withdraw 7 cobblestone',
    '1 oak log',
    '3 cobblestone',
    'Damaged tools',
  ])
    assert.ok(rows.includes(message), message);
  assert.equal(plan.steps.filter((step) => step.action.type === 'home').length, 2);
  assert.deepEqual(
    plan.steps.slice(-2).map((step) => step.action.type),
    ['home', 'inspect_storage'],
  );
  assert.equal(readDraft({ goal, radius: '' }).options.radius, 24);
  for (const radius of ['24.0', '+24', '0x18', '5', '65']) assert.throws(() => readDraft({ goal, radius }), /digits/);
  assert.throws(() => readDraft({ goal, plotStart: '1,2,3' }), /both corners/);
  assert.throws(() => planTask(goal, { ...form, station: '20,64,0' }, state), /12 blocks/);
  state.player.position.x = 3;
  assert.throws(() => planTask(goal, form, state), /two blocks/);
});

test('F7 keeps the same limits as the CLI and rejects an invalid or ambiguous saved limit', () => {
  const draft = { goal: 'Make 3 charcoal', storage: options.storage, station: '2,64,-1' };
  const state = workshop().observe();
  state.inventory.push({ name: 'minecraft:oak_log', count: 4 }, { name: 'minecraft:coal', count: 1 });
  const form = readDraft({ ...draft, minutes: '7', keep: 'oak_log:4, minecraft:coal:1' });
  const plan = planTask(form.goal, form.options, state);
  assert.deepEqual(plan, planTask(draft.goal, { ...draft, minutes: 7, keep: ['oak_log:4', 'coal:1'] }, state));
  assert.deepEqual(plan.stock, [
    { name: 'minecraft:oak_log', count: 3 },
    { name: 'minecraft:coal', count: 1 },
  ]);
  const lines = planLines(plan).join('\n');
  assert.match(lines, /Limit 7 min/);
  assert.match(lines, /Keep at least 4 oak log, 1 coal/);
  for (const minutes of ['0', '121', '+8', '3.5', '5m', '0001', 1, null]) {
    assert.throws(() => readDraft({ ...draft, minutes }), /whole minutes/);
  }
  for (const keep of [
    'oak_log:0',
    'oak_log:-1',
    'oak_log:four',
    'oak_log:1,',
    'coal:1,minecraft:coal:2',
    'stick:2305',
    'bread:1',
    'cobblestone:1;coal:2',
    ' '.repeat(161),
    [],
    null,
  ]) {
    assert.throws(() => readDraft({ ...draft, keep }));
  }
  const defaults = readDraft({ ...draft, keep: '', minutes: '' });
  assert.deepEqual(planTask(defaults.goal, defaults.options, state), planTask(draft.goal, draft, state));
  assert.throws(() => planTask(form.goal, form.options, workshop().observe()), /Cannot reserve/);
});

test('complete F7 previews fit the bridge body and display with all five reserves', () => {
  const state = workshop().observe();
  const keep = ['oak_log', 'oak_planks', 'stick', 'cobblestone', 'coal'].map((id) => {
    state.inventory.push({ name: `minecraft:${id}`, count: 64 });
    return `minecraft:${id}:64`;
  });
  for (const goal of ['Replenish my stone tools', 'Build a small storage shed', 'Make 16 charcoal']) {
    const settings = { ...options, at: '-5,64,0', station: '2,64,1', protect: ['6,64,5:6,67,5'], keep };
    const plan = planTask(goal, settings, state);
    const lines = planLines(plan);
    const body = {
      action: 'preview',
      ticket: randomUUID(),
      area: plan.area,
      reserve: plan.reserve,
      minutes: plan.minutes,
      lines,
    };
    assert.ok(Buffer.byteLength(JSON.stringify(body)) <= 8192);
    assert.ok(lines.length <= 32 && lines.every((line) => line.length <= 200));
    assert.match(lines.join('\n'), /Keep at least 64 oak log, 64 oak planks, 64 stick, 64 cobblestone, 64 coal/);
  }
});

test('a loaded draft is previewed against current stock before the helper accepts its matching start', async (t) => {
  const { driver, adapter } = await fixture(t);
  driver.inventory.push({ slot: 1, name: 'minecraft:oak_log', count: 4 });
  const draft = {
    goal: 'Gather and store 8 oak logs',
    storage: options.storage,
    plotStart: '6,64,4',
    plotEnd: '9,67,7',
    minutes: '4',
    keep: 'oak_log:4',
  };
  const stop = new AbortController();
  const request = adapter.request.bind(adapter);
  let preview, report;
  adapter.request = async (path, body, signal) => {
    if (path === '/v1/state') return { ...(await request(path)), taskScreen: !preview };
    if (path !== '/v1/tasks') return request(path, body, signal);
    if (body.action === 'poll') return { request: preview ? 'run' : 'preview', draft: { ...draft }, ticket: 'fresh' };
    if (body.action === 'preview') preview = body;
    if (body.action === 'report') {
      report = body;
      stop.abort();
    }
    return {};
  };
  await play(adapter, { signal: stop.signal });
  assert.equal(preview.minutes, 4);
  assert.deepEqual(preview.reserve, { 'minecraft:oak_log': 4 });
  assert.match(report.status, /Verified/);
  assert.equal(heldCount(driver.inventory, 'minecraft:oak_log'), 4);
  assert.equal(heldCount(driver.chest.items, 'minecraft:oak_log'), 24);
});

test('a changed draft, stale ticket or lost reserve cannot start the previewed task', async () => {
  for (const change of ['draft', 'ticket', 'inventory', 'danger']) {
    const state = workshop().observe();
    state.inventory.push({ slot: 1, name: 'minecraft:oak_log', count: 4 });
    state.mode = 'manual';
    state.taskScreen = true;
    if (change === 'danger') state.player.health = 6;
    const draft = { goal: 'Guard for 1 second', keep: 'oak_log:4' };
    const stop = new AbortController();
    let preview,
      report,
      acquired = false;
    await play(
      {
        async request(_path, body) {
          if (body.action === 'poll')
            return {
              request: preview ? 'run' : 'preview',
              ticket: preview && change === 'ticket' ? 'old' : 'fresh',
              draft: preview && change === 'draft' ? { ...draft, keep: '' } : { ...draft },
            };
          if (body.action === 'preview') {
            preview = body;
            if (change === 'inventory') state.inventory.pop();
          }
          if (body.action === 'report') {
            report = body;
            stop.abort();
          }
        },
        async observe() {
          return state;
        },
        async acquire() {
          acquired = true;
          throw new Error('unexpected acquire');
        },
      },
      { signal: stop.signal },
    );
    assert.equal(acquired, false);
    if (change === 'danger') {
      assert.equal(preview, undefined);
      assert.match(report.status, /safety/);
    } else {
      assert.ok(preview);
      assert.match(report.status, change === 'inventory' ? /Cannot reserve/ : /Preview again/);
    }
  }
});

test('other wood and stone, saved fuel and existing charcoal are left alone', async (t) => {
  const { driver, adapter } = await fixture(t);
  const names = [
    'birch_log',
    'spruce_planks',
    'blackstone',
    'cobbled_deepslate',
    'charcoal',
    'coal',
    'oak_log',
    'oak_planks',
  ];
  for (const name of names)
    driver.inventory.push({ name: `minecraft:${name}`, slot: driver.inventory.length, count: 4 });
  const keep = ['oak_log:4', 'oak_planks:4', 'coal:4'];
  for (const [goal, station] of [
    ['make 3 charcoal', '2,64,-1'],
    ['make stone tools', '2,64,1'],
  ]) {
    const report = await runTask(adapter, goal, { storage: options.storage, station, keep });
    assert.equal(report.status, 'verified', report.reason);
    for (const name of names)
      assert.equal(heldCount(driver.inventory, `minecraft:${name}`), name === 'charcoal' ? 7 : 4, name);
  }
  assert.throws(() => planTask(gather, { ...options, keep: ['bread:1'] }, driver.observe()), /Food/);
  const toolPlan = planTask('Replenish my stone tools', {}, driver.observe());
  assert.match(toolPlan.steps[0].title, /without crafting/);
});

test('plot charcoal budgets only the oak shortfall for input and plank fuel', () => {
  const state = workshop().observe();
  state.inventory.push({ name: 'minecraft:oak_log', count: 6 }, { name: 'minecraft:charcoal', count: 16 });
  const plan = planTask('make 8 charcoal', { plot: options.plot, station: '2,64,-1' }, state);
  assert.equal(
    plan.steps.filter((step) => step.action.type === 'collect').reduce((n, step) => n + step.action.count, 0),
    4,
  );
  assert.equal(plan.area.fuel, 'minecraft:oak_planks');
});

test('Fabric checks for a hotbar axe or empty hand before offering a plot task', () => {
  const state = workshop().observe();
  state.backend = 'fabric';
  state.inventory = Array.from({ length: 9 }, (_, slot) => ({ slot, name: 'minecraft:stone_pickaxe', count: 1 }));
  assert.throws(() => planTask(gather, options, state), /hotbar/);
  state.inventory[0].name = 'minecraft:iron_axe';
  assert.doesNotThrow(() => planTask(gather, options, state));
  state.inventory.shift();
  assert.doesNotThrow(() => planTask(gather, options, state));
});

test('missing fuel permission refuses a charcoal batch without spending it', () => {
  const plan = planTask('Make 16 charcoal', { storage: options.storage, station: '2,64,-1' }, workshop().observe());
  const { area } = plan;
  const smelt = plan.steps.find(({ action }) => action.type === 'smelt').action;
  const { fuel } = area;
  area.batches = area.batches.slice(-1);
  delete area.fuel;
  assert.throws(() => requireTaskAction(area, smelt), /permissions/);
  area.fuel = fuel;
  requireTaskAction(area, smelt);
  assert.deepEqual(area.batches, []);
});

test('the panel helper survives an interrupted poll and can still receive a ticket', async () => {
  const stop = new AbortController();
  const sent = [];
  const adapter = {
    async request(_path, { action, ticket }) {
      sent.push(action);
      if (sent.length === 1) throw new Error('Connection reset.');
      if (action === 'poll') return { request: 'run', ticket: 'unknown' };
      assert.equal(ticket, 'unknown');
      stop.abort();
    },
  };
  await play(adapter, { signal: stop.signal });
  assert.deepEqual(sent, ['poll', 'poll', 'report']);
});

describe('guard safety checks', { concurrency: true }, () => {
  test('a guard cannot certify a different position from the one inspected for cover', async (t) => {
    const { adapter, driver } = await fixture(t);
    const execute = driver.execute.bind(driver);
    let inspected = 0;
    driver.execute = async (action, opts) => {
      const result = await execute(action, opts);
      if (action.type === 'inspect_blocks' && ++inspected === 2) driver.player.position.x = 1;
      return result;
    };
    const report = await runTask(adapter, 'Guard for 1 second');
    assert.equal(report.status, 'stopped');
    assert.match(report.reason, /moved during the final shelter check/);
    assert.equal(report.manualControl, true);
  });

  test('a hostile arriving during the last roof check prevents guard verification', async (t) => {
    const { adapter, driver } = await fixture(t);
    const execute = driver.execute.bind(driver);
    let inspected = 0;
    driver.execute = async (action, opts) => {
      const result = await execute(action, opts);
      if (action.type === 'inspect_blocks' && ++inspected === 2)
        driver.threats = [{ type: 'minecraft:zombie', x: 3, y: 64, z: 0, visible: true }];
      return result;
    };
    const report = await runTask(adapter, 'Guard for 1 second');
    assert.equal(inspected, 2);
    assert.equal(report.status, 'stopped');
    assert.match(report.reason, /danger/);
    assert.equal(report.manualControl, true);
  });

  test('guard can eat the last bread and ignores an occluded mob, then stops when a visible threat arrives', async (t) => {
    const { adapter, driver } = await fixture(t);
    driver.inventory[0].count = 1;
    driver.player.hunger = 15;
    driver.threats = [{ type: 'minecraft:zombie', x: 3, y: 64, z: 0, visible: false }];
    const report = await runTask(adapter, 'Guard for 1 second');
    assert.equal(report.status, 'verified', report.reason);
    assert.equal(driver.player.hunger, 20);
    assert.equal(heldCount(driver.inventory, 'minecraft:bread'), 0);
    driver.inventory[0].count = 1;
    const interrupted = await runTask(
      adapter,
      'Guard for 20 seconds',
      {},
      {
        progress(message) {
          if (message.startsWith('Guarding at home')) driver.threats[0].visible = true;
        },
      },
    );
    assert.equal(interrupted.status, 'stopped');
    assert.match(interrupted.reason, /danger/);
    assert.equal(interrupted.manualControl, true);
  });

  test('guard accepts a solid roof outside the build palette and checks cover over the actual player', async (t) => {
    const { driver, adapter } = await fixture(t);
    driver.built.set('0,67,0', 'minecraft:polished_andesite');
    const result = await runTask(
      adapter,
      'Guard for 2 seconds',
      {},
      {
        progress(line) {
          if (line.startsWith('Guarding at home')) driver.player.position.x = 1;
        },
      },
    );
    assert.equal(result.status, 'stopped');
    assert.ok(result.guard.samples >= 2);
    assert.match(result.reason, /roof/);
  });
});

test('partial work reports changes to the selected chest and outstanding work', async (t) => {
  const { adapter, driver } = await fixture(t);
  const execute = driver.execute.bind(driver);
  driver.execute = (action, opts) => {
    if (action.type === 'craft') throw new Error('Lost crafting table.');
    return execute(action, opts);
  };
  const report = await runTask(adapter, 'Make stone tools', { station: '2,64,1', storage: options.storage });
  assert.equal(report.status, 'stopped');
  assert.equal(report.lastObservedStorageChanges.find((s) => s.name === 'minecraft:cobblestone').delta, -7);
  assert.match(report.notice, /storage/);
  assert.match(report.remaining.join(' '), /pickaxe/);
});

test('a stop while a helper is sending the takeover refuses its late request without a lease', async (t) => {
  const { adapter, driver, harness } = await fixture(t);
  const request = adapter.request.bind(adapter);
  const queued = Promise.withResolvers(),
    resume = Promise.withResolvers();
  const before = driver.observe();
  let actions = 0;
  adapter.request = async (path, body, signal) => {
    if (body?.action === 'acquire_task') {
      queued.resolve();
      await resume.promise;
    }
    if (path === '/v1/actions') actions++;
    return request(path, body, signal);
  };
  const pending = runTask(adapter, gather, options);
  await queued.promise;
  await adapter.emergencyStop();
  resume.resolve();
  const report = await pending;
  assert.match(report.reason, /Control changed/);
  assert.equal(actions, 0);
  assert.equal(harness.owner, null);
  assert.equal(report.manualControl, true);
  assert.deepEqual(driver.observe(), before);
});

test('only a task harvest scales the collection budget per log', async (t) => {
  const { driver, harness } = await fixture(t);
  const id = randomUUID();
  const plan = planTask(gather, options, harness.observe());
  const durations = [];
  driver.execute = async (_action, { collectionTimeoutMs }) => {
    durations.push(collectionTimeoutMs);
  };
  const collect = plan.steps.find((s) => s.action.type === 'collect').action;
  for (const area of [null, plan.area]) {
    harness.acquire(id, area);
    harness.start(id, collect);
    await harness.task;
    harness.release();
  }
  assert.deepEqual(durations, [180000, 180000 + 64 * 5000]);
});

test('an occupied single-item slot cannot be merged with another tool to make space', async (t) => {
  const { driver, adapter } = await fixture(t);
  driver.chest.items = [{ name: 'minecraft:wooden_shovel', count: 27 }];
  const result = await runTask(adapter, gather, options);
  assert.match(result.reason, /too little room/);
  assert.deepEqual(result.inventoryChanges, []);
  assert.equal(driver.blockAt({ x: 6, y: 64, z: 4 }).name, 'minecraft:oak_log');
});

test('preview rejects a shed covering the saved home, its interior or the current player', () => {
  const state = workshop().observe();
  const plan = (at) => planTask('build a small storage shed', { storage: options.storage, at }, state);
  for (const at of ['0,64,0', '-1,64,-1', '0,65,0']) assert.throws(() => plan(at), /clear of your saved home/);
  state.player.position = { x: 1.8, y: 64, z: 0 };
  assert.throws(() => plan('2,64,0'), /clear of your saved home/);
});

test('bot start distance uses its fractional waypoint, while edits still use whole blocks', () => {
  const state = workshop().observe();
  state.home = { x: 0.9, y: 64, z: 0.9 };
  state.player.position = { x: 2.85, y: 64, z: 0.9 };
  assert.deepEqual(planTask(gather, options, state).area.home, { x: 0, y: 64, z: 0 });
  state.player.position.x = -1.2;
  assert.throws(() => planTask(gather, options, state), /two blocks/);
});

describe('accounting for extra materials', { concurrency: true }, () => {
  test('the survival meal precedes any storage action, and unrelated material loss prevents a verified report', async (t) => {
    const { driver, adapter } = await fixture(t);
    driver.player.hunger = 11;
    driver.inventory.push({ name: 'minecraft:spruce_planks', slot: 1, count: 2 });
    const execute = driver.execute.bind(driver);
    const seen = [];
    driver.execute = async (action, opts) => {
      seen.push(action.type);
      const result = await execute(action, opts);
      if (action.type === 'deposit') driver.inventory.find((s) => s.name === 'minecraft:spruce_planks').count--;
      return result;
    };
    const result = await runTask(adapter, gather, options);
    assert.deepEqual(seen.slice(0, 2), ['eat', 'inspect_storage']);
    assert.equal(result.checks.deposit.met, true);
    assert.equal(result.status, 'stopped');
    assert.deepEqual(result.checks.materials.mismatches, [
      { name: 'minecraft:spruce_planks', planned: 0, observed: -1 },
    ]);
  });

  test('a deposit larger than the preview cannot be reported as an exact match', async (t) => {
    const { driver, adapter } = await fixture(t);
    const execute = driver.execute.bind(driver);
    driver.execute = async (action, opts) => {
      const result = await execute(action, opts);
      if (action.type === 'deposit') driver.chest.items.find((s) => s.name === 'minecraft:oak_log').count++;
      return result;
    };
    const result = await runTask(adapter, gather, options);
    assert.equal(result.status, 'stopped');
    assert.deepEqual(result.checks.storedAmount, { met: false, requested: 64, observed: 65 });
  });

  test('unused oak fuel is allowed up to the budget but the input log must still be spent', async (t) => {
    const { driver, adapter } = await fixture(t);
    const goal = 'Make 1 charcoal',
      opts = { station: '2,64,-1' };
    const execute = driver.execute.bind(driver);
    let returned = 1;
    driver.execute = async (action, options) => {
      const result = await execute(action, options);
      if (action.type === 'smelt') driver.inventory.push({ name: 'minecraft:oak_log', slot: 4, count: returned });
      return result;
    };
    for (returned of [1, 2]) {
      driver.inventory = [{ slot: 0, name: 'minecraft:oak_log', count: 2 }];
      const preview = planTask(goal, opts, await adapter.observe());
      assert.match(planLines(preview).join('\n'), /1 oak log \+ up to 1 oak log/);
      const result = await runTask(adapter, goal, opts);
      assert.equal(result.status, returned === 1 ? 'verified' : 'stopped', result.reason);
      assert.equal(result.checks.materials.met, returned === 1);
      if (returned === 1) assert.deepEqual(result.checks.materials.unusedFuel, { name: 'minecraft:oak_log', count: 1 });
    }
  });

  test('loose oak and sticks stay with the player after an exact delivery via home', async (t) => {
    const { driver, adapter } = await fixture(t);
    const execute = driver.execute.bind(driver);
    driver.execute = async (action, opts) => {
      const result = await execute(action, opts);
      if (action.type === 'collect') {
        driver.inventory.push({ name: 'minecraft:oak_log', slot: 7, count: 2 });
        driver.inventory.push({ name: 'minecraft:stick', slot: 8, count: 3 });
      }
      if (action.type === 'deposit') driver.inventory.find((s) => s.name === 'minecraft:stick').count++;
      return result;
    };
    const result = await runTask(adapter, gather, options);
    assert.equal(result.status, 'verified', result.reason);
    assert.deepEqual(result.checks.materials.extraPickups, [
      { name: 'minecraft:oak_log', delta: 2 },
      { name: 'minecraft:stick', delta: 4 },
    ]);
    assert.deepEqual(result.storageChanges, [{ name: 'minecraft:oak_log', delta: 64 }]);
    const steps = result.plan.steps.map((step) => step.action.type);
    assert.deepEqual(steps.slice(1, 4), ['collect', 'home', 'deposit']);
  });

  test('a plot task cannot spend the incidental sticks it picked up while gathering wood', async (t) => {
    const { driver, adapter } = await fixture(t);
    const execute = driver.execute.bind(driver);
    driver.execute = async (action, opts) => {
      const result = await execute(action, opts);
      if (action.type === 'collect') driver.inventory.push({ name: 'minecraft:stick', slot: 8, count: 2 });
      if (action.item === 'minecraft:stone_shovel') driver.inventory.find((s) => s.name === 'minecraft:stick').count--;
      return result;
    };
    const result = await runTask(adapter, 'Make stone tools', { ...options, station: '2,64,1' });
    assert.equal(result.status, 'stopped');
    assert.deepEqual(result.checks.materials.mismatches, [{ name: 'minecraft:stick', planned: 4, observed: 3 }]);
  });
});
