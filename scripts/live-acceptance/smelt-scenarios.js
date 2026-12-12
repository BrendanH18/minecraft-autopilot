// The experimental smelt action on both backends: exact counts, logs as input and fuel, a held furnace placed,
// refusals before moving, a furnace already in use, and cancel or emergency stop after the first item is taken.
// Each scenario checks the job against independent server reads: the player's Inventory and Pos, and the furnace
// block entity's Items. Kept apart from scenarios.js, which spreads them in.
import { smeltMessages } from '../../src/smelting.js';
import { bridgeItemTotals, distance, itemTotals, sameTotals } from './nbt-parse.js';

// Superflat 1.21.1 and lane spacing as in scenarios.js.
const STAND = -60;
const laneOrigin = (lane) => ({ x: 96 + 64 * lane, z: 0 });
const FURNACE = 'minecraft:furnace';
const COBBLESTONE = 'minecraft:cobblestone';
const STONE = 'minecraft:stone';
const PLANKS = 'minecraft:oak_planks';
const LOG = 'minecraft:oak_log';
const CHARCOAL = 'minecraft:charcoal';
const INGOT = 'minecraft:iron_ingot';
// A furnace smelts one item in 200 ticks: 10 s at full server speed, longer when the server runs slow.
const NEXT_ITEM_MS = 40_000;
const RELEASE =
  'docs/ROADMAP.md: month 5 smelting (exact counts, missing fuel, a furnace in use, a placed furnace, and cancel or stop mid-smelt); experimental and supplemental, not a v0.1 release gate';

const at = (o, dx, y, dz) => `${o.x + dx} ${y} ${o.z + dz}`;
const point = (o, dx, y, dz) => ({ x: o.x + dx, y, z: o.z + dz });
const center = (p) => ({ x: p.x + 0.5, y: p.y, z: p.z + 0.5 });
const xyz = ({ x, y, z }) => `${x} ${y} ${z}`;
const forceload = (o, verb) => `forceload ${verb} ${o.x - 16} ${o.z - 16} ${o.x + 16} ${o.z + 16}`;
const killDrops = (o) => `kill @e[type=item,x=${o.x},y=${STAND},z=${o.z},distance=..32]`;
const resetPlayer = (bot) => [`clear ${bot}`, `effect clear ${bot}`];
const teleport = (bot, p) => `tp ${bot} ${p.x} ${p.y} ${p.z}`;
const short = (id) => id.replace('minecraft:', '');
const describe = (held) =>
  Object.entries(held)
    .map(([id, count]) => `${count} ${short(id)}`)
    .join(', ');

/**
 * Open ground with the player holding `held`. `furnace` puts a furnace two blocks east, within reach of the start:
 * `empty`, or `busy` with its output slot full of iron ingots. With `none` there is no furnace within 16 blocks, and
 * the eight blocks beside the start (where a held one would be placed) are read instead.
 */
function smeltPlan({ bot, lane }, { furnace = 'empty', held }) {
  const o = laneOrigin(lane);
  const start = center(point(o, 0, STAND, 0));
  const where = furnace === 'none' ? null : point(o, 2, STAND, 0);
  const area = `${at(o, -4, STAND, -4)} ${at(o, 4, STAND + 3, 4)}`;
  const beside = [
    [1, 0],
    [0, 1],
    [-1, 0],
    [0, -1],
    [1, 1],
    [-1, 1],
    [-1, -1],
    [1, -1],
  ].map(([dx, dz]) => point(o, dx, STAND, dz));
  const stock = furnace === 'busy' ? `{Items:[{Slot:2b,id:"${INGOT}",count:64}]}` : '';
  return {
    origin: o,
    points: { start, beside, ...(where && { furnace: where }) },
    held,
    stock: { input: null, fuel: null, output: furnace === 'busy' ? { id: INGOT, count: 64 } : null },
    // The bridge must have loaded the furnace before the action starts.
    ...(where && { marker: { ...where, name: FURNACE } }),
    reads: where
      ? [`data get block ${xyz(where)} Items`, `execute if block ${xyz(where)} ${FURNACE}`]
      : beside.map((cell) => `execute if block ${xyz(cell)} ${FURNACE}`),
    fixture: [
      forceload(o, 'add'),
      `fill ${area} air`,
      ...(where ? [`setblock ${xyz(where)} ${FURNACE}[facing=west]${stock}`] : []),
    ],
    prepare: [
      ...resetPlayer(bot),
      teleport(bot, start),
      ...Object.entries(held).map(([id, count]) => `give ${bot} ${id} ${count}`),
    ],
    cleanup: [...resetPlayer(bot), `fill ${area} air`, killDrops(o), forceload(o, 'remove')],
  };
}

