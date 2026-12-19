import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { setImmediate } from 'node:timers/promises';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import minecraftData from 'minecraft-data';
import { Vec3 } from 'vec3';
import windowLoader from 'prismarine-windows';
import itemLoader from 'prismarine-item';
import { MineflayerDriver } from '../src/mineflayer-driver.js';
import { Harness } from '../src/harness.js';
import { createObjective } from '../src/objective.js';
import { StuckError } from '../src/stuck-watch.js';

function homeBot(x) {
  const bot = new EventEmitter();
  Object.assign(bot, {
    registry: minecraftData('1.21.1'),
    entity: { position: new Vec3(x, 64, 0) },
    player: { uuid: randomUUID() },
    game: { dimension: 'overworld' },
    pathfinder: { setMovements() {} },
  });
  return bot;
}

test('set_home keeps homes another session saved after this one connected', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'mineflayer-homes-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, 'server-homes.json');
  // Both sessions read the (empty) file when they connected, before either saved a home.
  const first = new MineflayerDriver(homeBot(1), { host: 'fixture', port: 25565 }, {}, file);
  const second = new MineflayerDriver(homeBot(2), { host: 'fixture', port: 25565 }, {}, file);
  await first.perform({ type: 'set_home' }, {});
  await second.perform({ type: 'set_home' }, {});
  const saved = JSON.parse(await readFile(file, 'utf8'));
  assert.deepEqual(saved[first.identity()], { x: 1, y: 64, z: 0 });
  assert.deepEqual(saved[second.identity()], { x: 2, y: 64, z: 0 });
  assert.deepEqual(second.homes, saved);
});

test('a set_home cancelled while reading the homes file writes nothing', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'mineflayer-homes-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, 'server-homes.json');
  await writeFile(file, '{}');
  const driver = new MineflayerDriver(homeBot(1), { host: 'fixture', port: 25565 }, {}, file);
  const controller = new AbortController();
  const saving = driver.perform({ type: 'set_home' }, { signal: controller.signal });
  controller.abort(new Error('Dimension changed.'));
  await assert.rejects(saving, /Dimension changed/);
  assert.equal(await readFile(file, 'utf8'), '{}');
});

test('set_home refuses to overwrite an unreadable homes file', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'mineflayer-homes-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, 'server-homes.json');
  const driver = new MineflayerDriver(homeBot(1), { host: 'fixture', port: 25565 }, {}, file);
  for (const contents of ['{"a":', '[]']) {
    await writeFile(file, contents);
    await assert.rejects(driver.perform({ type: 'set_home' }, {}), /Cannot save the home: .*fix or remove it/);
    assert.equal(await readFile(file, 'utf8'), contents);
  }
});

test('handoff during food equip prevents consumption and waits for the late inventory reply', async (t) => {
  const bot = new EventEmitter();
  let equipped;
  const started = new Promise((resolve) => {
    equipped = resolve;
  });
  let finishEquip;
  const inventoryReply = new Promise((resolve) => {
    finishEquip = resolve;
  });
  let consumed = 0;
  Object.assign(bot, {
    registry: minecraftData('1.21.1'),
    entity: { position: new Vec3(0, 64, 0) },
    entities: {},
    username: 'Test',
    player: { uuid: randomUUID() },
    game: { dimension: 'overworld' },
    health: 20,
    food: 10,
    inventory: { items: () => [{ name: 'bread', count: 4, slot: 36 }] },
    pathfinder: { setMovements() {}, setGoal() {} },
    findBlocks: () => [],
    clearControlStates() {},
    deactivateItem() {},
    stopDigging() {},
    equip: () => {
      equipped();
      return inventoryReply;
    },
    consume: async () => {
      consumed++;
    },
    quit: () => bot.emit('end', 'Closed'),
  });
  const driver = new MineflayerDriver(bot, { host: 'fixture', port: 25565 }, {}, 'unused');
  const harness = new Harness(driver);
  t.after(async () => {
    finishEquip();
    await harness.close();
  });
  const owner = randomUUID();
  harness.acquire(owner);
  harness.start(owner, { type: 'eat' });
  await started;
  harness.release('Player took control.');
  await harness.task;
  assert.equal(driver.operations.busy, true);
  assert.equal(harness.observe().stopping, true);
  assert.throws(() => harness.acquire(randomUUID()), /still stopping/);
  finishEquip();
  await setImmediate();
  assert.equal(consumed, 0);
  assert.equal(driver.isBusy(), false);
  assert.equal(harness.observe().stopping, false);
  harness.acquire(randomUUID());
});

test('a hungry bot with low health eats instead of repeatedly retreating', async (t) => {
  const bot = new EventEmitter();
  let consumed = 0;
  let goals = 0;
  let stopPath;
  Object.assign(bot, {
    registry: minecraftData('1.21.1'),
    entity: { position: new Vec3(0, 64, 0) },
    entities: {},
    username: 'Test',
    player: { uuid: randomUUID() },
    game: { dimension: 'overworld' },
    health: 7,
    food: 5,
    inventory: { items: () => [{ name: 'bread', count: 4, slot: 36 }] },
    // Like mineflayer-pathfinder, clearing the goal rejects the pending goto.
    pathfinder: {
      setMovements() {},
      setGoal(goal) {
        if (goal === null) stopPath?.(new Error('Goal changed'));
      },
      goto: () => {
        goals++;
        return new Promise((_, reject) => {
          stopPath = reject;
        });
      },
    },
    findBlocks: () => [],
    clearControlStates() {},
    deactivateItem() {},
    stopDigging() {},
    equip: async () => {},
    consume: async () => {
      consumed++;
      bot.food = 10;
    },
    quit: () => bot.emit('end', 'Closed'),
  });
  const driver = new MineflayerDriver(bot, { host: 'fixture', port: 25565 }, {}, 'unused');
  driver.homes[driver.identity()] = { x: 5, y: 64, z: 5 };
  const harness = new Harness(driver);
  t.after(() => harness.close());
  const owner = randomUUID();
  harness.acquire(owner);
  harness.start(owner, { type: 'goto', x: 20, y: 64, z: 20 });
  await harness.task;
  assert.equal(harness.job.status, 'failed');
  assert.match(harness.job.message, /Interrupted to eat/);
  assert.equal(consumed, 1);
  assert.equal(goals, 1, 'no retreat should start before eating');
});

/** A hungry, wounded bot whose food Mineflayer gives up on, as with food that takes longer than its consume timeout. */
function uneatableFoodBot() {
  const bot = new EventEmitter();
  const calls = { consumed: 0, goals: 0, deactivated: 0 };
  let stopPath;
  Object.assign(bot, {
    registry: minecraftData('1.21.1'),
    entity: { position: new Vec3(0, 64, 0) },
    entities: {},
    username: 'Test',
    player: { uuid: randomUUID() },
    game: { dimension: 'overworld' },
    health: 7,
    food: 10,
    inventory: { items: () => [{ name: 'bread', count: 8, slot: 36 }] },
    // Like mineflayer-pathfinder, clearing the goal rejects the pending goto.
    pathfinder: {
      setMovements() {},
      setGoal(goal) {
        if (goal === null) stopPath?.(new Error('Goal changed'));
      },
      goto: () => {
        calls.goals++;
        return new Promise((_, reject) => {
          stopPath = reject;
        });
      },
    },
    findBlocks: () => [],
    clearControlStates() {},
    deactivateItem() {
      calls.deactivated++;
    },
    stopDigging() {},
    equip: async () => {},
    consume: async () => {
      calls.consumed++;
      throw new Error('Promise timed out.');
    },
    quit: () => bot.emit('end', 'Closed'),
  });
  return { bot, calls };
}

test('failed food use backs off automatic eating, so a wounded bot retreats instead of retrying food', async (t) => {
  const { bot, calls } = uneatableFoodBot();
  const driver = new MineflayerDriver(bot, { host: 'fixture', port: 25565 }, {}, 'unused');
  driver.homes[driver.identity()] = { x: 5, y: 64, z: 5 };
  const harness = new Harness(driver);
  t.after(() => harness.close());
  harness.acquire(randomUUID());
  const deadline = Date.now() + 3000;
  while (calls.goals === 0 && Date.now() < deadline) await delay(50);
  assert.equal(calls.consumed, 1, 'one failed attempt, then the 10 s backoff');
  assert.equal(calls.goals, 1, 'the retreat starts during the backoff');
  assert.equal(driver.survival, 'Low health: retreating home');
  assert.ok(driver.eatingRetryAt > Date.now() + 8000);
});

test('explicit eat that the server never completes fails as "Eating timed out." and starts the backoff', async (t) => {
  const { bot, calls } = uneatableFoodBot();
  bot.health = 20;
  const driver = new MineflayerDriver(bot, { host: 'fixture', port: 25565 }, {}, 'unused');
  const harness = new Harness(driver);
  t.after(() => harness.close());
  const owner = randomUUID();
  harness.acquire(owner);
  harness.start(owner, { type: 'eat' });
  await harness.task;
  assert.equal(harness.job.status, 'failed');
  assert.equal(harness.job.message, 'Eating timed out.');
  assert.equal(driver.survival, 'Could not eat.');
  await delay(600);
  assert.equal(calls.consumed, 1, 'automatic eating waits out the backoff');
  assert.equal(driver.wantsToEat(), false);
  // A later successful eat clears the failure and the backoff.
  bot.consume = async () => {};
  harness.start(owner, { type: 'eat' });
  await harness.task;
  assert.equal(harness.job.status, 'completed');
  assert.equal(driver.survival, 'Ready');
  assert.equal(driver.eatingRetryAt, 0);
});

test('automatic eating that times out with no job running releases the item in use', async (t) => {
  const { bot, calls } = uneatableFoodBot();
  bot.health = 20;
  const driver = new MineflayerDriver(bot, { host: 'fixture', port: 25565 }, {}, 'unused');
  const harness = new Harness(driver);
  t.after(() => harness.close());
  harness.acquire(randomUUID());
  const deadline = Date.now() + 3000;
  while (driver.survival !== 'Could not eat.' && Date.now() < deadline) await delay(50);
  assert.equal(driver.survival, 'Could not eat.');
  assert.equal(calls.consumed, 1);
  // One release before equipping, and one after Mineflayer gave up, so the server cannot finish the use later.
  assert.equal(calls.deactivated, 2);
});

test('cancelling an action during reflex eating does not leave the bridge reporting Eating', async (t) => {
  const { bot, calls } = uneatableFoodBot();
  bot.health = 20;
  bot.consume = () => {
    calls.consumed++;
    return new Promise(() => {});
  };
  const driver = new MineflayerDriver(bot, { host: 'fixture', port: 25565 }, {}, 'unused');
  const harness = new Harness(driver);
  t.after(() => harness.close());
  const owner = randomUUID();
  harness.acquire(owner);
  harness.start(owner, { type: 'wait', seconds: 30 });
  const deadline = Date.now() + 3000;
  while (calls.consumed === 0 && Date.now() < deadline) await delay(50);
  assert.equal(driver.survival, 'Eating');
  harness.cancel();
  await harness.task;
  assert.equal(harness.job.status, 'cancelled');
  await delay(50);
  assert.notEqual(driver.survival, 'Eating');
});

test('collection walks back to its start, digging out of a pit only as a fallback, then restores non-destructive movement', async (t) => {
  const bot = new EventEmitter();
  const sand = minecraftData('1.21.1').blocksByName.sand;
  const position = new Vec3(3, 63, 0);
  let sandCount = 0;
  let mined = false;
  const trips = [];
  let movements;
  Object.assign(bot, {
    registry: minecraftData('1.21.1'),
    entity: { position: new Vec3(0, 64, 0) },
    entities: {},
    username: 'Test',
    player: { uuid: randomUUID() },
    game: { dimension: 'overworld' },
    health: 20,
    food: 20,
    inventory: { items: () => (sandCount ? [{ name: 'sand', count: sandCount, slot: 36 }] : []) },
    pathfinder: {
      setMovements(value) {
        movements = value;
      },
      setGoal() {},
      bestHarvestTool: () => null,
      goto: async (goal) => {
        trips.push({ x: goal.x, y: goal.y, z: goal.z, canDig: movements.canDig });
        // The miner ends in a pit: walking back to the start fails without digging.
        if (goal.y === 64 && !movements.canDig) throw new Error('No path to the goal!');
        bot.entity.position = new Vec3(goal.x, goal.y, goal.z);
      },
    },
    findBlocks: () => (mined ? [] : [position]),
    blockAt: () => ({ type: sand.id, name: 'sand' }),
    canDigBlock: () => true,
    dig: async () => {
      mined = true;
      sandCount += 1;
    },
    clearControlStates() {},
    deactivateItem() {},
    stopDigging() {},
    quit: () => bot.emit('end', 'Closed'),
  });
  const driver = new MineflayerDriver(bot, { host: 'fixture', port: 25565 }, {}, 'unused');
  t.after(() => driver.close());
  const result = await driver.execute(
    { type: 'collect', block: 'minecraft:sand', count: 1 },
    { signal: new AbortController().signal, onProgress() {} },
  );
  assert.equal(result.message, 'Collected requested items and returned to the starting point.');
  assert.deepEqual(trips.slice(-2), [
    { x: 0, y: 64, z: 0, canDig: false },
    { x: 0, y: 64, z: 0, canDig: true },
  ]);
  assert.ok(
    trips.slice(0, -1).every((trip) => trip.canDig === false),
    'only the fallback return may dig',
  );
  bot.inventory.items = () =>
    ['dirt', 'cobblestone'].map((name) => ({ type: bot.registry.itemsByName[name].id, count: 2 }));
  for (const path of [driver.movements, driver.collectMovements]) assert.equal(path.countScaffoldingItems(), 0);
  assert.equal(movements, driver.movements);
});

