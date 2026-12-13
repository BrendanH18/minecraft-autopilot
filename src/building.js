// The bounded building rules shared by protocol validation, the demo, the server bot, the planner, and criteria.
// A build places one held block type into at most 64 empty cells, never breaks a block, and places every block against
// a solid neighbour or a block it placed earlier. `BuildingRules.java` mirrors this file for the Fabric mod.
import { PLANKS } from './recipes.js';
import { LOGS } from './smelting.js';

const id = (name) => `minecraft:${name}`;
const short = (name) => name.replace('minecraft:', '');
const xyz = ({ x, y, z }) => `${x} ${y} ${z}`;

/**
 * Full, solid blocks that stay where they are placed: no gravity blocks (sand, gravel), no blocks that need a
 * particular support or orientation to be useful, and nothing with an inventory.
 */
export const BUILD_BLOCKS = Object.freeze([
  id('cobblestone'),
  id('cobbled_deepslate'),
  id('stone'),
  id('smooth_stone'),
  id('stone_bricks'),
  id('dirt'),
  id('glass'),
  ...PLANKS,
  ...LOGS,
]);
const buildable = new Set(BUILD_BLOCKS);
/** Buildable blocks without the namespace, for help text and prompts. */
export const BUILDABLE_BLOCKS = Object.freeze(BUILD_BLOCKS.map(short));
/** The most cells one build may fill. */
export const MAX_BUILD_CELLS = 64;
/** Every cell must be within this many blocks of the player when the build starts. */
export const BUILD_RANGE = 16;
/** Added to the ordinary action timeout for each cell: walking to a cell and placing takes a second or two. */
export const BUILD_BUDGET_MS = 2_000;
/** How long a backend waits for the server to show a placed block before it reports the cell as not placed. */
export const BUILD_CONFIRM_MS = 2_000;
/** The preset shapes. Each grows from its origin, the lowest corner, toward +x, +y and +z. */
export const BUILD_SHAPES = Object.freeze(['floor', 'wall', 'pillar', 'box']);
/** Blocks a build may fill. Anything else, water included, makes the cell occupied. */
export const EMPTY_BLOCKS = Object.freeze([id('air'), id('cave_air'), id('void_air')]);
const empty = new Set(EMPTY_BLOCKS);

/** Whether `name` (namespaced or not) is a buildable block. */
export function isBuildable(name) {
  return buildable.has(name.includes(':') ? name : id(name));
}

/**
 * The absolute cells of a preset shape whose lowest corner is the integer position `origin`.
 * floor: width (x) by depth (z), one layer. wall: width along `axis` (x or z) by height. pillar: height.
 * box: the four walls of a width by depth footprint, height tall, with no floor or roof.
 * Throws when a dimension is missing, below 1, or the shape exceeds MAX_BUILD_CELLS.
 */
export function shapeCells({ shape, width, depth, height, axis = 'x' }, origin) {
  const need = (name, value, minimum = 1) => {
    if (!Number.isInteger(value) || value < minimum || value > MAX_BUILD_CELLS)
      throw new Error(`A ${shape} needs an integer ${name} from ${minimum} to ${MAX_BUILD_CELLS}.`);
    return value;
  };
  const offsets = [];
  if (shape === 'floor') {
    const [w, d] = [need('width', width), need('depth', depth)];
    for (let dx = 0; dx < w; dx++) for (let dz = 0; dz < d; dz++) offsets.push([dx, 0, dz]);
  } else if (shape === 'wall') {
    const [w, h] = [need('width', width), need('height', height)];
    if (axis !== 'x' && axis !== 'z') throw new Error('A wall runs along axis x or z.');
    for (let dy = 0; dy < h; dy++) for (let i = 0; i < w; i++) offsets.push(axis === 'x' ? [i, dy, 0] : [0, dy, i]);
  } else if (shape === 'pillar') {
    const h = need('height', height);
    for (let dy = 0; dy < h; dy++) offsets.push([0, dy, 0]);
  } else if (shape === 'box') {
    const [w, d, h] = [need('width', width, 2), need('depth', depth, 2), need('height', height)];
    for (let dy = 0; dy < h; dy++)
      for (let dx = 0; dx < w; dx++)
        for (let dz = 0; dz < d; dz++)
          if (dx === 0 || dz === 0 || dx === w - 1 || dz === d - 1) offsets.push([dx, dy, dz]);
  } else throw new Error(`Use one of the shapes ${BUILD_SHAPES.join(', ')}.`);
  if (offsets.length > MAX_BUILD_CELLS)
    throw new Error(`That ${shape} has ${offsets.length} cells; a build fills at most ${MAX_BUILD_CELLS}.`);
  return offsets.map(([dx, dy, dz]) => ({ x: origin.x + dx, y: origin.y + dy, z: origin.z + dz }));
}

const key = ({ x, y, z }) => `${x},${y},${z}`;
/** The six neighbours in the order a placement prefers to click: below first, then the four sides, then above. */
export const SUPPORT_ORDER = Object.freeze([
  Object.freeze([0, -1, 0]),
  Object.freeze([1, 0, 0]),
  Object.freeze([-1, 0, 0]),
  Object.freeze([0, 0, 1]),
  Object.freeze([0, 0, -1]),
  Object.freeze([0, 1, 0]),
]);

/** Held count of `block` in the inventory's stacks ({ name, count }). */
export function heldCount(inventory, block) {
  return inventory.filter((stack) => stack.name === block).reduce((sum, stack) => sum + stack.count, 0);
}

