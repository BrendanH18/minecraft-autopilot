import { isDeepStrictEqual } from 'node:util';
import { createHash } from 'node:crypto';
import { heldCount, overlapsPlayer } from './building.js';
import { assertPlayable, normalizeAction } from './protocol.js';
import { RECIPES, planCraft, craftsFor } from './recipes.js';
import { SMELTS, MAX_SMELT_COUNT, fuelFor, planSmelt } from './smelting.js';
import { blockOf, point, region, taskArea, taskBatch, smeltingStock } from './task-area.js';

const oak = 'minecraft:oak_log';
const stone = 'minecraft:cobblestone';
const charcoal = 'minecraft:charcoal';
const stick = 'minecraft:stick';
const planks = 'minecraft:oak_planks';
const tools = ['minecraft:stone_pickaxe', 'minecraft:stone_axe', 'minecraft:stone_shovel'];
const words = [
  'zero',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
  'eleven',
  'twelve',
  'thirteen',
  'fourteen',
  'fifteen',
  'sixteen',
];

function quantity(word, max = 64) {
  const count = /^\d+$/.test(word) ? Number(word) : words.indexOf(word);
  if (count < 1 || count > max) throw new Error(`Use a quantity between 1 and ${max}.`);
  return count;
}

// Accept only whole requests. A recognized prefix with an unfamiliar restriction must not start a job.
export function parseTask(goal) {
  if (typeof goal !== 'string' || goal.length > 240) throw new Error('Enter a task of at most 240 characters.');
  const text = goal
    .trim()
    .toLowerCase()
    .replace(/^please\s+/, '')
    .replace(/[.!]$/, '')
    .replace(/,/g, ' ')
    .replace(/\s+/g, ' ');
  const gather =
    /^(?:gather|collect|get|fetch)(?: me)?( and store)? (\w+) (?:additional |more )?oak logs?(?: (?:and )?(?:store|deposit|put away|put) (them|the logs|\w+)(?: away| (?:in|into) (?:the |my |a )?(?:nearby )?(?:chest|barrel|storage))?)?(?: (?:and )?(?:come|go|return|head)(?: back)? home)?$/.exec(
      text,
    );
  if (gather && (gather[1] || gather[3])) {
    const count = quantity(gather[2]);
    if (gather[3] && !['them', 'the logs'].includes(gather[3]) && quantity(gather[3]) !== count)
      throw new Error('Use the same quantity for gathering and storage.');
    return { kind: 'gather', count };
  }
  if (/^(?:replenish|restock|make|craft) (?:my |the |a set of )?stone tools$/.test(text)) return { kind: 'tools' };
  const smelt = /^(?:make|smelt|produce) (\w+) charcoal$/.exec(text);
  if (smelt) return { kind: 'charcoal', count: quantity(smelt[1], MAX_SMELT_COUNT) };
  if (/^build (?:me )?(?:a )?(?:small )?(?:cobblestone )?storage shed$/.test(text)) return { kind: 'shed' };
  const guard = /^guard(?: (?:my |the )?(?:shelter|home))? for (\w+) (seconds?|minutes?)$/.exec(text);
  if (guard) {
    const minutes = guard[2].startsWith('minute');
    return { kind: 'guard', seconds: quantity(guard[1], minutes ? 60 : 3600) * (minutes ? 60 : 1) };
  }
  throw new Error(
    'Try “gather and store 8 oak logs”, “replenish my stone tools”, “make 16 charcoal”, “build a small storage shed” or “guard for 30 minutes”. Extra instructions are unsupported.',
  );
}

export function shedAt(at) {
  const walls = [],
    clear = [],
    floor = [];
  for (let y = 0; y < 3; y++)
    for (let z = 0; z < 4; z++)
      for (let x = 0; x < 4; x++) {
        const cell = { x: at.x + x, y: at.y + y, z: at.z + z };
        if (!y) floor.push({ ...cell, y: cell.y - 1 });
        // Keep an open north doorway and a 2×2 interior. Place the roof last.
        if (y < 2 && ((z === 0 && x === 1) || (x > 0 && x < 3 && z > 0 && z < 3))) clear.push(cell);
        else walls.push(cell);
      }
  return { walls, clear, floor };
}