// `held` starts a partial stack of the material; `filler` full stone stacks occupy other main slots.
function collectionFixture(
  t,
  {
    cannotReturn = false,
    cancelOnDig = false,
    material = 'sand',
    withPickaxe = false,
    breakPickaxe = false,
    held = 0,
    filler = 0,
  } = {},
) {
  const bot = new EventEmitter();
  const registry = minecraftData('1.21.1');
  const position = new Vec3(3, 63, 0);
  const controller = new AbortController();
  let collected = 0;
  let movements;
  let toolBroken = false;
  const pickaxe = { name: 'stone_pickaxe', type: registry.itemsByName.stone_pickaxe.id, count: 1, slot: 37 };
  const trips = [];
  const digs = [];
  const stone = Array.from({ length: filler }, (_, index) => ({ name: 'stone', count: 64, slot: 9 + index }));
  Object.assign(bot, {
    registry,
    entity: { position: new Vec3(0, 64, 0) },
    entities: {},
    username: 'Test',
    player: { uuid: randomUUID() },
    game: { dimension: 'overworld' },
    health: 20,
    food: 20,
    inventory: {
      items: () => [
        ...(held + collected ? [{ name: material, count: held + collected, slot: 36 }] : []),
        ...(withPickaxe && !toolBroken ? [pickaxe] : []),
        ...stone,
      ],
    },
    pathfinder: {
      setMovements(value) {
        movements = value;
      },
      setGoal() {},
      bestHarvestTool: () => (withPickaxe && !toolBroken ? pickaxe : null),
      goto: async (goal) => {
        trips.push({ y: goal.y, canDig: movements.canDig });
        if (goal.y === 64 && (cannotReturn || !movements.canDig)) throw new Error('No path home');
        bot.entity.position = new Vec3(goal.x, goal.y, goal.z);
      },
    },
    findBlocks: () => (collected ? [] : [position]),
    lookAt: async () => {},
    blockAt: () => ({ type: registry.blocksByName[material].id, name: material }),
    canDigBlock: () => true,
    dig: async () => {
      digs.push(bot.entity.position.clone());
      collected++;
      if (breakPickaxe) toolBroken = true;
      if (cancelOnDig) controller.abort(new Error('Player took control.'));
    },
    equip: async () => {},
    clearControlStates() {},
    deactivateItem() {},
    stopDigging() {},
    quit: () => bot.emit('end', 'Closed'),
  });
  const driver = new MineflayerDriver(bot, { host: 'fixture', port: 25565 }, {}, 'unused');
  t.after(() => driver.close());
  return { driver, bot, controller, trips, digs, movements: () => movements };
}

test('partial collection returns from the pit but still reports the unmet quota', async (t) => {
  const { driver, bot, controller, trips, movements } = collectionFixture(t);
  await assert.rejects(
    driver.execute(
      { type: 'collect', block: 'minecraft:sand', count: 2 },
      {
        signal: controller.signal,
        onProgress() {},
      },
    ),
    /No reachable.*Inventory: 1\/2.*Returned to the starting point/,
  );
  assert.deepEqual(bot.entity.position, new Vec3(0, 64, 0));
  assert.deepEqual(trips.slice(-2), [
    { y: 64, canDig: false },
    { y: 64, canDig: true },
  ]);
  assert.equal(movements(), driver.movements);
});

test('a met collection quota with an unreachable return trip is a failed job', async (t) => {
  const { driver, trips, movements } = collectionFixture(t, { cannotReturn: true });
  const harness = new Harness(driver);
  t.after(() => harness.close());
  const owner = randomUUID();
  harness.acquire(owner);
  harness.start(owner, { type: 'collect', block: 'sand', count: 1 });
  await harness.task;
  assert.equal(harness.job.status, 'failed');
  assert.match(harness.job.message, /Collected requested items.*1\/1.*could not return/);
  assert.deepEqual(trips.slice(-2), [
    { y: 64, canDig: false },
    { y: 64, canDig: true },
  ]);
  assert.equal(movements(), driver.movements);
});

test('handoff during collection never starts a recovery trip', async (t) => {
  const { driver, controller, trips } = collectionFixture(t, { cancelOnDig: true });
  await assert.rejects(
    driver.execute(
      { type: 'collect', block: 'sand', count: 2 },
      {
        signal: controller.signal,
        onProgress() {},
      },
    ),
    /Player took control/,
  );
  assert.ok(trips.every((trip) => trip.y !== 64));
  assert.equal(driver.activeAction, false);
});

test('cancellation during a return trip prevents the digging fallback', async (t) => {
  const { driver, controller, bot } = collectionFixture(t);
  bot.entity.position = new Vec3(3, 63, 0);
  let trips = 0;
  bot.pathfinder.goto = async () => {
    trips++;
    controller.abort(new Error('Player took control.'));
    throw controller.signal.reason;
  };
  await assert.rejects(driver.returnFromCollection(new Vec3(0, 64, 0), controller.signal), /Player took control/);
  assert.equal(trips, 1);
});

test('navigation that stops short of an unreachable goal is a failed job', async (t) => {
  const { driver, bot } = collectionFixture(t);
  // Like mineflayer-pathfinder, goto resolves once no further path segment is found, here after walking 3 blocks.
  bot.pathfinder.goto = async () => {
    bot.entity.position = new Vec3(3, 64, 0);
  };
  const harness = new Harness(driver);
  t.after(() => harness.close());
  const owner = randomUUID();
  harness.acquire(owner);
  harness.start(owner, { type: 'goto', x: 7.5, y: 77, z: 0 });
  await harness.task;
  assert.equal(harness.job.status, 'failed');
  assert.match(harness.job.message, /Could not reach 7 77 0; stopped 13\.8 blocks away/);
  bot.entity.position = new Vec3(0, 64, 0);
  bot.pathfinder.goto = async () => {
    bot.entity.position = new Vec3(7.5, 77, 0.5);
  };
  harness.start(owner, { type: 'goto', x: 7.5, y: 77, z: 0 });
  await harness.task;
  assert.equal(harness.job.status, 'completed');
  // A fractional home counts as reached wherever the pathfinder's goal does, more than two blocks from the floored goal.
  bot.pathfinder.goto = async () => {
    bot.entity.position = new Vec3(1.69, 64.875, 0.69);
  };
  harness.start(owner, { type: 'goto', x: 0.69, y: 64.875, z: 0.69 });
  await harness.task;
  assert.equal(harness.job.status, 'completed');
});

test('stopping clears a jump queued for the next physics tick', async (t) => {
  const { driver, bot } = collectionFixture(t);
  bot.jumpQueued = true;
  driver.stop();
  assert.equal(bot.jumpQueued, false);
});

test('a pathfinder stuck on a block edge hops free, and repeated stalls fail promptly', async (t) => {
  const { driver, bot, controller } = collectionFixture(t);
  const controls = [];
  bot.setControlState = (control, state) => controls.push(`${control}:${state}`);
  bot.clearControlStates = () => controls.push('clear');
  let freeAfter = 1;
  let trips = 0;
  // Like mineflayer-pathfinder, a stall emits path_reset('stuck') and the goto stays pending until the goal is cleared.
  bot.pathfinder.goto = () =>
    new Promise((resolve, reject) => {
      if (trips++ >= freeAfter) {
        bot.entity.position = new Vec3(10, 64, 0);
        resolve();
        return;
      }
      bot.pathfinder.setGoal = (goal) => {
        if (goal === null) reject(new Error('The goal was changed before it could be completed!'));
      };
      setImmediate().then(() => bot.emit('path_reset', 'stuck'));
    });
  await driver.execute({ type: 'goto', x: 10, y: 64, z: 0 }, { signal: controller.signal, onProgress() {} });
  assert.equal(trips, 2);
  assert.ok(controls.includes('jump:true'), 'hops after the first stall');

  freeAfter = Infinity;
  trips = 0;
  bot.entity.position = new Vec3(0, 64, 0);
  await assert.rejects(
    driver.execute({ type: 'goto', x: 10, y: 64, z: 0 }, { signal: controller.signal, onProgress() {} }),
    (error) => error.message === 'Stuck at 0 64 0.',
  );
  assert.equal(trips, 3);
});

test('stalls at separate places along a route each get their own hops', async (t) => {
  const { driver, bot, controller } = collectionFixture(t);
  bot.setControlState = () => {};
  bot.clearControlStates = () => {};
  let trips = 0;
  // Each attempt advances 5 blocks before stalling, so no single spot stalls twice.
  bot.pathfinder.goto = () =>
    new Promise((resolve, reject) => {
      if (trips++ >= 4) {
        bot.entity.position = new Vec3(30, 64, 0);
        resolve();
        return;
      }
      bot.entity.position = new Vec3(trips * 5, 64, 0);
      bot.pathfinder.setGoal = (goal) => {
        if (goal === null) reject(new Error('The goal was changed before it could be completed!'));
      };
      setImmediate().then(() => bot.emit('path_reset', 'stuck'));
    });
  await driver.execute({ type: 'goto', x: 30, y: 64, z: 0 }, { signal: controller.signal, onProgress() {} });
  assert.equal(trips, 5);
});

/** A collection fixture with controls and look, and stuck budgets short enough for tests. */
function stuckFixture(t, { stallMs = 400, escapeMs = 600 } = {}) {
  const fixture = collectionFixture(t);
  const { driver, bot } = fixture;
  driver.stuckTiming = { stallMs, escapeMs };
  const controls = new Map();
  const log = [];
  bot.setControlState = (control, state) => {
    controls.set(control, state);
    log.push(`${control}:${state}`);
  };
  bot.clearControlStates = () => {
    controls.clear();
    log.push('clear');
  };
  bot.look = async (yaw) => {
    bot.yaw = yaw;
  };
  // A pending goto, rejected when the goal is cleared, like mineflayer-pathfinder's.
  const pendingGoto = () =>
    new Promise((_, reject) => {
      bot.pathfinder.setGoal = (goal) => {
        if (goal === null) reject(new Error('The goal was changed before it could be completed!'));
      };
    });
  return { ...fixture, controls, log, pendingGoto };
}

test('a goto that cannot start gets one escape, then fails with the shared stuck message', async (t) => {
  const { driver, bot, controller, log } = stuckFixture(t);
  let trips = 0;
  // An empty path from a sealed box: goto resolves at once without moving.
  bot.pathfinder.goto = async () => {
    trips++;
  };
  const progress = [];
  const started = Date.now();
  await assert.rejects(
    driver.execute(
      { type: 'goto', x: 10, y: 64, z: 0 },
      { signal: controller.signal, onProgress: (message) => progress.push(message) },
    ),
    (error) => error.message === 'Stuck at 0 64 0.',
  );
  const elapsed = Date.now() - started;
  assert.equal(trips, 1, 'no second trip after an escape that made no progress');
  assert.ok(elapsed >= 600 && elapsed < 3000, `escape budget respected (${elapsed} ms)`);
  assert.deepEqual(progress, ['Stuck at 0 64 0; trying to get free.']);
  assert.ok(log.includes('jump:true'), 'the escape jumps');
  assert.ok(log.includes('forward:false'), 'no blind step on land without safe footing');
  assert.equal(log.at(-1), 'clear');
});

test('an escape in water swims up and out, puts back the progress message, and the goto completes', async (t) => {
  const { driver, bot, controller, log } = stuckFixture(t);
  bot.entity.isInWater = true;
  bot.entity.position = new Vec3(0.5, 61, 0.5);
  let trips = 0;
  bot.pathfinder.goto = async () => {
    // From the bottom of the well no path segment is found; from its rim the walk goes through.
    if (trips++ === 0) return;
    bot.entity.position = new Vec3(10, 64, 0);
  };
  const setControlState = bot.setControlState;
  bot.setControlState = (control, state) => {
    setControlState(control, state);
    if (control === 'jump' && state) {
      bot.entity.position = bot.entity.position.offset(0, 1, 0);
      if (bot.entity.position.y >= 64) bot.entity.isInWater = false;
    }
  };
  const progress = [];
  const result = await driver.execute(
    { type: 'goto', x: 10, y: 64, z: 0 },
    { signal: controller.signal, onProgress: (message) => progress.push(message) },
  );
  assert.equal(result.message, 'Completed.');
  assert.equal(trips, 2);
  assert.deepEqual(progress, ['Stuck at 0 61 0; trying to get free.', 'Started goto']);
  assert.ok(log.includes('forward:true'), 'in water the escape swims toward the target');
  assert.ok(Math.abs(bot.yaw - Math.atan2(-9.5, 0.5)) < 1e-9, 'faces the target');
});

test('an escape that reaches a goal under 2 blocks away completes the goto', async (t) => {
  const { driver, bot, controller } = stuckFixture(t);
  let trips = 0;
  bot.pathfinder.goto = async () => {
    // No path up the step at first; a later trip would find none from the goal either.
    if (trips++ === 0) return;
    throw Object.assign(new Error('No path to the goal!'), { name: 'NoPath' });
  };
  const setControlState = bot.setControlState;
  bot.setControlState = (control, state) => {
    setControlState(control, state);
    if (control === 'jump' && state) bot.entity.position = new Vec3(1.5, 65, 0.5);
  };
  const result = await driver.execute({ type: 'goto', x: 1, y: 65, z: 0 }, { signal: controller.signal });
  assert.equal(result.message, 'Completed.');
  assert.equal(trips, 1, 'no further trip after arriving during the escape');
});

