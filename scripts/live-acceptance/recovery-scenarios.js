// Opt-in collection recovery (`--store-when-full`, `--replace-tool`, `--ensure-pickaxe`) on both backends.
// Each scenario drives src/collect-recovery.js through its own bridge client, as the CLI, MCP server and planner do,
// and checks the outcome with independent server reads. Kept apart from scenarios.js, which spreads them in.
import { collectWithRecovery } from '../../src/collect-recovery.js';
import { bridgeItemTotals, distance, itemTotals, parseDataReply, sameTotals } from './nbt-parse.js';

// Superflat 1.21.1 and lane spacing as in scenarios.js.
const STAND = -60;
const laneOrigin = (lane) => ({ x: 96 + 64 * lane, z: 0 });
const LOG = 'minecraft:oak_log';
const COBBLESTONE = 'minecraft:cobblestone';
const AXE = 'minecraft:iron_axe';
const WOODEN_PICKAXE = 'minecraft:wooden_pickaxe';
const STONE_PICKAXE = 'minecraft:stone_pickaxe';
// At damage 57 a wooden pickaxe breaks on the second block it mines (59 uses), and that block still drops.
const WORN_PICKAXE = `${WOODEN_PICKAXE}[minecraft:damage=57]`;
const PICKAXE_USES = 2;
const ROW = 8;
const QUOTA = 5;
const OVERFLOW = 16;
const RELEASE =
  'docs/ROADMAP.md: month 4 recovery (inventory recovery: store when full; tool recovery: withdraw or craft a replacement); supplemental, not a v0.1 release gate';

const at = (o, dx, y, dz) => `${o.x + dx} ${y} ${o.z + dz}`;
const point = (o, dx, y, dz) => ({ x: o.x + dx, y, z: o.z + dz });
const center = (p) => ({ x: p.x + 0.5, y: p.y, z: p.z + 0.5 });
const forceload = (o, verb) => `forceload ${verb} ${o.x - 16} ${o.z - 16} ${o.x + 16} ${o.z + 16}`;
const killDrops = (o) => `kill @e[type=item,x=${o.x},y=${STAND},z=${o.z},distance=..32]`;
const resetPlayer = (bot) => [`clear ${bot}`, `effect clear ${bot}`];
const teleport = (bot, p) => `tp ${bot} ${p.x} ${p.y} ${p.z}`;
const groundItems = (o, id, extra = '') =>
  `@e[type=item,x=${o.x},y=${STAND},z=${o.z},distance=..32,nbt={Item:{id:"${id}"}}${extra}]`;
const chestItems = (items) => items.map(([id, count], slot) => `{Slot:${slot}b,id:"${id}",count:${count}}`).join(',');

/**
 * Every main slot full (an iron axe, 34 cobblestone stacks and 58 oak logs: room for six logs) beside an 18-log patch
 * five blocks west. `storage` puts a chest three blocks east: empty, full of cobblestone, or none at all.
 */
function overflowPlan({ bot, lane }, storage) {
  const o = laneOrigin(lane);
  const start = center(point(o, 0, STAND, 0));
  const chest = storage === 'none' ? null : point(o, 3, STAND, 0);
  const area = `${at(o, -8, STAND, -3)} ${at(o, 4, STAND + 3, 3)}`;
  const logs = [];
  for (let dx = -6; dx <= -4; dx++)
    for (let dy = 0; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) logs.push(point(o, dx, STAND + dy, dz));
  const stock = storage === 'full' ? Array.from({ length: 27 }, () => [COBBLESTONE, 64]) : [];
  return {
    origin: o,
    points: { start, ...(chest && { chest }), cells: logs },
    held: { [AXE]: 1, [COBBLESTONE]: 34 * 64, [LOG]: 58 },
    stock: storage === 'full' ? { [COBBLESTONE]: 27 * 64 } : {},
    target: LOG,
    reads: [
      ...logs.map(({ x, y, z }) => `execute if block ${x} ${y} ${z} ${LOG}`),
      `execute if entity ${groundItems(o, LOG)}`,
    ],
    fixture: [
      forceload(o, 'add'),
      `fill ${area} air`,
      `fill ${at(o, -6, STAND, -1)} ${at(o, -4, STAND + 1, 1)} ${LOG}`,
      ...(chest
        ? [`setblock ${chest.x} ${chest.y} ${chest.z} minecraft:chest[facing=west]{Items:[${chestItems(stock)}]}`]
        : []),
    ],
    // Given in this order: the axe, then 34 stacks, then the logs in the 36th main slot, six short of a stack.
    prepare: [
      ...resetPlayer(bot),
      teleport(bot, start),
      `give ${bot} ${AXE} 1`,
      `give ${bot} ${COBBLESTONE} ${34 * 64}`,
      `give ${bot} ${LOG} 58`,
    ],
    cleanup: [...resetPlayer(bot), `fill ${area} air`, killDrops(o), forceload(o, 'remove')],
  };
}

