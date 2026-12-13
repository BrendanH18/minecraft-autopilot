import { setTimeout as delay } from 'node:timers/promises';
import { RECIPES, craftsFor, describeMissing, planCraft } from './recipes.js';
import { FUELS, SMELTS, SMELT_TICKS, planSmelt, smeltMessages, smeltRoom } from './smelting.js';
import { EMPTY_BLOCKS, buildMessages, heldCount, overlapsPlayer, planBuild } from './building.js';
import { harvestCells, sameBlock, smeltingStock } from './task-area.js';

export const demoScenarios = ['default', 'hungry', 'hostile', 'stocked', 'full', 'workshop'];
const MAIN_SLOTS = 36;
const STACK_SIZE = 64;
const short = (name) => name.replace('minecraft:', '');
// Tools do not stack; every other demo item stacks to 64.
const stackSize = (name) => (/_(?:pickaxe|axe|shovel)$/.test(name) ? 1 : STACK_SIZE);
/** Room for `name` in the 36 main slots: empty slots plus partial stacks of it. */
function roomFor(inventory, name) {
  const used = inventory.filter((stack) => stack.count > 0);
  const partial = used
    .filter((stack) => stack.name === name)
    .reduce((sum, stack) => sum + Math.max(0, stackSize(name) - stack.count), 0);
  return (MAIN_SLOTS - used.length) * stackSize(name) + partial;
}
/** Adds up to `count` of `name`, partial stacks first, then empty main slots; returns how many fit. */
function addItems(inventory, name, count) {
  let remaining = count;
  for (const stack of inventory.filter((stack) => stack.name === name && stack.count > 0)) {
    const added = Math.min(remaining, Math.max(0, stackSize(name) - stack.count));
    stack.count += added;
    remaining -= added;
  }
  while (remaining > 0) {
    const used = new Set(inventory.filter((stack) => stack.count > 0).map((stack) => stack.slot));
    const slot = Array.from({ length: MAIN_SLOTS }, (_, index) => index).find((index) => !used.has(index));
    if (slot === undefined) break;
    const added = Math.min(remaining, stackSize(name));
    inventory.push({ slot, name, count: added });
    remaining -= added;
  }
  return count - remaining;
}
/** Removes `count` of `name` from the inventory's stacks in slot order. */
function removeItems(inventory, name, count) {
  let remaining = count;
  for (const stack of inventory.filter((stack) => stack.name === name)) {
    const taken = Math.min(stack.count, remaining);
    stack.count -= taken;
    remaining -= taken;
  }
}
// The one block the demo world starts with besides its chest.
const OAK_LOG = Object.freeze({ name: 'minecraft:oak_log', x: 5, y: 64, z: 5 });
const cellKey = ({ x, y, z }) => `${x},${y},${z}`;
// Build pacing: each block is placed this long after the last, so a cancel, stop, or expiry can land between blocks.
const BUILD_STEP_MS = 40;
const FULL_STACKS = [
  ['minecraft:cobblestone', 20],
  ['minecraft:dirt', 10],
  ['minecraft:sand', 5],
];