test('a stalled walk escapes after the stall budget, then fails at the same spot', async (t) => {
  const { driver, bot, controller, pendingGoto, log } = stuckFixture(t);
  bot.entity.position = new Vec3(4.5, 64, 0.5);
  let trips = 0;
  bot.pathfinder.goto = () => {
    trips++;
    return pendingGoto();
  };
  driver.homes[driver.identity()] = { x: 20, y: 64, z: 0 };
  const started = Date.now();
  await assert.rejects(
    driver.execute({ type: 'home' }, { signal: controller.signal, onProgress() {} }),
    (error) => error.message === 'Stuck at 4 64 0.',
  );
  const elapsed = Date.now() - started;
  assert.equal(trips, 1);
  assert.ok(elapsed >= 1000 && elapsed < 4000, `stall then escape (${elapsed} ms)`);
  assert.ok(log.includes('jump:true'));
});

test('digging and steady walking are not stalls', async (t) => {
  const { driver, bot, controller, pendingGoto, log } = stuckFixture(t, { stallMs: 300, escapeMs: 300 });
  bot.targetDigBlock = { name: 'stone' };
  bot.pathfinder.goto = () => {
    const walk = pendingGoto();
    setTimeout(() => {
      bot.targetDigBlock = null;
    }, 900);
    // After the dig, the walk advances 2 blocks every 200 ms, then arrives.
    let step = 0;
    const timer = setInterval(() => {
      if (!bot.targetDigBlock) bot.entity.position = new Vec3(++step * 2, 64, 0);
    }, 200);
    return Promise.race([
      walk,
      delay(1800).then(() => {
        clearInterval(timer);
        bot.entity.position = new Vec3(20, 64, 0);
      }),
    ]).finally(() => clearInterval(timer));
  };
  await driver.returnFromCollection(new Vec3(20, 64, 0), controller.signal);
  assert.equal(log.includes('jump:true'), false, 'never escaped');
  assert.deepEqual(bot.entity.position, new Vec3(20, 64, 0));
});

test('cancel during an escape stops at once and releases the controls', async (t) => {
  const { driver, bot, controller, controls } = stuckFixture(t, { stallMs: 200, escapeMs: 60_000 });
  bot.pathfinder.goto = async () => {};
  const job = driver.execute({ type: 'goto', x: 10, y: 64, z: 0 }, { signal: controller.signal, onProgress() {} });
  const deadline = Date.now() + 3000;
  while (!controls.get('jump') && Date.now() < deadline) await delay(20);
  assert.equal(controls.get('jump'), true, 'escaping');
  const cancelled = Date.now();
  controller.abort(new Error('Player took control.'));
  await assert.rejects(job, /Player took control/);
  assert.ok(Date.now() - cancelled < 500);
  assert.equal(controls.size, 0);
  assert.equal(bot.jumpQueued, false);
});

test('a collection return outside two blocks continues from a lower terrace before giving up', async (t) => {
  for (const mode of ['walk', 'dig', 'restricted']) {
    const { driver, bot, controller, movements } = collectionFixture(t);
    if (mode === 'restricted') restrictTask(driver);
    const start = new Vec3(0.05, 65, 0.5);
    const ledge = new Vec3(1.9, 64, 0.5);
    bot.entity.position = new Vec3(6.5, 64, 0.5);
    const trips = [];
    bot.pathfinder.goto = async (goal) => {
      const exact = goal.rangeSq === undefined;
      trips.push([exact, movements().canDig]);
      if (exact) assert.deepEqual([goal.x, goal.y, goal.z], [0, 65, 0]);
      if (exact && mode !== 'walk' && !movements().canDig) throw new Error('Blocked ledge');
      bot.entity.position = exact ? start.clone() : ledge.clone();
    };
    const failure = await driver.returnFromCollection(start, controller.signal);
    if (mode === 'restricted') {
      assert.match(failure, /Blocked ledge/);
      assert.ok(start.distanceTo(bot.entity.position) > 2);
    } else {
      assert.equal(failure, null);
      assert.deepEqual(bot.entity.position, start);
    }
    assert.deepEqual(trips, [
      [false, false],
      [true, false],
      ...(mode === 'dig'
        ? [
            [false, true],
            [true, true],
          ]
        : []),
    ]);
  }
});

test('a collection return that stays stuck reports where, after the digging fallback', async (t) => {
  const { driver, bot, controller } = stuckFixture(t, { stallMs: 200, escapeMs: 200 });
  bot.entity.position = new Vec3(3, 60, 0);
  let trips = 0;
  bot.pathfinder.goto = () => {
    trips++;
    // The pathfinder keeps replanning without moving: a stall, not a give-up.
    return new Promise((_, reject) => {
      bot.pathfinder.setGoal = (goal) => {
        if (goal === null) reject(new Error('The goal was changed before it could be completed!'));
      };
    });
  };
  const failure = await driver.returnFromCollection(new Vec3(0, 64, 0), controller.signal);
  assert.equal(failure, 'Could not return to the starting point; stuck at 3 60 0.');
  assert.equal(trips, 2, 'walking, then the digging fallback');
});

test('a mined block above reach still counts and waits for the drop', async (t) => {
  const { driver, bot, controller } = collectionFixture(t);
  const walk = bot.pathfinder.goto;
  // The bot digs the block from three blocks below, and the walk to the block's own position cannot arrive.
  bot.pathfinder.goto = async (goal) => {
    if (goal.rangeSq === undefined) {
      bot.entity.position = new Vec3(goal.x, goal.y - 3, goal.z);
      return;
    }
    if (goal.y === 63) return;
    return walk(goal);
  };
  const progress = [];
  const result = await driver.execute(
    { type: 'collect', block: 'sand', count: 1 },
    { signal: controller.signal, onProgress: (message) => progress.push(message) },
  );
  assert.match(result.message, /Collected requested items/);
  assert.ok(progress.includes('Inventory: 1/1'));
});

test('cobblestone without a pickaxe fails before navigating or breaking any blocks', async (t) => {
  const { driver, bot, controller, trips } = collectionFixture(t, { material: 'cobblestone' });
  let dug = false;
  bot.dig = async () => {
    dug = true;
  };
  bot.inventory.items = () => [{ name: 'stone_axe', type: bot.registry.itemsByName.stone_axe.id, count: 1 }];
  await assert.rejects(
    driver.execute(
      { type: 'collect', block: 'cobblestone', count: 1 },
      {
        signal: controller.signal,
        onProgress() {},
      },
    ),
    /pickaxe/,
  );
  assert.equal(dug, false);
  assert.equal(trips.length, 0);
});

test('a broken pickaxe stops partial cobblestone collection and returns from the pit', async (t) => {
  const { driver, bot, controller } = collectionFixture(t, {
    material: 'cobblestone',
    withPickaxe: true,
    breakPickaxe: true,
  });
  await assert.rejects(
    driver.execute(
      { type: 'collect', block: 'cobblestone', count: 2 },
      {
        signal: controller.signal,
        onProgress() {},
      },
    ),
    /pickaxe.*Inventory: 1\/2.*Returned to the starting point/,
  );
  assert.deepEqual(bot.entity.position, new Vec3(0, 64, 0));
  assert.equal(bot.inventory.items().find((item) => item.name === 'cobblestone').count, 1);
});

test('the dig that spends the last pickaxe use ends cobblestone collection even if the inventory still lists it', async (t) => {
  const { driver, bot, controller, digs } = collectionFixture(t, { material: 'cobblestone' });
  const { registry } = bot;
  // One use left, and the server's update removing it has not arrived: the inventory keeps listing it.
  const pickaxe = { name: 'stone_pickaxe', type: registry.itemsByName.stone_pickaxe.id, count: 1, slot: 37 };
  Object.assign(pickaxe, { durabilityUsed: registry.itemsByName.stone_pickaxe.maxDurability - 1 });
  let mined = 0;
  bot.inventory.items = () => [pickaxe, ...(mined ? [{ name: 'cobblestone', count: mined, slot: 36 }] : [])];
  bot.pathfinder.bestHarvestTool = () => pickaxe;
  bot.findBlocks = () => [new Vec3(3, 63, 0)];
  bot.dig = async () => {
    digs.push(bot.entity.position.clone());
    mined++;
  };
  await assert.rejects(
    driver.execute({ type: 'collect', block: 'cobblestone', count: 2 }, { signal: controller.signal, onProgress() {} }),
    /^Error: Collection stopped because no pickaxe remains\. Inventory: 1\/2\. Returned to the starting point\.$/,
  );
  assert.equal(digs.length, 1, 'no block is broken by hand after the pickaxe breaks');
});

test('an unbreakable pickaxe with one use left keeps cobblestone collection going', async (t) => {
  const { driver, bot, controller } = collectionFixture(t, { material: 'cobblestone' });
  const { registry } = bot;
  const pickaxe = { name: 'stone_pickaxe', type: registry.itemsByName.stone_pickaxe.id, count: 1, slot: 37 };
  Object.assign(pickaxe, {
    durabilityUsed: registry.itemsByName.stone_pickaxe.maxDurability - 1,
    componentMap: new Map([['unbreakable', {}]]),
  });
  let mined = 0;
  bot.inventory.items = () => [pickaxe, ...(mined ? [{ name: 'cobblestone', count: mined, slot: 36 }] : [])];
  bot.pathfinder.bestHarvestTool = () => pickaxe;
  bot.findBlocks = () => [new Vec3(3, 63, 0)];
  bot.dig = async () => {
    mined++;
  };
  const result = await driver.execute(
    { type: 'collect', block: 'cobblestone', count: 2 },
    { signal: controller.signal, onProgress() {} },
  );
  assert.match(result.message, /Collected requested items/);
});

test('a spare pickaxe keeps cobblestone collection going after the listed one spends its last use', async (t) => {
  const { driver, bot, controller, digs } = collectionFixture(t, { material: 'cobblestone' });
  const { registry } = bot;
  const type = registry.itemsByName.stone_pickaxe.id;
  const worn = { name: 'stone_pickaxe', type, count: 1, slot: 36 };
  Object.assign(worn, { durabilityUsed: registry.itemsByName.stone_pickaxe.maxDurability - 1 });
  const spare = { name: 'stone_pickaxe', type, count: 1, slot: 37, durabilityUsed: 0 };
  let mined = 0;
  const equipped = [];
  // The broken pickaxe stays listed, and the pathfinder keeps preferring it.
  bot.inventory.items = () => [worn, spare, ...(mined ? [{ name: 'cobblestone', count: mined, slot: 38 }] : [])];
  bot.pathfinder.bestHarvestTool = () => worn;
  bot.equip = async (item) => {
    equipped.push(item.slot);
  };
  bot.findBlocks = () => [new Vec3(3, 63, 0)];
  bot.dig = async () => {
    digs.push(bot.entity.position.clone());
    mined++;
  };
  const result = await driver.execute(
    { type: 'collect', block: 'cobblestone', count: 2 },
    { signal: controller.signal, onProgress() {} },
  );
  assert.match(result.message, /Collected requested items/);
  assert.deepEqual(equipped, [36, 37]);
});

// The 180 s mining deadline is left in place: these must end on their own, well inside the test timeout.
test('a collection that fills the inventory stops mining promptly and still returns from the pit', {
  timeout: 5000,
}, async (t) => {
  // 35 stone stacks plus 63 sand leave room for exactly one more sand.
  const { driver, bot, controller, trips, digs } = collectionFixture(t, { held: 63, filler: 35 });
  const progress = [];
  await assert.rejects(
    driver.execute(
      { type: 'collect', block: 'sand', count: 2 },
      {
        signal: controller.signal,
        onProgress: (message) => progress.push(message),
      },
    ),
    /^Error: Inventory full; collected 1 of 2 sand\. Inventory: 64\/65\. Returned to the starting point\.$/,
  );
  assert.equal(digs.length, 1);
  assert.ok(progress.includes('Collection failed; returning to where collection started.'));
  assert.deepEqual(trips.slice(-2), [
    { y: 64, canDig: false },
    { y: 64, canDig: true },
  ]);
  assert.deepEqual(bot.entity.position, new Vec3(0, 64, 0));
});

test('a full inventory breaks no block and walks nowhere', { timeout: 5000 }, async (t) => {
  const { driver, controller, trips, digs } = collectionFixture(t, { held: 64, filler: 35 });
  await assert.rejects(
    driver.execute(
      { type: 'collect', block: 'sand', count: 1 },
      {
        signal: controller.signal,
        onProgress() {},
      },
    ),
    /^Error: Inventory full; collected 0 of 1 sand\. Inventory: 64\/65\. Returned to the starting point\.$/,
  );
  assert.equal(digs.length, 0);
  assert.equal(trips.length, 0);
});

test('a partial stack of the target with room keeps collection going in an otherwise full inventory', {
  timeout: 5000,
}, async (t) => {
  const { driver, controller, digs } = collectionFixture(t, { held: 10, filler: 35 });
  const result = await driver.execute(
    { type: 'collect', block: 'sand', count: 1 },
    { signal: controller.signal, onProgress() {} },
  );
  assert.equal(result.message, 'Collected requested items and returned to the starting point.');
  assert.equal(digs.length, 1);
});

test('handoff on the dig that fills the inventory still skips recovery', { timeout: 5000 }, async (t) => {
  const { driver, controller, trips, digs } = collectionFixture(t, { held: 63, filler: 35, cancelOnDig: true });
  await assert.rejects(
    driver.execute(
      { type: 'collect', block: 'sand', count: 2 },
      {
        signal: controller.signal,
        onProgress() {},
      },
    ),
    /^Error: Player took control\.$/,
  );
  assert.equal(digs.length, 1);
  assert.ok(trips.every((trip) => trip.y !== 64));
  assert.equal(driver.activeAction, false);
});

