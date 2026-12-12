import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { setImmediate as nextTurn, setTimeout as sleep } from 'node:timers/promises';
import minecraftData from 'minecraft-data';
import { Vec3 } from 'vec3';
import { Harness } from '../src/harness.js';
import { MineflayerDriver } from '../src/mineflayer-driver.js';
import { normalizeAction } from '../src/protocol.js';
import { FUELS, SMELTS, SMELT_TICKS } from '../src/smelting.js';

const registry = minecraftData('1.21.1');
const short = (name) => name.replace('minecraft:', '');
// What each input smelts into and how long each fuel burns, as the server would decide them.
const SMELTED = new Map(
  Object.values(SMELTS).flatMap(({ output, inputs }) => inputs.map((input) => [short(input), short(output)])),
);
const BURNS = new Map(FUELS.flatMap(({ items, ticks }) => items.map((item) => [short(item), ticks])));
const keeps = (at, remaining) =>
  ` The furnace at ${at} still holds the other ${remaining}, smelted or not, and any unburned fuel.`;
const TAKEOVER = 'Player took control.';

/**
 * A bot in a flat world (stone at y 63, air above) with furnaces where `blocks` says. `furnaces` seeds a furnace's
 * slots and leftover burn time by position; a furnace smelts one item every `cookMs` (never when null). Every click
 * and window sync is logged, and one sent after `signal` aborted, after the window closed or to the player's own
 * inventory is recorded in `log.late`.
 */