/**
 * Eight cobblestone blocks seven blocks west. Start with a worn pickaxe or none. The blocked return starts
 * on a bedrock platform: a safe three-block drop to mine the row, too high to climb and impossible to dig into.
 */
function toolPlan({ bot, lane }, { source, ensurePickaxe, blocked }) {
  const o = laneOrigin(lane);
  const start = center(point(o, 0, blocked ? STAND + 3 : STAND, 0));
  const row = Array.from({ length: ROW }, (_, index) => point(o, -7, STAND, index - 3));
  const area = `${at(o, -9, STAND, -5)} ${at(o, 4, STAND + 3, 5)}`;
  const chest = source === 'storage' ? point(o, 3, STAND, blocked ? 4 : 0) : null;
  const table = source === 'craft' ? point(o, 3, STAND, 0) : null;
  const stock = chest
    ? [
        [STONE_PICKAXE, 1],
        [LOG, 5],
      ]
    : [];
  return {
    origin: o,
    points: { start, ...(chest && { chest }), ...(table && { table }), cells: row },
    held: { ...(!ensurePickaxe && { [WOODEN_PICKAXE]: 1 }), ...(source === 'craft' && { [LOG]: 2 }) },
    stock: chest ? { [STONE_PICKAXE]: 1, [LOG]: 5 } : {},
    target: COBBLESTONE,
    reads: [
      ...row.map(({ x, y, z }) => `execute if block ${x} ${y} ${z} ${COBBLESTONE}`),
      ...(table ? [`execute if block ${table.x} ${table.y} ${table.z} minecraft:crafting_table`] : []),
      `execute if entity ${groundItems(o, COBBLESTONE)}`,
    ],
    fixture: [
      forceload(o, 'add'),
      `fill ${area} air`,
      ...(blocked ? [`fill ${at(o, -1, STAND, -1)} ${at(o, 1, STAND + 2, 1)} minecraft:bedrock`] : []),
      `fill ${at(o, -7, STAND, -3)} ${at(o, -7, STAND, ROW - 4)} ${COBBLESTONE}`,
      ...(chest
        ? [`setblock ${chest.x} ${chest.y} ${chest.z} minecraft:chest[facing=west]{Items:[${chestItems(stock)}]}`]
        : []),
      ...(table ? [`setblock ${table.x} ${table.y} ${table.z} minecraft:crafting_table`] : []),
    ],
    prepare: [
      ...resetPlayer(bot),
      teleport(bot, start),
      ...(!ensurePickaxe ? [`give ${bot} ${WORN_PICKAXE} 1`] : []),
      ...(source === 'craft' ? [`give ${bot} ${LOG} 2`] : []),
    ],
    cleanup: [...resetPlayer(bot), `fill ${area} air`, killDrops(o), forceload(o, 'remove')],
  };
}

/** Total matching items on the ground, summing `Item.count` so merged item entities are not undercounted. */
async function countGroundItems(ctx, origin, id) {
  // `execute if entity` answers "Test passed, count: N" or "Test failed" (counting entities, not stack sizes).
  const found = /count: (\d+)/.exec(await ctx.server.command(`execute if entity ${groundItems(origin, id)}`));
  const entities = found ? Number(found[1]) : 0;
  if (!entities) return 0;
  const readCount = async (selector) =>
    Number(parseDataReply(await ctx.server.command(`data get entity ${selector} Item.count`))?.value ?? 0);
  if (entities === 1) return readCount(groundItems(origin, id, ',sort=nearest,limit=1'));
  const tag = 'mca_counted';
  let total = 0;
  try {
    for (let index = 0; index < entities; index++) {
      const selector = groundItems(origin, id, `,tag=!${tag},sort=nearest,limit=1`);
      if (!/^Test passed/.test(await ctx.server.command(`execute if entity ${selector}`))) break;
      total += await readCount(selector);
      await ctx.server.command(`tag ${selector} add ${tag}`);
    }
  } finally {
    await ctx.server.command(`tag @e[tag=${tag}] remove ${tag}`).catch(() => {});
  }
  return total;
}

