import { z } from 'zod';
import { normalizeAction, positionSchema } from './protocol.js';
import { DIMENSION_ID, WAYPOINT_NAME, waypointName } from './waypoints.js';
import { freeSlotsView, MAIN_SLOTS } from './cli-views.js';
import { CRAFTABLE_ITEMS, MAX_CRAFT_COUNT, RECIPES } from './recipes.js';
import { MAX_SMELT_COUNT, SMELTABLE_ITEMS, SMELTS } from './smelting.js';
import { BUILDABLE_BLOCKS, isBuildable } from './building.js';

export const COLLECTIBLE_BLOCKS = Object.freeze([
  'oak_log',
  'birch_log',
  'spruce_log',
  'jungle_log',
  'acacia_log',
  'dark_oak_log',
  'cherry_log',
  'mangrove_log',
  'dirt',
  'cobblestone',
  'sand',
]);
const collectible = new Set(COLLECTIBLE_BLOCKS);
const point = z.object({ x: z.number().finite(), y: z.number().finite(), z: z.number().finite() });
const inventory = z.array(z.object({ name: z.string(), count: z.number().int().nonnegative() }));
const blockPosition = z.object({ x: z.number().int(), y: z.number().int(), z: z.number().int() });
const container = blockPosition.extend({
  items: inventory.nullable(),
  firstSeen: inventory.optional(),
  sources: z
    .array(z.object({ id: z.string().min(1), items: inventory }))
    .min(1)
    .optional(),
});
const containers = z.array(container);
// What inspect_blocks reports for each listed cell; name is null for a cell that is not loaded.
const inspectedBlocks = z.array(blockPosition.extend({ name: z.string().nullable() }));
/** The most blocks a build criterion may ask for: a full main inventory of one block. */
export const MAX_BUILD_CRITERION = 2304;
// Task-scoped verification also matches by block name and current members (the bot, Fabric, and demo report both).
const scopedContainers = z.array(
  container.extend({ name: z.string().optional(), members: z.array(blockPosition).optional() }),
);
// What a deposit reports on the bot, Fabric, and demo: the container it used and that container's live contents just before the deposit.
const depositedContainer = blockPosition.extend({ name: z.string().optional(), before: inventory });
const criteriaSchema = z
  .object({
    collect: z
      .object({ block: z.string(), count: z.number().int().min(1).max(64) })
      .strict()
      .optional(),
    deposit: z
      .object({ item: z.string(), count: z.number().int().min(1).max(2304) })
      .strict()
      .optional(),
    withdraw: z
      .object({ item: z.string(), count: z.number().int().min(1).max(2304) })
      .strict()
      .optional(),
    craft: z
      .object({ item: z.string(), count: z.number().int().min(1).max(MAX_CRAFT_COUNT) })
      .strict()
      .optional(),
    smelt: z
      .object({ item: z.string(), count: z.number().int().min(1).max(MAX_SMELT_COUNT) })
      .strict()
      .optional(),
    build: z
      .object({ block: z.string(), count: z.number().int().min(1).max(MAX_BUILD_CRITERION) })
      .strict()
      .optional(),
    returnHome: z.boolean().optional(),
    homeRadius: z.number().finite().min(0).max(64).optional(),
    minHealth: z.number().finite().min(1).max(20).optional(),
    minHunger: z.number().int().min(0).max(20).optional(),
    destination: positionSchema.extend({ radius: z.number().finite().min(0).max(64).default(2) }).optional(),
    inventory: z
      .object({ item: z.string(), count: z.number().int().min(1).max(2304) })
      .strict()
      .optional(),
    maxThreats: z.number().int().min(0).optional(),
    maxInventory: z
      .object({ item: z.string(), count: z.number().int().min(0).max(2304) })
      .strict()
      .optional(),
    maxDistance: z.number().finite().min(0).max(10_000).optional(),
    minFreeSlots: z.number().int().min(0).max(MAIN_SLOTS).optional(),
    maxHealthLoss: z.number().finite().min(0).max(20).optional(),
    // Held plus last-read storage; the agent reopens every opened container before a final check counts storage.
    total: z
      .object({ item: z.string(), count: z.number().int().min(1).max(100_000) })
      .strict()
      .optional(),
    // A saved waypoint, resolved before the task so a later edit of waypoints.json cannot move the target.
    waypoint: positionSchema
      .extend({
        name: z.string().regex(WAYPOINT_NAME),
        dimension: z.string().max(100).regex(DIMENSION_ID),
        radius: z.number().finite().min(0).max(64).default(2),
      })
      .strict()
      .optional(),
    timeBudget: z.number().int().min(1).max(86_400).optional(),
  })
  .strict();

