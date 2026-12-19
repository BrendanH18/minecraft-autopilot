import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { createObjective } from './objective.js';
import { EMPTY_BLOCKS, heldCount } from './building.js';
import { assertPlayable } from './protocol.js';
import { blockOf, insideWalk, sameBlock } from './task-area.js';
import { checkSupplies, hasFood, planTask, shedAt } from './task-plan.js';
import { PLANKS, STONE_MATERIALS } from './recipes.js';
import { LOGS } from './smelting.js';

const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const short = (name) => name.replace(/^minecraft:/, '');
const coordinates = ({ x, y, z }) => `${x},${y},${z}`;
const elapsed = (since) => Math.floor((performance.now() - since) / 1000);

// Compare the net changes to the preview, including substitutes a vanilla recipe might
// otherwise accept. Food and tool wear are separate from the material budget.
const materials = new Set([
  ...LOGS,
  ...PLANKS,
  ...STONE_MATERIALS,
  'minecraft:stick',
  'minecraft:coal',
  'minecraft:charcoal',
]);
function verifyMaterials(plan, before, after, harvestExtras) {
  const expected = new Map(plan.expectedChanges.map(({ name, delta }) => [name, delta]));
  const actual = new Map(changes(before, after).map(({ name, delta }) => [name, delta]));
  const mismatches = [];
  // Residual heat can leave some of the cold-furnace fuel budget in inventory.
  // Keep the input exact even if the recipe also burns oak logs.
  const fuel = plan.steps.find((step) => step.action?.type === 'smelt')?.cost[1];
  let unusedFuel;
  for (const name of new Set([...materials, ...expected.keys()])) {
    const planned = (expected.get(name) ?? 0) + (harvestExtras.get(name) ?? 0),
      observed = actual.get(name) ?? 0;
    // A delivery can pick up a loose log or a stick from decaying leaves on the way
    // back. It must still put exactly the approved count in the chest.
    if (
      plan.intent.kind === 'gather' &&
      ['minecraft:oak_log', 'minecraft:stick'].includes(name) &&
      observed > planned
    ) {
      harvestExtras.set(name, observed);
      continue;
    }
    if (name === fuel?.name && observed > planned && observed - planned <= fuel.count) {
      unusedFuel = { name, count: observed - planned };
      continue;
    }
    if (planned !== observed) mismatches.push({ name, planned, observed });
  }
  const extraPickups = Array.from(harvestExtras, ([name, delta]) => ({ name, delta }));
  return {
    met: mismatches.length === 0,
    mismatches,
    ...(unusedFuel && { unusedFuel }),
    ...(extraPickups.length && { extraPickups }),
  };
}

function changes(before, after) {
  const names = new Set([...before, ...after].map((s) => s.name));
  return [...names]
    .map((name) => ({ name, delta: heldCount(after, name) - heldCount(before, name) }))
    .filter((s) => s.delta);
}
function samePlayer(state, plan) {
  return (
    state?.connected && state.player?.uuid === plan.player.uuid && state.player.dimension === plan.player.dimension
  );
}
function ensureControl(state, plan) {
  assertPlayable(state);
  if (!samePlayer(state, plan) || !state.home || !sameBlock(blockOf(state.home), plan.area.home))
    throw new Error('Player, dimension or saved home changed.');
  if (state.mode !== 'agent') throw new Error('Control returned to the player.');
  if (!insideWalk(plan.area, state.player.position)) throw new Error('Reached the task boundary.');
}
function checkStock(plan, state, initial) {
  const container = state.containers?.find((c) => sameBlock(c, plan.area.storage));
  if (!Array.isArray(container?.items) || container.members?.length > 1)
    throw new Error('Could not verify the selected single container.');
  if (!initial) {
    const required = new Map();
    for (const { name, count } of plan.stock) required.set(name, (required.get(name) ?? 0) + count);
    for (const [name, n] of required) {
      if (heldCount(container.items, name) < n)
        throw new Error(`The selected container needs at least ${n} ${short(name)}.`);
    }
    const { deposit } = plan.criteria;
    if (deposit) {
      // The drivers count slots in the open window. Item totals cannot distinguish a chest
      // full of non-stackable tools from one stack of logs.
      if (!Number.isInteger(container.oakLogRoom)) throw new Error('Could not verify room for logs in storage.');
      if (container.oakLogRoom < deposit.count) throw new Error('The selected container has too little room.');
    }
  } else if (plan.stock.length) {
    const spent = changes(initial, container.items);
    for (const { name } of plan.stock) {
      if (spent.find((s) => s.name === name)?.delta !== -heldCount(plan.stock, name))
        throw new Error(`Could not verify the amount of ${short(name)} taken from storage.`);
    }
  }
  return container.items;
}

