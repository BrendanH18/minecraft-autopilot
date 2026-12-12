// The bounded smelting allowlist shared by protocol validation, the demo, the server bot, the planner, and criteria.
// Each output lists the items a plain furnace smelts into it in vanilla 1.21.1. A furnace slot holds one kind of item,
// so one smelt uses one input type and one fuel type. `SmeltingRecipes.java` mirrors this file for the Fabric mod.
import { PLANKS, WOODS, describeMissing } from './recipes.js';

const id = (name) => `minecraft:${name}`;
const short = (name) => name.replace('minecraft:', '');
const xyz = ({ x, y, z }) => `${x} ${y} ${z}`;

/** The eight collectible logs: charcoal's inputs, and a fuel. */
export const LOGS = Object.freeze(WOODS.map((wood) => id(`${wood}_log`)));

const entries = [
  ['charcoal', LOGS],
  ['stone', [id('cobblestone')]],
  ['smooth_stone', [id('stone')]],
  ['glass', [id('sand'), id('red_sand')]],
  ['iron_ingot', [id('raw_iron')]],
  ['cooked_beef', [id('beef')]],
  ['cooked_porkchop', [id('porkchop')]],
  ['cooked_chicken', [id('chicken')]],
  ['cooked_mutton', [id('mutton')]],
  ['baked_potato', [id('potato')]],
];

/** Smeltable outputs by namespaced item ID, each with the inputs that smelt into it, in order of preference. */
export const SMELTS = Object.freeze(
  Object.fromEntries(
    entries.map(([name, inputs]) => [id(name), Object.freeze({ output: id(name), inputs: Object.freeze(inputs) })]),
  ),
);
/** Smeltable outputs without the namespace, for help text and prompts. */
export const SMELTABLE_ITEMS = Object.freeze(entries.map(([name]) => name));
/** The most output items one smelt action may request: sixteen items take 160 s. */
export const MAX_SMELT_COUNT = 16;
/** A furnace smelts one item in 200 game ticks, 10 s at full server speed. */
export const SMELT_TICKS = 200;
/** How long a smelt waits for the next item before it reports a stalled furnace. */
export const SMELT_STALL_MS = 30_000;
/** Added to the ordinary action timeout for each requested item. */
export const SMELT_BUDGET_MS = 15_000;

/** A furnace burns every plank type but the two Nether ones. */
const FUEL_PLANKS = Object.freeze(PLANKS.filter((name) => !/crimson|warped/.test(name)));

/** Accepted fuels and how many game ticks one item burns. Listed order breaks ties. */
export const FUELS = Object.freeze([
  Object.freeze({ items: Object.freeze([id('coal'), id('charcoal')]), ticks: 1600 }),
  Object.freeze({ items: FUEL_PLANKS, ticks: 300 }),
  Object.freeze({ items: LOGS, ticks: 300 }),
]);

/** How many fuel items burning `ticks` each smelt `count` items in an unlit furnace. */
export function fuelFor(count, ticks) {
  return Math.ceil((count * SMELT_TICKS) / ticks);
}

function totals(inventory) {
  const held = new Map();
  for (const stack of inventory) held.set(stack.name, (held.get(stack.name) || 0) + stack.count);
  return held;
}

/**
 * Plans one smelt of `count` outputs from held stacks ({ name, count }).
 * The input is the first listed one held in full. The fuel is the held fuel type that covers the whole smelt and wastes
 * the least burn time, never counting the items chosen as input. An `ok` plan names `input` and `fuel` ({ name, count });
 * otherwise `message` says what is missing.
 */
export function planSmelt(recipe, count, inventory) {
  const held = totals(inventory);
  const have = (name) => held.get(name) || 0;
  const output = short(recipe.output);
  const input = recipe.inputs.find((name) => have(name) >= count);
  if (!input) {
    const best = recipe.inputs.reduce((most, name) => (have(name) > have(most) ? name : most));
    const missing = have(best) > 0 ? { items: [best], count: count - have(best) } : { items: recipe.inputs, count };
    const oneType = recipe.inputs.length > 1 ? ' One smelt uses a single input type.' : '';
    return { ok: false, message: `Missing input for ${count} ${output}: ${describeMissing([missing])}.${oneType}` };
  }
  let fuel = null;
  for (const { items, ticks } of FUELS) {
    const needed = fuelFor(count, ticks);
    const waste = needed * ticks - count * SMELT_TICKS;
    const name = items.find((item) => have(item) - (item === input ? count : 0) >= needed);
    if (name && (!fuel || waste < fuel.waste)) fuel = { name, count: needed, waste };
  }
  if (!fuel)
    return {
      ok: false,
      message: `Missing fuel for ${count} ${output}: need ${fuelFor(count, 1600)} coal or charcoal, or ${fuelFor(count, 300)} planks or logs of one type beyond the input.`,
    };
  return { ok: true, input: { name: input, count }, fuel: { name: fuel.name, count: fuel.count } };
}