export function parseCollectionCriterion(value) {
  const match = /^(?:minecraft:)?([a-z0-9_]+):([0-9]+)$/.exec(value);
  if (!match || !collectible.has(match[1]))
    throw new Error('Use a supported collection target and count, for example oak_log:8.');
  const { block, count } = normalizeAction({ type: 'collect', block: match[1], count: Number(match[2]) });
  return { block, count };
}

export function parseDepositCriterion(value) {
  const match = /^(?:minecraft:)?([a-z0-9_]+):([0-9]+)$/.exec(value);
  if (!match) throw new Error('Use an item and count, for example oak_log:8.');
  const { item, count } = normalizeAction({ type: 'deposit', item: match[1], count: Number(match[2]) });
  return { item, count };
}

export function parseWithdrawCriterion(value) {
  const match = /^(?:minecraft:)?([a-z0-9_]+):([0-9]+)$/.exec(value);
  if (!match) throw new Error('Use an item and count, for example oak_log:8.');
  const { item, count } = normalizeAction({ type: 'withdraw', item: match[1], count: Number(match[2]) });
  return { item, count };
}

export function parseCraftCriterion(value) {
  const match = /^(?:minecraft:)?([a-z0-9_]+):([0-9]+)$/.exec(value);
  if (!match || !RECIPES[`minecraft:${match[1]}`])
    throw new Error(
      `Use a craftable item and count, for example stone_pickaxe:1. Craftable: ${CRAFTABLE_ITEMS.join(', ')}.`,
    );
  const { item, count } = normalizeAction({ type: 'craft', item: match[1], count: Number(match[2]) });
  return { item, count };
}

export function parseSmeltCriterion(value) {
  const match = /^(?:minecraft:)?([a-z0-9_]+):([0-9]+)$/.exec(value);
  const wanted = Number(match?.[2]);
  if (!match || !SMELTS[`minecraft:${match[1]}`] || wanted < 1 || wanted > MAX_SMELT_COUNT)
    throw new Error(
      `Use a smeltable item and a count from 1 to ${MAX_SMELT_COUNT}, for example charcoal:4. Smeltable: ${SMELTABLE_ITEMS.join(', ')}.`,
    );
  const { item, count } = normalizeAction({ type: 'smelt', item: match[1], count: wanted });
  return { item, count };
}

export function parseBuildCriterion(value) {
  const match = /^(?:minecraft:)?([a-z0-9_]+):([0-9]+)$/.exec(value);
  const wanted = Number(match?.[2]);
  if (!match || !isBuildable(match[1]) || wanted < 1 || wanted > MAX_BUILD_CRITERION)
    throw new Error(
      `Use a buildable block and a count from 1 to ${MAX_BUILD_CRITERION}, for example cobblestone:16. Buildable: ${BUILDABLE_BLOCKS.join(', ')}.`,
    );
  return { block: `minecraft:${match[1]}`, count: wanted };
}

export function parseInventoryCriterion(value) {
  return parseDepositCriterion(value);
}

/** An upper bound on held items; zero proves none remain, for example after storing everything. */
export function parseMaxInventoryCriterion(value) {
  const match = /^(?:minecraft:)?([a-z0-9_]+):([0-9]+)$/.exec(value);
  if (!match || Number(match[2]) > 2304)
    throw new Error('Use an item and a maximum count from 0 to 2304, for example oak_log:0.');
  return { item: normalizeAction({ type: 'deposit', item: match[1] }).item, count: Number(match[2]) };
}

/** An item total across the inventory and opened storage, for example cobblestone:128. */
export function parseTotalCriterion(value) {
  const match = /^(?:minecraft:)?([a-z0-9_]+):([0-9]+)$/.exec(value);
  if (!match || Number(match[2]) < 1 || Number(match[2]) > 100_000)
    throw new Error('Use an item and a total from 1 to 100000, for example cobblestone:128.');
  return { item: normalizeAction({ type: 'deposit', item: match[1] }).item, count: Number(match[2]) };
}

