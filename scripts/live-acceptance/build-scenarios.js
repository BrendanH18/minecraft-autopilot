// The experimental build action on both backends: a floor, a two-layer wall, a bridge supported sideways, the
// refusals before moving (an occupied cell, too few blocks held, a floating cell), and cancel or emergency stop after
// the first blocks are placed. Each scenario reads every cell from the server on its own (`execute if block`), and
// checks the player's Inventory and Pos and the job's `placed` cells against those reads. Kept apart from
// scenarios.js, which spreads them in.
import { buildMessages } from '../../src/building.js';
import { bridgeItemTotals, distance, itemTotals, sameTotals } from './nbt-parse.js';

// Superflat 1.21.1 and lane spacing as in scenarios.js: the grass block at y -61 is the ground.
const STAND = -60;
const laneOrigin = (lane) => ({ x: 96 + 64 * lane, z: 0 });
const COBBLESTONE = 'minecraft:cobblestone';
const STONE = 'minecraft:stone';
const AIR = 'minecraft:air';
const RELEASE =
  'docs/ROADMAP.md: month 5 small builds (a floor, a wall, a bridge, refusals before moving, and cancel or stop mid-build); experimental and supplemental, not a v0.1 release gate';
// The interrupted build: a row long enough that the player is still walking along it when the interrupt lands.
const ROW = 12;

const point = (o, dx, y, dz) => ({ x: o.x + dx, y, z: o.z + dz });
const center = (p) => ({ x: p.x + 0.5, y: p.y, z: p.z + 0.5 });
const xyz = ({ x, y, z }) => `${x} ${y} ${z}`;
const key = ({ x, y, z }) => `${x},${y},${z}`;
const forceload = (o, verb) => `forceload ${verb} ${o.x - 16} ${o.z - 16} ${o.x + 16} ${o.z + 16}`;
const killDrops = (o) => `kill @e[type=item,x=${o.x},y=${STAND},z=${o.z},distance=..32]`;
const resetPlayer = (bot) => [`clear ${bot}`, `effect clear ${bot}`];
const teleport = (bot, p) => `tp ${bot} ${p.x} ${p.y} ${p.z}`;
const NEIGHBOURS = [
  [0, -1, 0],
  [1, 0, 0],
  [-1, 0, 0],
  [0, 0, 1],
  [0, 0, -1],
  [0, 1, 0],
];

/** Offsets from a lane's origin for each layout, as [dx, dy, dz] with dy above the ground. */
const LAYOUTS = {
  // A 3 by 3 floor on the ground, two blocks east of the start.
  floor: () => {
    const cells = [];
    for (let dx = 2; dx <= 4; dx++) for (let dz = -1; dz <= 1; dz++) cells.push([dx, 0, dz]);
    return cells;
  },
  // Four wide along x and two high, two blocks south of the start: the top layer needs the bottom one first.
  wall: () => {
    const cells = [];
    for (let dy = 1; dy >= 0; dy--) for (let dx = 1; dx <= 4; dx++) cells.push([dx, dy, 2]);
    return cells;
  },
  // Three cells at head height running east from a two-high stone pillar, with nothing below them.
  bridge: () => [
    [5, 1, 2],
    [4, 1, 2],
    [3, 1, 2],
  ],
  // A cell on the ground and one floating three blocks above it, with nothing beside it.
  floating: () => [
    [2, 0, 0],
    [2, 3, 0],
  ],
  row: () => Array.from({ length: ROW }, (_, index) => [2 + index, 0, 2]),
};

/**
 * Open ground with the player at the lane's origin holding `held` cobblestone. `layout` names the cells; `solids` are
 * stone blocks the fixture sets (the bridge's pillar, an occupied cell), as [dx, dy, dz] offsets.
 */