/** Independent server reads: Inventory, the chest, the target blocks still standing, ground drops, and Pos. */
async function readWorld(ctx, plan) {
  const inventory = await ctx.server.inventory();
  let blocks = 0;
  for (const cell of plan.points.cells) if (await ctx.server.testBlock(cell, plan.target)) blocks++;
  return {
    totals: itemTotals(inventory),
    stacks: inventory.length,
    pickaxes: inventory
      .filter((item) => /_pickaxe$/.test(item.id))
      .map((item) => ({ id: item.id, damage: item.components?.['minecraft:damage'] ?? 0 })),
    chest: plan.points.chest ? itemTotals(await ctx.server.items(plan.points.chest)) : null,
    table: plan.points.table ? await ctx.server.testBlock(plan.points.table, 'minecraft:crafting_table') : null,
    blocks,
    ground: await countGroundItems(ctx, plan.origin, plan.target),
    position: await ctx.server.position(),
  };
}

/** Runs the recovered collect on one bridge client; returns the report or the failure, with the adapter's lease. */
async function recover(ctx, { block, count, ...options }) {
  const adapter = await ctx.connect();
  const progress = [];
  const started = ctx.now();
  const outcome = await ctx.step(
    `bridge: collect ${block} ${count} with ${Object.keys(options).join(' and ')} recovery`,
    async () => {
      try {
        const report = await collectWithRecovery(
          adapter,
          { type: 'collect', block, count },
          { ...options, signal: ctx.signal, log: (message) => progress.push({ atMs: ctx.now() - started, message }) },
        );
        return { settled: 'completed', report };
      } catch (error) {
        return { settled: 'rejected', message: error.message, report: error.recovery ?? null };
      }
    },
  );
  const durationMs = ctx.now() - started;
  ctx.note('progress', progress);
  ctx.note('outcome', { ...outcome, durationMs });
  return { adapter, outcome, durationMs, leaseId: adapter.leaseId };
}

async function sameLease(ctx, adapter, leaseId) {
  const state = await ctx.bridge.observe();
  ctx.check('the session kept control (mode agent)', state.mode === 'agent' && !!leaseId, { mode: state.mode });
  const next = await ctx.step('bridge: wait 1 under the same lease', async () => {
    try {
      const job = await adapter.execute({ type: 'wait', seconds: 1 });
      return { settled: 'completed', message: job.message, leaseId: adapter.leaseId };
    } catch (error) {
      return { settled: 'rejected', message: error.message, leaseId: adapter.leaseId };
    }
  });
  ctx.check('the same lease runs the next action', next.settled === 'completed' && next.leaseId === leaseId, {
    next,
    leaseId,
  });
}

const steps = (report) => (report?.steps ?? []).map(({ action, status }) => `${action.type}:${status}`);