/**
 * Whether a block cell intersects the player's 0.6 by 1.8 hitbox standing at `position` (feet, block-centred x and z).
 * A backend must step away before placing into such a cell.
 */
export function overlapsPlayer(cell, position) {
  const [half, tall] = [0.3, 1.8];
  return (
    cell.x < position.x + half &&
    cell.x + 1 > position.x - half &&
    cell.z < position.z + half &&
    cell.z + 1 > position.z - half &&
    cell.y < position.y + tall &&
    cell.y + 1 > position.y
  );
}

/**
 * Checks a build before anything moves and orders its cells so each one is placed against something solid.
 * `blockAt(pos)` returns null for an unloaded position, otherwise { name, solid } where solid means a full block a
 * placement may click. `position` is the player's position and `inventory` the main inventory's stacks.
 * An `ok` plan lists `order`: every cell once, each as { x, y, z, against: { x, y, z } }, where `against` is a solid
 * world block or a cell earlier in the order. Among the cells that have support, the lowest (then smallest x, then z)
 * goes first. Otherwise `message` is the first problem found, in the order: count, range, loaded, empty, support.
 */
export function planBuild({ block, cells, inventory, position }, blockAt) {
  const held = heldCount(inventory, block);
  if (held < cells.length) return { ok: false, message: buildMessages.missing(cells.length, block, held) };
  for (const cell of cells) {
    const distance = Math.hypot(cell.x + 0.5 - position.x, cell.y + 0.5 - position.y, cell.z + 0.5 - position.z);
    if (distance > BUILD_RANGE) return { ok: false, message: buildMessages.tooFar(cell) };
  }
  for (const cell of cells) {
    const found = blockAt(cell);
    if (!found) return { ok: false, message: buildMessages.unloaded(cell) };
    if (!empty.has(found.name)) return { ok: false, message: buildMessages.occupied(cell, found.name) };
  }
  const wanted = new Map(cells.map((cell) => [key(cell), cell]));
  const placed = new Set();
  const order = [];
  const supportOf = (cell) => {
    for (const [dx, dy, dz] of SUPPORT_ORDER) {
      const at = { x: cell.x + dx, y: cell.y + dy, z: cell.z + dz };
      if (placed.has(key(at))) return at;
      if (wanted.has(key(at))) continue;
      if (blockAt(at)?.solid) return at;
    }
    return null;
  };
  const byPosition = [...wanted.values()].sort((a, b) => a.y - b.y || a.x - b.x || a.z - b.z);
  while (order.length < byPosition.length) {
    let next = null;
    for (const cell of byPosition) {
      if (placed.has(key(cell))) continue;
      const against = supportOf(cell);
      if (against) {
        next = { ...cell, against };
        break;
      }
    }
    if (!next) {
      const stuck = byPosition.find((cell) => !placed.has(key(cell)));
      return { ok: false, message: buildMessages.unsupported(stuck) };
    }
    placed.add(key(next));
    order.push(next);
  }
  return { ok: true, order };
}

/** The cells a stopped build did not fill, as a sentence fragment that names at most four of them. */
function leftOver(remaining) {
  if (remaining.length === 0) return '';
  const named = remaining.slice(0, 4).map(xyz).join(', ');
  const more = remaining.length > 4 ? ` and ${remaining.length - 4} more` : '';
  return ` ${remaining.length} ${remaining.length === 1 ? 'cell' : 'cells'} left: ${named}${more}.`;
}

/**
 * Build job sentences, worded the same on every backend. `block` is the namespaced block, `count` how many cells the
 * build fills, `placed` how many blocks the server showed in place, and `remaining` the cells not yet filled, in order.
 */
export const buildMessages = Object.freeze({
  notBuildable: (block) =>
    `${short(block)} is not a supported building block. Buildable: ${BUILDABLE_BLOCKS.join(', ')}.`,
  missing: (count, block, held) => `Building needs ${count} ${short(block)}; ${held} held.`,
  tooFar: (cell) => `The cell at ${xyz(cell)} is more than ${BUILD_RANGE} blocks away.`,
  unloaded: (cell) => `The cell at ${xyz(cell)} is not loaded.`,
  occupied: (cell, name) => `The cell at ${xyz(cell)} holds ${short(name)}; a build fills only empty cells.`,
  unsupported: (cell) => `Nothing to place the block at ${xyz(cell)} against.`,
  /** What a completed inspect_blocks says. */
  inspected: (count) => `Inspected ${count} ${count === 1 ? 'cell' : 'cells'}.`,
  started: (count, block) => `Building ${count} ${short(block)}.`,
  progress: (placed, count, block) => `Placed ${placed} of ${count} ${short(block)}.`,
  done: (count, block) => `Placed ${count} ${short(block)}.`,
  // Failures part-way through: the reason, then progress and the cells left.
  unreachable: (cell) => `Could not reach the cell at ${xyz(cell)}.`,
  filled: (cell, name) => `The cell at ${xyz(cell)} filled with ${short(name)} during the build.`,
  supportGone: (cell) => `The block to place ${xyz(cell)} against is gone.`,
  notPlaced: (cell) => `The block at ${xyz(cell)} did not appear.`,
  ranOut: (block) => `Ran out of ${short(block)}.`,
  /** What a build had done when it stopped: appended to a failure reason, or to the reason a job was interrupted. */
  interrupted: ({ placed, count, block, remaining }) =>
    `${buildMessages.progress(placed, count, block)}${leftOver(remaining)}`,
});