function furnaceFixture(
  t,
  {
    start = new Vec3(0.5, 64, 0.5),
    blocks = {},
    furnaces = {},
    items = [],
    cookMs = 25,
    opens = true,
    walks = true,
    signal = null,
    onOpen,
    onClick,
    onTrip,
  } = {},
) {
  const bot = new EventEmitter();
  const world = new Map(Object.entries(blocks));
  const slots = Array(36).fill(null);
  const stackSize = (name) => registry.itemsByName[name].stackSize;
  const give = (name, count) => {
    for (const stack of slots.filter((stack) => stack?.name === name)) {
      const added = Math.min(count, stackSize(name) - stack.count);
      stack.count += added;
      count -= added;
    }
    for (let slot = 0; count > 0 && slot < 36; slot++)
      if (!slots[slot]) {
        slots[slot] = { name, count: Math.min(count, stackSize(name)) };
        count -= slots[slot].count;
      }
    return count;
  };
  for (const [name, count] of items) assert.equal(give(name, count), 0);
  const item = (stack, slot) => stack && { ...stack, slot, type: registry.itemsByName[stack.name].id };
  const log = { trips: [], windows: [], clicks: [], syncs: 0, late: [], placed: [], equipped: [] };
  const furnace = (key) => {
    furnaces[key] ??= {};
    return Object.assign(furnaces[key], { input: null, fuel: null, output: null, burn: 0, ...furnaces[key] });
  };
  // One smelting step: light the furnace from the fuel slot when the burn time runs short, then smelt one item.
  const cook = (state) => {
    const made = state.input && SMELTED.get(state.input.name);
    if (!made || (state.output && state.output.name !== made)) return;
    while (state.burn < SMELT_TICKS && state.fuel) {
      state.burn += BURNS.get(state.fuel.name);
      if (--state.fuel.count === 0) state.fuel = null;
    }
    if (state.burn < SMELT_TICKS) return;
    state.burn -= SMELT_TICKS;
    if (--state.input.count === 0) state.input = null;
    state.output = { name: made, count: (state.output?.count ?? 0) + 1 };
  };
  if (cookMs !== null) {
    const timer = setInterval(() => Object.values(furnaces).forEach(cook), cookMs);
    t.after(() => clearInterval(timer));
  }
  const names = ['input', 'fuel', 'output'];
  const late = (what) => {
    if (signal?.aborted) log.late.push(`${what} after the abort`);
  };
  const blockAt = (position) => {
    const name = world.get(`${position.x},${position.y},${position.z}`) ?? (position.y < 64 ? 'stone' : 'air');
    return {
      name,
      type: registry.blocksByName[name].id,
      position,
      boundingBox: name === 'air' ? 'empty' : 'block',
      getProperties: () => ({ facing: 'west', lit: false }),
    };
  };
  Object.assign(bot, {
    registry,
    entity: { position: start },
    entities: {},
    username: 'Test',
    player: { uuid: randomUUID() },
    game: { dimension: 'overworld' },
    health: 20,
    food: 20,
    currentWindow: null,
    inventory: {
      items: () => slots.map((stack, index) => item(stack, 9 + index)).filter(Boolean),
      emptySlotCount: () => slots.filter((stack) => !stack).length,
    },
    pathfinder: {
      setMovements() {},
      setGoal() {},
      goto: async (goal) => {
        log.trips.push({ x: goal.x, y: goal.y, z: goal.z });
        if (walks) bot.entity.position = new Vec3(goal.x + 1.5, goal.y, goal.z + 0.5);
        onTrip?.();
      },
    },
    findBlocks: ({ matching, maxDistance }) =>
      [...world]
        .map(([key, name]) => ({ position: new Vec3(...key.split(',').map(Number)), name }))
        .filter(
          ({ position, name }) =>
            [matching].flat().includes(registry.blocksByName[name].id) &&
            position.distanceTo(bot.entity.position) <= maxDistance,
        )
        .map(({ position }) => position),
    blockAt,
    // A furnace window: input 0, fuel 1, output 2, then the player's 36 main slots.
    activateBlock: (block) => {
      const key = `${block.position.x},${block.position.y},${block.position.z}`;
      const kind = world.get(key);
      const state = furnace(key);
      const window = {
        type: `minecraft:${kind}`,
        inventoryStart: 3,
        inventoryEnd: 39,
        selectedItem: null,
        closed: false,
        key,
        state,
        get slots() {
          return [
            ...names.map((name, slot) => item(state[name], slot)),
            ...slots.map((stack, i) => item(stack, 3 + i)),
          ];
        },
      };
      log.windows.push(window);
      const open = () => {
        bot.currentWindow = window;
        onOpen?.(window);
        bot.emit('windowOpen', window);
      };
      // A slow server opens the furnace only after the bot stopped waiting.
      if (opens) setImmediate(open);
      else setTimeout(open, 100);
    },
    // Like the server: a left click moves whole stacks, a right click places one, a shift-click moves a furnace slot
    // into the inventory as far as it fits.
    clickWindow: async (slot, button, mode) => {
      const window = bot.currentWindow;
      late(`click ${slot}`);
      if (!window) {
        log.late.push(`click ${slot} on the player's own inventory`);
        return;
      }
      log.clicks.push({ slot, button, mode });
      const read = () => (slot < 3 ? window.state[names[slot]] : slots[slot - 3]);
      const write = (stack) => {
        if (slot < 3) window.state[names[slot]] = stack;
        else slots[slot - 3] = stack;
      };
      const here = read();
      if (mode === 1) {
        assert.ok(slot < 3 && here, 'shift-clicks only take from a furnace slot that holds something');
        const left = give(here.name, here.count);
        write(left ? { name: here.name, count: left } : null);
      } else {
        assert.equal(mode, 0);
        assert.notEqual(slot, 2, 'the output is never picked up onto the cursor');
        const cursor = window.selectedItem;
        if (!cursor) {
          assert.equal(button, 0);
          window.selectedItem = here && item(here, -1);
          write(null);
        } else {
          assert.ok(!here || here.name === cursor.name, 'never swaps the cursor with another item');
          if (slot === 1) assert.ok(BURNS.has(cursor.name), 'only fuel goes into the fuel slot');
          const moved = button === 1 ? 1 : cursor.count;
          write({ name: cursor.name, count: (here?.count ?? 0) + moved });
          window.selectedItem = cursor.count > moved ? { ...cursor, count: cursor.count - moved } : null;
        }
      }
      onClick?.({ slot, button, mode }, window);
    },
    _syncWindow: async (window) => {
      late('window sync');
      assert.equal(window, bot.currentWindow, 'syncs only the open furnace');
      log.syncs++;
      await nextTurn();
    },
    // Closing returns the cursor to the inventory, as the server does.
    closeWindow: (window) => {
      assert.equal(window, bot.currentWindow, 'closes only the window that is open');
      window.closed = true;
      if (window.selectedItem) give(window.selectedItem.name, window.selectedItem.count);
      window.selectedItem = null;
      bot.currentWindow = null;
      bot.emit('windowClose', window);
    },
    openContainer: async () => assert.fail('a furnace is not opened as a container'),
    openFurnace: async () => assert.fail("mineflayer's furnace helper keeps clicking after a takeover and is not used"),
    equip: async (stack) => {
      log.equipped.push(stack.name);
    },
    placeBlock: async (reference, face) => {
      const at = reference.position.plus(face);
      const name = log.equipped.at(-1);
      log.placed.push(at.toString());
      world.set(`${at.x},${at.y},${at.z}`, name);
      const held = slots.findIndex((stack) => stack?.name === name);
      if (--slots[held].count === 0) slots[held] = null;
    },
    consume: async () => {
      bot.food = 20;
    },
    clearControlStates() {},
    deactivateItem() {},
    stopDigging() {},
    quit: () => bot.emit('end', 'Closed'),
  });
  const driver = new MineflayerDriver(bot, { host: 'fixture', port: 25565 }, {}, 'unused');
  driver.smeltPollMs = 5;
  t.after(() => driver.close());
  const count = (name) =>
    slots.filter((stack) => stack?.name === name).reduce((sum, stack) => sum + stack.count, 0) +
    (bot.currentWindow?.selectedItem?.name === name ? bot.currentWindow.selectedItem.count : 0);
  // The server closes the furnace, as it does when its block is broken.
  const serverClose = () => {
    const window = bot.currentWindow;
    window.closed = true;
    if (window.selectedItem) give(window.selectedItem.name, window.selectedItem.count);
    window.selectedItem = null;
    bot.currentWindow = null;
    bot.emit('windowClose', window);
  };
  return { driver, bot, log, world, slots, furnaces, give, count, serverClose };
}

