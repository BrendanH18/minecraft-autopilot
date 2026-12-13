import test from 'node:test';
import assert from 'node:assert/strict';
import { runAgent, decisionJsonSchema, parseAllowedActions, plannerActions } from '../src/agent.js';
import { createObjective, MAX_BUILD_CRITERION, parseBuildCriterion } from '../src/objective.js';
import { normalizeAction } from '../src/protocol.js';

const reply = (decision) =>
  new Response(JSON.stringify({ message: { content: JSON.stringify(decision) } }), { status: 200 });
const player = { uuid: 'test', dimension: 'minecraft:overworld', health: 20, position: { x: 0, y: 64, z: 0 } };
const key = ({ x, y, z }) => `${x},${y},${z}`;
const floor = { type: 'build', block: 'cobblestone', shape: 'floor', x: 2, y: 64, z: 0, width: 2, depth: 2 };
const FLOOR_CELLS = [
  { x: 2, y: 64, z: 0 },
  { x: 2, y: 64, z: 1 },
  { x: 3, y: 64, z: 0 },
  { x: 3, y: 64, z: 1 },
];

/**
 * A backend with a block map. A build fills its cells and reports them as placed; `claim` makes it report cells it never
 * filled, and `failAfter` stops it part-way with the cells it did fill on the error, as the bridge adapter throws.
 */
function buildAdapter({ claim = false, failAfter, world = new Map() } = {}) {
  return {
    claim,
    failAfter,
    state: {
      connected: true,
      mode: 'manual',
      backend: 'mineflayer',
      player,
      inventory: [{ name: 'minecraft:cobblestone', count: 64 }],
      containers: [],
    },
    world,
    actions: [],
    releases: 0,
    async observe() {
      return structuredClone(this.state);
    },
    async acquire() {
      this.state.mode = 'agent';
    },
    async release() {
      this.releases++;
      this.state.mode = 'manual';
    },
    async execute(action) {
      const parsed = normalizeAction(action);
      this.actions.push(parsed);
      if (parsed.type === 'inspect_blocks')
        return {
          status: 'completed',
          message: `Inspected ${parsed.cells.length} cells.`,
          blocks: parsed.cells.map((cell) => ({ ...cell, name: this.world.get(key(cell)) ?? 'minecraft:air' })),
        };
      if (parsed.type !== 'build') return { status: 'completed', message: `${parsed.type} completed.` };
      const placed = parsed.cells.slice(0, this.failAfter ?? parsed.cells.length);
      if (!this.claim) for (const cell of placed) this.world.set(key(cell), parsed.block);
      if (this.failAfter !== undefined)
        throw Object.assign(new Error(`Could not reach the cell. Placed ${placed.length} of ${parsed.cells.length}.`), {
          status: 'failed',
          placed,
        });
      return { status: 'completed', message: `Placed ${placed.length}.`, placed };
    },
  };
}
const inspections = (adapter) => adapter.actions.filter((action) => action.type === 'inspect_blocks');

test('build is a planner action in the shape form, with the block alias repair and a flat schema', async () => {
  assert.ok(decisionJsonSchema.properties.type.enum.includes('build'));
  assert.ok(plannerActions.includes('build'));
  assert.deepEqual(parseAllowedActions('build'), ['build']);
  for (const field of ['shape', 'width', 'depth', 'height', 'axis']) assert.ok(decisionJsonSchema.properties[field]);
  assert.deepEqual(decisionJsonSchema.properties.shape.enum, ['floor', 'wall', 'pillar', 'box']);
  // The flat schema stays a single object, which Ollama's structured output can enforce.
  assert.equal(decisionJsonSchema.type, 'object');
  assert.equal(decisionJsonSchema.additionalProperties, false);
  const adapter = buildAdapter();
  const decisions = [
    { type: 'build', item: 'cobblestone', shape: 'wall', x: 1, y: 64, z: 2, width: 2, height: 2, axis: 'z', count: 4 },
    { type: 'done', reason: 'Done.' },
  ];
  const histories = [];
  const result = await runAgent(adapter, 'Build a wall', {
    model: 'test',
    log() {},
    fetchImpl: async (_url, request) => {
      histories.push(JSON.parse(JSON.parse(request.body).messages[1].content).history);
      return reply(decisions.shift());
    },
  });
  assert.equal(result.status, 'model_finished');
  assert.deepEqual(adapter.actions, [
    {
      type: 'build',
      block: 'minecraft:cobblestone',
      cells: [
        { x: 1, y: 64, z: 2 },
        { x: 1, y: 64, z: 3 },
        { x: 1, y: 65, z: 2 },
        { x: 1, y: 65, z: 3 },
      ],
    },
  ]);
  assert.deepEqual(result.actionCounts, { build: 1 });
  // The model sees how many cells were placed, not the list.
  assert.equal(histories[1][0].result.placed, 4);
});