/** What the furnace's input, fuel and output slots hold, from its block entity's Items. */
function furnaceSlots(items) {
  const slots = { input: null, fuel: null, output: null };
  for (const item of items || []) {
    const name = ['input', 'fuel', 'output'][Number(item.Slot)];
    const [id] = Object.keys(itemTotals([item]));
    if (name && id) slots[name] = { id, count: itemTotals([item])[id] };
  }
  return slots;
}
const sameSlots = (a, b) =>
  ['input', 'fuel', 'output'].every((name) => a?.[name]?.id === b?.[name]?.id && a?.[name]?.count === b?.[name]?.count);
const emptySlots = (slots) => !!slots && sameSlots(slots, { input: null, fuel: null, output: null });
const inFurnace = (slots, id) =>
  Object.values(slots || {})
    .filter((stack) => stack?.id === id)
    .reduce((sum, stack) => sum + stack.count, 0);

/** Independent server reads: Inventory, Pos, the furnace block and its Items, or the furnaces beside the start. */
async function readWorld(ctx, plan, furnace = plan.points.furnace) {
  const world = { inventory: itemTotals(await ctx.server.inventory()), position: await ctx.server.position() };
  if (furnace) {
    world.block = await ctx.server.testBlock(furnace, FURNACE);
    world.furnace = world.block ? furnaceSlots(await ctx.server.items(furnace)) : null;
  } else {
    world.beside = [];
    for (const cell of plan.points.beside) if (await ctx.server.testBlock(cell, FURNACE)) world.beside.push(cell);
  }
  return world;
}

/** Runs one smelt on the scenario's bridge client, recording every job message change. */
async function smelt(ctx, item, count, onProgress = () => {}) {
  const progress = [];
  const started = ctx.now();
  const outcome = await ctx.step(`bridge: smelt ${short(item)} ${count}`, async () => {
    try {
      const job = await ctx.bridge.execute(
        { type: 'smelt', item, count },
        {
          onProgress: (job) => {
            progress.push({ atMs: ctx.now() - started, status: job.status, message: job.message });
            onProgress(job);
          },
        },
      );
      return { settled: 'completed', message: job.message };
    } catch (error) {
      return { settled: 'rejected', message: error.message };
    }
  });
  ctx.note('progress', progress);
  ctx.note('outcome', { ...outcome, durationMs: ctx.now() - started });
  return { outcome, progress };
}

const baseline = (ctx, plan, before) =>
  ctx.check(
    'server starts with the held items and the furnace fixture',
    sameTotals(before.inventory, plan.held) &&
      (plan.points.furnace ? before.block && sameSlots(before.furnace, plan.stock) : before.beside.length === 0),
    { before, held: plan.held, stock: plan.stock },
  );
const bridgeAgrees = (ctx, state, server) =>
  ctx.check('bridge inventory agrees with the server', sameTotals(bridgeItemTotals(state.inventory), server), {
    bridge: bridgeItemTotals(state.inventory),
    server,
  });