async function runOverflow(ctx, plan, storage) {
  const before = await ctx.step('independent baseline (Inventory, chest, log patch, Pos)', () => readWorld(ctx, plan));
  ctx.check(
    'server inventory fills every slot with room for six logs, the patch holds 18 logs, and the chest holds its seed',
    sameTotals(before.totals, plan.held) &&
      before.stacks === 36 &&
      before.blocks === plan.points.cells.length &&
      before.ground === 0 &&
      (storage === 'none' ? before.chest === null : sameTotals(before.chest, plan.stock)),
    before,
  );
  const { adapter, outcome, durationMs, leaseId } = await recover(ctx, {
    block: 'oak_log',
    count: OVERFLOW,
    storeWhenFull: true,
  });
  const state = await ctx.bridge.observe();
  const after = await ctx.step('independent final state (Inventory, chest, log patch, Pos)', () =>
    readWorld(ctx, plan),
  );
  const report = outcome.report;
  const mined = plan.points.cells.length - after.blocks;
  const heldLogs = after.totals[LOG] ?? 0;
  const storedLogs = after.chest?.[LOG] ?? 0;
  ctx.check('the recovery finished well before the 180 s mining deadline', durationMs <= 150_000, { durationMs });
  ctx.check(
    'every mined log is held, stored, or on the ground; none vanished',
    heldLogs + storedLogs + after.ground === 58 + mined,
    { heldLogs, storedLogs, ground: after.ground, mined },
  );
  ctx.check('axe and cobblestone stacks unchanged', after.totals[AXE] === 1 && after.totals[COBBLESTONE] === 34 * 64, {
    after: after.totals,
  });
  ctx.check('bridge inventory agrees with the server', sameTotals(bridgeItemTotals(state.inventory), after.totals), {
    bridge: bridgeItemTotals(state.inventory),
    server: after.totals,
  });
  if (storage === 'empty') {
    ctx.check(
      `recovery completed: collect → deposit → collect, ${OVERFLOW} collected and 64 stored in one trip`,
      outcome.settled === 'completed' &&
        report.status === 'completed' &&
        report.collected >= OVERFLOW &&
        report.stored === 64 &&
        report.storeTrips === 1 &&
        steps(report).join(' ') === 'collect:failed deposit:completed collect:completed' &&
        /^Inventory full; collected 6 of 16 oak_log\./.test(report.steps[0].message),
      { outcome },
    );
    const [container] = report?.containers ?? [];
    const { chest } = plan.points;
    ctx.check(
      'the report names the chest and its empty contents before the deposit',
      report?.containers.length === 1 &&
        container.name === 'minecraft:chest' &&
        container.x === chest.x &&
        container.y === chest.y &&
        container.z === chest.z &&
        Array.isArray(container.before) &&
        container.before.length === 0,
      { containers: report?.containers ?? null },
    );
    ctx.check(
      'the server chest holds exactly the 64 stored logs and the inventory holds the collected remainder',
      storedLogs === 64 && heldLogs === report?.collected - 6 && heldLogs >= OVERFLOW - 6,
      { storedLogs, heldLogs, collected: report?.collected ?? null },
    );
    // Scoped inspection reopens only the reported container, as a planner's final verification does.
    const inspect = await ctx.step('bridge: inspect_storage scoped to the reported container', async () => {
      try {
        const job = await adapter.execute({
          type: 'inspect_storage',
          containers: report.containers.map(({ x, y, z }) => ({ x, y, z })),
        });
        return { settled: 'completed', message: job.message };
      } catch (error) {
        return { settled: 'rejected', message: error.message };
      }
    });
    const observed = ((await ctx.bridge.observe()).containers || []).find(
      (entry) => entry.x === chest.x && entry.y === chest.y && entry.z === chest.z,
    );
    const reread = itemTotals(await ctx.server.items(chest));
    ctx.check(
      'scoped inspection completes and the refreshed bridge contents agree with the server chest',
      inspect.settled === 'completed' &&
        Array.isArray(observed?.items) &&
        sameTotals(bridgeItemTotals(observed.items), reread),
      { inspect, bridge: observed?.items ?? null, server: reread },
    );
  } else {
    const reason =
      storage === 'none'
        ? 'Could not store oak_log: No chest or barrel within 16 blocks\\. Move near storage first\\.'
        : 'Could not store oak_log: The chest at -?\\d+ -?\\d+ -?\\d+ is full; deposited 0 of 64 oak_log\\.';
    const pattern = new RegExp(
      `^Inventory full; collected 6 of 16 oak_log\\. .* ${reason} Progress: collected 6 of 16 oak_log; stored 0 oak_log in 1 trip \\(no container\\)\\.$`,
    );
    ctx.check(
      `recovery fails cleanly after one store attempt, keeping the progress: ${storage === 'none' ? 'no storage' : 'the chest is full'}`,
      outcome.settled === 'rejected' &&
        pattern.test(outcome.message) &&
        steps(report).join(' ') === 'collect:failed deposit:failed',
      { outcome },
    );
    ctx.check(
      'the server shows 64 logs held, six more than before, and storage unchanged',
      heldLogs === 64 && (storage === 'none' ? after.chest === null : sameTotals(after.chest, plan.stock)),
      { heldLogs, chest: after.chest },
    );
  }
  await sameLease(ctx, adapter, leaseId);
}