test('build decisions outside the allowlist, the cell limit, or the shape form are invalid and never executed', async () => {
  for (const decision of [
    { ...floor, block: 'sand' },
    { ...floor, block: 'chest' },
    { ...floor, width: 9, depth: 8 },
    { ...floor, depth: undefined },
    { ...floor, shape: 'dome' },
    { ...floor, x: 2.5 },
    { type: 'build', block: 'cobblestone', cells: FLOOR_CELLS },
    { type: 'build', block: 'cobblestone', shape: 'wall', x: 0, y: 64, z: 0, width: 2, height: 2, axis: 'y' },
  ]) {
    const adapter = buildAdapter();
    await assert.rejects(
      runAgent(adapter, 'Build', { model: 'test', log() {}, fetchImpl: async () => reply(decision) }),
      /invalid action/,
      JSON.stringify(decision),
    );
    assert.deepEqual(adapter.actions, []);
    assert.equal(adapter.releases, 1);
  }
});

test('the system prompt lists build, its blocks, shapes and rules, and the build criterion', async () => {
  const result = await runAgent(buildAdapter(), 'Build a floor', {
    model: 'test',
    dryRun: true,
    showPrompt: true,
    criteria: { build: { block: 'cobblestone', count: 4 } },
  });
  const prompt = result.systemPrompt;
  assert.match(prompt, /smelt\(item,count\), build\(block,shape,x,y,z,width,depth,height,axis\), wait\(seconds\)/);
  const line = prompt.split('\n').find((text) => text.startsWith('build places'));
  assert.equal(
    line,
    'build places held blocks of one type (cobblestone, cobbled_deepslate, stone, smooth_stone, stone_bricks, dirt, glass, oak_planks, birch_planks, spruce_planks, jungle_planks, acacia_planks, dark_oak_planks, cherry_planks, mangrove_planks, bamboo_planks, crimson_planks, warped_planks, oak_log, birch_log, spruce_log, jungle_log, acacia_log, dark_oak_log, cherry_log, mangrove_log) into empty cells and never breaks a block. x,y,z is the lowest corner; the shape grows toward +x, +y and +z: floor(width,depth), wall(width,height, axis x or z), pillar(height), or box(width,depth,height: four walls, no floor or roof). At most 64 cells, all within 16 blocks, each resting on or beside a solid block or another cell of the build; one held block per cell.',
  );
  assert.match(
    prompt,
    /A build criterion counts only cells this task's builds placed, read again when you answer done\./,
  );
  assert.deepEqual(result.criteria.build, { block: 'minecraft:cobblestone', count: 4 });
  assert.deepEqual(result.progress.checks.build, {
    block: 'minecraft:cobblestone',
    placed: 0,
    holding: null,
    required: 4,
    evidence: 'reported',
    met: false,
  });
});

test('a false build claim is rejected: the final check reads the cells the job reported', async () => {
  const adapter = buildAdapter({ claim: true });
  const decisions = [floor, ...Array.from({ length: 3 }, () => ({ type: 'done', reason: 'The floor is built.' }))];
  const inputs = [];
  const result = await runAgent(adapter, 'Build a floor', {
    model: 'test',
    log() {},
    criteria: { build: { block: 'cobblestone', count: 4 } },
    fetchImpl: async (_url, request) => {
      inputs.push(JSON.parse(JSON.parse(request.body).messages[1].content));
      return reply(decisions.shift());
    },
  });
  assert.equal(result.status, 'criteria_unmet');
  assert.equal(result.verification.met, false);
  assert.deepEqual(result.verification.checks.build, {
    block: 'minecraft:cobblestone',
    placed: 4,
    holding: 0,
    required: 4,
    evidence: 'inspected',
    met: false,
  });
  // Between actions the progress shows what the job reported; only the read at done decides.
  assert.equal(inputs[1].progress.checks.build.evidence, 'reported');
  assert.equal(inputs[1].progress.checks.build.met, true);
  assert.match(inputs[2].history.at(-1).rejected, /^Explicit criteria are not met\./);
  // Each done read exactly the reported cells again.
  assert.equal(inspections(adapter).length, 3);
  for (const inspection of inspections(adapter)) assert.deepEqual(inspection.cells, FLOOR_CELLS);
});