async function inspect(execute, cells) {
  const { blocks } = await execute({ type: 'inspect_blocks', cells });
  return cells.map((p) => {
    const block = blocks?.find((block) => sameBlock(block, p));
    if (!block?.name) throw new Error(`Could not read block ${coordinates(p)}.`);
    return block;
  });
}

async function checkShed(execute, plan, finished) {
  const { walls, clear, floor } = shedAt(plan.area.build[0]);
  const blocks = await inspect(execute, [...walls, ...clear, ...floor]);
  for (const [i, b] of blocks.entries()) {
    if (i >= walls.length + clear.length) {
      if (!b.solid) throw new Error(`Need a flat, solid floor at ${coordinates(b)}.`);
    } else if (finished && i < walls.length) {
      if (b.name !== plan.criteria.build.block) throw new Error(`Missing shed block at ${coordinates(b)}.`);
    } else if (!EMPTY_BLOCKS.includes(b.name))
      throw new Error(`The shed needs empty space at ${coordinates(b)}. Found ${short(b.name)}.`);
  }
  return blocks.slice(0, walls.length);
}

async function checkShelter(home, execute) {
  const column = [-1, 0, 1, 2, 3, 4].map((dy) => ({ ...home, y: home.y + dy }));
  const [floor, feet, head, ...roof] = await inspect(execute, column);
  if (!floor.solid || ![feet, head].every((b) => EMPTY_BLOCKS.includes(b.name)) || !roof.some((b) => b.solid))
    throw new Error('Save home on a solid floor with standing room and a solid roof two to four blocks above it.');
}

const dangerNearby = (state) => state.threats?.some((t) => t.distance <= 5 && t.visible !== false);

async function guardHome(plan, { read, execute, signal, progress, report }) {
  const { seconds } = plan.intent;
  const start = performance.now();
  const record = (report.guard = { seconds: 0, samples: 0, minHealth: 20, minHunger: 20, furthest: 0 });
  let nextCheck = 0,
    lastNotice = -1,
    lastColumn;
  for (;;) {
    // Count the read and any shelter or food checks toward this second.
    // A slow round starts the next one late without queuing missed samples.
    const nextSample = performance.now() + 1000;
    const state = await read();
    const { health, hunger, position } = state.player;
    const away = distance(position, state.home);
    record.seconds = elapsed(start);
    record.samples++;
    record.minHealth = Math.min(record.minHealth, health);
    record.minHunger = Math.min(record.minHunger, hunger);
    record.furthest = Math.max(record.furthest, away);
    if (state.timeOfDay !== undefined) record.lastTimeOfDay = state.timeOfDay;
    if (health < 12 || away > 2 || dangerNearby(state)) {
      if (!state.recovering) await execute({ type: 'home' });
      throw new Error('Guard interrupted by low health, danger or displacement. Check your shelter.');
    }
    if (hunger < 7 || (hunger <= 16 && !hasFood(state.inventory)))
      throw new Error('Hunger is low. Bring food before restarting the guard.');
    if (!state.recovering) {
      if (hunger <= 16) await execute({ type: 'eat' });
      const feet = blockOf(position);
      if (!sameBlock(lastColumn, feet) || record.seconds >= nextCheck || record.seconds >= seconds) {
        await checkShelter(feet, execute);
        lastColumn = feet;
        nextCheck = record.seconds + 15;
      }
      if (record.seconds >= seconds) {
        record.checkedPosition = lastColumn;
        return;
      }
    }
    if (lastNotice !== Math.floor(record.seconds / 5)) {
      progress(`Guarding at home, ${record.seconds}/${seconds}s, health ${health}, food ${hunger}`);
      lastNotice = Math.floor(record.seconds / 5);
    }
    await delay(Math.max(0, nextSample - performance.now()), undefined, { signal });
  }
}

