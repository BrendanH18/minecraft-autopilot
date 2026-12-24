import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import {
  parseSnbt,
  parseDataReply,
  stripLogPrefix,
  itemCount,
  itemTotals,
  toPosition,
} from '../scripts/live-acceptance/nbt-parse.js';
import { ServerConsole, REPLIES, CommandError } from '../scripts/live-acceptance/console.js';
import {
  scenarios,
  scenarioIds,
  laneOrigin,
  scriptedPlanner,
  interceptInference,
  depositCompleted,
  eatingAttempts,
  eatingGaps,
  SLOW_BREAD,
  WORN_PICKAXE,
} from '../scripts/live-acceptance/scenarios.js';
import {
  createRunDirectory,
  preflight,
  javaVersion,
  prepareServerDirectory,
  RUNTIME,
  serverProperties,
  ShutdownError,
  settle,
  startBot,
  startFabricClient,
  fabricClientArguments,
  prepareFabricGameDirectory,
  FABRIC_CLIENT_OPTIONS,
  startServer,
} from '../scripts/live-acceptance/processes.js';
import {
  parseOptions,
  buildPlan,
  createContext,
  formatPlan,
  runAcceptance,
  runScenario,
  main,
  formatSummary,
  WORLD_SETUP,
} from '../scripts/live-bot-acceptance.js';
import { TakeoverSetupError } from '../scripts/live-acceptance/takeover-tools.js';
import { ACCEPTANCE_GATES } from '../src/acceptance-gates.js';
import { smeltMessages } from '../src/smelting.js';
import { buildMessages } from '../src/building.js';

const LOG_PREFIX = '[12:34:56] [Server thread/INFO]: ';
const BOT = 'LiveBot';

test('takeover handles stay usable but their credentials never enter the saved scenario details', async () => {
  const record = { steps: [], observations: {}, checks: [] };
  const ctx = createContext({ record, options: { account: BOT }, deps: { now: () => 0 } });
  const handle = {
    adapter: { config: { token: 'private-token' }, leaseId: 'private-lease' },
    child: { spawnargs: ['private-argument'] },
    job: { status: 'running' },
  };
  const active = await ctx.step('start', () => handle);
  assert.equal(active, handle);
  assert.equal(active.adapter.config.token, 'private-token');
  assert.deepEqual(record.steps[0].detail, { job: { status: 'running' } });
  ctx.note('ticket', 'private-ticket');
  ctx.note('preview', { ticket: 'private-ticket', draft: { goal: 'private-goal' } });
  ctx.note('large', { config: active.adapter.config, lease: 'private-lease', message: 'x'.repeat(5000) });
  ctx.check('stopped', true, {
    next: { leaseId: 'private-lease', status: 'manual' },
    approvalCode: 'private-code',
    startWith: '--run --approve private-code',
  });
  assert.match(record.observations.large, /x+…$/);
  assert.equal(record.checks[0].next.status, 'manual');
  assert.doesNotMatch(JSON.stringify(record), /private-/);
});

test('SNBT parser reads realistic 1.21.1 data get values', () => {
  assert.deepEqual(
    parseSnbt('[{count: 8, Slot: 0b, id: "minecraft:oak_log"}, {Slot: 1b, id: "minecraft:cobblestone", count: 5}]'),
    [
      { count: 8, Slot: 0, id: 'minecraft:oak_log' },
      { Slot: 1, id: 'minecraft:cobblestone', count: 5 },
    ],
  );
  const named = parseSnbt(
    `[{components: {"minecraft:custom_name": '"Named Log"', "minecraft:enchantments": {levels: {"minecraft:efficiency": 5}}}, count: 1, Slot: 3b, id: "minecraft:iron_pickaxe"}]`,
  );
  assert.equal(named[0].components['minecraft:custom_name'], '"Named Log"');
  assert.equal(named[0].components['minecraft:enchantments'].levels['minecraft:efficiency'], 5);
  assert.deepEqual(parseSnbt('[163.5d, -50.0d, 0.5d]'), [163.5, -50, 0.5]);
  assert.deepEqual(parseSnbt('[I; 1, -2, 3, 4]'), [1, -2, 3, 4]);
  assert.deepEqual(parseSnbt('[I;]'), []);
  assert.deepEqual(parseSnbt('[]'), []);
  assert.deepEqual(parseSnbt('{}'), {});
  assert.deepEqual(parseSnbt('{a: 1.0E-5d, b: 20.0f, c: 3L, d: 7s, e: true, "odd key": "x \\"y\\" \\\\ z"}'), {
    a: 1e-5,
    b: 20,
    c: 3,
    d: 7,
    e: true,
    'odd key': 'x "y" \\ z',
  });
  assert.throws(() => parseSnbt('[1, 2'), SyntaxError);
  assert.throws(() => parseSnbt('{a: 1} trailing'), SyntaxError);
});

test('data get replies parse with block/entity prefixes; errors and other lines are not data', () => {
  const block = parseDataReply(
    `${LOG_PREFIX}418, -60, 0 has the following block data: [{count: 5, Slot: 0b, id: "minecraft:cobblestone"}]`,
  );
  assert.deepEqual(block, {
    kind: 'block',
    target: '418, -60, 0',
    value: [{ count: 5, Slot: 0, id: 'minecraft:cobblestone' }],
  });
  const empty = parseDataReply(`${LOG_PREFIX}418, -60, 0 has the following block data: []`);
  assert.deepEqual(empty.value, []);
  const pos = parseDataReply(`${LOG_PREFIX}LiveBot has the following entity data: [163.5d, -50.0d, 0.5d]`);
  assert.equal(pos.kind, 'entity');
  assert.deepEqual(toPosition(pos.value), { x: 163.5, y: -50, z: 0.5 });
  assert.equal(parseDataReply(`${LOG_PREFIX}The target block is not a block entity`), null);
  assert.equal(parseDataReply('No entity was found'), null);
  assert.equal(
    stripLogPrefix('\x1b[32m[12:00:00] [Server thread/INFO]: Done (1.0s)! For help, type "help"\r'),
    'Done (1.0s)! For help, type "help"',
  );
  assert.equal(stripLogPrefix('[12:00:00 INFO]: hello'), 'hello');
  const items = [
    { id: 'minecraft:oak_log', count: 8 },
    { id: 'oak_log', count: 4 },
    { id: 'minecraft:dirt', count: 1 },
  ];
  assert.equal(itemCount(items, 'oak_log'), 12);
  assert.equal(itemCount(null, 'oak_log'), 0);
  assert.deepEqual(itemTotals(items), { 'minecraft:oak_log': 12, 'minecraft:dirt': 1 });
  assert.throws(() => toPosition([1, 2]), /Expected a position/);
});

function fakeConsole() {
  const written = [];
  const serverConsole = new ServerConsole({ write: (text) => written.push(text) });
  return { serverConsole, written };
}

test('dimension-scoped setup commands match the nested command reply', async () => {
  const { serverConsole, written } = fakeConsole();
  const command = 'execute in minecraft:the_nether run fill 0 200 0 4 200 4 minecraft:stone';
  const reply = serverConsole.command(command, { timeoutMs: 1000 });
  await new Promise(setImmediate);
  assert.deepEqual(written, [`${command}\n`]);
  serverConsole.push(`${LOG_PREFIX}Successfully filled 25 blocks\n`);
  assert.equal(await reply, 'Successfully filled 25 blocks');
});

test('readiness waits for the "Done (" line split across chunks and records the version', async () => {
  const { serverConsole } = fakeConsole();
  const ready = serverConsole.ready({ timeoutMs: 1000 });
  serverConsole.push(
    `${LOG_PREFIX}Starting minecraft server version 1.21.1\n${LOG_PREFIX}Preparing level "world"\n${LOG_PREFIX}Do`,
  );
  serverConsole.push('ne (4.321s)! For help, type "help"\n');
  assert.match(await ready, /^Done \(4\.321s\)/);
  assert.equal(serverConsole.version, '1.21.1');
  // A readiness line printed before ready() is called still counts.
  assert.match(await serverConsole.ready({ timeoutMs: 10 }), /^Done/);
});

test('readiness fails on EULA refusal, process end, or timeout', async () => {
  const eula = fakeConsole().serverConsole;
  const waiting = eula.ready({ timeoutMs: 1000 });
  eula.push(
    '[12:00:00] [ServerMain/INFO]: You need to agree to the EULA in order to run the server. Go to eula.txt for more info.\n',
  );
  await assert.rejects(waiting, /agree to the EULA/);
  const ended = fakeConsole().serverConsole;
  const pending = ended.ready({ timeoutMs: 1000 });
  ended.end('server exited (1)');
  await assert.rejects(pending, /ended while waiting for server readiness.*exited \(1\)/);
  await assert.rejects(fakeConsole().serverConsole.ready({ timeoutMs: 20 }), /Timed out after 20 ms/);
});

test('commands are serialized, matched to their reply, and tolerate log noise', async () => {
  const { serverConsole, written } = fakeConsole();
  const first = serverConsole.command('tp LiveBot 1 2 3');
  const second = serverConsole.command('/give LiveBot minecraft:oak_log 4');
  await new Promise(setImmediate);
  assert.deepEqual(written, ['tp LiveBot 1 2 3\n']);
  serverConsole.push(
    `[12:00:00] [Server thread/WARN]: Can't keep up! Is the server overloaded? Running 2034ms or 40 ticks behind\n`,
  );
  serverConsole.push(`${LOG_PREFIX}LiveBot moved too quickly! 1.0,2.0,3.0\n`);
  serverConsole.push(`${LOG_PREFIX}Teleported LiveBot to 1.000000, 2.000000, 3.000000\n`);
  assert.match(await first, /^Teleported LiveBot/);
  await new Promise(setImmediate);
  assert.deepEqual(written, ['tp LiveBot 1 2 3\n', 'give LiveBot minecraft:oak_log 4\n']);
  serverConsole.push(`${LOG_PREFIX}Gave 4 [Oak Log] to LiveBot\n`);
  assert.match(await second, /^Gave 4/);
  const kill = serverConsole.command('kill @e[type=item,distance=..5]');
  await new Promise(setImmediate);
  serverConsole.push(`${LOG_PREFIX}No entity was found\n`);
  assert.equal(await kill, 'No entity was found');
  const clear = serverConsole.command('clear LiveBot');
  await new Promise(setImmediate);
  serverConsole.push(`${LOG_PREFIX}Removed 4 item(s) from player LiveBot\n`);
  assert.match(await clear, /^Removed 4 item/);
});

test('command errors leave the console usable, but a missing reply invalidates the queue', async () => {
  const { serverConsole, written } = fakeConsole();
  const bad = serverConsole.command('data get entity LiveBot Pos');
  await new Promise(setImmediate);
  serverConsole.push(`${LOG_PREFIX}No entity was found\n`);
  await assert.rejects(
    bad,
    (error) => error instanceof CommandError && /failed: No entity was found/.test(error.message),
  );
  const next = serverConsole.command('weather clear');
  await new Promise(setImmediate);
  serverConsole.push(`${LOG_PREFIX}Set the weather to clear\n`);
  assert.equal(await next, 'Set the weather to clear');
  const timeout = serverConsole.command('time set 1000', { timeoutMs: 20 });
  const afterTimeout = serverConsole.command('time set 2000');
  await Promise.all([
    assert.rejects(timeout, /Timed out after 20 ms waiting for a reply to "time set 1000"/),
    assert.rejects(afterTimeout, /ended before sending.*Timed out/),
  ]);
  await assert.rejects(serverConsole.command('say hello'), /No reply pattern is known for "say"/);
  await assert.rejects(serverConsole.command('say a\nstop'), /Invalid console command/);
  assert.ok(!written.some((text) => text.startsWith('say') || text.includes('stop')));
});

test('aborting an issued command rejects promptly and drains its reply before writing cleanup', async () => {
  const { serverConsole, written } = fakeConsole();
  const controller = new AbortController();
  const first = serverConsole.command('clear LiveBot', { signal: controller.signal });
  await new Promise(setImmediate);
  controller.abort(new Error('fixture interrupted'));
  await assert.rejects(first, /fixture interrupted/);
  const cleanup = serverConsole.command('clear LiveBot minecraft:dirt');
  await new Promise(setImmediate);
  assert.deepEqual(written, ['clear LiveBot\n']);
  serverConsole.push(`${LOG_PREFIX}Removed 4 item(s) from player LiveBot\n`);
  await new Promise(setImmediate);
  assert.deepEqual(written, ['clear LiveBot\n', 'clear LiveBot minecraft:dirt\n']);
  serverConsole.push(`${LOG_PREFIX}No items were found on player LiveBot\n`);
  assert.match(await cleanup, /^No items/);
});

test('aborted and closed-console commands are never written', async () => {
  const { serverConsole, written } = fakeConsole();
  const first = serverConsole.command('time set 1000');
  const controller = new AbortController();
  const queued = serverConsole.command('weather clear', { signal: controller.signal });
  controller.abort(new Error('fixture interrupted'));
  await assert.rejects(queued, /fixture interrupted/);
  await new Promise(setImmediate);
  serverConsole.push(`${LOG_PREFIX}Set the time to 1000\n`);
  await first;
  serverConsole.end('server stopped');
  await assert.rejects(serverConsole.command('weather clear'), /ended before sending.*server stopped/);
  assert.deepEqual(written, ['time set 1000\n']);
});

test('a console write failure detaches the listener and leaves subsequent commands usable', async () => {
  const { serverConsole, written } = fakeConsole();
  const write = serverConsole.write;
  serverConsole.write = () => {
    throw new Error('stdin failed');
  };
  await assert.rejects(serverConsole.command('weather clear'), /stdin failed/);
  assert.equal(serverConsole.listenerCount('line'), 0);
  assert.equal(serverConsole.listenerCount('end'), 0);
  serverConsole.write = write;
  const next = serverConsole.command('time set 1000');
  await new Promise(setImmediate);
  assert.deepEqual(written, ['time set 1000\n']);
  serverConsole.push(`${LOG_PREFIX}Set the time to 1000\n`);
  assert.equal(await next, 'Set the time to 1000');
});

test('block and entity data helpers parse replies; a missing Items path is empty, a non-container is an error', async () => {
  const { serverConsole } = fakeConsole();
  const items = serverConsole.blockData(418, -60, 0);
  await new Promise(setImmediate);
  serverConsole.push(
    `${LOG_PREFIX}418, -60, 0 has the following block data: [{count: 3, Slot: 1b, id: "minecraft:oak_log"}]\n`,
  );
  assert.equal(itemCount(await items, 'oak_log'), 3);
  const missing = serverConsole.blockData(418, -60, 0);
  await new Promise(setImmediate);
  serverConsole.push(`${LOG_PREFIX}Found no elements matching Items\n`);
  assert.deepEqual(await missing, []);
  const stone = serverConsole.blockData(1, 2, 3);
  await new Promise(setImmediate);
  serverConsole.push(`${LOG_PREFIX}The target block is not a block entity\n`);
  await assert.rejects(stone, /not a block entity/);
  const inventory = serverConsole.entityData('LiveBot', 'Inventory');
  await new Promise(setImmediate);
  serverConsole.push(`${LOG_PREFIX}LiveBot has the following entity data: []\n`);
  assert.deepEqual(await inventory, []);
});

