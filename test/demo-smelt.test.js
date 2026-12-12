import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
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
/** A demo player holding the listed [name, count] stacks beside its bread. */
function demo(stacks, options) {
  const driver = new DemoDriver(options);
  for (const [name, count] of stacks)
    driver.inventory.push({ slot: driver.inventory.length, name: `minecraft:${name}`, count });
  return driver;
}
const furnaceSlots = (driver) => driver.furnaces.map((furnace) => furnace.slots);

test('demo smelt places a held furnace, reports each item, and burns the fuel it planned', async () => {
  const driver = demo([
    ['oak_log', 8],
    ['furnace', 1],
  ]);
  const progress = [];
  const placed = await run(driver, { type: 'smelt', item: 'charcoal', count: 4 }, undefined, progress);
  // Four logs are the input; with no coal, charcoal or planks, three of the other logs burn (300 ticks each for 800).
  assert.equal(placed.message, 'Placed a furnace at 1 64 0. Simulated smelting 4 charcoal in the furnace at 1 64 0.');
  assert.deepEqual(progress, [
    'Placed a furnace at 1 64 0.',
    'Placed a furnace at 1 64 0. Smelting 4 charcoal in the furnace at 1 64 0.',
    ...[1, 2, 3, 4].map((taken) => `Placed a furnace at 1 64 0. Smelted ${taken} of 4 charcoal.`),
  ]);
  const state = driver.observe();
  assert.equal(held(state.inventory, 'minecraft:charcoal'), 4);
  assert.equal(held(state.inventory, 'minecraft:oak_log'), 1);
  assert.equal(held(state.inventory, 'minecraft:furnace'), 0);
  assert.deepEqual(
    state.blocks.filter((block) => block.name === 'minecraft:furnace'),
    [{ name: 'minecraft:furnace', x: 1, y: 64, z: 0 }],
  );
  assert.deepEqual(furnaceSlots(driver), [{ input: null, fuel: null, output: null }]);

  // The emptied furnace is used again without a prefix. One charcoal covers the smelt, so it burns instead of a log.
  const reused = await run(driver, { type: 'smelt', item: 'charcoal', count: 1 });
  assert.equal(reused.message, 'Simulated smelting 1 charcoal in the furnace at 1 64 0.');
  assert.equal(held(driver.inventory, 'minecraft:charcoal'), 4);
  assert.equal(held(driver.inventory, 'minecraft:oak_log'), 0);
  assert.equal(driver.furnaces.length, 1);
});

test('demo smelt refuses in the shared order before anything moves', async () => {
  const refused = async (driver, action, message) => {
    const before = structuredClone(driver.inventory);
    await assert.rejects(run(driver, { type: 'smelt', ...action }), { message });
    assert.deepEqual(driver.inventory, before);
    assert.deepEqual(driver.furnaces, []);
  };
  await refused(new DemoDriver(), { item: 'stone', count: 3 }, 'Missing input for 3 stone: 3 more cobblestone.');
  // A held furnace does not change the order: the input and fuel are checked first.
  await refused(
    demo([
      ['cobblestone', 3],
      ['furnace', 1],
    ]),
    { item: 'stone', count: 3 },
    'Missing fuel for 3 stone: need 1 coal or charcoal, or 2 planks or logs of one type beyond the input.',
  );
  // Every main slot is taken and neither the sand nor the coal stack empties, so the glass has no slot.
  const full = new DemoDriver({ scenario: 'full' });
  full.inventory.find((stack) => stack.name === 'minecraft:dirt').name = 'minecraft:coal';
  await refused(full, { item: 'glass', count: 2 }, 'Inventory full; smelted 0 of 2 glass.');
  await refused(
    demo([
      ['cobblestone', 3],
      ['coal', 1],
    ]),
    { item: 'stone', count: 3 },
    'Smelting stone needs a furnace; none is within 16 blocks and none is held.',
  );
});

