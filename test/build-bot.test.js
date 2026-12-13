import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import minecraftData from 'minecraft-data';
import { Vec3 } from 'vec3';
import { Harness } from '../src/harness.js';
import { MineflayerDriver } from '../src/mineflayer-driver.js';
import { normalizeAction } from '../src/protocol.js';

const registry = minecraftData('1.21.1');
const TAKEOVER = 'Player took control.';
const COBBLE = 'minecraft:cobblestone';
const FULL = [[0, 0, 0, 1, 1, 1]];
// Blocks without a full collision cube in this fixture.
const OPEN = new Set(['air', 'cave_air', 'void_air', 'water', 'short_grass']);

/**
 * A bot in a flat world: stone below y 64, air from 64 up, with `blocks` overriding cells by "x,y,z" (null for an
 * unloaded cell). The pathfinder walks to the nearest standing node its goal accepts (never when `walks` is false),
 * looking takes `lookMs`, and the server shows a placed block `placeMs` after the click unless `places(cell, n)` says no. `onPlace` sees each
 * click first. Every trip, equip and click is logged; a click sent after `signal` aborted is recorded in `log.late`.
 */
function buildFixture(
  t,
  {
    start = new Vec3(0.5, 64, 0.5),
    blocks = {},
    items = [[COBBLE, 16]],
    walks = true,
    places,
    placeMs = 3,
    lookMs = 0,
    signal,
    onPlace,
    onTrip,
  } = {},
) {
  const bot = new EventEmitter();
  const world = new Map(Object.entries(blocks));
  const slots = Array(36).fill(null);
  items.forEach(([name, count], index) => {
    slots[index] = { name: name.replace('minecraft:', ''), count };
  });
  const item = (stack, slot) => stack && { ...stack, slot, type: registry.itemsByName[stack.name].id };
  const log = { trips: [], movements: [], equipped: [], clicks: [], late: [] };
  const nameAt = ({ x, y, z }) => {
    const key = `${x},${y},${z}`;
    if (world.has(key)) return world.get(key);
    return y < 64 ? 'stone' : 'air';
  };
  const blockAt = (position) => {
    const name = nameAt(position);
    if (name === null) return null;
    const open = OPEN.has(name);
    return {
      name,
      type: registry.blocksByName[name].id,
      position: new Vec3(position.x, position.y, position.z),
      boundingBox: open ? 'empty' : 'block',
      shapes: open ? [] : FULL,
    };
  };
  const standable = (node) =>
    nameAt(node) === 'air' &&
    nameAt(node.offset(0, 1, 0)) === 'air' &&
    !OPEN.has(nameAt(node.offset(0, -1, 0)) ?? 'air');
  let movements = null;
  Object.assign(bot, {
    registry,
    entity: { position: start },
    entities: {},
    username: 'Test',
    player: { uuid: randomUUID() },
    game: { dimension: 'overworld' },
    health: 20,
    food: 20,
    heldItem: null,
    inventory: {
      items: () => slots.map((stack, index) => item(stack, 9 + index)).filter(Boolean),
      emptySlotCount: () => slots.filter((stack) => !stack).length,
    },
    pathfinder: {
      setMovements(value) {
        movements = value;
      },
      setGoal() {},
      goto: async (goal) => {
        log.trips.push({ x: goal.x, y: goal.y, z: goal.z });
        log.movements.push(movements);
        onTrip?.(goal);
        if (!walks) return;
        let best = null;
        for (let dx = -6; dx <= 6; dx++)
          for (let dz = -6; dz <= 6; dz++)
            for (let dy = -3; dy <= 1; dy++) {
              const node = new Vec3(goal.x + dx, goal.y + dy, goal.z + dz);
              if (!standable(node) || !goal.isEnd(node)) continue;
              const distance = node.offset(0.5, 0, 0.5).distanceTo(bot.entity.position);
              if (!best || distance < best.distance) best = { node, distance };
            }
        if (best) bot.entity.position = best.node.offset(0.5, 0, 0.5);
      },
    },
    findBlocks: () => [],
    blockAt,
    equip: async (stack) => {
      log.equipped.push(stack.name);
      bot.heldItem = item(slots[stack.slot - 9], stack.slot);
    },
    lookAt: async () => {
      await sleep(lookMs);
    },
    _genericPlace: async (reference, face, options) => {
      assert.equal(options.forceLook, 'ignore', 'the build looks first, so mineflayer must not look again');
      const cell = reference.position.plus(face);
      if (signal?.aborted) log.late.push(`click at ${cell} after the abort`);
      log.clicks.push({ against: reference.position.toString(), face: face.toString(), cell: cell.toString() });
      const n = log.clicks.length;
      // The server places what was in hand at the click.
      const name = bot.heldItem?.name;
      onPlace?.({ cell, n, world, slots });
      if (places && !places(cell, n)) return;
      await sleep(placeMs);
      const held = slots.findIndex((stack) => stack?.name === name);
      if (held < 0) return;
      world.set(`${cell.x},${cell.y},${cell.z}`, name);
      if (--slots[held].count === 0) slots[held] = null;
      if (bot.heldItem?.slot === held + 9) bot.heldItem = item(slots[held], held + 9);
    },
    dig: async () => assert.fail('a build never breaks a block'),
    consume: async () => {
      bot.food = 20;
    },
    clearControlStates() {},
    deactivateItem() {},
    stopDigging() {},
    quit: () => bot.emit('end', 'Closed'),
  });
  const driver = new MineflayerDriver(bot, { host: 'fixture', port: 25565 }, {}, 'unused');
  driver.buildConfirmMs = 40;
  driver.buildPollMs = 2;
  t.after(() => driver.close());
  const count = (name) =>
    slots
      .filter((stack) => stack?.name === name.replace('minecraft:', ''))
      .reduce((sum, stack) => sum + stack.count, 0);
  return { driver, bot, log, world, slots, count, nameAt };
}

