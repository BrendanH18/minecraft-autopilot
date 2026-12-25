import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import minecraftData from 'minecraft-data';
import { Vec3 } from 'vec3';
import { normalizeAction } from '../src/protocol.js';

export const registry = minecraftData('1.21.1');

export const run = (driver, action, signal = new AbortController().signal, progress = []) =>
  driver.execute(normalizeAction(action), { signal, onProgress: (message) => progress.push(message) });
export const held = (inventory, name) =>
  inventory.filter((stack) => stack.name === name).reduce((sum, stack) => sum + stack.count, 0);

/**
 * A healthy Mineflayer bot with empty hands and nothing around it. `overrides` replace its members; `pathfinder` adds to
 * the default one. It leaves `heldItem` undefined because the driver treats that differently from an empty hand.
 */
export function fakeBot({ pathfinder, ...overrides } = {}) {
  const bot = new EventEmitter();
  return Object.assign(bot, {
    registry,
    entity: { position: new Vec3(0, 64, 0) },
    entities: {},
    username: 'Test',
    player: { uuid: randomUUID() },
    game: { dimension: 'overworld' },
    health: 20,
    food: 20,
    inventory: { items: () => [] },
    pathfinder: { setMovements() {}, setGoal() {}, ...pathfinder },
    findBlocks: () => [],
    equip: async () => {},
    clearControlStates() {},
    deactivateItem() {},
    stopDigging() {},
    quit: () => bot.emit('end', 'Closed'),
    ...overrides,
  });
}

/**
 * A fake bot in a flat world: stone below y 64, air from 64 up, with `blocks` overriding cells by "x,y,z" and `items`
 * ([name, count]) in the 36 main slots. The pathfinder logs each trip and stops beside the goal (never moves when
 * `walks` is false).
 */
export function flatWorldBot({ start, blocks, items, properties, walks = true, onTrip }) {
  const world = new Map(Object.entries(blocks));
  const slots = Array(36).fill(null);
  const trips = [];
  const stackSize = (name) => registry.itemsByName[name].stackSize;
  // Fills matching stacks, then empty slots, and returns how many did not fit.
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
  const bot = fakeBot({
    entity: { position: start },
    currentWindow: null,
    inventory: {
      items: () => slots.map((stack, index) => item(stack, 9 + index)).filter(Boolean),
    },
    pathfinder: {
      goto: async (goal) => {
        trips.push({ x: goal.x, y: goal.y, z: goal.z });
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
    blockAt: (position) => {
      const name = world.get(`${position.x},${position.y},${position.z}`) ?? (position.y < 64 ? 'stone' : 'air');
      return {
        name,
        type: registry.blocksByName[name].id,
        position,
        boundingBox: name === 'air' ? 'empty' : 'block',
        getProperties: () => ({ facing: 'west', ...properties }),
      };
    },
  });
  return { bot, world, slots, trips, give, item };
}