export function requireSafeStart(state) {
  if (state.player.health < 12 || state.player.hunger < 7 || dangerNearby(state))
    throw new Error('Move to safety, eat and recover before continuing.');
}

// One task gets exactly one lease. After a stop, even an in-flight observation cannot lead to another acquisition.
export async function runTask(
  adapter,
  goal,
  options = {},
  { signal: outer, progress = () => {}, approved, ticket } = {},
) {
  outer?.throwIfAborted();
  const initial = await adapter.observe();
  const plan = planTask(goal, options, initial);
  if (approved && !isDeepStrictEqual(plan, approved))
    throw new Error('The plan changed. Preview it again before starting.');
  if (initial.mode !== 'manual') throw new Error('Return to manual control before starting a task.');
  const started = performance.now();
  const timeout = AbortSignal.timeout(Math.ceil(plan.minutes * 60_000));
  const signal = outer ? AbortSignal.any([outer, timeout]) : timeout;
  const report = { status: 'stopped', plan, completed: [], manualControl: false };
  const harvestExtras = new Map();
  const objective = createObjective(plan.criteria, initial, { scopedStorage: true });
  let lastJob,
    storageBefore,
    storageAfter,
    blocks,
    acquired = false;
  const read = async () => {
    signal.throwIfAborted();
    const state = await adapter.observe();
    signal.throwIfAborted();
    if (adapter.leaseError) throw adapter.leaseError;
    ensureControl(state, plan);
    return state;
  };
  const execute = async (action) => {
    signal.throwIfAborted();
    const job = await adapter.execute(action, {
      signal,
      requireLease: true,
      onProgress: (job) => {
        lastJob = job;
        progress(job.message);
      },
    });
    lastJob = job;
    return job;
  };
  // The bot interrupts running jobs to eat. Feed between steps so we never need to
  // retry a transfer whose outcome might be unknown.
  const feed = async (state) => {
    while (state.recovering || (state.player.hunger <= 16 && hasFood(state.inventory))) {
      if (state.recovering) await delay(100, undefined, { signal });
      else await execute({ type: 'eat' });
      const next = await read();
      if (!state.recovering && next.player.hunger <= state.player.hunger)
        throw new Error('Could not confirm eating before continuing work.');
      state = next;
    }
    return state;
  };
  try {
    signal.throwIfAborted();
    await adapter.acquire({ task: plan.area, ticket, signal, controlEpoch: plan.controlEpoch });
    acquired = true;
    const start = await read();
    if (!isDeepStrictEqual(plan, planTask(goal, options, start)) || changes(initial.inventory, start.inventory).length)
      throw new Error('Player or inventory changed during takeover. Preview again.');
    requireSafeStart(start);
    await feed(start);
    if (plan.area.build) await checkShed(execute, plan, false);
    if (plan.area.station) {
      const [station] = await inspect(execute, [plan.area.station]);
      const name = plan.intent.kind === 'tools' ? 'minecraft:crafting_table' : 'minecraft:furnace';
      if (station.name !== name) throw new Error(`Expected ${short(name)} at ${coordinates(station)}.`);
    }
    for (const [index, step] of plan.steps.entries()) {
      progress(`${index + 1}/${plan.steps.length}  ${step.title}`);
      if (step.guard) await guardHome(plan, { read, execute, signal, progress, report });
      else {
        const state = await feed(await read());
        const { action } = step;
        checkSupplies(step, state.inventory, plan.reserve);
        const job = await execute(action);
        const after = await read();
        if (action.type === 'deposit' || action.type === 'withdraw') {
          if (!sameBlock(job.container, plan.area.storage))
            throw new Error('Could not confirm the selected container.');
          if (action.type === 'deposit') objective.trackDeposit(job.container, after);
        }
        if (action.type === 'inspect_storage') {
          const items = checkStock(plan, after, storageBefore);
          if (storageBefore) storageAfter = items;
          else storageBefore = items;
        }
        if (action.type === 'build') objective.trackBuild(action, job.placed);
        if (action.type === 'collect' || action.type === 'withdraw') {
          const name = action.block ?? action.item;
          if (heldCount(after.inventory, name) - heldCount(state.inventory, name) < action.count)
            throw new Error(`Could not confirm the gain of ${short(name)}.`);
        }
        if (action.type === 'collect') {
          // Count extras at the source so crafting and smelting can't silently spend them.
          for (const name of [action.block, 'minecraft:stick']) {
            const gained = heldCount(after.inventory, name) - heldCount(state.inventory, name);
            const extra = gained - (name === action.block ? action.count : 0);
            if (extra > 0) harvestExtras.set(name, (harvestExtras.get(name) ?? 0) + extra);
          }
        }
      }
      report.completed.push(step.title);
    }
    if (plan.area.build) blocks = await checkShed(execute, plan, true);
    const final = await read();
    if (report.guard && (final.recovering || dangerNearby(final)))
      throw new Error('Guard interrupted by danger during the final shelter check.');
    if (report.guard && !sameBlock(report.guard.checkedPosition, blockOf(final.player.position)))
      throw new Error('Player moved during the final shelter check. Could not verify cover.');
    const result = objective.check(final, { storageRefreshed: !!storageAfter, blocks });
    report.checks = result.checks;
    report.checks.materials = verifyMaterials(plan, initial.inventory, final.inventory, harvestExtras);
    if (plan.tools)
      report.checks.tools = {
        met: plan.tools.every((item) => heldCount(final.inventory, item) > 0),
        required: plan.tools,
      };
    if (plan.area.storage) {
      if (!storageAfter) throw new Error('No final storage read.');
      report.storageChanges = changes(storageBefore, storageAfter);
      if (plan.criteria.deposit) {
        const { item, count } = plan.criteria.deposit;
        const observed = report.storageChanges.find((s) => s.name === item)?.delta ?? 0;
        report.checks.storedAmount = { met: observed === count, requested: count, observed };
      }
    }
    for (const [name, n] of Object.entries(plan.reserve))
      if (heldCount(final.inventory, name) < n) throw new Error(`Reserve lost for ${short(name)}.`);
    const failed = Object.entries(report.checks)
      .filter(([, c]) => !c.met)
      .map(([key]) => key);
    if (!result.met || failed.length)
      throw new Error(`Could not confirm ${failed.join(', ') || 'the original player'}.`);
    signal.throwIfAborted();
    report.status = 'verified';
  } catch (error) {
    report.reason = timeout.aborted ? 'Task timed out.' : error.message;
    if (lastJob) report.lastJob = lastJob;
    report.remaining = plan.steps.slice(report.completed.length).map((step) => step.title);
  } finally {
    if (acquired) await adapter.release();
    const after = await adapter.observe().catch(() => null);
    report.elapsedSeconds = elapsed(started);
    report.manualControl = !!(samePlayer(after, plan) && after.mode === 'manual' && !after.stopping);
    if (samePlayer(after, plan) && Array.isArray(after.inventory)) {
      report.inventoryChanges = changes(initial.inventory, after.inventory);
      const contents = after.containers?.find((c) => sameBlock(c, plan.area.storage))?.items;
      if (storageBefore && contents && !report.storageChanges)
        report.lastObservedStorageChanges = changes(storageBefore, contents);
      report.position = after.player.position;
    }
    if (!report.manualControl) {
      report.status = 'stopped';
      report.reason ??= 'Could not confirm manual control. Check the character and use F8 or stop.';
    }
    if (report.status !== 'verified' && acquired)
      report.notice =
        'Check inventory, storage and the last action before retrying. Withdrawn items, furnace contents or placed blocks may remain.';
  }
  return report;
}