async function runSmelt(ctx, plan, { item, count, expected }) {
  const { furnace, start } = plan.points;
  const before = await ctx.step('independent baseline (Inventory, furnace Items, Pos)', () => readWorld(ctx, plan));
  baseline(ctx, plan, before);
  const { outcome, progress } = await smelt(ctx, item, count);
  const state = await ctx.bridge.observe();
  const after = await ctx.step('independent final state (Inventory, furnace Items, Pos)', () => readWorld(ctx, plan));
  ctx.note('final', { server: after, job: state.job });
  ctx.check(
    'job completed and reports the amount and the furnace',
    outcome.settled === 'completed' &&
      state.job?.status === 'completed' &&
      outcome.message === smeltMessages.done(count, item, furnace),
    { outcome, status: state.job?.status, expected: smeltMessages.done(count, item, furnace) },
  );
  const running = progress.filter((entry) => entry.status === 'running').map((entry) => entry.message);
  const seen = Array.from({ length: count - 1 }, (_, index) =>
    running.findIndex((message) => message.endsWith(smeltMessages.progress(index + 1, count, item))),
  );
  ctx.check(
    'the running job reported each item as it was taken, in order',
    seen.every((index, n) => index >= 0 && (n === 0 || index > seen[n - 1])),
    { running },
  );
  ctx.check(
    'server inventory holds exactly the output: the input and fuel are used up',
    sameTotals(after.inventory, expected),
    { expected, server: after.inventory },
  );
  ctx.check('the furnace still stands and its three slots are empty', after.block && emptySlots(after.furnace), {
    block: after.block,
    furnace: after.furnace,
  });
  bridgeAgrees(ctx, state, after.inventory);
  ctx.check(
    'the player is still beside the furnace (server Pos within 3 blocks of the start)',
    distance(after.position, start) <= 3,
    {
      distance: distance(after.position, start),
    },
  );
}

async function runPlace(ctx, plan) {
  const before = await ctx.step('independent baseline (Inventory, furnaces beside the start, Pos)', () =>
    readWorld(ctx, plan),
  );
  baseline(ctx, plan, before);
  const { outcome } = await smelt(ctx, STONE, 1);
  const state = await ctx.bridge.observe();
  const reported = /^Placed a furnace at (-?\d+) (-?\d+) (-?\d+)\. /.exec(outcome.message || '');
  const where = reported && { x: Number(reported[1]), y: Number(reported[2]), z: Number(reported[3]) };
  const after = await ctx.step('independent final state (Inventory, furnaces beside the start, Pos)', () =>
    readWorld(ctx, plan),
  );
  const placed = where
    ? await ctx.step('independent read of the reported furnace (block and Items)', () => readWorld(ctx, plan, where))
    : null;
  ctx.note('final', { server: after, placed, job: state.job });
  ctx.check(
    'job completed, reporting where it placed the furnace and the amount smelted there',
    outcome.settled === 'completed' &&
      state.job?.status === 'completed' &&
      !!where &&
      outcome.message === smeltMessages.placed(where) + smeltMessages.done(1, STONE, where),
    { outcome, status: state.job?.status },
  );
  ctx.check(
    'exactly one furnace now stands beside the start, at the block the job reported',
    after.beside.length === 1 && !!where && xyz(after.beside[0]) === xyz(where) && placed?.block === true,
    { reported: where, beside: after.beside },
  );
  ctx.check(
    'server inventory holds one stone and nothing else: the furnace, cobblestone and plank are used',
    sameTotals(after.inventory, { [STONE]: 1 }),
    { server: after.inventory },
  );
  ctx.check('the placed furnace is empty', placed?.block === true && emptySlots(placed.furnace), {
    furnace: placed?.furnace ?? null,
  });
  ctx.check(
    'the bridge reports the placed furnace among nearby blocks',
    !!where &&
      (state.blocks || []).some(
        (block) => block.name === FURNACE && block.x === where.x && block.y === where.y && block.z === where.z,
      ),
    { blocks: (state.blocks || []).filter((block) => block.name === FURNACE) },
  );
  bridgeAgrees(ctx, state, after.inventory);
}