test('a partial build counts only the cells it placed, and a matching block that was already there does not count', async () => {
  // Cobblestone already stands at 9 64 9; the task never placed it.
  const world = new Map([['9,64,9', 'minecraft:cobblestone']]);
  const adapter = buildAdapter({ world, failAfter: 2 });
  const decisions = [floor, ...Array.from({ length: 3 }, () => ({ type: 'done', reason: 'Built four.' }))];
  const result = await runAgent(adapter, 'Build a floor', {
    model: 'test',
    log() {},
    criteria: { build: { block: 'cobblestone', count: 3 } },
    fetchImpl: async () => reply(decisions.shift()),
  });
  assert.equal(result.status, 'criteria_unmet');
  assert.deepEqual(result.verification.checks.build, {
    block: 'minecraft:cobblestone',
    placed: 2,
    holding: 2,
    required: 3,
    evidence: 'inspected',
    met: false,
  });
  assert.deepEqual(inspections(adapter).at(-1).cells, FLOOR_CELLS.slice(0, 2));

  // The same failed build followed by a build of the two cells left is met with four.
  const second = buildAdapter({ failAfter: 2 });
  const plan = [
    floor,
    { type: 'build', block: 'cobblestone', shape: 'floor', x: 3, y: 64, z: 0, width: 1, depth: 2 },
    { type: 'done', reason: 'Built.' },
  ];
  const met = await runAgent(second, 'Build a floor', {
    model: 'test',
    log() {},
    criteria: { build: { block: 'cobblestone', count: 4 } },
    fetchImpl: async () => {
      if (plan.length === 2) second.failAfter = undefined;
      return reply(plan.shift());
    },
  });
  assert.equal(met.status, 'criteria_met');
  assert.deepEqual(met.actionCounts, { build: 2 });
  assert.deepEqual(met.verification.checks.build, {
    block: 'minecraft:cobblestone',
    placed: 4,
    holding: 4,
    required: 4,
    evidence: 'inspected',
    met: true,
  });
});

test('blocks removed after they were placed leave the build criterion unmet', async () => {
  const adapter = buildAdapter();
  const decisions = [floor, ...Array.from({ length: 3 }, () => ({ type: 'done', reason: 'Built.' }))];
  let request = 0;
  const result = await runAgent(adapter, 'Build a floor', {
    model: 'test',
    log() {},
    criteria: { build: { block: 'cobblestone', count: 4 } },
    fetchImpl: async () => {
      // Someone mines one block and replaces another with dirt while the model thinks.
      if (request++ === 1) {
        adapter.world.delete('2,64,0');
        adapter.world.set('3,64,1', 'minecraft:dirt');
      }
      return reply(decisions.shift());
    },
  });
  assert.equal(result.status, 'criteria_unmet');
  assert.equal(result.steps, 4);
  assert.equal(result.verification.checks.build.placed, 4);
  assert.equal(result.verification.checks.build.holding, 2);
});

test('a build criterion is met from the read, and a failed read leaves it unmet with the reason', async () => {
  const adapter = buildAdapter();
  const decisions = [floor, { type: 'done', reason: 'Built.' }];
  const met = await runAgent(adapter, 'Build a floor', {
    model: 'test',
    log() {},
    criteria: { build: { block: 'cobblestone', count: 4 } },
    fetchImpl: async () => reply(decisions.shift()),
  });
  assert.equal(met.status, 'criteria_met');
  assert.equal(met.verification.checks.build.holding, 4);
  assert.deepEqual(met.actionCounts, { build: 1 });

  const broken = buildAdapter();
  const execute = broken.execute.bind(broken);
  broken.execute = async (action, options) => {
    if (action.type === 'inspect_blocks') throw new Error('The cell at 2 64 0 is not loaded.');
    return execute(action, options);
  };
  const again = [floor, ...Array.from({ length: 3 }, () => ({ type: 'done', reason: 'Built.' }))];
  const inputs = [];
  const unmet = await runAgent(broken, 'Build a floor', {
    model: 'test',
    log() {},
    criteria: { build: { block: 'cobblestone', count: 4 } },
    fetchImpl: async (_url, request) => {
      inputs.push(JSON.parse(JSON.parse(request.body).messages[1].content));
      return reply(again.shift());
    },
  });
  assert.equal(unmet.status, 'criteria_unmet');
  assert.deepEqual(unmet.verification.checks.build, {
    block: 'minecraft:cobblestone',
    placed: 4,
    holding: null,
    required: 4,
    evidence: 'reported',
    met: false,
    error: 'The cell at 2 64 0 is not loaded.',
  });
  assert.equal(inputs[2].history.at(-1).rejected, 'Build verification failed: The cell at 2 64 0 is not loaded.');
});