const sum = (inventory, items) => items.reduce((n, item) => n + heldCount(inventory, item), 0);
const short = (name) => name.replace(/^minecraft:/, '');
const SAFE_FOOD = new Set([
  'bread',
  'apple',
  'golden_carrot',
  'carrot',
  'baked_potato',
  'cooked_beef',
  'cooked_porkchop',
  'cooked_chicken',
  'cooked_mutton',
  'cooked_rabbit',
  'cooked_cod',
  'cooked_salmon',
  'melon_slice',
  'beetroot',
]);
export function hasFood(inventory) {
  return inventory.some(({ name, count }) => count > 0 && SAFE_FOOD.has(short(name)));
}

function quantityChange(inventory, name, amount) {
  const stack = inventory.find((s) => s.name === name);
  if (stack) stack.count += amount;
  else inventory.push({ name, count: amount });
}

export function approvalCode(plan) {
  return createHash('sha256').update(JSON.stringify(plan)).digest('hex').slice(0, 20);
}

export function actionCost(action, inventory, reserve = {}) {
  if (action.type === 'craft') {
    const recipe = RECIPES[action.item];
    const plan = planCraft(recipe, craftsFor(recipe, action.count), inventory);
    if (!plan.ok) throw new Error(`Missing ingredients for ${short(action.item)}.`);
    return plan.consume;
  }
  if (action.type === 'smelt') {
    const plan = planSmelt(SMELTS[action.item], action.count, smeltingStock(inventory, reserve));
    if (!plan.ok) throw new Error(plan.message);
    return [plan.input, plan.fuel];
  }
  if (action.type === 'build') return [{ name: action.block, count: action.cells.length }];
  if (action.type === 'deposit') return [{ name: action.item, count: action.count }];
  return [];
}
export function checkSupplies(step, inventory, reserve) {
  if (!isDeepStrictEqual(actionCost(step.action, inventory, reserve), step.cost))
    throw new Error('The materials or fuel changed. Review a fresh plan.');
  for (const name of new Set(step.cost.map((stack) => stack.name))) {
    const count = heldCount(step.cost, name);
    if (heldCount(inventory, name) < count + (reserve[name] ?? 0))
      throw new Error(`Need ${count} spendable ${short(name)}. Check the inventory and reserves.`);
  }
}
export function parseReserve(entry) {
  const m = /^(?:minecraft:)?([a-z0-9_]+):(\d+)$/.exec(entry);
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 36 * 64)
    throw new Error('Use item:count with a positive held amount, like oak_log:4.');
  const name = `minecraft:${m[1]}`;
  if (![oak, planks, stick, stone, 'minecraft:coal'].includes(name))
    throw new Error(
      'Reserve oak_log, oak_planks, stick, cobblestone or coal. Food and tool durability can be used during a task.',
    );
  return { name, count: Number(m[2]) };
}

function reserves(list, inventory) {
  const result = {};
  for (const entry of list) {
    const { name, count } = parseReserve(entry);
    if (heldCount(inventory, name) < count) throw new Error(`Cannot reserve ${entry} from current inventory.`);
    result[name] = Math.max(result[name] ?? 0, count);
  }
  return result;
}

