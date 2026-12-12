import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { projectRoot } from '../src/config.js';
import { DemoDriver } from '../src/demo-driver.js';
import { Harness } from '../src/harness.js';
import { startBridge } from '../src/bridge-server.js';
import { normalizeAction } from '../src/protocol.js';
import { parseRoutine } from '../src/routine.js';
import { testDirectory } from './helpers.js';

const run = (driver, action, signal = new AbortController().signal, progress = []) =>
  driver.execute(normalizeAction(action), { signal, onProgress: (message) => progress.push(message) });
const held = (inventory, name) =>
  inventory.filter((stack) => stack.name === name).reduce((sum, stack) => sum + stack.count, 0);
/** A demo player holding `count` cobblestone beside its bread. */
function demo(count) {
  const driver = new DemoDriver();
  if (count) driver.inventory.push({ slot: 1, name: 'minecraft:cobblestone', count });
  return driver;
}
const floor = { type: 'build', block: 'cobblestone', shape: 'floor', x: 2, y: 64, z: 0, width: 2, depth: 2 };
const wall = { type: 'build', block: 'cobblestone', shape: 'wall', x: 2, y: 64, z: 0, width: 8, height: 2 };
const FLOOR_CELLS = [
  { x: 2, y: 64, z: 0 },
  { x: 2, y: 64, z: 1 },
  { x: 3, y: 64, z: 0 },
  { x: 3, y: 64, z: 1 },
];
const inspect = async (driver, cells) => (await run(driver, { type: 'inspect_blocks', cells })).blocks;

test('demo build places each block against ground or an earlier block, reports each one, and is observable', async () => {
  const driver = demo(6);
  const progress = [];
  const built = await run(driver, floor, undefined, progress);
  assert.deepEqual(built, { message: 'Simulated placing 4 cobblestone.', placed: FLOOR_CELLS });
  assert.deepEqual(progress, [
    'Building 4 cobblestone.',
    ...[1, 2, 3, 4].map((placed) => `Placed ${placed} of 4 cobblestone.`),
  ]);
  assert.equal(held(driver.inventory, 'minecraft:cobblestone'), 2);
  // inspect_blocks reads the demo world without moving: the floor, the grass under it, and air above.
  const read = await run(driver, {
    type: 'inspect_blocks',
    cells: [...FLOOR_CELLS, { x: 2, y: 63, z: 0 }, { x: 2, y: 65, z: 0 }, { x: 3, y: 64, z: 3 }],
  });
  assert.equal(read.message, 'Inspected 7 cells.');
  assert.deepEqual(
    read.blocks.map(({ name }) => name),
    [...FLOOR_CELLS.map(() => 'minecraft:cobblestone'), 'minecraft:grass_block', 'minecraft:air', 'minecraft:chest'],
  );
  assert.deepEqual(driver.player.position, { x: 0, y: 64, z: 0 });
  // A later build rests on the first, bottom-up: the upper cell is placed against the lower one.
  const pillar = await run(driver, {
    type: 'build',
    block: 'cobblestone',
    shape: 'pillar',
    x: 2,
    y: 65,
    z: 0,
    height: 2,
  });
  assert.deepEqual(pillar.placed, [
    { x: 2, y: 65, z: 0 },
    { x: 2, y: 66, z: 0 },
  ]);
  assert.equal(held(driver.inventory, 'minecraft:cobblestone'), 0);
  // A held crafting table is no longer placed into a built cell.
  driver.inventory.push({ slot: 2, name: 'minecraft:crafting_table', count: 1 });
  driver.player.position = { x: 1, y: 64, z: 0 };
  assert.deepEqual(driver.freeBlockBeside(), { x: 0, y: 64, z: 0 });
});