/** A simulation for exercising the protocol; deliberately does not claim real gameplay. */
export class DemoDriver {
  constructor({ scenario = 'default' } = {}) {
    if (!demoScenarios.includes(scenario))
      throw new Error(`Unknown demo scenario: ${scenario}. Use ${demoScenarios.join(', ')}.`);
    this.scenario = scenario;
    this.player = {
      name: 'DemoPlayer',
      uuid: 'demo',
      health: 20,
      hunger: 14,
      dimension: 'minecraft:overworld',
      position: { x: 0, y: 64, z: 0 },
    };
    this.inventory = [{ slot: 0, name: 'minecraft:bread', count: 8 }];
    this.home = null;
    this.chest = { name: 'minecraft:chest', x: 3, y: 64, z: 3, items: null };
    // Set once a held crafting table is placed for a table recipe.
    this.craftingTable = null;
    // Furnaces placed from the inventory, each { x, y, z, slots: { input, fuel, output } }; a slot is null or { name, count }.
    this.furnaces = [];
    // Blocks placed by build, by "x,y,z". They are not listed in observe(); inspect_blocks reads them.
    this.built = new Map();
    this.hasLog = true;
    if (scenario === 'workshop') {
      this.player.hunger = 20;
      this.home = { ...this.player.position };
      this.craftingTable = { x: 2, y: 64, z: 1 };
      this.furnaces.push({ x: 2, y: 64, z: -1, slots: { input: null, fuel: null, output: null } });
      this.chest.items = [
        { name: 'minecraft:cobblestone', count: 64 },
        { name: 'minecraft:oak_log', count: 16 },
        { name: 'minecraft:coal', count: 2 },
      ];
      this.built.set('0,67,0', 'minecraft:stone');
      for (let x = 6; x <= 9; x++)
        for (let z = 4; z <= 7; z++) for (let y = 64; y <= 67; y++) this.built.set(cellKey({ x, y, z }), OAK_LOG.name);
    }
    this.threats = [];
    this.stopCount = 0;
    if (scenario === 'hungry') Object.assign(this.player, { health: 10, hunger: 4 });
    if (scenario === 'hostile') this.threats.push({ type: 'minecraft:zombie', x: 4, y: 64, z: -3 });
    if (scenario === 'full') {
      // Bread plus 35 full stacks occupies every main slot, so collection fails until a stack is stored.
      for (const [name, stacks] of FULL_STACKS)
        for (let i = 0; i < stacks; i++) this.inventory.push({ slot: this.inventory.length, name, count: 64 });
    }
    if (scenario === 'stocked')
      Object.assign(this.chest, {
        items: [
          { name: 'minecraft:oak_log', count: 12 },
          { name: 'minecraft:cobblestone', count: 5 },
        ],
        observedAt: Date.now(),
      });
  }
  observe() {
    const { x, y, z } = this.player.position;
    const threats = this.threats.map((threat) => ({
      ...threat,
      distance: Math.hypot(threat.x - x, threat.y - y, threat.z - z),
    }));
    return structuredClone({
      backend: 'demo',
      connected: true,
      paused: false,
      player: this.player,
      inventory: this.inventory,
      home: this.home,
      threats,
      survival: 'Simulation only',
      blocks: [
        ...(this.hasLog ? [OAK_LOG] : []),
        ...(this.craftingTable ? [{ name: 'minecraft:crafting_table', ...this.craftingTable }] : []),
        ...this.furnaces.map(({ x, y, z }) => ({ name: 'minecraft:furnace', x, y, z })),
      ],
      containers: [this.chest],
    });
  }
  async execute(action, { signal, onProgress, area }) {
    signal.throwIfAborted();
    if (area && ['deposit', 'withdraw', 'inspect_storage'].includes(action.type)) {
      if (!sameBlock(this.chest, area.storage)) throw new Error('The selected chest is missing.');
      this.chest.items ??= [];
    }
    if (
      area &&
      action.type === 'craft' &&
      RECIPES[action.item].table &&
      (!sameBlock(this.craftingTable, area.station) || this.distanceTo(area.station) > 16)
    )
      throw new Error('The selected crafting table is missing or too far away.');
    if (action.type === 'inspect_storage') {
      // Scoped like the server bot: only the one demo chest, and only once it has been opened.
      for (const { x, y, z } of action.containers || []) {
        if (x !== this.chest.x || y !== this.chest.y || z !== this.chest.z)
          throw new Error(`There is no chest or barrel at ${x} ${y} ${z}.`);
        if (!this.chest.items)
          throw new Error(
            `The container at ${x} ${y} ${z} has not been opened in this session, so it has no contents to refresh.`,
          );
      }
      this.chest.observedAt = Date.now();
      if (area) {
        const used = this.chest.items.reduce((n, s) => n + Math.ceil(s.count / stackSize(s.name)), 0);
        const partial = this.chest.items
          .filter((s) => s.name === 'minecraft:oak_log')
          .reduce((n, s) => n + Math.ceil(s.count / 64) * 64 - s.count, 0);
        this.chest.oakLogRoom = (27 - used) * 64 + partial;
      }
      return { message: action.containers ? 'Inspected the requested demo storage.' : 'Inspected demo storage.' };
    }
    if (action.type === 'set_home') {
      this.home = { ...this.player.position };
      return { message: 'Saved demo home.' };
    }
    if (action.type === 'wait') {
      await delay(action.seconds * 1000, undefined, { signal });
      return;
    }
    if (action.type === 'eat') {
      await delay(100, undefined, { signal });
      const food = this.inventory.find((item) => item.name === 'minecraft:bread' && item.count > 0);
      if (!food) throw new Error('No food.');
      food.count--;
      this.player.hunger = 20;
      return;
    }
    if (action.type === 'collect') {
      await delay(200, undefined, { signal });
      // Like the server bot: partial stacks of the target fill first, then empty main slots; what was collected stays.
      this.inventory = this.inventory.filter((stack) => stack.count > 0);
      let added = 0;
      if (area) {
        for (const cell of harvestCells(area)) {
          if (this.blockAt(cell).name !== action.block) continue;
          if (!addItems(this.inventory, action.block, 1)) break;
          this.built.delete(cellKey(cell));
          if (sameBlock(cell, OAK_LOG)) this.hasLog = false;
          if (++added === action.count) break;
        }
        if (added < action.count && roomFor(this.inventory, action.block) > 0)
          throw new Error(`Gathering plot exhausted after ${added} of ${action.count}.`);
      } else added = addItems(this.inventory, action.block, action.count);
      if (added < action.count)
        throw new Error(`Inventory full; collected ${added} of ${action.count} ${short(action.block)}.`);
      return { message: `Simulated collecting ${action.count} ${action.block}.` };
    }
    if (action.type === 'deposit') {
      await delay(200, undefined, { signal });
      const held = this.inventory
        .filter((item) => item.name === action.item)
        .reduce((sum, item) => sum + item.count, 0);
      if (held === 0 || action.count > held) throw new Error(`Only ${held} ${action.item} in inventory.`);
      let remaining = action.count ?? held;
      const amount = remaining;
      for (const item of this.inventory.filter((item) => item.name === action.item)) {
        const moved = Math.min(item.count, remaining);
        item.count -= moved;
        remaining -= moved;
      }
      this.inventory = this.inventory.filter((item) => item.count > 0);
      const items = this.chest.items || [];
      const before = structuredClone(items);
      this.chest.firstSeen ??= structuredClone(items);
      const stored = items.find((item) => item.name === action.item);
      if (stored) stored.count += amount;
      else items.push({ name: action.item, count: amount });
      this.chest.items = items;
      this.chest.observedAt = Date.now();
      const { name, x, y, z } = this.chest;
      return { message: `Simulated depositing ${amount} ${action.item}.`, container: { name, x, y, z, before } };
    }
    if (action.type === 'withdraw') return this.withdraw(action, signal);
    if (action.type === 'craft') return this.craft(action, signal, onProgress);
    if (action.type === 'smelt') return this.smelt(action, signal, onProgress, area);
    if (action.type === 'build') return this.build(action, signal, onProgress);
    if (action.type === 'inspect_blocks') {
      const blocks = action.cells.map((cell) => ({
        ...cell,
        ...(area ? this.blockAt(cell) : { name: this.blockAt(cell).name }),
      }));
      return { message: buildMessages.inspected(blocks.length), blocks };
    }
    const target = action.type === 'home' ? this.home : { x: action.x, y: action.y, z: action.z };
    if (!target) throw new Error('No home saved.');
    const start = { ...this.player.position };
    for (let step = 1; step <= 5; step++) {
      await delay(100, undefined, { signal });
      for (const axis of ['x', 'y', 'z'])
        this.player.position[axis] = start[axis] + ((target[axis] - start[axis]) * step) / 5;
      onProgress(`Moving: ${step * 20}%`);
    }
    return { message: 'Reached demo destination.' };
  }
  distanceTo(p) {
    const { x, y, z } = this.player.position;
    return Math.hypot(p.x - x, p.y - y, p.z - z);
  }
  // The demo has one chest: it is a candidate while unopened or while its last-seen contents include the item.
  async withdraw(action, signal) {
    const name = short(action.item);
    const known = this.chest.items;
    const at = this.player.position;
    const inRange = Math.hypot(this.chest.x - at.x, this.chest.y - at.y, this.chest.z - at.z) <= 16;
    if (!inRange || (known && !known.some((item) => item.name === action.item && item.count > 0)))
      throw new Error(
        `No chest or barrel within 16 blocks is known to hold ${name}, and none nearby is unopened. Move near storage that holds it first.`,
      );
    await delay(200, undefined, { signal });
    const items = this.chest.items || [];
    const before = structuredClone(items);
    this.chest.firstSeen ??= structuredClone(items);
    const stored = items.find((item) => item.name === action.item)?.count || 0;
    const requested = action.count ?? stored;
    this.inventory = this.inventory.filter((stack) => stack.count > 0);
    const withdrawn = addItems(this.inventory, action.item, Math.min(requested, stored));
    const left = stored - withdrawn;
    this.chest.items = items
      .map((item) => (item.name === action.item ? { ...item, count: left } : item))
      .filter((item) => item.count > 0);
    this.chest.observedAt = Date.now();
    const { x, y, z } = this.chest;
    const container = { name: this.chest.name, x, y, z, before };
    const where = `demo chest at ${x} ${y} ${z}`;
    const fail = (message) => {
      throw Object.assign(new Error(message), { container });
    };
    if (withdrawn < Math.min(requested, stored)) fail(`Inventory full; withdrew ${withdrawn} of ${requested} ${name}.`);
    if (stored === 0)
      fail(
        action.count === undefined
          ? `The ${where} holds no ${name}.`
          : `The ${where} holds no ${name}; withdrew 0 of ${requested} ${name}.`,
      );
    if (stored < requested)
      fail(`The ${where} held only ${stored} ${name}; withdrew ${withdrawn} of ${requested} ${name}.`);
    return { message: `Simulated withdrawing ${withdrawn} ${name} from the ${where}.`, container };
  }
  async craft(action, signal, onProgress) {
    const recipe = RECIPES[action.item];
    const name = short(action.item);
    if (!recipe) throw new Error(`${name} is not a supported crafting output.`);
    const crafts = craftsFor(recipe, action.count);
    this.inventory = this.inventory.filter((stack) => stack.count > 0);
    const plan = planCraft(recipe, crafts, this.inventory);
    if (!plan.ok) throw new Error(`Missing ingredients for ${action.count} ${name}: ${describeMissing(plan.missing)}.`);
    let placed = '';
    if (recipe.table) {
      const { x, y, z } = this.player.position;
      const table = this.craftingTable;
      if (!table || Math.hypot(table.x - x, table.y - y, table.z - z) > 16) {
        if (!this.inventory.some((stack) => stack.name === 'minecraft:crafting_table'))
          throw new Error(`Crafting ${name} needs a crafting table; none is within 16 blocks and none is held.`);
        // Built blocks can fill every spot beside the player; nothing is used up when there is no room.
        const spot = this.freeBlockBeside();
        if (!spot) throw new Error('No free block beside the player to place a crafting table on.');
        removeItems(this.inventory, 'minecraft:crafting_table', 1);
        this.inventory = this.inventory.filter((stack) => stack.count > 0);
        this.craftingTable = spot;
        placed = `Placed a crafting table at ${this.craftingTable.x} ${this.craftingTable.y} ${this.craftingTable.z}. `;
        onProgress(placed.trim());
      }
    }
    let made = 0;
    for (let done = 0; done < crafts; done++) {
      // Cancellation, takeover, expiry, and stop land between crafts; completed crafts stay.
      await delay(50, undefined, { signal });
      const once = planCraft(recipe, 1, this.inventory);
      const after = structuredClone(this.inventory);
      for (const { name: item, count } of once.consume) removeItems(after, item, count);
      if (roomFor(after, recipe.output) < recipe.yield)
        throw new Error(`${placed}Inventory full; crafted ${made} of ${action.count} ${name}.`);
      this.inventory = after.filter((stack) => stack.count > 0);
      made += addItems(this.inventory, recipe.output, recipe.yield);
    }
    return { message: `${placed}Simulated crafting ${made} ${name}.` };
  }
  /** The first block beside the player, east first, that holds no demo block. */
  freeBlockBeside() {
    const { x, y, z } = this.player.position;
    const taken = [this.chest, OAK_LOG, this.craftingTable, ...this.furnaces].filter(Boolean);
    return [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ]
      .map(([dx, dz]) => ({ x: Math.floor(x) + dx, y: Math.floor(y), z: Math.floor(z) + dz }))
      .find(
        (spot) =>
          !this.built.has(cellKey(spot)) &&
          !taken.some((block) => block.x === spot.x && block.y === spot.y && block.z === spot.z),
      );
  }
  /**
   * The demo world, as planBuild reads it: solid ground below y 64 (the player stands at y 64), the demo's own blocks
   * and the blocks it built, and air everywhere else. Every cell is loaded. The chest, crafting table, and furnaces
   * open a screen when clicked, so they are not solid for placing against.
   */
  blockAt(cell) {
    const built = this.built.get(cellKey(cell));
    if (built) return { name: built, solid: true };
    if (this.hasLog && sameBlock(cell, OAK_LOG)) return { name: OAK_LOG.name, solid: true };
    const same = (block) => block && block.x === cell.x && block.y === cell.y && block.z === cell.z;
    if (same(this.chest)) return { name: this.chest.name, solid: false };
    if (same(this.craftingTable)) return { name: 'minecraft:crafting_table', solid: false };
    if (this.furnaces.some(same)) return { name: 'minecraft:furnace', solid: false };
    if (cell.y < 63) return { name: 'minecraft:stone', solid: true };
    if (cell.y === 63) return { name: 'minecraft:grass_block', solid: true };
    return { name: 'minecraft:air', solid: false };
  }
  /**
   * Moves the player off the cells it would stand in, like a bot stepping aside before placing: the nearest block
   * centre within 3 blocks with solid ground, room for feet and head, and no overlap with a cell still to fill.
   */
  stepAside(cells) {
    const { x, y, z } = this.player.position;
    const [bx, by, bz] = [Math.floor(x), Math.floor(y), Math.floor(z)];
    const empty = (cell) => EMPTY_BLOCKS.includes(this.blockAt(cell).name);
    for (let radius = 1; radius <= 3; radius++)
      for (let dx = -radius; dx <= radius; dx++)
        for (let dz = -radius; dz <= radius; dz++) {
          if (Math.max(Math.abs(dx), Math.abs(dz)) !== radius) continue;
          const spot = { x: bx + dx + 0.5, y: by, z: bz + dz + 0.5 };
          const feet = { x: bx + dx, y: by, z: bz + dz };
          if (!this.blockAt({ ...feet, y: by - 1 }).solid || !empty(feet) || !empty({ ...feet, y: by + 1 })) continue;
          if (cells.some((cell) => overlapsPlayer(cell, spot))) continue;
          this.player.position = spot;
          return true;
        }
    return false;
  }
  // Follows the shared build rules and sentences in building.js: plan first, then one block every 40 ms, each cell
  // checked again just before it is filled.
  async build(action, signal, onProgress) {
    const { block, cells } = action;
    this.inventory = this.inventory.filter((stack) => stack.count > 0);
    const plan = planBuild({ block, cells, inventory: this.inventory, position: this.player.position }, (cell) =>
      this.blockAt(cell),
    );
    if (!plan.ok) throw Object.assign(new Error(plan.message), { placed: [] });
    const count = plan.order.length;
    const placed = [];
    const progress = (index) =>
      buildMessages.interrupted({
        placed: placed.length,
        count,
        block,
        remaining: plan.order.slice(index).map(({ x, y, z }) => ({ x, y, z })),
      });
    onProgress(buildMessages.started(count, block));
    for (const [index, entry] of plan.order.entries()) {
      try {
        await delay(BUILD_STEP_MS, undefined, { signal });
      } catch (error) {
        if (!signal.aborted) throw error;
        // Cancellation, takeover, expiry, and stop land between blocks; placed blocks stay.
        const reason = signal.reason instanceof Error ? signal.reason : new Error('Aborted.', { cause: signal.reason });
        throw Object.assign(reason, { progress: progress(index), placed: [...placed] });
      }
      const cell = { x: entry.x, y: entry.y, z: entry.z };
      const fail = (message) => {
        throw Object.assign(new Error(`${message} ${progress(index)}`), { placed: [...placed] });
      };
      if (heldCount(this.inventory, block) < 1) fail(buildMessages.ranOut(block));
      const found = this.blockAt(cell);
      if (!EMPTY_BLOCKS.includes(found.name)) fail(buildMessages.filled(cell, found.name));
      if (!this.blockAt(entry.against).solid) fail(buildMessages.supportGone(cell));
      if (overlapsPlayer(cell, this.player.position) && !this.stepAside(plan.order.slice(index)))
        fail(buildMessages.unreachable(cell));
      removeItems(this.inventory, block, 1);
      this.inventory = this.inventory.filter((stack) => stack.count > 0);
      this.built.set(cellKey(cell), block);
      placed.push(cell);
      onProgress(buildMessages.progress(placed.length, count, block));
    }
    return { message: buildMessages.done(count, block).replace(/^Placed/, 'Simulated placing'), placed };
  }
  // Follows the shared smelt rules and sentences in smelting.js; the furnace turns out one item every 50 ms.
  async smelt(action, signal, onProgress, area) {
    const recipe = SMELTS[action.item];
    if (!recipe) throw new Error(`${short(action.item)} is not a supported smelting output.`);
    const { item, count } = action;
    this.inventory = this.inventory.filter((stack) => stack.count > 0);
    const plan = planSmelt(recipe, count, area ? smeltingStock(this.inventory, {}, area.fuel, count) : this.inventory);
    if (area && plan.ok && plan.fuel.name !== area.fuel) throw new Error('The approved fuel is no longer available.');
    if (!plan.ok) throw new Error(plan.message);
    if (smeltRoom(plan, recipe.output, this.inventory) < count)
      throw new Error(smeltMessages.inventoryFull(0, count, item));
    const { x, y, z } = this.player.position;
    const distance = (block) => Math.hypot(block.x - x, block.y - y, block.z - z);
    let furnace = this.furnaces
      .filter((block) => distance(block) <= 16 && (!area || sameBlock(area.station, block)))
      .sort((a, b) => distance(a) - distance(b))[0];
    if (area && !furnace) throw new Error('The selected furnace is missing or too far away.');
    const placed = !furnace;
    if (placed) {
      if (!this.inventory.some((stack) => stack.name === 'minecraft:furnace'))
        throw new Error(smeltMessages.noFurnace(item));
      const spot = this.freeBlockBeside();
      if (!spot) throw new Error('No free block beside the player to place a furnace on.');
      removeItems(this.inventory, 'minecraft:furnace', 1);
      furnace = { ...spot, slots: { input: null, fuel: null, output: null } };
      this.furnaces.push(furnace);
    }
    const at = { x: furnace.x, y: furnace.y, z: furnace.z };
    const prefix = placed ? smeltMessages.placed(at) : '';
    if (placed) onProgress(prefix.trim());
    const { slots } = furnace;
    const inside = [slots.input, slots.fuel, slots.output].filter(Boolean);
    if (inside.length) throw new Error(smeltMessages.inUse(at, inside));
    for (const { name, count: moved } of [plan.input, plan.fuel]) removeItems(this.inventory, name, moved);
    this.inventory = this.inventory.filter((stack) => stack.count > 0);
    slots.input = { ...plan.input };
    slots.fuel = { ...plan.fuel };
    onProgress(prefix + smeltMessages.started(count, item, at));
    const less = (stack) => (stack.count > 1 ? { ...stack, count: stack.count - 1 } : null);
    const burns = FUELS.find(({ items }) => items.includes(plan.fuel.name)).ticks;
    let burning = 0;
    let taken = 0;
    while (taken < count) {
      try {
        await delay(50, undefined, { signal });
      } catch (error) {
        if (!signal.aborted) throw error;
        // Cancellation, takeover, expiry, and stop land between items; what is in the furnace stays there.
        const reason = signal.reason instanceof Error ? signal.reason : new Error('Aborted.', { cause: signal.reason });
        const progress = smeltMessages.interrupted({
          placed: placed ? at : null,
          loaded: true,
          taken,
          count,
          item,
          at,
        });
        throw Object.assign(reason, { progress });
      }
      // A furnace lights the next fuel item only when the last one has burned out.
      while (burning < SMELT_TICKS) {
        burning += burns;
        slots.fuel = less(slots.fuel);
      }
      burning -= SMELT_TICKS;
      slots.input = less(slots.input);
      // smeltRoom already made sure every output fits.
      addItems(this.inventory, recipe.output, 1);
      taken++;
      onProgress(prefix + smeltMessages.progress(taken, count, item));
    }
    // Whole fuel items the furnace never lit come back. A plan loads exactly what the smelt burns, so none are left.
    if (slots.fuel) {
      const back = addItems(this.inventory, slots.fuel.name, slots.fuel.count);
      slots.fuel = back < slots.fuel.count ? { ...slots.fuel, count: slots.fuel.count - back } : null;
    }
    const done = smeltMessages.done(count, item, at, Boolean(slots.fuel));
    return { message: prefix + done.replace(/^Smelted/, 'Simulated smelting') };
  }
  stop() {
    this.stopCount++;
  }
}