const run = (driver, action, signal = new AbortController().signal, progress = []) =>
  driver.execute(normalizeAction(action), { signal, onProgress: (message) => progress.push(message) });
const stone = (count) => ({ type: 'smelt', item: 'stone', count });
const SUPPLIES = [
  ['cobblestone', 3],
  ['oak_planks', 2],
];
const contents = ({ input, fuel, output }) => ({ input, fuel, output });
const EMPTY = { input: null, fuel: null, output: null };

test('an exact smelt loads the furnace in reach, takes each output as it appears and leaves the furnace empty', async (t) => {
  const { driver, bot, log, furnaces, count } = furnaceFixture(t, { blocks: { '2,64,0': 'furnace' }, items: SUPPLIES });
  const progress = [];
  const result = await run(driver, stone(3), new AbortController().signal, progress);
  assert.deepEqual(result, { message: 'Smelted 3 stone in the furnace at 2 64 0.' });
  assert.deepEqual(progress, [
    'Smelting 3 stone in the furnace at 2 64 0.',
    'Smelted 1 of 3 stone.',
    'Smelted 2 of 3 stone.',
    'Smelted 3 of 3 stone.',
  ]);
  assert.deepEqual(log.trips, [], 'opened from where it stood');
  // Each whole stack goes in with a pick-up and one left click; every output is shift-clicked out.
  assert.deepEqual(log.clicks, [
    { slot: 3, button: 0, mode: 0 },
    { slot: 0, button: 0, mode: 0 },
    { slot: 4, button: 0, mode: 0 },
    { slot: 1, button: 0, mode: 0 },
    { slot: 2, button: 0, mode: 1 },
    { slot: 2, button: 0, mode: 1 },
    { slot: 2, button: 0, mode: 1 },
  ]);
  assert.deepEqual(log.late, []);
  assert.equal(log.windows.length, 1);
  assert.equal(log.windows[0].closed, true);
  assert.equal(bot.currentWindow, null);
  assert.deepEqual(contents(furnaces['2,64,0']), EMPTY);
  assert.deepEqual([count('stone'), count('cobblestone'), count('oak_planks')], [3, 0, 0]);
  assert.equal(driver.operations.busy, false);
  assert.ok(driver.observe().blocks.some((block) => block.name === 'minecraft:furnace' && block.x === 2));
});