test('room is judged on the 36 main slots of a real inventory window, never armor or offhand', {
  timeout: 5000,
}, async (t) => {
  const { driver, bot, controller, digs } = collectionFixture(t);
  const Item = itemLoader('1.21.1');
  const inventory = windowLoader('1.21.1').createWindow(0, 'minecraft:inventory', 'Inventory');
  const sand = bot.registry.itemsByName.sand.id;
  for (let slot = 9; slot < 45; slot++)
    inventory.updateSlot(slot, slot === 36 ? new Item(sand, 63) : new Item(bot.registry.itemsByName.stone.id, 64));
  bot.inventory = inventory;
  bot.dig = async () => {
    digs.push(bot.entity.position.clone());
    inventory.updateSlot(36, new Item(sand, inventory.slots[36].count + 1));
  };
  // Armor, offhand, and crafting slots stay empty but cannot take a pickup.
  assert.ok([0, 1, 2, 3, 4, 5, 6, 7, 8, 45].every((slot) => inventory.slots[slot] === null));
  const options = { signal: controller.signal, onProgress() {} };
  await driver.execute({ type: 'collect', block: 'sand', count: 1 }, options);
  assert.equal(inventory.slots[36].count, 64);
  await assert.rejects(
    driver.execute({ type: 'collect', block: 'sand', count: 1 }, options),
    /^Error: Inventory full; collected 0 of 1 sand\./,
  );
  assert.equal(digs.length, 1);
});

function depositFixture(
  t,
  {
    held = 20,
    capacity = Infinity,
    stored = 5,
    onDeposit = () => {},
    start = new Vec3(10, 64, 0),
    item = 'oak_log',
  } = {},
) {
  const bot = new EventEmitter();
  const registry = minecraftData('1.21.1');
  const chest = registry.blocksByName.chest;
  // A double chest: both halves face west, so the left half's partner is to the north.
  const halves = { '2,64,0': 'left', '2,64,-1': 'right' };
  const inventory = { [item]: held };
  const contents = { [item]: stored };
  const contentsByPosition = {};
  const trips = [];
  const windows = [];
  const batches = [];
  Object.assign(bot, {
    registry,
    entity: { position: start },
    entities: {},
    username: 'Test',
    player: { uuid: randomUUID() },
    game: { dimension: 'overworld' },
    health: 20,
    food: 20,
    inventory: {
      items: () =>
        Object.entries(inventory)
          .filter(([, count]) => count > 0)
          .map(([name, count], slot) => ({ name, count, slot: 36 + slot })),
    },
    pathfinder: {
      setMovements() {},
      setGoal() {},
      goto: async (goal) => {
        trips.push({ x: goal.x, y: goal.y, z: goal.z });
        const adjacent = new Vec3(goal.x + 1, goal.y, goal.z);
        bot.entity.position = goal.isEnd(adjacent) ? adjacent : new Vec3(goal.x, goal.y, goal.z);
      },
    },
    findBlocks: ({ matching }) =>
      Array.isArray(matching) && matching.includes(chest.id)
        ? Object.keys(halves).map((key) => new Vec3(...key.split(',').map(Number)))
        : [],
    blockAt: (position) => {
      const type = halves[`${position.x},${position.y},${position.z}`];
      return type
        ? {
            name: type === 'barrel' ? 'barrel' : 'chest',
            type: type === 'barrel' ? registry.blocksByName.barrel.id : chest.id,
            position,
            getProperties: () => ({ facing: 'west', type, waterlogged: false }),
          }
        : null;
    },
    openContainer: async (block) => {
      const windowContents =
        contentsByPosition[`${block.position.x},${block.position.y},${block.position.z}`] || contents;
      const window = {
        closed: false,
        containerItems: () =>
          Object.entries(windowContents).map(([name, count]) => ({ name, count, type: registry.itemsByName[name].id })),
        deposit: async (type, _metadata, count) => {
          assert.equal(type, registry.itemsByName[item].id);
          batches.push(count);
          const moved = Math.min(count, capacity - windowContents[item]);
          // Like a real window, a failed transfer leaves the rest of the stack on the cursor, outside the inventory.
          inventory[item] -= count;
          windowContents[item] += moved;
          if (moved < count) window.closeReturns = count - moved;
          onDeposit();
          if (moved < count) throw new Error('destination full');
        },
        // The server returns cursor items in a later inventory update.
        close() {
          window.closed = true;
          setImmediate().then(() => {
            inventory[item] += window.closeReturns || 0;
          });
        },
      };
      windows.push(window);
      return window;
    },
    clearControlStates() {},
    deactivateItem() {},
    stopDigging() {},
    quit: () => bot.emit('end', 'Closed'),
  });
  const driver = new MineflayerDriver(bot, { host: 'fixture', port: 25565 }, {}, 'unused');
  t.after(() => driver.close());
  return { driver, trips, windows, inventory, contents, batches, halves, contentsByPosition };
}

test('deposit stores every held item in a double chest recorded once, with its prior contents as the baseline', async (t) => {
  const { driver, trips, windows, inventory } = depositFixture(t);
  assert.deepEqual(
    driver.observe().containers.map(({ observedAt, sources, members, ...record }) => record),
    [{ name: 'minecraft:chest', x: 2, y: 64, z: -1, items: null }],
  );
  const result = await driver.execute(
    { type: 'deposit', item: 'minecraft:oak_log' },
    { signal: new AbortController().signal, onProgress() {} },
  );
  assert.equal(result.message, 'Deposited 20 oak_log into the chest at 2 64 -1.');
  assert.deepEqual(trips, [{ x: 2, y: 64, z: -1 }]);
  assert.equal(inventory.oak_log, 0);
  assert.equal(windows.length, 1);
  assert.equal(windows[0].closed, true);
  assert.deepEqual(
    driver.observe().containers.map(({ observedAt, sources, members, ...record }) => record),
    [
      {
        name: 'minecraft:chest',
        x: 2,
        y: 64,
        z: -1,
        items: [{ name: 'minecraft:oak_log', count: 25 }],
        firstSeen: [{ name: 'minecraft:oak_log', count: 5 }],
      },
    ],
  );
  Object.assign(driver.bot, { blockAt: (position) => ({ name: 'air', position }), findBlocks: () => [] });
  assert.deepEqual(
    driver.observe().containers.map(({ observedAt, sources, members, ...record }) => record),
    [],
    'a broken chest is forgotten',
  );
});

test('a full chest fails the deposit with partial progress and the contents it observed', async (t) => {
  // Live bug: a chest already in reach failed when the bot tried to walk beside it first.
  const { driver, windows, trips } = depositFixture(t, { capacity: 15, start: new Vec3(0.5, 64, -1.5) });
  await assert.rejects(
    driver.execute(
      { type: 'deposit', item: 'oak_log', count: 20 },
      { signal: new AbortController().signal, onProgress() {} },
    ),
    /chest at 2 64 -1 is full; deposited 10 of 20 oak_log/,
  );
  assert.equal(windows[0].closed, true);
  assert.deepEqual(driver.observe().containers[0].items, [{ name: 'minecraft:oak_log', count: 15 }]);
  assert.deepEqual(trips, []);
});

test('handoff between stacks stops the deposit and closes the chest', async (t) => {
  const controller = new AbortController();
  const { driver, windows, contents } = depositFixture(t, {
    held: 130,
    onDeposit: () => controller.abort(new Error('Player took control.')),
  });
  await assert.rejects(
    driver.execute({ type: 'deposit', item: 'oak_log' }, { signal: controller.signal, onProgress() {} }),
    /Player took control/,
  );
  await driver.operations.waitForIdle(new AbortController().signal);
  assert.equal(contents.oak_log, 5 + 64);
  assert.equal(windows[0].closed, true);
});

test('a chest the pathfinder cannot reach fails after a retry without opening it', async (t) => {
  const { driver, trips, windows } = depositFixture(t);
  driver.bot.pathfinder.goto = async (goal) => {
    trips.push({ x: goal.x, y: goal.y, z: goal.z });
    throw new Error('Took to long to decide path to goal!');
  };
  await assert.rejects(
    driver.execute({ type: 'deposit', item: 'oak_log' }, { signal: new AbortController().signal, onProgress() {} }),
    /Could not reach the chest at 2 64 -1/,
  );
  assert.equal(trips.length, 2);
  assert.equal(windows.length, 0);
});

test('a container that never opens fails without holding the bot busy', async (t) => {
  const { driver } = depositFixture(t, { start: new Vec3(0.5, 64, -1.5) });
  driver.bot.openContainer = () => new Promise(() => {});
  driver.containerTimeoutMs = 20;
  await assert.rejects(
    driver.execute({ type: 'deposit', item: 'oak_log' }, { signal: new AbortController().signal, onProgress() {} }),
    /did not open/,
  );
  assert.equal(driver.isBusy(), false);
});

test('deposits move one real stack at a time, so items that stack to 16 stop on handoff after 16', async (t) => {
  const controller = new AbortController();
  const { driver, batches, contents } = depositFixture(t, {
    item: 'ender_pearl',
    held: 40,
    stored: 0,
    onDeposit: () => controller.abort(new Error('Player took control.')),
  });
  await assert.rejects(
    driver.execute({ type: 'deposit', item: 'ender_pearl' }, { signal: controller.signal, onProgress() {} }),
    /Player took control/,
  );
  await driver.operations.waitForIdle(new AbortController().signal);
  assert.deepEqual(batches, [16]);
  assert.equal(contents.ender_pearl, 16);
});

test('deposit without enough items fails before walking anywhere', async (t) => {
  const { driver, trips } = depositFixture(t, { held: 3 });
  await assert.rejects(
    driver.execute(
      { type: 'deposit', item: 'oak_log', count: 8 },
      { signal: new AbortController().signal, onProgress() {} },
    ),
    /Only 3 oak_log/,
  );
  await assert.rejects(
    driver.execute({ type: 'deposit', item: 'cobblestone' }, { signal: new AbortController().signal, onProgress() {} }),
    /No cobblestone/,
  );
  assert.deepEqual(trips, []);
});

test('a log slow to plan is deferred behind quicker ones, then retried with the full planning budget', async (t) => {
  const bot = new EventEmitter();
  const registry = minecraftData('1.21.1');
  const log = registry.blocksByName.oak_log;
  const slow = new Vec3(5, 64, 0);
  const quick = new Vec3(8, 64, 0);
  const remaining = new Set([slow.toString(), quick.toString()]);
  let collected = 0;
  const attempts = [];
  Object.assign(bot, {
    registry,
    entity: { position: new Vec3(0, 64, 0) },
    entities: {},
    username: 'Test',
    player: { uuid: randomUUID() },
    game: { dimension: 'overworld' },
    health: 20,
    food: 20,
    inventory: { items: () => (collected ? [{ name: 'oak_log', count: collected, slot: 36 }] : []) },
    pathfinder: {
      thinkTimeout: 5000,
      setMovements() {},
      setGoal() {},
      bestHarvestTool: () => null,
      goto: async (goal) => {
        const target = new Vec3(goal.x, goal.y, goal.z);
        if (goal.constructor.name === 'GoalGetToBlock') {
          attempts.push({ target: target.toString(), thinkTimeout: bot.pathfinder.thinkTimeout });
          if (target.equals(slow) && bot.pathfinder.thinkTimeout < 5000)
            throw new Error('Took to long to decide path to goal!');
        }
        bot.entity.position = target.offset(goal.constructor.name === 'GoalGetToBlock' ? -1 : 0, 0, 0);
      },
    },
    findBlocks: () => [slow, quick].filter((position) => remaining.has(position.toString())),
    blockAt: (position) =>
      remaining.has(position.toString())
        ? { type: log.id, name: 'oak_log', position }
        : { type: 0, name: 'stone', boundingBox: 'block' },
    canDigBlock: () => true,
    dig: async (block) => {
      remaining.delete(block.position.toString());
      collected++;
    },
    equip: async () => {},
    clearControlStates() {},
    deactivateItem() {},
    stopDigging() {},
    quit: () => bot.emit('end', 'Closed'),
  });
  const driver = new MineflayerDriver(bot, { host: 'fixture', port: 25565 }, {}, 'unused');
  t.after(() => driver.close());
  await driver.execute(
    { type: 'collect', block: 'oak_log', count: 2 },
    { signal: new AbortController().signal, onProgress() {} },
  );
  assert.deepEqual(attempts, [
    { target: slow.toString(), thinkTimeout: 2000 },
    { target: quick.toString(), thinkTimeout: 2000 },
    { target: slow.toString(), thinkTimeout: 5000 },
  ]);
  assert.equal(collected, 2);
  assert.equal(bot.pathfinder.thinkTimeout, 5000);
});

test('after mining a high log the bot walks to where its drop lands, not to the empty block', async (t) => {
  const { driver, bot, trips } = collectionFixture(t);
  const mined = new Vec3(3, 67, 0);
  // Air below the mined log down to the ground at y = 63.
  bot.findBlocks = () => (bot.inventory.items().length ? [] : [mined]);
  const sand = bot.registry.blocksByName.sand;
  bot.blockAt = (position) =>
    position.y > 63 && !position.equals(mined)
      ? { type: 0, name: 'air', boundingBox: 'empty' }
      : { type: sand.id, name: 'sand', boundingBox: 'block', position };
  await driver.execute(
    { type: 'collect', block: 'sand', count: 1 },
    { signal: new AbortController().signal, onProgress() {} },
  );
  assert.ok(
    trips.some((trip) => trip.y === 64),
    `expected a walk to the landing spot at y = 64, got ${JSON.stringify(trips)}`,
  );
  assert.equal(
    trips.filter((trip) => trip.y === 67).length,
    1,
    'only the approach targets the log; no walk to the empty block in the air',
  );
});

