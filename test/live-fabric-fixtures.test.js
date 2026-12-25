import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import test from 'node:test';
import { REPLIES, ServerConsole } from '../scripts/live-acceptance/console.js';
import {
  fixturePlan,
  parseOptions,
  readFixtureCheckpoint,
  sendFixtureCommand,
} from '../scripts/live-fabric-fixtures.js';

test('Fabric fixture dry run lists all setups and uses the named player without Java or a jar', () => {
  const plan = execFileSync(
    process.execPath,
    [
      'scripts/live-fabric-fixtures.js',
      '--dry-run',
      '--player',
      'FabricTester',
      '--java',
      'unused',
      '--server-jar',
      'unused',
    ],
    { encoding: 'utf8' },
  );
  const ids = [...plan.matchAll(/^\[([a-z-]+)\]$/gm)].map((match) => match[1]);
  assert.deepEqual(ids, [
    'takeover',
    'cobblestone-hostiles-dimension',
    'pit',
    'deposit-return',
    'withdraw',
    'withdraw-omitted',
    'withdraw-no-candidate',
    'withdraw-short-stock',
    'withdraw-full-inventory',
    'craft-bootstrap',
    'craft-missing-ingredients',
    'craft-full-inventory',
    'withdraw-craft-model',
    'mcp-collection',
    'deposit-chest',
    'deposit-barrel',
    'deposit-full-chest',
    'deposit-blocked-chest',
    'deposit-double-chest',
    'deposit-expiry',
    'inspect-scoped-storage',
    'eat-interruption',
    'eat-timeout',
    'low-health-retreat',
    'eat-retreat-timeout',
    'collection-return',
    'collection-unreachable-return',
    'collect-full-inventory',
    'withdraw-multi-stack',
    'withdraw-expiry',
    'craft-interruption',
    'craft-expiry',
    'death-navigation',
    'disconnect-mining',
  ]);
  for (const id of ids) {
    const { fixture, prepare, verify, variations } = fixturePlan(id, 'FabricTester');
    for (const command of [...fixture, ...prepare, ...verify, ...variations]) {
      const [, verb] = /^(?:execute in \S+ run )?(\S+)/.exec(command);
      assert.ok(REPLIES[verb], `${id}: no reply pattern for "${command}"`);
    }
  }
  assert.match(plan, /data get entity FabricTester Inventory/);
  assert.match(plan, /data get entity FabricTester Pos/);
  assert.match(plan, /\[pit\][\s\S]*effect give FabricTester minecraft:mining_fatigue/);
  assert.match(plan, /\[deposit-barrel\][\s\S]*minecraft:barrel\[facing=up\]/);
});

test('a checkpoint preserves read order and captures empty containers, rejected reads, and block test results', async () => {
  const signal = new AbortController().signal;
  const position = 'data get entity FixtureUser Pos';
  const unloaded = 'data get entity FixtureUser Health';
  const block = 'execute if block 98 -60 0 minecraft:chest';
  const items = 'data get block 98 -60 0 Items';
  const issued = [];
  const serverConsole = {
    async command(command, options) {
      assert.equal(options.signal, signal);
      issued.push(command);
      if (command === unloaded) throw new Error('No entity was found');
      return command === block ? 'Test failed' : 'FixtureUser has the following entity data: [96.5d, -60.0d, 0.5d]';
    },
    async blockData(x, y, z, path, options) {
      assert.equal(options.signal, signal);
      issued.push(`data get block ${x} ${y} ${z} ${path}`);
      return [];
    },
  };
  let tick = 0;
  const commands = [position, items, unloaded, block];
  const record = await readFixtureCheckpoint(serverConsole, commands, {
    label: 'after-stop',
    signal,
    now: () => tick++ * 1000,
  });
  assert.deepEqual(issued, commands);
  assert.deepEqual(record, {
    label: 'after-stop',
    startedAt: '1970-01-01T00:00:00.000Z',
    finishedAt: '1970-01-01T00:00:01.000Z',
    reads: [
      { command: position, value: 'FixtureUser has the following entity data: [96.5d, -60.0d, 0.5d]' },
      { command: items, value: [] },
      { command: unloaded, error: 'No entity was found' },
      { command: block, value: 'Test failed' },
    ],
  });
});

test('an interrupted checkpoint retains completed reads and sends no further reads', async () => {
  const controller = new AbortController();
  const issued = [];
  const commands = ['data get entity FixtureUser Pos', 'data get entity FixtureUser Inventory'];
  const serverConsole = {
    async command(command) {
      issued.push(command);
      controller.abort(new Error('Fixture session ended.'));
      return 'First read';
    },
  };
  const checkpoint = await readFixtureCheckpoint(serverConsole, commands, {
    label: 'interrupted',
    signal: controller.signal,
  });
  assert.equal(checkpoint.interrupted, true);
  assert.deepEqual(checkpoint.reads, [{ command: commands[0], value: 'First read' }]);
  assert.deepEqual(issued, commands.slice(0, 1));
});