test('part of a stack is loaded one item per click and the rest goes back, leaving nothing on the cursor', async (t) => {
  let cursorWhenStarted;
  const { driver, bot, log, count } = furnaceFixture(t, {
    blocks: { '2,64,0': 'furnace' },
    items: [
      ['cobblestone', 10],
      ['coal', 5],
    ],
  });
  const progress = [];
  const result = await run(driver, stone(3), new AbortController().signal, {
    push: (message) => {
      if (message.startsWith('Smelting')) cursorWhenStarted = bot.currentWindow.selectedItem;
      progress.push(message);
    },
  });
  assert.equal(result.message, 'Smelted 3 stone in the furnace at 2 64 0.');
  assert.equal(cursorWhenStarted, null);
  // Three right clicks place three cobblestone, then the other seven go back; one right click places one coal.
  assert.deepEqual(
    log.clicks.slice(0, 8).map(({ slot, button }) => [slot, button]),
    [
      [3, 0],
      [0, 1],
      [0, 1],
      [0, 1],
      [3, 0],
      [4, 0],
      [1, 1],
      [4, 0],
    ],
  );
  assert.deepEqual([count('stone'), count('cobblestone'), count('coal')], [3, 7, 4]);
  assert.deepEqual(log.late, []);
});

test('logs are both the input and the fuel for charcoal, and charcoal can fuel more charcoal', async (t) => {
  const logs = furnaceFixture(t, { blocks: { '2,64,0': 'furnace' }, items: [['oak_log', 7]] });
  const result = await run(logs.driver, { type: 'smelt', item: 'charcoal', count: 4 });
  assert.equal(result.message, 'Smelted 4 charcoal in the furnace at 2 64 0.');
  assert.deepEqual([logs.count('charcoal'), logs.count('oak_log')], [4, 0]);
  assert.deepEqual(contents(logs.furnaces['2,64,0']), EMPTY);
  // Input held in two stacks is loaded from both.
  const split = furnaceFixture(t, { blocks: { '2,64,0': 'furnace' }, items: [['coal', 1]] });
  split.slots[5] = { name: 'birch_log', count: 2 };
  split.slots[9] = { name: 'birch_log', count: 3 };
  await run(split.driver, { type: 'smelt', item: 'charcoal', count: 4 });
  assert.deepEqual([split.count('charcoal'), split.count('birch_log'), split.count('coal')], [4, 1, 0]);
  // The charcoal burnt as fuel leaves the inventory without being smelted, so it is not counted as taken.
  const own = furnaceFixture(t, {
    blocks: { '2,64,0': 'furnace' },
    items: [
      ['oak_log', 4],
      ['charcoal', 1],
    ],
  });
  const progress = [];
  const made = await run(own.driver, { type: 'smelt', item: 'charcoal', count: 4 }, undefined, progress);
  assert.equal(made.message, 'Smelted 4 charcoal in the furnace at 2 64 0.');
  assert.equal(progress.at(-1), 'Smelted 4 of 4 charcoal.');
  assert.deepEqual([own.count('charcoal'), own.count('oak_log')], [4, 0]);
});

test('a smelt is refused before moving without input, fuel, room for the output or a furnace', async (t) => {
  const refused = async (options, action, message) => {
    const { driver, log, slots } = furnaceFixture(t, options);
    const before = JSON.stringify(slots);
    await assert.rejects(run(driver, action), (error) => {
      assert.equal(error.message, message);
      assert.equal(error.progress, undefined);
      return true;
    });
    assert.deepEqual([log.trips, log.windows, log.clicks, log.placed], [[], [], [], []]);
    assert.equal(JSON.stringify(slots), before);
  };
  const near = { '8,64,0': 'furnace' };
  await refused(
    { blocks: near, items: [['cobblestone', 2]] },
    stone(3),
    'Missing input for 3 stone: 1 more cobblestone.',
  );
  await refused(
    { blocks: near, items: [['cobblestone', 3]] },
    stone(3),
    'Missing fuel for 3 stone: need 1 coal or charcoal, or 2 planks or logs of one type beyond the input.',
  );
  // 36 full slots: taking 3 from a stack of 64 frees nothing.
  await refused(
    {
      blocks: near,
      items: [['cobblestone', 64], ['oak_planks', 64], ...Array.from({ length: 34 }, () => ['dirt', 64])],
    },
    stone(3),
    'Inventory full; smelted 0 of 3 stone.',
  );
  const noFurnace = 'Smelting stone needs a furnace; none is within 16 blocks and none is held.';
  await refused({ items: SUPPLIES }, stone(3), noFurnace);
  // A blast furnace and a smoker are never used, and a furnace beyond 16 blocks is not walked to.
  await refused(
    { blocks: { '2,64,0': 'blast_furnace', '0,64,2': 'smoker', '17,64,0': 'furnace' }, items: SUPPLIES },
    stone(3),
    noFurnace,
  );
});