async function runRefusal(ctx, plan, { message, moves = false }) {
  const { furnace } = plan.points;
  const before = await ctx.step('independent baseline (Inventory, furnace, Pos)', () => readWorld(ctx, plan));
  baseline(ctx, plan, before);
  const { outcome } = await smelt(ctx, STONE, 3);
  const state = await ctx.bridge.observe();
  const after = await ctx.step('independent final state (Inventory, furnace, Pos)', () => readWorld(ctx, plan));
  ctx.note('final', { server: after, job: state.job });
  const expected = typeof message === 'function' ? message(plan) : message;
  ctx.check(
    'job failed with the expected sentence',
    outcome.settled === 'rejected' && state.job?.status === 'failed' && outcome.message === expected,
    { outcome, status: state.job?.status, expected },
  );
  ctx.check('server inventory is unchanged', sameTotals(after.inventory, before.inventory), {
    before: before.inventory,
    after: after.inventory,
  });
  ctx.check(
    furnace ? 'the furnace holds exactly what it held before' : 'no furnace was placed beside the start',
    furnace ? after.block && sameSlots(after.furnace, before.furnace) : after.beside.length === 0,
    furnace ? { before: before.furnace, after: after.furnace } : { beside: after.beside },
  );
  bridgeAgrees(ctx, state, after.inventory);
  const moved = distance(after.position, before.position);
  if (moves) ctx.check('the player is still beside the furnace (server Pos within 3 blocks)', moved <= 3, { moved });
  else ctx.check('refused before moving: server Pos is unchanged', moved <= 0.1, { moved });
}

async function runInterrupt(ctx, plan, mode) {
  const { furnace } = plan.points;
  const count = 3;
  const reason = mode === 'cancel' ? 'Cancelled by agent.' : 'Emergency stop requested.';
  const before = await ctx.step('independent baseline (Inventory, furnace Items, Pos)', () => readWorld(ctx, plan));
  baseline(ctx, plan, before);
  let interrupt = null;
  const issue = async () => {
    const state = await ctx.bridge.observe();
    const record = { jobBefore: state.job };
    if (state.job?.status !== 'running') return record;
    record.requestedAt = ctx.now();
    if (mode === 'cancel') await ctx.bridge.cancel();
    else record.cli = await ctx.cliStop();
    return record;
  };
  const { outcome } = await smelt(ctx, STONE, count, (job) => {
    if (interrupt || job.status !== 'running' || !job.message?.endsWith(smeltMessages.progress(1, count, STONE)))
      return;
    interrupt = ctx
      .step(
        `${mode === 'cancel' ? 'bridge: /v1/cancel (lease cancel)' : 'cli: mc-agent stop (emergency stop from a second process)'} after the first stone is taken`,
        issue,
      )
      // Handled now so Ctrl+C or a refused cancel cannot become an unhandled rejection before it is awaited.
      .catch((error) => ({ error: error.message }));
  });
  const record = interrupt ? await interrupt : null;
  let state = await ctx.bridge.observe();
  for (let waited = 0; (state.stopping || state.job?.status === 'running') && waited < 10_000; waited += 250) {
    await ctx.sleep(250);
    state = await ctx.bridge.observe();
  }
  const settledAfterMs = record?.requestedAt === undefined ? null : ctx.now() - record.requestedAt;
  const after = await ctx.step('independent state once the bridge settled (Inventory, furnace Items, Pos)', () =>
    readWorld(ctx, plan),
  );
  ctx.note('interrupt', { ...record, settledAfterMs, outcome });
  ctx.note('settled', { server: after, job: state.job, mode: state.mode });
  const taken = after.inventory[STONE] ?? 0;
  const accounted = (world) =>
    (world.inventory[STONE] ?? 0) + inFurnace(world.furnace, STONE) + inFurnace(world.furnace, COBBLESTONE);
  ctx.check(
    'interrupt issued while the smelt was running, after the first stone was taken',
    record?.requestedAt !== undefined,
    { jobBefore: record?.jobBefore ?? null, error: record?.error },
  );
  ctx.check('job cancelled, not failed or completed', state.job?.status === 'cancelled', { job: state.job });
  ctx.check(
    'bridge settled (no job running or stopping) within 5 s',
    !state.stopping && settledAfterMs !== null && settledAfterMs <= 5000,
    {
      settledAfterMs,
    },
  );
  ctx.check('exactly one stone reached the server inventory before the interrupt', taken === 1, {
    server: after.inventory,
  });
  const expected = `${reason} ${smeltMessages.interrupted({ loaded: true, taken, count, item: STONE, at: furnace })}`;
  ctx.check(
    'the job message is the reason followed by what was taken and what the furnace keeps',
    state.job?.message === expected,
    { message: state.job?.message, expected },
  );
  ctx.check(
    'inventory and furnace account for every input item; no cobblestone or planks came back',
    accounted(after) === count && !after.inventory[COBBLESTONE] && !after.inventory[PLANKS],
    { server: after },
  );
  if (mode === 'stop')
    ctx.check('emergency stop returned control (mode manual)', state.mode === 'manual', { mode: state.mode });
  // The furnace keeps smelting on its own: wait for its next stone, which must stay in the furnace.
  const later = await ctx.step('independent reads until the furnace shows its next stone, then 2 s later', async () => {
    const deadline = ctx.now() + NEXT_ITEM_MS;
    let world = await readWorld(ctx, plan);
    while (!inFurnace(world.furnace, STONE) && ctx.now() < deadline) {
      await ctx.sleep(1000);
      world = await readWorld(ctx, plan);
    }
    await ctx.sleep(2000);
    return readWorld(ctx, plan);
  });
  const final = await ctx.bridge.observe();
  ctx.note('later', { server: later, job: final.job, mode: final.mode });
  ctx.check(
    'the furnace smelted its next stone on its own and nothing more reached the inventory',
    inFurnace(later.furnace, STONE) >= 1 && sameTotals(later.inventory, after.inventory),
    { after: after.inventory, later },
  );
  ctx.check('inventory and furnace still account for every input item', accounted(later) === count, { later });
  ctx.check(
    'the job did not change or restart',
    final.job?.status === 'cancelled' && final.job?.message === state.job?.message && !final.stopping,
    { job: final.job },
  );
  bridgeAgrees(ctx, final, later.inventory);
}