test('a furnace beyond 16 blocks is not used, and a new one avoids the crafting table', async () => {
  const driver = demo([
    ['cobblestone', 4],
    ['coal', 2],
    ['furnace', 2],
    ['oak_planks', 4],
    ['stick', 2],
    ['crafting_table', 1],
  ]);
  // One plank wastes less burn time than one coal, so the first smelt burns a plank.
  await run(driver, { type: 'smelt', item: 'stone', count: 1 });
  assert.equal(held(driver.inventory, 'minecraft:oak_planks'), 3);
  driver.player.position = { x: 40, y: 64, z: 0 };
  await run(driver, { type: 'craft', item: 'wooden_pickaxe', count: 1 });
  assert.deepEqual(driver.craftingTable, { x: 41, y: 64, z: 0 });
  const far = await run(driver, { type: 'smelt', item: 'stone', count: 1 });
  assert.equal(far.message, 'Placed a furnace at 39 64 0. Simulated smelting 1 stone in the furnace at 39 64 0.');
  driver.player.position = { x: 80, y: 64, z: 0 };
  await assert.rejects(run(driver, { type: 'smelt', item: 'stone', count: 1 }), /needs a furnace; none is within 16/);
  assert.equal(held(driver.inventory, 'minecraft:stone'), 2);
  assert.equal(held(driver.inventory, 'minecraft:coal'), 1);
  assert.equal(driver.furnaces.length, 2);
});

test('an aborted demo smelt reports what it did and leaves the rest in the furnace, which is then in use', async () => {
  const driver = demo([
    ['cobblestone', 16],
    ['coal', 2],
    ['furnace', 1],
  ]);
  const controller = new AbortController();
  const reason = new Error('Cancelled by agent.');
  const smelting = driver.execute(normalizeAction({ type: 'smelt', item: 'stone', count: 16 }), {
    signal: controller.signal,
    onProgress: (message) => {
      if (message.endsWith('Smelted 3 of 16 stone.')) controller.abort(reason);
    },
  });
  await assert.rejects(smelting, (error) => {
    assert.equal(error, reason);
    assert.equal(
      error.progress,
      'Placed a furnace at 1 64 0. Smelted 3 of 16 stone. The furnace at 1 64 0 still holds the other 13, smelted or not, and any unburned fuel.',
    );
    return true;
  });
  // Three stones came out; thirteen cobblestone and the coal not yet lit stay in the furnace.
  assert.equal(held(driver.inventory, 'minecraft:stone'), 3);
  assert.equal(held(driver.inventory, 'minecraft:cobblestone'), 0);
  assert.equal(held(driver.inventory, 'minecraft:coal'), 0);
  assert.deepEqual(furnaceSlots(driver), [
    {
      input: { name: 'minecraft:cobblestone', count: 13 },
      fuel: { name: 'minecraft:coal', count: 1 },
      output: null,
    },
  ]);
  driver.inventory.push(
    { slot: 10, name: 'minecraft:cobblestone', count: 1 },
    { slot: 11, name: 'minecraft:coal', count: 1 },
  );
  const before = structuredClone(driver.inventory);
  await assert.rejects(run(driver, { type: 'smelt', item: 'stone', count: 1 }), {
    message: 'The furnace at 1 64 0 is in use (13 cobblestone, 1 coal). Empty it first.',
  });
  assert.deepEqual(driver.inventory, before);
  // An abort that lands before the job starts has done nothing and carries no progress.
  const idle = demo([
    ['cobblestone', 1],
    ['coal', 1],
    ['furnace', 1],
  ]);
  const early = new Error('Emergency stop requested.');
  await assert.rejects(run(idle, { type: 'smelt', item: 'stone', count: 1 }, AbortSignal.abort(early)), (error) => {
    assert.equal(error, early);
    assert.equal(error.progress, undefined);
    return true;
  });
  assert.deepEqual(idle.furnaces, []);
});

test('routines validate smelt steps like any other action', () => {
  assert.deepEqual(parseRoutine('[{"type":"smelt","item":"charcoal","count":16}]'), [
    { type: 'smelt', item: 'minecraft:charcoal', count: 16 },
  ]);
  assert.throws(
    () => parseRoutine('[{"type":"eat"},{"type":"smelt","item":"diamond","count":1}]'),
    /step 2 \(index 1\) is invalid: item: Not a supported smelting output\./,
  );
  assert.throws(() => parseRoutine('[{"type":"smelt","item":"charcoal","count":17}]'), /step 1 .*count:/);
  assert.throws(() => parseRoutine('[{"type":"smelt","item":"charcoal"}]'), /step 1 .*count:/);
});