test('with no furnace within 16 blocks a held one is placed beside the bot and every later message says where', async (t) => {
  const { driver, log, world, count } = furnaceFixture(t, {
    items: [
      ['furnace', 1],
      ['cobblestone', 1],
      ['oak_planks', 1],
    ],
  });
  const progress = [];
  const result = await run(driver, stone(1), new AbortController().signal, progress);
  assert.equal(result.message, 'Placed a furnace at 1 64 0. Smelted 1 stone in the furnace at 1 64 0.');
  assert.deepEqual(progress, [
    'Placed a furnace at 1 64 0.',
    'Placed a furnace at 1 64 0. Smelting 1 stone in the furnace at 1 64 0.',
    'Placed a furnace at 1 64 0. Smelted 1 of 1 stone.',
  ]);
  assert.deepEqual(log.placed, ['(1, 64, 0)']);
  assert.deepEqual(log.equipped, ['furnace']);
  assert.equal(world.get('1,64,0'), 'furnace');
  assert.deepEqual([count('furnace'), count('stone')], [0, 1]);
  // A failure after placing keeps the prefix.
  const stalled = furnaceFixture(t, {
    cookMs: null,
    items: [
      ['furnace', 1],
      ['cobblestone', 1],
      ['oak_planks', 1],
    ],
  });
  stalled.driver.smeltStallMs = 40;
  await assert.rejects(run(stalled.driver, stone(1)), {
    message: `Placed a furnace at 1 64 0. The furnace at 1 64 0 stopped smelting; smelted 0 of 1 stone.${keeps('1 64 0', 1)}`,
  });
});

test('a furnace within 16 blocks is walked to without digging; one that stays out of reach, vanishes or does not open fails', async (t) => {
  const far = { blocks: { '8,64,0': 'furnace' }, items: SUPPLIES };
  const walked = furnaceFixture(t, far);
  assert.equal((await run(walked.driver, stone(3))).message, 'Smelted 3 stone in the furnace at 8 64 0.');
  assert.deepEqual(walked.log.trips, [{ x: 8, y: 64, z: 0 }]);
  assert.equal(walked.driver.movements.canDig, false);
  const blocked = furnaceFixture(t, { ...far, walks: false });
  await assert.rejects(run(blocked.driver, stone(3)), { message: 'Could not reach the furnace at 8 64 0.' });
  assert.deepEqual(blocked.log.windows, []);
  const gone = furnaceFixture(t, { ...far, onTrip: () => gone.world.delete('8,64,0') });
  await assert.rejects(run(gone.driver, stone(3)), { message: 'The furnace at 8 64 0 is gone.' });
  assert.deepEqual(gone.log.windows, []);
  const shut = furnaceFixture(t, { blocks: { '2,64,0': 'furnace' }, items: SUPPLIES, opens: false });
  shut.driver.containerTimeoutMs = 40;
  await assert.rejects(run(shut.driver, stone(3)), { message: 'The furnace at 2 64 0 did not open.' });
  assert.equal(shut.driver.operations.busy, false);
  await sleep(250);
  assert.equal(shut.log.windows[0].closed, true, 'the late window was closed');
  assert.deepEqual(shut.log.clicks, []);
  assert.equal(shut.count('cobblestone'), 3);
});

test('a furnace holding anything is reported in use, slot by slot, and nothing is inserted', async (t) => {
  const busy = {
    input: { name: 'raw_iron', count: 2 },
    fuel: { name: 'coal', count: 1 },
    output: { name: 'iron_ingot', count: 64 },
  };
  const { driver, log, furnaces, count } = furnaceFixture(t, {
    blocks: { '2,64,0': 'furnace' },
    furnaces: { '2,64,0': structuredClone(busy) },
    items: SUPPLIES,
    cookMs: null,
  });
  await assert.rejects(run(driver, stone(3)), (error) => {
    assert.equal(error.message, 'The furnace at 2 64 0 is in use (2 raw_iron, 1 coal, 64 iron_ingot). Empty it first.');
    assert.equal(error.progress, undefined);
    return true;
  });
  assert.deepEqual(log.clicks, []);
  assert.equal(log.windows[0].closed, true);
  assert.deepEqual(contents(furnaces['2,64,0']), busy);
  assert.deepEqual([count('cobblestone'), count('oak_planks')], [3, 2]);
  // An output slot alone is enough.
  const output = furnaceFixture(t, {
    blocks: { '2,64,0': 'furnace' },
    furnaces: { '2,64,0': { output: { name: 'iron_ingot', count: 64 } } },
    items: SUPPLIES,
  });
  await assert.rejects(run(output.driver, stone(3)), {
    message: 'The furnace at 2 64 0 is in use (64 iron_ingot). Empty it first.',
  });
  assert.deepEqual(output.log.clicks, []);
});