/** NAME or NAME,radius; the CLI resolves the name against waypoints.json before the task starts. */
export function parseWaypointCriterion(value) {
  const parts = value.split(',');
  if (parts.length > 2 || parts.some((part) => !part.trim()))
    throw new Error('Use a waypoint name or name,radius, for example base or base,4.');
  const name = waypointName(parts[0].trim());
  const radius = parts.length === 2 ? Number(parts[1]) : 2;
  if (!Number.isFinite(radius) || radius < 0 || radius > 64)
    throw new Error('The waypoint radius must be a number from 0 to 64.');
  return { name, radius };
}

/** Resolves a parsed waypoint criterion against saved waypoints. */
export function resolveWaypointCriterion({ name, radius }, waypoints) {
  const saved = waypoints.find((waypoint) => waypoint.name === name);
  if (!saved) throw new Error(`No waypoint named ${name}. Save one with: waypoint add ${name}`);
  return { name, x: saved.x, y: saved.y, z: saved.z, dimension: saved.dimension, radius };
}

/** Seconds the task may take, from 1 to 86400, measured from the start to the final check. */
export function parseTimeBudgetCriterion(value) {
  const seconds = Number(value);
  if (!/^[0-9]+$/.test(String(value).trim()) || !Number.isInteger(seconds) || seconds < 1 || seconds > 86_400)
    throw new Error('Use a whole number of seconds from 1 to 86400.');
  return seconds;
}

export function parseDestinationCriterion(value) {
  const parts = value.split(',');
  if (parts.length < 3 || parts.length > 4 || parts.some((part) => !part.trim()))
    throw new Error('Use x,y,z or x,y,z,radius for a destination.');
  const [x, y, z, radius = 2] = parts.map(Number);
  return criteriaSchema.shape.destination.parse({ x, y, z, radius });
}

/**
 * Checks explicit criteria only; free-form goal text is never parsed as a contract.
 * Collect, withdraw, craft, and smelt each require a held gain: the final held count minus the count held when the task
 * began, whatever produced it. Items a later craft or smelt consumes (planks into sticks, charcoal burned as fuel) no longer
 * count. When deposit names the same item as collect, craft, or smelt, items stored during the task count toward that gain
 * too. One item may be the target of only one of collect, withdraw, craft, and smelt, and withdraw cannot share its item
 * with deposit, because each gain would then be ambiguous.
 * Build counts cells, not items: see trackBuild. Until the final check passes `blocks` from an inspect_blocks read, it
 * reports what the build jobs said they placed.
 * With scopedStorage, deposit criteria count only containers recorded with trackDeposit, each against its contents just
 * before the task's first deposit into it, so unrelated storage opened earlier in the session is neither counted nor reopened.
 */