test('demo build refuses in the shared order before anything moves', async () => {
  const refused = async (driver, action, message) => {
    const before = structuredClone(driver.inventory);
    const progress = [];
    await assert.rejects(run(driver, { type: 'build', block: 'cobblestone', ...action }, undefined, progress), {
      message,
    });
    assert.deepEqual(driver.inventory, before);
    assert.equal(driver.built.size, 0);
    assert.deepEqual(progress, []);
    assert.deepEqual(driver.player.position, { x: 0, y: 64, z: 0 });
  };
  const far = { x: 20, y: 64, z: 0 };
  // The count comes first, even for a cell out of range.
  await refused(demo(), { cells: [far] }, 'Building needs 1 cobblestone; 0 held.');
  await refused(
    demo(3),
    { shape: 'floor', x: 2, y: 64, z: 0, width: 2, depth: 2 },
    'Building needs 4 cobblestone; 3 held.',
  );
  await refused(demo(2), { cells: [{ x: 3, y: 64, z: 3 }, far] }, 'The cell at 20 64 0 is more than 16 blocks away.');
  await refused(
    demo(2),
    {
      cells: [
        { x: 1, y: 64, z: 1 },
        { x: 3, y: 64, z: 3 },
      ],
    },
    'The cell at 3 64 3 holds chest; a build fills only empty cells.',
  );
  await refused(
    demo(1),
    { cells: [{ x: 1, y: 63, z: 0 }] },
    'The cell at 1 63 0 holds grass_block; a build fills only empty cells.',
  );
  await refused(
    demo(1),
    { cells: [{ x: 5, y: 64, z: 5 }] },
    'The cell at 5 64 5 holds oak_log; a build fills only empty cells.',
  );
  // Nothing is under or beside 1 66 0, and another floating cell of the same build does not help.
  await refused(
    demo(2),
    {
      cells: [
        { x: 1, y: 66, z: 0 },
        { x: 1, y: 67, z: 0 },
      ],
    },
    'Nothing to place the block at 1 66 0 against.',
  );
  // Unsupported blocks never reach the driver: the protocol refuses them.
  assert.throws(
    () => normalizeAction({ type: 'build', block: 'sand', cells: [far] }),
    /sand is not a supported building block/,
  );
});

test('the demo player steps aside before a block is placed where it stands', async () => {
  const driver = demo(1);
  const built = await run(driver, { type: 'build', block: 'cobblestone', cells: [{ x: 0, y: 64, z: 0 }] });
  assert.deepEqual(built.placed, [{ x: 0, y: 64, z: 0 }]);
  assert.deepEqual(driver.player.position, { x: -0.5, y: 64, z: -0.5 });
  assert.deepEqual(await inspect(driver, [{ x: 0, y: 64, z: 0 }]), [
    { x: 0, y: 64, z: 0, name: 'minecraft:cobblestone' },
  ]);
});

test('an aborted demo build keeps what it placed and says how far it got and which cells are left', async () => {
  const driver = demo(16);
  const controller = new AbortController();
  const reason = new Error('Cancelled by agent.');
  const building = driver.execute(normalizeAction(wall), {
    signal: controller.signal,
    onProgress: (message) => {
      if (message === 'Placed 3 of 16 cobblestone.') controller.abort(reason);
    },
  });
  await assert.rejects(building, (error) => {
    assert.equal(error, reason);
    assert.equal(
      error.progress,
      'Placed 3 of 16 cobblestone. 13 cells left: 5 64 0, 6 64 0, 7 64 0, 8 64 0 and 9 more.',
    );
    assert.deepEqual(error.placed, [
      { x: 2, y: 64, z: 0 },
      { x: 3, y: 64, z: 0 },
      { x: 4, y: 64, z: 0 },
    ]);
    return true;
  });
  assert.equal(driver.built.size, 3);
  assert.equal(held(driver.inventory, 'minecraft:cobblestone'), 13);
  // An abort that lands before the job starts has done nothing and carries no progress.
  const idle = demo(4);
  const early = new Error('Emergency stop requested.');
  await assert.rejects(run(idle, floor, AbortSignal.abort(early)), (error) => {
    assert.equal(error, early);
    assert.equal(error.progress, undefined);
    assert.equal(error.placed, undefined);
    return true;
  });
  assert.equal(idle.built.size, 0);
});

test('a demo build that fails part-way names the reason, its progress, the cells left, and what it placed', async () => {
  const failing = async (action, count, change, message, placed) => {
    const driver = demo(count);
    await assert.rejects(
      driver.execute(normalizeAction(action), {
        signal: new AbortController().signal,
        onProgress: (text) => {
          if (text.startsWith('Placed 1 of')) change(driver);
        },
      }),
      (error) => {
        assert.equal(error.message, message);
        assert.deepEqual(error.placed, placed);
        assert.equal(error.progress, undefined);
        return true;
      },
    );
    return driver;
  };
  const left = '3 cells left: 2 64 1, 3 64 0, 3 64 1.';
  await failing(
    floor,
    4,
    (driver) => {
      driver.inventory = driver.inventory.filter((stack) => stack.name !== 'minecraft:cobblestone');
    },
    `Ran out of cobblestone. Placed 1 of 4 cobblestone. ${left}`,
    FLOOR_CELLS.slice(0, 1),
  );
  await failing(
    floor,
    4,
    (driver) => driver.built.set('2,64,1', 'minecraft:dirt'),
    `The cell at 2 64 1 filled with dirt during the build. Placed 1 of 4 cobblestone. ${left}`,
    FLOOR_CELLS.slice(0, 1),
  );
  const gone = await failing(
    { type: 'build', block: 'cobblestone', shape: 'pillar', x: 2, y: 64, z: 0, height: 2 },
    2,
    (driver) => driver.built.delete('2,64,0'),
    'The block to place 2 65 0 against is gone. Placed 1 of 2 cobblestone. 1 cell left: 2 65 0.',
    [{ x: 2, y: 64, z: 0 }],
  );
  assert.equal(held(gone.inventory, 'minecraft:cobblestone'), 1);
});