test('an output with no room left in the inventory stays in the furnace and the job says what it keeps', async (t) => {
  // Loading frees the two slots the cobblestone and planks used; both fill up again before the first stone is taken.
  const { driver, log, give, furnaces, count } = furnaceFixture(t, {
    blocks: { '2,64,0': 'furnace' },
    items: [...SUPPLIES, ...Array.from({ length: 34 }, () => ['dirt', 64])],
    onClick: ({ slot }) => {
      if (slot === 1) assert.equal(give('dirt', 128), 0);
    },
  });
  await assert.rejects(run(driver, stone(3)), {
    message: `Inventory full; smelted 0 of 3 stone.${keeps('2 64 0', 3)}`,
  });
  assert.equal(log.clicks.filter(({ mode }) => mode === 1).length, 0, 'nothing was shift-clicked');
  assert.equal(log.windows[0].closed, true);
  assert.equal(count('stone'), 0);
  assert.ok(furnaces['2,64,0'].output.count >= 1);
  // Room for one stack of two: the second output finds the inventory full.
  const partial = furnaceFixture(t, {
    blocks: { '2,64,0': 'furnace' },
    items: [...SUPPLIES, ['stone', 63], ...Array.from({ length: 33 }, () => ['dirt', 64])],
    cookMs: 40,
    onClick: ({ slot }) => {
      if (slot === 1) assert.equal(partial.give('dirt', 128), 0);
    },
  });
  await assert.rejects(run(partial.driver, stone(3)), {
    message: `Inventory full; smelted 1 of 3 stone.${keeps('2 64 0', 2)}`,
  });
  assert.equal(partial.count('stone'), 64);
});

test('a furnace that produces nothing new for the stall time fails the job, as does one that closes on its own or stops confirming', async (t) => {
  // The furnace is left with fuel for one item only.
  const stalled = furnaceFixture(t, {
    blocks: { '2,64,0': 'furnace' },
    items: SUPPLIES,
    onClick: ({ slot }, window) => {
      if (slot === 1) window.state.fuel = { name: 'oak_planks', count: 1 };
    },
  });
  stalled.driver.smeltStallMs = 120;
  const started = Date.now();
  await assert.rejects(run(stalled.driver, stone(3)), {
    message: `The furnace at 2 64 0 stopped smelting; smelted 1 of 3 stone.${keeps('2 64 0', 2)}`,
  });
  assert.ok(Date.now() - started >= 120);
  assert.equal(stalled.log.windows[0].closed, true);
  assert.equal(stalled.count('stone'), 1);
  const closed = furnaceFixture(t, {
    blocks: { '2,64,0': 'furnace' },
    items: SUPPLIES,
    onClick: ({ slot, mode }) => {
      if (slot === 2 && mode === 1) setTimeout(closed.serverClose, 10);
    },
    cookMs: 40,
  });
  await assert.rejects(run(closed.driver, stone(3)), {
    message: `The furnace at 2 64 0 closed unexpectedly; smelted 1 of 3 stone.${keeps('2 64 0', 2)}`,
  });
  assert.deepEqual(closed.log.late, [], 'no click went to the player inventory after the furnace closed');
  assert.equal(closed.count('stone'), 1);
  // The server stops answering window syncs after the first stone: the second, only predicted, is not counted.
  const silent = furnaceFixture(t, { blocks: { '2,64,0': 'furnace' }, items: SUPPLIES });
  const sync = silent.bot._syncWindow;
  silent.bot._syncWindow = async (window) => {
    if (silent.count('stone') > 1) throw new Error('no answer');
    return sync(window);
  };
  await assert.rejects(run(silent.driver, stone(3)), {
    message: `The server did not confirm what moved in the furnace at 2 64 0; smelted 1 of 3 stone.${keeps('2 64 0', 2)}`,
  });
  assert.equal(silent.log.windows[0].closed, true);
  // Nor is it when the furnace closes before the server confirms it.
  const cut = furnaceFixture(t, { blocks: { '2,64,0': 'furnace' }, items: SUPPLIES });
  const answer = cut.bot._syncWindow;
  cut.bot._syncWindow = async (window) => (cut.count('stone') > 1 ? cut.serverClose() : answer(window));
  await assert.rejects(run(cut.driver, stone(3)), {
    message: `The furnace at 2 64 0 closed unexpectedly; smelted 1 of 3 stone.${keeps('2 64 0', 2)}`,
  });
});