const SUPPLIES = { [COBBLESTONE]: 3, [PLANKS]: 2 };
const refusal = ({ id, lane, title, furnace, held, message, moves, expect }) => ({
  id,
  lane,
  title,
  release: [RELEASE],
  plan: (input) => smeltPlan(input, { furnace, held }),
  run: (ctx, plan) => runRefusal(ctx, plan, { message, moves }),
  actions: [
    `bridge: smelt stone 3 holding ${describe(held)}${furnace === 'none' ? '; no furnace within 16 blocks' : furnace === 'busy' ? '; the furnace two blocks east holds 64 iron ingots in its output slot' : '; an empty furnace two blocks east'}`,
  ],
  expect,
});
const interrupted = (id, lane, mode, title) => ({
  id,
  lane,
  title,
  release: [RELEASE],
  plan: (input) => smeltPlan(input, { held: SUPPLIES }),
  run: (ctx, plan) => runInterrupt(ctx, plan, mode),
  actions: [
    `bridge: smelt stone 3 holding ${describe(SUPPLIES)}; an empty furnace two blocks east`,
    `when the job reports "Smelted 1 of 3 stone.": ${mode === 'cancel' ? 'bridge: /v1/cancel' : 'cli: mc-agent stop from a second process'}`,
    'read Inventory and the furnace Items when the bridge settles, when the furnace shows its next stone, and 2 s later',
  ],
  expect: [
    `job cancelled with "${mode === 'cancel' ? 'Cancelled by agent.' : 'Emergency stop requested.'} Smelted 1 of 3 stone. The furnace at X Y Z still holds the other 2, smelted or not, and any unburned fuel."; the bridge settles within 5 s${mode === 'stop' ? ' and mode is manual' : ''}`,
    'server inventory holds one stone; inventory plus the furnace input and output slots account for all three items',
    'the furnace smelts its next stone on its own and it stays there: the inventory is unchanged and the job does not restart',
  ],
});

/**
 * The smelt scenarios, spread into the scenario table. Lanes 110–117. They are `experimental`: a suite runs them only
 * with `--experimental`, so the release candidate suites and their reviews leave them out.
 */