test('pickUpDrop steps into the landing block when standable and follows a scattered matching drop', async (t) => {
  const { driver, bot } = collectionFixture(t, { material: 'oak_log' });
  const goalsSeen = [];
  let held = 0;
  bot.inventory.items = () => (held ? [{ name: 'oak_log', count: held, slot: 36 }] : []);
  bot.entity.position = new Vec3(2.5, 64, 0.5);
  bot.pathfinder.goto = async (goal) => {
    goalsSeen.push({ kind: goal.constructor.name, x: goal.x, y: goal.y, z: goal.z });
    bot.entity.position = new Vec3(goal.x + 0.5, goal.y, goal.z + 0.5);
    if (goal.x === 3 && goal.y === 64 && goal.z === 0) held = 1;
    if (goal.x === 4 && goal.y === 64 && goal.z === 1) {
      delete bot.entities[52];
      held = 2;
    }
  };
  // Open headroom above (3, 64, 0): must step into the block (GoalBlock), not stop adjacent with GoalNear.
  bot.blockAt = (pos) =>
    pos.y < 64
      ? { name: 'dirt', boundingBox: 'block', position: pos }
      : { name: 'air', boundingBox: 'empty', position: pos };
  await driver.pickUpDrop(new Vec3(3, 64, 0), () => held > 0, new AbortController().signal, 'oak_log');
  assert.deepEqual(goalsSeen, [{ kind: 'GoalBlock', x: 3, y: 64, z: 0 }]);

  // Blocked headroom above (3, 64, 0) while the drop scattered to (4.5, 64, 1.2): falls back to GoalNear, then walks to the drop entity.
  goalsSeen.length = 0;
  bot.entity.position = new Vec3(2.5, 64, 0.5);
  bot.blockAt = (pos) =>
    pos.y < 64 || (pos.x === 3 && pos.y === 65 && pos.z === 0)
      ? { name: 'oak_log', boundingBox: 'block', position: pos }
      : { name: 'air', boundingBox: 'empty', position: pos };
  bot.entities = {
    52: {
      name: 'item',
      id: 52,
      position: new Vec3(4.5, 64, 1.2),
      getDroppedItem: () => ({ name: 'oak_log', count: 1 }),
    },
    99: { name: 'item', id: 99, position: new Vec3(3.5, 64, 0.5), getDroppedItem: () => ({ name: 'dirt', count: 1 }) },
  };
  await driver.pickUpDrop(new Vec3(3, 64, 0), () => held > 1, new AbortController().signal, 'oak_log');
  assert.deepEqual(goalsSeen, [
    { kind: 'GoalNear', x: 3, y: 64, z: 0 },
    { kind: 'GoalBlock', x: 4, y: 64, z: 1 },
  ]);
  assert.equal(held, 2);
});

test('collect sweeps reachable matching ground drops before reporting no blocks remain', async (t) => {
  const { driver, bot, controller } = collectionFixture(t, { material: 'oak_log' });
  let held = 0;
  const visited = [];
  bot.findBlocks = () => [];
  bot.blockAt = (pos) =>
    pos.y < 64
      ? { name: 'dirt', boundingBox: 'block', position: pos }
      : { name: 'air', boundingBox: 'empty', position: pos };
  bot.inventory.items = () => (held ? [{ name: 'oak_log', count: held, slot: 36 }] : []);
  bot.entities = {
    10: {
      name: 'item',
      id: 10,
      position: new Vec3(3.4, 64, 0.2),
      getDroppedItem: () => ({ name: 'oak_log', count: 1 }),
    },
    11: {
      name: 'item',
      id: 11,
      position: new Vec3(5.2, 64, 0.4),
      getDroppedItem: () => ({ name: 'oak_log', count: 1 }),
    },
  };
  bot.pathfinder.goto = async (goal) => {
    visited.push(`${goal.x},${goal.y},${goal.z}`);
    if (goal.x === 3) throw new Error('NoPath');
    bot.entity.position = new Vec3(goal.x + 0.5, goal.y, goal.z + 0.5);
    if (goal.x === 5) {
      delete bot.entities[11];
      held = 1;
    }
  };
  const result = await driver.execute(
    { type: 'collect', block: 'oak_log', count: 1 },
    { signal: controller.signal, onProgress() {} },
  );
  assert.equal(result.message, 'Collected requested items and returned to the starting point.');
  assert.equal(held, 1);
  // Tried the unreachable closer drop once, then picked up the reachable one and returned home.
  assert.deepEqual(visited, ['3,64,0', '5,64,0', '0,64,0']);

  // With only the unreachable drop left, collect tries it once and fails cleanly instead of looping.
  visited.length = 0;
  await assert.rejects(
    driver.execute({ type: 'collect', block: 'oak_log', count: 1 }, { signal: controller.signal, onProgress() {} }),
    /No reachable matching blocks remain/,
  );
  assert.deepEqual(visited, ['3,64,0']);
});

test('the last mined drop can meet the quota during the return trip', async (t) => {
  const { driver, bot, controller } = collectionFixture(t);
  const position = new Vec3(3, 63, 0);
  let mined = false;
  let pickedUp = false;
  bot.findBlocks = () => (mined ? [] : [position]);
  bot.dig = async () => {
    mined = true;
  };
  bot.inventory.items = () => (pickedUp ? [{ name: 'sand', count: 1, slot: 36 }] : []);
  driver.pickUpDrop = async () => {};
  const returnFromCollection = driver.returnFromCollection.bind(driver);
  driver.returnFromCollection = async (start, signal) => {
    const returned = await returnFromCollection(start, signal);
    pickedUp = true;
    return returned;
  };

  const progress = [];
  const result = await driver.execute(
    { type: 'collect', block: 'sand', count: 1 },
    { signal: controller.signal, onProgress: (message) => progress.push(message) },
  );
  assert.ok(progress.includes('No reachable matching blocks remain; returning to where collection started.'));
  assert.equal(result.message, 'Collected requested items and returned to the starting point.');
  assert.deepEqual(bot.entity.position, new Vec3(0, 64, 0));
});

test('losing the collected items on the return trip fails the job', async (t) => {
  const { driver, bot, controller } = collectionFixture(t);
  const returnFromCollection = driver.returnFromCollection.bind(driver);
  driver.returnFromCollection = async (start, signal) => {
    const returned = await returnFromCollection(start, signal);
    bot.inventory.items = () => [];
    return returned;
  };
  await assert.rejects(
    driver.execute({ type: 'collect', block: 'sand', count: 1 }, { signal: controller.signal, onProgress() {} }),
    /Inventory fell below the requested quota during the return\. Inventory: 0\/1\. Returned to the starting point\./,
  );
});

test('mining deadline reserves recovery time and reports failure after returning from a pit', async (t) => {
  const { driver, bot, trips } = collectionFixture(t);
  driver.approach = async (_position, signal) => {
    bot.entity.position = new Vec3(3, 61, 0);
    await delay(10_000, undefined, { signal });
  };
  const harness = new Harness(driver, { jobTimeoutMs: 20 });
  t.after(() => harness.close());
  const owner = randomUUID();
  harness.acquire(owner);
  harness.start(owner, { type: 'collect', block: 'sand', count: 2 });
  await harness.task;
  assert.equal(harness.job.status, 'failed');
  assert.match(harness.job.message, /Collection timed out.*Inventory: 0\/2.*Returned/);
  assert.deepEqual(bot.entity.position, new Vec3(0, 64, 0));
  assert.deepEqual(trips.slice(-2), [
    { y: 64, canDig: false },
    { y: 64, canDig: true },
  ]);
});

test('takeover after the mining deadline cancels recovery without a digging fallback', async (t) => {
  const { driver, bot, controller, trips } = collectionFixture(t);
  driver.approach = async (_position, signal) => {
    bot.entity.position = new Vec3(3, 61, 0);
    await delay(10_000, undefined, { signal });
  };
  bot.pathfinder.goto = async () => {
    trips.push('walking');
    controller.abort(new Error('Player took control.'));
    throw controller.signal.reason;
  };
  await assert.rejects(
    driver.execute(
      { type: 'collect', block: 'sand', count: 2 },
      {
        signal: controller.signal,
        collectionTimeoutMs: 20,
        onProgress() {},
      },
    ),
    /Player took control/,
  );
  assert.deepEqual(trips, ['walking']);
});

test('storage inspection reopens a chest and sees items removed since the deposit', async (t) => {
  const { driver, contents, windows } = depositFixture(t);
  const signal = new AbortController().signal;
  await driver.execute({ type: 'deposit', item: 'oak_log', count: 8 }, { signal, onProgress() {} });
  const cached = driver.observe().containers[0];
  assert.equal(cached.items[0].count, 13);
  contents.oak_log = 5; // Another player takes the newly deposited logs.
  await driver.execute({ type: 'inspect_storage' }, { signal, onProgress() {} });
  assert.equal(driver.observe().containers[0].items[0].count, 5);
  assert.equal(windows.length, 2);
  assert.ok(driver.observe().containers[0].observedAt >= cached.observedAt);
});

test('fresh storage verification preserves a one-block waypoint after a 1.5-block chest approach', async (t) => {
  const { driver } = depositFixture(t);
  const signal = new AbortController().signal;
  await driver.execute({ type: 'deposit', item: 'oak_log', count: 8 }, { signal, onProgress() {} });
  const start = driver.bot.entity.position.clone();
  const initial = driver.observe();
  const objective = createObjective(
    {
      total: { item: 'oak_log', count: 25 },
      waypoint: { ...initial.player.position, name: 'base', dimension: initial.player.dimension, radius: 1 },
    },
    initial,
  );
  driver.walkIntoReach = async () => {
    driver.bot.entity.position = start.offset(1.5, 0, 0);
    assert.equal(objective.check(driver.observe()).checks.waypoint.met, false);
    return true;
  };
  driver.bot.pathfinder.goto = async (goal) => {
    assert.equal(goal.isEnd(start.floored().offset(1, 0, 0)), false, 'the adjacent block is outside the return goal');
    driver.bot.entity.position = new Vec3(goal.x, goal.y, goal.z);
  };
  await driver.execute({ type: 'inspect_storage' }, { signal, onProgress() {} });
  assert.equal(objective.check(driver.observe(), { totalRefreshed: true }).met, true);
});

test('storage inspection and task home return onto a bottom slab using its pathfinder landing node', async (t) => {
  const { driver } = depositFixture(t);
  const signal = new AbortController().signal;
  await driver.execute({ type: 'deposit', item: 'oak_log', count: 8 }, { signal, onProgress() {} });
  const { bot } = driver;
  const start = (bot.entity.position = new Vec3(0.5, 64.5, 0.5));
  const slab = start.floored();
  bot.entity.onGround = true;
  const blockAt = bot.blockAt;
  bot.blockAt = (position) =>
    position.equals(slab) ? { type: bot.registry.blocksByName.stone_slab.id } : blockAt(position);
  driver.walkIntoReach = async () => {
    bot.entity.position = start.offset(1.5, -0.5, 0);
    return true;
  };
  bot.pathfinder.goto = async (goal) => {
    const node = new Vec3(goal.x, goal.y, goal.z);
    assert.deepEqual(node, slab.offset(0, 1, 0), 'the landing node is above the slab');
    assert.equal(goal.isEnd(node.offset(1, 0, 0)), false, 'the adjacent block is outside the return goal');
    bot.entity.position = node.offset(0.5, -0.5, 0.5);
  };
  await driver.execute({ type: 'inspect_storage' }, { signal, onProgress() {} });
  assert.deepEqual(bot.entity.position, start);
  driver.homes[driver.identity()] = { x: start.x, y: start.y, z: start.z };
  bot.entity.position = start.offset(4, -0.5, 0);
  restrictTask(driver);
  await driver.execute({ type: 'home' }, { signal, onProgress() {} });
  assert.deepEqual(bot.entity.position, start);
});

test('handoff during storage opening prevents late reads and closes the window', async (t) => {
  const { driver } = depositFixture(t);
  const signal = new AbortController().signal;
  await driver.execute({ type: 'deposit', item: 'oak_log', count: 8 }, { signal, onProgress() {} });
  const cached = driver.observe().containers[0];
  let opened;
  const started = new Promise((resolve) => {
    opened = resolve;
  });
  let finishOpen;
  driver.bot.openContainer = () => {
    opened();
    return new Promise((resolve) => {
      finishOpen = resolve;
    });
  };
  const controller = new AbortController();
  const inspection = driver.execute({ type: 'inspect_storage' }, { signal: controller.signal, onProgress() {} });
  await started;
  controller.abort(new Error('Player took control.'));
  await assert.rejects(inspection, /Player took control/);
  let closed = false;
  finishOpen({
    containerItems() {
      assert.fail('No late container read after handoff');
    },
    close() {
      closed = true;
    },
  });
  await setImmediate();
  assert.equal(closed, true);
  assert.deepEqual(driver.observe().containers[0], cached);
});

test('adding a lower chest half rekeys one known inventory without doubling verification gains', async (t) => {
  const { driver, halves, inventory } = depositFixture(t);
  halves['2,64,0'] = 'single';
  delete halves['2,64,-1'];
  const upper = new Vec3(2, 64, 0);
  driver.recordContainer(upper, 'chest', { containerItems: () => [{ name: 'oak_log', count: 5 }] });
  const initial = driver.observe();
  const criteria = (count) =>
    createObjective({ collect: { block: 'oak_log', count }, deposit: { item: 'oak_log', count } }, initial);
  halves['2,64,0'] = 'left';
  halves['2,64,-1'] = 'right';
  inventory.oak_log += 8;
  const signal = new AbortController().signal;
  await driver.execute({ type: 'deposit', item: 'oak_log', count: 8 }, { signal, onProgress() {} });
  await driver.execute({ type: 'inspect_storage' }, { signal, onProgress() {} });
  const current = driver.observe();
  assert.equal(current.containers.length, 1);
  assert.equal(current.containers[0].items[0].count, 13);
  assert.equal(criteria(8).check(current).met, true);
  assert.equal(criteria(16).check(current).met, false);
});