function buildPlan({ bot, lane }, { layout, held, solids = [] }) {
  const o = laneOrigin(lane);
  const start = center(point(o, 0, STAND, 0));
  const cells = LAYOUTS[layout]().map(([dx, dy, dz]) => point(o, dx, STAND + dy, dz));
  const stone = solids.map(([dx, dy, dz]) => point(o, dx, STAND + dy, dz));
  const area = `${xyz(point(o, -4, STAND, -4))} ${xyz(point(o, 4 + ROW, STAND + 4, 4))}`;
  return {
    origin: o,
    points: { start, cells, stone },
    held: { [COBBLESTONE]: held },
    reads: [...cells, ...stone].flatMap((cell) => [
      `execute if block ${xyz(cell)} ${COBBLESTONE}`,
      `execute if block ${xyz(cell)} ${AIR}`,
      `execute if block ${xyz(cell)} ${STONE}`,
    ]),
    fixture: [forceload(o, 'add'), `fill ${area} air`, ...stone.map((cell) => `setblock ${xyz(cell)} ${STONE}`)],
    prepare: [...resetPlayer(bot), teleport(bot, start), `give ${bot} ${COBBLESTONE} ${held}`],
    cleanup: [...resetPlayer(bot), `fill ${area} air`, killDrops(o), forceload(o, 'remove')],
  };
}

/** What a cell holds by independent `execute if block` reads: cobblestone, air, stone, or something else. */
async function readCell(ctx, cell) {
  for (const name of [COBBLESTONE, AIR, STONE]) if (await ctx.server.testBlock(cell, name)) return name;
  return 'other';
}

/** Independent server reads: Inventory, Pos, and every cell and fixture block, each by its own command. */
async function readWorld(ctx, plan) {
  const world = { inventory: itemTotals(await ctx.server.inventory()), position: await ctx.server.position() };
  world.cells = {};
  for (const cell of [...plan.points.cells, ...plan.points.stone]) world.cells[key(cell)] = await readCell(ctx, cell);
  return world;
}
const holding = (world, cells, name) => cells.filter((cell) => world.cells[key(cell)] === name);