async function runToolRecovery(ctx, plan, { source, ensurePickaxe, blocked }) {
  const before = await ctx.step('independent baseline (Inventory, the cobblestone row, storage, Pos)', () =>
    readWorld(ctx, plan),
  );
  ctx.check(
    `server inventory starts with ${ensurePickaxe ? 'no pickaxe' : 'a wooden pickaxe with two uses left'} and the seeded items, and the row is intact`,
    sameTotals(before.totals, plan.held) &&
      (ensurePickaxe || before.pickaxes[0]?.damage === 57) &&
      before.blocks === ROW &&
      before.ground === 0 &&
      (plan.points.chest ? sameTotals(before.chest, plan.stock) : true) &&
      (plan.points.table ? before.table === true : true),
    before,
  );
  const { adapter, outcome, durationMs, leaseId } = await recover(ctx, {
    block: 'cobblestone',
    count: QUOTA,
    ...(ensurePickaxe ? { ensurePickaxe: true } : { replaceTool: true }),
  });
  const state = await ctx.bridge.observe();
  const after = await ctx.step('independent final state (Inventory, the cobblestone row, storage, Pos)', () =>
    readWorld(ctx, plan),
  );
  const report = outcome.report;
  const mined = ROW - after.blocks;
  const held = after.totals[COBBLESTONE] ?? 0;
  ctx.check('the recovery finished well before the 180 s mining deadline', durationMs <= 150_000, { durationMs });
  ctx.check('every mined block is held or on the ground; none vanished', held + after.ground === mined, {
    held,
    ground: after.ground,
    mined,
  });
  ctx.check('bridge inventory agrees with the server', sameTotals(bridgeItemTotals(state.inventory), after.totals), {
    bridge: bridgeItemTotals(state.inventory),
    server: after.totals,
  });
  if (blocked) {
    ctx.check(
      'after the pickaxe breaks the failed return ends recovery with the server-observed progress',
      outcome.settled === 'rejected' &&
        outcome.message.startsWith(
          `Collection stopped because no pickaxe remains. Inventory: ${held}/${QUOTA}. Could not return to the starting point`,
        ) &&
        outcome.message.endsWith(`Progress: collected ${held} of ${QUOTA} cobblestone.`) &&
        report?.collected === held &&
        steps(report).join(' ') === 'collect:failed',
      { outcome },
    );
    ctx.check(
      'the player is below the platform with no pickaxe, exactly two blocks mined and the nearby chest untouched',
      after.position.y < before.position.y &&
        distance(after.position, plan.points.chest) <= 16 &&
        mined === PICKAXE_USES &&
        after.pickaxes.length === 0 &&
        sameTotals(after.chest, plan.stock),
      { after, mined },
    );
    await sameLease(ctx, adapter, leaseId);
    return;
  }
  if (source === 'none') {
    const pattern = new RegExp(
      `^Collection stopped because no pickaxe remains\\. Inventory: (\\d+)/${QUOTA}\\. .* No replacement pickaxe: no chest or barrel is within 16 blocks, and none can be crafted: a stone_pickaxe needs .* and a wooden_pickaxe needs .*, which held logs cannot make up\\. Progress: collected (\\d+) of ${QUOTA} cobblestone\\.$`,
    );
    const message = pattern.exec(outcome.message ?? '');
    ctx.check(
      'recovery fails clearly with no replacement and keeps the progress',
      outcome.settled === 'rejected' && !!message && steps(report).join(' ') === 'collect:failed',
      { outcome },
    );
    ctx.check(
      `the pickaxe mined exactly ${PICKAXE_USES} blocks; the reported progress agrees with the server, which holds no pickaxe`,
      mined === PICKAXE_USES &&
        Number(message?.[2]) === held &&
        after.pickaxes.length === 0 &&
        sameTotals(after.totals, { [COBBLESTONE]: held }),
      { mined, held, reported: message?.[2] ?? null, after: after.totals },
    );
    await ctx.sleep(5000);
    const later = await ctx.step('independent reads 5 s later', () => readWorld(ctx, plan));
    ctx.check(
      'no further mining or movement: Inventory, the row, and Pos match 5 s apart',
      sameTotals(later.totals, after.totals) &&
        later.blocks === after.blocks &&
        distance(later.position, after.position) <= 0.2,
      { after, later },
    );
    await sameLease(ctx, adapter, leaseId);
    return;
  }
  const pickaxe = source === 'storage' ? STONE_PICKAXE : WOODEN_PICKAXE;
  const tool = ensurePickaxe ? report?.initialPickaxe : report?.replacement;
  const expectedSteps =
    source === 'storage'
      ? /^(withdraw:failed )?withdraw:completed collect:completed$/
      : /^craft:completed craft:completed craft:completed collect:completed$/;
  const sequence = steps(report);
  const broke =
    sequence[0] === 'collect:failed' &&
    /^Collection stopped because no pickaxe remains\./.test(report.steps[0].message);
  ctx.check(
    `recovery completed with a ${pickaxe.replace('minecraft:', '')} ${source === 'storage' ? 'withdrawn from the chest' : 'crafted from two logs'}`,
    outcome.settled === 'completed' &&
      tool?.pickaxe === pickaxe &&
      tool.source === (source === 'storage' ? 'storage' : 'crafted') &&
      (ensurePickaxe || broke) &&
      expectedSteps.test(sequence.slice(ensurePickaxe ? 0 : 1).join(' ')),
    { outcome },
  );
  ctx.check(
    `the server holds the reported ${QUOTA} or more cobblestone and only the newly acquired pickaxe, used`,
    held === report?.collected &&
      held >= QUOTA &&
      after.pickaxes.length === 1 &&
      after.pickaxes[0].id === pickaxe &&
      after.pickaxes[0].damage >= 1,
    { held, collected: report?.collected ?? null, pickaxes: after.pickaxes },
  );
  if (source === 'storage') {
    const { chest } = plan.points;
    ctx.check(
      'the server chest lost exactly the stone pickaxe, and the report names it',
      sameTotals(after.chest, { [LOG]: 5 }) &&
        tool?.container?.x === chest.x &&
        tool.container.y === chest.y &&
        tool.container.z === chest.z,
      { chest: after.chest, container: tool?.container ?? null },
    );
    ctx.check('nothing else was taken', sameTotals(after.totals, { [COBBLESTONE]: held, [STONE_PICKAXE]: 1 }), {
      after: after.totals,
    });
  } else {
    ctx.check(
      'the crafts were planks, sticks and the pickaxe: three planks and two sticks are left, the logs are used, and the table stands',
      sameTotals(after.totals, {
        [COBBLESTONE]: held,
        [WOODEN_PICKAXE]: 1,
        'minecraft:oak_planks': 3,
        'minecraft:stick': 2,
      }) &&
        after.table === true &&
        JSON.stringify(tool?.crafted) ===
          JSON.stringify([
            { item: 'minecraft:oak_planks', count: 8 },
            { item: 'minecraft:stick', count: 2 },
            { item: WOODEN_PICKAXE, count: 1 },
          ]),
      { after: after.totals, crafted: tool?.crafted ?? null, table: after.table },
    );
  }
  await sameLease(ctx, adapter, leaseId);
}