test('merging two previously opened single chests preserves both starting baselines', async (t) => {
  const { driver, halves, inventory, contents, windows } = depositFixture(t);
  halves['2,64,0'] = 'single';
  halves['2,64,-1'] = 'single';
  driver.recordContainer(new Vec3(2, 64, 0), 'chest', { containerItems: () => [{ name: 'oak_log', count: 5 }] });
  driver.recordContainer(new Vec3(2, 64, -1), 'chest', { containerItems: () => [{ name: 'oak_log', count: 7 }] });
  const initial = driver.observe();
  const objective = (count) =>
    createObjective({ collect: { block: 'oak_log', count }, deposit: { item: 'oak_log', count } }, initial);
  halves['2,64,0'] = 'left';
  halves['2,64,-1'] = 'right';
  contents.oak_log = 12;
  inventory.oak_log += 8;
  const signal = new AbortController().signal;
  await driver.execute({ type: 'deposit', item: 'oak_log', count: 8 }, { signal, onProgress() {} });
  await driver.execute({ type: 'inspect_storage' }, { signal, onProgress() {} });
  const current = driver.observe();
  assert.equal(current.containers.length, 1);
  assert.equal(windows.length, 2, 'one deposit and one inspection of the shared inventory');
  assert.deepEqual(current.containers[0].firstSeen, [{ name: 'minecraft:oak_log', count: 12 }]);
  assert.equal(objective(8).check(current).met, true);
  assert.equal(objective(16).check(current).met, false);
});

test('a chest first opened during the task keeps its old-stock baseline when merged with starting storage', async (t) => {
  const { driver, halves, inventory, contents } = depositFixture(t);
  halves['2,64,0'] = 'single';
  halves['2,64,-1'] = 'single';
  driver.recordContainer(new Vec3(2, 64, 0), 'chest', { containerItems: () => [{ name: 'oak_log', count: 5 }] });
  const initial = driver.observe();
  const objective = (count) =>
    createObjective({ collect: { block: 'oak_log', count }, deposit: { item: 'oak_log', count } }, initial);
  // The second chest's eight old logs are discovered only after the task baseline was established.
  driver.recordContainer(new Vec3(2, 64, -1), 'chest', { containerItems: () => [{ name: 'oak_log', count: 8 }] });
  contents.oak_log = 8;
  inventory.oak_log += 8;
  driver.bot.entity.position = new Vec3(2, 64, -2);
  const signal = new AbortController().signal;
  await driver.execute({ type: 'deposit', item: 'oak_log', count: 8 }, { signal, onProgress() {} });
  halves['2,64,0'] = 'left';
  halves['2,64,-1'] = 'right';
  contents.oak_log = 21; // Five old logs + eight old logs + eight new logs.
  await driver.execute({ type: 'inspect_storage' }, { signal, onProgress() {} });
  const current = driver.observe();
  assert.equal(current.containers.length, 1);
  assert.equal(objective(8).check(current).met, true);
  const tooMany = objective(16).check(current);
  assert.equal(tooMany.checks.deposit.storedAdditional, 8);
  assert.equal(tooMany.met, false);
});

test('a barrel at a former chest-half coordinate is inspected and counted as separate storage', async (t) => {
  const { driver, halves, inventory, contentsByPosition } = depositFixture(t);
  halves['2,64,0'] = 'single';
  delete halves['2,64,-1'];
  driver.recordContainer(new Vec3(2, 64, 0), 'chest', { containerItems: () => [{ name: 'oak_log', count: 5 }] });
  halves['2,64,0'] = 'left';
  halves['2,64,-1'] = 'right';
  const signal = new AbortController().signal;
  await driver.execute({ type: 'inspect_storage' }, { signal, onProgress() {} });
  const objective = createObjective(
    { collect: { block: 'oak_log', count: 8 }, deposit: { item: 'oak_log', count: 8 } },
    driver.observe(),
  );
  halves['2,64,0'] = 'barrel';
  halves['2,64,-1'] = 'single';
  contentsByPosition['2,64,0'] = { oak_log: 0 };
  contentsByPosition['2,64,-1'] = { oak_log: 5 };
  inventory.oak_log += 8;
  driver.bot.entity.position = new Vec3(3, 64, 0);
  await driver.execute({ type: 'deposit', item: 'oak_log', count: 8 }, { signal, onProgress() {} });
  await driver.execute({ type: 'inspect_storage' }, { signal, onProgress() {} });
  const current = driver.observe();
  assert.equal(current.containers.length, 2);
  assert.deepEqual(
    current.containers.map((container) => container.members.length),
    [1, 1],
  );
  assert.equal(objective.check(current).checks.deposit.storedAdditional, 8);
  assert.equal(objective.check(current).met, true);
});

test('a deposit names its container and the live contents read just before it, including when the chest fills', async (t) => {
  const { driver } = depositFixture(t, { capacity: 15, start: new Vec3(0.5, 64, -1.5) });
  const signal = new AbortController().signal;
  const result = await driver.execute({ type: 'deposit', item: 'oak_log', count: 4 }, { signal, onProgress() {} });
  assert.deepEqual(result.container, {
    name: 'minecraft:chest',
    x: 2,
    y: 64,
    z: -1,
    before: [{ name: 'minecraft:oak_log', count: 5 }],
  });
  await assert.rejects(
    driver.execute({ type: 'deposit', item: 'oak_log', count: 16 }, { signal, onProgress() {} }),
    (error) => {
      assert.match(error.message, /is full; deposited 6 of 16/);
      assert.deepEqual(error.container, {
        name: 'minecraft:chest',
        x: 2,
        y: 64,
        z: -1,
        before: [{ name: 'minecraft:oak_log', count: 9 }],
      });
      return true;
    },
  );
});

test('scoped storage inspection reopens only the requested chest, so a distant unrelated container cannot fail it', async (t) => {
  const { driver, halves, contents, windows } = depositFixture(t);
  const signal = new AbortController().signal;
  await driver.execute({ type: 'deposit', item: 'oak_log', count: 8 }, { signal, onProgress() {} });
  // A barrel opened earlier in the session, 40 blocks away.
  halves['50,64,0'] = 'barrel';
  driver.recordContainer(new Vec3(50, 64, 0), 'barrel', { containerItems: () => [] });
  driver.bot.entity.position = new Vec3(10, 64, 0);
  await assert.rejects(
    driver.execute({ type: 'inspect_storage' }, { signal, onProgress() {} }),
    /all previously opened containers to be within 16 blocks/,
  );
  contents.oak_log = 5; // Another player takes the deposited logs.
  driver.bot.entity.position = new Vec3(10, 64, 0);
  const opened = windows.length;
  // Either half of the double chest selects the one shared inventory.
  const result = await driver.execute(
    {
      type: 'inspect_storage',
      containers: [
        { x: 2, y: 64, z: 0 },
        { x: 2, y: 64, z: -1 },
      ],
    },
    { signal, onProgress() {} },
  );
  assert.equal(result.message, 'Refreshed the requested storage from the server.');
  assert.equal(windows.length, opened + 1);
  const chest = driver.observe().containers.find((container) => container.x === 2);
  assert.deepEqual(chest.items, [{ name: 'minecraft:oak_log', count: 5 }]);
  assert.ok(driver.bot.entity.position.distanceTo(new Vec3(10, 64, 0)) <= 2);
  await assert.rejects(
    driver.execute({ type: 'inspect_storage', containers: [{ x: 50, y: 64, z: 0 }] }, { signal, onProgress() {} }),
    /requested containers to be within 16 blocks; the barrel at 50 64 0 is farther/,
  );
});

test('scoped storage inspection refuses unknown positions and never substitutes cached contents', async (t) => {
  const { driver, halves } = depositFixture(t, { start: new Vec3(0.5, 64, -1.5) });
  const signal = new AbortController().signal;
  await driver.execute({ type: 'deposit', item: 'oak_log', count: 8 }, { signal, onProgress() {} });
  const cached = driver.observe().containers[0];
  halves['4,64,4'] = 'barrel';
  await assert.rejects(
    driver.execute({ type: 'inspect_storage', containers: [{ x: 4, y: 64, z: 4 }] }, { signal, onProgress() {} }),
    /4 64 4 has not been opened in this session/,
  );
  const blockAt = driver.bot.blockAt;
  driver.bot.blockAt = (position) =>
    position.x === 0 && position.y === 64 && position.z === 0 ? { name: 'stone', position } : blockAt(position);
  await assert.rejects(
    driver.execute({ type: 'inspect_storage', containers: [{ x: 0, y: 64, z: 0 }] }, { signal, onProgress() {} }),
    /no chest or barrel at 0 64 0/,
  );
  driver.bot.blockAt = blockAt;
  // A requested chest whose lid is blocked fails rather than reporting its last contents.
  driver.bot.openContainer = () => new Promise(() => {});
  driver.containerTimeoutMs = 20;
  await assert.rejects(
    driver.execute({ type: 'inspect_storage', containers: [{ x: 2, y: 64, z: -1 }] }, { signal, onProgress() {} }),
    /did not open/,
  );
  assert.deepEqual(
    driver.observe().containers.find((container) => container.x === 2),
    cached,
  );
});

// packages/planners/test/scene-tools.test.js runs the spatial scene queries on this observation's threats.
test('real bot observation includes threat coordinates', async (t) => {
  const bot = new EventEmitter();
  Object.assign(bot, {
    registry: minecraftData('1.21.1'),
    entity: { position: new Vec3(0, 64, 0) },
    entities: {
      zombie: { name: 'zombie', position: new Vec3(3, 64, 4) },
      skeleton: { name: 'skeleton', position: new Vec3(6, 64, 8) },
      distant: { name: 'creeper', position: new Vec3(100, 64, 0) },
      passive: { name: 'cow', position: new Vec3(1, 64, 0) },
    },
    username: 'Test',
    player: { uuid: randomUUID() },
    game: { dimension: 'overworld' },
    health: 20,
    food: 20,
    inventory: { items: () => [] },
    pathfinder: { setMovements() {}, setGoal() {} },
    findBlocks: () => [],
    clearControlStates() {},
    deactivateItem() {},
    stopDigging() {},
    quit: () => bot.emit('end', 'Closed'),
  });
  const driver = new MineflayerDriver(bot, { host: 'fixture', port: 25565 }, {}, 'unused');
  t.after(() => driver.close());
  const state = driver.observe();
  assert.deepEqual(state.threats, [
    { type: 'minecraft:zombie', distance: 5, x: 3, y: 64, z: 4 },
    { type: 'minecraft:skeleton', distance: 10, x: 6, y: 64, z: 8 },
  ]);
});

test('observations report the nearest blocks of each kind, not only the dirt underfoot', () => {
  // Seen on a CPU-model pre-check: the 24 nearest matching blocks of a superflat world were all dirt, so the planner
  // never saw the oak logs it was asked to collect or the crafting table beside it.
  const registry = minecraftData('1.21.1');
  const world = new Map();
  for (let x = -3; x <= 3; x++) for (let z = -3; z <= 3; z++) world.set(`${x},63,${z}`, 'dirt');
  world.set('5,64,0', 'oak_log');
  world.set('5,65,0', 'oak_log');
  world.set('0,64,3', 'crafting_table');
  const bot = new EventEmitter();
  Object.assign(bot, {
    registry,
    entity: { position: new Vec3(0.5, 64, 0.5) },
    entities: {},
    username: 'Test',
    player: { uuid: randomUUID() },
    game: { dimension: 'overworld' },
    health: 20,
    food: 20,
    inventory: { items: () => [] },
    pathfinder: { setMovements() {}, setGoal() {} },
    // Like mineflayer: the nearest `count` blocks matching any of the given ids, within maxDistance.
    findBlocks: ({ matching, maxDistance, count }) =>
      [...world]
        .filter(([, name]) => [matching].flat().includes(registry.blocksByName[name].id))
        .map(([key]) => new Vec3(...key.split(',').map(Number)))
        .filter((position) => position.distanceTo(bot.entity.position) <= maxDistance)
        .sort((a, b) => a.distanceTo(bot.entity.position) - b.distanceTo(bot.entity.position))
        .slice(0, count),
    blockAt: (position) => ({ name: world.get(`${position.x},${position.y},${position.z}`) ?? 'air', position }),
    quit: () => bot.emit('end', 'Closed'),
  });
  const driver = new MineflayerDriver(bot, { host: 'fixture', port: 25565 }, {}, 'unused');
  const { blocks } = driver.observe();
  const named = (name) => blocks.filter((block) => block.name === `minecraft:${name}`);
  assert.equal(named('oak_log').length, 2);
  assert.deepEqual(named('crafting_table'), [{ name: 'minecraft:crafting_table', x: 0, y: 64, z: 3 }]);
  assert.equal(named('dirt').length, 3);
  assert.equal(blocks.length, 6);
  const distances = blocks.map((block) => new Vec3(block.x, block.y, block.z).distanceTo(bot.entity.position));
  assert.deepEqual(
    distances,
    [...distances].sort((a, b) => a - b),
  );
});

function restrictTask(driver, options = {}) {
  driver.setControlled(true, { home: { x: 0, y: 64, z: 0 }, radius: 16, protect: [], ...options });
}