const run = (driver, action, signal = new AbortController().signal, progress = []) =>
  driver.execute(normalizeAction(action), { signal, onProgress: (message) => progress.push(message) });
const build = (cells, block = 'cobblestone') => ({ type: 'build', block, cells });
const cell = (x, y, z) => ({ x, y, z });
const row = (...xs) => xs.map((x) => cell(x, 64, 0));

test('a build places every cell bottom-up against its support, reports progress and returns the placed cells', async (t) => {
  const { driver, log, world, count } = buildFixture(t);
  const wall = [cell(2, 65, 0), cell(3, 65, 0), cell(2, 64, 0), cell(3, 64, 0)];
  const progress = [];
  const result = await run(driver, build(wall), undefined, progress);
  assert.deepEqual(result, {
    message: 'Placed 4 cobblestone.',
    placed: [cell(2, 64, 0), cell(3, 64, 0), cell(2, 65, 0), cell(3, 65, 0)],
  });
  assert.deepEqual(progress, [
    'Building 4 cobblestone.',
    'Placed 1 of 4 cobblestone.',
    'Placed 2 of 4 cobblestone.',
    'Placed 3 of 4 cobblestone.',
    'Placed 4 of 4 cobblestone.',
  ]);
  // Each click is on the support's face toward the cell: the stone below, then the first layer.
  assert.deepEqual(log.clicks, [
    { against: '(2, 63, 0)', face: '(0, 1, 0)', cell: '(2, 64, 0)' },
    { against: '(3, 63, 0)', face: '(0, 1, 0)', cell: '(3, 64, 0)' },
    { against: '(2, 64, 0)', face: '(0, 1, 0)', cell: '(2, 65, 0)' },
    { against: '(3, 64, 0)', face: '(0, 1, 0)', cell: '(3, 65, 0)' },
  ]);
  assert.deepEqual(log.trips, [], 'every cell was in reach of the start');
  assert.deepEqual(log.equipped, ['cobblestone'], 'equipped once and kept in hand');
  for (const { x, y, z } of wall) assert.equal(world.get(`${x},${y},${z}`), 'cobblestone');
  assert.equal(count(COBBLE), 12);
  assert.equal(driver.operations.busy, false);
  assert.equal(driver.isBusy(), false);
});

test('a bridge is placed sideways from an existing block when nothing is below its cells', async (t) => {
  const planks = buildFixture(t, { blocks: { '1,66,0': 'stone' }, items: [['minecraft:oak_planks', 2]] });
  const done = await run(planks.driver, build([cell(3, 66, 0), cell(2, 66, 0)], 'oak_planks'));
  assert.equal(done.message, 'Placed 2 oak_planks.');
  assert.deepEqual(planks.log.clicks, [
    { against: '(1, 66, 0)', face: '(1, 0, 0)', cell: '(2, 66, 0)' },
    { against: '(2, 66, 0)', face: '(1, 0, 0)', cell: '(3, 66, 0)' },
  ]);
});