test('the harness keeps placed cells on finished and interrupted build jobs and blocks on an inspect job', async (t) => {
  const driver = demo(20);
  const harness = new Harness(driver);
  t.after(() => harness.close());
  const owner = randomUUID();
  harness.acquire(owner);
  harness.start(owner, floor);
  await harness.task;
  const done = harness.observe().job;
  assert.deepEqual(
    [done.status, done.message, done.placed],
    ['completed', 'Simulated placing 4 cobblestone.', FLOOR_CELLS],
  );
  harness.start(owner, { type: 'inspect_blocks', cells: FLOOR_CELLS.slice(0, 1) });
  await harness.task;
  assert.deepEqual(harness.observe().job.blocks, [{ x: 2, y: 64, z: 0, name: 'minecraft:cobblestone' }]);
  harness.start(owner, { ...wall, z: -3 });
  while (driver.built.size < 6) await new Promise((resolve) => setTimeout(resolve, 5));
  harness.cancel();
  await harness.task;
  const cancelled = harness.observe().job;
  assert.equal(cancelled.status, 'cancelled');
  const count = cancelled.placed.length;
  assert.ok(count >= 2 && count < 16, `placed ${count}`);
  assert.equal(driver.built.size, 4 + count);
  assert.match(
    cancelled.message,
    new RegExp(`^Cancelled by agent\\. Placed ${count} of 16 cobblestone\\. ${16 - count} cells left: `),
  );
});

test('routines validate build steps like any other action', () => {
  assert.deepEqual(parseRoutine(JSON.stringify([floor])), [
    { type: 'build', block: 'minecraft:cobblestone', cells: FLOOR_CELLS },
  ]);
  assert.deepEqual(parseRoutine('[{"type":"inspect_blocks","cells":[{"x":1,"y":64,"z":1}]}]'), [
    { type: 'inspect_blocks', cells: [{ x: 1, y: 64, z: 1 }] },
  ]);
  assert.throws(
    () => parseRoutine(JSON.stringify([{ type: 'eat' }, { ...floor, block: 'sand' }])),
    /step 2 \(index 1\) is invalid: .*sand is not a supported building block\./,
  );
  assert.throws(() => parseRoutine(JSON.stringify([{ ...floor, width: 9, depth: 8 }])), /step 1 .*72 cells/);
});

const cliPath = join(projectRoot, 'src/cli.js');
async function demoBridge(t, driver) {
  const directory = await testDirectory(t, 'build-');
  const discoveryPath = join(directory, 'bridge.json');
  const harness = new Harness(driver);
  const bridge = await startBridge(harness, { discoveryPath });
  t.after(() => bridge.close());
  const cli = (...args) =>
    new Promise((resolve) =>
      execFile(
        process.execPath,
        [cliPath, '--bridge', discoveryPath, ...args],
        { timeout: 30_000 },
        (error, stdout, stderr) => resolve({ code: error ? (error.code ?? 1) : 0, stdout, stderr }),
      ),
    );
  return { directory, discoveryPath, harness, cli };
}

