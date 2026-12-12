import { z } from 'zod';
import { MAX_CRAFT_COUNT, RECIPES } from './recipes.js';
import { MAX_SMELT_COUNT, SMELTS } from './smelting.js';

export const positionSchema = z
  .object({
    x: z.number().finite().min(-29_999_984).max(29_999_984),
    y: z.number().finite().min(-64).max(320),
    z: z.number().finite().min(-29_999_984).max(29_999_984),
  })
  .strict();

/** The most containers one scoped inspect_storage may name. */
export const MAX_INSPECT_CONTAINERS = 16;
/** A container's block coordinates. */
const containerPositionSchema = z
  .object({
    x: z.number().int().min(-29_999_984).max(29_999_984),
    y: z.number().int().min(-64).max(320),
    z: z.number().int().min(-29_999_984).max(29_999_984),
  })
  .strict();

export const actionSchema = z.discriminatedUnion('type', [
  positionSchema.extend({ type: z.literal('goto') }),
  z.object({ type: z.literal('home') }).strict(),
  z.object({ type: z.literal('set_home') }).strict(),
  z
    .object({
      type: z.literal('collect'),
      block: z
        .string()
        .regex(/^(?:minecraft:)?[a-z0-9_]+$/)
        .max(100),
      count: z.number().int().min(1).max(64),
    })
    .strict(),
  z.object({ type: z.literal('eat') }).strict(),
  z
    .object({
      type: z.literal('inspect_storage'),
      // Omitted reopens every container known this session; a list reopens only those integer block positions.
      containers: z.array(containerPositionSchema).min(1).max(MAX_INSPECT_CONTAINERS).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('deposit'),
      item: z
        .string()
        .regex(/^(?:minecraft:)?[a-z0-9_]+$/)
        .max(100),
      // Omitted count deposits every matching item; a full inventory holds at most 36 stacks of 64.
      count: z.number().int().min(1).max(2304).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('withdraw'),
      item: z
        .string()
        .regex(/^(?:minecraft:)?[a-z0-9_]+$/)
        .max(100),
      // Omitted count takes every matching item from the chosen container.
      count: z.number().int().min(1).max(2304).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('craft'),
      item: z
        .string()
        .regex(/^(?:minecraft:)?[a-z0-9_]+$/)
        .max(100)
        .refine((item) => !!RECIPES[item.includes(':') ? item : `minecraft:${item}`], {
          message: 'Not a supported crafting output.',
        }),
      // The number of output items wanted; whole crafts run until at least this many are made.
      count: z.number().int().min(1).max(MAX_CRAFT_COUNT),
    })
    .strict(),
  z
    .object({
      type: z.literal('smelt'),
      item: z
        .string()
        .regex(/^(?:minecraft:)?[a-z0-9_]+$/)
        .max(100)
        .refine((item) => !!SMELTS[item.includes(':') ? item : `minecraft:${item}`], {
          message: 'Not a supported smelting output.',
        }),
      // The number of output items wanted; a furnace takes 10 s for each.
      count: z.number().int().min(1).max(MAX_SMELT_COUNT),
    })
    .strict(),
  z.object({ type: z.literal('wait'), seconds: z.number().min(1).max(3600) }).strict(),
]);

export const terminalStatuses = new Set(['completed', 'failed', 'cancelled']);

export function normalizeAction(action) {
  const parsed = actionSchema.parse(action);
  if (parsed.type === 'collect' && !parsed.block.includes(':')) parsed.block = `minecraft:${parsed.block}`;
  if (['deposit', 'withdraw', 'craft', 'smelt'].includes(parsed.type) && !parsed.item.includes(':'))
    parsed.item = `minecraft:${parsed.item}`;
  return parsed;
}
export function assertPlayable(state) {
  if (!state.connected || !state.player) throw new Error('Enter a world or connect to a server first.');
  // Before the pause check: Fabric's death screen also reports paused, and respawning is what the player must do.
  if (state.player.health <= 0) throw new Error('Your character is dead. Respawn manually before continuing.');
  // Fabric reports focusPaused when the only blocker is the pause menu opened by switching windows; takeover closes it.
  if (state.paused && !state.focusPaused)
    throw new Error('Minecraft is paused. Resume the game before giving the agent control.');
}
