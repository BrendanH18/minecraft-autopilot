import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { actionSchema, positionSchema } from './protocol.js';
import { collectWithRecovery, recoveryOptions } from './collect-recovery.js';
import { MAX_SMELT_COUNT, SMELTABLE_ITEMS } from './smelting.js';
import { BUILD_RANGE, BUILDABLE_BLOCKS, MAX_BUILD_CELLS } from './building.js';
import {
  inventoryView,
  nearbyView,
  storageView,
  summaryView,
  findItemView,
  directionView,
  homeTarget,
} from './cli-views.js';

const SMELT_HELP = `smelt (experimental) makes count (1 to ${MAX_SMELT_COUNT}) of one allowlisted output (${SMELTABLE_ITEMS.join(', ')}) and takes it into the inventory, about 10 seconds per item; it uses one input type and one fuel type (coal, charcoal, planks, or logs) from the inventory in a furnace within 16 blocks, placing a held one if none is there, and needs that furnace empty. A smelt that fails or is cancelled after loading leaves its items in the furnace; its message says what stayed, and the furnace must be emptied by hand before smelting there again.`;
const BUILD_HELP = `build (experimental) places held blocks of one allowlisted type (${BUILDABLE_BLOCKS.join(', ')}) into 1 to ${MAX_BUILD_CELLS} empty cells within ${BUILD_RANGE} blocks and never breaks a block. Give cells (absolute block positions) or a shape grown from its lowest corner x, y, z toward +x, +y and +z: floor (width, depth), wall (width, height, axis x or z), pillar (height), or box (width, depth, height; four walls, no floor or roof). Every cell must be empty and rest on or beside a solid block or another cell of the build, and the inventory must hold one block per cell; otherwise nothing moves. Its result lists placed, the cells the server showed the block in; a build that fails or is cancelled part-way says how many it placed and which cells are left, and keeps what it placed. inspect_blocks reads what 1 to ${MAX_BUILD_CELLS} listed cells hold without moving (blocks, name null where not loaded); use it to check a build.`;