/** Runs one build on the scenario's bridge client, recording every job message change. */
async function build(ctx, cells, onProgress = () => {}) {
  const progress = [];
  const started = ctx.now();
  const outcome = await ctx.step(`bridge: build cobblestone into ${cells.length} cells`, async () => {
    try {
      const job = await ctx.bridge.execute(
        { type: 'build', block: COBBLESTONE, cells: cells.map(({ x, y, z }) => ({ x, y, z })) },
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

const baseline = (ctx, plan, before, occupied = []) => {
  const stoneCells = new Set([...plan.points.stone, ...occupied].map(key));
  ctx.check(
    'server starts with the held cobblestone, every cell empty and the fixture blocks in place',
    sameTotals(before.inventory, plan.held) &&
      Object.entries(before.cells).every(([at, name]) => name === (stoneCells.has(at) ? STONE : AIR)),
    { before, held: plan.held },
  );
};
const bridgeAgrees = (ctx, state, server) =>
  ctx.check('bridge inventory agrees with the server', sameTotals(bridgeItemTotals(state.inventory), server), {
    bridge: bridgeItemTotals(state.inventory),
    server,
  });
const sameCells = (a, b) =>
  Array.isArray(a) && a.length === b.length && a.every((cell, index) => key(cell) === key(b[index]));
/** Whether each cell, in order, rests on the ground or touches a fixture block or a cell placed before it. */
function supportedInOrder(placed, stone) {
  const solid = new Set(stone.map(key));
  return placed.every((cell, index) => {
    if (cell.y === STAND) return true;
    const earlier = new Set(placed.slice(0, index).map(key));
    return NEIGHBOURS.some(([dx, dy, dz]) => {
      const at = key({ x: cell.x + dx, y: cell.y + dy, z: cell.z + dz });
      return solid.has(at) || earlier.has(at);
    });
  });
}
const placedCounts = (progress) =>
  progress
    .map((entry) => /^Placed (\d+) of \d+ /.exec(entry.message || '')?.[1])
    .filter(Boolean)
    .map(Number);

async function runBuild(ctx, plan) {
  const { cells, stone, start } = plan.points;
  const before = await ctx.step('independent baseline (Inventory, every cell, Pos)', () => readWorld(ctx, plan));
  baseline(ctx, plan, before);
  const { outcome, progress } = await build(ctx, cells);
  const state = await ctx.bridge.observe();
  const after = await ctx.step('independent final state (Inventory, every cell, Pos)', () => readWorld(ctx, plan));
  ctx.note('final', { server: after, job: state.job });
  const expected = buildMessages.done(cells.length, COBBLESTONE);
  ctx.check(
    'job completed and reports every block placed',
    outcome.settled === 'completed' && state.job?.status === 'completed' && outcome.message === expected,
    { outcome, status: state.job?.status, expected },
  );
  const counts = placedCounts(progress);
  ctx.check(
    'the running job counted placed blocks up, never down',
    counts.every((n, index) => index === 0 || n >= counts[index - 1]),
    { counts },
  );
  const missing = cells.filter((cell) => after.cells[key(cell)] !== COBBLESTONE);
  ctx.check('the server shows cobblestone in every cell, each read on its own', missing.length === 0, {
    missing: missing.map((cell) => ({ ...cell, holds: after.cells[key(cell)] })),
  });
  const placed = state.job?.placed;
  ctx.check(
    "the job's placed cells are exactly the requested cells, each once",
    Array.isArray(placed) &&
      placed.length === cells.length &&
      new Set(placed.map(key)).size === cells.length &&
      cells.every((cell) => placed.some((other) => key(other) === key(cell))),
    { placed },
  );
  ctx.check(
    'each block was placed on the ground or against a fixture block or one placed before it',
    Array.isArray(placed) && supportedInOrder(placed, stone),
    { placed },
  );
  ctx.check(
    'the fixture blocks were never broken',
    stone.every((cell) => after.cells[key(cell)] === STONE),
    { stone: stone.map((cell) => ({ ...cell, holds: after.cells[key(cell)] })) },
  );
  ctx.check(
    'server inventory lost exactly one cobblestone per cell',
    sameTotals(after.inventory, { [COBBLESTONE]: plan.held[COBBLESTONE] - cells.length }),
    { server: after.inventory },
  );
  bridgeAgrees(ctx, state, after.inventory);
  ctx.check(
    'the player stayed near the build (server Pos within 8 blocks of the start)',
    distance(after.position, start) <= 8,
    {
      distance: distance(after.position, start),
    },
  );
}

async function runRefusal(ctx, plan, { message, occupied = [] }) {
  const { cells } = plan.points;
  const blocked = occupied.map(([dx, dy, dz]) => point(plan.origin, dx, STAND + dy, dz));
  const before = await ctx.step('independent baseline (Inventory, every cell, Pos)', () => readWorld(ctx, plan));
  baseline(ctx, plan, before, blocked);
  const { outcome } = await build(ctx, cells);
  const state = await ctx.bridge.observe();
  const after = await ctx.step('independent final state (Inventory, every cell, Pos)', () => readWorld(ctx, plan));
  ctx.note('final', { server: after, job: state.job });
  const expected = message(plan, blocked);
  ctx.check(
    'job failed with the expected sentence',
    outcome.settled === 'rejected' && state.job?.status === 'failed' && outcome.message === expected,
    { outcome, status: state.job?.status, expected },
  );
  ctx.check('the job lists no placed cells', Array.isArray(state.job?.placed) && state.job.placed.length === 0, {
    placed: state.job?.placed,
  });
  const changed = Object.keys(before.cells).filter((at) => after.cells[at] !== before.cells[at]);
  ctx.check('every cell holds what it held before, each read on its own', changed.length === 0, {
    changed: changed.map((at) => ({ at, before: before.cells[at], after: after.cells[at] })),
  });
  ctx.check('server inventory is unchanged', sameTotals(after.inventory, before.inventory), {
    before: before.inventory,
    after: after.inventory,
  });
  bridgeAgrees(ctx, state, after.inventory);
  const moved = distance(after.position, before.position);
  ctx.check('refused before moving: server Pos is unchanged', moved <= 0.1, { moved });
}

async function runInterrupt(ctx, plan, mode) {
  const { cells } = plan.points;
  // The plan's order for one row on the ground: west to east.
  const order = [...cells].sort((a, b) => a.x - b.x);
  const reason = mode === 'cancel' ? 'Cancelled by agent.' : 'Emergency stop requested.';
  const before = await ctx.step('independent baseline (Inventory, every cell, Pos)', () => readWorld(ctx, plan));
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
  const { outcome } = await build(ctx, cells, (job) => {
    if (interrupt || job.status !== 'running' || !(placedCounts([job])[0] >= 1)) return;
    interrupt = ctx
      .step(
        `${mode === 'cancel' ? 'bridge: /v1/cancel (lease cancel)' : 'cli: mc-agent stop (emergency stop from a second process)'} after the first block is placed`,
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
  const after = await ctx.step('independent state once the bridge settled (Inventory, every cell, Pos)', () =>
    readWorld(ctx, plan),
  );
  ctx.note('interrupt', { ...record, settledAfterMs, outcome });
  ctx.note('settled', { server: after, job: state.job, mode: state.mode });
  const built = holding(after, order, COBBLESTONE);
  const count = built.length;
  ctx.check(
    'interrupt issued while the build was running, after the first block was placed',
    record?.requestedAt !== undefined,
    { jobBefore: record?.jobBefore ?? null, error: record?.error },
  );
  ctx.check('job cancelled, not failed or completed', state.job?.status === 'cancelled', { job: state.job });
  ctx.check(
    'bridge settled (no job running or stopping) within 5 s',
    !state.stopping && settledAfterMs !== null && settledAfterMs <= 5000,
    { settledAfterMs },
  );
  ctx.check('some but not all blocks were placed', count >= 1 && count < order.length, { count });
  ctx.check(
    'the server shows cobblestone in the first cells of the order and air in every other cell, each read on its own',
    sameCells(built, order.slice(0, count)) && holding(after, order, AIR).length === order.length - count,
    { cells: order.map((cell) => ({ ...cell, holds: after.cells[key(cell)] })) },
  );
  const expected = `${reason} ${buildMessages.interrupted({ placed: count, count: order.length, block: COBBLESTONE, remaining: order.slice(count) })}`;
  ctx.check(
    'the job message is the reason followed by the placed count the server shows and the cells left',
    state.job?.message === expected,
    { message: state.job?.message, expected },
  );
  ctx.check("the job's placed cells are the ones the server shows, in order", sameCells(state.job?.placed, built), {
    placed: state.job?.placed,
    server: built,
  });
  ctx.check(
    'server inventory lost exactly one cobblestone per placed block',
    sameTotals(after.inventory, { [COBBLESTONE]: plan.held[COBBLESTONE] - count }),
    { server: after.inventory, count },
  );
  if (mode === 'stop')
    ctx.check('emergency stop returned control (mode manual)', state.mode === 'manual', { mode: state.mode });
  const later = await ctx.step('independent reads 3 s after the bridge settled', async () => {
    await ctx.sleep(3000);
    return readWorld(ctx, plan);
  });
  const final = await ctx.bridge.observe();
  ctx.note('later', { server: later, job: final.job, mode: final.mode });
  ctx.check(
    'nothing more was placed or broken after the interrupt',
    Object.keys(after.cells).every((at) => later.cells[at] === after.cells[at]) &&
      sameTotals(later.inventory, after.inventory),
    { after: after.cells, later: later.cells },
  );
  ctx.check(
    'the job did not change or restart',
    final.job?.status === 'cancelled' && final.job?.message === state.job?.message && !final.stopping,
    { job: final.job },
  );
  bridgeAgrees(ctx, final, later.inventory);
}

const describe = (layout) =>
  ({
    floor: 'a 3x3 floor on the ground two blocks east of the start',
    wall: 'a wall four wide and two high two blocks south of the start',
    bridge: 'three cells at head height running east from a two-high stone pillar, with nothing below them',
    floating: 'one cell on the ground and one floating three blocks above it',
    row: `a row of ${ROW} cells on the ground two blocks south of the start`,
  })[layout];
const refusal = ({ id, lane, title, layout, held, occupied = [], message, expect }) => ({
  id,
  lane,
  title,
  release: [RELEASE],
  plan: (input) => buildPlan(input, { layout, held, solids: occupied }),
  run: (ctx, plan) => runRefusal(ctx, plan, { message, occupied }),
  actions: [`bridge: build cobblestone into ${describe(layout)}, holding ${held} cobblestone`],
  expect,
});
const interrupted = (id, lane, mode, title) => ({
  id,
  lane,
  title,
  release: [RELEASE],
  plan: (input) => buildPlan(input, { layout: 'row', held: ROW }),
  run: (ctx, plan) => runInterrupt(ctx, plan, mode),
  actions: [
    `bridge: build cobblestone into ${describe('row')}, holding ${ROW} cobblestone`,
    `when the job first reports "Placed K of ${ROW} cobblestone.": ${mode === 'cancel' ? 'bridge: /v1/cancel' : 'cli: mc-agent stop from a second process'}`,
    'read every cell and the Inventory when the bridge settles and 3 s later',
  ],
  expect: [
    `job cancelled with "${mode === 'cancel' ? 'Cancelled by agent.' : 'Emergency stop requested.'} Placed K of ${ROW} cobblestone. N cells left: ..."; the bridge settles within 5 s${mode === 'stop' ? ' and mode is manual' : ''}`,
    "K is the cobblestone the server shows: the first K cells of the row hold it, every other cell is air, the job's placed cells match, and the inventory lost K",
    'nothing more is placed or broken 3 s later and the job does not restart',
  ],
});
const built = (id, lane, layout, title, held, solids, expect) => ({
  id,
  lane,
  title,
  release: [RELEASE],
  plan: (input) => buildPlan(input, { layout, held, solids }),
  run: runBuild,
  actions: [`bridge: build cobblestone into ${describe(layout)}, holding ${held} cobblestone`],
  expect,
});

/**
 * The build scenarios, spread into the scenario table. Lanes 130–137. They are `experimental`: a suite runs them only
 * with `--experimental`, so the release candidate suites and their reviews leave them out.
 */
export const buildScenarios = [
  built(
    'build-floor',
    130,
    'floor',
    'Build a 3x3 cobblestone floor on solid ground',
    12,
    [],
    [
      'job completes with "Placed 9 cobblestone."; the server shows cobblestone in each of the nine cells',
      "the job's placed cells are the nine cells; the server inventory holds the 3 cobblestone left over",
    ],
  ),
  built(
    'build-wall',
    131,
    'wall',
    'Build a wall four wide and two high: the top layer after the bottom',
    8,
    [],
    [
      'job completes with "Placed 8 cobblestone."; the server shows cobblestone in each of the eight cells',
      "the job's placed cells put every top cell after the cell below it; the server inventory holds no cobblestone",
    ],
  ),
  built(
    'build-bridge',
    132,
    'bridge',
    'Build a bridge out from a pillar: cells with nothing below, each placed against the one before',
    3,
    [
      [2, 0, 2],
      [2, 1, 2],
    ],
    [
      'job completes with "Placed 3 cobblestone."; the server shows cobblestone in each of the three cells',
      "the job's placed cells run east from the pillar, each against the pillar or the cell before; the pillar still stands",
    ],
  ),
  refusal({
    id: 'build-occupied',
    lane: 133,
    title: 'A build with a cell already holding a block is refused and the world is unchanged',
    layout: 'floor',
    held: 9,
    occupied: [[3, 0, 0]],
    message: (_plan, [cell]) => buildMessages.occupied(cell, STONE),
    expect: [
      'job fails with "The cell at X Y Z holds stone; a build fills only empty cells." before moving',
      'the other eight cells are still air and the stone is still there; server inventory and Pos are unchanged',
    ],
  }),
  refusal({
    id: 'build-missing-blocks',
    lane: 134,
    title: 'A build with too few blocks held is refused before moving',
    layout: 'floor',
    held: 5,
    message: () => buildMessages.missing(9, COBBLESTONE, 5),
    expect: [
      'job fails with "Building needs 9 cobblestone; 5 held."',
      'every cell is still air; server inventory and Pos are unchanged',
    ],
  }),
  refusal({
    id: 'build-unsupported',
    lane: 135,
    title: 'A build with a floating cell is refused, and its supported cell is not placed either',
    layout: 'floating',
    held: 2,
    message: (plan) => buildMessages.unsupported(plan.points.cells[1]),
    expect: [
      'job fails with "Nothing to place the block at X Y Z against." naming the floating cell',
      'both cells are still air; server inventory and Pos are unchanged',
    ],
  }),
  interrupted('build-cancel', 136, 'cancel', 'Lease cancel after the first blocks: the rest of the cells stay empty'),
  interrupted(
    'build-stop',
    137,
    'stop',
    'Emergency stop from a second CLI process after the first blocks: the rest of the cells stay empty',
  ),
].map((scenario) => ({ ...scenario, experimental: true }));
