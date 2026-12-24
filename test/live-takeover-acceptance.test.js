import test from 'node:test';
import assert from 'node:assert/strict';
import { LIFECYCLE_SCENARIOS } from '../src/lifecycle-scenarios.js';
import { buildMessages } from '../src/building.js';
import { REPLIES } from '../scripts/live-acceptance/console.js';
import { scenarios as shared } from '../scripts/live-acceptance/scenarios.js';
import {
  BUILD,
  escapeCancelledStorage,
  FIRST_LANE,
  HOLD,
  NOT_SCRIPTED,
  nothingResumed,
  probeAcquire,
  serverAddress,
  SMELT,
  STORAGE_STEP_DELAY_TICKS,
  takeoverIds,
  takeoverScenarios,
} from '../scripts/live-acceptance/takeover-scenarios.js';
import {
  clickCommands,
  clickTarget,
  directConnectionPoint,
  focusClientWindow,
  guiScale,
  KEYS,
  keyPressCommands,
  parseWindowGeometry,
  pressKey,
  startFakeModel,
  TakeoverSetupError,
  typeCommand,
  typeText,
} from '../scripts/live-acceptance/takeover-tools.js';
import { fabricClientArguments } from '../scripts/live-acceptance/processes.js';
import { buildPlan, formatPlan, main, parseOptions, summarize } from '../scripts/live-bot-acceptance.js';

const FABRIC = ['--backend', 'fabric'];

test('every scripted takeover scenario is a Fabric checklist item, and the rest are listed as not scripted', () => {
  const fabricChecklist = LIFECYCLE_SCENARIOS.filter((scenario) => scenario.manual.includes('fabric')).map(
    ({ id }) => id,
  );
  for (const id of takeoverIds) assert.ok(fabricChecklist.includes(id), id);
  assert.deepEqual(
    fabricChecklist.filter((id) => !takeoverIds.includes(id)),
    Object.keys(NOT_SCRIPTED),
  );
  assert.equal(new Set(takeoverIds).size, takeoverIds.length);
  for (const scenario of takeoverScenarios) {
    assert.deepEqual(scenario.backends, ['fabric']);
    assert.equal(scenario.takeover, true);
    assert.ok(!shared.some(({ id }) => id === scenario.id), `${scenario.id} collides with a shared scenario`);
  }
});

test('--takeover selects the Fabric checklist scenarios and only with the Fabric backend', () => {
  assert.throws(() => parseOptions(['--takeover']), /--takeover runs only with --backend fabric/);
  assert.throws(() => parseOptions(['--takeover', '--fast', ...FABRIC]), /Choose only one/);
  assert.throws(() => parseOptions(['--scenario', 'f8-idle']), /f8-idle runs only with --backend fabric/);
  assert.deepEqual(
    parseOptions(['--takeover', '--experimental', ...FABRIC]).scenarios.map(({ id }) => id),
    takeoverIds,
  );
  // Without --experimental the suite is what the packaged review requires: no smelt or build item.
  assert.deepEqual(
    parseOptions(['--takeover', ...FABRIC]).scenarios.map(({ id }) => id),
    takeoverIds.filter((id) => !id.includes('smelt') && !id.includes('build')),
  );
  assert.throws(() => parseOptions(['--experimental', '--scenario', 'f8-build', ...FABRIC]), /--experimental adds to/);
  assert.throws(() => parseOptions(['--experimental', '--scenario', 'f8-smelt', ...FABRIC]), /--experimental adds to/);
  // --fast stays the shared table on both backends; --all adds the takeover scenarios only on Fabric.
  const fast = parseOptions(['--fast', ...FABRIC]).scenarios;
  assert.ok(fast.length && fast.every((scenario) => !scenario.takeover));
  assert.ok(parseOptions(['--all']).scenarios.every((scenario) => !scenario.takeover));
  assert.deepEqual(
    parseOptions(['--all', '--experimental', ...FABRIC])
      .scenarios.filter((scenario) => scenario.takeover)
      .map(({ id }) => id),
    takeoverIds,
  );
  assert.deepEqual(
    parseOptions(['--scenario', 'death-goto', '--scenario', 'f8-idle', ...FABRIC]).scenarios.map(({ id }) => id),
    ['f8-idle', 'death-goto'],
  );
});