export async function serveMcp(adapter) {
  const server = new McpServer({ name: 'minecraft-agent', version: '0.1.0' });
  const result = (value) => ({ content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] });
  // A running collect with recovery; cancel, release, and stop end the whole sequence, including between its steps.
  let recovering = null;
  const endRecovery = (message) => recovering?.abort(new Error(message));
  const wrap = (callback) => async (args, extra) => {
    try {
      return result(await callback(args, extra));
    } catch (error) {
      // A build that stopped part-way still names the cells it filled.
      return {
        ...result({ error: error.message, ...(Array.isArray(error.placed) && { placed: error.placed }) }),
        isError: true,
      };
    }
  };
  server.registerTool(
    'minecraft_observe',
    {
      description:
        'Read player health, hunger, inventory, loaded nearby blocks, threats, current action, and saved home without taking control.',
      annotations: { readOnlyHint: true },
      inputSchema: {},
    },
    wrap(() => adapter.observe()),
  );
  server.registerTool(
    'minecraft_inventory',
    {
      description:
        'Read combined item counts and occupied inventory slots without taking control. Optionally filter by item name such as oak_log.',
      annotations: { readOnlyHint: true },
      inputSchema: { item: z.string().max(100).optional() },
    },
    wrap(async ({ item }) => inventoryView(await adapter.observe(), { item })),
  );
  server.registerTool(
    'minecraft_nearby',
    {
      description:
        'List observed loaded blocks, hostile threats, or containers nearest first without taking control. These are partial observations, not a world scan; absent threats do not prove safety. Container contents are last observed, not refreshed.',
      annotations: { readOnlyHint: true },
      inputSchema: {
        kind: z.enum(['blocks', 'threats', 'containers']),
        name: z.string().max(100).optional().describe('block or container name, for example oak_log or chest'),
        radius: z.number().positive().finite().optional(),
        limit: z.number().int().positive().optional(),
      },
    },
    wrap(async ({ kind, name, radius, limit = 20 }) => {
      if (kind === 'threats' && name !== undefined)
        throw new Error('Name filters apply to blocks and containers only.');
      const state = await adapter.observe();
      const options = { name, radius, limit };
      return kind === 'containers' ? storageView(state, options) : nearbyView(state, kind, options);
    }),
  );
  server.registerTool(
    'minecraft_summary',
    {
      description:
        'Read position, dimension, health, hunger, control mode, current job, home distance, threat count, and inventory totals without taking control.',
      annotations: { readOnlyHint: true },
      inputSchema: {},
    },
    wrap(async () => summaryView(await adapter.observe())),
  );
  server.registerTool(
    'minecraft_find_item',
    {
      description:
        'Count an item in inventory and in last observed storage, nearest container first, without opening containers or taking control.',
      annotations: { readOnlyHint: true },
      inputSchema: { item: z.string().max(100).describe('item name, for example oak_log') },
    },
    wrap(async ({ item }) => findItemView(await adapter.observe(), item)),
  );
  server.registerTool(
    'minecraft_direction',
    {
      description:
        'Compass bearing, yaw, pitch, and distance to a coordinate or the saved home, without moving or taking control. Pass either x, y, z or home: true.',
      annotations: { readOnlyHint: true },
      inputSchema: {
        x: z.number().optional(),
        y: z.number().optional(),
        z: z.number().optional(),
        home: z.literal(true).optional(),
      },
    },
    wrap(async ({ home, ...coordinates }) => {
      const given = ['x', 'y', 'z'].filter((axis) => coordinates[axis] !== undefined);
      if (home ? given.length : given.length !== 3) throw new Error('Pass either x, y, and z, or home: true.');
      const target = home ? undefined : positionSchema.safeParse(coordinates);
      if (target && !target.success)
        throw new Error('Coordinates must be inside the world: Y from -64 to 320 and X/Z within ±29,999,984.');
      const state = await adapter.observe();
      return directionView(state, home ? homeTarget(state) : target.data);
    }),
  );
  server.registerTool(
    'minecraft_take_control',
    {
      description:
        'Take exclusive control of the currently logged-in player. F8 or minecraft_stop returns control. Do this only when the user asks you to play.',
      inputSchema: {},
    },
    wrap(async () => {
      // This tool is an explicit new takeover, unlike delayed action dispatch. Replacing a lost lease ends a recovery
      // that started under it; a healthy lease is kept, and so is its recovery.
      if (adapter.leaseId && (adapter.leaseError || (await adapter.observe()).mode !== 'agent')) {
        endRecovery('Control was taken again.');
        await adapter.release();
      }
      await adapter.acquire();
      return { controlled: true };
    }),
  );
  server.registerTool(
    'minecraft_action',
    {
      description: `Execute one bounded gameplay action and wait for its result. Requires prior minecraft_take_control. collect adds items to current inventory. deposit stores an item in the nearest chest or barrel within 16 blocks; its result names that container (x, y, z) and its contents just before the deposit (before). withdraw takes an item from the chest or barrel within 16 blocks last seen holding it, else one not yet opened; its result names the container and its contents before the transfer. craft makes at least count of one allowlisted item (planks, stick, crafting_table, torch, chest, furnace, wooden and stone pickaxe, axe, shovel); chests, furnaces, and tools need a crafting table within 16 blocks, and a held one is placed automatically. ${SMELT_HELP} ${BUILD_HELP} inspect_storage reopens previously observed storage and returns to its starting position; pass containers (1 to 16 block positions opened this session) to reopen only those, for example the ones a task deposited into. Home is scoped to the world, account, and dimension. Optional recovery (collect only, off by default): storeWhenFull stores every held stack of the collected item in the nearest chest or barrel within 16 blocks when the inventory fills and continues, at most 3 trips; replaceTool withdraws a pickaxe from storage within 16 blocks, else crafts a stone or wooden one from held items, when the last pickaxe breaks, then continues, once. ensurePickaxe uses the same sources before collecting cobblestone if no pickaxe is held. The result reports collected, stored, each container used (x, y, z, before), and any initialPickaxe or replacement. A failed return ends recovery and preserves progress in the error.`,
      inputSchema: {
        action: actionSchema,
        recovery: z
          .object({
            storeWhenFull: z.boolean().optional(),
            replaceTool: z.boolean().optional(),
            ensurePickaxe: z.boolean().optional(),
          })
          .strict()
          .optional()
          .describe('collect only: opt-in storage, pickaxe setup and replacement'),
      },
    },
    wrap(async ({ action, recovery }, extra) => {
      if (!adapter.leaseId || adapter.leaseError) throw new Error('Use minecraft_take_control first.');
      // Between a recovered collect's steps no job runs, so another action could otherwise start there.
      if (recovering) throw new Error('A collect with recovery is still running. Cancel it or wait for its result.');
      const options = recoveryOptions(recovery);
      if (recovery && action.type !== 'collect') throw new Error('recovery applies to collect actions only.');
      if (!options) return adapter.execute(action, { signal: extra.signal });
      const controller = new AbortController();
      recovering = controller;
      try {
        return await collectWithRecovery(adapter, action, {
          ...options,
          signal: AbortSignal.any([extra.signal, controller.signal]),
        });
      } finally {
        if (recovering === controller) recovering = null;
      }
    }),
  );
  server.registerTool(
    'minecraft_cancel',
    {
      description: 'Cancel the running action while retaining agent control.',
      inputSchema: {},
    },
    wrap(async () => {
      endRecovery('Cancelled by agent.');
      await adapter.cancel();
      return { stopped: true };
    }),
  );
  server.registerTool(
    'minecraft_release',
    {
      description:
        'Gracefully end this session: cancel its running action and return control to the player. Does not affect sessions started by another process; harmless when not in control.',
      inputSchema: {},
    },
    wrap(async () => {
      const released = Boolean(adapter.leaseId);
      endRecovery('Control was released.');
      await adapter.release();
      return { controlled: false, released };
    }),
  );
  server.registerTool(
    'minecraft_stop',
    {
      description:
        'Emergency stop: cancel gameplay and immediately return control to the player, including sessions started by another process.',
      inputSchema: {},
    },
    wrap(async () => {
      endRecovery('Emergency stop requested.');
      await adapter.emergencyStop();
      await adapter.release();
      return { controlled: false };
    }),
  );
  await server.connect(new StdioServerTransport());
  return server;
}