test('a build is refused before anything moves: count, range, loaded, empty and support', async (t) => {
  const refused = async (options, cells, message) => {
    const { driver, log, world, bot } = buildFixture(t, options);
    const before = [...world];
    const position = bot.entity.position;
    await assert.rejects(run(driver, build(cells)), (error) => {
      assert.equal(error.message, message);
      assert.deepEqual(error.placed, []);
      assert.equal(error.progress, undefined);
      return true;
    });
    assert.deepEqual([log.trips, log.equipped, log.clicks], [[], [], []]);
    assert.deepEqual([...world], before);
    assert.equal(bot.entity.position, position);
  };
  await refused({ items: [[COBBLE, 2]] }, row(2, 3, 4), 'Building needs 3 cobblestone; 2 held.');
  await refused({}, [cell(30, 64, 0)], 'The cell at 30 64 0 is more than 16 blocks away.');
  await refused({ blocks: { '3,64,0': null } }, row(2, 3), 'The cell at 3 64 0 is not loaded.');
  await refused(
    { blocks: { '3,64,0': 'dirt' } },
    row(2, 3),
    'The cell at 3 64 0 holds dirt; a build fills only empty cells.',
  );
  await refused(
    { blocks: { '3,64,0': 'water' } },
    row(2, 3),
    'The cell at 3 64 0 holds water; a build fills only empty cells.',
  );
  await refused({}, [cell(2, 70, 0)], 'Nothing to place the block at 2 70 0 against.');
  // Grass is not something a placement can click, and clicking a chest would open it.
  await refused(
    { blocks: { '2,64,0': 'short_grass' } },
    [cell(2, 65, 0)],
    'Nothing to place the block at 2 65 0 against.',
  );
  await refused({ blocks: { '2,63,0': 'chest' } }, [cell(2, 64, 0)], 'Nothing to place the block at 2 64 0 against.');
});

test('a distant cell is walked to with movements that never dig or place scaffolding', async (t) => {
  const { driver, bot, log } = buildFixture(t);
  const result = await run(driver, build(row(2, 9)));
  assert.equal(result.message, 'Placed 2 cobblestone.');
  assert.deepEqual(log.trips, [{ x: 9, y: 64, z: 0 }]);
  assert.ok(log.movements.every((movements) => movements === driver.movements));
  assert.equal(driver.movements.canDig, false);
  assert.deepEqual(driver.movements.scafoldingBlocks, []);
  assert.equal(driver.movements.allow1by1towers, false);
  // The walk stopped where the cell is within reach and clear of the player.
  const { x, y, z } = bot.entity.position;
  assert.ok(Math.hypot(x - 9.5, y + 1.62 - 64.5, z - 0.5) <= 4);
  assert.ok(Math.abs(x - 9.5) >= 1);
});

test('a cell the player stands in is stepped out of before the block is placed', async (t) => {
  const { driver, bot, log, world } = buildFixture(t, { start: new Vec3(2.5, 64, 0.5) });
  const result = await run(driver, build([cell(2, 64, 0), cell(2, 65, 0)]));
  assert.equal(result.message, 'Placed 2 cobblestone.');
  assert.equal(log.trips.length, 1, 'one step out, before the first click');
  assert.deepEqual(log.trips[0], { x: 2, y: 64, z: 0 });
  const { x, z } = bot.entity.position;
  assert.ok(x + 0.3 <= 2 || x - 0.3 >= 3 || z + 0.3 <= 0 || z - 0.3 >= 1, `clear of the cell at ${x} ${z}`);
  assert.equal(world.get('2,65,0'), 'cobblestone');
});

const midway = async (t, options, cells, message, placed) => {
  const fixture = buildFixture(t, options);
  const progress = [];
  await assert.rejects(run(fixture.driver, build(cells), undefined, progress), (error) => {
    assert.equal(error.message, message);
    assert.deepEqual(error.placed, placed);
    assert.equal(error.progress, undefined);
    return true;
  });
  assert.equal(fixture.driver.operations.busy, false);
  return { ...fixture, progress };
};
const LEFT2 = 'Placed 1 of 3 cobblestone. 2 cells left: 3 64 0, 4 64 0.';