test('the takeover dry run lists each scenario with known console replies, its own lane, and cleanup', async () => {
  const plan = buildPlan(parseOptions(['--dry-run', '--takeover', '--experimental', ...FABRIC]));
  assert.deepEqual(
    plan.scenarios.map(({ id }) => id),
    takeoverIds,
  );
  const known = (command) => Object.hasOwn(REPLIES, /^(?:execute in \S+ run )?(\S+)/.exec(command)[1]);
  const lanes = new Set();
  for (const scenario of plan.scenarios) {
    const entry = takeoverScenarios.find(({ id }) => id === scenario.id);
    assert.ok(entry.lane >= FIRST_LANE && !shared.some(({ lane }) => lane === entry.lane));
    lanes.add(entry.lane);
    for (const command of [
      ...scenario.fixture,
      ...scenario.prepare,
      ...scenario.cleanup,
      ...scenario.verify,
      ...scenario.during,
    ])
      assert.ok(known(command), `${scenario.id}: ${command}`);
    assert.match(scenario.fixture[0], /^forceload add /);
    assert.match(scenario.cleanup.at(-1), /^forceload remove /);
    assert.ok(scenario.prepare.includes('clear LiveFabric'));
    assert.ok(scenario.verify.includes('data get entity LiveFabric Pos'));
    for (const text of scenario.release) assert.match(text, /^pre-check only \(Fabric development client\): RELEASE/);
    assert.ok(
      scenario.expect.some((text) => /^independently: /.test(text)),
      scenario.id,
    );
    // A cancel keeps its lease, so only a manual outcome lists the old lease's refusal.
    const manual = LIFECYCLE_SCENARIOS.find(({ id }) => id === scenario.id).expect.mode === 'manual';
    assert.equal(
      scenario.actions.some((text) => /old lease/.test(text)),
      manual,
      scenario.id,
    );
  }
  assert.equal(lanes.size, takeoverIds.length);
  const byId = Object.fromEntries(plan.scenarios.map((scenario) => [scenario.id, scenario]));
  assert.match(byId['f8-collect'].actions[1], /press F8$/);
  assert.match(byId['menu-collect'].actions[1], /press E/);
  assert.match(byId['menu-idle'].actions.join('\n'), /let the held model request answer, then after 3 s press Escape/);
  assert.match(byId['stop-goto'].actions[1], /mc-agent stop/);
  assert.match(byId['expiry-idle'].actions[0], /--ollama <loopback stand-in>/);
  assert.match(byId['expiry-idle'].actions[1], /SIGSTOP/);
  assert.match(byId['expiry-goto'].actions[1], /SIGKILL/);
  assert.deepEqual(byId['death-goto'].during, ['kill LiveFabric']);
  assert.deepEqual(byId['disconnect-collect'].during, ['kick LiveFabric']);
  assert.ok(byId['disconnect-collect'].cleanup.every((command) => !command.includes('LiveFabric')));
  assert.match(
    byId['disconnect-collect'].actions.join('\n'),
    /Tab and Enter on the disconnect screen.*Direct Connection/,
  );
  assert.match(byId['disconnect-collect'].actions.at(-1), /explicitly started session runs wait 1/);
  assert.ok(byId['disconnect-collect'].expect.some((text) => /after rejoining/.test(text)));
  assert.ok(!byId['disconnect-collect'].expect.some((text) => /not scripted/.test(text)));
  assert.match(byId['dimension-goto'].during[0], /^execute in minecraft:the_nether run tp LiveFabric /);
  assert.ok(byId['f8-eat'].fixture.includes('difficulty easy'));
  assert.ok(byId['f8-eat'].cleanup.includes('difficulty peaceful'));
  assert.ok(byId['f8-deposit'].prepare.includes('give LiveFabric minecraft:oak_log 320'));
  assert.equal(byId['f8-deposit'].verify.filter((command) => command.startsWith('data get block')).length, 2);
  assert.deepEqual(byId['inventory-full-collect'].during, ['give LiveFabric minecraft:dirt 64']);
  assert.deepEqual(byId['tool-loss-collect'].during, []);
  assert.ok(
    byId['tool-loss-collect'].prepare.includes('give LiveFabric minecraft:wooden_pickaxe[minecraft:damage=57] 1'),
  );
  assert.equal(byId['tool-loss-collect'].verify.filter((command) => /minecraft:cobblestone$/.test(command)).length, 5);
  assert.ok(byId['tool-loss-collect'].verify.some((command) => command.startsWith('execute if entity @e[type=item,')));
  assert.match(byId['tool-loss-collect'].actions[1], /first cobblestone is held.*nothing is sent: the pickaxe breaks/);
  assert.match(byId['tool-loss-collect'].actions.at(-1), /the same lease then runs wait 1/);
  // Smelt: one furnace, six logs, and the furnace block entity among the independent reads.
  const smelts = ['f8-smelt', 'menu-smelt-close', 'stop-smelt', 'cancel-smelt', 'expiry-smelt'];
  for (const id of smelts) {
    const scenario = byId[id];
    assert.equal(scenario.fixture.filter((command) => / minecraft:furnace\[facing=west\]$/.test(command)).length, 1);
    assert.ok(scenario.prepare.includes('give LiveFabric minecraft:oak_log 6'), id);
    assert.equal(scenario.verify.filter((command) => /^data get block .* Items$/.test(command)).length, 1, id);
    assert.match(scenario.release[0], /RELEASE\.md has no box for this: smelt is experimental/);
    assert.match(scenario.actions.join('\n'), /furnace has finished another item on its own/);
    assert.ok(scenario.expect.some((text) => /nothing more taken from or put into the furnace/.test(text)));
    assert.ok(scenario.expect.some((text) => /every input item is accounted for/.test(text)));
  }
  assert.match(byId['f8-smelt'].actions[0], /^bridge: smelt charcoal 3 with 6 oak logs held/);
  assert.match(byId['f8-smelt'].actions[1], /first charcoal is held.*press F8$/);
  assert.match(byId['menu-smelt-close'].actions[1], /furnace loaded.*press Escape/);
  assert.match(byId['stop-smelt'].actions[1], /mc-agent stop/);
  assert.match(byId['cancel-smelt'].actions.at(-1), /the same lease then runs wait 1/);
  assert.equal(byId['expiry-smelt'].actions[0], 'second process: mc-agent smelt charcoal 3');
  assert.match(byId['expiry-smelt'].actions[1], /SIGSTOP/);
  // Build: an empty 8 by 2 wall two blocks east, exactly 16 cobblestone held, and every wall cell among the reads.
  const builds = ['f8-build', 'menu-build', 'stop-build', 'cancel-build', 'expiry-build'];
  for (const id of builds) {
    const scenario = byId[id];
    assert.ok(scenario.prepare.includes('give LiveFabric minecraft:cobblestone 16'), id);
    assert.equal(
      scenario.verify.filter((command) => /^execute if block .* minecraft:cobblestone$/.test(command)).length,
      16,
    );
    assert.match(scenario.release[0], /RELEASE\.md has no box for this: build is experimental/);
    assert.match(
      scenario.actions[0],
      /^client JVM: -Dminecraftagent\.storageStepDelayTicks=20 \(the same pacing holds each build placement/,
    );
    assert.ok(scenario.expect.some((text) => /no further blocks placed/.test(text)));
    assert.ok(scenario.expect.some((text) => /exactly the K listed cells hold cobblestone/.test(text)));
  }
  const { corner } = takeoverScenarios
    .find((entry) => entry.id === 'f8-build')
    .plan({ bot: 'LiveFabric', lane: takeoverScenarios.find((entry) => entry.id === 'f8-build').lane }).points;
  assert.equal(
    byId['f8-build'].actions[1],
    `bridge: build cobblestone wall 8 2 at ${corner.x} ${corner.y} ${corner.z} (16 empty cells two blocks east) with exactly 16 cobblestone held`,
  );
  assert.match(byId['f8-build'].actions[2], /first block in place.*press F8$/);
  assert.match(byId['menu-build'].actions.join('\n'), /after 3 s, press Escape to close the screen/);
  assert.match(byId['stop-build'].actions[2], /mc-agent stop/);
  assert.match(byId['cancel-build'].actions.at(-1), /the same lease then runs wait 1/);
  assert.match(
    byId['expiry-build'].actions[1],
    /^second process: mc-agent build cobblestone wall 8 2 --at -?\d+ -60 0$/,
  );
  assert.match(byId['expiry-build'].actions[2], /SIGSTOP/);
  const text = formatPlan(plan);
  for (const id of takeoverIds) assert.ok(text.includes(`[${id}]`), id);
  assert.match(text, /never evidence for a RELEASE\.md box/);

  const printed = [];
  assert.equal(
    await main(['--dry-run', '--json', '--takeover', '--experimental', ...FABRIC], { print: (t) => printed.push(t) }),
    0,
  );
  assert.deepEqual(
    JSON.parse(printed[0]).scenarios.map(({ id }) => id),
    takeoverIds,
  );
  const warned = [];
  assert.equal(await main(['--takeover'], { warn: (t) => warned.push(t) }), 2);
  assert.match(warned.join('\n'), /--backend fabric/);
});

test('key presses focus the client window and press through xdotool', () => {
  assert.deepEqual(keyPressCommands('f8'), {
    search: ['xdotool', 'search', '--onlyvisible', '--name', '^Minecraft'],
    press: null,
  });
  assert.deepEqual(keyPressCommands('f8', 4194311).press, ['xdotool', 'windowfocus', '4194311', 'key', 'F8']);
  assert.deepEqual(keyPressCommands('escape', '7').press.at(-1), 'Escape');
  assert.deepEqual(keyPressCommands('inventory', '7').press.at(-1), 'e');
  assert.equal(keyPressCommands('tasks', '7').press.at(-1), 'F7');
  assert.equal(keyPressCommands('saveTask', '7').press.at(-1), 'ctrl+s');
  assert.equal(keyPressCommands('savedTasks', '7').press.at(-1), 'ctrl+o');
  assert.equal(keyPressCommands('startTask', '7').press.at(-1), 'ctrl+Return');
  assert.deepEqual(Object.keys(KEYS), [
    'tasks',
    'saveTask',
    'savedTasks',
    'startTask',
    'f8',
    'escape',
    'inventory',
    'tab',
    'enter',
  ]);
  assert.throws(() => keyPressCommands('f9'), /Unknown key "f9"/);
});

test('pressKey finds the window, then focuses it and presses in one xdotool call', async () => {
  const calls = [];
  const execFileImpl = (command, args, options, callback) => {
    calls.push([command, ...args]);
    assert.ok(options.timeout > 0);
    callback(null, args[0] === 'search' ? '4194311\n4194399\n' : '', '');
  };
  assert.deepEqual(await pressKey('f8', { env: { DISPLAY: ':99' }, execFileImpl }), {
    key: 'f8',
    keysym: 'F8',
    window: '4194311',
    display: ':99',
  });
  assert.deepEqual(calls, [
    ['xdotool', 'search', '--onlyvisible', '--name', '^Minecraft'],
    ['xdotool', 'windowfocus', '4194311', 'key', 'F8'],
  ]);

  await assert.rejects(pressKey('f8', { env: {}, execFileImpl }), /\$DISPLAY is unset.*boat-check/);
  const missing = (_command, _args, _options, callback) =>
    callback(Object.assign(new Error('spawn xdotool ENOENT'), { code: 'ENOENT' }), '', '');
  await assert.rejects(pressKey('f8', { env: { DISPLAY: ':99' }, execFileImpl: missing }), /xdotool is not installed/);
  const none = (_command, _args, _options, callback) =>
    callback(Object.assign(new Error('exit 1'), { code: 1 }), '', '');
  await assert.rejects(
    pressKey('escape', { env: { DISPLAY: ':99' }, execFileImpl: none }),
    (error) => /No visible window/.test(error.message) && !(error instanceof TakeoverSetupError),
  );
  const failing = (_command, args, _options, callback) =>
    args[0] === 'search'
      ? callback(null, '5\n', '')
      : callback(Object.assign(new Error('exit 1'), { code: 1 }), '', 'BadWindow');
  await assert.rejects(
    pressKey('escape', { env: { DISPLAY: ':99' }, execFileImpl: failing }),
    /xdotool windowfocus 5 key Escape failed: BadWindow/,
  );
});

test('keyboard preflight verifies X input focus without pressing a key and preserves display errors', async () => {
  const env = { DISPLAY: ':99' };
  const commands = [];
  let focused = '123';
  const execFileImpl = (_command, args, options, callback) => {
    commands.push(args);
    assert.equal(options.timeout, 10_000);
    callback(null, args[0] === 'search' ? '123\n' : focused, '');
  };
  assert.deepEqual(await focusClientWindow({ env, execFileImpl }), { display: ':99', window: '123' });
  assert.deepEqual(commands[0], ['search', '--sync', '--onlyvisible', '--name', '^Minecraft']);
  assert.deepEqual(commands[1], ['windowfocus', '--sync', '123', 'getwindowfocus', '-f']);
  focused = '456';
  await assert.rejects(
    focusClientWindow({ env, execFileImpl }),
    /display :99: expected focus on window 123, found 456/,
  );
  const refused = (_command, _args, _options, callback) =>
    callback(Object.assign(new Error('exit 1'), { code: 1 }), '', 'Cannot open display');
  await assert.rejects(
    focusClientWindow({ env, execFileImpl: refused }),
    (error) => error instanceof TakeoverSetupError && /display :99: .*Cannot open display/.test(error.message),
  );
});

test('the model stand-in holds each planner request until it is told to answer', async () => {
  const model = await startFakeModel([{ type: 'goto', x: 1, y: 2, z: 3 }]);
  try {
    assert.match(model.url, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.equal((await fetch(`${model.url}/api/tags`)).status, 404);
    let answered = false;
    const response = fetch(`${model.url}/api/chat`, { method: 'POST', body: '{"model":"x"}' }).then((reply) => {
      answered = true;
      return reply.json();
    });
    for (let i = 0; i < 50 && model.requests() < 1; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(model.requests(), 1);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(answered, false);
    model.answer();
    const body = await response;
    assert.deepEqual(JSON.parse(body.message.content), { type: 'goto', x: 1, y: 2, z: 3 });
  } finally {
    await model.close();
  }
});

/** A fake client and server for one takeover scenario: `world` holds the bridge state the scenario observes. */
function fakeTakeover({ keyReaches = true, stopsMining = true } = {}) {
  let clock = 0;
  const world = { mode: 'manual', job: null, logs: 0, position: { x: 100.5, y: -60, z: 0.5 }, presses: [] };
  const checks = [];
  let pending = null;
  let lease = 0;
  const adapter = () => {
    const self = {
      leaseId: null,
      async execute(action) {
        self.leaseId = `lease-${++lease}`;
        world.mode = 'agent';
        world.lease = self.leaseId;
        if (action.type === 'wait') {
          world.mode = 'manual';
          return { status: 'completed', message: 'Wait finished.' };
        }
        world.job = { id: 'job-1', type: action.type, status: 'running', message: 'Started collect' };
        world.logs = 1;
        return new Promise((resolve, reject) => {
          pending = { resolve, reject };
        });
      },
      async cancel() {},
      async acquire() {},
      async request(_path, body) {
        if (body.leaseId !== world.lease || world.mode !== 'agent')
          throw new Error('Control was released or expired. Explicitly start a new session.');
        return { ok: true };
      },
      async close() {},
    };
    return self;
  };
  const ctx = {
    bot: 'LiveFabric',
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
      // Mining that was not stopped keeps adding logs.
      if (!stopsMining && world.job?.status === 'cancelled') world.logs++;
    },
    step: async (_name, fn) => fn(),
    note() {},
    check: (name, pass, detail) => checks.push({ name, pass: !!pass, detail }),
    connect: async () => adapter(),
    keys: {
      press: async (key) => {
        world.presses.push(key);
        if (!keyReaches || key !== 'f8') return { key };
        world.mode = 'manual';
        world.job = { ...world.job, status: 'cancelled', message: 'Control returned to the player with F8.' };
        pending?.reject(new Error('Control was returned to the player.'));
        return { key };
      },
    },
    bridge: {
      observe: async () => ({
        mode: world.mode,
        stopping: false,
        paused: false,
        job: world.job,
        inventory: world.logs ? [{ name: 'minecraft:oak_log', count: world.logs }] : [],
      }),
    },
    server: {
      position: async () => world.position,
      inventory: async () => (world.logs ? [{ id: 'minecraft:oak_log', count: world.logs }] : []),
      command: async () => 'ok',
    },
  };
  return { ctx, world, checks };
}

test('a scripted F8 takeover passes on matching bridge and server evidence and fails when it is missing', async () => {
  const scenario = takeoverScenarios.find(({ id }) => id === 'f8-collect');
  const plan = scenario.plan({ bot: 'LiveFabric', lane: scenario.lane });
  const good = fakeTakeover();
  await scenario.run(good.ctx, plan);
  assert.deepEqual(good.world.presses, ['f8']);
  assert.deepEqual(
    good.checks.filter((check) => !check.pass).map(({ name }) => name),
    [],
  );
  const names = good.checks.map(({ name }) => name);
  for (const expected of [
    /key press reached the game/,
    /mode becomes manual/,
    /job ends cancelled with a message matching/,
    /no further blocks broken/,
    /no further movement/,
    /old session cannot heartbeat or act/,
    /new session starts only when explicitly requested/,
  ])
    assert.ok(
      names.some((name) => expected.test(name)),
      String(expected),
    );

  const ignored = fakeTakeover({ keyReaches: false });
  await scenario.run(ignored.ctx, plan);
  const failed = ignored.checks.filter((check) => !check.pass).map(({ name }) => name);
  assert.ok(failed.some((name) => /key press reached the game/.test(name)));
  assert.ok(failed.some((name) => /mode becomes manual/.test(name)));

  const mining = fakeTakeover({ stopsMining: false });
  await scenario.run(mining.ctx, plan);
  assert.deepEqual(
    mining.checks.filter((check) => !check.pass).map(({ name }) => name),
    [
      'independently: no further blocks broken (`data get entity <player> Inventory` item counts stay the same 5 s apart)',
    ],
  );
});

test('tool-loss-collect passes when the worn pickaxe breaks and the server agrees, and fails if mining goes on', async () => {
  const scenario = takeoverScenarios.find(({ id }) => id === 'tool-loss-collect');
  const plan = scenario.plan({ bot: 'LiveFabric', lane: scenario.lane });
  const { x } = plan.origin;
  const MESSAGE = 'Collection stopped because no pickaxe remains. Inventory: 2/5. Returned to the starting point.';
  const run = async ({ breaks = true, keepsMining = false, east = 0, left = 0, message = MESSAGE } = {}) => {
    let clock = 0;
    const world = { mode: 'manual', job: null, cobblestone: 0, pickaxe: true, rowLeft: 5, ground: 0 };
    const checks = [];
    let pending = null;
    const adapter = () => {
      const self = {
        leaseId: null,
        async execute(action) {
          self.leaseId ??= 'lease-1';
          world.mode = 'agent';
          if (action.type === 'wait') return { status: 'completed', message: 'Wait finished.' };
          assert.deepEqual(action, { type: 'collect', block: 'cobblestone', count: 5 });
          world.job = { id: 'job-1', type: 'collect', status: 'running', message: 'Inventory: 1/5' };
          world.cobblestone = 1;
          world.rowLeft = 4;
          return new Promise((resolve, reject) => {
            pending = { resolve, reject };
          });
        },
        async close() {},
      };
      return self;
    };
    const ctx = {
      bot: 'LiveFabric',
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
        if (world.job?.status === 'running' && breaks) {
          world.cobblestone = 2 - left;
          world.ground = left;
          world.rowLeft = 3;
          world.pickaxe = false;
          world.job = { ...world.job, status: 'failed', message };
          pending.reject(new Error(message));
          // Mining that goes on after the failure shows between the reads 1 s and 5 s after it.
        } else if (keepsMining && ms === 5000) world.cobblestone++;
      },
      step: async (_name, fn) => fn(),
      note() {},
      check: (name, pass, detail) => checks.push({ name, pass: !!pass, detail }),
      connect: async () => adapter(),
      bridge: {
        observe: async () => ({
          mode: world.mode,
          stopping: false,
          paused: false,
          job: world.job,
          inventory: [{ name: 'minecraft:cobblestone', count: world.cobblestone }],
        }),
      },
      server: {
        position: async () => ({ x: x + 0.5 - east, y: -60, z: 0.5 }),
        inventory: async () => [
          ...(world.pickaxe ? [{ id: 'minecraft:wooden_pickaxe', count: 1 }] : []),
          ...(world.cobblestone ? [{ id: 'minecraft:cobblestone', count: world.cobblestone }] : []),
        ],
        testBlock: async (cell, block) => block === 'minecraft:cobblestone' && cell.z + 2 >= 5 - world.rowLeft,
        command: async (command) =>
          command.startsWith('execute if entity @e[type=item,') && world.ground
            ? `Test passed, count: ${world.ground}`
            : 'ok',
      },
    };
    await scenario.run(ctx, plan);
    return checks.filter((check) => !check.pass).map(({ name }) => name);
  };
  assert.deepEqual(await run(), []);
  const failed = await run({ breaks: false });
  assert.ok(failed.some((name) => /bridge shows the transition/.test(name)));
  assert.deepEqual(await run({ keepsMining: true }), [
    'independently: no further blocks broken (`data get entity <player> Inventory` item counts stay the same 5 s apart)',
  ]);
  // The reported return must agree with server Pos: a claimed return far from the start fails, an honest failure passes.
  const returnCheck =
    'the reported return agrees with server Pos (≤ 2.5 blocks from the start, or > 2 for a failed return)';
  assert.deepEqual(await run({ east: 6 }), [returnCheck]);
  const stranded = MESSAGE.replace('Returned to the starting point', 'Could not return to the starting point');
  assert.deepEqual(await run({ east: 6, message: stranded }), []);
  assert.deepEqual(await run({ message: stranded }), [returnCheck]);
  // A drop left on the ground fails (#112), even when the reported count matches the server.
  const dropCheck =
    'independently: no pickaxe is left, it mined exactly two of the five row blocks, the server holds both drops and none is left on the ground, and the reported count is the server cobblestone';
  assert.deepEqual(await run({ left: 1, message: MESSAGE.replace('2/5', '1/5') }), [dropCheck]);
});

test('expiry-deposit requires partial progress, item conservation and no work after resuming the CLI', async () => {
  const scenario = takeoverScenarios.find(({ id }) => id === 'expiry-deposit');
  const plan = scenario.plan({ bot: 'LiveFabric', lane: scenario.lane });
  const run = async ({ confirmed = 384, lost = 0, resumed = 0 } = {}) => {
    const { ctx, world, checks } = fakeTakeover();
    const { promise: exited, resolve } = Promise.withResolvers();
    world.logs = 768;
    ctx.server.items = async (cell) => {
      if (cell !== plan.containers[1] || world.logs === 768) return [];
      return [{ id: 'minecraft:oak_log', count: 768 - world.logs - lost }];
    };
    ctx.cli = {
      run: async () => ({ code: 0, stdout: JSON.stringify(await ctx.bridge.observe()) }),
      start(args) {
        assert.deepEqual(args, ['deposit', 'oak_log']);
        world.mode = 'agent';
        world.job = { id: 'job', type: 'deposit', status: 'running' };
        world.logs -= 64;
        return {
          exited,
          suspend() {
            world.logs -= 384;
            world.mode = 'manual';
            world.job = {
              ...world.job,
              status: 'cancelled',
              message: `Lease expired. Confirmed deposited: ${confirmed} of 768 oak_log. Up to 64 more unconfirmed.`,
            };
          },
          resume() {
            world.logs -= resumed;
            resolve({ code: 1 });
            return true;
          },
          async stop() {},
        };
      },
    };
    await scenario.run(ctx, plan);
    return checks.filter(({ pass }) => !pass).map(({ name }) => name);
  };
  assert.deepEqual(await run(), []);
  assert.match((await run({ confirmed: 512 }))[0], /unconfirmed batch/);
  assert.match((await run({ lost: 1 }))[0], /accounted for/);
  assert.match((await run({ resumed: 64 }))[0], /no further items/);
});

/**
 * A fake client, server and furnace for one smelt takeover scenario. The furnace smelts one log every 10 s of the
 * fake clock and burns a fuel log for every 15 s, as the real one does; a running smelt job takes each output.
 */
function fakeSmelt(plan, { keepsTaking = false, reports = (taken) => taken, loses = 0 } = {}) {
  const { x, y, z } = plan.points.furnace;
  let clock = 0;
  let lease = 0;
  let pending = null;
  const world = { mode: 'manual', job: null, logs: SMELT.logs, charcoal: 0, presses: [], stops: 0 };
  const furnace = { input: 0, fuel: 0, output: 0, cooked: 0, burning: 0 };
  const checks = [];
  let taking = keepsTaking;
  const progress = (taken) =>
    `Smelted ${taken} of 3 charcoal. The furnace at ${x} ${y} ${z} still holds the other ${3 - taken}, smelted or not, and any unburned fuel.`;
  const take = () => {
    world.charcoal += furnace.output;
    furnace.output = 0;
  };
  const tick = (ms) => {
    for (let left = ms; left > 0; left -= 100) {
      clock += 100;
      if (furnace.input > 0 && furnace.burning <= 0 && furnace.fuel > 0) {
        furnace.fuel--;
        furnace.burning = 15_000;
      }
      if (furnace.burning > 0) {
        furnace.burning -= 100;
        if (furnace.input > 0 && (furnace.cooked += 100) >= 10_000) {
          furnace.cooked = 0;
          furnace.input--;
          furnace.output++;
        }
      }
      if (furnace.output && (world.job?.status === 'running' || taking)) {
        take();
        if (world.job.status === 'running')
          world.job = { ...world.job, message: `Smelted ${world.charcoal} of 3 charcoal.` };
      }
    }
  };
  const interrupt = (reason, { mode = 'manual', error = 'Control was returned to the player.' } = {}) => {
    if (world.job?.status !== 'running') return;
    world.mode = mode;
    world.job = { ...world.job, status: 'cancelled', message: `${reason} ${progress(reports(world.charcoal))}` };
    furnace.input -= loses;
    pending?.reject(new Error(error));
  };
  const start = () => {
    world.mode = 'agent';
    world.job = {
      id: 'job-1',
      type: 'smelt',
      status: 'running',
      message: `Smelting 3 charcoal in the furnace at ${x} ${y} ${z}.`,
    };
    world.logs -= SMELT.count + SMELT.fuel;
    furnace.input = SMELT.count;
    furnace.fuel = SMELT.fuel;
  };
  const adapter = () => {
    const self = {
      leaseId: null,
      async execute(action) {
        if (action.type === 'wait') {
          // A new session's wait ends with control released; the cancelled session keeps its lease.
          if (!self.leaseId) world.lease = self.leaseId = `lease-${++lease}`;
          return { status: 'completed', message: 'Wait finished.' };
        }
        assert.deepEqual(action, { type: 'smelt', item: 'charcoal', count: 3 });
        world.lease = self.leaseId = `lease-${++lease}`;
        start();
        return new Promise((resolve, reject) => {
          pending = { resolve, reject };
        });
      },
      async cancel() {
        interrupt('Cancelled by agent.', { mode: 'agent', error: 'Cancelled by agent.' });
      },
      async request(_path, body) {
        if (body.leaseId !== world.lease || world.mode !== 'agent')
          throw new Error('Control was released or expired. Explicitly start a new session.');
        return { ok: true };
      },
      async close() {},
    };
    return self;
  };
  const stack = (Slot, id, count) => (count > 0 ? [{ Slot, id, count }] : []);
  const ctx = {
    bot: 'LiveFabric',
    now: () => clock,
    sleep: async (ms) => tick(ms),
    step: async (_name, fn) => fn(),
    note() {},
    check: (name, pass, detail) => checks.push({ name, pass: !!pass, detail }),
    connect: async () => adapter(),
    cliStop: async () => {
      world.stops++;
      interrupt('Emergency stop requested.');
      return { code: 0 };
    },
    keys: {
      press: async (key) => {
        world.presses.push(key);
        if (key === 'f8') interrupt('Control returned to the player with F8.');
        if (key === 'escape') interrupt('Furnace screen was closed or replaced. Control returned to the player.');
        return { key };
      },
    },
    bridge: {
      observe: async () => ({
        mode: world.mode,
        stopping: false,
        paused: false,
        job: world.job,
        inventory: [
          ...(world.logs ? [{ name: 'minecraft:oak_log', count: world.logs }] : []),
          ...(world.charcoal ? [{ name: 'minecraft:charcoal', count: world.charcoal }] : []),
        ],
      }),
    },
    server: {
      position: async () => ({ x: plan.points.start.x, y: -60, z: plan.points.start.z }),
      inventory: async () => [
        ...(world.logs ? [{ id: 'minecraft:oak_log', count: world.logs }] : []),
        ...(world.charcoal ? [{ id: 'minecraft:charcoal', count: world.charcoal }] : []),
      ],
      items: async (cell) => {
        assert.deepEqual(cell, plan.points.furnace);
        return [
          ...stack(0, 'minecraft:oak_log', furnace.input),
          ...stack(1, 'minecraft:oak_log', furnace.fuel),
          ...stack(2, 'minecraft:charcoal', furnace.output),
        ];
      },
      command: async () => 'ok',
    },
  };
  const keepTaking = () => {
    taking = true;
  };
  return { ctx, world, furnace, checks, start, interrupt, keepTaking };
}

const failures = (checks) => checks.filter((check) => !check.pass).map(({ name }) => name);
const SMELT_REPORTED = 'the job message reports the interrupted progress and the furnace that keeps the rest';
const SMELT_ACCOUNTED =
  'independently: the reported count is the charcoal the server inventory holds, and every other input item is in the furnace';
const SMELT_LEFT =
  'independently: the furnace finished another item on its own, and it stayed in the furnace while the inventory did not change';

test('smelt takeovers pass when the furnace keeps the rest, and fail on a wrong count, a lost item or a later take', async () => {
  const run = async (id, options) => {
    const scenario = takeoverScenarios.find((entry) => entry.id === id);
    const plan = scenario.plan({ bot: 'LiveFabric', lane: scenario.lane });
    const fake = fakeSmelt(plan, options);
    await scenario.run(fake.ctx, plan);
    return { ...fake, failed: failures(fake.checks), names: fake.checks.map(({ name }) => name) };
  };
  // F8 and stop interrupt after the first charcoal; Escape and cancel as soon as the furnace is loaded.
  const f8 = await run('f8-smelt');
  assert.deepEqual(f8.failed, []);
  assert.deepEqual(f8.world.presses, ['f8']);
  assert.match(f8.world.job.message, /^Control returned to the player with F8\. Smelted 1 of 3 charcoal\. /);
  assert.deepEqual([f8.world.charcoal, f8.world.logs], [1, 1]);
  for (const expected of [
    /mode becomes manual/,
    /job ends cancelled with a message matching/,
    /nothing more taken from or put into the furnace/,
    /started from an empty furnace with the six logs held/,
    /old session cannot heartbeat or act/,
    /new session starts only when explicitly requested/,
    SMELT_REPORTED,
    SMELT_ACCOUNTED,
    SMELT_LEFT,
    /after that item, mode is still manual/,
  ])
    assert.ok(
      f8.names.some((name) => (expected instanceof RegExp ? expected.test(name) : name === expected)),
      String(expected),
    );
  const closed = await run('menu-smelt-close');
  assert.deepEqual(closed.failed, []);
  assert.deepEqual(closed.world.presses, ['escape']);
  assert.match(closed.world.job.message, /Smelted 0 of 3 charcoal\. .* still holds the other 3, /);
  const stop = await run('stop-smelt');
  assert.deepEqual(stop.failed, []);
  assert.equal(stop.world.stops, 1);
  const cancel = await run('cancel-smelt');
  assert.deepEqual(cancel.failed, []);
  assert.equal(cancel.world.mode, 'agent');
  assert.ok(cancel.names.some((name) => /after that item, mode is still agent/.test(name)));
  assert.ok(cancel.names.some((name) => /same session can start its next action/.test(name)));

  // The message must carry the count the server holds.
  assert.deepEqual((await run('f8-smelt', { reports: (taken) => taken + 1 })).failed, [SMELT_ACCOUNTED, SMELT_LEFT]);
  assert.deepEqual((await run('f8-smelt', { reports: () => 3 })).failed, [SMELT_REPORTED, SMELT_ACCOUNTED, SMELT_LEFT]);
  // An input item that is in neither the inventory nor the furnace.
  assert.deepEqual((await run('stop-smelt', { loses: 1 })).failed, [SMELT_ACCOUNTED, SMELT_LEFT]);
  // An agent that goes on taking outputs after the transition.
  const taking = (await run('f8-smelt', { keepsTaking: true })).failed;
  assert.ok(taking.includes(SMELT_LEFT), taking.join('\n'));
});

test('expiry-smelt compares the suspended job with the server and requires that the resumed CLI takes nothing', async () => {
  const scenario = takeoverScenarios.find(({ id }) => id === 'expiry-smelt');
  const plan = scenario.plan({ bot: 'LiveFabric', lane: scenario.lane });
  const run = async ({ resumes = false, ...options } = {}) => {
    const fake = fakeSmelt(plan, options);
    const { ctx } = fake;
    const { promise: exited, resolve } = Promise.withResolvers();
    ctx.cli = {
      run: async () => ({ code: 0, stdout: JSON.stringify(await ctx.bridge.observe()) }),
      start(args) {
        assert.deepEqual(args, ['smelt', 'charcoal', '3']);
        fake.start();
        return {
          exited,
          suspend() {
            fake.interrupt('Lease expired. Control returned to the player.');
          },
          resume() {
            // A resumed CLI that went on would take the next output.
            if (resumes) fake.keepTaking();
            resolve({ code: 1 });
            return true;
          },
          async stop() {},
        };
      },
    };
    await scenario.run(ctx, plan);
    return failures(fake.checks);
  };
  assert.deepEqual(await run(), []);
  assert.deepEqual(await run({ reports: (taken) => taken + 1 }), [SMELT_ACCOUNTED, SMELT_LEFT]);
  const resumed = await run({ resumes: true });
  assert.ok(resumed.includes(SMELT_LEFT), resumed.join('\n'));
});

/**
 * A fake client and server for one build takeover scenario: a running build job places the next wall cell every second
 * of the fake clock (the 20-tick hold), bottom row first, and an interruption reports what it placed.
 */
function fakeBuild(plan, { keepsPlacing = false, reports = (placed) => placed, lists = (cells) => cells } = {}) {
  const { cells } = plan.points;
  const key = ({ x, y, z }) => `${x} ${y} ${z}`;
  let clock = 0;
  let lease = 0;
  let pending = null;
  let sinceLast = 0;
  const world = { mode: 'manual', job: null, held: BUILD.held, placed: [], presses: [], stops: 0, paused: false };
  const checks = [];
  let placing = keepsPlacing;
  const block = 'minecraft:cobblestone';
  const tick = (ms) => {
    for (let left = ms; left > 0; left -= 100) {
      clock += 100;
      if (!(world.job?.status === 'running' || (placing && world.job)) || world.placed.length >= cells.length) continue;
      if ((sinceLast += 100) < 1000) continue;
      sinceLast = 0;
      world.placed.push(cells[world.placed.length]);
      world.held--;
      if (world.job.status === 'running')
        world.job = { ...world.job, message: buildMessages.progress(world.placed.length, cells.length, block) };
    }
  };
  const interrupt = (reason, { mode = 'manual', error = 'Control was returned to the player.' } = {}) => {
    if (world.job?.status !== 'running') return;
    world.mode = mode;
    const placed = reports(world.placed.length);
    world.job = {
      ...world.job,
      status: 'cancelled',
      message: `${reason} ${buildMessages.interrupted({ placed, count: cells.length, block, remaining: cells.slice(placed) })}`,
      placed: lists(world.placed.map(({ x, y, z }) => ({ x, y, z }))),
    };
    pending?.reject(new Error(error));
  };
  const start = () => {
    world.mode = 'agent';
    world.job = { id: 'job-1', type: 'build', status: 'running', message: buildMessages.started(cells.length, block) };
  };
  const adapter = () => {
    const self = {
      leaseId: null,
      async execute(action) {
        if (action.type === 'wait') {
          if (!self.leaseId) world.lease = self.leaseId = `lease-${++lease}`;
          return { status: 'completed', message: 'Wait finished.' };
        }
        assert.deepEqual(action, {
          type: 'build',
          block: 'cobblestone',
          shape: 'wall',
          ...plan.points.corner,
          width: 8,
          height: 2,
        });
        world.lease = self.leaseId = `lease-${++lease}`;
        start();
        return new Promise((resolve, reject) => {
          pending = { resolve, reject };
        });
      },
      async cancel() {
        interrupt('Cancelled by agent.', { mode: 'agent', error: 'Cancelled by agent.' });
      },
      async request(_path, body) {
        if (body.leaseId !== world.lease || world.mode !== 'agent')
          throw new Error('Control was released or expired. Explicitly start a new session.');
        return { ok: true };
      },
      async close() {},
    };
    return self;
  };
  const holds = (cell) => world.placed.some((placed) => key(placed) === key(cell));
  const ctx = {
    bot: 'LiveFabric',
    now: () => clock,
    sleep: async (ms) => tick(ms),
    step: async (_name, fn) => fn(),
    note() {},
    check: (name, pass, detail) => checks.push({ name, pass: !!pass, detail }),
    connect: async () => adapter(),
    cliStop: async () => {
      world.stops++;
      interrupt('Emergency stop requested.');
      return { code: 0 };
    },
    keys: {
      press: async (key) => {
        world.presses.push(key);
        if (key === 'f8') interrupt('Control returned to the player with F8.');
        if (key === 'escape' && world.paused) world.paused = false;
        else if (key === 'escape' && world.job?.status === 'running') {
          world.paused = true;
          interrupt('A game menu was opened (pause menu). Control returned to the player.');
        }
        return { key };
      },
    },
    bridge: {
      observe: async () => ({
        mode: world.mode,
        stopping: false,
        paused: world.paused,
        job: world.job,
        inventory: world.held ? [{ name: block, count: world.held }] : [],
      }),
    },
    server: {
      position: async () => ({ x: plan.points.start.x, y: -60, z: plan.points.start.z }),
      inventory: async () => (world.held ? [{ id: block, count: world.held }] : []),
      testBlock: async (cell, id) => {
        assert.ok(cells.some((wall) => key(wall) === key(cell)));
        return id === block ? holds(cell) : id === 'minecraft:air' && !holds(cell);
      },
      command: async () => 'ok',
    },
  };
  const keepPlacing = () => {
    placing = true;
  };
  return { ctx, world, checks, start, interrupt, keepPlacing };
}

const BUILD_REPORTED = 'the job message reports the interrupted progress and names the cells left';
const BUILD_LISTED = 'the job lists exactly the placed cells, all of them wall cells';
const BUILD_AGREES =
  'independently: exactly the reported cells hold cobblestone, every other wall cell is air (the named cells left among them), and the rest is still held';
const BUILD_HALT = /^independently: no further blocks placed/;

test('build takeovers pass when the placed blocks match the report, and fail on a wrong count, wrong cells or a later block', async () => {
  const run = async (id, options) => {
    const scenario = takeoverScenarios.find((entry) => entry.id === id);
    const plan = scenario.plan({ bot: 'LiveFabric', lane: scenario.lane });
    const fake = fakeBuild(plan, options);
    await scenario.run(fake.ctx, plan);
    return { ...fake, failed: failures(fake.checks), names: fake.checks.map(({ name }) => name) };
  };
  const f8 = await run('f8-build');
  assert.deepEqual(f8.failed, []);
  assert.deepEqual(f8.world.presses, ['f8']);
  assert.match(
    f8.world.job.message,
    /^Control returned to the player with F8\. Placed 1 of 16 cobblestone\. 15 cells left: /,
  );
  assert.equal(f8.world.held, 15);
  for (const expected of [
    /mode becomes manual/,
    /job ends cancelled with a message matching/,
    BUILD_HALT,
    /started with every wall cell air and exactly 16 cobblestone held/,
    /old session cannot heartbeat or act/,
    /new session starts only when explicitly requested/,
    BUILD_REPORTED,
    BUILD_LISTED,
    BUILD_AGREES,
  ])
    assert.ok(
      f8.names.some((name) => (expected instanceof RegExp ? expected.test(name) : name === expected)),
      String(expected),
    );
  const menu = await run('menu-build');
  assert.deepEqual(menu.failed, []);
  assert.deepEqual(menu.world.presses, ['escape', 'escape']);
  assert.match(menu.world.job.message, /^A game menu was opened \(pause menu\)\. .* Placed 1 of 16 cobblestone\. /);
  const stop = await run('stop-build');
  assert.deepEqual(stop.failed, []);
  assert.equal(stop.world.stops, 1);
  const cancel = await run('cancel-build');
  assert.deepEqual(cancel.failed, []);
  assert.equal(cancel.world.mode, 'agent');
  assert.ok(cancel.names.some((name) => /same session can start its next action/.test(name)));

  // The message must carry the count the server shows, and the job the cells that hold the block.
  assert.deepEqual((await run('f8-build', { reports: (placed) => placed + 1 })).failed, [BUILD_LISTED, BUILD_AGREES]);
  assert.deepEqual((await run('f8-build', { reports: () => 0 })).failed, [BUILD_REPORTED, BUILD_LISTED, BUILD_AGREES]);
  const top = (cells) => cells.map((cell) => ({ ...cell, y: cell.y + 1 }));
  assert.deepEqual((await run('stop-build', { lists: top })).failed, [BUILD_AGREES]);
  // A build that goes on placing after the transition.
  const placing = (await run('f8-build', { keepsPlacing: true })).failed;
  assert.ok(placing.some((name) => BUILD_HALT.test(name)) && placing.includes(BUILD_AGREES), placing.join('\n'));
});

test('expiry-build compares the suspended job with the server and requires that the resumed CLI places nothing', async () => {
  const scenario = takeoverScenarios.find(({ id }) => id === 'expiry-build');
  const plan = scenario.plan({ bot: 'LiveFabric', lane: scenario.lane });
  const { corner } = plan.points;
  const run = async ({ resumes = false, ...options } = {}) => {
    const fake = fakeBuild(plan, options);
    const { ctx } = fake;
    const { promise: exited, resolve } = Promise.withResolvers();
    ctx.cli = {
      run: async () => ({ code: 0, stdout: JSON.stringify(await ctx.bridge.observe()) }),
      start(args) {
        assert.deepEqual(args, [
          'build',
          'cobblestone',
          'wall',
          '8',
          '2',
          '--at',
          ...[corner.x, corner.y, corner.z].map(String),
        ]);
        fake.start();
        return {
          exited,
          suspend() {
            fake.interrupt('Control lease expired; agent stopped responding.');
          },
          resume() {
            if (resumes) fake.keepPlacing();
            resolve({ code: 1 });
            return true;
          },
          async stop() {},
        };
      },
    };
    await scenario.run(ctx, plan);
    return failures(fake.checks);
  };
  assert.deepEqual(await run(), []);
  assert.deepEqual(await run({ reports: (placed) => placed + 1 }), [BUILD_LISTED, BUILD_AGREES]);
  const resumed = await run({ resumes: true });
  assert.ok(resumed.includes(BUILD_AGREES), resumed.join('\n'));
});

test('storage screen-close, emergency-stop and lease-expiry checks hold the screen open via a client property', () => {
  const paced = takeoverScenarios.filter((scenario) => scenario.storageStepDelayTicks);
  assert.deepEqual(
    paced.map(({ id }) => id),
    [
      'menu-storage-close',
      'menu-storage-close-withdraw',
      'stop-deposit',
      'stop-withdraw',
      'expiry-deposit',
      'expiry-withdraw',
      'f8-build',
      'menu-build',
      'stop-build',
      'cancel-build',
      'expiry-build',
    ],
  );
  for (const scenario of paced) {
    assert.equal(scenario.storageStepDelayTicks, STORAGE_STEP_DELAY_TICKS);
    assert.equal(scenario.expectedFailure, undefined);
    const steps = scenario.actions(scenario.plan({ bot: 'B', lane: scenario.lane }));
    assert.match(steps[0], /^client JVM: -Dminecraftagent\.storageStepDelayTicks=20 /);
  }
  assert.ok(takeoverScenarios.every((scenario) => !scenario.expectedFailure && !scenario.expectedChecks));
  const args = fabricClientArguments({ port: 1, account: 'A', gameDir: '/g', storageStepDelayTicks: 20 });
  assert.deepEqual(args.slice(-1), ['-PstorageStepDelayTicks=20']);
  assert.ok(!fabricClientArguments({ port: 1, account: 'A', gameDir: '/g' }).some((arg) => /storageStep/.test(arg)));
  assert.deepEqual(summarize({ scenarios: [{ status: 'pass' }] }), { pass: 1, fail: 0, skipped: 0, error: null });
});

test('a storage-close attempt counts only when Escape cancelled the same job', () => {
  const storage = /Storage screen was closed or replaced/i;
  const job = (message, extra = {}) => ({ id: 'job-1', status: 'cancelled', message, ...extra });
  const menu = (screen) => job(`A game menu was opened (${screen}). Control returned to the player.`);
  assert.ok(escapeCancelledStorage('job-1', menu('pause menu'), storage));
  assert.ok(escapeCancelledStorage('job-1', menu('pause'), storage));
  assert.ok(!escapeCancelledStorage('job-1', menu('GenericContainerScreen'), storage));
  assert.ok(!escapeCancelledStorage('job-1', menu('inventory'), storage));
  assert.ok(escapeCancelledStorage('job-1', job('Storage screen was closed or replaced.'), storage));
  // An unrelated cancellation, another job, a missing job, or one still running is not the explained failure.
  assert.ok(!escapeCancelledStorage('job-1', job('Cancelled by agent.'), storage));
  assert.ok(!escapeCancelledStorage('job-1', job('Storage screen was closed or replaced.', { id: 'job-2' }), storage));
  assert.ok(!escapeCancelledStorage('job-1', null, storage));
  assert.ok(!escapeCancelledStorage('job-1', { ...menu('pause menu'), status: 'running' }, storage));
  assert.ok(!escapeCancelledStorage(null, menu('pause menu'), storage));
});

/**
 * A fake client, server and proxy for the takeover-while-stopping scenarios. Holding the server's replies leaves the
 * agent's next container click unanswered (`pending`); a stop while it is pending shows `stopping` until released.
 */
function fakeHeldStop({ replyTooFast = false, gotoDuringHold = false, movesAfterStop = false } = {}) {
  let clock = 0;
  const world = {
    mode: 'manual',
    job: null,
    lease: null,
    pending: false,
    held: false,
    chest: 0,
    logs: 320,
    position: { x: 100.5, y: -60, z: 0.5 },
    stops: 0,
    proxyEvents: [],
    gotoArgs: null,
  };
  const checks = [];
  let interrupted = null;
  let gotoDone = null;
  const state = () => ({
    mode: world.mode,
    stopping: world.pending && world.mode === 'manual' && world.job?.status !== 'running',
    paused: false,
    job: world.job && { ...world.job },
    inventory: [{ name: 'minecraft:oak_log', count: world.logs }],
  });
  const refuseAcquire = () => {
    if (world.pending) throw new Error('Previous storage opening is still awaiting the server.');
    if (world.mode === 'agent') throw new Error('Another agent owns control. Stop it or press F8 first.');
  };
  const adapter = () => {
    const self = {
      leaseId: null,
      async execute(action) {
        refuseAcquire();
        self.leaseId = `lease-${action.type}`;
        world.lease = self.leaseId;
        world.mode = 'agent';
        world.job = { id: 'job-1', type: action.type, status: 'running', message: `Started ${action.type}` };
        // The first stack moves before the hold.
        world.logs -= 64;
        world.chest += 64;
        return new Promise((_resolve, reject) => {
          interrupted = reject;
        });
      },
      async request(path, body) {
        if (path === '/v1/control' && body.action === 'acquire') {
          refuseAcquire();
          return { ok: true };
        }
        if (path === '/v1/control' && body.action === 'release') return { ok: true };
        if (body.leaseId !== world.lease || world.mode !== 'agent')
          throw new Error('Control was released or expired. Explicitly start a new session.');
        return { ok: true };
      },
      async close() {},
    };
    return self;
  };
  const proxy = {
    pause(direction) {
      world.proxyEvents.push(`pause ${direction}`);
      world.held = true;
      // The agent clicks again within a tick; with the reply held, the opening stays unanswered.
      if (!replyTooFast) world.pending = true;
      return {};
    },
    resume(direction) {
      world.proxyEvents.push(`resume ${direction}`);
      world.held = false;
      world.pending = false;
      return { held: { toServer: 0, toClient: 512 } };
    },
    stats: () => ({ held: { toClient: world.held ? 512 : 0 } }),
  };
  const ctx = {
    bot: 'LiveFabric',
    proxy,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
      if (movesAfterStop && world.mode === 'manual' && world.job?.status === 'cancelled') world.chest++;
      if (gotoDone && !world.pending) {
        const [, x, y, z] = world.gotoArgs.map(Number);
        world.position = { x: x + 0.5, y, z: z + 0.5 };
        gotoDone({ code: 0, stdout: JSON.stringify({ type: 'goto', status: 'completed' }), stderr: '' });
        gotoDone = null;
      }
    },
    step: async (_name, fn) => fn(),
    note() {},
    check: (name, pass, detail) => checks.push({ name, pass: !!pass, detail }),
    connect: async () => adapter(),
    cliStop: async () => {
      world.stops++;
      world.mode = 'manual';
      world.lease = null;
      world.job = { ...world.job, status: 'cancelled', message: 'Emergency stop requested.' };
      interrupted?.(new Error('Control was returned to the player.'));
      return { code: 0, stdout: '{"ok":true}', stderr: '' };
    },
    cli: {
      start: (args) => {
        world.gotoArgs = args;
        if (gotoDuringHold) world.job = { id: 'job-2', type: 'goto', status: 'running', message: 'Started goto' };
        const exited = new Promise((resolve) => {
          gotoDone = resolve;
        });
        return { exited, output: () => ({ stdout: '', stderr: '' }), stop: async () => ({}) };
      },
    },
    bridge: { observe: async () => state() },
    server: {
      position: async () => world.position,
      inventory: async () => [{ id: 'minecraft:oak_log', count: world.logs }],
      items: async () => (world.chest ? [{ id: 'minecraft:oak_log', count: world.chest }] : []),
      command: async () => 'ok',
    },
  };
  return { ctx, world, checks };
}