test('fuel an already lit furnace did not need is taken back, or reported when it has to stay', async (t) => {
  const lit = () => ({
    blocks: { '2,64,0': 'furnace' },
    furnaces: { '2,64,0': { burn: 3 * SMELT_TICKS } },
    items: SUPPLIES,
  });
  const back = furnaceFixture(t, lit());
  assert.equal((await run(back.driver, stone(3))).message, 'Smelted 3 stone in the furnace at 2 64 0.');
  assert.deepEqual(back.log.clicks.at(-1), { slot: 1, button: 0, mode: 1 });
  assert.deepEqual([back.count('stone'), back.count('oak_planks')], [3, 2]);
  assert.deepEqual(contents(back.furnaces['2,64,0']), EMPTY);
  // The stone takes one of the two slots loading freed; the other fills before the fuel can come back.
  let filled = false;
  const stays = furnaceFixture(t, {
    ...lit(),
    items: [...SUPPLIES, ...Array.from({ length: 34 }, () => ['dirt', 64])],
    onClick: ({ slot, mode }) => {
      if (slot !== 2 || mode !== 1 || filled) return;
      filled = true;
      assert.equal(stays.give('dirt', 64), 0);
    },
  });
  assert.equal(
    (await run(stays.driver, stone(3))).message,
    'Smelted 3 stone in the furnace at 2 64 0. Unburned fuel stays in the furnace.',
  );
  assert.deepEqual(stays.furnaces['2,64,0'].fuel, { name: 'oak_planks', count: 2 });
  assert.deepEqual([stays.count('stone'), stays.count('oak_planks')], [3, 0]);
  assert.equal(stays.log.windows[0].closed, true);
});

test('a takeover before anything is loaded closes the furnace without a click and reports no progress', async (t) => {
  const controller = new AbortController();
  const { driver, log, count } = furnaceFixture(t, {
    blocks: { '2,64,0': 'furnace' },
    items: SUPPLIES,
    signal: controller.signal,
    onOpen: () => controller.abort(new Error(TAKEOVER)),
  });
  await assert.rejects(run(driver, stone(3), controller.signal), (error) => {
    assert.equal(error.message, TAKEOVER);
    assert.equal(error.progress, undefined);
    return true;
  });
  assert.deepEqual([log.clicks, log.syncs, log.late], [[], 0, []]);
  assert.equal(log.windows[0].closed, true);
  assert.equal(driver.operations.busy, false);
  assert.deepEqual([count('cobblestone'), count('oak_planks')], [3, 2]);
  // A furnace the job placed is reported even though nothing went into it.
  const placing = new AbortController();
  const placed = furnaceFixture(t, {
    items: [['furnace', 1], ...SUPPLIES],
    signal: placing.signal,
    onOpen: () => placing.abort(new Error(TAKEOVER)),
  });
  await assert.rejects(run(placed.driver, stone(3), placing.signal), (error) => {
    assert.equal(error.message, TAKEOVER);
    assert.equal(error.progress, 'Placed a furnace at 1 64 0.');
    return true;
  });
  assert.deepEqual([placed.log.clicks, placed.log.late], [[], []]);
  assert.equal(placed.log.windows[0].closed, true);
});