test('build criteria parse buildable blocks with a count from 1 to 2304', () => {
  assert.equal(MAX_BUILD_CRITERION, 2304);
  assert.deepEqual(parseBuildCriterion('cobblestone:16'), { block: 'minecraft:cobblestone', count: 16 });
  assert.deepEqual(parseBuildCriterion('minecraft:oak_planks:2304'), { block: 'minecraft:oak_planks', count: 2304 });
  const listed =
    /^Use a buildable block and a count from 1 to 2304, for example cobblestone:16\. Buildable: cobblestone, .*mangrove_log\.$/;
  for (const value of ['sand:1', 'chest:1', 'cobblestone', 'cobblestone:0', 'cobblestone:2305', 'Dirt:1', ':4'])
    assert.throws(() => parseBuildCriterion(value), { message: listed }, value);
});

test('the build check counts only cells this task placed with the block, re-read, for the same player', () => {
  const state = (extra) => ({ connected: true, player, inventory: [], ...extra });
  const objective = createObjective({ build: { block: 'cobblestone', count: 3 } }, state());
  assert.deepEqual(objective.description.build, { block: 'minecraft:cobblestone', count: 3 });
  const build = (block, cells) => normalizeAction({ type: 'build', block, cells });
  // Another block, cells outside the action, malformed cells, and repeats are ignored.
  objective.trackBuild(build('dirt', FLOOR_CELLS), FLOOR_CELLS);
  objective.trackBuild(build('cobblestone', FLOOR_CELLS.slice(0, 2)), [
    ...FLOOR_CELLS.slice(0, 2),
    { x: 9, y: 64, z: 9 },
    { x: 'a' },
    FLOOR_CELLS[0],
  ]);
  objective.trackBuild(build('cobblestone', FLOOR_CELLS.slice(2)), undefined);
  objective.trackBuild({ type: 'collect', block: 'minecraft:cobblestone', count: 1 }, FLOOR_CELLS);
  assert.deepEqual(objective.buildTargets(), FLOOR_CELLS.slice(0, 2));
  assert.deepEqual(objective.check(state()).checks.build, {
    block: 'minecraft:cobblestone',
    placed: 2,
    holding: null,
    required: 3,
    evidence: 'reported',
    met: false,
  });
  objective.trackBuild(build('cobblestone', FLOOR_CELLS.slice(2)), FLOOR_CELLS.slice(2, 3));
  const read = (names) => FLOOR_CELLS.map((cell, index) => ({ ...cell, name: names[index] }));
  const cobble = 'minecraft:cobblestone';
  assert.equal(objective.check(state(), { blocks: read([cobble, cobble, cobble, null]) }).met, true);
  // A cell that now holds something else, is not loaded, or is missing from the read does not count.
  const partial = objective.check(state(), { blocks: read([cobble, 'minecraft:air', null, cobble]).slice(0, 2) });
  assert.equal(partial.checks.build.holding, 1);
  assert.equal(partial.met, false);
  // Another dimension's cells are not these.
  const elsewhere = state({ player: { ...player, dimension: 'minecraft:the_nether' } });
  assert.deepEqual(objective.check(elsewhere, { blocks: read([cobble, cobble, cobble, cobble]) }).checks.build, {
    block: 'minecraft:cobblestone',
    placed: 3,
    holding: null,
    required: 3,
    evidence: 'inspected',
    met: false,
  });
  assert.throws(() => objective.check(state(), { blocks: [{ x: 1 }] }));
  assert.throws(() => createObjective({ build: { block: 'sand', count: 1 } }, state()), /buildable block/);
  assert.throws(() => createObjective({ build: { block: 'cobblestone', count: 2305 } }, state()));
});