test('fixture commands drain their replies before the next checkpoint reads inventory', async () => {
  const signal = new AbortController().signal;
  const inventory = 'data get entity FixtureUser Inventory';
  const command = 'data modify block 0 64 0 Items set value []';
  let marker;
  let reads = 0;
  const serverConsole = new ServerConsole({
    write(text) {
      if (text === `${inventory}\n`) {
        reads++;
        serverConsole.push('FixtureUser has the following entity data: []\n');
      } else {
        assert.ok(text.startsWith(`${command}\nsay `));
        marker = text.trimEnd().split('\n')[1].slice(4);
      }
    },
  });
  const checkpoint = sendFixtureCommand(serverConsole, command, signal).then(() =>
    readFixtureCheckpoint(serverConsole, [inventory], { label: 'after-edit', signal }),
  );
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(reads, 0);
  serverConsole.push('Modified block data of 0, 64, 0\n');
  serverConsole.push(`[Server] ${marker}\n`);
  assert.deepEqual((await checkpoint).reads, [
    { command: inventory, value: 'FixtureUser has the following entity data: []' },
  ]);
});

test('fixture refuses manual commands after the server console loses confirmation', async () => {
  const signal = new AbortController().signal;
  const serverConsole = new ServerConsole({ write: () => assert.fail('No command should reach the server.') });
  serverConsole.end('Timed out waiting for fixture command confirmation.');
  await assert.rejects(sendFixtureCommand(serverConsole, 'setblock 0 64 0 minecraft:stone', signal), {
    message: /Fixture server console is closed: Timed out waiting/,
  });
});

test('Fabric double chest starts empty and records both halves for three-stack takeover', () => {
  const plan = fixturePlan('deposit-double-chest', 'FabricTester');
  assert.ok(plan.prepare.includes('give FabricTester minecraft:oak_log 192'));
  assert.deepEqual(
    plan.fixture.filter((command) => command.startsWith('setblock')),
    [
      'setblock 98 -60 0 minecraft:chest[facing=west,type=left]{Items:[]}',
      'setblock 98 -60 -1 minecraft:chest[facing=west,type=right]',
    ],
  );
  assert.deepEqual(
    plan.verify.filter((command) => command.startsWith('data get block')),
    ['data get block 98 -60 0 Items', 'data get block 98 -60 -1 Items'],
  );
  assert.equal(plan.verify.filter((command) => command.startsWith('execute if block')).length, 2);
  for (const id of ['deposit-expiry', 'withdraw-multi-stack', 'withdraw-expiry'])
    assert.deepEqual(
      fixturePlan(id, 'FabricTester').verify.filter((command) => command.startsWith('data get block')),
      ['data get block 98 -60 0 Items', 'data get block 98 -60 -1 Items'],
    );
});

test('live fixture setup requires a known scenario and a named Minecraft player', () => {
  assert.throws(() => parseOptions(['--scenario', 'pit']), /--player/);
  assert.throws(() => parseOptions(['--scenario', 'missing', '--player', 'FabricTester']), /Unknown fixture/);
  assert.throws(() => parseOptions(['--scenario', 'pit', '--player', '@a']), /Minecraft username/);
  assert.throws(() => parseOptions(['--dry-run', '--port', '65536']), /--port/);
});

test('relative Java paths survive the switch to the server directory', () => {
  assert.equal(parseOptions(['--dry-run', '--java', './jdk/bin/java']).java, resolve('jdk/bin/java'));
  assert.equal(parseOptions(['--dry-run', '--java', 'java21']).java, 'java21');
});

test('unreachable collection return preserves independent evidence of partial collection', () => {
  const player = 'FixtureUser';
  const plan = fixturePlan('collection-unreachable-return', player);
  assert.ok(plan.fixture.includes('setblock 64 -60 0 minecraft:sand'));
  assert.match(plan.actions[1], /x below 93.*fill 94 -61 -2 98 -57 2 minecraft:bedrock hollow/);
  assert.ok(plan.verify.includes('execute if block 64 -60 0 minecraft:sand'));
  assert.ok(plan.verify.includes('execute if block 94 -60 0 minecraft:bedrock'));
  assert.ok(plan.verify.includes(`data get entity ${player} Inventory`));
  assert.ok(plan.verify.includes(`data get entity ${player} Pos`));
});
