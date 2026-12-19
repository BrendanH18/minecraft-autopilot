import { z } from 'zod';
import { positionSchema } from './protocol.js';
import { heldCount } from './building.js';

// The restricted lease has its own acquire verb. An older bridge must refuse it before the first move.
const axes = ['x', 'y', 'z'];
const cell = positionSchema.refine(
  (p) => axes.every((axis) => Number.isInteger(p[axis])),
  'Use whole block coordinates.',
);
const box = z
  .object({ min: cell, max: cell })
  .strict()
  .refine(({ min, max }) => axes.every((k) => min[k] <= max[k]), 'Invalid block range.');
const schema = z
  .object({
    home: cell,
    radius: z.number().int().min(6).max(64),
    plot: box.optional(),
    protect: z.array(box).max(8),
    storage: cell.optional(),
    station: cell.optional(),
    build: z.array(cell).min(1).max(64).optional(),
    batches: z
      .array(z.string().regex(/^(collect|withdraw|deposit|craft|smelt|build):minecraft:[a-z0-9_]+:[1-9][0-9]?$/))
      .max(16),
    fuel: z.enum(['minecraft:oak_log', 'minecraft:oak_planks', 'minecraft:coal']).optional(),
  })
  .strict();

export function point(value) {
  if (typeof value !== 'string' || !/^-?\d+,-?\d+,-?\d+$/.test(value))
    throw new Error('Use integer coordinates x,y,z.');
  const [x, y, z] = value.split(',').map(Number);
  return cell.parse({ x, y, z });
}
export function region(value) {
  const pair = value.split(':').map(point);
  if (pair.length !== 2) throw new Error('Use opposite corners x,y,z:x,y,z (both included).');
  const corner = (fn) => Object.fromEntries(axes.map((k) => [k, fn(pair[0][k], pair[1][k])]));
  return { min: corner(Math.min), max: corner(Math.max) };
}
export const blockOf = ({ x, y, z }) => ({ x: Math.floor(x), y: Math.floor(y), z: Math.floor(z) });
export const sameBlock = (a, b) => !!a && !!b && axes.every((k) => a[k] === b[k]);
export function selectedStorage(state, area, requiredLogRoom = 0) {
  const container = state.containers?.find((c) => sameBlock(c, area.storage));
  if (!Array.isArray(container?.items) || container.members?.length > 1)
    throw new Error('Could not verify the selected single container.');
  if (requiredLogRoom) {
    // Totals cannot distinguish a chest full of non-stackable tools from one stack of logs.
    if (!Number.isInteger(container.oakLogRoom)) throw new Error('Could not verify room for logs in storage.');
    if (container.oakLogRoom < requiredLogRoom) throw new Error('The selected container has too little room.');
  }
  return container;
}
export const inside = (p, b) => !!b && axes.every((k) => b.min[k] <= p[k] && p[k] <= b.max[k]);
export const editable = (scope, p) => !scope.protect.some((b) => inside(p, b));
export const canHarvest = (scope, p) => inside(p, scope.plot) && editable(scope, p);
export function* harvestCells(scope) {
  const { min, max } = scope.plot;
  for (let y = min.y; y <= max.y; y++)
    for (let x = min.x; x <= max.x; x++)
      for (let z = min.z; z <= max.z; z++) {
        const p = { x, y, z };
        if (editable(scope, p)) yield p;
      }
}
// Reserve a block at the edge to stop walking. Compare block coordinates even for the bot's fractional home.
export function insideWalk(scope, p) {
  return (
    p && Math.max(Math.abs(Math.floor(p.x) - scope.home.x), Math.abs(Math.floor(p.z) - scope.home.z)) < scope.radius
  );
}

export function taskArea(input, state) {
  const scope = schema.parse(input);
  if (!state.home || !sameBlock(blockOf(state.home), scope.home))
    throw new Error('Save home and preview again. The task must use the original home.');
  if (!insideWalk(scope, state.player?.position)) throw new Error('Move inside the task radius around home.');
  const distance = (p) => Math.hypot(p.x - scope.home.x, p.y - scope.home.y, p.z - scope.home.z);
  const { x, y, z } = state.player.position;
  if (Math.hypot(x - state.home.x, y - state.home.y, z - state.home.z) > 2)
    throw new Error('Start within two blocks of the original home.');
  if (scope.plot) {
    const { min, max } = scope.plot;
    if (axes.reduce((n, k) => n * (max[k] - min[k] + 1), 1) > 4096)
      throw new Error('The gathering plot may cover at most 4096 blocks.');
    if (!insideWalk(scope, min) || !insideWalk(scope, max))
      throw new Error('The gathering plot extends outside the task radius.');
  }
  for (const p of [scope.storage, scope.station, ...(scope.build ?? [])].filter(Boolean)) {
    if (distance(p) > 12) throw new Error('Keep storage, workstations and the shed within 12 blocks of home.');
    if (!insideWalk(scope, p) || !editable(scope, p))
      throw new Error(`Block ${p.x},${p.y},${p.z} is protected or outside the task radius.`);
  }
  return scope;
}

export function smeltingStock(inventory, reserve = {}, fuel, inputCount) {
  return ['minecraft:oak_log', 'minecraft:oak_planks', 'minecraft:coal']
    .filter((name) => !fuel || name === fuel || name === 'minecraft:oak_log')
    .map((name) => ({
      name,
      count: Math.min(
        fuel && name === 'minecraft:oak_log' && fuel !== name ? inputCount : Infinity,
        Math.max(0, heldCount(inventory, name) - (reserve[name] ?? 0)),
      ),
    }));
}

export function taskBatch(action) {
  if (!['collect', 'withdraw', 'deposit', 'craft', 'smelt', 'build'].includes(action.type)) return null;
  return `${action.type}:${action.item ?? action.block}:${action.count ?? action.cells?.length}`;
}

export function requireTaskAction(scope, action) {
  const batch = taskBatch(action);
  if (batch && batch !== scope.batches[0]) throw new Error('Action or amount outside task permissions.');
  checkTarget(scope, action);
  if (batch) scope.batches.shift();
}
function checkTarget(scope, action) {
  switch (action.type) {
    case 'collect':
      if (scope.plot && action.block === 'minecraft:oak_log') return;
      break;
    case 'inspect_storage':
      if (action.containers?.length === 1 && sameBlock(action.containers[0], scope.storage)) return;
      break;
    case 'deposit':
      if (scope.storage && action.count && action.item === 'minecraft:oak_log') return;
      break;
    case 'withdraw':
      if (
        scope.storage &&
        action.count &&
        ['minecraft:oak_log', 'minecraft:coal', 'minecraft:cobblestone'].includes(action.item)
      )
        return;
      break;
    case 'craft':
      if (
        ['minecraft:stick', 'minecraft:oak_planks'].includes(action.item) ||
        (scope.station && /^minecraft:stone_(pickaxe|axe|shovel)$/.test(action.item))
      )
        return;
      break;
    case 'smelt':
      if (scope.station && scope.fuel && action.item === 'minecraft:charcoal') return;
      break;
    case 'build':
      if (
        action.block === 'minecraft:cobblestone' &&
        action.cells.every((p) => scope.build?.some((b) => sameBlock(p, b)))
      )
        return;
      break;
    case 'inspect_blocks':
    case 'home':
    case 'wait':
    case 'eat':
      return;
  }
  throw new Error(`${action.type} is outside this task's permissions.`);
}