const cliPath = join(projectRoot, 'src/cli.js');
async function demoBridge(t, driver) {
  const directory = await testDirectory(t, 'smelt-');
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

test('the smelt command validates its arguments and smelts through the demo bridge', { timeout: 60_000 }, async (t) => {
  const driver = new DemoDriver();
  const { directory, harness, cli } = await demoBridge(t, driver);
  const [help, notSmeltable, tooMany, missing] = await Promise.all([
    cli('smelt', '--help'),
    cli('smelt', 'diamond', '1'),
    cli('smelt', 'charcoal', '17'),
    cli('--json', 'smelt', 'stone', '2'),
  ]);
  const text = help.stdout.replace(/\s+/g, ' ');
  assert.match(text, /\(experimental\)/);
  assert.match(text, /about 10 s per item, uses a furnace within 16 blocks or places a held one/);
  assert.match(text, /burns coal, charcoal, planks, or logs from the inventory/);
  assert.match(text, /Smeltable: charcoal, stone, smooth_stone, glass, iron_ingot, cooked_beef, .*baked_potato\./);
  assert.doesNotMatch(text, /--dry-run/);
  assert.equal(notSmeltable.code, 1);
  assert.match(notSmeltable.stderr, /Not smeltable\. Use one of: charcoal, /);
  assert.equal(tooMany.code, 1);
  assert.match(tooMany.stderr, /Must be an integer from 1 to 16\./);
  assert.equal(missing.code, 1);
  assert.deepEqual(JSON.parse(missing.stderr), { error: 'Missing input for 2 stone: 2 more cobblestone.' });
  assert.equal(harness.observe().mode, 'manual');

  // Gather, craft a table and a furnace, and smelt, as one routine under one lease.
  const routine = join(directory, 'routine.json');
  await writeFile(
    routine,
    JSON.stringify([
      { type: 'collect', block: 'oak_log', count: 10 },
      { type: 'collect', block: 'cobblestone', count: 8 },
      { type: 'craft', item: 'oak_planks', count: 4 },
      { type: 'craft', item: 'crafting_table', count: 1 },
      { type: 'craft', item: 'furnace', count: 1 },
      { type: 'smelt', item: 'charcoal', count: 2 },
    ]),
  );
  const ran = await cli('run', routine);
  assert.equal(ran.code, 0, ran.stderr);
  const result = JSON.parse(ran.stdout);
  assert.equal(result.status, 'completed');
  assert.equal(result.results[5].type, 'smelt');
  // The crafting table took the block to the east, so the furnace went west.
  assert.equal(
    result.results[5].message,
    'Placed a furnace at -1 64 0. Simulated smelting 2 charcoal in the furnace at -1 64 0.',
  );
  assert.match(ran.stderr, /Step 6\/6: smelt/);
  assert.equal(held(driver.inventory, 'minecraft:charcoal'), 2);
  // Ten logs: one became planks, two were smelted and two burned.
  assert.equal(held(driver.inventory, 'minecraft:oak_log'), 5);

  // The command itself reuses that furnace. Two spare logs waste less burn time than one charcoal, so logs burn again.
  const again = await cli('smelt', 'minecraft:charcoal', '2');
  assert.equal(again.code, 0, again.stderr);
  const job = JSON.parse(again.stdout);
  assert.equal(job.status, 'completed');
  assert.equal(job.message, 'Simulated smelting 2 charcoal in the furnace at -1 64 0.');
  assert.equal(held(driver.inventory, 'minecraft:charcoal'), 4);
  assert.equal(held(driver.inventory, 'minecraft:oak_log'), 1);
  assert.equal(harness.observe().mode, 'manual');
});

test('--verify-smelt is parsed, shown in a dry run, and decides the planner exit status', {
  timeout: 60_000,
}, async (t) => {
  const driver = demo([
    ['oak_log', 5],
    ['furnace', 1],
    ['charcoal', 1],
  ]);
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
    cli('agent', 'Smelt charcoal', '--model', 'mock', '--ollama', `http://127.0.0.1:${model.address().port}`, ...args);

  const [notSmeltable, tooMany, shared, dryRun] = await Promise.all([
    agent('--verify-smelt', 'oak_planks:1'),
    agent('--verify-smelt', 'charcoal:17'),
    agent('--dry-run', '--verify-smelt', 'charcoal:2', '--verify-withdraw', 'charcoal:2'),
    agent('--dry-run', '--verify-smelt', 'minecraft:charcoal:2', '--verify-deposit', 'charcoal:2'),
  ]);
  for (const bad of [notSmeltable, tooMany]) {
    assert.equal(bad.code, 1);
    assert.match(bad.stderr, /Use a smeltable item and a count from 1 to 16, for example charcoal:4\./);
    assert.match(bad.stderr, /Smeltable: charcoal, stone, .*baked_potato\./);
  }
  assert.equal(shared.code, 1);
  assert.match(shared.stderr, /The withdraw and smelt criteria both count held minecraft:charcoal/);
  assert.equal(dryRun.code, 0, dryRun.stderr);
  const preview = JSON.parse(dryRun.stdout);
  assert.equal(preview.status, 'dry_run');
  assert.deepEqual(preview.criteria.smelt, { item: 'minecraft:charcoal', count: 2, initialCount: 1 });
  assert.deepEqual(preview.progress.checks.smelt, {
    item: 'minecraft:charcoal',
    initialCount: 1,
    currentCount: 1,
    requiredAdditional: 2,
    storedAdditional: 0,
    met: false,
  });

  // A false claim is sent back twice and then ends unmet with exit 2.
  decisions = Array.from({ length: 3 }, () => ({ type: 'done', reason: 'The charcoal is ready.' }));
  const unmet = await agent('--verify-smelt', 'charcoal:3');
  assert.equal(unmet.code, 2, unmet.stderr);
  assert.equal(JSON.parse(unmet.stdout).status, 'criteria_unmet');
  assert.equal(held(driver.inventory, 'minecraft:charcoal'), 1);

  // Four logs go in and one is spare, so the held charcoal is the fuel: smelting four leaves four held, a gain of
  // three. The check reads that from the inventory, not from the model's reason.
  decisions = [
    { type: 'done', reason: 'Already smelted.' },
    { type: 'smelt', item: 'charcoal', count: 4 },
    { type: 'done', reason: 'Smelted four charcoal.' },
  ];
  const met = await agent('--verify-smelt', 'charcoal:3');
  assert.equal(met.code, 0, met.stderr);
  const result = JSON.parse(met.stdout);
  assert.equal(result.status, 'criteria_met');
  assert.equal(result.steps, 3);
  assert.deepEqual(result.actionCounts, { smelt: 1 });
  assert.deepEqual(result.verification.checks.smelt, {
    item: 'minecraft:charcoal',
    initialCount: 1,
    currentCount: 4,
    requiredAdditional: 3,
    met: true,
  });

  // One more would need a fourth gain; the same task now ends unmet at its step limit.
  decisions = [{ type: 'wait', seconds: 1 }];
  const limit = await agent('--verify-smelt', 'charcoal:1', '--steps', '1');
  assert.equal(limit.code, 2, limit.stderr);
  assert.equal(JSON.parse(limit.stdout).status, 'step_limit');
});

test('MCP describes smelt, accepts it as an action, and returns its refusals', { timeout: 30_000 }, async (t) => {
  const driver = demo([
    ['cobblestone', 2],
    ['coal', 1],
    ['furnace', 1],
  ]);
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
    /smelt \(experimental\) makes count \(1 to 16\) of one allowlisted output \(charcoal, stone, .*baked_potato\)/,
  );
  assert.match(tool.description, /a furnace within 16 blocks, placing a held one if none is there/);
  assert.match(tool.description, /must be emptied by hand before smelting there again/);
  const actions = tool.inputSchema.properties.action;
  assert.ok(JSON.stringify(actions.anyOf ?? actions.oneOf).includes('"smelt"'), 'the action schema offers smelt');
  const call = async (action) => {
    const reply = await client.callTool({ name: 'minecraft_action', arguments: { action } });
    return { isError: reply.isError === true, ...JSON.parse(reply.content[0].text) };
  };
  await client.callTool({ name: 'minecraft_take_control', arguments: {} });
  const smelted = await call({ type: 'smelt', item: 'stone', count: 2 });
  assert.equal(smelted.status, 'completed');
  assert.equal(smelted.message, 'Placed a furnace at 1 64 0. Simulated smelting 2 stone in the furnace at 1 64 0.');
  assert.deepEqual(await call({ type: 'smelt', item: 'smooth_stone', count: 2 }), {
    isError: true,
    error:
      'Missing fuel for 2 smooth_stone: need 1 coal or charcoal, or 2 planks or logs of one type beyond the input.',
  });
  await client.callTool({ name: 'minecraft_release', arguments: {} });
  assert.equal(held(driver.inventory, 'minecraft:stone'), 2);
});