/**
 * Room for the output in the 36 main slots once an `ok` plan's input and fuel are in the furnace. `inventory` lists the
 * main slots' stacks ({ name, count }). A stack frees its slot only when the plan uses every held item of that type, so
 * the answer does not depend on which stacks a backend takes from. Fuel of the output's own type (charcoal burned to make
 * charcoal) makes that much room wherever it is taken from. Every smeltable output stacks to 64.
 */
export function smeltRoom(plan, output, inventory) {
  const held = totals(inventory);
  const used = new Map();
  for (const { name, count } of [plan.input, plan.fuel]) used.set(name, (used.get(name) || 0) + count);
  let occupied = 0;
  let partial = 0;
  for (const stack of inventory) {
    if (stack.count <= 0 || used.get(stack.name) === held.get(stack.name)) continue;
    occupied++;
    if (stack.name === output) partial += Math.max(0, 64 - stack.count);
  }
  const burned = plan.fuel.name === output && plan.fuel.count < held.get(output) ? plan.fuel.count : 0;
  return (36 - occupied) * 64 + partial + burned;
}

const contents = (stacks) => stacks.map(({ name, count }) => `${count} ${short(name)}`).join(', ');

/**
 * Smelt job sentences, worded the same on every backend. `at` is the furnace's block position, `item` the output,
 * `taken` how many outputs reached the inventory, and `count` how many were requested.
 */
export const smeltMessages = Object.freeze({
  noFurnace: (item) => `Smelting ${short(item)} needs a furnace; none is within 16 blocks and none is held.`,
  /** A prefix for every later message of the job, like craft's placed-table prefix. */
  placed: (at) => `Placed a furnace at ${xyz(at)}. `,
  unreachable: (at) => `Could not reach the furnace at ${xyz(at)}.`,
  gone: (at) => `The furnace at ${xyz(at)} is gone.`,
  notOpened: (at) => `The furnace at ${xyz(at)} did not open.`,
  /** `stacks` lists what the input, fuel, and output slots hold, in that order. */
  inUse: (at, stacks) => `The furnace at ${xyz(at)} is in use (${contents(stacks)}). Empty it first.`,
  started: (count, item, at) => `Smelting ${count} ${short(item)} in the furnace at ${xyz(at)}.`,
  progress: (taken, count, item) => `Smelted ${taken} of ${count} ${short(item)}.`,
  /** `fuelLeft` when unburned fuel could not be taken back. */
  done: (count, item, at, fuelLeft = false) =>
    `Smelted ${count} ${short(item)} in the furnace at ${xyz(at)}.${fuelLeft ? ' Unburned fuel stays in the furnace.' : ''}`,
  inventoryFull: (taken, count, item) => `Inventory full; smelted ${taken} of ${count} ${short(item)}.`,
  stalled: (at, taken, count, item) =>
    `The furnace at ${xyz(at)} stopped smelting; smelted ${taken} of ${count} ${short(item)}.`,
  closed: (at, taken, count, item) =>
    `The furnace at ${xyz(at)} closed unexpectedly; smelted ${taken} of ${count} ${short(item)}.`,
  /** Appended whenever a smelt ends after loading the furnace without taking everything out. */
  keeps: (at, remaining) =>
    remaining > 0
      ? ` The furnace at ${xyz(at)} still holds the other ${remaining}, smelted or not, and any unburned fuel.`
      : ` The furnace at ${xyz(at)} may still hold unburned fuel.`,
  /**
   * What a cancelled, stopped, expired, or timed-out smelt had done: appended to the reason the job ended.
   * `placed` is the position of a furnace this job placed, and `loaded` whether items went into the furnace.
   */
  interrupted: ({ placed = null, loaded = false, taken = 0, count, item, at }) =>
    `${placed ? smeltMessages.placed(placed) : ''}${
      loaded ? smeltMessages.progress(taken, count, item) + smeltMessages.keeps(at, count - taken) : ''
    }`.trim(),
});