test('a cell filled during the build, a vanished support or a block that never appears stops it with partial progress', async (t) => {
  const filled = await midway(
    t,
    { onPlace: ({ n, world }) => n === 1 && world.set('3,64,0', 'dirt') },
    row(2, 3, 4),
    `The cell at 3 64 0 filled with dirt during the build. ${LEFT2}`,
    [cell(2, 64, 0)],
  );
  assert.equal(filled.log.clicks.length, 1);
  assert.equal(filled.world.get('3,64,0'), 'dirt', 'never broken');
  assert.equal(filled.progress.at(-1), 'Placed 1 of 3 cobblestone.');

  const gone = await midway(
    t,
    { onPlace: ({ n, world }) => n === 1 && world.set('3,63,0', 'air') },
    row(2, 3, 4),
    `The block to place 3 64 0 against is gone. ${LEFT2}`,
    [cell(2, 64, 0)],
  );
  assert.equal(gone.log.clicks.length, 1);

  const missing = await midway(
    t,
    { places: (_cell, n) => n !== 2 },
    row(2, 3, 4),
    `The block at 3 64 0 did not appear. ${LEFT2}`,
    [cell(2, 64, 0)],
  );
  assert.equal(missing.log.clicks.length, 2, 'the cell is not clicked again');
  // A cell placed against one placed earlier needs that block still there.
  const removed = await midway(
    t,
    { onPlace: ({ n, world }) => n === 2 && world.set('2,64,0', 'air') },
    [cell(2, 64, 0), cell(3, 64, 0), cell(2, 65, 0)],
    'The block to place 2 65 0 against is gone. Placed 2 of 3 cobblestone. 1 cell left: 2 65 0.',
    [cell(2, 64, 0), cell(3, 64, 0)],
  );
  assert.equal(removed.log.clicks.length, 2);
});

test('running out of the block or failing to reach a cell stops the build with what it placed', async (t) => {
  const out = await midway(
    t,
    {
      onPlace: ({ n, slots }) => {
        if (n === 1) slots[1] = null;
      },
      items: [
        [COBBLE, 1],
        [COBBLE, 2],
      ],
    },
    row(2, 3, 4),
    `Ran out of cobblestone. ${LEFT2}`,
    [cell(2, 64, 0)],
  );
  assert.equal(out.log.clicks.length, 1);

  const far = await midway(
    t,
    { walks: false },
    row(2, 9, 10),
    'Could not reach the cell at 9 64 0. Placed 1 of 3 cobblestone. 2 cells left: 9 64 0, 10 64 0.',
    [cell(2, 64, 0)],
  );
  assert.equal(far.log.trips.length, 2, 'two attempts, then the cell is unreachable');
  assert.equal(far.log.clicks.length, 1);
  // A failure before any block is placed is only the reason.
  await midway(t, { walks: false }, row(9, 10), 'Could not reach the cell at 9 64 0.', []);
});

test('a takeover mid-build stops at once, never clicks again and reports progress and the placed cells', async (t) => {
  const controller = new AbortController();
  const fixture = buildFixture(t, { signal: controller.signal });
  const progress = [];
  await assert.rejects(
    run(fixture.driver, build(row(2, 3, 4)), controller.signal, {
      push: (message) => {
        progress.push(message);
        if (message === 'Placed 1 of 3 cobblestone.') controller.abort(new Error(TAKEOVER));
      },
    }),
    (error) => {
      assert.equal(error.message, TAKEOVER);
      assert.equal(error.progress, LEFT2);
      assert.deepEqual(error.placed, [cell(2, 64, 0)]);
      return true;
    },
  );
  await sleep(30);
  assert.deepEqual(fixture.log.late, []);
  assert.equal(fixture.log.clicks.length, 1);
  assert.equal(fixture.nameAt(cell(3, 64, 0)), 'air');
  assert.equal(fixture.driver.isBusy(), false);

  // An abort during a walk stops the walk and reports the same way.
  const walking = new AbortController();
  const trip = buildFixture(t, { signal: walking.signal, onTrip: () => walking.abort(new Error(TAKEOVER)) });
  await assert.rejects(run(trip.driver, build(row(2, 9)), walking.signal), (error) => {
    assert.equal(error.message, TAKEOVER);
    assert.equal(error.progress, 'Placed 1 of 2 cobblestone. 1 cell left: 9 64 0.');
    assert.deepEqual(error.placed, [cell(2, 64, 0)]);
    return true;
  });
  assert.equal(trip.log.clicks.length, 1);

  // A block already clicked when the abort lands is awaited and counted, because the server places it.
  const late = new AbortController();
  const inFlight = buildFixture(t, {
    signal: late.signal,
    onPlace: ({ n }) => n === 2 && late.abort(new Error(TAKEOVER)),
  });
  await assert.rejects(run(inFlight.driver, build(row(2, 3, 4)), late.signal), (error) => {
    assert.equal(error.progress, 'Placed 2 of 3 cobblestone. 1 cell left: 4 64 0.');
    assert.deepEqual(error.placed, [cell(2, 64, 0), cell(3, 64, 0)]);
    return true;
  });
  assert.equal(inFlight.nameAt(cell(3, 64, 0)), 'cobblestone');
  assert.deepEqual(inFlight.log.late, []);
  // An abort while looking at the next support sends no click: the packet goes only after the look and a check.
  const looking = new AbortController();
  const slowLook = buildFixture(t, { signal: looking.signal, lookMs: 20 });
  const aborted = run(slowLook.driver, build(row(2, 3)), looking.signal, {
    push: (message) =>
      message === 'Placed 1 of 2 cobblestone.' && setTimeout(() => looking.abort(new Error(TAKEOVER)), 5),
  });
  await assert.rejects(aborted, (error) => {
    assert.equal(error.progress, 'Placed 1 of 2 cobblestone. 1 cell left: 3 64 0.');
    return true;
  });
  await sleep(40);
  assert.deepEqual(slowLook.log.late, []);
  assert.equal(slowLook.log.clicks.length, 1);
  assert.equal(slowLook.nameAt(cell(3, 64, 0)), 'air');

  // An abort while the last block is being confirmed still ends the build as interrupted, with every cell counted.
  const last = new AbortController();
  const lastCell = buildFixture(t, {
    signal: last.signal,
    onPlace: ({ n }) => n === 2 && last.abort(new Error(TAKEOVER)),
  });
  await assert.rejects(run(lastCell.driver, build(row(2, 3)), last.signal), (error) => {
    assert.equal(error.message, TAKEOVER);
    assert.equal(error.progress, 'Placed 2 of 2 cobblestone.');
    assert.deepEqual(error.placed, [cell(2, 64, 0), cell(3, 64, 0)]);
    return true;
  });
});