test('a takeover while loading sends no further click, closes the furnace and says the furnace may hold everything', async (t) => {
  const controller = new AbortController();
  const { driver, log, furnaces, count } = furnaceFixture(t, {
    blocks: { '2,64,0': 'furnace' },
    items: [
      ['cobblestone', 10],
      ['coal', 1],
    ],
    cookMs: null,
    signal: controller.signal,
    onClick: ({ slot, button }, window) => {
      if (slot === 0 && button === 1 && window.state.input.count === 2) controller.abort(new Error(TAKEOVER));
    },
  });
  await assert.rejects(run(driver, stone(3), controller.signal), (error) => {
    assert.equal(error.message, TAKEOVER);
    assert.equal(error.progress, `Smelted 0 of 3 stone.${keeps('2 64 0', 3)}`);
    return true;
  });
  assert.deepEqual(log.late, []);
  assert.equal(log.clicks.length, 3, 'the pick-up and two placed items, then nothing');
  assert.equal(log.windows[0].closed, true);
  assert.equal(driver.operations.busy, false);
  // Closing returned the cursor: every cobblestone is in the furnace or back in the inventory.
  assert.equal(furnaces['2,64,0'].input.count, 2);
  assert.deepEqual([count('cobblestone'), count('coal')], [8, 1]);
});

test('a takeover after the first output is taken reports it and what stays, and never touches the furnace again', async (t) => {
  const controller = new AbortController();
  const { driver, log, furnaces, count } = furnaceFixture(t, {
    blocks: { '2,64,0': 'furnace' },
    items: SUPPLIES,
    signal: controller.signal,
    onClick: ({ slot, mode }) => {
      if (slot === 2 && mode === 1) controller.abort(new Error(TAKEOVER));
    },
  });
  const progress = [];
  await assert.rejects(run(driver, stone(3), controller.signal, progress), (error) => {
    assert.equal(error.message, TAKEOVER);
    assert.equal(error.progress, `Smelted 1 of 3 stone.${keeps('2 64 0', 2)}`);
    return true;
  });
  assert.equal(progress.at(-1), 'Smelting 3 stone in the furnace at 2 64 0.');
  assert.equal(log.windows[0].closed, true);
  assert.equal(driver.operations.busy, false);
  const clicks = log.clicks.length;
  // The furnace keeps smelting on its own; nothing more reaches the inventory.
  await sleep(120);
  assert.deepEqual(log.late, []);
  assert.equal(log.clicks.length, clicks);
  assert.equal(log.windows.length, 1, 'the furnace is not reopened');
  assert.equal(count('stone'), 1);
  assert.equal(furnaces['2,64,0'].output.count, 2);
});

test('a smelt interrupted to eat says what the furnace keeps in the failure itself', async (t) => {
  const { driver, bot, log, count } = furnaceFixture(t, {
    blocks: { '2,64,0': 'furnace' },
    items: [...SUPPLIES, ['bread', 1]],
    cookMs: null,
  });
  await assert.rejects(
    run(driver, stone(3), new AbortController().signal, {
      push: (message) => {
        if (message.startsWith('Smelting')) bot.food = 10;
      },
    }),
    (error) => {
      assert.equal(
        error.message,
        `Interrupted to eat. Food consumed; replan from fresh state. Smelted 0 of 3 stone.${keeps('2 64 0', 3)}`,
      );
      assert.equal(error.progress, undefined);
      return true;
    },
  );
  assert.equal(log.windows[0].closed, true);
  assert.deepEqual(log.equipped, ['bread']);
  assert.equal(count('cobblestone'), 0);
});

test('the bridge appends the progress of a cancelled smelt to the reason and settles at once', async (t) => {
  let harness;
  const { driver, furnaces, count } = furnaceFixture(t, {
    blocks: { '2,64,0': 'furnace' },
    items: SUPPLIES,
    onClick: ({ slot, mode }) => {
      if (slot === 2 && mode === 1) harness.cancel();
    },
  });
  harness = new Harness(driver);
  t.after(() => harness.close());
  const owner = randomUUID();
  harness.acquire(owner);
  harness.start(owner, stone(3));
  await harness.task;
  const state = harness.observe();
  assert.equal(state.job.status, 'cancelled');
  assert.equal(state.job.message, `Cancelled by agent. Smelted 1 of 3 stone.${keeps('2 64 0', 2)}`);
  assert.equal(state.stopping, false);
  assert.equal(state.mode, 'agent');
  assert.equal(count('stone'), 1);
  await sleep(80);
  assert.equal(count('stone'), 1);
  assert.equal(furnaces['2,64,0'].output.count, 2);
  // The same lease can act again straight away.
  harness.start(owner, { type: 'wait', seconds: 1 });
  harness.cancel();
  await harness.task;
});