test('the build command validates its arguments and builds through the demo bridge', { timeout: 60_000 }, async (t) => {
  const driver = new DemoDriver();
  const { directory, harness, cli } = await demoBridge(t, driver);
  const cellsFile = join(directory, 'cells.json');
  await writeFile(
    cellsFile,
    JSON.stringify([
      { x: 0, y: 1, z: 0 },
      { x: 0, y: 2, z: 0 },
    ]),
  );
  const badFile = join(directory, 'bad.json');
  await writeFile(badFile, JSON.stringify([{ x: 0.5, y: 1, z: 0 }]));
  const [help, notBuildable, noAt, shortAt, dimensions, axis, oversize, both, bad, missing] = await Promise.all([
    cli('build', '--help'),
    cli('build', 'sand', 'floor', '2', '2', '--at', '0', '64', '0'),
    cli('build', 'cobblestone', 'floor', '2', '2'),
    cli('build', 'cobblestone', 'floor', '2', '2', '--at', '0', '64'),
    cli('build', 'cobblestone', 'floor', '2', '--at', '0', '64', '0'),
    cli('build', 'cobblestone', 'pillar', '2', '--at', '0', '64', '0', '--axis', 'z'),
    cli('build', 'cobblestone', 'floor', '9', '8', '--at', '0', '64', '0'),
    cli('build', 'cobblestone', 'pillar', '2', '--at', '0', '64', '0', '--cells', cellsFile),
    cli('build', 'cobblestone', '--at', '0', '64', '0', '--cells', badFile),
    cli('--json', 'build', 'cobblestone', 'floor', '2', '2', '--at', '-3', '64', '-3'),
  ]);
  const text = help.stdout.replace(/\s+/g, ' ');
  assert.match(text, /\(experimental\)/);
  assert.match(text, /never breaks a block, fills at most 64 cells, all within 16 blocks/);
  assert.match(text, /floor W D, wall W H, pillar H, box W D H/);
  assert.match(text, /Buildable: cobblestone, cobbled_deepslate, .*mangrove_log\./);
  assert.match(text, /--at <coordinate\.\.\.>/);
  assert.equal(notBuildable.code, 1);
  assert.match(notBuildable.stderr, /Not buildable\. Use one of: cobblestone, /);
  assert.equal(noAt.code, 1);
  assert.match(noAt.stderr, /required option '--at <coordinate\.\.\.>' not specified/);
  assert.match(shortAt.stderr, /--at takes three integers: X Y Z\./);
  assert.match(dimensions.stderr, /A floor takes width, depth: floor W D, wall W H, pillar H, box W D H\./);
  assert.match(axis.stderr, /--axis applies only to a wall\./);
  assert.match(oversize.stderr, /That floor has 72 cells; a build fills at most 64\./);
  assert.match(both.stderr, /Give either a shape or --cells, not both\./);
  assert.match(bad.stderr, /The cells file must hold a JSON array of 1 to 64 integer/);
  for (const refused of [shortAt, dimensions, axis, oversize, both, bad]) assert.equal(refused.code, 1);
  // Negative coordinates reach the driver, which refuses before anything moves.
  assert.equal(missing.code, 1);
  assert.deepEqual(JSON.parse(missing.stderr), { error: 'Building needs 4 cobblestone; 0 held.' });
  assert.equal(harness.observe().mode, 'manual');

  driver.inventory.push({ slot: 1, name: 'minecraft:cobblestone', count: 6 });
  const built = await cli('build', 'minecraft:cobblestone', 'floor', '2', '2', '--at', '-3', '64', '-3');
  assert.equal(built.code, 0, built.stderr);
  const job = JSON.parse(built.stdout);
  assert.equal(job.status, 'completed');
  assert.equal(job.message, 'Simulated placing 4 cobblestone.');
  assert.equal(job.placed.length, 4);
  // The CLI polls the job, so it shows the first progress message but may skip the ones in between.
  assert.match(built.stderr, /Building 4 cobblestone\./);
  // --cells offsets are added to --at: a two-block column on the floor's corner.
  const column = await cli('build', 'cobblestone', '--cells', cellsFile, '--at', '-3', '64', '-3');
  assert.equal(column.code, 0, column.stderr);
  assert.deepEqual(JSON.parse(column.stdout).placed, [
    { x: -3, y: 65, z: -3 },
    { x: -3, y: 66, z: -3 },
  ]);
  const read = await cli('inspect-blocks', '--at', '-3', '64', '-3', '--cells', cellsFile);
  assert.equal(read.code, 0, read.stderr);
  assert.deepEqual(JSON.parse(read.stdout).blocks, [
    { x: -3, y: 65, z: -3, name: 'minecraft:cobblestone' },
    { x: -3, y: 66, z: -3, name: 'minecraft:cobblestone' },
  ]);
  const one = await cli('inspect-blocks', '--at', '-2', '64', '-2');
  assert.deepEqual(JSON.parse(one.stdout).blocks, [{ x: -2, y: 64, z: -2, name: 'minecraft:cobblestone' }]);
  assert.equal(held(driver.inventory, 'minecraft:cobblestone'), 0);
  assert.equal(harness.observe().mode, 'manual');
});