export const smeltScenarios = [
  {
    id: 'smelt-exact',
    lane: 110,
    title: 'Smelt an exact count in a furnace within reach and take every output',
    release: [RELEASE],
    plan: (input) => smeltPlan(input, { held: SUPPLIES }),
    run: (ctx, plan) => runSmelt(ctx, plan, { item: STONE, count: 3, expected: { [STONE]: 3 } }),
    actions: [`bridge: smelt stone 3 holding ${describe(SUPPLIES)}; an empty furnace two blocks east`],
    expect: [
      'job completes with "Smelted 3 stone in the furnace at X Y Z." after reporting "Smelted 1 of 3 stone." and "Smelted 2 of 3 stone."',
      'server inventory holds exactly 3 stone; the furnace Items are empty; the bridge agrees',
    ],
  },
  {
    id: 'smelt-charcoal-logs',
    lane: 111,
    title: 'Logs are both the input and the fuel: four charcoal from seven oak logs',
    release: [RELEASE],
    plan: (input) => smeltPlan(input, { held: { [LOG]: 7 } }),
    run: (ctx, plan) => runSmelt(ctx, plan, { item: CHARCOAL, count: 4, expected: { [CHARCOAL]: 4 } }),
    actions: ['bridge: smelt charcoal 4 holding 7 oak_log (4 as input, 3 as fuel); an empty furnace two blocks east'],
    expect: [
      'job completes with "Smelted 4 charcoal in the furnace at X Y Z."',
      'server inventory holds exactly 4 charcoal and no logs; the furnace Items are empty; the bridge agrees',
    ],
  },
  {
    id: 'smelt-place-furnace',
    lane: 112,
    title: 'No furnace within 16 blocks: the held one is placed beside the player and used',
    release: [RELEASE],
    plan: (input) => smeltPlan(input, { furnace: 'none', held: { [FURNACE]: 1, [COBBLESTONE]: 1, [PLANKS]: 1 } }),
    run: runPlace,
    actions: ['bridge: smelt stone 1 holding a furnace, 1 cobblestone and 1 oak_planks; no furnace within 16 blocks'],
    expect: [
      'job completes with "Placed a furnace at X Y Z. Smelted 1 stone in the furnace at X Y Z."',
      'no furnace beside the start before; exactly one after, at the reported block, with empty Items',
      'server inventory holds 1 stone and nothing else; the bridge lists the furnace among nearby blocks',
    ],
  },
  refusal({
    id: 'smelt-missing-fuel',
    lane: 113,
    title: 'A smelt without fuel is refused before moving',
    furnace: 'empty',
    held: { [COBBLESTONE]: 3 },
    message: 'Missing fuel for 3 stone: need 1 coal or charcoal, or 2 planks or logs of one type beyond the input.',
    expect: [
      'job fails with "Missing fuel for 3 stone: need 1 coal or charcoal, or 2 planks or logs of one type beyond the input."',
      'server inventory, the empty furnace and Pos are unchanged',
    ],
  }),
  refusal({
    id: 'smelt-no-furnace',
    lane: 114,
    title: 'A smelt with no furnace nearby or held is refused before moving',
    furnace: 'none',
    held: SUPPLIES,
    message: smeltMessages.noFurnace(STONE),
    expect: [
      'job fails with "Smelting stone needs a furnace; none is within 16 blocks and none is held."',
      'server inventory and Pos are unchanged; no furnace stands beside the start',
    ],
  }),
  refusal({
    id: 'smelt-furnace-in-use',
    lane: 115,
    title: 'A furnace whose output slot is full of another item is reported in use and nothing is inserted',
    furnace: 'busy',
    held: SUPPLIES,
    message: (plan) => smeltMessages.inUse(plan.points.furnace, [{ name: INGOT, count: 64 }]),
    moves: true,
    expect: [
      'job fails with "The furnace at X Y Z is in use (64 iron_ingot). Empty it first."',
      'the furnace still holds only the 64 iron ingots; server inventory is unchanged',
    ],
  }),
  interrupted('smelt-cancel', 116, 'cancel', 'Lease cancel after the first item is taken: the furnace keeps the rest'),
  interrupted(
    'smelt-stop',
    117,
    'stop',
    'Emergency stop from a second CLI process after the first item is taken: the furnace keeps the rest',
  ),
].map((scenario) => ({ ...scenario, experimental: true }));