function oakPlot(bot, logs, { floor = 63, floorAt = () => floor, leaves = () => false } = {}) {
  bot.blockAt = (position) => {
    let name = 'air';
    if (position.y <= floorAt(position)) name = 'dirt';
    else if (logs.some((p) => p.equals(position))) name = 'oak_log';
    else if (leaves(position)) name = 'oak_leaves';
    return {
      name,
      position,
      type: bot.registry.blocksByName[name].id,
      boundingBox: name === 'air' ? 'empty' : 'block',
    };
  };
}

function canopyCorner(t, { pit, stuckAgain, cancel, noPlot, blockedStep, slabs } = {}) {
  const { driver, bot, controller, movements } = collectionFixture(t);
  const trunk = new Vec3(8, 64, 0);
  restrictTask(driver, noPlot ? {} : { plot: { min: trunk, max: trunk.offset(0, 3, 0) } });
  bot.entity.position = new Vec3(6.268, 64, -2.3);
  bot.entity.onGround = true;
  oakPlot(bot, [], {
    leaves: (p) => !slabs && p.x >= 6 && p.y === 65 && p.z >= -2,
    floorAt: (p) => (pit && p.x === 5 ? 60 : 63),
  });
  if (slabs) {
    const blockAt = bot.blockAt;
    bot.blockAt = (p) => {
      const block = blockAt(p);
      if (p.y !== 63) return block;
      return {
        ...block,
        name: 'stone_slab',
        type: bot.registry.blocksByName.stone_slab.id,
        shapes: [[0, 0, 0, 1, p.x === 5 ? 0.5 : 1, 1]],
      };
    };
  }
  const trips = [];
  bot.pathfinder.goto = async (goal) => {
    assert.equal(movements().canDig, false);
    trips.push([goal.x, goal.y, goal.z]);
    if (trips.length === 1 || (stuckAgain && trips.length === 3)) throw new StuckError(bot.entity.position);
    if (blockedStep) return;
    bot.entity.position = new Vec3(goal.x, goal.y, goal.z);
    if (cancel) controller.abort(new Error('Player took control.'));
  };
  return { trips, walk: () => driver.returnFromCollection(new Vec3(0.5, 64, 0.5), controller.signal) };
}

test('a stalled plot return can step around a canopy once without digging', async (t) => {
  for (const stuckAgain of [false, true]) {
    const { trips, walk } = canopyCorner(t, { stuckAgain });
    const result = await walk();
    if (stuckAgain) assert.match(result, /Could not return.*Stuck at 5 64 -3/);
    else assert.equal(result, null);
    assert.deepEqual(trips, [
      [0, 64, 0],
      [5, 64, -3],
      [0, 64, 0],
    ]);
  }
});

function pileCorner(t, fault) {
  const { driver, bot, controller, movements } = collectionFixture(t);
  // Replay the head-height log that blocked the return to storage in criteria-total-stale.
  bot.entity.position = new Vec3(2330.167, -60, 2.3);
  bot.entity.onGround = true;
  oakPlot(bot, [new Vec3(2330, -59, 1)], { floor: -61 });
  const trips = [];
  bot.pathfinder.goto = async (goal) => {
    trips.push([goal.x, goal.y, goal.z, movements().canDig]);
    if (trips.length === 1 || (fault === 'stuck' && trips.length === 3)) throw new StuckError(bot.entity.position);
    if (trips.length === 2) {
      if (fault === 'step') throw new Error('No route');
      if (fault === 'cancel') controller.abort(new Error('Player took control.'));
    }
    bot.entity.position = new Vec3(goal.x + 0.5, goal.y, goal.z + 0.5);
  };
  return { trips, walk: () => driver.returnFromCollection(new Vec3(2336.5, -60, 0.5), controller.signal) };
}

test('a normal collection can round the corner of the remaining logs before trying to dig out', async (t) => {
  const { trips, walk } = pileCorner(t);
  assert.equal(await walk(), null);
  assert.deepEqual(trips, [
    [2336, -60, 0, false],
    [2331, -60, 2, false],
    [2336, -60, 0, false],
  ]);
});

test('a failed ordinary collection detour can dig out, but player takeover prevents that fallback', async (t) => {
  for (const fault of ['step', 'stuck']) {
    const { trips, walk } = pileCorner(t, fault);
    assert.equal(await walk(), null);
    assert.deepEqual(
      trips.map((trip) => trip[3]),
      fault === 'step' ? [false, false, true] : [false, false, false, true],
    );
  }
  const { trips, walk } = pileCorner(t, 'cancel');
  await assert.rejects(walk(), /Player took control/);
  assert.deepEqual(trips, [
    [2336, -60, 0, false],
    [2331, -60, 2, false],
  ]);
});

test('a restricted detour needs a marked plot and clear footing, and reports the original stall if blocked', async (t) => {
  for (const options of [{ pit: true }, { noPlot: true }, { blockedStep: true }]) {
    const { trips, walk } = canopyCorner(t, options);
    assert.match(await walk(), /Stuck at 6 64 -3/);
    assert.equal(trips.length, options.blockedStep ? 2 : 1);
  }
});

test('a plot return respects takeover during a detour', async (t) => {
  const interrupted = canopyCorner(t, { cancel: true });
  await assert.rejects(interrupted.walk(), /Player took control/);
  assert.deepEqual(interrupted.trips, [
    [0, 64, 0],
    [5, 64, -3],
  ]);
});

test('a plot detour prefers level ground even when the closer half slab shares its block type', async (t) => {
  const { trips, walk } = canopyCorner(t, { slabs: true });
  assert.equal(await walk(), null);
  assert.deepEqual(trips[1], [6, 64, -2]);
});

test('task harvest only tries unprotected marked logs and never digs under the player or to walk', async (t) => {
  const { driver, bot, controller, movements } = collectionFixture(t, { material: 'oak_log' });
  const min = { x: 0, y: 63, z: 0 };
  const skip = { x: 1, y: 63, z: 0 };
  restrictTask(driver, { plot: { min, max: { ...min, x: 2 } }, protect: [{ min: skip, max: skip }] });
  const touched = [];
  const dig = bot.dig;
  bot.pathfinder.goto = async (goal) => {
    assert.equal(movements().canDig, false);
    const { x, y, z } = goal.goals?.[0] ?? goal;
    bot.entity.position = new Vec3(x, y, z);
  };
  oakPlot(
    bot,
    [0, 1, 2].map((x) => new Vec3(x, 63, 0)),
    { floor: 62 },
  );
  bot.findBlocks = () => assert.fail('must not search outside the marked plot');
  bot.dig = async (block) => {
    assert.equal(movements().canDig, false);
    touched.push(block.position.x);
    await dig();
  };
  await driver.execute(
    { type: 'collect', block: 'minecraft:oak_log', count: 1 },
    { signal: controller.signal, onProgress() {} },
  );
  assert.deepEqual(touched, [2]);
});

test('a plot cut needs a pickup route even when an axe can reach the trunk', async (t) => {
  const { driver, bot, controller, movements, digs } = collectionFixture(t, { material: 'oak_log' });
  restrictTask(driver, { plot: { min: { x: 2, y: 64, z: 0 }, max: { x: 6, y: 67, z: 0 } } });
  // The first oak has leaves at head height on every side. The next has an opening
  // but the route is blocked. Only the high log over open ground can be picked up.
  const logs = [new Vec3(2, 64, 0), new Vec3(3, 64, 0), new Vec3(6, 67, 0)];
  oakPlot(bot, logs, { leaves: (p) => p.y === 65 && Math.abs(p.x - 2) + Math.abs(p.z) === 1 });
  const visited = [];
  bot.pathfinder.goto = async (goal) => {
    assert.equal(movements().canDig, false);
    const { x, y, z } = goal.goals?.[0] ?? goal;
    visited.push([x, y]);
    if (x === 4) throw new Error('NoPath');
    bot.entity.position = new Vec3(x + 0.5, y, z + 0.5);
  };
  const dig = bot.dig;
  bot.dig = async (block) => {
    assert.ok(block.position.equals(logs[2]));
    await dig();
  };
  await driver.execute(
    { type: 'collect', block: 'minecraft:oak_log', count: 1 },
    { signal: controller.signal, onProgress() {} },
  );
  assert.equal(digs.length, 1);
  assert.deepEqual(visited.slice(0, 2), [
    [4, 64],
    [6, 64],
  ]);
  assert.equal(visited.at(-1)[0], 0);
});

for (const dy of [1, -1]) {
  test(`a plot harvest walks onto a log's landing one block ${dy > 0 ? 'up' : 'down'} after the cut`, async (t) => {
    const { driver, bot, controller, movements } = collectionFixture(t, { material: 'oak_log' });
    const target = new Vec3(6, 64 + dy, 0);
    restrictTask(driver, { plot: { min: target, max: target } });
    const logs = [target];
    oakPlot(bot, logs, { floorAt: (p) => (p.x === target.x && p.z === target.z ? target.y - 1 : 63) });
    let pickedUp = false;
    bot.inventory.items = () => (pickedUp ? [{ name: 'oak_log', count: 1, slot: 36 }] : []);
    bot.dig = async ({ position }) => {
      assert.ok(position.equals(logs.shift()));
      assert.equal(bot.entity.position.y, 64);
      assert.equal(bot.entity.position.distanceTo(target), Math.SQRT2);
    };
    bot.pathfinder.goto = async (goal) => {
      assert.equal(movements().canDig, false);
      const { x, y, z } = goal.goals?.[0] ?? goal;
      bot.entity.position = new Vec3(x, y, z);
      if (!logs.length && bot.entity.position.equals(target)) pickedUp = true;
    };
    await driver.execute(
      { type: 'collect', block: 'minecraft:oak_log', count: 1 },
      { signal: controller.signal, onProgress() {} },
    );
    assert.ok(pickedUp);
    assert.deepEqual(bot.entity.position, new Vec3(0, 64, 0));
  });
}

test('a two-high stack leaves room for each pickup without cutting a protected or unapproved cap', async (t) => {
  for (const mode of ['open', 'protected', 'outside']) {
    const { driver, bot, controller, movements } = collectionFixture(t, { material: 'oak_log' });
    const lower = new Vec3(5, 64, 0);
    const upper = lower.offset(0, 1, 0);
    const logs = [lower, upper];
    restrictTask(driver, {
      plot: { min: lower, max: mode === 'outside' ? lower : upper },
      protect: mode === 'protected' ? [{ min: upper, max: upper }] : [],
    });
    oakPlot(bot, logs);
    const cuts = [];
    const dig = bot.dig;
    bot.dig = async ({ position }) => {
      cuts.push(position.y);
      logs.splice(
        logs.findIndex((p) => p.equals(position)),
        1,
      );
      await dig();
    };
    bot.pathfinder.goto = async (goal) => {
      assert.equal(movements().canDig, false);
      const { x, y, z } = goal.goals?.[0] ?? goal;
      bot.entity.position = new Vec3(x, y, z);
    };
    await driver.execute(
      { type: 'collect', block: 'minecraft:oak_log', count: mode === 'open' ? 2 : 1 },
      { signal: controller.signal, onProgress() {} },
    );
    assert.deepEqual(cuts, mode === 'open' ? [65, 64] : [64], mode);
    if (mode !== 'open') assert.deepEqual(logs, [upper]);
  }
});

test('a raised log needs room both to jump and to stand after cutting', async (t) => {
  const { driver, bot, controller, digs, trips } = collectionFixture(t, { material: 'oak_log' });
  const target = new Vec3(6, 65, 0);
  restrictTask(driver, { plot: { min: target, max: target } });
  for (const ceiling of ['jump', 'landing']) {
    const atLog = (p) => p.x === target.x && p.z === target.z;
    oakPlot(bot, [target], {
      floorAt: (p) => (atLog(p) ? 64 : 63),
      leaves: (p) => p.y === 66 && atLog(p) === (ceiling === 'landing'),
    });
    await assert.rejects(
      driver.execute(
        { type: 'collect', block: 'minecraft:oak_log', count: 1 },
        { signal: controller.signal, onProgress() {} },
      ),
      /No more reachable oak logs/,
    );
  }
  assert.deepEqual(digs, []);
  assert.deepEqual(trips, []);
});

test('a watched plot approach retries a slow path and rechecks the upper log after the lower one falls', async (t) => {
  const { driver, bot, controller } = collectionFixture(t, { material: 'oak_log' });
  const trunk = [new Vec3(12, 64, 0), new Vec3(12, 65, 0)];
  restrictTask(driver, { plot: { min: trunk[0], max: trunk[1] } });
  // The upper block is closer from this ledge, but the canopy blocks a jump onto the stump.
  bot.entity.position = new Vec3(0, 65, 0);
  oakPlot(bot, trunk, { leaves: (p) => p.y === 66 });
  const dig = bot.dig;
  const cuts = [];
  bot.dig = async ({ position }) => {
    assert.ok(position.equals(trunk.shift()));
    cuts.push(position.y);
    await dig();
  };
  let attempts = 0;
  bot.pathfinder.goto = async (goal) => {
    if (goal.goals) {
      attempts++;
      if (attempts === 1) throw new Error('Took to long to decide path');
    }
    const { x, y, z } = goal.goals?.[0] ?? goal;
    bot.entity.position = new Vec3(x, y, z);
  };
  await driver.execute(
    { type: 'collect', block: 'minecraft:oak_log', count: 2 },
    { signal: controller.signal, onProgress() {} },
  );
  assert.ok(attempts >= 2);
  assert.deepEqual(cuts, [64, 65]);
});