test('--verify-build is parsed, shown in a dry run, re-read at done, and decides the exit status', {
  timeout: 60_000,
}, async (t) => {
  const driver = demo(8);
  const { cli } = await demoBridge(t, driver);
  let decisions = [];
  const model = createServer((request, response) => {
    request.resume().on('end', () => {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ message: { content: JSON.stringify(decisions.shift()) } }));
    });
  });
  await new Promise((resolve) => model.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    model.closeAllConnections();
    await new Promise((resolve) => model.close(resolve));
  });
  const agent = (...args) =>
    cli('agent', 'Build a floor', '--model', 'mock', '--ollama', `http://127.0.0.1:${model.address().port}`, ...args);

  const [notBuildable, tooMany, dryRun] = await Promise.all([
    agent('--verify-build', 'sand:1'),
    agent('--verify-build', 'cobblestone:2305'),
    agent('--dry-run', '--verify-build', 'minecraft:cobblestone:4'),
  ]);
  for (const bad of [notBuildable, tooMany]) {
    assert.equal(bad.code, 1);
    assert.match(bad.stderr, /Use a buildable block and a count from 1 to 2304, for example cobblestone:16\./);
  }
  assert.equal(dryRun.code, 0, dryRun.stderr);
  const preview = JSON.parse(dryRun.stdout);
  assert.deepEqual(preview.criteria.build, { block: 'minecraft:cobblestone', count: 4 });
  assert.equal(preview.progress.checks.build.evidence, 'reported');

  // A claim without a build is sent back twice and then ends unmet with exit 2.
  decisions = Array.from({ length: 3 }, () => ({ type: 'done', reason: 'The floor is built.' }));
  const unmet = await agent('--verify-build', 'cobblestone:4');
  assert.equal(unmet.code, 2, unmet.stderr);
  const claimed = JSON.parse(unmet.stdout);
  assert.equal(claimed.status, 'criteria_unmet');
  assert.deepEqual(claimed.verification.checks.build, {
    block: 'minecraft:cobblestone',
    placed: 0,
    holding: 0,
    required: 4,
    evidence: 'inspected',
    met: false,
  });

  decisions = [
    { type: 'build', block: 'cobblestone', shape: 'floor', x: 2, y: 64, z: 0, width: 2, depth: 2 },
    { type: 'done', reason: 'Built a 2 by 2 floor.' },
  ];
  const met = await agent('--verify-build', 'cobblestone:4');
  assert.equal(met.code, 0, met.stderr);
  const result = JSON.parse(met.stdout);
  assert.equal(result.status, 'criteria_met');
  assert.deepEqual(result.actionCounts, { build: 1 });
  assert.deepEqual(result.verification.checks.build, {
    block: 'minecraft:cobblestone',
    placed: 4,
    holding: 4,
    required: 4,
    evidence: 'inspected',
    met: true,
  });
  // The read used the cells the job reported and did not move the player.
  assert.match(met.stderr, /Inspected 4 cells\./);
  assert.deepEqual(driver.player.position, { x: 0, y: 64, z: 0 });
});

test('MCP describes build and inspect_blocks, accepts them, and returns refusals', { timeout: 30_000 }, async (t) => {
  const driver = demo(4);
  const { discoveryPath } = await demoBridge(t, driver);
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [cliPath, '--bridge', discoveryPath, 'mcp'],
    stderr: 'pipe',
  });
  const client = new Client({ name: 'minecraft-test', version: '1.0.0' });
  t.after(() => client.close());
  await client.connect(transport);
  const tool = (await client.listTools()).tools.find(({ name }) => name === 'minecraft_action');
  assert.match(
    tool.description,
    /build \(experimental\) places held blocks of one allowlisted type \(cobblestone, .*mangrove_log\) into 1 to 64 empty cells within 16 blocks and never breaks a block/,
  );
  assert.match(
    tool.description,
    /floor \(width, depth\), wall \(width, height, axis x or z\), pillar \(height\), or box/,
  );
  assert.match(tool.description, /inspect_blocks reads what 1 to 64 listed cells hold without moving/);
  const actions = JSON.stringify(tool.inputSchema.properties.action);
  assert.ok(actions.includes('"build"') && actions.includes('"inspect_blocks"'), 'the action schema offers both');
  const call = async (action) => {
    const reply = await client.callTool({ name: 'minecraft_action', arguments: { action } });
    return { isError: reply.isError === true, ...JSON.parse(reply.content[0].text) };
  };
  await client.callTool({ name: 'minecraft_take_control', arguments: {} });
  const built = await call(floor);
  assert.equal(built.status, 'completed');
  assert.deepEqual(built.placed, FLOOR_CELLS);
  const read = await call({ type: 'inspect_blocks', cells: FLOOR_CELLS.slice(0, 1) });
  assert.deepEqual(read.blocks, [{ x: 2, y: 64, z: 0, name: 'minecraft:cobblestone' }]);
  assert.deepEqual(await call({ ...floor, z: 3 }), {
    isError: true,
    error: 'Building needs 4 cobblestone; 0 held.',
    placed: [],
  });
  await client.callTool({ name: 'minecraft_release', arguments: {} });
});