const HELD_IDS = [
  'takeover-while-stopping-deposit',
  'takeover-while-stopping-withdraw',
  'takeover-while-stopping-craft',
];

test('the takeover-while-stopping items are scripted with the proxy and the dry run says how', () => {
  const plan = buildPlan(parseOptions(['--dry-run', '--takeover', ...FABRIC]));
  for (const id of HELD_IDS) {
    const scenario = plan.scenarios.find((entry) => entry.id === id);
    assert.ok(scenario, id);
    assert.equal(scenario.proxy, true);
    const actions = scenario.actions.join('\n');
    assert.match(actions, /hold the server's replies/);
    assert.match(actions, /refused as "awaiting the server"/);
    assert.match(actions, /mc-agent stop/);
    assert.match(actions, /mc-agent goto -?\d+ -60 -?\d+ \(three blocks west\)/);
    assert.match(actions, /capped at 8 s, under the 15 s keep-alive/);
    assert.match(actions, /old lease/);
  }
  const craft = plan.scenarios.find(({ id }) => id === 'takeover-while-stopping-craft');
  assert.ok(craft.prepare.includes('give LiveFabric minecraft:oak_planks 32'));
  assert.match(craft.actions[0], /^proxy: hold the server's replies to the client; then bridge: craft chest 4/);
  assert.ok(HOLD.clickMs + HOLD.newSessionMs < HOLD.maxMs && HOLD.maxMs < 15_000);
  assert.ok(plan.scenarios.every((scenario) => scenario.proxy === true));
  assert.match(formatPlan(plan), /pausable loopback TCP proxy/);
});

test('a held container reply shows stopping, keeps the new session waiting, and passes once it settles', async () => {
  const scenario = takeoverScenarios.find(({ id }) => id === 'takeover-while-stopping-deposit');
  const plan = scenario.plan({ bot: 'LiveFabric', lane: scenario.lane });
  assert.deepEqual(plan.points.near, { x: plan.origin.x - 3, y: plan.points.far.y, z: plan.origin.z });
  const good = fakeHeldStop();
  await scenario.run(good.ctx, plan);
  assert.deepEqual(
    good.checks.filter((check) => !check.pass).map(({ name }) => name),
    [],
  );
  assert.deepEqual(good.world.proxyEvents, ['pause toClient', 'resume toClient']);
  assert.equal(good.world.stops, 1);
  assert.deepEqual(good.world.gotoArgs, [
    'goto',
    ...[plan.points.near.x, plan.points.near.y, plan.points.near.z].map(String),
  ]);
  const names = good.checks.map(({ name }) => name);
  for (const expected of [
    /reply was held: a fresh acquire was refused as awaiting the server/,
    /showed stopping: true after the stop/,
    /job ends cancelled with a message matching \/Emergency stop requested\/i/,
    /while stopping is true a new session cannot start work/,
    /stopping clears once the released reply settles/,
    /no further items moved into the container/,
    /new session then starts work: mc-agent goto completes/,
    /old session cannot heartbeat or act/,
  ])
    assert.ok(
      names.some((name) => expected.test(name)),
      String(expected),
    );
});

test('a reply too fast to hold is reported as not observed, never as a pass', async () => {
  const scenario = takeoverScenarios.find(({ id }) => id === 'takeover-while-stopping-craft');
  const plan = scenario.plan({ bot: 'LiveFabric', lane: scenario.lane });
  const fast = fakeHeldStop({ replyTooFast: true });
  await scenario.run(fast.ctx, plan);
  const failed = fast.checks.filter((check) => !check.pass).map(({ name }) => name);
  assert.equal(failed.length, 1);
  assert.match(failed[0], /^not observed: /);
  // The craft holds the replies before it starts, and the hold is always released.
  assert.deepEqual(fast.world.proxyEvents, ['pause toClient', 'resume toClient']);
  assert.equal(fast.world.stops, 0);
});

test('a new session that starts work while stopping, or items that move after the stop, fail the scenario', async () => {
  const scenario = takeoverScenarios.find(({ id }) => id === 'takeover-while-stopping-withdraw');
  const plan = scenario.plan({ bot: 'LiveFabric', lane: scenario.lane });
  const early = fakeHeldStop({ gotoDuringHold: true });
  await scenario.run(early.ctx, plan);
  assert.ok(
    early.checks.some(
      (check) => !check.pass && /while stopping is true a new session cannot start work/.test(check.name),
    ),
  );
  const moving = fakeHeldStop({ movesAfterStop: true });
  await scenario.run(moving.ctx, plan);
  assert.ok(moving.checks.some((check) => !check.pass && /no further items taken from the container/.test(check.name)));
  assert.deepEqual(moving.world.proxyEvents, ['pause toClient', 'resume toClient']);
});

test('without the proxy the held-stop scenarios fail instead of running', async () => {
  const scenario = takeoverScenarios.find(({ id }) => id === 'takeover-while-stopping-deposit');
  const plan = scenario.plan({ bot: 'LiveFabric', lane: scenario.lane });
  const rig = fakeHeldStop();
  rig.ctx.proxy = null;
  await scenario.run(rig.ctx, plan);
  assert.deepEqual(
    rig.checks.map(({ name, pass }) => [name, pass]),
    [["the client joined through the runner's pausable proxy", false]],
  );
});

test('probeAcquire reports a refusal as awaiting the server and releases an accepted probe', async () => {
  const refusing = {
    request: async () => {
      throw new Error('Previous storage opening is still awaiting the server.');
    },
  };
  assert.deepEqual(await probeAcquire(refusing), {
    refused: true,
    awaiting: true,
    message: 'Previous storage opening is still awaiting the server.',
  });
  const busy = {
    request: async () => {
      throw new Error('Another agent owns control. Stop it or press F8 first.');
    },
  };
  assert.equal((await probeAcquire(busy)).awaiting, false);
  const calls = [];
  const accepting = {
    request: async (path, body) => {
      calls.push([path, body.action, body.leaseId]);
      return { ok: true };
    },
  };
  assert.deepEqual(await probeAcquire(accepting), { refused: false, awaiting: false });
  assert.deepEqual(
    calls.map(([path, action]) => [path, action]),
    [
      ['/v1/control', 'acquire'],
      ['/v1/control', 'release'],
    ],
  );
  assert.equal(calls[0][2], calls[1][2]);
});

test("the Direct Connection button is found from the window size and Minecraft's automatic GUI scale", () => {
  assert.equal(guiScale(854, 480), 2);
  assert.equal(guiScale(640, 480), 2);
  assert.equal(guiScale(639, 480), 1);
  assert.equal(guiScale(1920, 1080), 4);
  // 854 × 480 scales to 427 × 240, where the button spans x 163–263 and y 186–206.
  assert.deepEqual(directConnectionPoint({ width: 854, height: 480 }), { x: 426, y: 392, scale: 2 });
  assert.deepEqual(directConnectionPoint({ width: 1920, height: 1080 }), { x: 960, y: 904, scale: 4 });
  assert.deepEqual(parseWindowGeometry('WINDOW=4194311\nX=0\nY=0\nWIDTH=854\nHEIGHT=480\nSCREEN=0\n'), {
    width: 854,
    height: 480,
  });
  assert.throws(() => parseWindowGeometry('WINDOW=1\n'), /Could not read the client window size/);
  assert.deepEqual(clickCommands(7, { x: 426, y: 392 }), {
    geometry: ['xdotool', 'getwindowgeometry', '--shell', '7'],
    click: ['xdotool', 'windowfocus', '7', 'mousemove', '--window', '7', '426', '392', 'click', '1'],
  });
  assert.deepEqual(typeCommand(7, '127.0.0.1:40000'), [
    'xdotool',
    'windowfocus',
    '7',
    'key',
    'ctrl+a',
    'type',
    '--delay',
    '50',
    '127.0.0.1:40000',
  ]);
  assert.throws(() => typeCommand(7, 'a\nb'), /Only printable ASCII/);
});

test('clickTarget reads the window size before clicking, and typeText types into the focused field', async () => {
  const calls = [];
  const execFileImpl = (command, args, _options, callback) => {
    calls.push([command, ...args]);
    const out = { search: '4194311\n', getwindowgeometry: 'WINDOW=4194311\nWIDTH=854\nHEIGHT=480\n' }[args[0]] ?? '';
    callback(null, out, '');
  };
  const env = { DISPLAY: ':99' };
  assert.deepEqual(await clickTarget('direct-connection', { env, execFileImpl }), {
    target: 'direct-connection',
    window: '4194311',
    size: { width: 854, height: 480 },
    point: { x: 426, y: 392, scale: 2 },
    display: ':99',
  });
  assert.deepEqual(calls.splice(0), [
    ['xdotool', 'search', '--onlyvisible', '--name', '^Minecraft'],
    ['xdotool', 'getwindowgeometry', '--shell', '4194311'],
    ['xdotool', 'windowfocus', '4194311', 'mousemove', '--window', '4194311', '426', '392', 'click', '1'],
  ]);
  await typeText('127.0.0.1:40000', { env, execFileImpl });
  assert.deepEqual(calls.at(-1), typeCommand('4194311', '127.0.0.1:40000'));
  await assert.rejects(clickTarget('join', { env, execFileImpl }), /Unknown click target "join"/);
  await assert.rejects(clickTarget('direct-connection', { env: {}, execFileImpl }), /\$DISPLAY is unset/);
});

test('nothing resumed means manual control and at most the interrupted job, ended', () => {
  const cancelled = { id: 'job-1', status: 'cancelled', message: 'Disconnected or player died.' };
  assert.ok(nothingResumed('job-1', { mode: 'manual', stopping: false, job: cancelled }));
  assert.ok(nothingResumed('job-1', { mode: 'manual', stopping: false, job: null }));
  assert.ok(!nothingResumed('job-1', { mode: 'agent', stopping: false, job: cancelled }));
  assert.ok(!nothingResumed('job-1', { mode: 'manual', stopping: true, job: cancelled }));
  assert.ok(!nothingResumed('job-1', { mode: 'manual', job: { ...cancelled, status: 'running' } }));
  assert.ok(!nothingResumed('job-1', { mode: 'manual', job: { ...cancelled, id: 'job-2' } }));
  assert.ok(!nothingResumed('job-1', { mode: 'manual', job: { ...cancelled, status: 'failed' } }));
  assert.ok(!nothingResumed(null, { mode: 'manual', job: cancelled }));
  assert.ok(!nothingResumed('job-1', null));
  assert.equal(serverAddress({ proxy: { port: 40001 }, options: { port: 25565 } }), '127.0.0.1:40001');
  assert.equal(serverAddress({ proxy: null, options: { port: 25565 } }), '127.0.0.1:25565');
});

/** A fake client and server for disconnect-collect: a kick, then a rejoin through the client's screens. */
function fakeDisconnect({ rejoins = true, resumes = false } = {}) {
  let clock = 0;
  const world = {
    connected: true,
    online: true,
    mode: 'manual',
    lease: null,
    job: null,
    logs: 0,
    broken: 0,
    position: { x: 100.5, y: -60, z: 0.5 },
    input: [],
  };
  const checks = [];
  let interrupt = null;
  let leases = 0;
  let typed = false;
  const inWorld = () => {
    if (!world.connected) throw new Error('Enter a Minecraft world first.');
  };
  const adapter = () => {
    const self = {
      leaseId: null,
      async execute(action) {
        inWorld();
        self.leaseId = `lease-${++leases}`;
        world.lease = self.leaseId;
        world.mode = 'agent';
        if (action.type === 'wait') {
          world.mode = 'manual';
          world.lease = null;
          return { status: 'completed', message: 'Wait finished.' };
        }
        world.job = { id: 'job-1', type: action.type, status: 'running', message: 'Started collect' };
        world.logs = 1;
        world.broken = 1;
        return new Promise((_resolve, reject) => {
          interrupt = reject;
        });
      },
      async acquire() {
        inWorld();
      },
      async request(_path, body) {
        if (body.leaseId !== world.lease || world.mode !== 'agent')
          throw new Error('Control was released or expired. Explicitly start a new session.');
        return { ok: true };
      },
      async close() {},
    };
    return self;
  };
  const ctx = {
    bot: 'LiveFabric',
    options: { port: 25565 },
    proxy: { port: 40001, stats: () => ({ connections: world.online ? 2 : 1 }) },
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
      // A collect that is still running keeps breaking logs.
      if (world.job?.status === 'running' && world.connected) {
        world.logs++;
        world.broken++;
      }
    },
    step: async (_name, fn) => fn(),
    note() {},
    check: (name, pass, detail) => checks.push({ name, pass: !!pass, detail }),
    connect: async () => adapter(),
    keys: {
      press: async (key) => {
        world.input.push(key);
        if (key === 'enter' && typed && rejoins) {
          world.connected = true;
          world.online = true;
          if (resumes) world.job = { ...world.job, status: 'running' };
        }
        return { key };
      },
      click: async (target) => {
        world.input.push(`click ${target}`);
        return { target };
      },
      type: async (text) => {
        world.input.push(`type ${text}`);
        typed = true;
        return { typed: text };
      },
    },
    cli: {
      run: async (args) => {
        assert.deepEqual(args, ['job']);
        return { code: 0, stdout: JSON.stringify({ mode: world.mode, stopping: false, job: world.job }), stderr: '' };
      },
    },
    bridge: {
      observe: async () => ({
        connected: world.connected,
        player: world.connected ? { name: 'LiveFabric' } : null,
        mode: world.mode,
        stopping: false,
        paused: false,
        job: world.job && { ...world.job },
        inventory: world.logs ? [{ name: 'minecraft:oak_log', count: world.logs }] : [],
      }),
    },
    server: {
      position: async () => world.position,
      inventory: async () => (world.logs ? [{ id: 'minecraft:oak_log', count: world.logs }] : []),
      // The fake's tree cells are numbered by x; the first `broken` of them are gone.
      testBlock: async (cell) => cell.x >= world.broken,
      command: async (command) => {
        if (command === 'kick LiveFabric') {
          Object.assign(world, { connected: false, online: false, mode: 'manual', lease: null });
          world.job = { ...world.job, status: 'cancelled', message: 'Disconnected or player died.' };
          interrupt?.(new Error('Disconnected or player died.'));
          return 'Kicked LiveFabric: Kicked by an operator';
        }
        if (command === 'list')
          return world.online
            ? 'There are 1 of a max of 4 players online: LiveFabric'
            : 'There are 0 of a max of 4 players online: ';
        return 'ok';
      },
    },
  };
  return { ctx, world, checks };
}

test('disconnect-collect rejoins through the client screens and checks that nothing resumed', async () => {
  const scenario = takeoverScenarios.find(({ id }) => id === 'disconnect-collect');
  const plan = scenario.plan({ bot: 'LiveFabric', lane: scenario.lane });
  plan.points.trees = Array.from({ length: 18 }, (_, x) => ({ x, y: 0, z: 0 }));

  const good = fakeDisconnect();
  await scenario.run(good.ctx, plan);
  assert.deepEqual(
    good.checks.filter((check) => !check.pass).map(({ name }) => name),
    [],
  );
  assert.deepEqual(good.world.input, ['tab', 'enter', 'click direct-connection', 'type 127.0.0.1:40001', 'enter']);
  const names = good.checks.map(({ name }) => name);
  for (const expected of [
    /new session is refused with a message matching \/Enter a/,
    /mc-agent job at the disconnect screen/,
    /rejoined through the disconnect screen and the server list/,
    /after rejoining, mode stays manual and no job is started or resumed/,
    /independently after rejoining: no further movement/,
    /independently after rejoining: no further blocks broken/,
    /mc-agent job after rejoining/,
    /after rejoining, the old session still cannot heartbeat or act/,
    /new session starts only when explicitly requested and is then accepted/,
  ])
    assert.ok(
      names.some((name) => expected.test(name)),
      String(expected),
    );

  // A client that never gets back is "not observed", and no new session is tried.
  const stuck = fakeDisconnect({ rejoins: false });
  await scenario.run(stuck.ctx, plan);
  assert.deepEqual(
    stuck.checks.filter((check) => !check.pass).map(({ name }) => name),
    ['not observed: the client did not rejoin through the disconnect screen and the server list'],
  );
  assert.ok(!stuck.checks.some(({ name }) => /explicitly requested/.test(name)));

  // A collect that resumes after the rejoin fails the bridge, the independent reads and mc-agent job.
  const resumed = fakeDisconnect({ resumes: true });
  await scenario.run(resumed.ctx, plan);
  const failed = resumed.checks.filter((check) => !check.pass).map(({ name }) => name);
  for (const expected of [
    /after rejoining, mode stays manual and no job is started or resumed/,
    /independently after rejoining: no further blocks broken/,
    /mc-agent job after rejoining/,
  ])
    assert.ok(
      failed.some((name) => expected.test(name)),
      String(expected),
    );
});