const overflow = (id, lane, storage, title, expect) => ({
  id,
  lane,
  title,
  release: [RELEASE],
  plan: (input) => overflowPlan(input, storage),
  run: (ctx, plan) => runOverflow(ctx, plan, storage),
  actions: [
    `bridge: collect oak_log ${OVERFLOW} with store-when-full; an iron axe, 34 cobblestone stacks and 58 logs leave room for six${storage === 'none' ? '; no storage nearby' : storage === 'full' ? '; the chest three blocks east is full of cobblestone' : '; an empty chest three blocks east'}`,
    ...(storage === 'empty' ? ['bridge: inspect_storage scoped to the reported container'] : []),
    'bridge: wait 1 under the same lease',
  ],
  expect,
});

const tool = (id, lane, options, title, expect) => ({
  id,
  lane,
  title,
  release: [RELEASE],
  plan: (input) => toolPlan(input, options),
  run: (ctx, plan) => runToolRecovery(ctx, plan, options),
  actions: [
    `bridge: collect cobblestone ${QUOTA} with ${options.ensurePickaxe ? 'ensure-pickaxe, holding no pickaxe' : 'replace-tool, holding a wooden pickaxe with two uses left'} beside a row of ${ROW} cobblestone`,
    options.source === 'storage'
      ? 'a nearby chest holds a stone pickaxe and five logs'
      : options.source === 'craft'
        ? 'two oak logs held and a crafting table three blocks east'
        : 'read Inventory, the row, and Pos when the command ends and 5 s later',
    'bridge: wait 1 under the same lease',
  ],
  expect,
});

/**
 * The recovery scenarios, spread into the scenario table after collect-tool-loss. Lanes 96–98 hold the terrain cases.
 */