export function createObjective(
  criteria,
  initialState,
  { scopedStorage = false, startedAt = Date.now(), clock = Date.now } = {},
) {
  const parsed = criteriaSchema.parse(criteria);
  if (parsed.homeRadius !== undefined && !parsed.returnHome) throw new Error('homeRadius requires returnHome.');
  if (
    !parsed.collect &&
    !parsed.deposit &&
    !parsed.withdraw &&
    !parsed.craft &&
    !parsed.smelt &&
    !parsed.build &&
    !parsed.returnHome &&
    parsed.minHealth === undefined &&
    parsed.minHunger === undefined &&
    !parsed.destination &&
    !parsed.inventory &&
    parsed.maxThreats === undefined &&
    !parsed.maxInventory &&
    parsed.maxDistance === undefined &&
    parsed.minFreeSlots === undefined &&
    parsed.maxHealthLoss === undefined &&
    !parsed.total &&
    !parsed.waypoint &&
    parsed.timeBudget === undefined
  )
    return null;
  const requiredInventory = parsed.inventory
    ? parseInventoryCriterion(`${parsed.inventory.item}:${parsed.inventory.count}`)
    : null;
  const maxInventory = parsed.maxInventory
    ? parseMaxInventoryCriterion(`${parsed.maxInventory.item}:${parsed.maxInventory.count}`)
    : null;
  const player = z.object({ uuid: z.string().min(1), dimension: z.string().min(1) }).parse(initialState.player);
  if (parsed.waypoint && parsed.waypoint.dimension !== player.dimension)
    throw new Error(
      `Waypoint ${parsed.waypoint.name} is in ${parsed.waypoint.dimension}, but the player is in ${player.dimension}.`,
    );
  const total = parsed.total ? parseTotalCriterion(`${parsed.total.item}:${parsed.total.count}`) : null;
  if (total && !Array.isArray(initialState.containers))
    throw new Error(
      'This backend does not report container contents; --verify-total needs a bridge that reports storage.',
    );
  if (!Number.isFinite(startedAt)) throw new Error('startedAt must be a finite time in milliseconds.');
  let start = null;
  if (parsed.maxDistance !== undefined) {
    const position = point.safeParse(initialState.player.position);
    if (!position.success)
      throw new Error('The starting position is unavailable, so --verify-max-distance cannot be checked.');
    start = position.data;
  }
  const initialHealth = parsed.maxHealthLoss === undefined ? null : initialState.player.health;
  if (parsed.maxHealthLoss !== undefined && !Number.isFinite(initialHealth))
    throw new Error('The starting health is unavailable, so --verify-max-health-loss cannot be checked.');
  const collect = parsed.collect ? parseCollectionCriterion(`${parsed.collect.block}:${parsed.collect.count}`) : null;
  const heldCount = (state, name) =>
    inventory
      .parse(state.inventory)
      .filter((item) => item.name === name)
      .reduce((total, item) => total + item.count, 0);
  const count = (state) => heldCount(state, collect.block);
  const initialCount = collect ? count(initialState) : null;
  const deposit = parsed.deposit ? parseDepositCriterion(`${parsed.deposit.item}:${parsed.deposit.count}`) : null;
  const withdraw = parsed.withdraw ? parseWithdrawCriterion(`${parsed.withdraw.item}:${parsed.withdraw.count}`) : null;
  const craft = parsed.craft ? parseCraftCriterion(`${parsed.craft.item}:${parsed.craft.count}`) : null;
  const smelt = parsed.smelt ? parseSmeltCriterion(`${parsed.smelt.item}:${parsed.smelt.count}`) : null;
  const gains = [
    collect && ['collect', collect.block],
    withdraw && ['withdraw', withdraw.item],
    craft && ['craft', craft.item],
    smelt && ['smelt', smelt.item],
  ].filter(Boolean);
  for (const [index, [name, item]] of gains.entries()) {
    const other = gains.slice(index + 1).find(([, otherItem]) => otherItem === item);
    if (other)
      throw new Error(
        `The ${name} and ${other[0]} criteria both count held ${item}, so neither gain could be verified. Choose one.`,
      );
  }
  if (withdraw && deposit?.item === withdraw.item)
    throw new Error(
      `The withdraw and deposit criteria both name ${withdraw.item}; moving it out of and into storage cannot be verified together.`,
    );
  const withdrawInitial = withdraw ? heldCount(initialState, withdraw.item) : null;
  // Crafted and smelted items are checked the same way, each against the count held when the task began.
  const made = [
    ['craft', craft],
    ['smelt', smelt],
  ]
    .filter(([, criterion]) => criterion)
    .map(([name, criterion]) => ({ name, ...criterion, initialCount: heldCount(initialState, criterion.item) }));
  const build = parsed.build ? parseBuildCriterion(`${parsed.build.block}:${parsed.build.count}`) : null;
  // Cells this task's builds of the criterion block reported placing, by "x,y,z".
  const built = new Map();
  let initialStored;
  const initialSources = new Set();
  const discoveredSources = new Map();
  const key = (container) => `${container.x},${container.y},${container.z}`;
  const sources = (container) =>
    container.sources ?? [{ id: key(container), items: container.firstSeen ?? container.items }];
  // Task-scoped storage: [{ name, x, y, z, sources: [id], before }], in first-deposit order.
  const scope = [];
  const realSources = (container) => (container.sources || []).map((source) => source.id);
  const positions = (container) => [container, ...(container.members || [])].map(key);
  // Bot records keep source IDs across chest merges and splits; a backend without them (the demo) matches by coordinate and block.
  const tracks = (entry, container) =>
    entry.sources.length
      ? realSources(container).some((id) => entry.sources.includes(id))
      : positions(container).includes(key(entry)) && (!entry.name || !container.name || entry.name === container.name);
  const taskContainers = (list) => {
    const seen = new Set();
    return list.filter((container) => {
      if (seen.has(key(container)) || !scope.some((entry) => tracks(entry, container))) return false;
      seen.add(key(container));
      return true;
    });
  };
  if (deposit && !Array.isArray(initialState.containers))
    throw new Error(
      'This backend does not report container contents; --verify-deposit needs a bridge that reports storage.',
    );
  if (deposit && !scopedStorage) {
    // Contents known before the task are the baseline; a container first opened during the task uses what it held then.
    const seenInitial = new Set();
    initialStored = containers.parse(initialState.containers).filter((container) => {
      if (!container.items || seenInitial.has(key(container))) return false;
      seenInitial.add(key(container));
      return true;
    });
    for (const container of initialStored) for (const source of sources(container)) initialSources.add(source.id);
  }
  const held = (items, name) =>
    items.filter((item) => item.name === name).reduce((total, item) => total + item.count, 0);
  let home;
  if (parsed.returnHome) {
    if (!initialState.home) throw new Error('Save a home before using --verify-home.');
    home = point.parse(initialState.home);
  }
  return {
    description: {
      collect: collect ? { ...collect, initialCount } : null,
      deposit,
      ...(withdraw && { withdraw: { ...withdraw, initialCount: withdrawInitial } }),
      ...Object.fromEntries(made.map(({ name, ...criterion }) => [name, criterion])),
      ...(build && { build }),
      home: home || null,
      ...(home && { homeRadius: parsed.homeRadius ?? 2 }),
      ...(parsed.minHealth !== undefined && { minHealth: parsed.minHealth }),
      ...(parsed.minHunger !== undefined && { minHunger: parsed.minHunger }),
      ...(parsed.destination && { destination: parsed.destination }),
      ...(requiredInventory && { inventory: requiredInventory }),
      ...(parsed.maxThreats !== undefined && { maxThreats: parsed.maxThreats }),
      ...(maxInventory && { maxInventory }),
      ...(start && { maxDistance: { start, radius: parsed.maxDistance } }),
      ...(parsed.minFreeSlots !== undefined && { minFreeSlots: parsed.minFreeSlots }),
      ...(parsed.maxHealthLoss !== undefined && {
        maxHealthLoss: { initial: initialHealth, maximum: parsed.maxHealthLoss },
      }),
      ...(total && { total }),
      ...(parsed.waypoint && { waypoint: parsed.waypoint }),
      ...(parsed.timeBudget !== undefined && { timeBudget: { seconds: parsed.timeBudget } }),
    },
    check(state, { storageRefreshed = false, totalRefreshed = storageRefreshed, blocks } = {}) {
      const samePlayer =
        state.connected === true &&
        state.player?.uuid === player.uuid &&
        state.player?.dimension === player.dimension &&
        Number.isFinite(state.player.health) &&
        state.player.health > 0;
      const checks = {};
      let stored = null;
      if (deposit && scopedStorage) {
        const current = samePlayer ? taskContainers(scopedContainers.parse(state.containers || [])) : null;
        // A tracked inventory merged with other known storage holds stock whose starting amount this task never read.
        const tracked = new Set(scope.flatMap((entry) => entry.sources));
        const foreign = current?.some((container) => realSources(container).some((id) => !tracked.has(id)));
        // Another inventory already split from the receiving one shares its history, but its starting stock was never read.
        const split = scope.some((entry) => entry.split);
        const contents =
          current === null
            ? null
            : current.reduce(
                (total, container) => total + (container.items ? held(container.items, deposit.item) : 0),
                0,
              );
        stored =
          contents === null
            ? null
            : contents - scope.reduce((total, entry) => total + held(entry.before, deposit.item), 0);
        checks.deposit = {
          item: deposit.item,
          storedAdditional: stored,
          requiredAdditional: deposit.count,
          evidence: storageRefreshed ? 'refreshed' : 'last_observed',
          containers: scope.map(({ x, y, z }) => ({ x, y, z })),
          met: stored !== null && !foreign && !split && stored >= deposit.count,
          ...(foreign && {
            error:
              'Storage this task deposited into merged with other known storage whose starting contents were not read during the task.',
          }),
          ...(split &&
            !foreign && {
              error:
                'Storage this task deposited into had already split from other known storage whose starting contents were not read during the task.',
            }),
        };
      } else if (deposit) {
        const current = samePlayer
          ? containers.parse(state.containers || []).filter((container) => container.items)
          : null;
        const seen = new Set();
        const contents =
          current === null
            ? null
            : current.reduce((total, container) => {
                // Only current coordinates deduplicate inventory; historical sources never hide a separate container.
                if (seen.has(key(container))) return total;
                seen.add(key(container));
                for (const source of sources(container))
                  if (!initialSources.has(source.id) && !discoveredSources.has(source.id))
                    discoveredSources.set(source.id, source.items);
                return total + held(container.items, deposit.item);
              }, 0);
        const baseline =
          initialStored.reduce((total, container) => total + held(container.items, deposit.item), 0) +
          [...discoveredSources.values()].reduce((total, items) => total + held(items, deposit.item), 0);
        stored = contents === null ? null : contents - baseline;
        checks.deposit = {
          item: deposit.item,
          storedAdditional: stored,
          requiredAdditional: deposit.count,
          evidence: storageRefreshed ? 'refreshed' : 'last_observed',
          met: stored !== null && stored >= deposit.count,
        };
      }
      if (collect) {
        const currentCount = samePlayer ? count(state) : null;
        // For gather-and-store, moving existing inventory into a chest must not count as newly collected.
        const storedAdditional = deposit?.item === collect.block ? stored : 0;
        checks.inventory = {
          item: collect.block,
          initialCount,
          currentCount,
          requiredAdditional: collect.count,
          ...(deposit?.item === collect.block && { storedAdditional }),
          met:
            currentCount !== null &&
            storedAdditional !== null &&
            currentCount - initialCount + storedAdditional >= collect.count,
        };
      }
      if (withdraw) {
        const currentCount = samePlayer ? heldCount(state, withdraw.item) : null;
        checks.withdraw = {
          item: withdraw.item,
          initialCount: withdrawInitial,
          currentCount,
          requiredAdditional: withdraw.count,
          met: currentCount !== null && currentCount - withdrawInitial >= withdraw.count,
        };
      }
      for (const { name, item, count: required, initialCount: initial } of made) {
        const currentCount = samePlayer ? heldCount(state, item) : null;
        // Like collect: a crafted or smelted item the task then stored still counts once.
        const storedAdditional = deposit?.item === item ? stored : 0;
        checks[name] = {
          item,
          initialCount: initial,
          currentCount,
          requiredAdditional: required,
          ...(deposit?.item === item && { storedAdditional }),
          met:
            currentCount !== null && storedAdditional !== null && currentCount - initial + storedAdditional >= required,
        };
      }
      if (build) {
        // With an inspect_blocks read, count the task's cells that hold the block now; without one, the cells the build
        // jobs reported. A cell the read left out or could not load does not count.
        const read = blocks === undefined ? null : inspectedBlocks.parse(blocks);
        const names = new Map((read ?? []).map((cell) => [key(cell), cell.name]));
        const holding =
          read && samePlayer ? [...built.keys()].filter((at) => names.get(at) === build.block).length : null;
        checks.build = {
          block: build.block,
          placed: built.size,
          holding,
          required: build.count,
          evidence: read ? 'inspected' : 'reported',
          met: samePlayer && (read ? holding >= build.count : built.size >= build.count),
        };
      }
      if (home) {
        const position = samePlayer ? point.parse(state.player.position) : null;
        const distance = position ? Math.hypot(position.x - home.x, position.y - home.y, position.z - home.z) : null;
        checks.home = {
          target: home,
          distance,
          radius: parsed.homeRadius ?? 2,
          met: distance !== null && distance <= (parsed.homeRadius ?? 2),
        };
      }
      if (parsed.minHealth !== undefined) {
        const current = samePlayer ? state.player.health : null;
        checks.health = { current, required: parsed.minHealth, met: current !== null && current >= parsed.minHealth };
      }
      if (parsed.minHunger !== undefined) {
        const current =
          samePlayer && Number.isInteger(state.player.hunger) && state.player.hunger >= 0 && state.player.hunger <= 20
            ? state.player.hunger
            : null;
        checks.hunger = { current, required: parsed.minHunger, met: current !== null && current >= parsed.minHunger };
      }
      if (parsed.destination) {
        const position = samePlayer ? point.parse(state.player.position) : null;
        const target = parsed.destination;
        const distance = position
          ? Math.hypot(position.x - target.x, position.y - target.y, position.z - target.z)
          : null;
        checks.destination = { target, distance, met: distance !== null && distance <= target.radius };
      }
      if (requiredInventory) {
        const current = samePlayer ? held(inventory.parse(state.inventory), requiredInventory.item) : null;
        checks.heldInventory = {
          item: requiredInventory.item,
          current,
          required: requiredInventory.count,
          met: current !== null && current >= requiredInventory.count,
        };
      }
      if (parsed.maxThreats !== undefined) {
        const current = samePlayer && Array.isArray(state.threats) ? state.threats.length : null;
        checks.threats = {
          observed: current,
          maximum: parsed.maxThreats,
          met: current !== null && current <= parsed.maxThreats,
        };
      }
      if (maxInventory) {
        // A missing inventory is unavailable data, not an empty one.
        const current =
          samePlayer && Array.isArray(state.inventory)
            ? held(inventory.parse(state.inventory), maxInventory.item)
            : null;
        checks.maxInventory = {
          item: maxInventory.item,
          current,
          maximum: maxInventory.count,
          met: current !== null && current <= maxInventory.count,
        };
      }
      if (start) {
        const position = samePlayer ? point.safeParse(state.player.position) : null;
        const distance = position?.success
          ? Math.hypot(position.data.x - start.x, position.data.y - start.y, position.data.z - start.z)
          : null;
        checks.maxDistance = {
          start,
          distance,
          maximum: parsed.maxDistance,
          met: distance !== null && distance <= parsed.maxDistance,
        };
      }
      if (parsed.minFreeSlots !== undefined) {
        // Distinct occupied main slots, as the free-slots command counts them; a missing inventory is unavailable.
        const free = samePlayer && Array.isArray(state.inventory) ? freeSlotsView(state).free : null;
        checks.freeSlots = { free, required: parsed.minFreeSlots, met: free !== null && free >= parsed.minFreeSlots };
      }
      if (initialHealth !== null) {
        const current = samePlayer ? state.player.health : null;
        const loss = current === null ? null : Math.max(0, initialHealth - current);
        checks.healthLoss = {
          initial: initialHealth,
          current,
          loss,
          maximum: parsed.maxHealthLoss,
          met: current !== null && current >= initialHealth - parsed.maxHealthLoss,
        };
      }
      if (total) {
        // Opened storage counts once per inventory (a double chest's halves share one record); unopened storage counts nothing.
        const heldTotal =
          samePlayer && Array.isArray(state.inventory) ? held(inventory.parse(state.inventory), total.item) : null;
        let storedTotal = null;
        if (samePlayer && Array.isArray(state.containers)) {
          const seen = new Set();
          storedTotal = 0;
          for (const container of scopedContainers.parse(state.containers)) {
            const at = positions(container);
            if (!container.items || at.some((position) => seen.has(position))) continue;
            for (const position of at) seen.add(position);
            storedTotal += held(container.items, total.item);
          }
        }
        // Held items alone prove the total; storage counts toward it only after the final reopening, so until then
        // the reported total is the held count and stored shows the last-observed contents.
        const sum = heldTotal === null || storedTotal === null ? null : heldTotal + storedTotal;
        checks.total = {
          item: total.item,
          held: heldTotal,
          stored: storedTotal,
          total: totalRefreshed ? sum : heldTotal,
          required: total.count,
          evidence: totalRefreshed ? 'refreshed' : 'last_observed',
          met: heldTotal !== null && (heldTotal >= total.count || (totalRefreshed && sum >= total.count)),
        };
      }
      if (parsed.waypoint) {
        const position = samePlayer ? point.safeParse(state.player.position) : null;
        const target = parsed.waypoint;
        const distance = position?.success
          ? Math.hypot(position.data.x - target.x, position.data.y - target.y, position.data.z - target.z)
          : null;
        checks.waypoint = {
          name: target.name,
          target: { x: target.x, y: target.y, z: target.z },
          distance,
          radius: target.radius,
          met: distance !== null && distance <= target.radius,
        };
      }
      if (parsed.timeBudget !== undefined) {
        const elapsed = Math.max(0, (clock() - startedAt) / 1000);
        checks.timeBudget = {
          elapsedSeconds: Math.round(elapsed * 10) / 10,
          budgetSeconds: parsed.timeBudget,
          remainingSeconds: Math.max(0, Math.round((parsed.timeBudget - elapsed) * 10) / 10),
          met: elapsed <= parsed.timeBudget,
        };
      }
      return { met: samePlayer && Object.values(checks).every((check) => check.met), samePlayer, checks };
    },
    /** True once the time budget has run out, so no later check can meet it. */
    budgetExpired() {
      return parsed.timeBudget !== undefined && (clock() - startedAt) / 1000 > parsed.timeBudget;
    },
    /** Milliseconds left in the time budget (0 once spent), or Infinity without one. */
    budgetRemainingMs() {
      return parsed.timeBudget === undefined
        ? Number.POSITIVE_INFINITY
        : Math.max(0, startedAt + parsed.timeBudget * 1000 - clock());
    },
    /**
     * Records the cells a build of the criterion block reported placing (`placed` on its job, also when it failed or
     * was interrupted). Only those cells count, never any cell that merely holds the block: a build places only into
     * cells it found empty just before, so a block in one of them came from this task, while a matching block anywhere
     * else may have been there before the task began. Cells outside the action's own list are ignored.
     */
    trackBuild(action, placed) {
      if (!build || action?.type !== 'build' || action.block !== build.block || !Array.isArray(placed)) return;
      const listed = new Set(action.cells.map(key));
      for (const cell of placed) {
        const parsedCell = blockPosition.safeParse(cell);
        if (!parsedCell.success || !listed.has(key(parsedCell.data))) continue;
        const { x, y, z } = parsedCell.data;
        built.set(key(parsedCell.data), { x, y, z });
      }
    },
    /** The cells a final build check must read with inspect_blocks, in the order they were placed. */
    buildTargets() {
      return [...built.values()];
    },
    /** Records the container a deposit reported; only the first deposit into a container sets its baseline. */
    trackDeposit(reported, state) {
      if (!deposit || !scopedStorage) return;
      const entry = depositedContainer.parse(reported);
      const recorded = scopedContainers.safeParse(state?.containers || []).data || [];
      const record = recorded.find(
        (container) =>
          positions(container).includes(key(entry)) &&
          (!entry.name || !container.name || entry.name === container.name),
      );
      const sources = record ? realSources(record) : [];
      // Source IDs tell a replacement chest at the same coordinate apart; coordinates decide only when either side lacks them.
      const known = scope.find((existing) =>
        existing.sources.length && sources.length
          ? sources.some((id) => existing.sources.includes(id))
          : key(existing) === key(entry) && (!existing.name || !entry.name || existing.name === entry.name),
      );
      // A later deposit never adopts sources: one merged in after the first deposit has no task baseline and stays foreign.
      const split =
        record &&
        recorded.some((other) => key(other) !== key(record) && realSources(other).some((id) => sources.includes(id)));
      if (!known)
        scope.push({
          name: entry.name,
          x: entry.x,
          y: entry.y,
          z: entry.z,
          sources,
          before: entry.before.map((item) => ({ ...item })),
          ...(split && { split: true }),
        });
    },
    /** Positions a final inspection must reopen: each tracked container and every current inventory descended from one. */
    storageTargets(state) {
      const targets = new Map(scope.map(({ x, y, z }) => [key({ x, y, z }), { x, y, z }]));
      for (const { x, y, z } of taskContainers(scopedContainers.safeParse(state?.containers || []).data || []))
        targets.set(key({ x, y, z }), { x, y, z });
      return [...targets.values()];
    },
  };
}