test('the bridge appends a cancelled build progress to the reason and keeps the placed cells on the job', async (t) => {
  let harness;
  const { driver, log, nameAt } = buildFixture(t, {
    // The cancel lands while the first block is on its way: the server places it, so it counts.
    onPlace: ({ n }) => n === 1 && harness.cancel(),
  });
  harness = new Harness(driver);
  t.after(() => harness.close());
  const owner = randomUUID();
  harness.acquire(owner);
  harness.start(owner, build(row(2, 3, 4)));
  await harness.task;
  const { job, stopping, mode } = harness.observe();
  assert.equal(job.status, 'cancelled');
  assert.equal(job.message, `Cancelled by agent. ${LEFT2}`);
  assert.deepEqual(job.placed, [cell(2, 64, 0)]);
  assert.equal(stopping, false);
  assert.equal(mode, 'agent');
  assert.equal(log.clicks.length, 1);
  assert.equal(nameAt(cell(3, 64, 0)), 'air');
  // A completed build lists its cells too, and the same lease can act again straight away.
  harness.start(owner, build(row(3)));
  await harness.task;
  assert.equal(harness.observe().job.message, 'Placed 1 cobblestone.');
  assert.deepEqual(harness.observe().job.placed, [cell(3, 64, 0)]);
});

test('a build interrupted to eat says what it placed in the failure itself', async (t) => {
  // Slow placements, so the survival check (every 250 ms) finds the player hungry mid-build.
  const { driver, bot, log } = buildFixture(t, {
    items: [
      [COBBLE, 3],
      ['minecraft:bread', 1],
    ],
    placeMs: 150,
  });
  driver.buildConfirmMs = 1000;
  await assert.rejects(
    run(driver, build(row(2, 3, 4)), undefined, {
      push: (message) => {
        if (message === 'Placed 1 of 3 cobblestone.') bot.food = 10;
      },
    }),
    (error) => {
      assert.match(error.message, /^Interrupted to eat\. Food consumed; replan from fresh state\. Placed \d of 3/);
      assert.equal(error.progress, undefined);
      assert.ok(error.placed.length >= 1);
      assert.equal(error.placed.length, log.clicks.length);
      return true;
    },
  );
  assert.ok(log.equipped.includes('bread'));
});

test('inspect_blocks reads the listed cells without moving, with null for an unloaded one', async (t) => {
  const { driver, log } = buildFixture(t, { blocks: { '2,64,0': 'cobblestone', '4,64,0': null } });
  const result = await run(driver, { type: 'inspect_blocks', cells: [cell(2, 64, 0), cell(3, 64, 0), cell(4, 64, 0)] });
  assert.deepEqual(result, {
    message: 'Inspected 3 cells.',
    blocks: [
      { x: 2, y: 64, z: 0, name: 'minecraft:cobblestone' },
      { x: 3, y: 64, z: 0, name: 'minecraft:air' },
      { x: 4, y: 64, z: 0, name: null },
    ],
  });
  assert.deepEqual([log.trips, log.clicks], [[], []]);
});