export function planTask(goal, options, state) {
  const intent = parseTask(goal);
  assertPlayable(state);
  if (!state.home) throw new Error('Save home at your shelter before planning a task.');
  if (!Array.isArray(state.inventory)) throw new Error('Inventory is unavailable.');
  const home = blockOf(state.home);
  const { kind, count } = intent;
  const area = { home, radius: options.radius ?? 24, protect: (options.protect ?? []).map(region) };
  const reserve = reserves(options.keep ?? [], state.inventory);
  const inventory = [];
  for (const { name, count } of state.inventory) quantityChange(inventory, name, count);
  const duration = options.minutes ?? (kind === 'guard' ? Math.ceil(intent.seconds / 60) + 2 : 10);
  if (
    !Number.isFinite(duration) ||
    duration <= 0 ||
    duration > 120 ||
    (kind === 'guard' && duration * 60 <= intent.seconds)
  )
    throw new Error('Set a positive time limit up to 120 minutes, longer than the guard duration.');
  const criteria = { returnHome: true, homeRadius: 2, minHealth: 9, minHunger: 7 };
  const steps = [];
  const stock = [];
  function add(title, raw) {
    const action = normalizeAction(raw);
    const cost = actionCost(action, inventory, reserve);
    const step = { title, action, cost };
    checkSupplies(step, inventory, reserve);
    steps.push(step);
    for (const { name, count } of cost) quantityChange(inventory, name, -count);
    if (action.type === 'craft') {
      const recipe = RECIPES[action.item];
      quantityChange(inventory, action.item, craftsFor(recipe, action.count) * recipe.yield);
    }
    if (action.type === 'collect') quantityChange(inventory, action.block, action.count);
    if (action.type === 'withdraw' || action.type === 'smelt') quantityChange(inventory, action.item, action.count);
  }
  function gather(n) {
    if (!options.plot)
      throw new Error('Select an oak harvest plot with --plot x,y,z:x,y,z. Only mark disposable logs.');
    if (state.backend === 'fabric') {
      const hotbar = state.inventory.filter((s) => s.slot >= 0 && s.slot < 9);
      if (hotbar.length === 9 && !hotbar.some((s) => s.name.endsWith('_axe')))
        throw new Error('Keep an axe or an empty slot on the hotbar for gathering.');
    }
    area.plot = region(options.plot);
    add(`Gather ${n} new oak logs in the marked plot`, { type: 'collect', block: oak, count: n });
  }
  function storage() {
    if (!options.storage) throw new Error('Choose a single chest or barrel using --storage x,y,z.');
    area.storage = point(options.storage);
  }
  function station(name) {
    if (!options.station) throw new Error(`Select an existing ${name} using --station x,y,z.`);
    area.station = point(options.station);
  }
  function supply(item, n) {
    if (n <= 0) return;
    if (item === oak && options.plot) return gather(n);
    if (!options.storage) throw new Error(`Need ${n} more ${short(item)}. Bring supplies or select --storage x,y,z.`);
    storage();
    stock.push({ name: item, count: n });
    add(`Withdraw ${n} ${short(item)}`, { type: 'withdraw', item, count: n });
  }
  function available(names) {
    return sum(inventory, names) - names.reduce((n, item) => n + (reserve[item] ?? 0), 0);
  }
  if (kind === 'gather') {
    storage();
    gather(count);
    add(`Store ${count} oak logs in the selected container`, { type: 'deposit', item: oak, count });
    criteria.collect = { block: oak, count };
    criteria.deposit = { item: oak, count };
  } else if (kind === 'tools') {
    const missing = tools.filter((name) => !heldCount(inventory, name));
    if (missing.length) station('crafting table');
    const need = missing.reduce((n, name) => n + RECIPES[name].ingredients[0].count, 0);
    supply(stone, need - available([stone]));
    const sticks = missing.length * 2 - available([stick]);
    if (sticks > 0) {
      const boards = craftsFor(RECIPES[stick], sticks) * 2 - available([planks]);
      if (boards > 0) {
        supply(oak, craftsFor(RECIPES[planks], boards) - available([oak]));
        add('Turn oak logs into planks', { type: 'craft', item: planks, count: boards });
      }
      add('Craft sticks', { type: 'craft', item: stick, count: sticks });
    }
    for (const item of missing) add(`Craft a ${short(item)}`, { type: 'craft', item, count: 1 });
  } else if (kind === 'charcoal') {
    station('furnace');
    supply(oak, count - available([oak]));
    const batch = planSmelt(SMELTS[charcoal], count, smeltingStock(inventory, reserve));
    if (!batch.ok) {
      if (!options.storage && options.plot) {
        const needed = fuelFor(count, 300) - available([planks]);
        supply(oak, craftsFor(RECIPES[planks], needed) + count - available([oak]));
        if (needed > 0) add('Craft oak planks for fuel', { type: 'craft', item: planks, count: needed });
      } else supply('minecraft:coal', fuelFor(count, 1600) - available(['minecraft:coal']));
    }
    add(`Smelt ${count} charcoal in the selected furnace`, { type: 'smelt', item: charcoal, count });
    criteria.smelt = { item: charcoal, count };
  } else if (kind === 'shed') {
    if (!options.at) throw new Error('Choose the lowest north-west corner of the shed using --at x,y,z.');
    const { walls, clear } = shedAt(point(options.at));
    const footprint = [...walls, ...clear];
    if (
      footprint.some(
        (p) =>
          overlapsPlayer(p, state.player.position) ||
          (p.x === home.x && p.z === home.z && p.y >= home.y && p.y <= home.y + 1),
      )
    )
      throw new Error('Keep the entire shed clear of your saved home and player.');
    area.build = walls;
    supply(stone, walls.length - available([stone]));
    add(`Place ${walls.length} cobblestone for a 4×4 shed, doorway north`, {
      type: 'build',
      block: stone,
      cells: walls,
    });
    criteria.build = { block: stone, count: walls.length };
  } else {
    if (!hasFood(state.inventory)) throw new Error('Bring supported food before guarding, such as bread.');
    criteria.minHealth = 12;
    criteria.minHunger = 12;
  }
  const inspect = { type: 'inspect_storage', containers: [area.storage] };
  if (area.storage) {
    steps.unshift({
      title: 'Open only the selected container and check supplies or space',
      action: normalizeAction(inspect),
      cost: [],
    });
  }
  // The drivers look for stations and storage within 16 blocks of the current player.
  // Walk home between distant sites. A completed shed may make the last work position unreachable
  // on the return from a storage inspection, so leave the shed first.
  const homeStep = () => ({
    title: 'Return home between work sites',
    action: normalizeAction({ type: 'home' }),
    cost: [],
  });
  if (
    area.storage &&
    (area.build ||
      (area.station &&
        Math.hypot(area.station.x - area.storage.x, area.station.y - area.storage.y, area.station.z - area.storage.z) >
          9))
  ) {
    const site = (type) => ['craft', 'smelt', 'build'].includes(type);
    const first = steps.findIndex((step) => site(step.action.type));
    steps.splice(first, 0, homeStep());
  }
  // A plot may be far outside the storage or workstation's interaction range.
  const lastHarvest = steps.findLastIndex((step) => step.action.type === 'collect');
  if (lastHarvest >= 0 && steps[lastHarvest + 1]?.action.type !== 'home') steps.splice(lastHarvest + 1, 0, homeStep());
  const hasTools = kind === 'tools' && !steps.length;
  add(hasTools ? 'All three tools are held. Return home without crafting.' : 'Return to the original home', {
    type: 'home',
  });
  // Inspect from home so a change during the final walk invalidates the receipt.
  // Both clients return to the inspection start if they need to move to open it.
  if (area.storage) add('Reopen storage from home and verify its contents', inspect);
  if (kind === 'guard')
    steps.push({ title: `Watch health, food and shelter for ${intent.seconds} seconds`, guard: intent.seconds });
  area.batches = steps.map((step) => step.action && taskBatch(step.action)).filter(Boolean);
  if (kind === 'charcoal') area.fuel = steps.find((step) => step.action?.type === 'smelt').cost[1].name;
  const expectedChanges = inventory
    .map(({ name, count }) => ({ name, delta: count - heldCount(state.inventory, name) }))
    .filter((s) => s.delta)
    .sort((a, b) => a.name.localeCompare(b.name));
  return {
    intent,
    expectedChanges,
    controlEpoch: state.controlEpoch,
    area: taskArea(area, state),
    reserve,
    stock,
    criteria,
    steps,
    minutes: duration,
    player: { uuid: state.player.uuid, dimension: state.player.dimension },
    ...(kind === 'tools' && { tools }),
  };
}
