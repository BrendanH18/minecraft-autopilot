#!/usr/bin/env node
import { Command, Option, InvalidArgumentError } from 'commander';
import { mkdtemp, rm } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { join } from 'node:path';
import { FabricAdapter } from './fabric-adapter.js';
import { bridgeFile, dataDirectory } from './config.js';
import { attachBridge, cleanupRuntime, assertBridgeNotRunning } from './runtime.js';
import { Harness } from './harness.js';
import { startBridge } from './bridge-server.js';
import { DemoDriver, demoScenarios } from './demo-driver.js';
import {
  parseCollectionCriterion,
  parseDepositCriterion,
  parseWithdrawCriterion,
  parseCraftCriterion,
  parseSmeltCriterion,
  parseBuildCriterion,
  parseInventoryCriterion,
  parseDestinationCriterion,
  parseMaxInventoryCriterion,
  parseTimeBudgetCriterion,
  parseTotalCriterion,
  parseWaypointCriterion,
  resolveWaypointCriterion,
} from './objective.js';
import { positionSchema, normalizeAction } from './protocol.js';
import { collectWithRecovery, recoveryOptions } from './collect-recovery.js';
import { CRAFTABLE_ITEMS, MAX_CRAFT_COUNT, previewCraft, RECIPES } from './recipes.js';
import { MAX_SMELT_COUNT, SMELTABLE_ITEMS, SMELTS } from './smelting.js';
import { BUILD_RANGE, BUILD_SHAPES, BUILDABLE_BLOCKS, MAX_BUILD_CELLS, isBuildable } from './building.js';
import {
  inventoryView,
  nearbyView,
  homeView,
  storageView,
  distanceTo,
  playerPosition,
  healthView,
  itemName,
} from './cli-views.js';
import {
  summaryView,
  jobView,
  findItemView,
  storageTotalsView,
  nearestView,
  directionView,
  foodView,
  freeSlotsView,
  snapshotView,
  parseSnapshot,
  compareView,
} from './cli-views.js';
import {
  watchSample,
  busyReasons,
  riskView,
  censusView,
  slotsView,
  homeTarget,
  parseRoutePoints,
  routeView,
  diffSnapshotsView,
} from './cli-views.js';
import {
  waypointFile,
  waypointName,
  dimensionId,
  readWaypoints,
  writeWaypoints,
  addWaypoint,
  removeWaypoint,
  findWaypoint,
  assertSameDimension,
} from './waypoints.js';
import { chmodSync, existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const program = new Command();
program
  .name('mc-agent')
  .description('Let a local agent play your Minecraft Java character.')
  .version('0.1.0', '-V, --cli-version')
  .option('--bridge <file>', 'bridge discovery file', bridgeFile)
  .option('--json', 'print machine-readable results');

const abortController = new AbortController();
let activeAdapter;
let activeBridge;
let activeMcp;
let shutdownTask;
function shutdown() {
  shutdownTask ??= Promise.resolve().then(async () => {
    abortController.abort(new Error('Stopped by user.'));
    const results = await Promise.allSettled([activeAdapter?.close(), activeBridge?.close(), activeMcp?.close()]);
    for (const result of results) {
      if (result.status === 'rejected') console.error(result.reason);
    }
  });
  return shutdownTask;
}

async function closeIfStopping(resource) {
  if (!abortController.signal.aborted) return;
  await resource.close();
  abortController.signal.throwIfAborted();
}
// Set once a command has nothing left to do after shutdown() closes its resources, so a signal ends the process.
let exitAfterShutdown = false;
function onSignal() {
  shutdown()
    .catch(console.error)
    .finally(() => {
      // Mineflayer 4.39's window waits (openContainer and friends) leave a 20-second timer armed after the window
      // opens. Without this, a stopped `server` bot stayed alive up to 20 s after it had left the game.
      if (exitAfterShutdown) process.exit();
    });
}
process.once('SIGINT', onSignal);
process.once('SIGTERM', onSignal);

function number(value) {
  const parsed = Number(value);
  if (value.trim() === '' || !Number.isFinite(parsed)) throw new InvalidArgumentError('Must be a finite number.');
  return parsed;
}
function positiveInteger(value) {
  const parsed = number(value);
  if (!Number.isInteger(parsed) || parsed < 1) throw new InvalidArgumentError('Must be a positive integer.');
  return parsed;
}
function positiveNumber(value) {
  const parsed = number(value);
  if (parsed <= 0) throw new InvalidArgumentError('Must be greater than zero.');
  return parsed;
}
function print(value) {
  console.log(JSON.stringify(value, null, 2));
}
function log(value) {
  if (!program.opts().json) console.error(value);
}
async function connect() {
  activeAdapter = await FabricAdapter.connect(program.opts().bridge);
  await closeIfStopping(activeAdapter);
  return activeAdapter;
}
async function perform(action) {
  const adapter = await connect();
  try {
    const result = await adapter.execute(action, {
      signal: abortController.signal,
      onProgress: (job) => log(job.message),
    });
    print(result);
  } finally {
    await adapter.close();
  }
}

program
  .command('observe')
  .alias('status')
  .description('Inspect the current player without taking control.')
  .action(async () => print(await (await connect()).observe()));
program
  .command('attach')
  .description('Remember the discovery file for a Minecraft profile; credentials stay in that profile.')
  .argument('<file>', 'path to the profile’s config/minecraft-agent/bridge.json')
  .action(async (path) => print(await attachBridge(path)));
program
  .command('clean')
  .description('Remove stopped-session files from the project; preserve sign-in tokens and worlds by default.')
  .option('--dry-run', 'list files without removing them')
  .option('--include-auth', 'also remove cached Microsoft sign-in tokens')
  .option('--include-homes', 'also remove saved home waypoints')
  .option('--caches', 'also remove this project’s downloaded tools and build caches')
  .action(async (options) => print(await cleanupRuntime(options)));
program
  .command('set-home')
  .description('Save your current position as home for this world and dimension.')
  .action(() => perform({ type: 'set_home' }));
program
  .command('home')
  .description('Walk to the saved home.')
  .action(() => perform({ type: 'home' }));
program
  .command('goto')
  .description('Navigate to a coordinate without placing or breaking blocks.')
  .argument('<x>', 'X coordinate', number)
  .argument('<y>', 'Y coordinate', number)
  .argument('<z>', 'Z coordinate', number)
  .option('--relative', 'treat X Y Z as offsets from the current position')
  .action(async (x, y, z, options) => {
    if (options.relative) {
      const adapter = await connect();
      let position;
      try {
        position = playerPosition(await adapter.observe());
      } finally {
        await adapter.close();
      }
      const target = { x: position.x + x, y: position.y + y, z: position.z + z };
      if (!positionSchema.safeParse(target).success)
        throw new Error(
          `Relative target ${target.x} ${target.y} ${target.z} is outside the world: Y must be -64 to 320 and X/Z within ±29,999,984.`,
        );
      ({ x, y, z } = target);
    }
    return perform({ type: 'goto', x, y, z });
  });
program
  .command('collect')
  .description('Collect additional logs, dirt, sand, or cobblestone (up to 64).')
  .argument('<block>', 'Minecraft block name')
  .argument('<count>', 'additional item count', positiveInteger)
  .option(
    '--store-when-full',
    'when the inventory fills, store every held stack of the item in the nearest chest or barrel within 16 blocks and continue (at most 3 trips)',
  )
  .option(
    '--replace-tool',
    'when the last pickaxe breaks, withdraw one from storage within 16 blocks or craft one, then continue (once)',
  )
  .option('--ensure-pickaxe', 'before collecting cobblestone, withdraw or craft a pickaxe if none is held')
  .action(async (block, count, options) => {
    const recovery = recoveryOptions(options);
    if (!recovery) return perform({ type: 'collect', block, count });
    const action = normalizeAction({ type: 'collect', block, count });
    const adapter = await connect();
    try {
      print(await collectWithRecovery(adapter, action, { ...recovery, signal: abortController.signal, log }));
    } finally {
      await adapter.close();
    }
  });
program
  .command('eat')
  .description('Eat supported food from inventory.')
  .option('--until <hunger>', 'repeat until hunger reaches 1–20, at most 10 meals', (value) => {
    const parsed = positiveInteger(value);
    if (parsed > 20) throw new InvalidArgumentError('Must be an integer from 1 to 20.');
    return parsed;
  })
  .action(async ({ until: target }) => {
    if (target === undefined) return perform({ type: 'eat' });
    const adapter = await connect();
    try {
      let { hunger } = healthView(await adapter.observe());
      if (!Number.isFinite(hunger)) throw new Error('Hunger is unavailable from this backend.');
      if (hunger >= target) return print({ status: 'already_satisfied', meals: 0, hunger, target });
      await adapter.acquire();
      let meals = 0;
      while (hunger < target) {
        if (meals === 10)
          throw new Error(`Hunger is ${hunger} after 10 meals, below the target of ${target}. Stopping.`);
        abortController.signal.throwIfAborted();
        const state = await adapter.observe();
        if (state.mode !== 'agent' || adapter.leaseError) throw new Error('Control returned to the player.');
        // Automatic eating can run between meals; let it finish and recount before asking for another.
        if (state.recovering || state.stopping) {
          await delay(500, undefined, { signal: abortController.signal });
          hunger = healthView(await adapter.observe()).hunger;
          continue;
        }
        log(`Meal ${meals + 1}: hunger ${hunger}/${target}`);
        try {
          await adapter.execute(
            { type: 'eat' },
            { signal: abortController.signal, onProgress: (job) => log(job.message) },
          );
        } catch (error) {
          if (abortController.signal.aborted || adapter.leaseError || (await adapter.observe()).mode !== 'agent')
            throw error;
          throw new Error(
            `Stopped after ${meals} meal(s) at hunger ${hunger}/${target}: ${error.message} Food may have run out; check inventory for supported food.`,
          );
        }
        meals++;
        const after = healthView(await adapter.observe()).hunger;
        if (!(after > hunger))
          throw new Error(
            `Hunger stayed at ${after} after eating; stopping after ${meals} meal(s) below the target of ${target}.`,
          );
        hunger = after;
      }
      print({ status: 'completed', meals, hunger, target });
    } finally {
      await adapter.close();
    }
  });
program
  .command('deposit')
  .description('Store an item in the nearest chest or barrel within 16 blocks.')
  .argument('<item>', 'Minecraft item name')
  .argument('[count]', 'items to store; all when omitted', positiveInteger)
  .action((item, count) => perform({ type: 'deposit', item, ...(count !== undefined && { count }) }));
program
  .command('withdraw')
  .description('Take an item from a chest or barrel within 16 blocks, preferring one last seen holding it.')
  .argument('<item>', 'Minecraft item name')
  .argument('[count]', 'items to take; all in that container when omitted', positiveInteger)
  .action((item, count) => perform({ type: 'withdraw', item, ...(count !== undefined && { count }) }));
program
  .command('craft')
  .description(
    `Craft at least <count> of an allowlisted item; tools, chests, and furnaces need a crafting table within 16 blocks. Craftable: ${CRAFTABLE_ITEMS.join(', ')}.`,
  )
  .argument('<item>', 'craftable item name', (value) => {
    const item = value.includes(':') ? value : `minecraft:${value}`;
    if (!RECIPES[item]) throw new InvalidArgumentError(`Not craftable. Use one of: ${CRAFTABLE_ITEMS.join(', ')}.`);
    return item;
  })
  .argument('<count>', `items wanted, 1 to ${MAX_CRAFT_COUNT}`, (value) => {
    const parsed = positiveInteger(value);
    if (parsed > MAX_CRAFT_COUNT) throw new InvalidArgumentError(`Must be an integer from 1 to ${MAX_CRAFT_COUNT}.`);
    return parsed;
  })
  .option('--dry-run', 'preview whole batches and missing ingredients from the current inventory')
  .action((item, count, options) => {
    if (!options.dryRun) return perform({ type: 'craft', item, count });
    return view((state) => {
      if (!state.connected || !state.player || !Array.isArray(state.inventory))
        throw new Error('A connected player with an inventory is required to preview crafting.');
      return previewCraft(item, count, state.inventory);
    });
  });
program
  .command('smelt')
  .description(
    `Smelt <count> of an allowlisted item and take it into the inventory (experimental). It takes about 10 s per item, uses a furnace within 16 blocks or places a held one, and burns coal, charcoal, planks, or logs from the inventory. Smeltable: ${SMELTABLE_ITEMS.join(', ')}.`,
  )
  .argument('<item>', 'smeltable item name', (value) => {
    const item = value.includes(':') ? value : `minecraft:${value}`;
    if (!SMELTS[item]) throw new InvalidArgumentError(`Not smeltable. Use one of: ${SMELTABLE_ITEMS.join(', ')}.`);
    return item;
  })
  .argument('<count>', `items wanted, 1 to ${MAX_SMELT_COUNT}`, (value) => {
    const parsed = positiveInteger(value);
    if (parsed > MAX_SMELT_COUNT) throw new InvalidArgumentError(`Must be an integer from 1 to ${MAX_SMELT_COUNT}.`);
    return parsed;
  })
  .action((item, count) => perform({ type: 'smelt', item, count }));
// Each shape's dimensions, in the order the build command takes them.
const SHAPE_DIMENSIONS = Object.freeze({
  floor: ['width', 'depth'],
  wall: ['width', 'height'],
  pillar: ['height'],
  box: ['width', 'depth', 'height'],
});
const DIMENSIONS_HELP = 'floor W D, wall W H, pillar H, box W D H';
/** The three integers given to --at. */
function parseCorner(values) {
  if (!Array.isArray(values) || values.length !== 3 || values.some((value) => !/^-?[0-9]+$/.test(value)))
    throw new Error('--at takes three integers: X Y Z.');
  const [x, y, z] = values.map(Number);
  return { x, y, z };
}
/** A --cells file: a JSON array of 1 to 64 integer { x, y, z } offsets, added to `origin`. */
function readCells(path, origin) {
  let offsets;
  try {
    if (statSync(path).size > 65_536) throw new Error('it is larger than 64 KiB');
    offsets = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new Error(`Cannot read the cells file ${path}: ${error.code || error.message}.`);
  }
  const cell = (offset) => ['x', 'y', 'z'].every((axis) => Number.isInteger(offset?.[axis]));
  if (!Array.isArray(offsets) || !offsets.length || offsets.length > MAX_BUILD_CELLS || !offsets.every(cell))
    throw new Error(
      `The cells file must hold a JSON array of 1 to ${MAX_BUILD_CELLS} integer {"x", "y", "z"} offsets.`,
    );
  return offsets.map((offset) => ({ x: origin.x + offset.x, y: origin.y + offset.y, z: origin.z + offset.z }));
}
/** Validates an action before connecting, with the protocol's own sentences rather than a schema dump. */
function checkedAction(action) {
  try {
    normalizeAction(action);
  } catch (error) {
    if (!Array.isArray(error.issues)) throw error;
    throw new Error(error.issues.map((issue) => issue.message).join(' '));
  }
  return action;
}
function buildAction(block, shape, dimensions, { at, axis, cells }) {
  const corner = parseCorner(at);
  if (cells !== undefined) {
    if (shape !== undefined || axis !== undefined) throw new Error('Give either a shape or --cells, not both.');
    return checkedAction({ type: 'build', block, cells: readCells(cells, corner) });
  }
  if (shape === undefined) throw new Error(`Give a shape and its dimensions (${DIMENSIONS_HELP}), or --cells <file>.`);
  const names = SHAPE_DIMENSIONS[shape];
  if (!names) throw new Error(`Use one of the shapes ${BUILD_SHAPES.join(', ')}.`);
  if (dimensions.length !== names.length)
    throw new Error(`A ${shape} takes ${names.length === 1 ? 'a height' : names.join(', ')}: ${DIMENSIONS_HELP}.`);
  if (axis !== undefined && shape !== 'wall') throw new Error('--axis applies only to a wall.');
  const sizes = names.map((name, index) => {
    const value = Number(dimensions[index]);
    if (!/^[0-9]+$/.test(dimensions[index]) || value < 1) throw new Error(`The ${name} must be a positive integer.`);
    return [name, value];
  });
  return checkedAction({ type: 'build', block, shape, ...corner, ...Object.fromEntries(sizes), ...(axis && { axis }) });
}
program
  .command('build')
  .description(
    `Place held blocks of one type into empty cells (experimental). It never breaks a block, fills at most ${MAX_BUILD_CELLS} cells, all within ${BUILD_RANGE} blocks, and places each against a solid block or a cell it already filled. A shape grows from the lowest corner given by --at toward +x, +y and +z: ${DIMENSIONS_HELP} (a box is four walls without floor or roof; --axis x or z sets a wall's direction). With --cells, a JSON file lists offsets from --at instead. Buildable: ${BUILDABLE_BLOCKS.join(', ')}.`,
  )
  .argument('<block>', 'buildable block name', (value) => {
    if (!/^(?:minecraft:)?[a-z0-9_]+$/.test(value) || !isBuildable(value))
      throw new InvalidArgumentError(`Not buildable. Use one of: ${BUILDABLE_BLOCKS.join(', ')}.`);
    return value;
  })
  .argument('[shape]', `one of ${BUILD_SHAPES.join(', ')}`)
  .argument('[dimensions...]', `shape dimensions: ${DIMENSIONS_HELP}`)
  .requiredOption('--at <coordinate...>', 'X Y Z: the lowest corner of the shape, or the origin of the --cells offsets')
  .option('--axis <axis>', 'the direction a wall runs: x (default) or z')
  .option(
    '--cells <file>',
    `JSON array of 1 to ${MAX_BUILD_CELLS} {"x", "y", "z"} offsets from --at, instead of a shape`,
  )
  .action((block, shape, dimensions, options) => perform(buildAction(block, shape, dimensions, options)));
program
  .command('inspect-blocks')
  .description(
    'Read what cells hold without moving (name is null where the world is not loaded). Reads the cell at --at, or the --cells offsets from it. Takes control like an action.',
  )
  .requiredOption('--at <coordinate...>', 'X Y Z: the cell, or the origin of the --cells offsets')
  .option('--cells <file>', `JSON array of 1 to ${MAX_BUILD_CELLS} {"x", "y", "z"} offsets from --at`)
  .action(({ at, cells }) => {
    const corner = parseCorner(at);
    return perform(
      checkedAction({ type: 'inspect_blocks', cells: cells === undefined ? [corner] : readCells(cells, corner) }),
    );
  });
async function view(select) {
  const adapter = await connect();
  try {
    print(select(await adapter.observe()));
  } finally {
    await adapter.close();
  }
}
program
  .command('inventory')
  .description('Show combined item counts and occupied inventory slots without taking control.')
  .option('--item <name>', 'only show this item', itemName)
  .action((options) => view((state) => inventoryView(state, options)));
program
  .command('blocks')
  .description('List observed loaded blocks nearest first; this is a partial observation.')
  .option('--name <name>', 'only show this block', itemName)
  .option('--radius <blocks>', 'maximum distance from the player', positiveNumber)
  .option('--limit <n>', 'maximum results', positiveInteger, 20)
  .action((options) => view((state) => nearbyView(state, 'blocks', options)));
program
  .command('threats')
  .description('List observed hostile entities nearest first; absence does not prove safety.')
  .option('--radius <blocks>', 'maximum distance from the player', positiveNumber)
  .option('--limit <n>', 'maximum results', positiveInteger, 20)
  .action((options) => view((state) => nearbyView(state, 'threats', options)));
program
  .command('home-info')
  .description('Show the saved home and its distance without taking control.')
  .action(() => view(homeView));
program
  .command('storage')
  .description('Show nearby storage and last observed contents without opening containers.')
  .option('--radius <blocks>', 'maximum distance from the player', positiveNumber)
  .option('--limit <n>', 'maximum results', positiveInteger, 20)
  .action((options) => view((state) => storageView(state, options)));
/** Exactly one of X Y Z or --home; null means measure to the saved home after observing. */
function coordinatesOrHome(x, y, z, options) {
  const given = [x, y, z].filter((value) => value !== undefined).length;
  if (options.home ? given : given !== 3) throw new Error('Pass either all three X Y Z coordinates or --home.');
  return options.home ? null : positionSchema.parse({ x, y, z });
}
program
  .command('distance')
  .description('Measure straight-line and horizontal distance to a coordinate or the saved home without moving.')
  .argument('[x]', 'X coordinate', number)
  .argument('[y]', 'Y coordinate', number)
  .argument('[z]', 'Z coordinate', number)
  .option('--home', 'measure to the saved home instead of a coordinate')
  .action((x, y, z, options) => {
    const target = coordinatesOrHome(x, y, z, options);
    return view((state) => distanceTo(state, target ?? homeTarget(state)));
  });
program
  .command('position')
  .description('Show current coordinates and dimension without taking control.')
  .action(() => view((state) => ({ position: playerPosition(state), dimension: state.player.dimension })));
program
  .command('health')
  .description('Show health, hunger, and survival status without taking control.')
  .action(() => view(healthView));
program
  .command('summary')
  .description('Show position, vitals, control, home distance, threats, and inventory totals without taking control.')
  .action(() => view(summaryView));
program
  .command('job')
  .description('Show control mode, stopping state, and the current job without taking control.')
  .action(() => view(jobView));
program
  .command('find-item')
  .description('Find an item in inventory and last observed storage without opening containers.')
  .argument('<item>', 'Minecraft item name', itemName)
  .action((item) => view((state) => findItemView(state, item)));
program
  .command('storage-totals')
  .description('Total last observed contents across known containers without opening them.')
  .option('--item <name>', 'only count this item', itemName)
  .action((options) => view((state) => storageTotalsView(state, options)));
program
  .command('nearest')
  .description('Show the nearest observed block of a type with distance and bearing.')
  .argument('<block>', 'Minecraft block name', itemName)
  .action((block) => view((state) => nearestView(state, block)));
program
  .command('direction')
  .description('Show compass bearing, yaw, pitch, and distance to a coordinate or the saved home without moving.')
  .argument('[x]', 'X coordinate', number)
  .argument('[y]', 'Y coordinate', number)
  .argument('[z]', 'Z coordinate', number)
  .option('--home', 'point to the saved home instead of a coordinate')
  .action((x, y, z, options) => {
    const target = coordinatesOrHome(x, y, z, options);
    return view((state) => directionView(state, target ?? homeTarget(state)));
  });
program
  .command('food')
  .description('List inventory food and the hunger it can restore without eating.')
  .action(() => view(foodView));
program
  .command('free-slots')
  .description('Count free main inventory slots and, optionally, room for an item.')
  .option('--item <name>', 'also estimate room for this item', itemName)
  .action((options) => view((state) => freeSlotsView(state, options)));
program
  .command('snapshot')
  .description('Save the current observation to a private local JSON file; no credentials or job details.')
  .argument('<file>', 'output JSON file')
  .option('--force', 'overwrite an existing file')
  .action((file, options) => {
    const path = resolve(file);
    if (!options.force && existsSync(path)) throw new Error(`${path} already exists; pass --force to overwrite it.`);
    return view((state) => {
      const snapshot = snapshotView(state);
      // Removing first means --force never writes through a symlink or keeps an existing file's permissions.
      if (options.force) rmSync(path, { force: true });
      writeFileSync(path, `${JSON.stringify(snapshot, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
      chmodSync(path, 0o600);
      return { file: path, savedAt: snapshot.savedAt };
    });
  });
program
  .command('compare')
  .description('Compare a saved snapshot with the current observation without taking control.')
  .argument('<file>', 'snapshot JSON file from the snapshot command')
  .action((file) => {
    let text;
    try {
      text = readFileSync(file, 'utf8');
    } catch (error) {
      throw new Error(`Cannot read snapshot ${file}: ${error.code || error.message}.`);
    }
    const snapshot = parseSnapshot(text);
    return view((state) => compareView(snapshot, state));
  });
const within = (min, max, integer) => (value) => {
  const parsed = number(value);
  if (parsed < min || parsed > max || (integer && !Number.isInteger(parsed)))
    throw new InvalidArgumentError(`Must be ${integer ? 'an integer' : 'a number'} from ${min} to ${max}.`);
  return parsed;
};
program
  .command('watch')
  .description('Print one compact JSON observation line per interval without taking control; Ctrl+C stops.')
  .option('--interval <seconds>', 'seconds between samples, 1 to 60', within(1, 60), 5)
  .option('--count <n>', 'stop after 1 to 10000 samples; default runs until Ctrl+C', within(1, 10_000, true))
  .action(async (options) => {
    const adapter = await connect();
    try {
      for (let sample = 0; options.count === undefined || sample < options.count; sample++) {
        if (sample) await delay(options.interval * 1000, undefined, { signal: abortController.signal });
        console.log(JSON.stringify(watchSample(await adapter.observe())));
      }
    } catch (error) {
      if (!abortController.signal.aborted) throw error;
    } finally {
      await adapter.close();
    }
  });
program
  .command('wait-idle')
  .description('Wait until no job is running or stopping, without taking control.')
  .option('--timeout <seconds>', 'give up after 1 to 3600 seconds', within(1, 3600), 60)
  .option('--manual', 'also wait until control has returned to the player')
  .action(async (options) => {
    const adapter = await connect();
    const started = Date.now(),
      deadline = started + options.timeout * 1000;
    try {
      while (true) {
        const state = await adapter.observe();
        const busy = busyReasons(state, options);
        if (!busy.length)
          return print({
            status: 'idle',
            waitedMs: Date.now() - started,
            mode: state.mode ?? null,
            job: jobView(state).job,
          });
        if (Date.now() >= deadline) throw new Error(`Still busy after ${options.timeout} s: ${busy.join('; ')}.`);
        await delay(Math.min(250, deadline - Date.now()), undefined, { signal: abortController.signal });
      }
    } finally {
      await adapter.close();
    }
  });
program
  .command('risk')
  .description('Rate observed danger low, medium, or high from health, hunger, food, and threats; a heuristic.')
  .action(() => view(riskView));
program
  .command('census')
  .description('Count observed blocks by name and threats by type; a partial observation.')
  .option('--radius <blocks>', 'maximum distance from the player', positiveNumber)
  .action((options) => view((state) => censusView(state, options)));
program
  .command('slots')
  .description('List occupied inventory slots with stack size and room without taking control.')
  .action(() => view(slotsView));
program
  .command('route')
  .description('Measure straight-line legs from the current position through 1–50 x,y,z points without moving.')
  .argument('<points...>', 'points as x,y,z; put -- before the first point if it starts with a minus sign')
  .action((points) => {
    const parsed = parseRoutePoints(points);
    return view((state) => routeView(state, parsed));
  });
function readSnapshotFile(file) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    throw new Error(`Cannot read snapshot ${file}: ${error.code || error.message}.`);
  }
  try {
    return parseSnapshot(text);
  } catch (error) {
    throw new Error(`${file}: ${error.message}`);
  }
}
program
  .command('diff-snapshots')
  .description('Compare two snapshot files offline without contacting the bridge.')
  .argument('<first>', 'earlier snapshot JSON file')
  .argument('<second>', 'later snapshot JSON file')
  .action((first, second) => print(diffSnapshotsView(readSnapshotFile(first), readSnapshotFile(second))));
const waypoint = program
  .command('waypoint')
  .description('Save, list, remove, and walk to named waypoints stored in the project data directory.');
waypoint
  .command('add')
  .description('Save a waypoint at the current position or at X Y Z.')
  .argument('<name>', 'lowercase name, up to 32 letters, digits, _ or -', waypointName)
  .argument('[x]', 'X coordinate', number)
  .argument('[y]', 'Y coordinate', number)
  .argument('[z]', 'Z coordinate', number)
  .option(
    '--dimension <id>',
    'dimension for X Y Z, for example minecraft:the_nether; defaults to the observed dimension',
    dimensionId,
  )
  .option('--force', 'replace an existing waypoint with the same name')
  .action(async (name, x, y, z, options) => {
    const given = [x, y, z].filter((value) => value !== undefined).length;
    if (given !== 0 && given !== 3)
      throw new Error('Pass all three X Y Z coordinates, or none to use the current position.');
    if (!given && options.dimension)
      throw new Error('--dimension applies only with X Y Z; the current position uses the observed dimension.');
    const existing = await readWaypoints();
    if (!options.force && existing.some((entry) => entry.name === name))
      throw new Error(`Waypoint ${name} already exists; pass --force to replace it.`);
    let dimension = options.dimension;
    if (!given || !dimension) {
      const adapter = await connect();
      let state;
      try {
        state = await adapter.observe();
      } finally {
        await adapter.close();
      }
      if (!given) ({ x, y, z } = playerPosition(state));
      dimension = state.player.dimension;
      if (typeof dimension !== 'string')
        throw new Error('The backend did not report a dimension; pass X Y Z with --dimension.');
    }
    const result = addWaypoint(await readWaypoints(), { name, x, y, z, dimension }, { force: options.force });
    await writeWaypoints(result.waypoints);
    print({ saved: result.waypoint, replaced: result.replaced, file: waypointFile });
  });
waypoint
  .command('list')
  .description('List saved waypoints by name; works without a bridge.')
  .option('--distance', 'also observe the player and add distances for waypoints in the same dimension')
  .action(async (options) => {
    let waypoints = await readWaypoints();
    if (options.distance) {
      const adapter = await connect();
      let state;
      try {
        state = await adapter.observe();
      } finally {
        await adapter.close();
      }
      waypoints = waypoints.map((entry) => ({
        ...entry,
        distance: entry.dimension === state.player?.dimension ? distanceTo(state, entry).distance : null,
      }));
    }
    print({ count: waypoints.length, waypoints, file: waypointFile });
  });
waypoint
  .command('remove')
  .description('Delete a saved waypoint.')
  .argument('<name>', 'waypoint name', waypointName)
  .action(async (name) => {
    const waypoints = removeWaypoint(await readWaypoints(), name);
    await writeWaypoints(waypoints);
    print({ removed: name, remaining: waypoints.length, file: waypointFile });
  });
waypoint
  .command('goto')
  .description('Walk to a saved waypoint like goto; refuses a waypoint in another dimension before taking control.')
  .argument('<name>', 'waypoint name', waypointName)
  .action(async (name) => {
    const target = findWaypoint(await readWaypoints(), name);
    const adapter = await connect();
    try {
      assertSameDimension(target, await adapter.observe());
      await adapter.acquire();
      // Recheck under control: a portal between the first check and acquisition must not redirect the walk.
      assertSameDimension(target, await adapter.observe());
      log(`Walking to waypoint ${target.name} at ${target.x} ${target.y} ${target.z} in ${target.dimension}.`);
      print(
        await adapter.execute(
          { type: 'goto', x: target.x, y: target.y, z: target.z },
          { signal: abortController.signal, onProgress: (job) => log(job.message) },
        ),
      );
    } finally {
      await adapter.close();
    }
  });
program
  .command('inspect-storage')
  .description('Open known storage to refresh observed contents; takes control.')
  .option(
    '--container <x,y,z>',
    'reopen only this previously opened container (repeatable, up to 16); default: every known container',
    (value, list = []) => {
      const parts = value.split(',');
      if (parts.length !== 3 || parts.some((part) => !/^\s*-?\d+\s*$/.test(part)))
        throw new InvalidArgumentError('Use integer block coordinates x,y,z, for example 3,64,-2.');
      const [x, y, z] = parts.map(Number);
      return [...list, { x, y, z }];
    },
  )
  .action((options) =>
    perform(normalizeAction({ type: 'inspect_storage', ...(options.container && { containers: options.container }) })),
  );
program
  .command('wait')
  .description('Stay under agent control for 1–3600 seconds with local survival behavior.')
  .argument('<seconds>', 'duration in seconds', positiveNumber)
  .action((seconds) => perform(normalizeAction({ type: 'wait', seconds })));
program
  .command('guard')
  .description('Stay under agent control with local eating and low-health retreat behavior.')
  .option('--seconds <n>', 'duration, between 1 and 3600 seconds', positiveInteger, 300)
  .action(async (options) => {
    if (options.seconds > 3600) throw new Error('Guard duration must be at most 3600 seconds.');
    const adapter = await connect();
    const until = Date.now() + options.seconds * 1000;
    try {
      await adapter.acquire();
      while (Date.now() < until) {
        abortController.signal.throwIfAborted();
        if ((await adapter.observe()).mode !== 'agent' || adapter.leaseError)
          throw new Error('Control returned to the player.');
        try {
          await adapter.execute(
            { type: 'wait', seconds: Math.max(1, Math.min(60, (until - Date.now()) / 1000)) },
            { signal: abortController.signal, onProgress: (job) => log(job.message) },
          );
        } catch (error) {
          if (abortController.signal.aborted || adapter.leaseError || (await adapter.observe()).mode !== 'agent')
            throw error;
          log(error.message);
          const state = await adapter.observe();
          if (state.player.health <= 8)
            throw new Error('Health remains low after survival response. Take control and check your shelter.');
        }
      }
      print({ status: 'completed', message: 'Guard duration finished.' });
    } finally {
      await adapter.close();
    }
  });
program
  .command('run')
  .description('Validate a JSON routine of 1–100 actions, then run it in order under one control session.')
  .argument('<file>', 'JSON file containing { "actions": [ ... ] } or an array of actions (at most 1 MiB)')
  .option('--dry-run', 'validate and print the plan without taking control')
  .option('--from-step <n>', 'start at this 1-based step after validating the whole routine', positiveInteger)
  .option(
    '--continue-on-error',
    'record failed actions in errors and continue; loss of control and cancellation still stop',
  )
  .option('--repeat <n>', 'run the selected steps 1 to 20 times under one control session', positiveInteger, 1)
  .option('--stop-below-health <n>', 'stop before a step or recovery action if health falls below N (1–19)', number)
  .option(
    '--store-when-full',
    'when the inventory fills, store all held stacks of the collected item nearby (up to 3 trips per collect step)',
  )
  .option('--replace-tool', 'withdraw or craft a pickaxe when the last one breaks (once per collect step)')
  .option('--ensure-pickaxe', 'before each cobblestone collection, withdraw or craft a pickaxe if none is held')
  .action(async (file, options) => {
    const { loadRoutine, runRoutine, MAX_ROUTINE_REPEAT } = await import('./routine.js');
    const actions = await loadRoutine(file);
    const recovery = recoveryOptions(options);
    if (options.fromStep > actions.length)
      throw new Error(`--from-step must be from 1 to ${actions.length}, the routine length.`);
    if (options.repeat > MAX_ROUTINE_REPEAT) throw new Error(`--repeat must be from 1 to ${MAX_ROUTINE_REPEAT}.`);
    if (options.stopBelowHealth !== undefined && !(options.stopBelowHealth >= 1 && options.stopBelowHealth <= 19))
      throw new Error('--stop-below-health must be from 1 to 19.');
    if (options.dryRun)
      return print({
        status: 'validated',
        total: actions.length,
        ...(options.fromStep !== undefined && { startStep: options.fromStep }),
        ...(options.repeat > 1 && { iterations: options.repeat }),
        ...(recovery && { recovery }),
        actions,
      });
    const adapter = await connect();
    try {
      const result = await runRoutine(adapter, actions, {
        signal: abortController.signal,
        log,
        fromStep: options.fromStep,
        continueOnError: !!options.continueOnError,
        repeat: options.repeat,
        stopBelowHealth: options.stopBelowHealth,
        recovery,
      });
      print(result);
      if (result.status !== 'completed') process.exitCode = 1;
    } finally {
      await adapter.close();
    }
  });
program
  .command('paths')
  .description('Show local data and discovery file locations without contacting the bridge or printing credentials.')
  .action(async () => {
    const { profileFile, resolveBridgePath } = await import('./config.js');
    const bridge = await resolveBridgePath(program.opts().bridge);
    const waypointsFile = waypointFile;
    print({
      dataDirectory,
      defaultBridgeFile: bridgeFile,
      profileFile,
      profileExists: existsSync(profileFile),
      bridgeFile: bridge,
      bridgeExists: existsSync(bridge),
      waypointsFile,
      waypointsExists: existsSync(waypointsFile),
    });
  });
program
  .command('stop')
  .description('Cancel all agent actions and return control, including another CLI session.')
  .action(async () => print(await (await connect()).emergencyStop()));

const numberIn = (min, max, integer) => (value) => {
  const parsed = number(value);
  if (parsed < min || parsed > max || (integer && !Number.isInteger(parsed)))
    throw new InvalidArgumentError(`Must be ${integer ? 'an integer' : 'a number'} from ${min} to ${max}.`);
  return parsed;
};
const ollamaOption = () =>
  new Option('--ollama <url>', 'local Ollama URL').env('MC_AGENT_OLLAMA').default('http://127.0.0.1:11434');
const repeatValue = (value, list) => [...list, value];
program
  .command('play')
  .description('Connect the local task helper to the Fabric F7 panel. Ctrl+C stops it.')
  .action(async () => {
    const { play } = await import('./play.js');
    const adapter = await connect();
    try {
      if (adapter.config.backend !== 'fabric')
        throw new Error('Open Minecraft with the Fabric mod and attach its bridge first.');
      log('Task helper ready. Open F7 in your world to review a chore. F8 returns control.');
      await play(adapter, { signal: abortController.signal, log });
    } catch (error) {
      if (!abortController.signal.aborted) throw error;
    } finally {
      await adapter.close();
    }
  });
function choreOptions(command) {
  return command
    .option('--run', 'execute the plan once and verify the result')
    .option('--approve <code>', 'approval code from the matching preview, required with --run')
    .option('--radius <blocks>', 'horizontal distance limit from home on each axis, 6 to 64', numberIn(6, 64, true), 24)
    .option('--plot <corners>', 'oak harvest area, x,y,z:x,y,z (both corners included)')
    .option(
      '--protect <corners>',
      'exclude edits and storage use, walking remains possible. Repeat up to eight times',
      repeatValue,
      [],
    )
    .option('--storage <x,y,z>', 'single chest or barrel for supplies, or the destination for logs')
    .option('--station <x,y,z>', 'existing furnace or crafting table')
    .option('--at <x,y,z>', 'north-west bottom corner of the shed')
    .option('--keep <item:count>', 'reserve materials already in inventory, repeat for more items', repeatValue, [])
    .option('--minutes <limit>', 'maximum chore time, up to 120 minutes', positiveNumber);
}

choreOptions(
  program
    .command('handoff')
    .description(
      'Transfer one dedicated-server session from Fabric to a bot and back. Omit the chore to verify the transfer alone.',
    )
    .argument('[goal]', 'optional player task to run before returning')
    .addOption(new Option('--account <identifier>', 'Microsoft account for the same profile').env('MC_AGENT_ACCOUNT'))
    .addOption(
      new Option('--auth <mode>', 'offline only on 127.0.0.1 for development')
        .choices(['microsoft', 'offline'])
        .default('microsoft'),
    ),
).action(async (goal, options) => {
  if (!goal && options.minutes !== undefined)
    throw new Error('--minutes limits a chore. Give a handoff goal or omit --minutes.');
  const { handoff } = await import('./handoff.js');
  const adapter = await connect();
  try {
    const result = await handoff(adapter, goal, options, { signal: abortController.signal });
    if (result.status === 'preview' && result.task) {
      const { planLines } = await import('./play.js');
      for (const line of planLines(result.task)) log(line);
    }
    print(result);
    if (result.status === 'stopped') process.exitCode = 1;
  } finally {
    await adapter.close();
  }
});

choreOptions(
  program
    .command('task')
    .description('Preview a bounded chore. Use --run to take control for this plan.')
    .argument(
      '<goal>',
      'Gather and store oak logs, replenish stone tools, make charcoal, build a storage shed or guard at home',
    ),
).action(async (goal, options) => {
  const { planTask, approvalCode } = await import('./task-plan.js');
  const adapter = await connect();
  try {
    const plan = planTask(goal, options, await adapter.observe());
    const code = approvalCode(plan);
    if (!options.run) {
      const { planLines } = await import('./play.js');
      for (const line of planLines(plan)) log(line);
      return print({ status: 'preview', plan, approvalCode: code, startWith: `--run --approve ${code}` });
    }
    if (options.approve !== code)
      throw new Error('Review a fresh preview and add --run --approve <code> with its approval code.');
    const { runTask } = await import('./tasks.js');
    const report = await runTask(adapter, goal, options, {
      signal: abortController.signal,
      progress: log,
      approved: plan,
    });
    print(report);
    if (report.status !== 'verified') process.exitCode = 1;
  } finally {
    await adapter.close();
  }
});
program
  .command('agent')
  .description('Run a bounded natural-language task using a local Ollama model.')
  .argument('[goal]', 'task for the agent; or use --goal-file')
  .addOption(new Option('--model <name>', 'installed Ollama model name').env('MC_AGENT_MODEL').makeOptionMandatory())
  .addOption(ollamaOption())
  .option('--steps <n>', 'maximum model decisions', positiveInteger, 30)
  .option('--minutes <n>', 'maximum runtime', positiveInteger, 15)
  .option(
    '--verify-collect <block:count>',
    'verify additional collected items, for example oak_log:8',
    parseCollectionCriterion,
  )
  .option(
    '--verify-deposit <item:count>',
    'verify additional items stored in nearby containers, for example oak_log:8',
    parseDepositCriterion,
  )
  .option(
    '--verify-withdraw <item:count>',
    'verify additional items held after taking them from storage, for example cobblestone:3',
    parseWithdrawCriterion,
  )
  .option(
    '--withdraw-limit <n>',
    'cap total attempted withdrawals of the --verify-withdraw item and forbid others',
    numberIn(1, 2304, true),
  )
  .option(
    '--verify-craft <item:count>',
    'verify additional crafted items held at completion, for example stone_pickaxe:1',
    parseCraftCriterion,
  )
  .option(
    '--verify-smelt <item:count>',
    'verify additional smelted items held at completion, for example charcoal:4',
    parseSmeltCriterion,
  )
  .option(
    '--verify-build <block:count>',
    "verify at least count cells this task's builds placed hold the block, read again at completion, for example cobblestone:16",
    parseBuildCriterion,
  )
  .option('--verify-home', 'verify return within two blocks of the home saved before the task')
  .option('--verify-health <n>', 'minimum final health, from 1 to 20', number)
  .option('--verify-hunger <n>', 'minimum final hunger, from 0 to 20', number)
  .option('--verify-at <x,y,z[,radius]>', 'verify a destination; radius defaults to 2', parseDestinationCriterion)
  .option('--verify-inventory <item:count>', 'verify total items held at completion', parseInventoryCriterion)
  .option('--verify-max-threats <n>', 'maximum observed threats at completion', number)
  .option('--verify-home-radius <n>', 'home verification radius from 0 to 64; requires --verify-home', number)
  .option('--model-timeout <seconds>', 'maximum seconds to wait for each model decision', positiveInteger, 120)
  .option('--no-thinking', 'ask thinking models to answer without reasoning first (much faster)')
  .option(
    '--verify-max-inventory <item:count>',
    'maximum items held at completion, 0 to 2304, for example oak_log:0',
    parseMaxInventoryCriterion,
  )
  .option(
    '--verify-max-distance <n>',
    'final position within 0 to 10000 blocks of the starting position',
    numberIn(0, 10_000),
  )
  .option(
    '--dry-run',
    'check settings and criteria against the current observation without taking control or contacting the model',
  )
  .option('--transcript <file>', 'append one JSON line per planner event to this file (created owner-only)')
  .option('--max-failures <n>', 'consecutive failed actions before stopping, 1 to 10', numberIn(1, 10, true), 3)
  .option('--context-tokens <n>', 'Ollama context window, 2048 to 131072', numberIn(2048, 131_072, true), 8192)
  .option('--history <n>', 'recent decisions sent to the model, 1 to 50', numberIn(1, 50, true), 12)
  .option(
    '--fence <blocks>',
    'refuse goto targets farther than 1 to 10000 blocks horizontally from the start',
    numberIn(1, 10_000),
  )
  .option('--allow-actions <list>', 'comma list of allowed planner actions; done is always allowed')
  .option('--plot <corners>', 'limit an oak delivery to the plot x,y,z:x,y,z and exact verified batches')
  .option(
    '--protect <corners>',
    'exclude an area from the marked delivery plot, repeat up to eight times',
    repeatValue,
    [],
  )
  .option('--storage <x,y,z>', 'the single destination for a bounded oak delivery with --plot')
  .option(
    '--replace-lost-logs <n>',
    'allow one extra batch only after exactly N logs go missing from that delivery',
    numberIn(1, 64, true),
  )
  .option(
    '--verify-min-free-slots <n>',
    'minimum free main inventory slots at completion, 0 to 36',
    numberIn(0, 36, true),
  )
  .option('--verify-max-health-loss <n>', 'final health at most 0 to 20 below the starting health', numberIn(0, 20))
  .option(
    '--verify-total <item:count>',
    'verify at least 1 to 100000 of an item across the inventory and opened storage, for example cobblestone:128',
    parseTotalCriterion,
  )
  .option(
    '--verify-waypoint <name[,radius]>',
    'verify the final position within radius (0 to 64, default 2) of a saved waypoint',
    parseWaypointCriterion,
  )
  .option(
    '--verify-within <seconds>',
    'verify the task finishes within 1 to 86400 seconds, and stop between actions once that time is spent',
    parseTimeBudgetCriterion,
  )
  .option(
    '--goal-file <file>',
    'read the goal from a regular text file (at most 16000 characters) instead of the argument',
  )
  .option('--stop-below-health <n>', 'stop between actions when health is below 1 to 19 (exit 2)', numberIn(1, 19))
  .option(
    '--retry-invalid <n>',
    'consecutive invalid model outputs to refuse and retry, 0 to 5',
    numberIn(0, 5, true),
    0,
  )
  .option('--temperature <t>', 'Ollama sampling temperature, 0 to 2', numberIn(0, 2), 0)
  .option('--seed <n>', 'Ollama sampling seed, 0 to 2147483647', numberIn(0, 2_147_483_647, true))
  .option('--show-prompt', 'with --dry-run, include the system prompt and first model message')
  .option(
    '--store-when-full',
    'planner collects store the collected item in nearby storage when the inventory fills and continue (at most 3 trips)',
  )
  .option(
    '--replace-tool',
    'planner collects withdraw or craft a replacement pickaxe when the last one breaks and continue (once)',
  )
  .option('--ensure-pickaxe', 'before each cobblestone collection, withdraw or craft a pickaxe if none is held')
  .action(async (goal, options) => {
    if (options.steps > 1000 || options.minutes > 1440 || options.modelTimeout > 3600)
      throw new Error('Limits must be <= 1000 steps, <= 1440 minutes, and a model timeout <= 3600 seconds.');
    if ((goal === undefined) === (options.goalFile === undefined))
      throw new Error('Give the goal either as an argument or with --goal-file, not both.');
    if (options.showPrompt && !options.dryRun) throw new Error('--show-prompt requires --dry-run.');
    const { runAgent, parseAllowedActions, readGoalFile } = await import('./agent.js');
    if (options.goalFile !== undefined) goal = await readGoalFile(options.goalFile);
    const allowActions = options.allowActions === undefined ? undefined : parseAllowedActions(options.allowActions);
    // Resolved once, before connecting, so the target cannot move during the task.
    const waypoint =
      options.verifyWaypoint === undefined
        ? undefined
        : resolveWaypointCriterion(options.verifyWaypoint, await readWaypoints());
    const adapter = await connect();
    try {
      const result = await runAgent(adapter, goal, {
        model: options.model,
        ollamaUrl: options.ollama,
        maxSteps: options.steps,
        minutes: options.minutes,
        modelTimeout: options.modelTimeout,
        think: options.thinking ? undefined : false,
        criteria: {
          collect: options.verifyCollect,
          deposit: options.verifyDeposit,
          withdraw: options.verifyWithdraw,
          craft: options.verifyCraft,
          smelt: options.verifySmelt,
          build: options.verifyBuild,
          returnHome: options.verifyHome,
          minHealth: options.verifyHealth,
          minHunger: options.verifyHunger,
          destination: options.verifyAt,
          inventory: options.verifyInventory,
          maxThreats: options.verifyMaxThreats,
          homeRadius: options.verifyHomeRadius,
          maxInventory: options.verifyMaxInventory,
          maxDistance: options.verifyMaxDistance,
          minFreeSlots: options.verifyMinFreeSlots,
          maxHealthLoss: options.verifyMaxHealthLoss,
          total: options.verifyTotal,
          waypoint,
          timeBudget: options.verifyWithin,
        },
        signal: abortController.signal,
        log,
        dryRun: !!options.dryRun,
        transcript: options.transcript,
        maxFailures: options.maxFailures,
        contextTokens: options.contextTokens,
        history: options.history,
        fence: options.fence,
        allowActions,
        plot: options.plot,
        protect: options.protect,
        storage: options.storage,
        replaceLostLogs: options.replaceLostLogs,
        withdrawLimit: options.withdrawLimit,
        stopBelowHealth: options.stopBelowHealth,
        retryInvalid: options.retryInvalid,
        temperature: options.temperature,
        seed: options.seed,
        showPrompt: !!options.showPrompt,
        storeWhenFull: !!options.storeWhenFull,
        replaceTool: !!options.replaceTool,
        ensurePickaxe: !!options.ensurePickaxe,
      });
      print(result);
      if (
        result.status === 'criteria_unmet' ||
        result.status === 'health_stop' ||
        result.status === 'time_budget' ||
        (result.status === 'step_limit' && result.verification)
      )
        process.exitCode = 2;
    } finally {
      await adapter.close();
    }
  });

program
  .command('models')
  .description('List locally installed Ollama models without connecting to Minecraft.')
  .addOption(ollamaOption())
  .action(async (options) => {
    const { listModels } = await import('./agent.js');
    const models = await listModels({ ollamaUrl: options.ollama, signal: abortController.signal });
    if (!models.length) log('No models are installed. Pull one with Ollama first, for example: ollama pull MODEL_NAME');
    print(models);
  });
program
  .command('transcript-summary')
  .description('Summarize a planner --transcript file offline, without connecting to Minecraft or Ollama.')
  .argument('<file>', 'JSON Lines transcript written by agent --transcript (at most 10 MiB)')
  .option('--run <n>', 'summarize this run (1 = first start event); default is the last run', positiveInteger)
  .action(async (file, options) => {
    const { readTranscript, summarizeTranscript } = await import('./transcript.js');
    print(summarizeTranscript(await readTranscript(file), { run: options.run }));
  });

program
  .command('mcp')
  .description('Expose Minecraft tools over MCP stdio for a local agent.')
  .action(async () => {
    const { serveMcp } = await import('./mcp.js');
    const adapter = await connect();
    process.stdin.once('end', () => shutdown().catch(console.error));
    activeMcp = await serveMcp(adapter);
    await closeIfStopping(activeMcp);
  });

program
  .command('demo')
  .description('Run a simulated player bridge; no Minecraft or model needed.')
  .option('--smoke', 'run a short end-to-end demonstration and exit')
  .addOption(
    new Option(
      '--scenario <name>',
      'starting state: default, hungry, hostile, stocked, full (all 36 inventory slots occupied), or workshop (all five player tasks)',
    )
      .choices(demoScenarios)
      .default('default'),
  )
  .action(async (options) => {
    let directory;
    if (options.smoke) {
      const { mkdir } = await import('node:fs/promises');
      await mkdir(join(dataDirectory, 'tmp'), { recursive: true });
      directory = await mkdtemp(join(dataDirectory, 'tmp', 'demo-'));
    }
    const path = directory ? join(directory, 'bridge.json') : program.opts().bridge;
    try {
      activeBridge = await startBridge(new Harness(new DemoDriver({ scenario: options.scenario })), {
        discoveryPath: path,
      });
      await closeIfStopping(activeBridge);
      log(`DEMO SIMULATION (${options.scenario} scenario) — no real Minecraft world is connected.`);
      if (!options.smoke) {
        log(
          `Bridge ready. In a second terminal: npm start -- observe\nDiscovery file: ${path}\nCtrl+C stops the demo.`,
        );
        return;
      }
      const adapter = (activeAdapter = await FabricAdapter.connect(path));
      await closeIfStopping(adapter);
      await adapter.execute({ type: 'set_home' });
      await adapter.execute({ type: 'goto', x: 5, y: 64, z: 5 });
      // A full inventory has no slot for new logs until something is stored.
      if (options.scenario === 'full') await adapter.execute({ type: 'deposit', item: 'sand' });
      await adapter.execute({ type: 'collect', block: 'oak_log', count: 8 });
      await adapter.execute({ type: 'deposit', item: 'oak_log', count: 8 });
      await adapter.execute({ type: 'eat' });
      await adapter.execute({ type: 'home' });
      await adapter.release();
      print({ demonstration: 'simulation', scenario: options.scenario, ...(await adapter.observe()) });
    } finally {
      if (directory) {
        await shutdown();
        await rm(directory, { recursive: true, force: true });
      }
    }
  });

program
  .command('server')
  .description('Connect a standalone bot to a Java server as your account; disconnect your game client first.')
  .requiredOption('--host <address>', 'Minecraft server hostname')
  .option('--port <n>', 'server port', positiveInteger, 25565)
  .requiredOption(
    '--account <identifier>',
    'Microsoft account identifier, or username for an offline development server',
  )
  .addOption(new Option('--auth <mode>', 'authentication mode').choices(['microsoft', 'offline']).default('microsoft'))
  .option('--version <version>', 'Minecraft server version', '1.21.1')
  .action(async (options) => {
    if (options.port > 65535) throw new Error('Port must be <= 65535.');
    await assertBridgeNotRunning(program.opts().bridge);
    const { MineflayerDriver } = await import('./mineflayer-driver.js');
    log(
      `Connecting to ${options.host}:${options.port}. Disconnect your Minecraft client before using the same account.`,
    );
    const driver = await MineflayerDriver.connect(options, { log, signal: abortController.signal });
    if (abortController.signal.aborted) {
      await driver.close();
      return;
    }
    try {
      activeBridge = await startBridge(new Harness(driver), { discoveryPath: program.opts().bridge });
    } catch (error) {
      await driver.close();
      throw error;
    }
    // From here on a signal closes the bridge, which closes the driver and disconnects; nothing else remains.
    exitAfterShutdown = true;
    await closeIfStopping(activeBridge);
    log(
      `Connected as ${driver.bot.username}. Bridge ready. Use commands from a second terminal. Ctrl+C disconnects the bot.`,
    );
  });

program
  .command('doctor')
  .description('Check local prerequisites without connecting to Minecraft.')
  .option('--ollama <url>', 'also check a local Ollama server, for example http://127.0.0.1:11434')
  .option('--strict', 'exit 1 unless ready is true (Node, JDK, bundle, bridge, and any requested Ollama)')
  .action(async (options) => {
    const { inspectPrerequisites } = await import('./doctor.js');
    const result = await inspectPrerequisites({ discoveryPath: program.opts().bridge, ollamaUrl: options.ollama });
    print(result);
    if (options.strict && !result.ready) process.exitCode = 1;
  });

function firstCommand(args) {
  for (let index = 0; index < args.length; index++) {
    const argument = args[index];
    if (argument === '--') return args[index + 1];
    if (argument === '--bridge') index++;
    else if (argument !== '--json' && !argument.startsWith('--bridge=')) return argument;
  }
}

// The offline tool groups, planners and studies live in a separate workspace package. The core never imports it
// statically, and every core command runs without it.
const PLANNER_PACKAGE = '@minecraft-autopilot/planners';
const PLANNERS_MISSING =
  'Offline planner and report commands (supplies, survey, nav, routine, study and others) are in the ' +
  `${PLANNER_PACKAGE} workspace package, which isn't installed. Run npm install in the repository root to add it.`;
async function loadPlanners() {
  try {
    return await import(PLANNER_PACKAGE);
  } catch (error) {
    // Only the package itself being absent is expected; a broken install still fails loudly.
    if (error?.code === 'ERR_MODULE_NOT_FOUND' && error.message.includes(`'${PLANNER_PACKAGE}'`)) return undefined;
    throw error;
  }
}

try {
  const commandName = firstCommand(process.argv.slice(2));
  const registered = () =>
    program.commands.some((command) => command.name() === commandName || command.aliases().includes(commandName));
  // Load each tier only when the command isn't in an earlier one. Root help and
  // unknown-command suggestions still get the full command tree.
  const skipOffline = registered() || ['acceptance', '-V', '--cli-version'].includes(commandName);
  const planners = skipOffline ? undefined : await loadPlanners();
  if (planners) await planners.registerToolGroups(program, { view, print });
  const fullHelp = !skipOffline && !registered();
  if (fullHelp && planners) await planners.registerPlanners(program, { print });
  if (fullHelp || commandName === 'acceptance') {
    const { registerAcceptanceTools } = await import('./acceptance-tools.js');
    registerAcceptanceTools(program, { print });
  }
  if (fullHelp && !planners) {
    // Root help and unknown commands say where the missing commands went.
    program.addHelpText('after', `\n${PLANNERS_MISSING}`);
    program.configureOutput({
      outputError: (text, write) =>
        write(text.startsWith('error: unknown command') ? `${text}${PLANNERS_MISSING}\n` : text),
    });
  }
  await program.parseAsync();
} catch (error) {
  console.error(program.opts().json ? JSON.stringify({ error: error.message }) : `Error: ${error.message}`);
  await shutdown();
  process.exitCode = 1;
}
