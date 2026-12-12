import { z } from 'zod';
import { MAX_CRAFT_COUNT, RECIPES } from './recipes.js';
import { MAX_SMELT_COUNT, SMELTS } from './smelting.js';
import { BUILD_SHAPES, MAX_BUILD_CELLS, buildMessages, isBuildable, shapeCells } from './building.js';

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
  // Experimental. Either `cells` (absolute block positions) or a preset `shape` grown from its lowest corner x, y, z.
  // normalizeAction expands a shape into cells, so backends only ever receive cells.
  z
    .object({
      type: z.literal('build'),
      block: z
        .string()
        .regex(/^(?:minecraft:)?[a-z0-9_]+$/)
        .max(100)
        .refine(isBuildable, { error: (issue) => buildMessages.notBuildable(String(issue.input)) }),
      cells: z.array(containerPositionSchema).min(1).max(MAX_BUILD_CELLS).optional(),
      shape: z.enum(BUILD_SHAPES).optional(),
      x: z.number().int().min(-29_999_984).max(29_999_984).optional(),
      y: z.number().int().min(-64).max(320).optional(),
      z: z.number().int().min(-29_999_984).max(29_999_984).optional(),
      width: z.number().int().min(1).max(MAX_BUILD_CELLS).optional(),
      depth: z.number().int().min(1).max(MAX_BUILD_CELLS).optional(),
      height: z.number().int().min(1).max(MAX_BUILD_CELLS).optional(),
      axis: z.enum(['x', 'z']).optional(),
    })
    .strict()
    .superRefine((build, context) => {
      const shaped = ['shape', 'x', 'y', 'z', 'width', 'depth', 'height', 'axis'].some(
        (name) => build[name] !== undefined,
      );
      if (build.cells && shaped) {
        context.addIssue({ code: 'custom', message: 'Give either cells or a shape with x, y, z, not both.' });
        return;
      }
      if (build.cells) {
        const seen = new Set(build.cells.map(({ x, y, z }) => `${x},${y},${z}`));
        if (seen.size !== build.cells.length)
          context.addIssue({ code: 'custom', message: 'Each cell may appear once.' });
        return;
      }
      if (!build.shape || build.x === undefined || build.y === undefined || build.z === undefined) {
        context.addIssue({ code: 'custom', message: 'Give cells, or a shape with its lowest corner x, y, z.' });
        return;
      }
      try {
        const cells = shapeCells(build, build);
        if (cells.some((cell) => cell.y > 320 || Math.abs(cell.x) > 29_999_984 || Math.abs(cell.z) > 29_999_984))
          context.addIssue({ code: 'custom', message: 'The shape reaches past the world limits.' });
      } catch (error) {
        context.addIssue({ code: 'custom', message: error.message });
      }
    }),
  // Reads the listed block positions without moving; the planner uses it to verify builds.
  z
    .object({
      type: z.literal('inspect_blocks'),
      cells: z.array(containerPositionSchema).min(1).max(MAX_BUILD_CELLS),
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
  if (parsed.type === 'build') {
    const block = parsed.block.includes(':') ? parsed.block : `minecraft:${parsed.block}`;
    return { type: 'build', block, cells: parsed.cells ?? shapeCells(parsed, parsed) };
  }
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