test('a plot harvest retries a stuck approach once from the next tree', async (t) => {
  for (const stillStuck of [false, true]) {
    const { driver, bot, controller, movements } = collectionFixture(t, { material: 'oak_log' });
    const logs = [new Vec3(4, 64, 0), new Vec3(10, 64, 0)];
    restrictTask(driver, { plot: { min: logs[0], max: logs[1] } });
    oakPlot(bot, logs);
    const visits = [];
    bot.pathfinder.goto = async (goal) => {
      assert.equal(movements().canDig, false);
      const { x, y, z } = goal.goals?.[0] ?? goal;
      if (goal.goals) {
        visits.push(x);
        if (x === 5 && (stillStuck || visits.length === 1)) throw new StuckError(bot.entity.position);
      }
      bot.entity.position = new Vec3(x, y, z);
    };
    const dig = bot.dig;
    bot.dig = async ({ position }) => {
      assert.ok(position.equals(logs.pop()));
      await dig();
    };
    const run = driver.execute(
      { type: 'collect', block: 'minecraft:oak_log', count: 2 },
      { signal: controller.signal, onProgress() {} },
    );
    if (stillStuck) await assert.rejects(run, /Gathered 1 of 2/);
    else await run;
    assert.deepEqual(visits, [5, 11, 5]);
    assert.equal(logs.length, stillStuck ? 1 : 0);
    assert.deepEqual(bot.entity.position, new Vec3(0, 64, 0));
  }
});

test('a plot harvest steps off the last log after climbing onto it to collect the top one', async (t) => {
  const { driver, bot, controller, movements, digs } = collectionFixture(t, { material: 'oak_log' });
  const bottom = new Vec3(6, 64, 0);
  const top = bottom.offset(0, 1, 0);
  const trunk = [bottom, top];
  restrictTask(driver, { plot: { min: bottom, max: top } });
  bot.entity.position = new Vec3(0, 65, 0);
  oakPlot(bot, trunk, { floorAt: (p) => (p.x === 0 ? 64 : 63) });
  let stoodOnStump = false;
  const dig = bot.dig;
  bot.dig = async ({ position }) => {
    assert.ok(!position.equals(bot.entity.position.floored().offset(0, -1, 0)));
    assert.ok(position.equals(trunk.pop()));
    await dig();
  };
  bot.pathfinder.goto = async (goal) => {
    assert.equal(movements().canDig, false);
    const { x, y, z } = goal.goals?.[0] ?? goal;
    bot.entity.position = new Vec3(x, y, z);
    if (trunk.length === 1 && bot.entity.position.equals(top)) stoodOnStump = true;
  };
  await driver.execute(
    { type: 'collect', block: 'minecraft:oak_log', count: 2 },
    { signal: controller.signal, onProgress() {} },
  );
  assert.ok(stoodOnStump);
  assert.equal(digs.length, 2);
  assert.deepEqual(bot.entity.position, new Vec3(0, 65, 0));
});

test('cancelling a watched approach stops the plot harvest before the first dig', async (t) => {
  const { driver, bot, controller, digs } = collectionFixture(t, { material: 'oak_log' });
  const target = new Vec3(12, 64, 0);
  restrictTask(driver, { plot: { min: target, max: target } });
  oakPlot(bot, [target]);
  let attempts = 0;
  bot.pathfinder.goto = async () => {
    attempts++;
    controller.abort(new Error('Player took control.'));
  };
  await assert.rejects(
    driver.execute(
      { type: 'collect', block: 'minecraft:oak_log', count: 1 },
      { signal: controller.signal, onProgress() {} },
    ),
    /Player took control/,
  );
  assert.equal(attempts, 1);
  assert.deepEqual(digs, []);
});

test('a takeover while facing a plot log prevents the native dig from starting', async (t) => {
  const { driver, bot, controller, digs } = collectionFixture(t, { material: 'oak_log' });
  const tree = new Vec3(1, 64, 0);
  restrictTask(driver, { plot: { min: tree, max: tree } });
  oakPlot(bot, [tree]);
  bot.lookAt = async (point) => {
    assert.deepEqual(point, tree.offset(0.5, 0.5, 0.5));
    controller.abort(new Error('Player took control.'));
  };
  await assert.rejects(
    driver.execute(
      { type: 'collect', block: 'minecraft:oak_log', count: 1 },
      { signal: controller.signal, onProgress() {} },
    ),
    /Player took control/,
  );
  assert.deepEqual(digs, []);
});

test('a plot log out of reach after the look costs no cut', async (t) => {
  const { driver, bot, controller, digs } = collectionFixture(t, { material: 'oak_log' });
  const tree = new Vec3(1, 64, 0);
  restrictTask(driver, { plot: { min: tree, max: tree } });
  oakPlot(bot, [tree]);
  bot.canDigBlock = (block) => block.position.distanceTo(bot.entity.position) < 5;
  bot.lookAt = async () => {
    bot.entity.position = new Vec3(-5, 64, 0);
  };
  driver.returnFromCollection = async () => null;
  await assert.rejects(
    driver.execute({ type: 'collect', block: 'minecraft:oak_log', count: 1 }, { signal: controller.signal }),
    /No more reachable oak logs/,
  );
  assert.deepEqual(digs, []);
});

test('a changed landing needs a fresh approach before spending the only cut', async (t) => {
  const { driver, bot, controller, digs } = collectionFixture(t, { material: 'oak_log' });
  const tree = new Vec3(1, 64, 0);
  restrictTask(driver, { plot: { min: tree, max: tree } });
  let floor = 63;
  oakPlot(bot, [tree], { floorAt: () => floor });
  const landed = [];
  driver.approachPlotLog = async (_, landing) => {
    landed.push(landing.y);
    return true;
  };
  bot.lookAt = async () => {
    floor = 59;
  };
  driver.pickUpDrop = async () => {};
  await driver.execute({ type: 'collect', block: 'minecraft:oak_log', count: 1 }, { signal: controller.signal });
  assert.deepEqual(landed, [64, 60]);
  assert.equal(digs.length, 1);
});

for (const collector of ['unknown', 'bot', 'other'])
  test(`marked harvest with an old stack picked up by ${collector}`, async (t) => {
    const { driver, bot, controller } = collectionFixture(t, { material: 'oak_log' });
    const tree = new Vec3(1, 64, 0);
    restrictTask(driver, { plot: { min: tree, max: tree } });
    oakPlot(bot, [tree]);
    bot.entities[5] = {
      id: 5,
      name: 'item',
      position: tree.offset(1, 0, 0),
      getDroppedItem: () => ({ name: 'oak_log', count: 1 }),
    };
    const dig = bot.dig;
    bot._client = new EventEmitter();
    bot.entity.id = 3;
    bot.dig = async (_, look) => {
      assert.equal(look, 'ignore');
      if (collector !== 'unknown')
        bot._client.emit('collect', {
          collectedEntityId: 5,
          collectorEntityId: collector === 'bot' ? 3 : 4,
          pickupItemCount: 1,
        });
      delete bot.entities[5];
      await dig();
    };
    driver.pickUpDrop = async () => {};
    const run = driver.execute(
      { type: 'collect', block: 'minecraft:oak_log', count: 1 },
      { signal: controller.signal, onProgress() {} },
    );
    if (collector === 'other') await run;
    else await assert.rejects(run, /Loose logs/);
    assert.equal(bot._client.listenerCount('collect'), 0);
  });

test('a plot harvest revisits late drops at cut sites without spending extra cuts', async (t) => {
  const { driver, bot, controller, movements } = collectionFixture(t, { material: 'oak_log' });
  const cell = (x) => new Vec3(x, 64, 0);
  restrictTask(driver, {
    plot: { min: cell(2), max: cell(10) },
    protect: [{ min: cell(2), max: cell(2) }],
  });
  let cuts = 0,
    held = 0,
    seeking = false;
  const followed = [];
  const logs = [cell(3), cell(7)];
  oakPlot(bot, logs);
  bot.inventory.items = () => [{ name: 'oak_log', count: held, slot: 36 }];
  bot.dig = async () => {
    cuts++;
    seeking = true;
    logs.shift();
  };
  const drop = (x) => ({
    id: x,
    name: 'item',
    position: cell(x).offset(0.4, 0, 0.4),
    getDroppedItem: () => ({ name: 'oak_log' }),
  });
  bot.entities[3] = drop(3);
  // A drop can bounce one block outside the box. Skip the old stack at x=3, the protected log at x=2
  // and the distant one at x=10, even when the player has walked to the far edge.
  driver.pickUpDrop = async () => {
    bot.entity.position = cell(-15);
    bot.entities = {
      2: drop(2),
      3: drop(3),
      10: drop(10),
      ...(cuts === 1 && { 4: { ...drop(4), position: cell(4).offset(0.4, 0, 1.4) } }),
    };
  };
  bot.pathfinder.goto = async (goal) => {
    assert.equal(movements().canDig, false);
    if (goal.x && seeking) followed.push(goal.x);
    bot.entity.position = goal.goals ? cell(2) : new Vec3(goal.x, goal.y, goal.z);
    if (goal.x === 4 && seeking && cuts === 1) {
      held++;
      delete bot.entities[4];
    }
  };
  const collect = () =>
    driver.execute(
      { type: 'collect', block: 'minecraft:oak_log', count: 1 },
      { signal: controller.signal, onProgress() {} },
    );
  await collect();
  assert.equal(held, 1);
  assert.equal(cuts, 1);
  seeking = false;
  logs.unshift(cell(3));
  await assert.rejects(collect(), /Gathered 0 of 1 new oak log\..*cut limit/);
  assert.equal(cuts, 2);
  assert.deepEqual(followed, [4]);
});

test('a plot with no accessible pickup reports the shortfall without touching nearby loose logs', async (t) => {
  const { driver, bot, controller, digs, trips } = collectionFixture(t, { material: 'oak_log', held: 4 });
  const tree = new Vec3(3, 64, 0);
  restrictTask(driver, { plot: { min: tree, max: tree } });
  bot.blockAt = (p) => ({
    type: bot.registry.blocksByName[p.equals(tree) ? 'oak_log' : 'oak_leaves'].id,
    boundingBox: 'block',
  });
  bot.entities = {
    4: { id: 4, name: 'item', position: tree.clone(), getDroppedItem: () => ({ name: 'oak_log' }) },
  };
  await assert.rejects(
    driver.execute(
      { type: 'collect', block: 'minecraft:oak_log', count: 8 },
      { signal: controller.signal, onProgress() {} },
    ),
    /Gathered 0 of 8 new oak logs.*clear route under the leaves/,
  );
  assert.deepEqual(digs, []);
  assert.deepEqual(trips, []);
});

test('bot rejects paths beyond the marked radius and stops immediately on displacement', (t) => {
  const { driver, bot } = collectionFixture(t);
  restrictTask(driver);
  const cost = driver.movements.exclusionAreasStep.at(-1);
  assert.equal(cost({ position: new Vec3(15, 64, -15) }), 0);
  assert.equal(cost({ position: new Vec3(16, 64, -15) }), Infinity);
  const { signal } = driver.controlController;
  bot.entity.position.x = -15.1;
  bot.emit('move');
  assert.equal(signal.aborted, true);
  assert.match(signal.reason.message, /boundary/);
});

test('a blocked line of sight shields the guard, unknown visibility stays conservative', (t) => {
  const { driver, bot } = collectionFixture(t);
  restrictTask(driver);
  const mob = { name: 'zombie', position: new Vec3(3, 64, 0), height: 1.9 };
  bot.entities[1] = mob;
  assert.equal(driver.observe().threats[0].visible, true);
  bot.world = { raycast: (_eye, _direction, max, match) => max > 2 && match({ boundingBox: 'block' }) };
  assert.equal(driver.observe().threats[0].visible, false);
  bot.world.raycast = () => null;
  assert.equal(driver.observe().threats[0].visible, true);
});

test('task storage never substitutes the nearest chest or trusts a changed window', async (t) => {
  const { driver, windows, halves, batches } = depositFixture(t, { start: new Vec3(0, 64, 0) });
  const p = { x: 3, y: 64, z: 0 };
  const { signal } = new AbortController();
  restrictTask(driver, { storage: p });
  const deposit = { type: 'deposit', item: 'minecraft:oak_log', count: 2 };
  await assert.rejects(driver.deposit(deposit, signal), /gone/);
  await assert.rejects(driver.withdraw({ ...deposit, type: 'withdraw' }, signal), /gone/);
  assert.equal(windows.length, 0);
  halves['3,64,0'] = 'barrel';
  const original = driver.bot.openContainer;
  const opens = [];
  let size = 54;
  driver.bot.openContainer = async (block) => {
    opens.push(block.position.x);
    return Object.assign(await original(block), { inventoryStart: size });
  };
  await assert.rejects(driver.deposit(deposit, signal), /single container changed/);
  assert.ok(windows[0].closed);
  assert.deepEqual(batches, []);
  size = 27;
  await driver.inspectStorage(signal, [p]);
  const result = await driver.deposit(deposit, signal);
  assert.equal(result.container.x, p.x);
  assert.deepEqual(opens, [3, 3, 3]);
  assert.deepEqual(batches, [2]);
  driver.area.storage = { x: 2, y: 64, z: 0 };
  await assert.rejects(driver.inspectStorage(signal, [driver.area.storage]), /selected single/);
  assert.equal(opens.length, 3);
});

test('task crafting and smelting require the named station even if another is closer', (t) => {
  const { driver, bot } = collectionFixture(t);
  const station = { x: 5, y: 64, z: 1 };
  restrictTask(driver, { station });
  bot.findBlocks = () => assert.fail('must not substitute a station');
  bot.blockAt = (p) => ({ name: p.x === 5 ? 'crafting_table' : 'furnace' });
  assert.deepEqual(driver.nearestBlock('crafting_table'), new Vec3(5, 64, 1));
  assert.throws(() => driver.nearestBlock('furnace'), /selected furnace/);
  driver.area.station.x = 18;
  assert.throws(() => driver.nearestBlock('furnace'), /16 blocks/);
});