export const recoveryScenarios = [
  overflow(
    'collect-overflow',
    90,
    'empty',
    'collect --store-when-full: the inventory fills, the logs go to the nearby chest, and collection finishes',
    [
      `collect fails "Inventory full; collected 6 of ${OVERFLOW} oak_log.", every held log (64) goes to the chest, and a second collect finishes the remaining ten`,
      'the report names the chest with its empty contents before; the server chest holds 64 logs and the inventory the rest',
      'scoped inspect_storage refreshes the chest and agrees with the server; mode stays agent and the same lease runs wait 1',
    ],
  ),
  overflow(
    'collect-overflow-no-storage',
    91,
    'none',
    'collect --store-when-full with no storage nearby fails cleanly with the progress',
    [
      'the deposit fails "No chest or barrel within 16 blocks. Move near storage first." and the command fails with "Progress: collected 6 of 16 oak_log; stored 0 oak_log in 1 trip (no container)."',
      'the server holds 64 logs; mode stays agent and the same lease runs wait 1',
    ],
  ),
  overflow(
    'collect-overflow-storage-full',
    92,
    'full',
    'collect --store-when-full beside a full chest fails cleanly with the progress',
    [
      'the deposit fails "The chest at X Y Z is full; deposited 0 of 64 oak_log." and the command keeps the progress',
      'the server chest is unchanged and the inventory holds 64 logs; mode stays agent and the same lease runs wait 1',
    ],
  ),
  tool(
    'tool-loss-withdraw',
    93,
    { source: 'storage' },
    'collect --replace-tool: the last pickaxe breaks, a stone pickaxe is withdrawn from the nearby chest, and collection finishes',
    [
      'the pickaxe breaks after two blocks; the unopened chest is opened by asking for a wooden pickaxe, then the stone pickaxe it holds is withdrawn',
      `the server holds the reported ${QUOTA} or more cobblestone and a used stone pickaxe; the chest keeps only its five logs; no drop vanished`,
      'Fabric: the withdrawal lands in the main inventory and the mod moves the pickaxe into the hotbar before mining resumes',
      'mode stays agent and the same lease runs wait 1',
    ],
  ),
  tool(
    'tool-loss-craft',
    94,
    { source: 'craft' },
    'collect --replace-tool: the last pickaxe breaks, a wooden pickaxe is crafted from two logs at the nearby table, and collection finishes',
    [
      'crafts oak_planks 8, stick 2 and wooden_pickaxe 1 (two cobblestone are too few for a stone pickaxe), then collects the rest',
      `the server holds the reported ${QUOTA} or more cobblestone, a used wooden pickaxe, three planks and two sticks; no drop vanished`,
      'mode stays agent and the same lease runs wait 1',
    ],
  ),
  tool(
    'tool-loss-no-replacement',
    95,
    { source: 'none' },
    'collect --replace-tool with no storage and nothing to craft with fails clearly with the progress',
    [
      'the command fails with the no-pickaxe message, "No replacement pickaxe: no chest or barrel is within 16 blocks, and none can be crafted: ..." and the progress',
      `the pickaxe mined exactly ${PICKAXE_USES} blocks; the server holds no pickaxe and the reported cobblestone; nothing changes 5 s later`,
      'mode stays agent and the same lease runs wait 1',
    ],
  ),
  tool(
    'tool-loss-return-blocked',
    99,
    { source: 'storage', blocked: true },
    'collect --replace-tool: the pickaxe breaks after a one-way drop from a three-block-high bedrock platform',
    [
      'the failed return ends the command with the reported progress and no withdrawal, crafting or further mining',
      'the server confirms the player is below the start and the nearby chest still holds the stone pickaxe and five logs',
    ],
  ),
  tool(
    'ensure-pickaxe-withdraw',
    100,
    { source: 'storage', ensurePickaxe: true },
    'collect --ensure-pickaxe: withdraw a stone pickaxe before mining',
    ['withdraw before the first collect, finish the quota and leave only the five logs in the chest'],
  ),
  tool(
    'ensure-pickaxe-craft',
    101,
    { source: 'craft', ensurePickaxe: true },
    'collect --ensure-pickaxe: craft a wooden pickaxe from two logs before mining',
    [
      'craft planks, sticks and a wooden pickaxe before the first collect, finish the quota and leave three planks and two sticks',
    ],
  ),
];