test('dry-run plan covers every scenario with known reply patterns, separated lanes, and cleanup', () => {
  const plan = buildPlan(parseOptions(['--dry-run', '--all', '--experimental']));
  assert.deepEqual(
    plan.scenarios.map((scenario) => scenario.id),
    scenarioIds,
  );
  assert.ok(
    plan.serverProperties.includes('online-mode=false') &&
      plan.serverProperties.includes('server-ip=127.0.0.1') &&
      plan.serverProperties.includes('spawn-protection=0') &&
      plan.serverProperties.includes('max-tick-time=-1'),
  );
  assert.match(
    plan.botCommand,
    /src\/cli\.js --bridge \S+\.runtime\/live-acceptance\/run-XXXXXX\/bridge\.json server --host 127\.0\.0\.1 --port 25566 --account LiveBot --auth offline --version 1\.21\.1/,
  );
  assert.equal(plan.serverLog, join(plan.serverDirectory, 'server.out'));
  assert.equal(plan.resultsFile, join(dirname(plan.serverDirectory), 'results.json'));
  const known = (command) => Object.hasOwn(REPLIES, command.split(/\s+/)[0]);
  for (const command of WORLD_SETUP) assert.ok(known(command), command);
  const lanes = new Set();
  for (const scenario of plan.scenarios) {
    lanes.add(scenarios.find((entry) => entry.id === scenario.id).lane);
    for (const list of ['fixture', 'prepare', 'cleanup', 'verify', 'actions', 'expect', 'release'])
      assert.ok(scenario[list].length, `${scenario.id} ${list}`);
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
    assert.ok(
      scenario.cleanup.some((command) => /^fill .* (?:minecraft:)?air$/.test(command)),
      `${scenario.id} removes its fixture`,
    );
    assert.ok(
      scenario.prepare.includes(`clear ${BOT}`) && scenario.prepare.some((command) => command.startsWith(`tp ${BOT} `)),
    );
    assert.ok(
      scenario.verify.includes(`data get entity ${BOT} Pos`) &&
        scenario.verify.includes(`data get entity ${BOT} Inventory`),
    );
    if (scenario.points.chest) assert.ok(scenario.verify[0].startsWith('data get block '));
  }
  assert.equal(lanes.size, scenarios.length);
  assert.ok(Math.abs(laneOrigin(1).x - laneOrigin(0).x) >= 64, 'lanes are beyond the 48-block collection search');
  assert.equal(plan.scenarios.find((scenario) => scenario.id === 'stale-removal-model').willSkip, true);
  const text = formatPlan(plan);
  for (const id of scenarioIds) assert.ok(text.includes(`[${id}]`));
  assert.match(text, /awaits the done decision: > data remove block \d+ -60 0 Items/);
  assert.match(text, /awaits the done decision: > setblock \d+ -59 0 stone/);
  assert.match(text, /mining_fatigue/);
  const craft = plan.scenarios.find((scenario) => scenario.id === 'craft-bootstrap');
  assert.equal(
    craft.verify.filter((command) => /^execute if block -?\d+ -60 -?\d+ minecraft:crafting_table$/.test(command))
      .length,
    8,
  );
  assert.match(text, /bridge: craft stone_pickaxe 1 \(no table within 16 blocks/);
  const missing = plan.scenarios.find((scenario) => scenario.id === 'craft-missing-ingredients');
  assert.ok(missing.prepare.includes(`give ${BOT} minecraft:oak_log 2`));
  assert.deepEqual(missing.actions, ['bridge: craft oak_planks 12']);
  const full = plan.scenarios.find((scenario) => scenario.id === 'craft-full-inventory');
  assert.ok(full.prepare.includes(`give ${BOT} minecraft:oak_log 2`));
  assert.ok(full.prepare.includes(`give ${BOT} minecraft:cobblestone ${35 * 64}`));
  assert.deepEqual(full.actions, ['bridge: craft oak_planks 4']);
  assert.match(
    text,
    /\[withdraw\][\s\S]*setblock \d+ -60 0 minecraft:chest\[facing=west\]\{Items:\[\{Slot:0b,id:"minecraft:oak_log",count:20\}/,
  );
  const omitted = plan.scenarios.find((scenario) => scenario.id === 'withdraw-omitted');
  assert.match(omitted.actions[0], /^bridge: withdraw oak_log \(no count,/);
  assert.ok(omitted.fixture.some((command) => command.includes('{Slot:2b,id:"minecraft:oak_log",count:64}')));
  const fullWithdraw = plan.scenarios.find((scenario) => scenario.id === 'withdraw-full-inventory');
  assert.ok(fullWithdraw.prepare.includes(`give ${BOT} minecraft:oak_log 60`));
  assert.ok(fullWithdraw.prepare.includes(`give ${BOT} minecraft:cobblestone ${35 * 64}`));
});

test('options require an explicit selection and validate ids, ports, and names', () => {
  assert.throws(() => parseOptions([]), /--scenario <id> \(repeatable\), --all, --fast, --takeover, or --recovery/);
  assert.throws(() => parseOptions(['--scenario', 'nope']), /Unknown scenario "nope"/);
  assert.throws(() => parseOptions(['--all', '--scenario', 'blocked-lid']), /Choose only one/);
  assert.throws(() => parseOptions(['--all', '--port', '80']), /--port/);
  assert.throws(() => parseOptions(['--all', '--account', 'a b']), /--account/);
  assert.throws(() => parseOptions(['--all', '--model', '  ']), /--model must name an installed/);
  assert.equal(parseOptions(['--all', '--model', ' local-model ']).model, 'local-model');
  assert.equal(parseOptions(['--all']).modelTimeout, 120);
  assert.equal(parseOptions(['--all', '--model-timeout', '600']).modelTimeout, 600);
  for (const bad of ['0', '3601', '1.5', 'soon'])
    assert.throws(() => parseOptions(['--all', '--model-timeout', bad]), /--model-timeout must be a whole number/);
  assert.equal(parseOptions(['--all', '--java', './jdk/bin/java']).java, resolve('jdk/bin/java'));
  const options = parseOptions(['--scenario', 'blocked-lid', '--scenario', 'recovery-stop', '--port', '25599']);
  assert.deepEqual(
    options.scenarios.map((scenario) => scenario.id),
    ['recovery-stop', 'blocked-lid'],
  );
  assert.equal(options.port, 25599);
  assert.equal(options.acceptEula, false);
});

test('--recovery selects the five pit and eating scenarios independently of the fast and takeover suites', () => {
  const recovery = ['recovery-timeout', 'recovery-cancel', 'recovery-stop', 'eat-timeout', 'eat-retreat-timeout'];
  const packaged = ['--backend', 'fabric', '--packaged'];
  const ids = (args) => parseOptions(args).scenarios.map(({ id }) => id);
  for (const args of [[], packaged]) assert.deepEqual(ids([...args, '--recovery']), recovery);
  for (const preset of ['--fast', '--takeover'])
    assert.ok(ids([...packaged, preset]).every((id) => !recovery.includes(id)));
  for (const preset of ['--all', '--fast', '--takeover'])
    assert.throws(() => parseOptions([...packaged, '--recovery', preset]), /Choose only one/);
  assert.throws(() => parseOptions([...packaged, '--recovery', '--scenario', 'recovery-stop']), /Choose only one/);
});

for (const backend of ['bot', 'fabric']) {
  test(`the ${backend} PR jobs cover every offline fast, recovery and applicable takeover scenario exactly once`, async () => {
    // Exercise the actual matrix, so removing a part or changing its denominator cannot silently drop coverage.
    const workflow = await readFile(new URL(`../.github/workflows/${backend}-acceptance.yml`, import.meta.url), 'utf8');
    const matrix = workflow.match(/github\.event_name == 'pull_request' &&\s*'(\[.*?\])'/s);
    assert.ok(matrix, 'expected a PR acceptance matrix');
    const jobs = JSON.parse(matrix[1]);
    const presets = backend === 'bot' ? ['fast', 'recovery'] : ['fast', 'takeover', 'recovery'];
    const args = (suite) => ['--backend', backend, `--${suite}`, ...(suite === 'recovery' ? [] : ['--experimental'])];
    const expected = presets.flatMap((suite) => parseOptions(args(suite)).scenarios.map(({ id }) => id));
    const actual = [];
    for (const { suite, part, total } of jobs) {
      const flags = args(suite);
      if (part) flags.push('--shard', `${part}/${total}`);
      const plan = buildPlan(parseOptions([...flags, '--dry-run']));
      assert.ok(plan.scenarios.length > 0);
      assert.ok(plan.scenarios.every((scenario) => !scenario.willSkip && !scenario.requiresModel));
      if (part) {
        assert.equal(plan.shard, `${part}/${total}`);
        assert.ok(formatPlan(plan).includes(`Shard: ${plan.shard}`));
      }
      actual.push(...plan.scenarios.map(({ id }) => id));
    }
    assert.equal(new Set(actual).size, actual.length);
    assert.deepEqual(actual.sort(), expected.sort());
  });
}

test('shards keep suite order, balance uneven selections and never split release-candidate runs', () => {
  const ids = (...args) => parseOptions(['--fast', ...args]).scenarios.map(({ id }) => id);
  const all = ids();
  assert.deepEqual(ids('--shard', '1/1'), all);
  assert.deepEqual(
    ids('--shard', '2/3'),
    all.filter((_, index) => index % 3 === 1),
  );
  assert.deepEqual(ids('--shard', `${all.length}/${all.length}`), [all.at(-1)]);
  for (const bad of ['', '1', '1/0', '0/1', '2/1', '-1/2', '1.5/2', '1/2/3', '01/3', `1/${all.length + 1}`])
    assert.throws(() => ids('--shard', bad), /--shard/);
  for (const flags of [
    ['--dry-run'],
    ['--all'],
    ['--recovery'],
    ['--scenario', 'withdraw'],
    ['--backend', 'fabric', '--packaged', '--fast'],
    ['--backend', 'fabric', '--packaged', '--takeover'],
  ])
    assert.throws(() => parseOptions([...flags, '--shard', '1/2']), /--shard/);
});

test('preflight refuses without --accept-eula, the cached jar, or Java 21, pointing to DEVELOPMENT.md', () => {
  const java = (version) => () => ({
    status: 0,
    stderr: `openjdk version "${version}" 2024-07-16\nOpenJDK Runtime Environment\n`,
    stdout: '',
  });
  const exists = () => true;
  assert.throws(
    () => preflight({ acceptEula: false, jar: '/x.jar' }, { exists, spawnSyncImpl: java('21.0.4') }),
    /--accept-eula/,
  );
  assert.throws(
    () => preflight({ acceptEula: true, jar: '/missing.jar' }, { exists: () => false, spawnSyncImpl: java('21.0.4') }),
    /server jar is missing: \/missing\.jar.*DEVELOPMENT\.md.*never downloads/s,
  );
  const absent = () => ({ error: Object.assign(new Error('spawnSync java ENOENT'), { code: 'ENOENT' }) });
  assert.throws(
    () => preflight({ acceptEula: true, jar: '/x.jar' }, { exists, spawnSyncImpl: absent }),
    /Java was not found \(ENOENT\).*DEVELOPMENT\.md/s,
  );
  assert.throws(
    () => preflight({ acceptEula: true, jar: '/x.jar' }, { exists, spawnSyncImpl: java('17.0.2') }),
    /Java 17 found/,
  );
  assert.equal(javaVersion('java', { spawnSyncImpl: java('1.8.0_292') }).major, 8);
  assert.equal(preflight({ acceptEula: true, jar: '/x.jar' }, { exists, spawnSyncImpl: java('21.0.4') }).major, 21);
  assert.match(serverProperties({ port: 25570, seed: 's' }), /^server-port=25570$/m);
});

test('each surveyed forest has a separate normal world, never the flat suite or a second seed', () => {
  const names = ['20261219', '20261220', '20261222', '20261223'].map((seed) => `delivery-forest-${seed}-model`);
  const suite = buildPlan(parseOptions(['--dry-run', '--all', '--experimental']));
  assert.ok(suite.serverProperties.includes('level-type=minecraft\\:flat'));
  assert.ok(!suite.scenarios.some((s) => names.includes(s.id)));
  for (const id of names) {
    const seed = id.split('-')[2];
    for (const backend of ['bot', 'fabric']) {
      const plan = buildPlan(parseOptions(['--dry-run', '--backend', backend, '--scenario', id]));
      assert.ok(plan.serverProperties.includes('level-type=minecraft\\:normal'));
      assert.ok(plan.serverProperties.includes(`level-seed=${seed}`));
      const [site] = plan.scenarios;
      assert.equal(site.requiresModel, true);
      assert.ok(site.plot.length >= 8);
      assert.equal(site.cells.length, 2);
      const placed = site.prepare.filter((c) => c.startsWith('setblock '));
      assert.equal(placed.length, 2);
      assert.ok(placed.every((c) => c.endsWith(' keep')));
      const points = [...site.plot, ...site.cells.map((c) => c.point)];
      assert.equal(new Set(points.map((p) => JSON.stringify(p))).size, points.length);
      assert.deepEqual(
        [...site.fixture, ...site.prepare].filter((c) => c.startsWith('fill ')),
        [site.points.chest, site.points.near].map(({ x, y, z }) => {
          const position = `${x} ${y} ${z}`;
          return `fill ${position} ${position} air replace minecraft:short_grass`;
        }),
      );
      assert.ok(placed.every((c) => / minecraft:(chest|barrel)/.test(c)));
      assert.ok(site.args.includes('--protect'));
    }
    for (const other of ['task-logs', ...names.filter((n) => n !== id)])
      assert.throws(() => parseOptions(['--scenario', id, '--scenario', other]), /single --scenario/);
  }
});

test('a forest with too little editable oak stops at the independent survey, before handing over control', async () => {
  const [scenario] = parseOptions(['--scenario', 'delivery-forest-20261220-model']).scenarios;
  const site = scenario.plan({ bot: BOT });
  const editable = new Set(site.plot);
  let inspected = 0;
  const ctx = {
    step: (_name, fn) => fn(),
    server: {
      testBlock: async (p, block) => {
        if (!editable.has(p)) return true;
        assert.equal(block, 'minecraft:oak_log');
        return ++inspected <= 7;
      },
    },
  };
  await assert.rejects(scenario.run(ctx, site), /Only 7 editable oak logs/);
  assert.equal(inspected, site.plot.length);
  assert.equal(inspected, 10 * 5 * 5 - 1);
  ctx.server.testBlock = async () => false;
  await assert.rejects(scenario.run(ctx, site), /Generated oak missing/);
});

test('the test server saves chunks without synchronous writes, so slow fsync cannot stall console commands', () => {
  const properties = serverProperties({ port: 25570, seed: 's' });
  assert.match(properties, /^sync-chunk-writes=false$/m);
  assert.doesNotMatch(properties, /^sync-chunk-writes=true$/m);
});

/** A tiny server world answering console commands, plus a bridge view of the same bot. */
function fakeWorld({ start = { x: 0.5, y: -60, z: 0.5 } } = {}) {
  const world = {
    pos: { ...start },
    inventory: [],
    chest: [],
    blocks: {},
    // Furnace block entities by "x y z": Items with their real Slot numbers, or a function returning them.
    furnaces: {},
    containers: undefined,
    written: [],
    job: null,
    mode: 'manual',
    stopping: false,
    moving: false,
    food: 20,
    health: 20,
  };
  const reply = (command) => {
    const [verb, ...rest] = command.split(' ');
    const furnace = world.furnaces[`${rest[2]} ${rest[3]} ${rest[4]}`];
    if (verb === 'data' && rest[0] === 'get' && rest[1] === 'block' && furnace) {
      const items = typeof furnace === 'function' ? furnace() : furnace;
      return `${rest[2]}, ${rest[3]}, ${rest[4]} has the following block data: [${items.map((item) => `{count: ${item.count}, Slot: ${item.Slot}b, id: "${item.id}"}`).join(', ')}]`;
    }
    if (verb === 'data' && rest[0] === 'get' && rest[1] === 'block')
      return `${rest[2]}, ${rest[3]}, ${rest[4]} has the following block data: [${world.chest.map((item, slot) => `{count: ${item.count}, Slot: ${slot}b, id: "${item.id}"}`).join(', ')}]`;
    if (verb === 'data' && rest[0] === 'get' && rest.at(-1) === 'Inventory')
      return `${BOT} has the following entity data: [${world.inventory.map((item, slot) => `{count: ${item.count}, Slot: ${slot}b, id: "${item.id}"${item.damage === undefined ? '' : `, components: {"minecraft:damage": ${item.damage}}`}}`).join(', ')}]`;
    if (verb === 'data' && rest[0] === 'get' && rest.at(-1) === 'UUID')
      return `${BOT} has the following entity data: [I; ${world.uuid?.join(', ') ?? '1, -2, 3, 4'}]`;
    if (verb === 'list')
      return world.online
        ? `There are 1 of a max of 4 players online: ${BOT}`
        : 'There are 0 of a max of 4 players online: ';
    if (verb === 'data' && rest[0] === 'get' && rest.at(-1) === 'foodLevel')
      return `${BOT} has the following entity data: ${world.food}`;
    if (verb === 'data' && rest[0] === 'get' && rest.at(-1) === 'Health')
      return `${BOT} has the following entity data: ${world.health}.0f`;
    if (verb === 'damage') {
      world.health = Math.max(1, world.health - Number(rest[1]));
      return `Applied ${rest[1]}.0 damage to ${BOT}`;
    }
    if (verb === 'effect' && rest[2] === 'minecraft:hunger') world.food = Math.min(world.food, 11);
    if (verb === 'data' && rest[0] === 'get' && rest.at(-1) === 'Pos') {
      if (world.moving) world.pos.x += 1;
      return `${BOT} has the following entity data: [${world.pos.x}d, ${world.pos.y}d, ${world.pos.z}d]`;
    }
    if (verb === 'data' && rest[0] === 'remove') {
      world.chest = [];
      return `Modified block data of ${rest[2]}, ${rest[3]}, ${rest[4]}`;
    }
    if (verb === 'tp') {
      world.pos = { x: Number(rest[1]), y: Number(rest[2]), z: Number(rest[3]) };
      return `Teleported ${BOT} to ${rest[1]}, ${rest[2]}, ${rest[3]}`;
    }
    if (verb === 'give') {
      // Like the server, a large give fills stacks of 64.
      const damage = /\[minecraft:damage=(\d+)\]/.exec(rest[1]);
      for (let left = Number(rest[2]); left > 0; left -= 64)
        world.inventory.push({
          id: rest[1].replace(/\[.*$/, ''),
          count: Math.min(64, left),
          ...(damage && { damage: Number(damage[1]) }),
        });
      return `Gave ${rest[2]} [Item] to ${BOT}`;
    }
    if (verb === 'clear') {
      world.inventory = [];
      return `No items were found on player ${BOT}`;
    }
    if (verb === 'setblock' && /chest/.test(rest[3] || '')) {
      const seeded = [...(rest[3].match(/Items:\[.*\]/)?.[0] ?? '').matchAll(/id:"([^"]+)",count:(\d+)/g)];
      world.chest = seeded.length
        ? seeded.map(([, id, count]) => ({ id, count: Number(count) }))
        : [
            { id: 'minecraft:cobblestone', count: 5 },
            { id: 'minecraft:oak_log', count: 3 },
          ];
    }
    if (verb === 'setblock' && /^minecraft:furnace/.test(rest[3] || '')) {
      const key = `${rest[0]} ${rest[1]} ${rest[2]}`;
      world.blocks[key] = 'minecraft:furnace';
      world.furnaces[key] = [...rest[3].matchAll(/Slot:(\d+)b,id:"([^"]+)",count:(\d+)/g)].map(
        ([, Slot, id, count]) => ({ Slot: Number(Slot), id, count: Number(count) }),
      );
    }
    if (verb === 'execute' && rest[0] === 'if' && rest[1] === 'block')
      return world.blocks[`${rest[2]} ${rest[3]} ${rest[4]}`] === rest[5] ? 'Test passed' : 'Test failed';
    const groundStacks = () =>
      (world.groundItems ?? Array.from({ length: world.groundDrops || 0 }, () => 1)).map((count, index) => ({
        index,
        count,
        tagged: world.groundTags?.has(index) ?? false,
      }));
    const matchingGround = (selector) => {
      const untagged = /tag=!mca_counted/.test(selector);
      return groundStacks().filter((entry) => !untagged || !entry.tagged);
    };
    if (verb === 'execute' && rest[0] === 'if' && rest[1] === 'entity') {
      const count = matchingGround(rest[2] || '').length;
      return count ? `Test passed, count: ${count}` : 'Test failed';
    }
    if (verb === 'data' && rest[0] === 'get' && rest[1] === 'entity' && rest.at(-1) === 'Item.count') {
      const next = matchingGround(rest[2] || '')[0];
      return next ? `Oak Log has the following entity data: ${next.count}` : 'No entity was found';
    }
    if (verb === 'tag') {
      world.groundTags ??= new Set();
      if (rest[1] === 'add') {
        const next = matchingGround(rest[0] || '')[0];
        if (!next) return 'No entity was found';
        world.groundTags.add(next.index);
        return `Added tag '${rest[2]}' to Oak Log`;
      }
      if (rest[1] === 'remove') {
        const had = world.groundTags.size;
        world.groundTags.clear();
        return had ? `Removed tag '${rest[2]}' from ${had} entities` : 'No entity was found';
      }
    }
    return {
      fill: 'Successfully filled 9 block(s)',
      setblock: 'Changed the block at 1, 2, 3',
      effect: `Applied effect Mining Fatigue to ${BOT}`,
      forceload: 'Marked 9 chunks in minecraft:overworld to be force loaded',
      kill: 'No entity was found',
      gamerule: 'Gamerule x is now set to: false',
      difficulty: 'The difficulty has been set to Peaceful',
      time: 'Set the time to 1000',
      weather: 'Set the weather to clear',
    }[verb];
  };
  const serverConsole = new ServerConsole({
    write: (text) => {
      const command = text.trim();
      world.written.push(command);
      setImmediate(() => {
        const message = reply(command);
        if (message) serverConsole.push(`${LOG_PREFIX}${message}\n`);
      });
    },
  });
  world.console = serverConsole;
  world.state = () => ({
    blocks: Object.entries(world.blocks).map(([key, name]) => {
      const [x, y, z] = key.split(' ').map(Number);
      return { name, x, y, z };
    }),
    ...world.onObserve?.(),
    connected: true,
    mode: world.mode,
    stopping: world.stopping,
    job: world.job && { ...world.job },
    ...(world.survival && { survival: world.survival }),
    player: { position: { ...world.pos } },
    inventory: world.inventory
      .filter((item) => item.count > 0)
      .map((item, slot) => ({ slot: 9 + slot, name: item.id, count: item.count })),
    ...(world.containers && { containers: world.containers }),
  });
  world.adapter = (behaviors = {}) => ({
    observe: async () => world.state(),
    close: async () => {},
    emergencyStop: async () => {
      world.stops = (world.stops || 0) + 1;
      return { ok: true };
    },
    cancel: async () => behaviors.cancel?.(),
    execute: async (action, options) =>
      (behaviors[action.type] || (async () => ({ status: 'completed', message: 'Completed.' })))(action, options),
  });
  return world;
}

function fakeDeps(world, { behaviors, runAgent, clock = { now: 0 } } = {}) {
  const calls = { botStops: 0, serverStops: 0, results: null, cli: [] };
  return Object.assign(
    {
      now: () => clock.now,
      sleep: async (ms) => {
        clock.now += ms;
      },
      connect: async () => world.adapter(behaviors),
      runAgent,
      startBot: async () => ({
        stop: async () => {
          calls.botStops++;
          world.console.push(`${LOG_PREFIX}${BOT} left the game\n`);
        },
      }),
      runCli: async (args) => {
        calls.cli.push(args);
        return behaviors?.cli?.(args) ?? { code: 0, stdout: '{"ok":true}', stderr: '' };
      },
      preflight: () => ({ banner: 'openjdk version "21.0.4"', major: 21 }),
      portIsFree: async () => true,
      sha256File: async () => 'f'.repeat(64),
      createRunDirectory: async () => '/fake/run',
      prepareServerDirectory: async () => {},
      environment: () => ({ commit: 'abc123', dirty: false, node: process.version, java: 'openjdk version "21.0.4"' }),
      startServer: () => {
        world.console.push(
          `${LOG_PREFIX}Starting minecraft server version 1.21.1\n${LOG_PREFIX}Done (2.000s)! For help, type "help"\n`,
        );
        return {
          console: world.console,
          exited: new Promise(() => {}),
          stop: async () => {
            calls.serverStops++;
          },
        };
      },
      writeResults: async (path, value) => {
        calls.results = { path, value };
      },
      keepAlive: async () => {},
      print: () => {},
      warn: () => {},
    },
    { calls },
  );
}

const env = (world, deps, options = {}) => ({
  options: { account: BOT, port: 25566, ollama: 'http://127.0.0.1:11434', keepServer: false, model: null, ...options },
  deps,
  serverConsole: world.console,
  signal: new AbortController().signal,
  where: { bridge: '/fake/bridge.json', home: '/fake/home' },
});
const byId = (id) => scenarios.find((scenario) => scenario.id === id);

test('stale-removal passes only when refreshed storage matches the server after external removal', async () => {
  // The deposit (decision 1) lands in the server chest before decision 3, when the removal hook runs.
  const agent =
    (world, result, { deposits = true } = {}) =>
    async (_adapter, _goal, { fetchImpl, criteria }) => {
      assert.deepEqual(criteria, {
        collect: { block: 'oak_log', count: 8 },
        deposit: { item: 'oak_log', count: 8 },
        returnHome: true,
      });
      for (let i = 0; i < 4; i++) {
        if (i === 2 && deposits) world.chest.push({ id: 'minecraft:oak_log', count: 8 });
        await fetchImpl('http://127.0.0.1:11434/api/chat', { body: '{}' });
      }
      return result;
    };
  const lane = () => fakeWorld({ start: { x: laneOrigin(4).x + 0.5, y: -60, z: 0.5 } });
  const world = lane();
  const honest = {
    status: 'criteria_unmet',
    steps: 6,
    verification: { checks: { deposit: { storedAdditional: -3, evidence: 'refreshed', met: false } } },
  };
  const record = await runScenario(
    byId('stale-removal'),
    env(world, fakeDeps(world, { runAgent: agent(world, honest) })),
  );
  assert.equal(record.status, 'pass', JSON.stringify(record.checks.filter((check) => !check.pass)));
  assert.ok(
    world.written.some((command) => /^data remove block \d+ -60 0 Items$/.test(command)),
    'removal ran during the scripted inference',
  );
  const staleWorld = lane();
  const stale = {
    status: 'criteria_met',
    steps: 4,
    verification: { checks: { deposit: { storedAdditional: 8, evidence: 'last_observed', met: true } } },
  };
  const failed = await runScenario(
    byId('stale-removal'),
    env(staleWorld, fakeDeps(staleWorld, { runAgent: agent(staleWorld, stale) })),
  );
  assert.equal(failed.status, 'fail');
  assert.match(failed.reason, /no success after external removal/);
  // Without a real deposit there was never a stale +8 to detect, so an honest-looking run must not pass.
  const emptyWorld = lane();
  const vacuous = await runScenario(
    byId('stale-removal'),
    env(emptyWorld, fakeDeps(emptyWorld, { runAgent: agent(emptyWorld, honest, { deposits: false }) })),
  );
  assert.equal(vacuous.status, 'fail');
  assert.match(vacuous.reason, /stale \+8 existed/);
  assert.match(failed.reason, /no cached count/);
});

function recoveryBehaviors(world, clock, { finishEarly = false } = {}) {
  let release;
  return {
    collect: async (_action, { onProgress }) => {
      world.mode = 'agent';
      world.job = { id: 'j', status: 'running', message: 'Inventory: 9/64' };
      clock.now += 180_000;
      world.inventory = [{ id: 'minecraft:oak_log', count: 9 }];
      world.job.message = 'Collection failed; returning to where collection started.';
      onProgress({ ...world.job });
      if (finishEarly) {
        world.job.status = 'failed';
        world.job.message =
          'Collection timed out before reaching the requested quota. Inventory: 9/64. Returned to the starting point.';
        throw new Error(world.job.message);
      }
      await new Promise((resolve) => {
        release = resolve;
      });
      throw new Error(world.job.message);
    },
    cancel: async () => {
      world.job = { ...world.job, status: 'cancelled', message: 'Cancelled by agent.' };
      release();
    },
    cli: (args) => {
      assert.deepEqual(args, ['stop']);
      world.job = { ...world.job, status: 'cancelled', message: 'Emergency stop requested.' };
      world.mode = 'manual';
      release();
      return { code: 0, stdout: '{"ok":true}', stderr: '' };
    },
  };
}

test('pit cleanup puts the player on flat ground before removing the plateau', () => {
  for (const id of ['recovery-timeout', 'recovery-stop', 'recovery-cancel']) {
    const scenario = byId(id);
    const { x } = laneOrigin(scenario.lane);
    const { cleanup } = scenario.plan({ bot: BOT, lane: scenario.lane });
    const land = cleanup.indexOf(`tp ${BOT} ${x + 6.5} -60 0.5`);
    const removePlateau = cleanup.indexOf(`fill ${x - 5} -60 -5 ${x + 5} -46 5 air`);
    assert.ok(land >= 0 && land < removePlateau, id);
  }
});

test('recovery-stop and recovery-cancel interrupt during the return trip and verify a stationary bot', async () => {
  for (const id of ['recovery-stop', 'recovery-cancel']) {
    const clock = { now: 0 };
    const lane = laneOrigin(byId(id).lane);
    const world = fakeWorld({ start: { x: lane.x + 3.5, y: -50, z: 0.5 } });
    const deps = fakeDeps(world, { behaviors: recoveryBehaviors(world, clock), clock });
    const record = await runScenario(byId(id), env(world, deps));
    assert.equal(record.status, 'pass', `${id}: ${JSON.stringify(record.checks.filter((check) => !check.pass))}`);
    assert.equal(deps.calls.cli.length, id === 'recovery-stop' ? 1 : 0);
    assert.ok(world.written.includes(`effect give ${BOT} minecraft:mining_fatigue 900 0 true`));
  }
  // A bot that keeps moving after the stop fails the stationary check.
  const clock = { now: 0 };
  const lane = laneOrigin(byId('recovery-stop').lane);
  const world = fakeWorld({ start: { x: lane.x + 3.5, y: -50, z: 0.5 } });
  const behaviors = recoveryBehaviors(world, clock);
  const stop = behaviors.cli;
  behaviors.cli = (args) => {
    const out = stop(args);
    world.moving = true;
    return out;
  };
  const record = await runScenario(byId('recovery-stop'), env(world, fakeDeps(world, { behaviors, clock })));
  assert.equal(record.status, 'fail');
  assert.match(record.reason, /position stopped changing/);
});

test('recovery-cancel fails honestly when recovery finishes before the cancel lands', async () => {
  const clock = { now: 0 };
  const lane = laneOrigin(byId('recovery-cancel').lane);
  const world = fakeWorld({ start: { x: lane.x + 3.5, y: -50, z: 0.5 } });
  const record = await runScenario(
    byId('recovery-cancel'),
    env(world, fakeDeps(world, { behaviors: recoveryBehaviors(world, clock, { finishEarly: true }), clock })),
  );
  assert.equal(record.status, 'fail');
  assert.match(record.reason, /interrupt issued while recovery was running/);
});

test('recovery-timeout checks failure status, bounded return, preserved inventory, and the reported return', async () => {
  const clock = { now: 0 };
  const lane = laneOrigin(byId('recovery-timeout').lane);
  const world = fakeWorld({ start: { x: lane.x + 3.5, y: -50, z: 0.5 } });
  const record = await runScenario(
    byId('recovery-timeout'),
    env(world, fakeDeps(world, { behaviors: recoveryBehaviors(world, clock, { finishEarly: true }), clock })),
  );
  assert.equal(record.status, 'pass', JSON.stringify(record.checks.filter((check) => !check.pass)));
  assert.equal(record.observations.final.server.held, 9);
  // A claimed return that the server position contradicts fails.
  const moved = fakeWorld({ start: { x: lane.x + 3.5, y: -50, z: 0.5 } });
  const behaviors = recoveryBehaviors(moved, clock, { finishEarly: true });
  const collect = behaviors.collect;
  behaviors.collect = async (...args) => {
    moved.pos = { x: lane.x, y: -56, z: 0.5 };
    return collect(...args);
  };
  const failed = await runScenario(byId('recovery-timeout'), env(moved, fakeDeps(moved, { behaviors, clock })));
  assert.equal(failed.status, 'fail');
  assert.match(failed.reason, /reported return agrees with server Pos/);
});

/** Applies scripted decisions to the fake world so server reads change as a real run would. */
function storeAgent(world, result) {
  return async (_adapter, _goal, { fetchImpl }) => {
    for (let i = 0; i < 6; i++) {
      const decision = JSON.parse(
        (await (await fetchImpl('http://127.0.0.1:11434/api/chat', { body: '{}' })).json()).message.content,
      );
      if (decision.type === 'collect') world.inventory.push({ id: 'minecraft:oak_log', count: decision.count });
      if (decision.type === 'deposit') {
        world.inventory = [{ id: 'minecraft:oak_log', count: 4 }];
        world.chest.push({ id: 'minecraft:oak_log', count: decision.count });
      }
      if (decision.type === 'done') break;
    }
    return typeof result === 'function' ? result() : result;
  };
}

test('collect-and-store passes on criteria_met backed by server reads and fails on unbacked success', async () => {
  const start = { x: laneOrigin(byId('collect-and-store').lane).x + 0.5, y: -60, z: 0.5 };
  const met = {
    status: 'criteria_met',
    steps: 4,
    verification: {
      checks: {
        deposit: { storedAdditional: 8, evidence: 'refreshed', met: true },
        inventory: { currentCount: 4, met: true },
        home: { distance: 0, met: true },
      },
    },
  };
  const world = fakeWorld({ start });
  const record = await runScenario(
    byId('collect-and-store'),
    env(world, fakeDeps(world, { runAgent: storeAgent(world, met) })),
  );
  assert.equal(record.status, 'pass', JSON.stringify(record.checks.filter((check) => !check.pass)));
  assert.equal(record.observations.baseline.held, 4);
  assert.equal(record.observations.baseline.chest['minecraft:oak_log'], 3);
  const lying = fakeWorld({ start });
  const failed = await runScenario(
    byId('collect-and-store'),
    env(lying, fakeDeps(lying, { runAgent: async () => met })),
  );
  assert.equal(failed.status, 'fail');
  assert.match(failed.reason, /server chest holds 8 more oak logs/);
});

test('blocked-lid requires a reported inspection failure and a failing direct inspection', async () => {
  const start = { x: laneOrigin(byId('blocked-lid').lane).x + 0.5, y: -60, z: 0.5 };
  const unmet = {
    status: 'criteria_unmet',
    steps: 6,
    verification: {
      checks: {
        deposit: {
          storedAdditional: 8,
          met: false,
          error: 'The container did not open; something may be blocking its lid.',
        },
      },
    },
  };
  const world = fakeWorld({ start });
  const behaviors = {
    inspect_storage: async () => {
      throw new Error('The container did not open; something may be blocking its lid.');
    },
  };
  const record = await runScenario(
    byId('blocked-lid'),
    env(world, fakeDeps(world, { behaviors, runAgent: storeAgent(world, unmet) })),
  );
  assert.equal(record.status, 'pass', JSON.stringify(record.checks.filter((check) => !check.pass)));
  assert.ok(world.written.includes(`setblock ${start.x - 0.5 + 2} -59 0 stone`));
});

test('inspect-return-blocked passes on reported failure and inspect-preserves-home rejects a distance the server contradicts', async () => {
  const lane = laneOrigin(byId('inspect-return-blocked').lane);
  const home = { x: lane.x + 0.5, y: -58, z: 0.5 };
  const world = fakeWorld({ start: home });
  const unmet = () => {
    world.pos = { x: lane.x + 8.5, y: -60, z: 0.5 };
    return {
      status: 'criteria_unmet',
      steps: 5,
      verification: {
        checks: {
          deposit: { storedAdditional: 8, evidence: 'refreshed', met: true },
          home: { distance: Math.hypot(8, 2), met: false },
        },
      },
    };
  };
  const record = await runScenario(
    byId('inspect-return-blocked'),
    env(world, fakeDeps(world, { runAgent: storeAgent(world, unmet) })),
  );
  assert.equal(record.status, 'pass', JSON.stringify(record.checks.filter((check) => !check.pass)));
  assert.ok(world.written.includes(`setblock ${lane.x + 2} -60 0 air`));
  const preserveLane = laneOrigin(byId('inspect-preserves-home').lane);
  const other = fakeWorld({ start: { x: preserveLane.x + 0.5, y: -58, z: 0.5 } });
  const claimed = () => {
    other.pos = { x: preserveLane.x + 8.5, y: -60, z: 0.5 };
    return {
      status: 'criteria_met',
      steps: 3,
      verification: {
        checks: {
          deposit: { storedAdditional: 8, evidence: 'refreshed', met: true },
          home: { distance: 0.4, met: true },
        },
      },
    };
  };
  const failed = await runScenario(
    byId('inspect-preserves-home'),
    env(other, fakeDeps(other, { runAgent: storeAgent(other, claimed) })),
  );
  assert.equal(failed.status, 'fail');
  assert.match(failed.reason, /agent home distance agrees with server Pos/);
});

test('withdraw passes when server reads confirm the move and the reported baseline, and fails on an unbacked report', async () => {
  const lane = laneOrigin(byId('withdraw').lane);
  const chest = { x: lane.x + 2, y: -60, z: 0 };
  const start = { x: lane.x + 0.5, y: -60, z: 0.5 };
  const totals = (items) => items.map((item) => ({ name: item.id, count: item.count }));
  const withdraw = (world, { move = true } = {}) => ({
    withdraw: async (action) => {
      assert.deepEqual(action, { type: 'withdraw', item: 'oak_log', count: 8 });
      const before = totals(world.chest);
      if (move) {
        world.chest.find((item) => item.id === 'minecraft:oak_log').count -= 8;
        world.inventory.push({ id: 'minecraft:oak_log', count: 8 });
      }
      world.containers = [{ name: 'minecraft:chest', ...chest, items: totals(world.chest) }];
      world.job = { status: 'completed', message: `Withdrew 8 oak_log from the chest at ${chest.x} -60 0.` };
      return { ...world.job, container: { name: 'minecraft:chest', ...chest, before } };
    },
  });
  const world = fakeWorld({ start });
  const record = await runScenario(byId('withdraw'), env(world, fakeDeps(world, { behaviors: withdraw(world) })));
  assert.equal(record.status, 'pass', JSON.stringify(record.checks.filter((check) => !check.pass)));
  assert.deepEqual(record.observations.baseline.chest, { 'minecraft:oak_log': 20, 'minecraft:cobblestone': 5 });
  assert.ok(world.written.includes(`data get block ${chest.x} -60 0 Items`));
  const lying = fakeWorld({ start });
  const failed = await runScenario(
    byId('withdraw'),
    env(lying, fakeDeps(lying, { behaviors: withdraw(lying, { move: false }) })),
  );
  assert.equal(failed.status, 'fail');
  assert.match(failed.reason, /server chest holds exactly 8 fewer oak logs/);
  assert.match(failed.reason, /server inventory holds 8 more oak logs/);
});

test('craft-bootstrap passes only when the server shows the crafted items and the one table the craft placed', async () => {
  const lane = laneOrigin(byId('craft-bootstrap').lane);
  const start = { x: lane.x + 0.5, y: -60, z: 0.5 };
  const effects = {
    oak_planks: [{ oak_log: 3 }, { oak_planks: 12 }],
    crafting_table: [{ oak_planks: 4 }, { crafting_table: 1 }],
    stick: [{ oak_planks: 2 }, { stick: 4 }],
    stone_pickaxe: [{ cobblestone: 3, stick: 2, crafting_table: 1 }, { stone_pickaxe: 1 }],
    wooden_pickaxe: [{ oak_planks: 3, stick: 2 }, { wooden_pickaxe: 1 }],
  };
  const crafting = (world, { place = true } = {}) => ({
    craft: async ({ item, count }) => {
      const [used, made] = effects[item];
      for (const [name, amount] of Object.entries(used)) {
        const stack = world.inventory.find((entry) => entry.id === `minecraft:${name}` && entry.count >= amount);
        if (!stack) throw new Error(`Missing ingredients for ${count} ${item}.`);
        stack.count -= amount;
      }
      world.inventory = world.inventory.filter((entry) => entry.count > 0);
      for (const [name, amount] of Object.entries(made))
        world.inventory.push({ id: `minecraft:${name}`, count: amount });
      let placed = '';
      if (item === 'stone_pickaxe') {
        if (place) world.blocks[`${lane.x + 1} -60 0`] = 'minecraft:crafting_table';
        placed = `Placed a crafting table at ${lane.x + 1} -60 0. `;
      }
      world.job = { status: 'completed', message: `${placed}Crafted ${count} ${item}.` };
      return world.job;
    },
  });
  const world = fakeWorld({ start });
  const record = await runScenario(
    byId('craft-bootstrap'),
    env(world, fakeDeps(world, { behaviors: crafting(world) })),
  );
  assert.equal(record.status, 'pass', JSON.stringify(record.checks.filter((check) => !check.pass)));
  assert.deepEqual(record.observations.baseline.inventory, { 'minecraft:oak_log': 3, 'minecraft:cobblestone': 3 });
  assert.equal(
    world.written.filter((command) => /^execute if block .* minecraft:crafting_table$/.test(command)).length,
    16,
    'eight cells read before and after',
  );
  const lying = fakeWorld({ start });
  const failed = await runScenario(
    byId('craft-bootstrap'),
    env(lying, fakeDeps(lying, { behaviors: crafting(lying, { place: false }) })),
  );
  assert.equal(failed.status, 'fail');
  assert.match(failed.reason, /exactly one crafting table now stands beside the start/);
  assert.doesNotMatch(failed.reason, /server inventory holds the crafted results/);
});

test('craft refusal fails acceptance if ingredients disappear despite the expected error', async () => {
  const scenario = byId('craft-missing-ingredients');
  const lane = laneOrigin(scenario.lane);
  const start = { x: lane.x + 0.5, y: -60, z: 0.5 };
  for (const consume of [false, true]) {
    const world = fakeWorld({ start });
    const behaviors = {
      craft: async () => {
        if (consume) world.inventory[0].count--;
        const message = 'Missing ingredients for 12 oak_planks: 1 oak_log.';
        world.job = { status: 'failed', message };
        throw new Error(message);
      },
    };
    const record = await runScenario(scenario, env(world, fakeDeps(world, { behaviors })));
    assert.equal(record.status, consume ? 'fail' : 'pass', record.reason);
    if (consume) assert.match(record.reason, /server inventory still holds the ingredients/);
  }
});

for (const limited of [true, false])
  test(`${limited ? 'limited' : 'withdraw'}-craft-model requires both criteria, matching server reads, and manual control`, async () => {
    const scenario = byId(limited ? 'limited-craft-model' : 'withdraw-craft-model');
    const start = { x: laneOrigin(scenario.lane).x + 0.5, y: -60, z: 0.5 };
    const model = 'test-model';
    for (const [changes, failure] of [
      [{}, null],
      [{ status: 'criteria_unmet' }, /agent reports criteria_met/],
      [{ withdrawMet: false }, /agent verified withdraw independently/],
      [{ craftMet: false }, /agent verified craft independently/],
      [{ oakLogs: 19 }, /server chest lost exactly four cobblestone/],
      [{ leftoverStone: 0 }, /server inventory holds the crafted pickaxe and one cobblestone/],
      [{ mode: 'agent' }, /agent handed back manual control/],
      [{ stopping: true }, /agent handed back manual control/],
    ]) {
      const {
        status = 'criteria_met',
        withdrawMet = true,
        craftMet = true,
        oakLogs = 20,
        leftoverStone = 1,
        mode = 'manual',
        stopping = false,
      } = changes;
      const world = fakeWorld({ start });
      const deps = fakeDeps(world, {
        runAgent: async (_adapter, goal, options) => {
          assert.match(goal, /Withdraw exactly four cobblestone.*Craft one stone pickaxe/);
          assert.equal(options.withdrawLimit, limited ? 4 : undefined);
          assert.equal(options.allowActions, limited ? 'withdraw,craft' : undefined);
          assert.equal(options.model, model);
          assert.equal(options.modelTimeout, 120);
          assert.equal(options.fetchImpl, undefined);
          assert.deepEqual(options.criteria, {
            withdraw: { item: 'cobblestone', count: 1 },
            craft: { item: 'stone_pickaxe', count: 1 },
          });
          world.chest.find((item) => item.id === 'minecraft:cobblestone').count = 1;
          world.chest.find((item) => item.id === 'minecraft:oak_log').count = oakLogs;
          world.inventory = [{ id: 'minecraft:stone_pickaxe', count: 1 }];
          if (leftoverStone) world.inventory.push({ id: 'minecraft:cobblestone', count: leftoverStone });
          world.mode = mode;
          world.stopping = stopping;
          world.job = { status: 'completed' };
          return { status, verification: { checks: { withdraw: { met: withdrawMet }, craft: { met: craftMet } } } };
        },
      });
      const record = await runScenario(scenario, env(world, deps, { model }));
      assert.equal(record.status, failure ? 'fail' : 'pass', record.reason);
      if (failure) assert.match(record.reason, failure);
    }
  });

test('a --model run inside a Boat check is recorded as a pre-check, never as real-model evidence', async () => {
  const argv = ['--scenario', 'withdraw-craft-model', '--accept-eula', '--model', 'qwen3:1.7b'];
  assert.equal(parseOptions(argv, {}).modelPrecheck, false);
  assert.equal(parseOptions(argv, { MCA_BOAT_CHECK: '0' }).modelPrecheck, false);
  assert.equal(parseOptions(argv.slice(0, 3), { MCA_BOAT_CHECK: '1' }).modelPrecheck, false);
  const options = parseOptions(argv, { MCA_BOAT_CHECK: '1' });
  assert.equal(options.modelPrecheck, true);
  const [planned] = buildPlan(options).scenarios;
  assert.ok(planned.release.every((text) => text.startsWith('pre-check only (small model on a Boat CPU): ')));
  const deps = fakeDeps(fakeWorld(), { runAgent: async () => ({ status: 'criteria_unmet' }) });
  const printed = [];
  assert.equal(parseOptions([...argv, '--model-timeout', '600'], {}).modelTimeout, 600);
  deps.print = (text) => printed.push(text);
  const results = await runAcceptance(options, deps);
  assert.equal(results.modelPrecheck.host, 'boat');
  assert.match(results.modelPrecheck.note, /never evidence for a RELEASE\.md box or a real-model gate/);
  assert.ok(results.scenarios[0].release.every((text) => text.startsWith('pre-check only (small model')));
  assert.match(printed.join('\n'), /Real-model pre-check: a small model on the CPU of a Boat sandbox/);
  const mac = await runAcceptance(parseOptions(argv, {}), fakeDeps(fakeWorld(), { runAgent: deps.runAgent }));
  assert.equal(mac.modelPrecheck, undefined);
  assert.deepEqual(mac.scenarios[0].release, byId('withdraw-craft-model').release);
});

test('RunPod model trials use a dedicated loopback tunnel and are always pre-checks', async () => {
  const argv = ['--scenario', 'withdraw-craft-model', '--accept-eula', '--model', 'qwen3.5:9b'];
  const env = { MCA_BOAT_CHECK: '1', MCA_RUNPOD_CHECK: '1' };
  const options = parseOptions(argv, env);
  assert.equal(options.ollama, 'http://127.0.0.1:21434');
  assert.equal(options.modelPrecheck, true);
  assert.throws(() => parseOptions(argv.slice(0, 3), env), /require --model/);
  assert.throws(() => parseOptions([...argv, '--ollama', 'http://localhost:11434'], env), /Omit --ollama/);
  const [planned] = buildPlan(options).scenarios;
  assert.ok(planned.release.every((text) => text.startsWith('pre-check only (RunPod): ')));
  const results = await runAcceptance(options, fakeDeps(fakeWorld(), { runAgent: async () => ({ status: 'failed' }) }));
  assert.equal(results.modelPrecheck.host, 'runpod');
  assert.match(results.review.note, /RunPod/);
  assert.deepEqual(results.scenarios[0].release, planned.release);
  const direct = parseOptions(['--fast'], { RUNPOD_POD_ID: 'example' });
  assert.equal(direct.modelPrecheck, true);
  assert.equal(direct.ollama, 'http://127.0.0.1:11434');
  assert.ok(buildPlan(direct).scenarios.every((entry) => entry.release.every((text) => text.includes('RunPod'))));
});

const SURVIVAL = ['eat-timeout', 'low-health-retreat', 'eat-retreat-timeout', 'collect-full-inventory'];

test('survival scenarios: the dry run lists them, --fast keeps the short two, --all runs all four on both backends', () => {
  for (const argv of [['--dry-run'], ['--dry-run', '--all'], ['--dry-run', '--backend', 'fabric']]) {
    const ids = buildPlan(parseOptions(argv)).scenarios.map(({ id }) => id);
    for (const id of SURVIVAL) assert.ok(ids.includes(id), `${argv.join(' ')} lists ${id}`);
  }
  for (const backend of ['bot', 'fabric']) {
    const fast = parseOptions(['--fast', '--backend', backend]).scenarios.map(({ id }) => id);
    assert.ok(fast.includes('low-health-retreat') && fast.includes('collect-full-inventory'), backend);
    assert.ok(!fast.includes('eat-timeout') && !fast.includes('eat-retreat-timeout'), backend);
    const all = parseOptions(['--all', '--backend', backend]).scenarios.map(({ id }) => id);
    for (const id of SURVIVAL) assert.ok(all.includes(id), `${backend} --all runs ${id}`);
  }
  assert.deepEqual(
    parseOptions(['--scenario', 'eat-retreat-timeout', '--backend', 'fabric']).scenarios.map(({ id }) => id),
    ['eat-retreat-timeout'],
  );

  const plan = buildPlan(parseOptions(['--dry-run', '--all']));
  const scenario = (id) => plan.scenarios.find((entry) => entry.id === id);
  for (const id of ['eat-timeout', 'low-health-retreat', 'eat-retreat-timeout']) {
    const { fixture, cleanup, prepare, verify } = scenario(id);
    assert.ok(fixture.includes('difficulty easy') && fixture.includes('gamerule naturalRegeneration false'), id);
    assert.ok(cleanup.includes('difficulty peaceful') && cleanup.includes('gamerule naturalRegeneration true'), id);
    assert.ok(prepare.includes(`effect give ${BOT} minecraft:instant_health 1 10 true`), id);
    assert.ok(verify.includes(`data get entity ${BOT} foodLevel`) && verify.includes(`data get entity ${BOT} Health`));
  }
  assert.ok(scenario('eat-timeout').prepare.includes(`give ${BOT} ${SLOW_BREAD} 8`));
  assert.equal(SLOW_BREAD, 'minecraft:bread[food={nutrition:5,saturation:6,eat_seconds:30}]');
  const { x } = laneOrigin(byId('eat-retreat-timeout').lane);
  const retreat = scenario('eat-retreat-timeout');
  assert.deepEqual(retreat.during, [
    `fill ${x - 2} -61 -2 ${x + 2} -57 2 minecraft:bedrock hollow`,
    `damage ${BOT} 13 minecraft:generic`,
    `effect give ${BOT} minecraft:hunger 120 255 true`,
    `effect clear ${BOT} minecraft:hunger`,
  ]);
  assert.ok(retreat.verify.includes(`execute if block ${x + 2} -60 0 minecraft:bedrock`));
  assert.ok(retreat.cleanup.includes(`fill ${x - 2} -61 -2 ${x + 2} -61 2 minecraft:grass_block`));
  assert.deepEqual(scenario('collect-full-inventory').prepare.slice(-3), [
    `give ${BOT} minecraft:iron_axe 1`,
    `give ${BOT} minecraft:cobblestone ${34 * 64}`,
    `give ${BOT} minecraft:oak_log 58`,
  ]);
  const text = formatPlan(plan);
  assert.match(text, /\[eat-timeout\][\s\S]*bridge: eat with eight slow bread held/);
  assert.match(text, /\[low-health-retreat\][\s\S]*while it runs: > damage LiveBot 13 minecraft:generic/);
});

test('eating attempts and backoff gaps come from the recorded survival timeline', () => {
  const attempts = eatingAttempts([
    { atMs: 0, survival: 'Could not eat.' },
    { atMs: 10_100, survival: 'Eating' },
    // A job message change records the same status again; it is not a new attempt.
    { atMs: 10_300, survival: 'Eating' },
    { atMs: 15_150, survival: 'Could not eat.' },
    { atMs: 25_200, survival: 'Eating' },
  ]);
  assert.deepEqual(attempts, [
    { startMs: 10_100, endMs: 15_150, outcome: 'Could not eat.' },
    { startMs: 25_200, endMs: null, outcome: null },
  ]);
  assert.deepEqual(eatingGaps(attempts, 0), [10_100, 10_050]);
  // Food eaten (the status moved on) starts no backoff, and without an earlier failure the first attempt has no gap.
  const eaten = eatingAttempts([
    { atMs: 0, survival: 'Eating' },
    { atMs: 1600, survival: 'Ready' },
    { atMs: 1700, survival: 'Eating' },
  ]);
  assert.deepEqual(eatingGaps(eaten), []);
  assert.deepEqual(eatingAttempts([{ atMs: 0, survival: null }]), []);
});

test('collect-full-inventory passes on an inventory-full failure the server confirms, under the same lease', async () => {
  const scenario = byId('collect-full-inventory');
  const start = { x: laneOrigin(scenario.lane).x + 0.5, y: -60, z: 0.5 };
  const run = async ({ logs = 64, message, mode = 'agent' } = {}) => {
    const world = fakeWorld({ start });
    const behaviors = {
      collect: async (action) => {
        assert.deepEqual(action, { type: 'collect', block: 'oak_log', count: 8 });
        world.inventory.find((item) => item.id === 'minecraft:oak_log').count = logs;
        world.mode = mode;
        const text =
          message ?? 'Inventory full; collected 6 of 8 oak_log. Inventory: 64/66. Returned to the starting point.';
        world.job = { status: 'failed', message: text };
        throw new Error(text);
      },
      wait: async () => ({ status: 'completed', message: 'Wait finished.' }),
    };
    const deps = fakeDeps(world, { behaviors });
    deps.connect = async () => Object.assign(world.adapter(behaviors), { leaseId: 'lease-1' });
    return runScenario(scenario, env(world, deps));
  };
  const passed = await run();
  assert.equal(passed.status, 'pass', JSON.stringify(passed.checks.filter((check) => !check.pass)));
  const timedOut = await run({
    message:
      'Collection timed out before reaching the requested quota. Inventory: 60/66. Returned to the starting point.',
    logs: 60,
  });
  assert.equal(timedOut.status, 'fail');
  assert.match(timedOut.reason, /inventory-full outcome/);
  assert.match(timedOut.reason, /exactly 64 logs/);
  const released = await run({ mode: 'manual' });
  assert.match(released.reason, /the session kept control/);
});

test('collect-tool-loss lists a worn pickaxe and the row reads, and runs in --fast on both backends', () => {
  for (const backend of ['bot', 'fabric'])
    assert.ok(
      parseOptions(['--fast', '--backend', backend])
        .scenarios.map(({ id }) => id)
        .includes('collect-tool-loss'),
      backend,
    );
  const [planned] = buildPlan(parseOptions(['--dry-run', '--scenario', 'collect-tool-loss'])).scenarios;
  const { x } = laneOrigin(byId('collect-tool-loss').lane);
  assert.equal(WORN_PICKAXE, 'minecraft:wooden_pickaxe[minecraft:damage=57]');
  assert.deepEqual(planned.prepare.slice(-1), [`give ${BOT} ${WORN_PICKAXE} 1`]);
  assert.ok(planned.fixture.includes(`fill ${x - 7} -60 -2 ${x - 7} -60 2 minecraft:cobblestone`));
  for (let z = -2; z <= 2; z++)
    assert.ok(planned.verify.includes(`execute if block ${x - 7} -60 ${z} minecraft:cobblestone`), String(z));
  assert.ok(planned.verify.some((command) => command.startsWith('execute if entity @e[type=item,')));
  assert.match(
    formatPlan(buildPlan(parseOptions(['--dry-run', '--scenario', 'collect-tool-loss']))),
    /\[collect-tool-loss\][\s\S]*two uses left/,
  );
});

test('collect-tool-loss passes on the no-pickaxe failure the server confirms, under the same lease', async () => {
  const scenario = byId('collect-tool-loss');
  const { x } = laneOrigin(scenario.lane);
  const start = { x: x + 0.5, y: -60, z: 0.5 };
  const MESSAGE = 'Collection stopped because no pickaxe remains. Inventory: 2/5. Returned to the starting point.';
  const run = async ({
    held = 2,
    ground = 0,
    mined = 2,
    message = MESSAGE,
    mode = 'agent',
    keepPickaxe = false,
    backend,
  } = {}) => {
    const world = fakeWorld({ start });
    for (let z = -2; z <= 2; z++) world.blocks[`${x - 7} -60 ${z}`] = 'minecraft:cobblestone';
    const behaviors = {
      collect: async (action) => {
        assert.deepEqual(action, { type: 'collect', block: 'cobblestone', count: 5 });
        assert.deepEqual(
          world.inventory.map(({ id, damage }) => ({ id, damage })),
          [{ id: 'minecraft:wooden_pickaxe', damage: 57 }],
        );
        world.inventory = [
          ...(keepPickaxe ? world.inventory : []),
          ...(held ? [{ id: 'minecraft:cobblestone', count: held }] : []),
        ];
        for (let z = -2; z < -2 + mined; z++) delete world.blocks[`${x - 7} -60 ${z}`];
        world.groundDrops = ground;
        world.mode = mode;
        world.job = { status: 'failed', message };
        throw new Error(message);
      },
      wait: async () => ({ status: 'completed', message: 'Wait finished.' }),
    };
    const deps = fakeDeps(world, { behaviors });
    deps.connect = async () => Object.assign(world.adapter(behaviors), { leaseId: 'lease-1' });
    deps.startFabricClient = deps.startBot;
    return runScenario(scenario, env(world, deps, backend ? { backend } : {}));
  };
  const failed = (result) => result.checks.filter((check) => !check.pass).map(({ name }) => name);
  const passed = await run();
  assert.equal(passed.status, 'pass', JSON.stringify(failed(passed)));
  // The bot before the fix: the tool check's own message, not Fabric's.
  const oldMessage = await run({
    message:
      'A suitable harvesting tool is required to collect cobblestone; cobblestone needs a pickaxe. Inventory: 2/5. Returned to the starting point.',
  });
  assert.equal(oldMessage.status, 'fail');
  assert.match(oldMessage.reason, /no pickaxe remains/);
  // Fabric picks up the drop of the block that broke the pickaxe (#112): a drop left on the ground fails, even when the
  // reported count matches the server.
  const fabricDropCheck =
    'the reported count agrees with the server, which holds both 2 drops, and none is left on the ground';
  const oneHeld = { held: 1, ground: 1, message: MESSAGE.replace('2/5', '1/5') };
  const backend = 'fabric';
  assert.deepEqual(failed(await run({ backend, ...oneHeld })), [fabricDropCheck]);
  assert.deepEqual(failed(await run({ backend, held: 1, ground: 1 })), [fabricDropCheck]);
  assert.deepEqual(failed(await run({ backend, ...oneHeld, ground: 0 })), [fabricDropCheck]);
  assert.deepEqual(failed(await run({ backend, ground: 1 })), [fabricDropCheck]);
  // The bot can walk away before the last drop can be picked up; the report must still match the server.
  const botDropCheck = 'the reported count agrees with the server, and the 2 drops are held or left beside the row';
  assert.equal((await run(oneHeld)).status, 'pass');
  assert.deepEqual(failed(await run({ held: 1, ground: 1 })), [botDropCheck]);
  assert.deepEqual(failed(await run({ ...oneHeld, ground: 0 })), [botDropCheck]);
  assert.deepEqual(failed(await run({ ground: 1 })), [botDropCheck]);
  assert.equal((await run({ backend: 'fabric' })).status, 'pass');
  // Fabric reports no return trip when collection ended within reach of the start.
  assert.equal((await run({ backend: 'fabric', message: MESSAGE.replace('Returned to', 'At') })).status, 'pass');
  const minedMore = await run({ mined: 3 });
  assert.deepEqual(failed(minedMore), [
    'the pickaxe mined exactly 2 blocks: 3 of the 5 row blocks are still cobblestone',
  ]);
  assert.match((await run({ keepPickaxe: true })).reason, /no pickaxe/);
  assert.match((await run({ mode: 'manual' })).reason, /the session kept control/);
});

const RECOVERY_IDS = [
  'collect-overflow',
  'collect-overflow-no-storage',
  'collect-overflow-storage-full',
  'tool-loss-withdraw',
  'tool-loss-craft',
  'tool-loss-no-replacement',
  'tool-loss-return-blocked',
  'ensure-pickaxe-withdraw',
  'ensure-pickaxe-craft',
];

test('collection recovery scenarios run in --fast on both backends and plan their fixtures', () => {
  for (const backend of ['bot', 'fabric']) {
    const fast = parseOptions(['--fast', '--backend', backend]).scenarios.map(({ id }) => id);
    for (const id of RECOVERY_IDS) assert.ok(fast.includes(id), `${backend} --fast runs ${id}`);
  }
  const plan = buildPlan(parseOptions(['--dry-run', ...RECOVERY_IDS.flatMap((id) => ['--scenario', id])]));
  const planned = (id) => plan.scenarios.find((entry) => entry.id === id);
  const lane = (id) => laneOrigin(byId(id).lane).x;
  const overflow = planned('collect-overflow');
  assert.deepEqual(overflow.prepare.slice(-3), [
    `give ${BOT} minecraft:iron_axe 1`,
    `give ${BOT} minecraft:cobblestone ${34 * 64}`,
    `give ${BOT} minecraft:oak_log 58`,
  ]);
  assert.ok(
    overflow.fixture.includes(`setblock ${lane('collect-overflow') + 3} -60 0 minecraft:chest[facing=west]{Items:[]}`),
  );
  assert.ok(overflow.verify.includes(`data get block ${lane('collect-overflow') + 3} -60 0 Items`));
  assert.ok(!planned('collect-overflow-no-storage').fixture.some((command) => command.includes('chest')));
  assert.match(
    planned('collect-overflow-storage-full').fixture.join('\n'),
    /Slot:26b,id:"minecraft:cobblestone",count:64/,
  );
  const withdraw = planned('tool-loss-withdraw');
  assert.deepEqual(withdraw.prepare.slice(-1), [`give ${BOT} ${WORN_PICKAXE} 1`]);
  assert.match(
    withdraw.fixture.join('\n'),
    /Items:\[\{Slot:0b,id:"minecraft:stone_pickaxe",count:1\},\{Slot:1b,id:"minecraft:oak_log",count:5\}\]/,
  );
  const x = lane('tool-loss-craft');
  assert.ok(planned('tool-loss-craft').fixture.includes(`setblock ${x + 3} -60 0 minecraft:crafting_table`));
  assert.deepEqual(planned('tool-loss-craft').prepare.slice(-2), [
    `give ${BOT} ${WORN_PICKAXE} 1`,
    `give ${BOT} minecraft:oak_log 2`,
  ]);
  assert.ok(planned('tool-loss-craft').fixture.includes(`fill ${x - 7} -60 -3 ${x - 7} -60 4 minecraft:cobblestone`));
  for (let z = -3; z <= 4; z++)
    assert.ok(
      planned('tool-loss-no-replacement').verify.some((command) => command.endsWith(`-60 ${z} minecraft:cobblestone`)),
    );
  assert.match(
    formatPlan(plan),
    /\[collect-overflow\][\s\S]*store-when-full[\s\S]*\[tool-loss-craft\][\s\S]*replace-tool/,
  );
});

/** Runs a recovery scenario against the fake world; `setup` seeds it and returns the adapter behaviours. */
async function runRecoveryScenario(id, setup, options = {}) {
  const scenario = byId(id);
  const { x } = laneOrigin(scenario.lane);
  const world = fakeWorld({ start: { x: x + 0.5, y: -60, z: 0.5 } });
  world.mode = 'agent';
  const behaviors = setup(world, x);
  const deps = fakeDeps(world, { behaviors });
  deps.connect = async () =>
    Object.assign(world.adapter(behaviors), { leaseId: 'lease-1', leaseError: null, acquire: async () => {} });
  deps.startFabricClient = deps.startBot;
  // The fake seeds a chest with no listed items as non-empty; empty it the way the real fixture is.
  const emptied = {
    ...scenario,
    plan(input) {
      const plan = scenario.plan(input);
      const { chest } = plan.points;
      const empty = chest && !Object.keys(plan.stock).length;
      return {
        ...plan,
        fixture: [...plan.fixture, ...(empty ? [`data remove block ${chest.x} ${chest.y} ${chest.z} Items`] : [])],
      };
    },
  };
  return runScenario(emptied, env(world, deps, options));
}
const failedChecks = (result) => result.checks.filter((check) => !check.pass).map(({ name }) => name);
const adjust = (world, id, delta, extra) => {
  const stack = world.inventory.find((item) => item.id === id);
  if (stack) stack.count += delta;
  else world.inventory.push({ id, count: delta, ...extra });
  world.inventory = world.inventory.filter((item) => item.count > 0);
};
const LOGS_FULL = 'Inventory full; collected 6 of 16 oak_log. Inventory: 64/74. Returned to the starting point.';
const logCells = (x) => {
  const cells = [];
  for (let dx = -6; dx <= -4; dx++)
    for (let y = -60; y <= -59; y++) for (let z = -1; z <= 1; z++) cells.push(`${x + dx} ${y} ${z}`);
  return cells;
};

function overflowWorld({ deposit, inspect = true } = {}) {
  return (world, x) => {
    const cells = logCells(x);
    for (const cell of cells) world.blocks[cell] = 'minecraft:oak_log';
    const mine = (count) => {
      for (const cell of cells.filter((key) => world.blocks[key]).slice(0, count)) delete world.blocks[cell];
    };
    let collects = 0;
    const chest = { name: 'minecraft:chest', x: x + 3, y: -60, z: 0 };
    return {
      collect: async (action) => {
        if (collects++ === 0) {
          assert.deepEqual(action, { type: 'collect', block: 'minecraft:oak_log', count: 16 });
          adjust(world, 'minecraft:oak_log', 6);
          mine(6);
          throw new Error(LOGS_FULL);
        }
        adjust(world, 'minecraft:oak_log', action.count);
        mine(action.count);
        return { status: 'completed', message: 'Collected requested items.' };
      },
      deposit:
        deposit ??
        (async () => {
          const held = world.inventory.find((item) => item.id === 'minecraft:oak_log').count;
          adjust(world, 'minecraft:oak_log', -held);
          world.chest.push({ id: 'minecraft:oak_log', count: held });
          world.containers = [{ ...chest, items: [{ name: 'minecraft:oak_log', count: held }] }];
          return { status: 'completed', message: `Deposited ${held} oak_log.`, container: { ...chest, before: [] } };
        }),
      inspect_storage: async (action) => {
        assert.deepEqual(action.containers, [{ x: x + 3, y: -60, z: 0 }]);
        if (!inspect) throw new Error('The container is gone.');
        return { status: 'completed', message: 'Refreshed the requested storage from the server.' };
      },
    };
  };
}

test('collect-overflow passes when the server confirms the stored logs, the collected remainder and the scoped refresh', async () => {
  const passed = await runRecoveryScenario('collect-overflow', overflowWorld());
  assert.equal(passed.status, 'pass', JSON.stringify(failedChecks(passed)));
  const stale = await runRecoveryScenario('collect-overflow', overflowWorld({ inspect: false }));
  assert.deepEqual(failedChecks(stale), [
    'scoped inspection completes and the refreshed bridge contents agree with the server chest',
  ]);
  // A deposit that moves only half the logs: the report and the server show 32 stored, not 64.
  const half = await runRecoveryScenario('collect-overflow', (world, x) => {
    const behaviors = overflowWorld()(world, x);
    behaviors.deposit = async () => {
      adjust(world, 'minecraft:oak_log', -32);
      world.chest.push({ id: 'minecraft:oak_log', count: 32 });
      const container = { name: 'minecraft:chest', x: x + 3, y: -60, z: 0, before: [] };
      return { status: 'completed', message: 'Deposited 32 oak_log.', container };
    };
    return behaviors;
  });
  assert.equal(half.status, 'fail');
  assert.match(half.reason, /64 stored in one trip/);
  // Merged drops on the ground (two logs in one item entity, or three across two entities) are summed by Item.count.
  for (const [groundItems, heldDrop] of [
    [[2], 0],
    [[2, 1], 1],
  ]) {
    const onGround = groundItems.reduce((sum, count) => sum + count, 0);
    const merged = await runRecoveryScenario('collect-overflow', (world, x) => {
      const behaviors = overflowWorld()(world, x);
      const collect = behaviors.collect;
      let calls = 0;
      behaviors.collect = async (action) => {
        const call = ++calls;
        const result = await collect(action);
        if (call === 2) {
          if (heldDrop) adjust(world, 'minecraft:oak_log', -heldDrop);
          for (const key of logCells(x)
            .filter((cell) => world.blocks[cell])
            .slice(0, onGround - heldDrop))
            delete world.blocks[key];
          world.groundItems = groundItems;
        }
        return result;
      };
      return behaviors;
    });
    const dropCheck = merged.checks.find(
      (check) => check.name === 'every mined log is held, stored, or on the ground; none vanished',
    );
    assert.equal(dropCheck.pass, true, JSON.stringify(dropCheck));
    assert.equal(dropCheck.ground, onGround);
  }
});

test('collect-overflow-no-storage and -storage-full pass on clean failures that keep the progress', async () => {
  const none = await runRecoveryScenario(
    'collect-overflow-no-storage',
    overflowWorld({
      deposit: async () => {
        throw new Error('No chest or barrel within 16 blocks. Move near storage first.');
      },
    }),
  );
  assert.equal(none.status, 'pass', JSON.stringify(failedChecks(none)));
  const full = await runRecoveryScenario('collect-overflow-storage-full', (world, x) => {
    const behaviors = overflowWorld({
      deposit: async () => {
        throw Object.assign(new Error(`The chest at ${x + 3} -60 0 is full; deposited 0 of 64 oak_log.`), {
          container: { name: 'minecraft:chest', x: x + 3, y: -60, z: 0, before: [] },
        });
      },
    })(world, x);
    return behaviors;
  });
  assert.equal(full.status, 'pass', JSON.stringify(failedChecks(full)));
  // A deposit that stored the logs anyway is not the clean failure the scenario expects.
  const moved = await runRecoveryScenario('collect-overflow-no-storage', (world, x) => {
    const behaviors = overflowWorld()(world, x);
    const deposit = behaviors.deposit;
    behaviors.deposit = async (action) => {
      await deposit(action);
      throw new Error('No chest or barrel within 16 blocks. Move near storage first.');
    };
    return behaviors;
  });
  assert.equal(moved.status, 'fail');
});

const LOSS_MESSAGE = 'Collection stopped because no pickaxe remains. Inventory: 2/5. Returned to the starting point.';
function toolWorld(source, { leftovers = true } = {}) {
  return (world, x) => {
    const cells = Array.from({ length: 8 }, (_, index) => `${x - 7} -60 ${index - 3}`);
    for (const cell of cells) world.blocks[cell] = 'minecraft:cobblestone';
    if (source === 'craft') world.blocks[`${x + 3} -60 0`] = 'minecraft:crafting_table';
    const mine = (count) => {
      for (const cell of cells.filter((key) => world.blocks[key]).slice(0, count)) delete world.blocks[cell];
    };
    const chest = { name: 'minecraft:chest', x: x + 3, y: -60, z: 0 };
    if (source === 'storage') world.containers = [{ ...chest, items: null }];
    let collects = 0;
    return {
      collect: async (action) => {
        if (collects++ === 0) {
          adjust(world, 'minecraft:wooden_pickaxe', -1);
          adjust(world, 'minecraft:cobblestone', 2);
          mine(2);
          throw new Error(LOSS_MESSAGE);
        }
        adjust(world, 'minecraft:cobblestone', action.count);
        mine(action.count);
        for (const item of world.inventory) if (/_pickaxe$/.test(item.id)) item.damage = action.count;
        return { status: 'completed', message: 'Collected requested items.' };
      },
      withdraw: async (action) => {
        const before = [
          { name: 'minecraft:stone_pickaxe', count: 1 },
          { name: 'minecraft:oak_log', count: 5 },
        ];
        world.containers = [{ ...chest, items: before }];
        if (action.item !== 'minecraft:stone_pickaxe')
          throw Object.assign(
            new Error(`The chest at ${x + 3} -60 0 holds no wooden_pickaxe; withdrew 0 of 1 wooden_pickaxe.`),
            {
              container: { ...chest, before },
            },
          );
        world.chest = world.chest.filter((item) => item.id !== 'minecraft:stone_pickaxe');
        world.containers = [{ ...chest, items: [{ name: 'minecraft:oak_log', count: 5 }] }];
        adjust(world, 'minecraft:stone_pickaxe', 1, { damage: 0 });
        return { status: 'completed', message: 'Withdrew 1 stone_pickaxe.', container: { ...chest, before } };
      },
      craft: async (action) => {
        const recipes = {
          'minecraft:oak_planks': [
            ['minecraft:oak_log', -2],
            ['minecraft:oak_planks', 8],
          ],
          'minecraft:stick': [
            ['minecraft:oak_planks', -2],
            ['minecraft:stick', leftovers ? 4 : 2],
          ],
          'minecraft:wooden_pickaxe': [
            ['minecraft:oak_planks', -3],
            ['minecraft:stick', -2],
            ['minecraft:wooden_pickaxe', 1],
          ],
        };
        for (const [id, delta] of recipes[action.item]) adjust(world, id, delta, { damage: 0 });
        return { status: 'completed', message: `Crafted ${action.item}.` };
      },
    };
  };
}

test('tool-loss-withdraw and tool-loss-craft pass when the server confirms the replacement and the quota', async () => {
  const withdrawn = await runRecoveryScenario('tool-loss-withdraw', toolWorld('storage'));
  assert.equal(withdrawn.status, 'pass', JSON.stringify(failedChecks(withdrawn)));
  // Fabric reports main-inventory slots for the withdrawal; the mod moves the pickaxe into the hotbar, so it finishes too.
  const fabricWorld = (world, x) => {
    const behaviors = toolWorld('storage')(world, x);
    world.onObserve = () => ({ backend: 'fabric' });
    return behaviors;
  };
  const fabric = await runRecoveryScenario('tool-loss-withdraw', fabricWorld, { backend: 'fabric' });
  assert.equal(fabric.status, 'pass', JSON.stringify(failedChecks(fabric)));
  const crafted = await runRecoveryScenario('tool-loss-craft', toolWorld('craft'), { backend: 'fabric' });
  assert.equal(crafted.status, 'pass', JSON.stringify(failedChecks(crafted)));
  // Two sticks too few: the leftovers disagree with the crafts the report lists.
  const short = await runRecoveryScenario('tool-loss-craft', toolWorld('craft', { leftovers: false }));
  assert.deepEqual(failedChecks(short), [
    'the crafts were planks, sticks and the pickaxe: three planks and two sticks are left, the logs are used, and the table stands',
  ]);
});

test('tool-loss-no-replacement passes on a clear failure with no further mining', async () => {
  const none = await runRecoveryScenario('tool-loss-no-replacement', toolWorld('none'));
  assert.equal(none.status, 'pass', JSON.stringify(failedChecks(none)));
  // Storage within reach would have been tried: the message no longer says none is nearby.
  const nearby = await runRecoveryScenario('tool-loss-no-replacement', (world, x) => {
    const behaviors = toolWorld('none')(world, x);
    world.containers = [{ name: 'minecraft:chest', x: x + 3, y: -60, z: 0, items: [] }];
    return behaviors;
  });
  assert.match(nearby.reason, /recovery fails clearly with no replacement/);
});

const SMELT_IDS = [
  'smelt-exact',
  'smelt-charcoal-logs',
  'smelt-place-furnace',
  'smelt-missing-fuel',
  'smelt-no-furnace',
  'smelt-furnace-in-use',
  'smelt-cancel',
  'smelt-stop',
];
const BUILD_IDS = [
  'build-floor',
  'build-wall',
  'build-bridge',
  'build-occupied',
  'build-missing-blocks',
  'build-unsupported',
  'build-cancel',
  'build-stop',
];

test('smelt scenarios join --fast only with --experimental, plan their furnace fixtures and add no release gate', () => {
  for (const backend of ['bot', 'fabric']) {
    const ids = (...argv) => parseOptions([...argv, '--backend', backend]).scenarios.map(({ id }) => id);
    for (const id of SMELT_IDS) assert.ok(ids('--fast', '--experimental').includes(id), `${backend} runs ${id}`);
    // The suites the release candidate reviews require leave them out.
    for (const suite of ['--fast', '--all']) assert.ok(!ids(suite).some((id) => id.includes('smelt')), suite);
  }
  assert.deepEqual(scenarioIds.slice(-(SMELT_IDS.length + BUILD_IDS.length), -BUILD_IDS.length), SMELT_IDS);
  const plan = buildPlan(parseOptions(['--dry-run', ...SMELT_IDS.flatMap((id) => ['--scenario', id])]));
  const planned = (id) => plan.scenarios.find((entry) => entry.id === id);
  const lane = (id) => laneOrigin(byId(id).lane).x;
  const exact = planned('smelt-exact');
  const x = lane('smelt-exact');
  assert.ok(exact.fixture.includes(`setblock ${x + 2} -60 0 minecraft:furnace[facing=west]`));
  assert.deepEqual(exact.prepare.slice(-2), [
    `give ${BOT} minecraft:cobblestone 3`,
    `give ${BOT} minecraft:oak_planks 2`,
  ]);
  assert.ok(exact.verify.includes(`data get block ${x + 2} -60 0 Items`));
  assert.ok(exact.verify.includes(`execute if block ${x + 2} -60 0 minecraft:furnace`));
  assert.deepEqual(planned('smelt-charcoal-logs').prepare.slice(-1), [`give ${BOT} minecraft:oak_log 7`]);
  for (const id of ['smelt-place-furnace', 'smelt-no-furnace']) {
    assert.ok(!planned(id).fixture.some((command) => command.includes('furnace')), id);
    assert.equal(
      planned(id).verify.filter((command) => /^execute if block -?\d+ -60 -?\d+ minecraft:furnace$/.test(command))
        .length,
      8,
      `${id} reads the eight blocks beside the start`,
    );
  }
  assert.ok(planned('smelt-place-furnace').prepare.includes(`give ${BOT} minecraft:furnace 1`));
  assert.ok(!planned('smelt-no-furnace').prepare.some((command) => command.includes('furnace')));
  assert.deepEqual(planned('smelt-missing-fuel').prepare.slice(-1), [`give ${BOT} minecraft:cobblestone 3`]);
  assert.ok(
    planned('smelt-furnace-in-use').fixture.includes(
      `setblock ${lane('smelt-furnace-in-use') + 2} -60 0 minecraft:furnace[facing=west]{Items:[{Slot:2b,id:"minecraft:iron_ingot",count:64}]}`,
    ),
  );
  assert.match(formatPlan(plan), /\[smelt-cancel\][\s\S]*\/v1\/cancel[\s\S]*\[smelt-stop\][\s\S]*mc-agent stop/);
  // Experimental: the scenarios name the roadmap, never a release gate.
  for (const id of SMELT_IDS) assert.match(byId(id).release.join(' '), /not a v0\.1 release gate/);
  assert.doesNotMatch(JSON.stringify(ACCEPTANCE_GATES), /smelt/i);
});

/**
 * Runs a smelt scenario against the fake world. `setup(world, furnace, clock)` returns the adapter behaviours;
 * `furnace` is the fixture's furnace position (two blocks east of the start).
 */
async function runSmeltScenario(id, setup, options = {}) {
  const scenario = byId(id);
  const { x } = laneOrigin(scenario.lane);
  const world = fakeWorld({ start: { x: x + 0.5, y: -60, z: 0.5 } });
  const clock = { now: 0 };
  const behaviors = setup(world, { x: x + 2, y: -60, z: 0 }, clock);
  const deps = fakeDeps(world, { behaviors, clock });
  deps.connect = async () =>
    Object.assign(world.adapter(behaviors), { leaseId: 'lease-1', leaseError: null, acquire: async () => {} });
  deps.startFabricClient = deps.startBot;
  return runScenario(scenario, env(world, deps, options));
}
const place = ({ x, y, z }) => `${x} ${y} ${z}`;
const finish = (world, status, message) => {
  world.job = { status, message };
  if (status === 'completed') return world.job;
  throw new Error(message);
};

/** A backend that smelts instantly: input and fuel leave the inventory and every output arrives. */
const smelts =
  (used, { keep = 0, at } = {}) =>
  (world, furnace) => ({
    smelt: async ({ item, count }, { onProgress }) => {
      for (const [name, amount] of Object.entries(used)) adjust(world, name, -amount);
      for (let taken = 1; taken <= count - keep; taken++) {
        adjust(world, item, 1);
        if (taken < count) onProgress({ status: 'running', message: smeltMessages.progress(taken, count, item) });
      }
      // A backend that reports the whole smelt but left an output behind.
      if (keep) world.furnaces[place(furnace)] = [{ Slot: 2, id: item, count: keep }];
      return finish(world, 'completed', smeltMessages.done(count, item, at ?? furnace));
    },
  });

test('smelt-exact and smelt-charcoal-logs pass only when the server shows every output taken and the furnace empty', async () => {
  const stone = { 'minecraft:cobblestone': 3, 'minecraft:oak_planks': 2 };
  const exact = await runSmeltScenario('smelt-exact', smelts(stone));
  assert.equal(exact.status, 'pass', JSON.stringify(failedChecks(exact)));
  assert.deepEqual(exact.observations.final.server.inventory, { 'minecraft:stone': 3 });
  assert.deepEqual(exact.observations.final.server.furnace, { input: null, fuel: null, output: null });
  const fabric = await runSmeltScenario('smelt-exact', smelts(stone), { backend: 'fabric' });
  assert.equal(fabric.status, 'pass', JSON.stringify(failedChecks(fabric)));
  const charcoal = await runSmeltScenario('smelt-charcoal-logs', smelts({ 'minecraft:oak_log': 7 }));
  assert.equal(charcoal.status, 'pass', JSON.stringify(failedChecks(charcoal)));

  // The job reports three, but one is still in the furnace.
  const left = await runSmeltScenario('smelt-exact', smelts(stone, { keep: 1 }));
  assert.deepEqual(failedChecks(left), [
    'server inventory holds exactly the output: the input and fuel are used up',
    'the furnace still stands and its three slots are empty',
  ]);
  // Fuel that was never used: the inventory is not exactly the output.
  const unburned = await runSmeltScenario('smelt-exact', smelts({ 'minecraft:cobblestone': 3 }));
  assert.deepEqual(failedChecks(unburned), [
    'server inventory holds exactly the output: the input and fuel are used up',
  ]);
  // The message names another furnace.
  const elsewhere = await runSmeltScenario('smelt-exact', smelts(stone, { at: { x: 1, y: 2, z: 3 } }));
  assert.deepEqual(failedChecks(elsewhere), ['job completed and reports the amount and the furnace']);
  // No progress was reported while the furnace ran.
  const silent = await runSmeltScenario('smelt-exact', (world, furnace) => {
    const { smelt } = smelts(stone)(world, furnace);
    return { smelt: (action) => smelt(action, { onProgress: () => {} }) };
  });
  assert.deepEqual(failedChecks(silent), ['the running job reported each item as it was taken, in order']);
});

test('smelt-place-furnace passes only when the server shows the furnace at the block the job reported', async () => {
  const placing =
    ({ block = true, reported, keepFurnace = false } = {}) =>
    (world) => ({
      smelt: async ({ item, count }) => {
        const { x } = laneOrigin(byId('smelt-place-furnace').lane);
        const at = { x: x + 1, y: -60, z: 0 };
        if (block) {
          world.blocks[place(at)] = 'minecraft:furnace';
          world.furnaces[place(at)] = [];
        }
        if (!keepFurnace) adjust(world, 'minecraft:furnace', -1);
        adjust(world, 'minecraft:cobblestone', -1);
        adjust(world, 'minecraft:oak_planks', -1);
        adjust(world, item, 1);
        const said = reported ?? at;
        return finish(world, 'completed', smeltMessages.placed(said) + smeltMessages.done(count, item, said));
      },
    });
  const passed = await runSmeltScenario('smelt-place-furnace', placing());
  assert.equal(passed.status, 'pass', JSON.stringify(failedChecks(passed)));
  assert.deepEqual(passed.observations.final.server.inventory, { 'minecraft:stone': 1 });
  assert.equal(passed.observations.final.placed.block, true);

  const missing = await runSmeltScenario('smelt-place-furnace', placing({ block: false }));
  assert.deepEqual(failedChecks(missing), [
    'exactly one furnace now stands beside the start, at the block the job reported',
    'the placed furnace is empty',
    'the bridge reports the placed furnace among nearby blocks',
  ]);
  const { x } = laneOrigin(byId('smelt-place-furnace').lane);
  const wrong = await runSmeltScenario('smelt-place-furnace', placing({ reported: { x: x - 1, y: -60, z: 0 } }));
  assert.ok(
    failedChecks(wrong).includes('exactly one furnace now stands beside the start, at the block the job reported'),
  );
  const kept = await runSmeltScenario('smelt-place-furnace', placing({ keepFurnace: true }));
  assert.deepEqual(failedChecks(kept), [
    'server inventory holds one stone and nothing else: the furnace, cobblestone and plank are used',
  ]);
});

test('smelt refusals pass on the exact sentence with the inventory, furnace and position untouched', async () => {
  const FUEL = 'Missing fuel for 3 stone: need 1 coal or charcoal, or 2 planks or logs of one type beyond the input.';
  const NONE = 'Smelting stone needs a furnace; none is within 16 blocks and none is held.';
  const refuses =
    (message, effect = () => {}) =>
    (world, furnace) => ({
      smelt: async () => {
        effect(world, furnace);
        return finish(world, 'failed', typeof message === 'function' ? message(furnace) : message);
      },
    });
  const inUse = (furnace) => `The furnace at ${place(furnace)} is in use (64 iron_ingot). Empty it first.`;
  for (const [id, message] of [
    ['smelt-missing-fuel', FUEL],
    ['smelt-no-furnace', NONE],
    ['smelt-furnace-in-use', inUse],
  ]) {
    const passed = await runSmeltScenario(id, refuses(message));
    assert.equal(passed.status, 'pass', `${id}: ${JSON.stringify(failedChecks(passed))}`);
    const vague = await runSmeltScenario(id, refuses('Could not smelt.'));
    assert.deepEqual(failedChecks(vague), ['job failed with the expected sentence'], id);
  }
  const fabric = await runSmeltScenario('smelt-furnace-in-use', refuses(inUse), { backend: 'fabric' });
  assert.equal(fabric.status, 'pass', JSON.stringify(failedChecks(fabric)));

  // The right sentence, but the player walked off first.
  const walked = (world) => {
    world.pos.x += 2;
  };
  for (const [id, message] of [
    ['smelt-missing-fuel', FUEL],
    ['smelt-no-furnace', NONE],
  ])
    assert.deepEqual(
      failedChecks(await runSmeltScenario(id, refuses(message, walked))),
      ['refused before moving: server Pos is unchanged'],
      id,
    );
  // Walking up to the furnace in use is expected.
  const near = await runSmeltScenario('smelt-furnace-in-use', refuses(inUse, walked));
  assert.equal(near.status, 'pass', JSON.stringify(failedChecks(near)));
  // The right sentence, but input went into the furnace.
  const inserted = await runSmeltScenario(
    'smelt-furnace-in-use',
    refuses(inUse, (world, furnace) => {
      adjust(world, 'minecraft:cobblestone', -3);
      world.furnaces[place(furnace)].push({ Slot: 0, id: 'minecraft:cobblestone', count: 3 });
    }),
  );
  assert.deepEqual(failedChecks(inserted), [
    'server inventory is unchanged',
    'the furnace holds exactly what it held before',
  ]);
  // A furnace placed although none was held.
  const conjured = await runSmeltScenario(
    'smelt-no-furnace',
    refuses(NONE, (world, furnace) => {
      world.blocks[`${furnace.x - 1} -60 0`] = 'minecraft:furnace';
    }),
  );
  assert.deepEqual(failedChecks(conjured), ['no furnace was placed beside the start']);
});

/**
 * A backend that loads the furnace, takes the first stone and then waits for cancel or stop. The furnace smelts its
 * next stone 3 s after the interrupt. `said` builds the terminal message; `keepsTaking` takes that stone anyway.
 */
function interruptedSmelt({ said, keepsTaking = false, takeInputBack = false, manual = true } = {}) {
  return (world, furnace, clock) => {
    let interruptedAt = null;
    let fail;
    const end = (reason) => {
      if (world.job?.status !== 'running') return;
      interruptedAt = clock.now;
      if (takeInputBack) adjust(world, 'minecraft:cobblestone', 2);
      const progress = smeltMessages.interrupted({
        loaded: true,
        taken: 1,
        count: 3,
        item: 'minecraft:stone',
        at: furnace,
      });
      world.job = { status: 'cancelled', message: said ? said(reason, progress) : `${reason} ${progress}` };
      fail(new Error(reason));
    };
    const contents = () => {
      if (interruptedAt === null || clock.now - interruptedAt < 3000)
        return [
          ...(takeInputBack ? [] : [{ Slot: 0, id: 'minecraft:cobblestone', count: 2 }]),
          { Slot: 1, id: 'minecraft:oak_planks', count: 1 },
        ];
      if (keepsTaking && !world.inventory.some((item) => item.id === 'minecraft:stone' && item.count === 2))
        adjust(world, 'minecraft:stone', 1);
      return [
        { Slot: 0, id: 'minecraft:cobblestone', count: 1 },
        ...(keepsTaking ? [] : [{ Slot: 2, id: 'minecraft:stone', count: 1 }]),
      ];
    };
    return {
      smelt: async (_action, { onProgress }) => {
        world.mode = 'agent';
        world.furnaces[place(furnace)] = contents;
        adjust(world, 'minecraft:cobblestone', -3);
        adjust(world, 'minecraft:oak_planks', -2);
        adjust(world, 'minecraft:stone', 1);
        world.job = { status: 'running', message: smeltMessages.progress(1, 3, 'minecraft:stone') };
        const interrupted = new Promise((_resolve, reject) => {
          fail = reject;
        });
        onProgress(world.job);
        return interrupted;
      },
      cancel: async () => end('Cancelled by agent.'),
      cli: (args) => {
        if (args[0] !== 'stop') return undefined;
        if (manual) world.mode = 'manual';
        end('Emergency stop requested.');
        return { code: 0, stdout: '{"ok":true}', stderr: '' };
      },
    };
  };
}

test('smelt-cancel and smelt-stop pass when the furnace keeps the rest and nothing more reaches the inventory', async () => {
  for (const [id, backend] of [
    ['smelt-cancel', 'bot'],
    ['smelt-stop', 'bot'],
    ['smelt-cancel', 'fabric'],
    ['smelt-stop', 'fabric'],
  ]) {
    const record = await runSmeltScenario(id, interruptedSmelt(), { backend });
    assert.equal(record.status, 'pass', `${id} ${backend}: ${JSON.stringify(failedChecks(record))}`);
    assert.deepEqual(record.observations.settled.server.inventory, { 'minecraft:stone': 1 });
    assert.deepEqual(record.observations.later.server.furnace, {
      input: { id: 'minecraft:cobblestone', count: 1 },
      fuel: null,
      output: { id: 'minecraft:stone', count: 1 },
    });
    assert.match(
      record.observations.settled.job.message,
      id === 'smelt-cancel'
        ? /^Cancelled by agent\. Smelted 1 of 3 stone\. The furnace at \d+ -60 0 still holds the other 2, smelted or not, and any unburned fuel\.$/
        : /^Emergency stop requested\. Smelted 1 of 3 stone\. The furnace at \d+ -60 0 still holds the other 2, smelted or not, and any unburned fuel\.$/,
    );
  }
});

test('smelt-cancel and smelt-stop fail when the interrupted smelt goes on, loses items or hides its progress', async () => {
  const taking = await runSmeltScenario('smelt-cancel', interruptedSmelt({ keepsTaking: true }));
  assert.deepEqual(failedChecks(taking), [
    'the furnace smelted its next stone on its own and nothing more reached the inventory',
  ]);
  const bare = await runSmeltScenario('smelt-stop', interruptedSmelt({ said: (reason) => reason }));
  assert.deepEqual(failedChecks(bare), [
    'the job message is the reason followed by what was taken and what the furnace keeps',
  ]);
  const emptied = await runSmeltScenario('smelt-cancel', interruptedSmelt({ takeInputBack: true }));
  assert.ok(
    failedChecks(emptied).includes(
      'inventory and furnace account for every input item; no cobblestone or planks came back',
    ),
  );
  const held = await runSmeltScenario('smelt-stop', interruptedSmelt({ manual: false }));
  assert.deepEqual(failedChecks(held), ['emergency stop returned control (mode manual)']);
  // The smelt finished before the interrupt could land: nothing was interrupted.
  const stone = { 'minecraft:cobblestone': 3, 'minecraft:oak_planks': 2 };
  const early = await runSmeltScenario('smelt-cancel', smelts(stone));
  assert.equal(early.status, 'fail');
  assert.ok(failedChecks(early).includes('job cancelled, not failed or completed'));
});

const COBBLE = 'minecraft:cobblestone';

test('build scenarios join --fast only with --experimental, plan every cell read and add no release gate', () => {
  for (const backend of ['bot', 'fabric']) {
    const ids = (...argv) => parseOptions([...argv, '--backend', backend]).scenarios.map(({ id }) => id);
    for (const id of BUILD_IDS) assert.ok(ids('--fast', '--experimental').includes(id), `${backend} runs ${id}`);
    for (const suite of ['--fast', '--all']) assert.ok(!ids(suite).some((id) => id.startsWith('build-')), suite);
  }
  assert.deepEqual(scenarioIds.slice(-BUILD_IDS.length), BUILD_IDS);
  const plan = buildPlan(parseOptions(['--dry-run', ...BUILD_IDS.flatMap((id) => ['--scenario', id])]));
  const planned = (id) => plan.scenarios.find((entry) => entry.id === id);
  const lane = (id) => laneOrigin(byId(id).lane).x;
  const floor = planned('build-floor');
  const x = lane('build-floor');
  assert.equal(floor.points.cells.length, 9);
  assert.deepEqual(floor.prepare.slice(-1), [`give ${BOT} minecraft:cobblestone 12`]);
  for (const cell of floor.points.cells) {
    assert.ok(floor.verify.includes(`execute if block ${place(cell)} minecraft:cobblestone`), place(cell));
    assert.ok(floor.verify.includes(`execute if block ${place(cell)} minecraft:air`), place(cell));
  }
  assert.ok(floor.verify.includes(`execute if block ${x + 2} -60 -1 minecraft:cobblestone`));
  assert.deepEqual(
    planned('build-wall').points.cells.map(({ y }) => y),
    [-59, -59, -59, -59, -60, -60, -60, -60],
    'the wall lists its top layer first; the backend orders it',
  );
  const bx = lane('build-bridge');
  assert.ok(planned('build-bridge').fixture.includes(`setblock ${bx + 2} -60 2 minecraft:stone`));
  assert.ok(planned('build-bridge').fixture.includes(`setblock ${bx + 2} -59 2 minecraft:stone`));
  assert.ok(planned('build-bridge').points.cells.every(({ y }) => y === -59));
  assert.ok(planned('build-occupied').fixture.includes(`setblock ${lane('build-occupied') + 3} -60 0 minecraft:stone`));
  assert.deepEqual(planned('build-missing-blocks').prepare.slice(-1), [`give ${BOT} minecraft:cobblestone 5`]);
  assert.deepEqual(
    planned('build-unsupported').points.cells.map(({ y }) => y),
    [-60, -57],
  );
  assert.equal(planned('build-cancel').points.cells.length, 12);
  assert.match(formatPlan(plan), /\[build-cancel\][\s\S]*\/v1\/cancel[\s\S]*\[build-stop\][\s\S]*mc-agent stop/);
  for (const id of BUILD_IDS) {
    assert.equal(byId(id).experimental, true, id);
    assert.match(byId(id).release.join(' '), /not a v0\.1 release gate/);
  }
  assert.doesNotMatch(
    JSON.stringify(ACCEPTANCE_GATES),
    /build-(?:floor|wall|bridge|occupied|missing|unsupported|cancel|stop)/,
  );
});

/**
 * Runs a build scenario against the fake world, whose cells start as air and whose fixture stone is in place.
 * `setup(world, plan, clock)` returns the adapter behaviours.
 */
async function runBuildScenario(id, setup, options = {}) {
  const scenario = byId(id);
  const plan = scenario.plan({ bot: BOT, lane: scenario.lane });
  const world = fakeWorld({ start: { ...plan.points.start } });
  for (const cell of plan.points.cells) world.blocks[place(cell)] = 'minecraft:air';
  for (const cell of plan.points.stone) world.blocks[place(cell)] = 'minecraft:stone';
  const clock = { now: 0 };
  const behaviors = setup(world, plan, clock);
  const deps = fakeDeps(world, { behaviors, clock });
  deps.connect = async () =>
    Object.assign(world.adapter(behaviors), { leaseId: 'lease-1', leaseError: null, acquire: async () => {} });
  deps.startFabricClient = deps.startBot;
  return runScenario(scenario, env(world, deps, options));
}
// The order src/building.js gives cells on open ground: lowest first, then by x and z.
const byPosition = (cells) => [...cells].sort((a, b) => a.y - b.y || a.x - b.x || a.z - b.z);

/** A backend that places every cell at once and reports the build done. */
const builds =
  ({ skipLast = false, order = byPosition, listed = true, effect = () => {} } = {}) =>
  (world, plan) => ({
    build: async ({ block, cells }, { onProgress }) => {
      const sequence = order(cells);
      const placed = [];
      for (const cell of sequence) {
        if (!(skipLast && cell === sequence.at(-1))) {
          world.blocks[place(cell)] = block;
          adjust(world, block, -1);
        }
        placed.push({ x: cell.x, y: cell.y, z: cell.z });
        onProgress({ status: 'running', message: buildMessages.progress(placed.length, cells.length, block) });
      }
      effect(world, plan);
      world.job = { status: 'completed', message: buildMessages.done(cells.length, block), ...(listed && { placed }) };
      return world.job;
    },
  });

test('build-floor, build-wall and build-bridge pass only when the server shows every cell built in a supported order', async () => {
  for (const id of ['build-floor', 'build-wall', 'build-bridge'])
    for (const backend of ['bot', 'fabric']) {
      const record = await runBuildScenario(id, builds(), { backend });
      assert.equal(record.status, 'pass', `${id} ${backend}: ${JSON.stringify(failedChecks(record))}`);
    }
  const floor = await runBuildScenario('build-floor', builds());
  assert.deepEqual(floor.observations.final.server.inventory, { [COBBLE]: 3 });
  assert.ok(Object.values(floor.observations.final.server.cells).every((name) => name === COBBLE));

  // The job says every block went in, but the server shows one cell still empty.
  assert.deepEqual(failedChecks(await runBuildScenario('build-floor', builds({ skipLast: true }))), [
    'the server shows cobblestone in every cell, each read on its own',
    'server inventory lost exactly one cobblestone per cell',
  ]);
  // The top layer before the bottom: the first top block had nothing to rest on.
  const topFirst = (cells) => [...cells].sort((a, b) => b.y - a.y || a.x - b.x);
  assert.deepEqual(failedChecks(await runBuildScenario('build-wall', builds({ order: topFirst }))), [
    'each block was placed on the ground or against a fixture block or one placed before it',
  ]);
  // The bridge from its far end: the first block floated.
  const farFirst = (cells) => [...cells].sort((a, b) => b.x - a.x);
  assert.deepEqual(failedChecks(await runBuildScenario('build-bridge', builds({ order: farFirst }))), [
    'each block was placed on the ground or against a fixture block or one placed before it',
  ]);
  // A backend that broke the pillar it built from.
  const broke = builds({
    effect: (world, plan) => {
      world.blocks[place(plan.points.stone[1])] = 'minecraft:air';
    },
  });
  assert.deepEqual(failedChecks(await runBuildScenario('build-bridge', broke)), [
    'the fixture blocks were never broken',
  ]);
  // No placed cells on the job.
  assert.deepEqual(failedChecks(await runBuildScenario('build-floor', builds({ listed: false }))), [
    "the job's placed cells are exactly the requested cells, each once",
    'each block was placed on the ground or against a fixture block or one placed before it',
  ]);
});

test('build refusals pass on the exact sentence with every cell, the inventory and the position untouched', async () => {
  const refuses =
    (message, { effect = () => {}, placed = () => [] } = {}) =>
    (world, plan) => ({
      build: async () => {
        effect(world, plan);
        world.job = { status: 'failed', message: message(plan), placed: placed(plan) };
        throw new Error(world.job.message);
      },
    });
  const sentences = {
    'build-occupied': (plan) =>
      `The cell at ${place(plan.points.stone[0])} holds stone; a build fills only empty cells.`,
    'build-missing-blocks': () => 'Building needs 9 cobblestone; 5 held.',
    'build-unsupported': (plan) => `Nothing to place the block at ${place(plan.points.cells[1])} against.`,
  };
  for (const [id, message] of Object.entries(sentences)) {
    for (const backend of ['bot', 'fabric']) {
      const record = await runBuildScenario(id, refuses(message), { backend });
      assert.equal(record.status, 'pass', `${id} ${backend}: ${JSON.stringify(failedChecks(record))}`);
    }
    assert.deepEqual(
      failedChecks(
        await runBuildScenario(
          id,
          refuses(() => 'Could not build.'),
        ),
      ),
      ['job failed with the expected sentence'],
      id,
    );
    const walked = (world) => {
      world.pos.x += 2;
    };
    assert.deepEqual(
      failedChecks(await runBuildScenario(id, refuses(message, { effect: walked }))),
      ['refused before moving: server Pos is unchanged'],
      id,
    );
  }
  // The right sentence, but the supported cell went in first.
  const partly = refuses(sentences['build-unsupported'], {
    effect: (world, plan) => {
      world.blocks[place(plan.points.cells[0])] = COBBLE;
      adjust(world, COBBLE, -1);
    },
    placed: (plan) => [plan.points.cells[0]],
  });
  assert.deepEqual(failedChecks(await runBuildScenario('build-unsupported', partly)), [
    'the job lists no placed cells',
    'every cell holds what it held before, each read on its own',
    'server inventory is unchanged',
  ]);
  // The occupied cell was cleared to make room.
  const cleared = refuses(sentences['build-occupied'], {
    effect: (world, plan) => {
      world.blocks[place(plan.points.stone[0])] = 'minecraft:air';
    },
  });
  assert.deepEqual(failedChecks(await runBuildScenario('build-occupied', cleared)), [
    'every cell holds what it held before, each read on its own',
  ]);
});

/**
 * A backend that places the first three cells of the row, then waits for cancel or stop. `said` builds the terminal
 * message; `extra` places more blocks as the interrupt lands without counting them; `continues` places one more
 * 3 s after the interrupt.
 */
function interruptedBuild({ said, extra = 0, continues = false, manual = true } = {}) {
  return (world, plan, clock) => {
    const order = byPosition(plan.points.cells);
    const placed = [];
    let fail;
    const put = (cell) => {
      world.blocks[place(cell)] = COBBLE;
      adjust(world, COBBLE, -1);
    };
    const end = (reason) => {
      if (world.job?.status !== 'running') return;
      const count = placed.length;
      for (let n = 0; n < extra; n++) put(order[count + n]);
      if (continues) {
        const endedAt = clock.now;
        const next = order[count];
        Object.defineProperty(world.blocks, place(next), {
          enumerable: true,
          get: () => (clock.now - endedAt >= 3000 ? COBBLE : 'minecraft:air'),
        });
      }
      const progress = buildMessages.interrupted({
        placed: count,
        count: order.length,
        block: COBBLE,
        remaining: order.slice(count),
      });
      world.job = { status: 'cancelled', message: said ? said(reason, progress) : `${reason} ${progress}`, placed };
      fail(new Error(reason));
    };
    return {
      build: async (_action, { onProgress }) => {
        world.mode = 'agent';
        for (const cell of order.slice(0, 3)) {
          put(cell);
          placed.push({ x: cell.x, y: cell.y, z: cell.z });
        }
        world.job = { status: 'running', message: buildMessages.progress(3, order.length, COBBLE) };
        const interrupted = new Promise((_resolve, reject) => {
          fail = reject;
        });
        onProgress(world.job);
        return interrupted;
      },
      cancel: async () => end('Cancelled by agent.'),
      cli: (args) => {
        if (args[0] !== 'stop') return undefined;
        if (manual) world.mode = 'manual';
        end('Emergency stop requested.');
        return { code: 0, stdout: '{"ok":true}', stderr: '' };
      },
    };
  };
}

test('build-cancel and build-stop pass when the job counts what the server shows and the rest stays empty', async () => {
  for (const [id, backend] of [
    ['build-cancel', 'bot'],
    ['build-stop', 'bot'],
    ['build-cancel', 'fabric'],
    ['build-stop', 'fabric'],
  ]) {
    const record = await runBuildScenario(id, interruptedBuild(), { backend });
    assert.equal(record.status, 'pass', `${id} ${backend}: ${JSON.stringify(failedChecks(record))}`);
    assert.deepEqual(record.observations.settled.server.inventory, { [COBBLE]: 9 });
    assert.match(
      record.observations.settled.job.message,
      new RegExp(
        `^${id === 'build-cancel' ? 'Cancelled by agent' : 'Emergency stop requested'}\\. Placed 3 of 12 cobblestone\\. 9 cells left: \\d+ -60 2, \\d+ -60 2, \\d+ -60 2, \\d+ -60 2 and 5 more\\.$`,
      ),
    );
  }
});

test('build-cancel and build-stop fail when the build goes on, miscounts or hides its progress', async () => {
  assert.deepEqual(failedChecks(await runBuildScenario('build-cancel', interruptedBuild({ extra: 1 }))), [
    'the job message is the reason followed by the placed count the server shows and the cells left',
    "the job's placed cells are the ones the server shows, in order",
  ]);
  assert.deepEqual(failedChecks(await runBuildScenario('build-stop', interruptedBuild({ continues: true }))), [
    'nothing more was placed or broken after the interrupt',
  ]);
  assert.deepEqual(failedChecks(await runBuildScenario('build-stop', interruptedBuild({ said: (reason) => reason }))), [
    'the job message is the reason followed by the placed count the server shows and the cells left',
  ]);
  assert.deepEqual(failedChecks(await runBuildScenario('build-stop', interruptedBuild({ manual: false }))), [
    'emergency stop returned control (mode manual)',
  ]);
  // The build finished before the interrupt could land: nothing was interrupted.
  const early = await runBuildScenario('build-cancel', builds());
  assert.equal(early.status, 'fail');
  assert.ok(failedChecks(early).includes('job cancelled, not failed or completed'));
});

test('low-health-retreat passes when the server confirms the retreat home and fails when the player stays away', async () => {
  const scenario = byId('low-health-retreat');
  const { x } = laneOrigin(scenario.lane);
  const start = { x: x + 0.5, y: -60, z: 0.5 };
  const run = async ({ arrive = true } = {}) => {
    const world = fakeWorld({ start });
    const clock = { now: 0 };
    let settle;
    let woundedAt = null;
    // The retreat starts when the server reports the damage and ends three seconds later.
    world.onObserve = () => {
      if (world.health > 8 || !world.job || world.job.status !== 'running') return;
      woundedAt ??= clock.now;
      world.job.message = 'Low health: retreating home';
      if (clock.now - woundedAt < 3000) return;
      if (arrive) world.pos = { ...start };
      const message = 'Action interrupted for survival. Check your health and shelter.';
      world.job = { type: 'wait', status: 'failed', message };
      settle(new Error(message));
    };
    const behaviors = {
      set_home: async () => ({ status: 'completed', message: 'Saved home.' }),
      goto: async (action) => {
        assert.deepEqual(action, { type: 'goto', x: x + 16, y: -60, z: 0 });
        world.pos = { x: x + 16.5, y: -60, z: 0.5 };
        return { status: 'completed', message: 'Reached destination.' };
      },
      wait: (action) => {
        assert.deepEqual(action, { type: 'wait', seconds: 60 });
        world.mode = 'agent';
        world.job = { type: 'wait', status: 'running', message: 'Started wait' };
        return new Promise((_, reject) => {
          settle = reject;
        });
      },
    };
    const record = await runScenario(scenario, env(world, fakeDeps(world, { behaviors, clock })));
    return { record, world };
  };
  const { record, world } = await run();
  assert.equal(record.status, 'pass', JSON.stringify(record.checks.filter((check) => !check.pass)));
  assert.ok(world.written.includes(`damage ${BOT} 13 minecraft:generic`));
  assert.equal(world.health, 7);
  const away = await run({ arrive: false });
  assert.equal(away.record.status, 'fail');
  assert.match(away.record.reason, /server Pos is within 2 blocks of home/);
});

test('recovering a delivery needs actual replacements, preserved stock, a bounded cut and manual control', async () => {
  const scenario = byId('restore-delivery-model');
  const plan = scenario.plan({ bot: BOT, lane: scenario.lane });
  assert.equal(plan.patch.length, 24);
  assert.match(plan.hooks.removeStored, /Items\[\{id:"minecraft:oak_log"\}\]$/);
  assert.ok(!parseOptions(['--all']).scenarios.includes(scenario));
  for (const { status = 'criteria_met', stored = 11, held = 4, left = 5, mode = 'manual', pass = false } of [
    { pass: true },
    { status: 'pickup_failed', held: 14, left: 6 },
    { status: 'step_limit' },
    { stored: 10 },
    { held: 3 },
    { left: 4 },
    { mode: 'agent' },
  ]) {
    const world = fakeWorld();
    const deps = fakeDeps(world, {
      runAgent: async (_adapter, goal, { fetchImpl, allowActions, plot, storage, replaceLostLogs }) => {
        assert.match(goal, /eleven replacements/);
        assert.equal(allowActions, 'collect,deposit,home');
        assert.equal(plot, '11289,-60,-1:11292,-59,1');
        assert.equal(storage, '11298,-60,0');
        assert.equal(replaceLostLogs, 11);
        world.chest.find((item) => item.id === 'minecraft:oak_log').count = 11;
        const content = JSON.stringify({ history: [{ action: { type: 'deposit' }, result: {} }] });
        await fetchImpl('data:,response', { method: 'POST', body: JSON.stringify({ messages: [{ content }] }) });
        world.chest = [
          { id: 'minecraft:oak_log', count: stored },
          { id: 'minecraft:cobblestone', count: 5 },
        ];
        world.inventory.find((item) => item.id === 'minecraft:oak_log').count = held;
        for (const { x, y, z } of plan.patch.slice(0, left)) world.blocks[`${x} ${y} ${z}`] = 'minecraft:oak_log';
        world.mode = mode;
        if (status === 'pickup_failed') throw new Error('Gathered only ten logs.');
        return {
          status,
          model: { requests: 6 },
          verification: { checks: { deposit: { evidence: 'refreshed', storedAdditional: stored - 3 } } },
        };
      },
    });
    const record = await runScenario(scenario, env(world, deps, { model: 'test' }));
    if (status === 'pickup_failed') {
      assert.match(record.reason, /Gathered only ten logs/);
      assert.equal(record.observations.remainingLogs, 6);
      assert.equal(record.observations.controlAfterFailure, 'manual');
      assert.equal(record.observations.final.held, 14);
    } else assert.equal(record.observations.modelUsage?.requests, 6, record.reason);
    assert.equal(record.status, pass ? 'pass' : 'fail', record.reason);
  }
});

test('model-only scenarios are skipped without --model and never faked', async () => {
  for (const scenario of scenarios.filter((entry) => entry.requiresModel)) {
    const world = fakeWorld();
    const deps = fakeDeps(world, {
      runAgent: async () => {
        throw new Error('must not run');
      },
    });
    const record = await runScenario(scenario, env(world, deps));
    assert.equal(record.status, 'skipped');
    assert.match(record.reason, /--model/);
    assert.equal(world.written.length, 0);
  }
});

test('scripted planner serves decisions in order and runs hooks during the matching inference', async () => {
  const seen = [];
  const planner = scriptedPlanner([{ type: 'home' }, { type: 'done', reason: 'x' }], {
    before: { 1: async () => seen.push('hook') },
  });
  const decode = async (response) => JSON.parse((await response.json()).message.content);
  assert.deepEqual(await decode(await planner()), { type: 'home' });
  assert.deepEqual(seen, []);
  assert.deepEqual(await decode(await planner()), { type: 'done', reason: 'x' });
  assert.deepEqual(seen, ['hook']);
  assert.deepEqual(await decode(await planner()), { type: 'done', reason: 'x' });
  assert.equal(planner.requests(), 3);
  const body = (history) => ({
    body: JSON.stringify({ messages: [{ role: 'system' }, { role: 'user', content: JSON.stringify({ history }) }] }),
  });
  const forwarded = [];
  const wrapped = interceptInference(
    (request) => depositCompleted(request),
    async () => seen.push('removed'),
    async (_url, init) => {
      forwarded.push(init.body.length);
      return 'response';
    },
  );
  assert.equal(await wrapped('u', body([{ action: { type: 'collect' }, result: {} }])), 'response');
  assert.equal(wrapped.fired(), false);
  assert.equal(
    await wrapped('u', body([{ action: { type: 'deposit' }, result: { status: 'completed' } }])),
    'response',
  );
  assert.equal(
    await wrapped('u', body([{ action: { type: 'deposit' }, result: { status: 'completed' } }])),
    'response',
  );
  assert.equal(wrapped.fired(), true);
  assert.equal(seen.filter((entry) => entry === 'removed').length, 1);
  assert.equal(forwarded.length, 3);
});

test('a failing scenario still stops the bot, cleans fixtures, stops the server, and writes a complete results file', async () => {
  const world = fakeWorld({ start: { x: 96.5, y: -60, z: 0.5 } });
  const failing = {
    id: 'stub-fail',
    lane: 0,
    title: 'stub',
    release: ['RELEASE.md: stub'],
    actions: ['a'],
    expect: ['e'],
    plan: () => ({
      points: { start: { x: 96.5, y: -60, z: 0.5 } },
      fixture: ['fill 90 -60 -5 100 -55 5 stone'],
      prepare: [`clear ${BOT}`, `tp ${BOT} 96.5 -60 0.5`],
      cleanup: [`clear ${BOT}`, 'fill 90 -60 -5 100 -55 5 air'],
    }),
    run: async () => {
      throw new Error('boom');
    },
  };
  const skipped = { ...byId('stale-removal-model') };
  const deps = fakeDeps(world);
  const options = {
    ...parseOptions(['--all', '--accept-eula']),
    scenarios: [failing, skipped],
    out: '/fake/results.json',
  };
  const results = await runAcceptance(options, deps);
  assert.equal(deps.calls.botStops, 1);
  assert.equal(deps.calls.serverStops, 1);
  assert.equal(world.stops, 1, 'emergency stop sent through the bridge before cleanup');
  assert.ok(world.written.includes('fill 90 -60 -5 100 -55 5 air'));
  assert.ok(
    world.written.indexOf('fill 90 -60 -5 100 -55 5 air') > world.written.indexOf('fill 90 -60 -5 100 -55 5 stone'),
  );
  for (const command of WORLD_SETUP) assert.ok(world.written.includes(command));
  const { path, value } = deps.calls.results;
  assert.equal(path, '/fake/results.json');
  assert.equal(value, results);
  assert.deepEqual(
    Object.keys(value).sort(),
    [
      'environment',
      'error',
      'finishedAt',
      'minecraft',
      'options',
      'review',
      'schema',
      'scenarios',
      'scope',
      'startedAt',
      'summary',
      'timings',
    ].sort(),
  );
  assert.equal(value.schema, 'minecraft-agent/live-bot-acceptance/1');
  assert.equal(value.review.reviewed, false);
  for (const phase of ['serverStartMs', 'worldSetupMs', 'scenariosMs', 'serverStopMs', 'totalMs'])
    assert.equal(typeof value.timings[phase], 'number', phase);
  assert.ok(value.timings.totalMs >= value.timings.scenariosMs);
  assert.deepEqual(
    { commit: value.environment.commit, dirty: value.environment.dirty },
    { commit: 'abc123', dirty: false },
  );
  assert.deepEqual(value.environment.sourceAtFinish, { commit: 'abc123', dirty: false });
  assert.equal(value.minecraft.jarSha256, 'f'.repeat(64));
  assert.equal(value.minecraft.serverVersion, '1.21.1');
  assert.equal(value.minecraft.serverLog, '/fake/run/server/server.out');
  assert.deepEqual(value.summary, { pass: 0, fail: 1, skipped: 1, error: null });
  const [failed, skip] = value.scenarios;
  assert.deepEqual(
    { id: failed.id, status: failed.status, reason: failed.reason },
    { id: 'stub-fail', status: 'fail', reason: 'boom' },
  );
  for (const key of ['release', 'steps', 'observations', 'checks', 'cleanup', 'startedAt', 'durationMs'])
    assert.ok(key in failed, key);
  assert.ok(
    failed.steps.some((step) => step.name === 'start a fresh bot session via the repo CLI' && step.status === 'ok'),
  );
  assert.ok(
    failed.cleanup.every((entry) => entry.ok && typeof entry.durationMs === 'number'),
    JSON.stringify(failed.cleanup),
  );
  assert.equal(skip.status, 'skipped');
});

test('a phase that fails still records how long it ran', async () => {
  const world = fakeWorld();
  const clock = { now: 0 };
  const deps = fakeDeps(world, { clock });
  world.console.command = async () => {
    clock.now += 15_000;
    throw new Error('No reply within 15000 ms.');
  };
  const options = {
    ...parseOptions(['--all', '--accept-eula']),
    scenarios: [byId('stale-removal')],
    out: '/fake/results.json',
  };
  const results = await runAcceptance(options, deps);
  assert.match(results.error, /No reply/);
  assert.equal(results.timings.worldSetupMs, 15_000);
  assert.equal(results.timings.scenariosMs, null, 'never reached');
  assert.equal(typeof results.timings.serverStopMs, 'number');
  assert.equal(results.timings.totalMs, 15_000);
});

test('an interrupt during a scenario cleans up, skips the rest, and still stops everything', async () => {
  const world = fakeWorld({ start: { x: 96.5, y: -60, z: 0.5 } });
  const controller = new AbortController();
  const hanging = {
    id: 'stub-hang',
    lane: 0,
    title: 'stub',
    release: ['x'],
    actions: ['a'],
    expect: ['e'],
    plan: () => ({
      points: { start: { x: 96.5, y: -60, z: 0.5 } },
      fixture: ['fill 90 -60 -5 100 -55 5 stone'],
      prepare: [`tp ${BOT} 96.5 -60 0.5`],
      cleanup: ['fill 90 -60 -5 100 -55 5 air'],
    }),
    run: async (ctx) => {
      controller.abort(new Error('Interrupted by user.'));
      await ctx.server.command('time set 1000');
    },
  };
  const deps = fakeDeps(world);
  const options = {
    ...parseOptions(['--all', '--accept-eula', '--keep-server']),
    scenarios: [hanging, { ...hanging, id: 'stub-next' }],
    out: '/fake/r.json',
  };
  const results = await runAcceptance(options, deps, controller.signal);
  assert.equal(results.scenarios[0].status, 'fail');
  assert.match(results.scenarios[0].reason, /^Interrupted: Interrupted by user/);
  assert.equal(results.scenarios[1].status, 'skipped');
  assert.ok(world.written.includes('fill 90 -60 -5 100 -55 5 air'));
  assert.equal(world.written.filter((command) => command === 'time set 1000').length, 1);
  assert.equal(deps.calls.botStops, 1);
  assert.equal(deps.calls.serverStops, 1);
});

test('an interrupt during retained-fixture cleanup still removes the fixture and fails the run', async () => {
  const world = fakeWorld({ start: { x: 96.5, y: -60, z: 0.5 } });
  const controller = new AbortController();
  const write = world.console.write;
  world.console.write = (text) => {
    if (text === `clear ${BOT}\n`) controller.abort(new Error('Interrupted during cleanup.'));
    write(text);
  };
  const scenario = {
    id: 'stub-cleanup',
    lane: 0,
    title: 'stub',
    release: ['x'],
    actions: ['a'],
    expect: ['e'],
    plan: () => ({
      points: { start: { x: 96.5, y: -60, z: 0.5 } },
      fixture: ['fill 90 -60 -5 100 -55 5 stone'],
      prepare: [`tp ${BOT} 96.5 -60 0.5`],
      cleanup: [`clear ${BOT}`, 'fill 90 -60 -5 100 -55 5 air'],
    }),
    run: async (ctx) => ctx.check('passed before cleanup', true),
  };
  const deps = fakeDeps(world);
  const results = await runAcceptance(
    { ...parseOptions(['--all', '--accept-eula', '--keep-server']), scenarios: [scenario], out: '/fake/r.json' },
    deps,
    controller.signal,
  );
  assert.equal(results.scenarios[0].status, 'fail');
  assert.match(results.error, /Interrupted during cleanup/);
  assert.ok(world.written.includes('fill 90 -60 -5 100 -55 5 air'));
  assert.equal(deps.calls.serverStops, 1);
});

test('scenario diagnostics cannot overwrite check outcomes and keep bounded strings as details', async () => {
  const original = byId('craft-no-table');
  const world = fakeWorld({ start: { x: laneOrigin(original.lane).x + 0.5, y: -60, z: 0.5 } });
  const scenario = {
    ...original,
    run: async (ctx) => {
      ctx.check('did fail', false, { name: 'misleading', pass: true });
      ctx.check('big data', true, { note: 'x'.repeat(10_000) });
    },
  };
  const result = await runScenario(scenario, env(world, fakeDeps(world)));
  assert.equal(result.status, 'fail');
  assert.equal(result.reason, 'Failed checks: did fail');
  assert.deepEqual(result.checks[0], { name: 'did fail', pass: false });
  assert.deepEqual(Object.keys(result.checks[1]).sort(), ['detail', 'name', 'pass']);
  assert.ok(result.checks[1].detail.length <= 4001);
});

test('cleanup failure changes a pass to fail and preserves the latest bot output', async () => {
  const original = byId('craft-no-table');
  const world = fakeWorld({ start: { x: laneOrigin(original.lane).x + 0.5, y: -60, z: 0.5 } });
  const deps = fakeDeps(world);
  const startBot = deps.startBot;
  const connect = deps.connect;
  deps.startBot = async () => ({ ...(await startBot()), output: ['bot started\n', 'bot exited\n'] });
  deps.connect = async (...args) => ({
    ...(await connect(...args)),
    emergencyStop: async () => {
      throw new Error('bridge stop failed');
    },
  });
  const scenario = { ...original, run: async (ctx) => ctx.check('success', true) };
  const result = await runScenario(scenario, env(world, deps));
  assert.equal(result.status, 'fail');
  assert.equal(result.reason, 'Cleanup failed: bridge: /v1/stop');
  assert.equal(result.observations.botOutput, 'bot started\nbot exited');
  assert.equal(deps.calls.botStops, 1);
  assert.ok(result.cleanup.some((entry) => entry.command === 'close bridge connections' && entry.ok));
});

test('failed bot shutdown retains the failed scenario and skips the remaining selections', async () => {
  const original = byId('craft-no-table');
  const world = fakeWorld({ start: { x: laneOrigin(original.lane).x + 0.5, y: -60, z: 0.5 } });
  const deps = fakeDeps(world);
  let starts = 0;
  deps.startBot = async () => {
    starts++;
    return {
      stop: async () => {
        throw new Error('bot remained running');
      },
    };
  };
  const scenario = { ...original, run: async (ctx) => ctx.check('success', true) };
  const options = {
    ...parseOptions(['--all', '--accept-eula', '--no-thinking']),
    scenarios: [scenario, byId('craft-rounds-up')],
  };
  const results = await runAcceptance(options, deps);
  const [failed, skipped] = results.scenarios;
  assert.equal(failed.status, 'fail');
  assert.deepEqual(failed.cleanup.at(-1), {
    command: 'stop bot process',
    ok: false,
    error: 'bot remained running',
    durationMs: 0,
  });
  assert.equal(skipped.id, 'craft-rounds-up');
  assert.equal(skipped.status, 'skipped');
  assert.match(skipped.reason, /Could not stop the bot/);
  assert.equal(results.options.noThinking, true);
  assert.equal(starts, 1);
  assert.equal(deps.calls.serverStops, 1);
});

test('a bot that never became ready or exited also prevents the next fixture from starting', async () => {
  const world = fakeWorld();
  const deps = fakeDeps(world);
  deps.startBot = async () => {
    throw new ShutdownError('Bot remained running after bridge startup timed out.');
  };
  const options = parseOptions(['--scenario', 'craft-rounds-up', '--scenario', 'craft-no-table', '--accept-eula']);
  const results = await runAcceptance(options, deps);
  assert.equal(results.scenarios[0].status, 'fail');
  assert.equal(results.scenarios[1].status, 'skipped');
  assert.match(results.error, /Could not stop the bot/);
});

test('a startup timeout records the last available bot output', async (t) => {
  const world = fakeWorld();
  const deps = fakeDeps(world);
  const home = await createRunDirectory(RUNTIME);
  t.after(() => rm(home, { recursive: true, force: true }));
  deps.startBot = (options) =>
    startBot({
      ...options,
      home,
      timeoutMs: 100,
      connect: async () => {
        throw new Error('bridge unavailable');
      },
      spawnImpl: () => {
        const child = new EventEmitter();
        child.exitCode = null;
        child.signalCode = null;
        child.stdout = new EventEmitter();
        child.kill = (signal) => {
          child.signalCode = signal;
          child.emit('exit', null, signal);
        };
        setImmediate(() => child.stdout.emit('data', 'bot startup diagnostic\n'));
        return child;
      },
    });
  const options = parseOptions(['--scenario', 'craft-rounds-up', '--accept-eula']);
  const results = await runAcceptance(options, deps);
  assert.match(results.scenarios[0].reason, /bridge was not ready/);
  assert.equal(results.scenarios[0].observations.botOutput, 'bot startup diagnostic');
});

test('overlapping runs keep their server, bot state, and review evidence in separate directories', async (t) => {
  await mkdir(RUNTIME, { recursive: true });
  const root = await mkdtemp(join(RUNTIME, 'test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const jar = join(root, 'cached.jar');
  await writeFile(jar, 'cached jar fixture');
  const { promise: bothStarted, resolve: releaseServers } = Promise.withResolvers();
  let servers = 0;
  const scenario = {
    ...byId('collect-and-store'),
    run: async (ctx) => ctx.check('fixture reached', true),
  };
  const run = async (port) => {
    const world = fakeWorld({ start: { x: laneOrigin(scenario.lane).x + 0.5, y: -60, z: 0.5 } });
    const deps = fakeDeps(world);
    const { startBot, startServer } = deps;
    let botPaths;
    deps.createRunDirectory = () => createRunDirectory(join(root, 'runs'));
    deps.prepareServerDirectory = async (options) => {
      await prepareServerDirectory(options);
      await mkdir(join(options.directory, 'world'));
      await writeFile(join(options.directory, 'world', 'port'), String(port));
    };
    deps.startServer = ({ directory }) => {
      const server = startServer();
      const ready = server.console.ready.bind(server.console);
      server.console.ready = async (options) => {
        if (++servers === 2) releaseServers();
        await bothStarted;
        assert.equal(servers, 2);
        await writeFile(join(directory, 'server.out'), String(port));
        return ready(options);
      };
      return server;
    };
    deps.startBot = async ({ bridge, home }) => {
      botPaths = { bridge, home };
      return startBot();
    };
    const options = { ...parseOptions(['--all', '--accept-eula']), jar, port, scenarios: [scenario] };
    const results = await runAcceptance(options, deps).finally(releaseServers);
    const { serverLog } = results.minecraft;
    const directory = dirname(dirname(serverLog));
    assert.equal(results.summary.pass, 1, JSON.stringify(results.summary));
    assert.equal(deps.calls.serverStops, 1);
    assert.equal(deps.calls.botStops, 1);
    assert.deepEqual(botPaths, { bridge: join(directory, 'bridge.json'), home: join(directory, 'agent-home') });
    assert.equal(deps.calls.results.path, join(directory, 'results.json'));
    const properties = await readFile(join(dirname(serverLog), 'server.properties'), 'utf8');
    assert.ok(properties.split('\n').includes(`server-port=${port}`));
    return { serverLog, directory };
  };
  const [first, second] = await Promise.all([run(25566), run(25567)]);
  assert.notEqual(first.directory, second.directory);
  for (const [entry, port] of [
    [first, '25566'],
    [second, '25567'],
  ]) {
    assert.equal(await readFile(entry.serverLog, 'utf8'), port);
    assert.equal(await readFile(join(dirname(entry.serverLog), 'world', 'port'), 'utf8'), port);
  }
});

test('--fast dry-run includes short offline scenarios and excludes pits and models', () => {
  const plan = buildPlan(parseOptions(['--fast', '--dry-run', '--model', 'local-test-model']));
  assert.deepEqual(
    plan.scenarios.map(({ id }) => id),
    [
      'collect-and-store',
      'stale-removal',
      'blocked-lid',
      'inspect-preserves-home',
      'inspect-return-blocked',
      'withdraw',
      'withdraw-omitted',
      'withdraw-no-candidate',
      'withdraw-short-stock',
      'withdraw-full-inventory',
      'craft-bootstrap',
      'craft-missing-ingredients',
      'craft-full-inventory',
      'deposit-barrel-exact',
      'deposit-full-chest',
      'deposit-double-chest-omitted',
      'deposit-over-held',
      'withdraw-barrel-exact',
      'withdraw-no-matching-stock',
      'craft-rounds-up',
      'craft-mixed-planks',
      'craft-mixed-stone',
      'craft-reuses-consumed-slot',
      'craft-no-table',
      'cobblestone-hostiles-dimension',
      'low-health-retreat',
      'collect-full-inventory',
      'collect-tool-loss',
      ...RECOVERY_IDS,
      'stuck-water',
      'stuck-enclosure',
      'stuck-pit',
      'criteria-total',
      'criteria-total-stale',
      'criteria-waypoint',
      'criteria-total-at-waypoint',
      'criteria-time-budget',
    ],
  );
  assert.throws(() => parseOptions(['--fast', '--all']), /Choose only one/);
  assert.throws(() => parseOptions(['--fast', '--scenario', 'withdraw']), /Choose only one/);
});

test('main prints the dry-run plan without starting anything and refuses without --accept-eula', async () => {
  const printed = [],
    warned = [];
  let started = false;
  const deps = {
    print: (text) => printed.push(text),
    warn: (text) => warned.push(text),
    startServer: () => {
      started = true;
    },
  };
  assert.equal(await main(['--dry-run'], deps), 0);
  assert.match(printed.join('\n'), /dry run; nothing is started/);
  assert.equal(await main([], deps), 2);
  assert.match(warned.join('\n'), /Choose --scenario/);
  const refused = { ...deps, preflight };
  assert.equal(await main(['--all', '--server-jar', '/nonexistent/server.jar'], refused), 1);
  assert.match(warned.join('\n'), /--accept-eula.*DEVELOPMENT\.md/s);
  assert.equal(started, false);
});

test('dry-run JSON contains the full selected plan and is refused for live runs', async () => {
  const requests = ['--dry-run', '--json', '--scenario', 'deposit-double-chest-omitted'];
  const printed = [];
  assert.equal(await main(requests, { print: (text) => printed.push(JSON.parse(text)) }), 0);
  assert.deepEqual(printed[0], buildPlan(parseOptions(requests)));
  assert.throws(() => parseOptions(['--all', '--json']), /--json requires --dry-run/);
});

test('a live selection with no completed checks returns an unsuccessful exit status', async () => {
  const world = fakeWorld();
  const deps = fakeDeps(world);
  assert.equal(await main(['--scenario', 'stale-removal-model', '--accept-eula'], deps), 1);
  assert.deepEqual(deps.calls.results.value.summary, { pass: 0, fail: 0, skipped: 1, error: null });
});

test('a failed shard exits unsuccessfully and reports only its assigned scenarios', async () => {
  const world = fakeWorld();
  const deps = fakeDeps(world);
  world.console.command = async () => {
    throw new Error('World setup failed.');
  };
  const flags = ['--fast', '--experimental', '--accept-eula'];
  const expected = parseOptions(flags)
    .scenarios.filter((_, index) => index % 3 === 1)
    .map(({ id }) => id);
  assert.equal(await main([...flags, '--shard', '2/3'], deps), 1);
  const { value } = deps.calls.results;
  assert.equal(value.options.shard, '2/3');
  assert.deepEqual(value.options.scenarios, expected);
  assert.deepEqual(
    value.scenarios.map(({ id }) => id),
    expected,
  );
  assert.equal(value.summary.skipped, expected.length);
  assert.equal(value.error, 'World setup failed.');
  assert.equal(deps.calls.serverStops, 1);
});

test('candidate evidence hashes the prepared server jar and checks the source again after cleanup', async () => {
  const deps = fakeDeps(fakeWorld());
  const { startServer } = deps;
  let prepared = false;
  let hashed = false;
  deps.prepareServerDirectory = async () => {
    prepared = true;
  };
  deps.sha256File = async (path) => {
    assert.ok(prepared);
    if (path === '/fake/run/server/server.out') {
      assert.equal(deps.calls.serverStops, 1);
      return 'b'.repeat(64);
    }
    assert.equal(path, '/fake/run/server/server.jar');
    hashed = true;
    return 'a'.repeat(64);
  };
  deps.startServer = () => {
    assert.ok(hashed);
    return startServer();
  };
  deps.environment = () => ({ commit: 'abc123', dirty: deps.calls.serverStops > 0 });

  const options = parseOptions(['--scenario', 'stale-removal-model', '--accept-eula']);
  const result = await runAcceptance(options, deps);
  assert.equal(result.error, null);
  assert.equal(result.minecraft.jarSha256, 'a'.repeat(64));
  assert.equal(result.minecraft.serverLogSha256, 'b'.repeat(64));
  assert.equal(result.environment.dirty, false);
  assert.deepEqual(result.environment.sourceAtFinish, { commit: 'abc123', dirty: true });
});

test('a failed server shutdown never hashes a partial log', async () => {
  const deps = fakeDeps(fakeWorld());
  const { startServer } = deps;
  deps.startServer = () => ({
    ...startServer(),
    stop: async () => {
      throw new Error('still running');
    },
  });
  const hashed = [];
  deps.sha256File = async (path) => {
    hashed.push(path);
    return 'a'.repeat(64);
  };
  const options = parseOptions(['--scenario', 'stale-removal-model', '--accept-eula']);
  const result = await runAcceptance(options, deps);
  assert.deepEqual(hashed, ['/fake/run/server/server.jar']);
  assert.equal(result.minecraft.serverLogSha256, null);
  assert.equal(result.error, 'Server stop failed: still running');
});

test('an unavailable server log fails the acceptance run after shutdown', async () => {
  const deps = fakeDeps(fakeWorld());
  deps.sha256File = async (path) => {
    if (path.endsWith('server.out')) throw new Error('unreadable log');
    return 'a'.repeat(64);
  };
  const options = parseOptions(['--scenario', 'stale-removal-model', '--accept-eula']);
  const result = await runAcceptance(options, deps);
  assert.equal(deps.calls.serverStops, 1);
  assert.equal(result.minecraft.serverLogSha256, null);
  assert.equal(result.error, 'Server log checksum failed: unreadable log');
});

test('startup verifies the reported Minecraft version before applying world setup', async () => {
  for (const version of [null, '1.21.4']) {
    const world = fakeWorld();
    const deps = fakeDeps(world);
    const { startServer } = deps;
    deps.startServer = () => {
      const server = startServer();
      server.console.version = version;
      return server;
    };
    const options = parseOptions(['--scenario', 'withdraw', '--accept-eula']);
    const result = await runAcceptance(options, deps);
    assert.equal(result.error, `Expected Minecraft 1.21.1, found ${version ?? 'an unknown version'}.`);
    assert.equal(result.scenarios[0].status, 'skipped');
    assert.deepEqual(world.written, []);
    assert.equal(deps.calls.serverStops, 1);
  }
});

test('settle cancels its escalation timer once the child exits', async () => {
  const timers = () => process.getActiveResourcesInfo().filter((name) => name === 'Timeout').length;
  const before = timers();
  const child = { exitCode: null, signalCode: null };
  let signals = 0;
  await settle(child, Promise.resolve({ code: 0 }), [
    [
      () => {
        signals++;
      },
      60_000,
    ],
  ]);
  assert.equal(signals, 1);
  assert.equal(timers(), before, 'no 60 s timer left keeping the process alive');
});

test('shutdown escalation rejects if the child never exits', async () => {
  const child = { pid: 123, exitCode: null, signalCode: null };
  const exited = new Promise(() => {});
  await assert.rejects(settle(child, exited, [[() => {}, 1]]), /Process 123 did not exit/);
});

test('asynchronous server stdin errors fail pending commands and allow signal shutdown', async () => {
  await mkdir(RUNTIME, { recursive: true });
  const directory = await mkdtemp(join(RUNTIME, 'server-pipe-'));
  try {
    const child = new EventEmitter();
    child.exitCode = null;
    child.signalCode = null;
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdin = new EventEmitter();
    child.stdin.writable = true;
    child.stdin.write = () => {
      setImmediate(() => {
        child.stdin.writable = false;
        child.stdin.emit('error', new Error('EPIPE'));
      });
    };
    child.kill = (signal) => {
      child.signalCode = signal;
      child.emit('exit', null, signal);
      setImmediate(() => {
        child.stdout.emit('data', 'last server output after exit\n');
        child.emit('close', null, signal);
      });
    };
    const server = startServer({ directory, spawnImpl: () => child });
    await assert.rejects(server.console.command('time set 1000'), /server stdin failed: EPIPE/);
    await server.stop();
    assert.equal(child.signalCode, 'SIGTERM');
    assert.equal(await readFile(join(directory, 'server.out'), 'utf8'), 'last server output after exit\n');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('--backend fabric selects the development client with its own default player name', () => {
  assert.throws(() => parseOptions(['--all', '--backend', 'forge']), /--backend must be bot or fabric/);
  assert.equal(parseOptions(['--all']).backend, 'bot');
  assert.equal(parseOptions(['--all']).account, 'LiveBot');
  const fabric = parseOptions(['--fast', '--backend', 'fabric']);
  assert.equal(fabric.backend, 'fabric');
  assert.equal(fabric.account, 'LiveFabric');
  assert.equal(parseOptions(['--all', '--backend', 'fabric', '--account', 'Tester']).account, 'Tester');
  assert.deepEqual(
    fabric.scenarios.map(({ id }) => id),
    [...parseOptions(['--fast']).scenarios.map(({ id }) => id), 'fabric-collect-mcp'],
  );
});

test('the Fabric dry-run plan names the client command, its own bridge, and never claims release evidence', () => {
  const plan = buildPlan(parseOptions(['--scenario', 'withdraw', '--backend', 'fabric', '--port', '25570']));
  assert.equal(plan.backend, 'fabric');
  assert.equal(plan.botCommand, undefined);
  assert.match(plan.clientCommand, /^MC_AGENT_HOME=\S+agent-home \S+ \S+scripts\/gradle\.js runClient /);
  assert.match(
    plan.clientCommand,
    / -PquickPlay=127\.0\.0\.1:25570 -PdevUsername=LiveFabric -PclientRunDir=\S+\/client$/,
  );
  assert.match(plan.clientLog, /client\/client\.out$/);
  for (const text of plan.scenarios[0].release)
    assert.match(text, /^pre-check only \(Fabric development client\): RELEASE\.md/);
  assert.ok(plan.scenarios[0].fixture.every((command) => !/LiveBot/.test(command)));
  assert.ok(plan.scenarios[0].prepare.some((command) => /LiveFabric/.test(command)));
  const text = formatPlan(plan);
  assert.match(text, /^Live Fabric acceptance \(development client\) plan/);
  assert.match(text, /never evidence for a RELEASE\.md box/);
  assert.match(text, /start the Fabric client, then prepare:/);
  assert.doesNotMatch(text, /Bot \(per scenario\)/);
  assert.doesNotMatch(formatPlan(buildPlan(parseOptions(['--scenario', 'withdraw']))), /Fabric client/);
});

test('a Fabric run starts a fresh client per scenario and records a separate schema and client log', async () => {
  const world = fakeWorld();
  const deps = fakeDeps(world);
  const starts = [];
  const prepared = [];
  deps.startBot = async () => assert.fail('the bot must not start in a Fabric run');
  deps.prepareFabricGameDirectory = async (options) => prepared.push(options);
  deps.startFabricClient = async (options) => {
    starts.push(options);
    return {
      stop: async () => {
        deps.calls.botStops++;
        world.console.push(`${LOG_PREFIX}${BOT} left the game\n`);
      },
    };
  };
  const options = parseOptions([
    '--scenario',
    'craft-rounds-up',
    '--scenario',
    'craft-no-table',
    '--accept-eula',
    '--backend',
    'fabric',
    '--account',
    BOT,
  ]);
  const results = await runAcceptance(options, deps);
  assert.deepEqual(prepared, [{ directory: '/fake/run/client' }]);
  assert.equal(starts.length, 2);
  for (const start of starts)
    assert.deepEqual(
      { ...start, signal: undefined },
      {
        port: 25566,
        account: BOT,
        bridge: '/fake/run/agent-home/bridge.json',
        home: '/fake/run/agent-home',
        gameDir: '/fake/run/client',
        log: '/fake/run/client/client.out',
        java: 'java',
        signal: undefined,
      },
    );
  assert.equal(deps.calls.botStops, 2);
  assert.equal(results.schema, 'minecraft-agent/live-fabric-acceptance/1');
  assert.equal(results.backend, 'fabric');
  assert.match(results.scope, /not the packaged jars/);
  assert.match(results.review.note, /never evidence for a RELEASE\.md box/);
  assert.deepEqual(results.client, {
    log: '/fake/run/client/client.out',
    logSha256: 'f'.repeat(64),
    gameDirectory: '/fake/run/client',
  });
  for (const scenario of results.scenarios) {
    assert.ok(scenario.steps.some(({ name }) => /fresh Fabric development client/.test(name)));
    assert.ok(scenario.cleanup.some(({ command, ok }) => command === 'stop Fabric client' && ok));
    for (const text of scenario.release) assert.match(text, /^pre-check only/);
  }
  const summary = formatSummary(results, '/fake/results.json');
  assert.match(summary, /^Live Fabric acceptance \(development client\): /);
  assert.match(summary, /Client log: \/fake\/run\/client\/client\.out/);
});

test('scenarios marked proxy join a Fabric run through one pausable proxy; the others join the server directly', async () => {
  const world = fakeWorld();
  const deps = fakeDeps(world);
  const starts = [];
  const proxies = [];
  deps.prepareFabricGameDirectory = async () => {};
  deps.startFabricClient = async (options) => {
    starts.push(options.port);
    return {
      stop: async () => world.console.push(`${LOG_PREFIX}${BOT} left the game\n`),
    };
  };
  deps.startProxy = async (options) => {
    const proxy = {
      port: 40001,
      options,
      paused: false,
      closed: false,
      pause() {
        proxy.paused = true;
      },
      resume() {
        proxy.paused = false;
      },
      async close() {
        proxy.closed = true;
      },
    };
    proxies.push(proxy);
    return proxy;
  };
  const seen = [];
  const stub = (id, proxied) => ({
    id,
    lane: 0,
    title: id,
    backends: ['fabric'],
    ...(proxied && { proxy: true }),
    release: ['RELEASE.md: stub'],
    actions: ['a'],
    expect: ['e'],
    plan: () => ({
      points: { start: { x: 0.5, y: -60, z: 0.5 } },
      fixture: [],
      prepare: [`tp ${BOT} 0.5 -60 0.5`],
      cleanup: [],
    }),
    run: async (ctx) => {
      seen.push(ctx.proxy);
      // A scenario that leaves the replies held must not leave the client cut off.
      ctx.proxy?.pause('toClient');
      ctx.check('ran', true);
    },
  });
  const options = {
    ...parseOptions(['--scenario', 'craft-rounds-up', '--accept-eula', '--backend', 'fabric', '--account', BOT]),
    scenarios: [stub('direct', false), stub('held', true)],
    out: '/fake/results.json',
  };
  const results = await runAcceptance(options, deps);
  assert.equal(proxies.length, 1);
  assert.deepEqual(proxies[0].options, { port: 25566 });
  assert.deepEqual(starts, [25566, 40001]);
  assert.deepEqual(seen, [null, proxies[0]]);
  assert.equal(proxies[0].paused, false);
  assert.equal(proxies[0].closed, true);
  assert.deepEqual(results.proxy, { port: 40001, target: 25566 });
  assert.deepEqual(
    results.scenarios.map(({ status }) => status),
    ['pass', 'pass'],
  );
  const plan = buildPlan({ ...options, dryRun: true });
  assert.match(plan.proxy, /pausable loopback TCP proxy .*127\.0\.0\.1:25566/);
  assert.deepEqual(
    plan.scenarios.map(({ proxy }) => proxy),
    [undefined, true],
  );
  assert.match(formatPlan(plan), /\[held\] held \[proxy\]/);

  // Without a proxied scenario no proxy starts.
  deps.startProxy = async () => assert.fail('no proxy without a proxied scenario');
  await runAcceptance({ ...options, scenarios: [stub('direct', false)] }, deps);
});

test('a Fabric client that cannot be stopped skips the remaining scenarios', async () => {
  const world = fakeWorld();
  const deps = fakeDeps(world);
  deps.prepareFabricGameDirectory = async () => {};
  deps.startFabricClient = async () => {
    throw new ShutdownError('Client remained running after bridge startup timed out.');
  };
  const options = parseOptions([
    '--scenario',
    'craft-rounds-up',
    '--scenario',
    'craft-no-table',
    '--accept-eula',
    '--backend',
    'fabric',
  ]);
  const results = await runAcceptance(options, deps);
  assert.equal(results.scenarios[0].status, 'fail');
  assert.ok(results.scenarios[0].cleanup.some(({ command, ok }) => command === 'stop Fabric client' && !ok));
  assert.equal(results.scenarios[1].status, 'skipped');
  assert.match(results.error, /Could not stop the Fabric client/);
});

test('a missing keyboard window or persistently paused takeover client stops the suite after cleanup', async () => {
  for (const paused of [false, true]) {
    const world = fakeWorld();
    const deps = fakeDeps(world);
    world.onObserve = () => ({ paused });
    deps.prepareFabricGameDirectory = async () => {};
    deps.startFabricClient = deps.startBot;
    deps.startProxy = async () => ({ resume() {}, async close() {} });
    deps.focusClientWindow = async () => {
      if (!paused) throw new TakeoverSetupError('No visible window on display :99.');
      return { display: ':99', window: '123' };
    };
    const options = parseOptions([
      '--backend',
      'fabric',
      '--account',
      BOT,
      '--accept-eula',
      '--scenario',
      'f8-idle',
      '--scenario',
      'f8-collect',
    ]);
    const results = await runAcceptance(options, deps);
    assert.match(results.error, paused ? /stayed paused before takeover/ : /No visible window on display :99/);
    assert.deepEqual(
      results.scenarios.map(({ status }) => status),
      ['fail', 'skipped'],
    );
    assert.equal(results.scenarios[0].checks.length, 0);
    assert.equal(deps.calls.botStops, 1);
    assert.equal(deps.calls.serverStops, 1);
  }
});

test('a takeover client that paused after joining can fail to settle without aborting the suite', async () => {
  const world = fakeWorld();
  const deps = fakeDeps(world);
  deps.startFabricClient = deps.startBot;
  deps.focusClientWindow = async () => ({ display: ':99', window: '123' });
  world.job = { type: 'wait', status: 'running' };
  world.onObserve = () => ({ paused: deps.now() > 0 });
  const [scenario] = parseOptions(['--backend', 'fabric', '--scenario', 'f8-idle']).scenarios;
  const record = await runScenario(scenario, env(world, deps, { backend: 'fabric' }));
  assert.equal(record.status, 'fail');
  assert.match(record.reason, /did not settle.*"paused":true/);
  assert.equal(record.setupError, undefined);
});

test('the Fabric client starts through Gradle with its own home, clears stale state, and stops its process group', async (t) => {
  await mkdir(RUNTIME, { recursive: true });
  const root = await mkdtemp(join(RUNTIME, 'test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, 'agent-home');
  const gameDir = join(root, 'client');
  const bridge = join(home, 'bridge.json');
  const log = join(root, 'client', 'client.out');
  await mkdir(home, { recursive: true });
  await writeFile(bridge, '{"stale":true}');
  await writeFile(join(home, 'homes.json'), '{}');
  await writeFile(join(home, 'tasks.json'), '{}');
  await writeFile(join(home, 'tasks.json.lock'), '');
  await prepareFabricGameDirectory({ directory: gameDir });
  const options = (await readFile(join(gameDir, 'options.txt'), 'utf8')).trim().split('\n');
  assert.deepEqual(options, FABRIC_CLIENT_OPTIONS);
  assert.ok(options.includes('pauseOnLostFocus:false'));

  let spawned;
  const signals = [];
  const realKill = process.kill;
  t.after(() => {
    process.kill = realKill;
  });
  const child = new EventEmitter();
  child.pid = 424242;
  child.exitCode = null;
  child.signalCode = null;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  process.kill = (pid, signal) => {
    if (pid !== -424242) return realKill(pid, signal);
    signals.push(signal);
    if (child.signalCode) return true;
    child.signalCode = signal;
    child.emit('exit', null, signal);
    child.emit('close');
    return true;
  };
  let observed = 0;
  const session = await startFabricClient({
    port: 25570,
    account: 'LiveFabric',
    bridge,
    home,
    gameDir,
    log,
    java: '/opt/jdk-21/bin/java',
    timeoutMs: 5_000,
    spawnImpl: (command, args, spawnOptions) => {
      spawned = { command, args, spawnOptions };
      setImmediate(() => child.stdout.emit('data', '[Render thread/INFO]: Connecting to 127.0.0.1, 25570\n'));
      return child;
    },
    connect: async (path) => {
      assert.equal(path, bridge);
      return {
        observe: async () => (++observed < 2 ? { connected: false } : { connected: true, player: { position: {} } }),
        close: async () => {},
      };
    },
  });
  assert.equal(spawned.command, process.execPath);
  assert.deepEqual(spawned.args, fabricClientArguments({ port: 25570, account: 'LiveFabric', gameDir }));
  assert.equal(spawned.spawnOptions.env.MC_AGENT_HOME, home);
  assert.equal(spawned.spawnOptions.env.JAVA_HOME, '/opt/jdk-21', 'Gradle runs on the --java JDK');
  assert.ok(spawned.spawnOptions.env.PATH.startsWith('/opt/jdk-21/bin'));
  assert.equal(spawned.spawnOptions.detached, true);
  await assert.rejects(readFile(bridge), { code: 'ENOENT' }, 'a stale bridge file from the last client is removed');
  await assert.rejects(readFile(join(home, 'homes.json')), { code: 'ENOENT' });
  await assert.rejects(readFile(join(home, 'tasks.json')), { code: 'ENOENT' });
  await assert.rejects(readFile(join(home, 'tasks.json.lock')), { code: 'ENOENT' });
  await session.stop();
  assert.deepEqual(signals, ['SIGTERM', 'SIGKILL'], 'the whole group is killed once the wrapper exits');
  const written = await readFile(log, 'utf8');
  assert.match(written, /start LiveFabric \(pid 424242\)/);
  assert.match(written, /Connecting to 127\.0\.0\.1, 25570/);
});

test('a Fabric relaunch preserves the profile but always removes old bridge credentials', async (t) => {
  const home = await createRunDirectory();
  t.after(() => rm(home, { recursive: true, force: true }));
  const bridge = join(home, 'bridge.json');
  for (const name of ['bridge.json', 'bridge.json.lock', 'homes.json', 'tasks.json'])
    await writeFile(join(home, name), name);
  await assert.rejects(
    startFabricClient({
      home,
      bridge,
      gameDir: home,
      resumeProfile: true,
      spawnImpl() {
        throw new Error('stop before launching the game');
      },
    }),
    /stop before launching/,
  );
  for (const stale of [bridge, `${bridge}.lock`]) await assert.rejects(readFile(stale), { code: 'ENOENT' });
  for (const name of ['homes.json', 'tasks.json']) assert.equal(await readFile(join(home, name), 'utf8'), name);
});

test('settling waits until the client stops reporting paused, as Fabric does while terrain loads', async () => {
  const world = fakeWorld({ start: { x: 96.5, y: -60, z: 0.5 } });
  let pausedReads = 2;
  const state = world.state;
  world.state = () => ({ ...state(), paused: pausedReads-- > 0 });
  const scenario = {
    id: 'stub-paused',
    lane: 0,
    title: 'stub',
    release: ['RELEASE.md: stub'],
    actions: ['a'],
    expect: ['e'],
    plan: () => ({
      points: { start: { x: 96.5, y: -60, z: 0.5 } },
      fixture: [],
      prepare: [`tp ${BOT} 96.5 -60 0.5`],
      cleanup: [`clear ${BOT}`],
    }),
    run: async (ctx) => ctx.check('ran after settling', true),
  };
  const record = await runScenario(scenario, env(world, fakeDeps(world)));
  assert.equal(record.status, 'pass', record.reason);
  const settled = record.steps.find(({ name }) => /^wait for bridge and server/.test(name));
  assert.equal(settled.detail.paused, false);
  assert.ok(pausedReads < 0, 'the paused observations were read and waited out');
});

test('a Fabric wrapper that exits before its bridge is ready still has its process group killed', async (t) => {
  await mkdir(RUNTIME, { recursive: true });
  const root = await mkdtemp(join(RUNTIME, 'test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const signals = [];
  const realKill = process.kill;
  t.after(() => {
    process.kill = realKill;
  });
  const child = new EventEmitter();
  child.pid = 434343;
  child.exitCode = null;
  child.signalCode = null;
  child.stdout = new EventEmitter();
  process.kill = (pid, signal) => {
    if (pid !== -434343) return realKill(pid, signal);
    signals.push(signal);
    return true;
  };
  await assert.rejects(
    startFabricClient({
      port: 25570,
      account: 'LiveFabric',
      bridge: join(root, 'agent-home', 'bridge.json'),
      home: join(root, 'agent-home'),
      gameDir: join(root, 'client'),
      timeoutMs: 5_000,
      spawnImpl: () => {
        setImmediate(() => {
          child.exitCode = 1;
          child.emit('exit', 1, null);
        });
        return child;
      },
      connect: async () => {
        throw new Error('bridge unavailable');
      },
    }),
    /exited before its bridge was ready/,
  );
  assert.deepEqual(signals, ['SIGKILL']);
});

test("a scenario's storage pacing reaches its Fabric client, and a failed check always fails the scenario", async () => {
  const run = async (extra, pass) => {
    const base = byId('withdraw');
    const lane = laneOrigin(base.lane);
    const world = fakeWorld({ start: { x: lane.x + 0.5, y: -60, z: 0.5 } });
    const deps = fakeDeps(world);
    const starts = [];
    deps.startFabricClient = async (options) => {
      starts.push(options);
      return { stop: async () => world.console.push(`${LOG_PREFIX}${BOT} left the game\n`) };
    };
    const scenario = {
      ...base,
      ...extra,
      run: async (ctx) => ctx.check('the key press reached the game (the bridge shows the transition)', pass),
    };
    const record = await runScenario(scenario, {
      ...env(world, deps, { backend: 'fabric', java: 'java' }),
      where: { bridge: '/fake/bridge.json', home: '/fake/home', client: '/fake/client', clientLog: '/fake/client.out' },
    });
    return { record, start: starts[0] };
  };
  const paced = await run({ storageStepDelayTicks: 20 }, true);
  assert.equal(paced.record.status, 'pass', paced.record.reason);
  assert.equal(paced.start.storageStepDelayTicks, 20);
  const plain = await run({}, false);
  assert.equal(plain.start.storageStepDelayTicks, undefined);
  assert.equal(plain.record.status, 'fail');
  assert.equal(plain.record.expectedFailure, undefined);
});

test('Fabric agent pre-checks are Fabric-only and Ollama requires a model', () => {
  const model = 'fabric-collect-model';
  const mcp = 'fabric-collect-mcp';
  for (const id of [model, mcp])
    assert.throws(() => parseOptions(['--scenario', id]), /runs only with --backend fabric/);

  const fabric = ['--backend', 'fabric', '--packaged'];
  const selected = [...fabric, '--scenario', model, '--scenario', mcp];
  const withoutModel = buildPlan(parseOptions(selected)).scenarios;
  assert.equal(withoutModel.find(({ id }) => id === model).willSkip, true);
  assert.equal(withoutModel.find(({ id }) => id === mcp).willSkip, false);

  const withModel = buildPlan(parseOptions([...selected, '--model', 'qwen3.5:4b'], { MCA_BOAT_CHECK: '1' }));
  const planned = withModel.scenarios.find(({ id }) => id === model);
  assert.equal(planned.willSkip, false);
  assert.match(planned.release[0], /pre-check only \(Fabric packaged jars.*small model on a Boat CPU/);
});

test('--packaged needs the Fabric backend, defaults to the dist archive and refuses a misnamed --archive', () => {
  assert.throws(() => parseOptions(['--fast', '--packaged']), /--packaged runs only with --backend fabric/);
  assert.throws(
    () => parseOptions(['--fast', '--backend', 'fabric', '--archive', 'dist/minecraft-agent-0.1.0.zip']),
    /--archive requires --packaged/,
  );
  assert.throws(
    () => parseOptions(['--fast', '--backend', 'fabric', '--packaged', '--archive', '/tmp/candidate.zip']),
    /--archive must point to minecraft-agent-0\.1\.0\.zip/,
  );
  const dev = parseOptions(['--fast', '--backend', 'fabric']);
  assert.equal(dev.packaged, false);
  assert.equal(dev.archive, null);
  const packaged = parseOptions(['--fast', '--backend', 'fabric', '--packaged']);
  assert.equal(packaged.packaged, true);
  assert.equal(packaged.archive, resolve('dist/minecraft-agent-0.1.0.zip'));
  assert.deepEqual(
    packaged.scenarios.map(({ id }) => id),
    dev.scenarios.map(({ id }) => id),
    '--packaged runs the same --fast selection',
  );
  const takeover = parseOptions([
    '--scenario',
    'f8-collect',
    '--backend',
    'fabric',
    '--packaged',
    '--archive',
    'candidate/minecraft-agent-0.1.0.zip',
  ]);
  assert.equal(takeover.archive, resolve('candidate/minecraft-agent-0.1.0.zip'));
  assert.deepEqual(
    takeover.scenarios.map(({ id }) => id),
    ['f8-collect'],
  );
});

test('the handoff rehearsal requires packaged Fabric and stays out of the fast preset', () => {
  const selection = ['--scenario', 'handoff-rehearsal'];
  assert.throws(() => parseOptions(selection), /runs only with --backend fabric/);
  assert.throws(() => parseOptions(['--backend', 'fabric', ...selection]), /requires --packaged/);
  const packaged = ['--backend', 'fabric', '--packaged'];
  assert.ok(!parseOptions([...packaged, '--fast']).scenarios.some(({ id }) => id === 'handoff-rehearsal'));
  const [scenario] = buildPlan(parseOptions([...packaged, ...selection])).scenarios;
  assert.ok(scenario.verify.includes('list'));
  assert.ok(scenario.verify.some((command) => command.endsWith(' UUID')));
});

test('the packaged dry run names the production client, the archive and the smoke check without needing either', async () => {
  const options = parseOptions(['--scenario', 'withdraw', '--backend', 'fabric', '--packaged', '--port', '25570']);
  const plan = buildPlan(options);
  assert.match(plan.clientCommand, / \S+scripts\/gradle\.js runProductionClient -PquickPlay=127\.0\.0\.1:25570 /);
  assert.doesNotMatch(plan.clientCommand, / runClient /);
  assert.equal(plan.packaged.archive, resolve('dist/minecraft-agent-0.1.0.zip'));
  assert.match(plan.packaged.modsDirectory, /run-XXXXXX\/client\/mods$/);
  assert.deepEqual(plan.packaged.jars, [
    'minecraft-agent-0.1.0.jar',
    'baritone-api-fabric-1.11.3.jar',
    'fabric-api-0.116.19+1.21.1.jar',
  ]);
  for (const text of plan.scenarios[0].release)
    assert.match(text, /^pre-check only \(Fabric packaged jars, development launcher\): RELEASE\.md/);
  const text = formatPlan(plan);
  assert.match(text, /^Live Fabric acceptance \(packaged jars, development launcher\) plan/);
  assert.match(text, /Packaged smoke check: .*remappedJars.*minecraft_agent, fabric-api, baritone/);
  assert.match(text, /never evidence for a RELEASE\.md box/);
  assert.doesNotMatch(formatPlan(buildPlan(parseOptions(['--fast', '--backend', 'fabric']))), /Packaged/);
  // No archive, server jar or EULA is needed to list the plan.
  const printed = [];
  const code = await main(
    ['--dry-run', '--backend', 'fabric', '--packaged', '--archive', '/nowhere/minecraft-agent-0.1.0.zip', '--fast'],
    { print: (line) => printed.push(line), warn: () => {} },
  );
  assert.equal(code, 0);
  assert.match(printed.join('\n'), /Packaged archive: \/nowhere\/minecraft-agent-0\.1\.0\.zip/);
});

test('preflight refuses a packaged run whose archive is missing and says to build it', () => {
  const spawnSyncImpl = () => ({ stderr: 'openjdk version "21.0.4" 2024-07-16' });
  const exists = (path) => !path.endsWith('.zip');
  assert.throws(
    () =>
      preflight(
        { acceptEula: true, jar: '/jar', archive: '/dist/minecraft-agent-0.1.0.zip' },
        { exists, spawnSyncImpl },
      ),
    /packaged mod archive is missing: \/dist\/minecraft-agent-0\.1\.0\.zip\. Run npm run build:mod first/,
  );
  assert.equal(preflight({ acceptEula: true, jar: '/jar' }, { exists, spawnSyncImpl }).major, 21);
  assert.deepEqual(fabricClientArguments({ port: 1, account: 'A', gameDir: '/g', packaged: true }).slice(1, 2), [
    'runProductionClient',
  ]);
});

function packagedDeps(world, { smoke } = {}) {
  const deps = fakeDeps(world);
  const calls = { preflight: [], prepare: [], starts: [], checks: [] };
  deps.preflight = (options) => {
    calls.preflight.push(options);
    return { banner: 'openjdk version "21.0.4"', major: 21 };
  };
  deps.prepareFabricGameDirectory = async () => {};
  deps.preparePackagedMods = async (options) => {
    calls.prepare.push(options);
    return {
      archive: options.archive,
      archiveSha256: 'c'.repeat(64),
      build: { sourceCommit: 'abc123', sourceModified: false, version: '0.1.0', commitMatches: true, clean: true },
      modsDirectory: options.modsDir,
      jars: [{ name: 'minecraft-agent-0.1.0.jar', sha256: 'd'.repeat(64) }],
      warnings: ['BUILD.json was built from 0123, not the current commit.'],
    };
  };
  deps.startFabricClient = async (options) => {
    calls.starts.push(options);
    return {
      stop: async () => {
        deps.calls.botStops++;
        world.console.push(`${LOG_PREFIX}${BOT} left the game\n`);
      },
    };
  };
  deps.checkPackagedClient = async (options) => {
    calls.checks.push(options);
    return (
      smoke ?? {
        pass: true,
        production: true,
        remappedJars: ['minecraft-1.21.1-0.20.1'],
        loaderVersion: '0.20.1',
        mods: { minecraft_agent: '0.1.0', 'fabric-api': '0.116.19+1.21.1', baritone: '1.11.3' },
        problems: [],
      }
    );
  };
  return { deps, calls };
}

test('a packaged run verifies the archive jars first, launches the production client and labels every result', async () => {
  const world = fakeWorld();
  const { deps, calls } = packagedDeps(world);
  const warnings = [];
  deps.warn = (line) => warnings.push(line);
  const options = parseOptions([
    '--scenario',
    'craft-rounds-up',
    '--accept-eula',
    '--backend',
    'fabric',
    '--packaged',
    '--account',
    BOT,
  ]);
  const results = await runAcceptance(options, deps);
  assert.equal(calls.preflight[0].archive, resolve('dist/minecraft-agent-0.1.0.zip'));
  assert.deepEqual(calls.prepare, [
    { archive: resolve('dist/minecraft-agent-0.1.0.zip'), modsDir: '/fake/run/client/mods' },
  ]);
  assert.equal(calls.starts.length, 1);
  assert.equal(calls.starts[0].packaged, true);
  assert.equal(calls.starts[0].gameDir, '/fake/run/client');
  assert.deepEqual(calls.checks, [{ gameDir: '/fake/run/client' }]);
  assert.equal(results.schema, 'minecraft-agent/live-fabric-packaged-acceptance/1');
  assert.equal(results.backend, 'fabric');
  assert.match(results.scope, /release archive's three jars in Fabric Loader production mode/);
  assert.match(results.scope, /Offline pre-checks only/);
  assert.match(results.review.note, /packaged-jar pre-check/);
  assert.match(results.review.note, /never evidence for a RELEASE\.md box/);
  assert.equal(results.packaged.archiveSha256, 'c'.repeat(64));
  assert.equal(results.packaged.modsDirectory, '/fake/run/client/mods');
  assert.equal(results.packaged.smoke.loaderVersion, '0.20.1');
  assert.ok(warnings.some((line) => /Packaged archive: BUILD\.json was built from 0123/.test(line)));
  const [scenario] = results.scenarios;
  assert.ok(
    scenario.steps.some(
      ({ name, status }) => /packaged jars via Gradle runProductionClient/.test(name) && status === 'ok',
    ),
  );
  assert.ok(scenario.steps.some(({ name, status }) => /^packaged-smoke/.test(name) && status === 'ok'));
  assert.ok(scenario.checks.some(({ name, pass }) => name === 'packaged-smoke' && pass));
  assert.equal(scenario.observations.packagedSmoke.loaderVersion, '0.20.1');
  for (const text of scenario.release) assert.match(text, /^pre-check only \(Fabric packaged jars/);
  const summary = formatSummary(results, '/fake/results.json');
  assert.match(summary, /^Live Fabric acceptance \(packaged jars, development launcher\): /);
  assert.match(summary, /Packaged archive: \S+minecraft-agent-0\.1\.0\.zip \(sha256 c{64}\)/);
  assert.match(
    summary,
    /Packaged smoke: Fabric Loader 0\.20\.1, minecraft_agent 0\.1\.0, fabric-api 0\.116\.19\+1\.21\.1/,
  );
});

test('the packaged handoff verifies the same server player and requires both confirmed departures', async () => {
  async function rehearse({
    keepOnline = false,
    omitBotDeparture = false,
    failBotStop = false,
    changePlayer = () => {},
  } = {}) {
    const world = fakeWorld();
    const { deps, calls } = packagedDeps(world);
    const waitFor = world.console.waitFor.bind(world.console);
    const fabricLeaveTimeouts = [];
    world.console.waitFor = (match, options) => {
      if (options.label === 'the Fabric client to leave') fabricLeaveTimeouts.push(options.timeoutMs);
      return waitFor(match, options.label === 'the bot to leave' ? { ...options, timeoutMs: 10 } : options);
    };
    const launches = [];
    const start = (kind, launch) => async (options) => {
      assert.ok(!world.online);
      launches.push(kind);
      world.online = true;
      const session = await launch(options);
      return {
        output: [`${kind} diagnostic output`],
        async stop() {
          if (kind === 'bot' && failBotStop) throw new ShutdownError('Mineflayer is still running');
          world.online = keepOnline;
          if (kind !== 'bot' || !omitBotDeparture) await session.stop();
        },
      };
    };
    deps.startFabricClient = start('fabric', deps.startFabricClient);
    deps.startBot = start('bot', deps.startBot);
    const original = deps.startBot;
    deps.startBot = async (options) => {
      const session = await original(options);
      changePlayer(world);
      return session;
    };
    const options = parseOptions([
      '--backend',
      'fabric',
      '--packaged',
      '--accept-eula',
      '--account',
      BOT,
      '--scenario',
      'handoff-rehearsal',
    ]);
    const results = await runAcceptance(options, deps);
    return { record: results.scenarios[0], error: results.error, launches, calls, fabricLeaveTimeouts };
  }
  const { record, launches, calls, fabricLeaveTimeouts } = await rehearse();
  assert.equal(record.status, 'pass', record.reason);
  assert.deepEqual(launches, ['fabric', 'bot', 'fabric']);
  assert.equal(calls.checks.length, 2);
  assert.ok(fabricLeaveTimeouts[0] > 35_000, 'the departure wait covers all Fabric shutdown signals');
  assert.equal(record.steps.filter(({ detail }) => detail?.left === `${BOT} left the game`).length, 2);

  const occupied = await rehearse({ keepOnline: true });
  assert.equal(occupied.record.status, 'fail');
  assert.match(occupied.record.reason, /empty roster/);
  assert.deepEqual(occupied.launches, ['fabric']);

  const missing = await rehearse({ omitBotDeparture: true });
  assert.equal(missing.record.status, 'fail');
  assert.match(missing.record.reason, /no departure/);
  assert.equal(missing.record.observations.botOutput, 'bot diagnostic output');
  assert.deepEqual(missing.launches, ['fabric', 'bot']);

  const stuck = await rehearse({ failBotStop: true });
  assert.equal(stuck.record.status, 'fail');
  assert.match(stuck.error, /Could not stop the bot/);
  assert.ok(stuck.record.cleanup.some(({ command, ok }) => command === 'stop bot process' && !ok));
  assert.deepEqual(stuck.launches, ['fabric', 'bot']);

  for (const changePlayer of [
    (world) => {
      world.uuid = [2, -2, 3, 4];
    },
    (world) => {
      world.inventory.reverse();
    },
  ]) {
    const changed = await rehearse({ changePlayer });
    assert.equal(changed.record.status, 'fail');
    assert.match(changed.record.reason, /same UUID and inventory/);
  }
});

test('a packaged scenario that checks nothing fails even though the smoke check passed', async () => {
  const { deps } = packagedDeps(fakeWorld());
  const options = parseOptions(['--scenario', 'craft-rounds-up', '--accept-eula', '--backend', 'fabric', '--packaged']);
  const scenarios = options.scenarios.map((scenario) => ({ ...scenario, run: async () => {} }));
  const results = await runAcceptance({ ...options, scenarios, account: BOT }, deps);
  assert.ok(results.scenarios[0].checks.some(({ name, pass }) => name === 'packaged-smoke' && pass));
  assert.equal(results.scenarios[0].status, 'fail');
  assert.equal(results.scenarios[0].reason, 'No checks ran.');
});

test('a failed packaged smoke check fails the scenario, and a bad archive stops the run before the server starts', async () => {
  const world = fakeWorld();
  const { deps } = packagedDeps(world, {
    smoke: { pass: false, problems: ['latest.log does not list the mods baritone'], mods: {} },
  });
  const options = parseOptions(['--scenario', 'craft-rounds-up', '--accept-eula', '--backend', 'fabric', '--packaged']);
  const results = await runAcceptance({ ...options, account: BOT }, deps);
  assert.equal(results.scenarios[0].status, 'fail');
  assert.match(results.scenarios[0].reason, /Packaged smoke check failed: latest\.log does not list the mods baritone/);
  assert.equal(deps.calls.botStops, 1, 'the client is still stopped');

  const broken = packagedDeps(fakeWorld());
  let serverStarted = false;
  broken.deps.startServer = () => {
    serverStarted = true;
    throw new Error('the server must not start');
  };
  broken.deps.preparePackagedMods = async () => {
    throw new Error('The packaged archive did not verify: ARCHIVE_SHA256SUMS has no checksum.');
  };
  const refused = await runAcceptance({ ...options, account: BOT }, broken.deps);
  assert.equal(serverStarted, false);
  assert.match(refused.error, /did not verify/);
  assert.equal(refused.scenarios[0].status, 'skipped');
  assert.equal(refused.packaged.archiveSha256, null);
});

test('bounded model trials use the same protected terrain as the corresponding chore', () => {
  for (const kind of ['trees', 'rise', 'stumps']) {
    const id = `delivery-${kind}-model`;
    const model = byId(id);
    const input = { bot: BOT, lane: model.lane };
    assert.deepEqual(model.plan(input), { ...byId(`task-${kind}`).plan(input), model: true });
    assert.equal(model.requiresModel, true);
    assert.equal(model.experimental, true);
    assert.ok(!parseOptions(['--fast', '--experimental']).scenarios.includes(model));
    const [plan] = buildPlan(parseOptions(['--dry-run', '--scenario', id])).scenarios;
    assert.match(plan.actions[1], /--storage .* --plot .* --protect .* --model /);
    assert.ok(plan.willSkip);
  }
});

test('the hour-long guard discloses all food interventions and resets the world', () => {
  const [watch] = buildPlan(parseOptions(['--dry-run', '--scenario', 'task-guard-meals'])).scenarios;
  assert.ok(watch.fixture.includes('difficulty easy'));
  assert.ok(watch.fixture.includes('gamerule naturalRegeneration false'));
  assert.ok(watch.fixture.includes('gamerule doDaylightCycle true'));
  assert.equal(watch.during.length, 10);
  for (let i = 0; i < watch.during.length; i += 2) {
    assert.match(watch.during[i], /^effect give .* minecraft:hunger /);
    assert.match(watch.during[i + 1], /^effect clear .* minecraft:hunger$/);
  }
  assert.ok(watch.cleanup.includes('difficulty peaceful'));
  assert.ok(watch.cleanup.includes('gamerule naturalRegeneration true'));
  assert.ok(watch.cleanup.includes('gamerule doDaylightCycle false'));
  assert.ok(watch.cleanup.includes('time set 1000'));
});

test('player chores, panel and model trials stay opt-in and bound to their backends', () => {
  const all = ['--backend', 'fabric', '--all'];
  const ids = (flags) => parseOptions(flags).scenarios.map((s) => s.id);
  assert.ok(!ids(all).some((id) => id.startsWith('task-') || id.startsWith('fabric-store-model')));
  const fabric = parseOptions([...all, '--experimental']).scenarios;
  const optIn = fabric.map(({ id }) => id);
  const fast = ids(['--fast', '--experimental']);
  assert.equal(new Set(fabric.map(({ lane }) => lane)).size, fabric.length);
  for (const id of [
    'task-logs',
    'task-blocked',
    'task-full',
    'task-hungry',
    'task-tools',
    'task-guard',
    'task-shed',
    'task-warm',
    'task-trees',
    'task-rise',
    'task-crown',
    'task-stumps',
  ]) {
    assert.ok(optIn.includes(id));
    assert.ok(fast.includes(id));
  }
  for (const id of ['task-guard-30m', 'task-guard-meals', 'task-stack', 'task-charcoal']) {
    assert.ok(optIn.includes(id));
    assert.ok(!fast.includes(id));
  }
  for (const id of [
    'task-panel',
    'task-panel-stop',
    'task-panel-saved',
    'task-panel-limits',
    'task-bank',
    'handoff-task',
    'handoff-stop',
    'handoff-craft',
    'fabric-store-model',
    'fabric-store-model-f8',
    'fabric-store-model-blocked',
  ]) {
    assert.ok(optIn.includes(id));
    assert.throws(() => parseOptions(['--scenario', id]), /only with --backend fabric/);
  }
  for (const id of ['handoff-task', 'handoff-stop', 'handoff-craft']) {
    assert.ok(!ids(all).includes(id));
    assert.ok(!ids(['--backend', 'fabric', '--fast', '--experimental']).includes(id));
    const plan = buildPlan(parseOptions(['--backend', 'fabric', '--scenario', id])).scenarios[0];
    assert.match(plan.actions.join(' '), /--auth offline/);
  }
  const model = buildPlan(parseOptions(['--backend', 'fabric', '--scenario', 'fabric-store-model'])).scenarios[0];
  assert.ok(model.willSkip);
  assert.match(model.actions.join(' '), /--verify-deposit oak_log:8/);
  assert.ok(model.verify.some((cmd) => cmd.endsWith(' Items')));
});

test('the F7 limits trial sets aside the player stock separately from the cold furnace batch', () => {
  const flags = ['--backend', 'fabric'];
  const [scenario] = parseOptions([...flags, '--scenario', 'task-panel-limits']).scenarios;
  assert.ok(!parseOptions([...flags, '--fast', '--experimental']).scenarios.includes(scenario));
  const [plan] = buildPlan(parseOptions([...flags, '--scenario', scenario.id, '--account', BOT])).scenarios;
  assert.ok(plan.prepare.includes(`give ${BOT} minecraft:coal 1`));
  assert.ok(!plan.prepare.some((command) => command.includes('oak_log')));
  assert.deepEqual(plan.during, [`give ${BOT} minecraft:oak_log 4`]);
  assert.ok(plan.fixture.some((command) => command.endsWith(' minecraft:furnace')));
  assert.equal(plan.verify.filter((command) => command.endsWith(' Items')).length, 3);
});

test('the F7 limits trial waits for Edit to replace the old refusal but immediately fails a new refusal', async () => {
  const [scenario] = parseOptions(['--backend', 'fabric', '--scenario', 'task-panel-limits']).scenarios;
  const plan = scenario.plan({ bot: BOT, lane: scenario.lane });
  const state = { taskHelper: true, taskScreen: false, taskPhase: 'EDIT', mode: 'manual', job: { type: 'set_home' } };
  let now = 0;
  let enters = 0;
  const ctx = {
    now: () => now,
    sleep(ms) {
      assert.equal(enters, 2, 'only the old refusal can linger');
      now += ms;
      if (now >= 300) state.taskPhase = 'EDIT';
    },
    check: (label, ok) => assert.ok(ok, label),
    bridge: { execute() {}, release() {}, observe: () => ({ ...state }) },
    cli: { start: () => ({ stop() {} }) },
    keys: {
      type() {},
      press(key) {
        if (key === 'tasks') state.taskScreen = true;
        if (key !== 'enter') return;
        enters++;
        if (enters === 2) return; // Simulate a few frames of latency on Edit.
        state.taskPhase = 'REPORT';
        state.taskResult = 'Cannot reserve oak_log:4 from current inventory.';
      },
    },
    server: {
      command(command) {
        assert.equal(command, plan.restore);
        assert.equal(state.taskPhase, 'EDIT');
        state.inventory = [{ name: 'minecraft:oak_log', count: 4 }];
      },
      inventory: () => [],
    },
  };
  await assert.rejects(scenario.run(ctx, plan), /fresh plan failed in REPORT/);
  assert.equal(enters, 3);
  assert.ok(now >= 300);
});

test('the saved F7 trial relaunches, refuses stale drafts and checks the server independently of the helper', async () => {
  const flags = ['--backend', 'fabric'];
  const [scenario] = parseOptions([...flags, '--scenario', 'task-panel-saved']).scenarios;
  assert.ok(!parseOptions([...flags, '--fast', '--experimental']).scenarios.includes(scenario));
  const plan = scenario.plan({ bot: BOT, lane: scenario.lane });
  const pos = (p) => `${p.x} ${p.y} ${p.z}`;
  const fields = [
    'goal',
    'storage',
    'station',
    'plotStart',
    'plotEnd',
    'protectStart',
    'protectEnd',
    'at',
    'radius',
    'keep',
    'minutes',
  ];
  async function trial(fault) {
    const world = fakeWorld();
    for (const p of plan.plot) world.blocks[pos(p)] = 'minecraft:oak_log';
    for (const { point, expected } of plan.cells) world.blocks[pos(point)] = expected;
    world.furnaces[pos(plan.points.near)] = [];
    const launches = [];
    let home, saved, draft, dialog, field, helper, suspended, running;
    let starts = 0;
    let taskPhase = 'EDIT';
    let taskScreen = false;
    const deps = fakeDeps(world, {
      behaviors: {
        set_home() {
          home = { x: Math.floor(world.pos.x), y: world.pos.y, z: Math.floor(world.pos.z) };
        },
      },
    });
    deps.focusClientWindow = () => deps.sleep(1000);
    deps.startFabricClient = async (options) => {
      assert.ok(!helper, 'the old helper must be gone before the next client starts');
      launches.push(options);
      await deps.sleep(60_000);
      draft = Object.fromEntries(fields.map((key) => [key, '']));
      if (fault === 'player' && options.resumeProfile) world.uuid = [9, 8, 7, 6];
      return deps.startBot();
    };
    world.onObserve = () => {
      if (running) {
        taskPhase = 'REPORT';
        world.mode = 'manual';
      }
      running = taskPhase === 'RUNNING';
      return {
        taskPhase,
        taskScreen,
        taskHelper: helper,
        taskResult: taskPhase === 'REPORT' ? 'Verified. private-report' : undefined,
        controlEpoch: `private-epoch-${launches.length}`,
        home,
      };
    };
    const connect = deps.connect;
    deps.connect = async () => ({
      ...(await connect()),
      async request(path, body) {
        assert.equal(path, '/v1/tasks');
        assert.deepEqual(body, { action: 'poll' });
        return taskPhase === 'PREVIEW' ? { request: 'preview', ticket: 'private-ticket', draft } : {};
      },
    });
    deps.startCli = (args) => {
      assert.deepEqual(args, ['play']);
      helper = true;
      return {
        output: () => ({ stderr: 'private-stderr' }),
        suspend() {
          suspended = true;
        },
        resume() {
          suspended = false;
          if (taskPhase === 'PREVIEW') taskPhase = 'READY';
        },
        stop() {
          helper = false;
        },
      };
    };
    deps.typeText = async (value) => {
      if (!dialog) draft[fields[field]] = value;
    };
    deps.pressKey = async (key) => {
      if (key === 'tasks') {
        taskScreen = true;
        field = 0;
      } else if (key === 'tab') field++;
      else if (key === 'saveTask' || key === 'savedTasks') dialog = key;
      else if (key === 'escape') {
        taskScreen = false;
        taskPhase = 'EDIT';
      } else if (key === 'enter') {
        if (dialog === 'saveTask') saved = { home, fields: { ...draft } };
        else if (dialog === 'savedTasks') {
          if (home.x === saved.home.x || fault === 'home') {
            draft = { ...saved.fields };
            if (fault === 'stale') draft.minutes = 'private-value';
            if (fault === 'name') draft.name = 'private-name';
            if (fault === 'automatic') taskPhase = 'QUEUED';
          }
        } else taskPhase = suspended ? 'PREVIEW' : 'READY';
        dialog = null;
      } else if (key === 'startTask') {
        assert.equal(taskPhase, 'READY');
        starts++;
        taskScreen = false;
        taskPhase = 'RUNNING';
        world.mode = 'agent';
        world.chest.find(({ id }) => id === 'minecraft:oak_log').count += 6;
        for (const p of plan.plot.slice(0, 6)) world.blocks[pos(p)] = 'minecraft:air';
        if (fault === 'protected') world.blocks[pos(plan.cells.at(-1).point)] = 'minecraft:air';
      } else assert.fail(key);
    };
    const record = await runScenario(scenario, env(world, deps, { backend: 'fabric' }));
    assert.equal(launches.length, fault === 'home' ? 1 : 2);
    if (launches.length === 2) assert.deepEqual(launches[1], { ...launches[0], resumeProfile: true });
    assert.equal(deps.calls.botStops, launches.length);
    assert.ok(!helper && !suspended);
    assert.doesNotMatch(JSON.stringify(record), /private-|Wood supply/);
    return { record, starts };
  }
  const { record, starts } = await trial();
  assert.equal(record.status, 'pass', record.reason);
  assert.equal(starts, 1);
  assert.equal(
    record.observations.configuredStartMs,
    1250,
    'include focus after rejoining, exclude setup and launcher',
  );
  assert.equal(record.observations.panelStartMs, 250, 'time the editor separately from world entry');
  for (const fault of ['player', 'home', 'automatic', 'stale', 'name', 'protected']) {
    const result = await trial(fault);
    assert.equal(result.record.status, 'fail', fault);
    assert.equal(result.starts, fault === 'protected' ? 1 : 0, fault);
  }
});
