import { setTimeout as delay } from 'node:timers/promises';
import { bridgeItemTotals, distance, itemTotals, sameTotals } from './nbt-parse.js';
import { laneOrigin, LOG, STAND, watchBridge } from './scenarios.js';

const QUOTA = 8;
const HOME_RADIUS = 2;
const MINUTES = 10;
const GOAL = 'Collect eight oak logs from the nearby patch, return to the saved home, and finish.';

function collectionPlan({ bot, lane }) {
  const { x, z } = laneOrigin(lane);
  const start = { x: x + 0.5, y: STAND, z: z + 0.5 };
  // The patch is out of reach from home, so the player must leave and come back.
  const marker = { x: x + 8, y: STAND, z: z - 1, name: LOG };
  const patch = `${x + 8} ${STAND} ${z - 1} ${x + 10} ${STAND + 1} ${z + 1}`;
  const loaded = `${x - 16} ${z - 16} ${x + 16} ${z + 16}`;
  const reset = [`clear ${bot}`, `effect clear ${bot}`];
  return {
    points: { start },
    marker,
    fixture: [`forceload add ${loaded}`, `fill ${patch} ${LOG}`],
    prepare: [...reset, `tp ${bot} ${start.x} ${start.y} ${start.z}`, `give ${bot} minecraft:iron_axe 1`],
    cleanup: [
      ...reset,
      `fill ${patch} air`,
      `kill @e[type=item,x=${x},y=${STAND},z=${z},distance=..32]`,
      `forceload remove ${loaded}`,
    ],
  };
}

const STORE_GOAL = 'Collect eight additional oak logs, deposit eight in the nearby chest and return home.';
const ALLOWED = 'collect,deposit,home';

async function runModelCli(ctx, variant) {
  const { model, ollama, modelTimeout, noThinking } = ctx.options;
  const cli = ctx.cli.start([
    '--json',
    'agent',
    variant ? STORE_GOAL : GOAL,
    '--model',
    model,
    '--ollama',
    ollama,
    '--model-timeout',
    String(modelTimeout),
    '--minutes',
    String(MINUTES),
    '--verify-collect',
    `oak_log:${QUOTA}`,
    '--verify-home',
    ...(variant ? ['--steps', '20', '--allow-actions', ALLOWED, '--verify-deposit', 'oak_log:8'] : []),
    ...(variant === 'blocked' ? ['--max-failures', '1'] : []),
    ...(noThinking ? ['--no-thinking'] : []),
  ]);
  const timer = new AbortController();
  try {
    const { code, signal, stdout, stderr } = await Promise.race([
      cli.exited,
      delay(MINUTES * 60_000 + 10_000, null, { signal: AbortSignal.any([ctx.signal, timer.signal]) }).then(() => {
        throw new Error('The model CLI did not exit after its task deadline.');
      }),
    ]);
    if (variant === 'blocked' && code === 1 && /failed action|failed|consecutive|blocked/i.test(stderr)) {
      ctx.note('blockedCli', { code, stderr: stderr.slice(-1000) });
      return { status: 'failed', code };
    }
    if (code !== 0) {
      ctx.note('modelCliOutput', { code, signal, stdout: stdout.slice(-1500), stderr: stderr.slice(-1500) });
      throw new Error(`The model CLI exited with ${signal ?? code}: ${(stderr.trim() || stdout.trim()).slice(-500)}`);
    }
    const result = JSON.parse(stdout);
    ctx.note('modelUsage', result.model);
    return result;
  } finally {
    timer.abort();
    await cli.stop();
  }
}

async function saveHome(ctx) {
  const home = await ctx.step('save home with mc-agent set-home', async () => {
    const { code, stdout, stderr } = await ctx.cli.run(['--json', 'set-home']);
    if (code !== 0) throw new Error(`mc-agent set-home failed: ${stderr.trim() || stdout.trim()}`);
    const job = JSON.parse(stdout);
    if (job.status !== 'completed') throw new Error(`mc-agent set-home did not complete: ${job.message}`);
    const { x, y, z } = await ctx.server.position();
    // Fabric saves the player's block position as home.
    return { x: Math.floor(x), y: Math.floor(y), z: Math.floor(z) };
  });
  return home;
}

async function runCollection(ctx) {
  const home = await saveHome(ctx);
  const before = itemTotals(await ctx.server.inventory());
  ctx.note('initial', { home, inventory: before });

  const result = await ctx.step('run mc-agent agent with real Ollama and collection and home criteria', () =>
    runModelCli(ctx),
  );
  const { state, timedOut } = await watchBridge(ctx, {
    timeoutMs: 5000,
    until: (state) => state.connected && state.mode === 'manual' && !state.stopping && state.job?.status !== 'running',
  }).done;
  const inventory = itemTotals(await ctx.server.inventory());
  const position = await ctx.server.position();
  const bridgeInventory = bridgeItemTotals(state.inventory);
  const logsCollected = (inventory[LOG] ?? 0) - (before[LOG] ?? 0);
  const homeDistance = distance(position, home);
  ctx.note('final', { inventory, position, homeDistance, mode: state.mode, stopping: state.stopping, job: state.job });
  ctx.check(
    'real model drove collection and the CLI verified both criteria',
    result.status === 'criteria_met' &&
      result.verification?.checks?.inventory?.met === true &&
      result.verification?.checks?.home?.met === true &&
      result.actionCounts?.collect > 0 &&
      result.model?.requests > 0,
    { status: result.status, verification: result.verification, actions: result.actionCounts, model: result.model },
  );
  ctx.check(
    'server inventory gained eight or more oak logs and agrees with the bridge',
    logsCollected >= QUOTA && sameTotals(inventory, bridgeInventory),
    { logsCollected, inventory, bridgeInventory },
  );
  ctx.check('server position is within two blocks of the saved home', homeDistance <= HOME_RADIUS, {
    position,
    home,
    homeDistance,
  });
  ctx.check('control returned to manual after the CLI exited', !timedOut, {
    connected: state.connected,
    mode: state.mode,
    stopping: state.stopping,
    job: state.job,
  });
}

export const fabricModelScenario = {
  id: 'fabric-collect-model',
  lane: 80,
  backends: ['fabric'],
  requiresModel: true,
  title: 'Real local model via the Fabric CLI: collect eight oak logs and return home',
  release: ['RELEASE.md: fabric-local-model (local model with explicit collection and home criteria)'],
  plan: collectionPlan,
  run: runCollection,
  actions: [
    'mc-agent --json set-home',
    `mc-agent --json agent "${GOAL}" --model <model> --verify-collect oak_log:${QUOTA} --verify-home`,
  ],
  expect: [
    'Ollama requests and a collection action are recorded, and the CLI reports both criteria met',
    'server inventory gains at least eight oak logs, agrees with the bridge, and server Pos returns within two blocks of home',
    'the CLI exits and the bridge is in manual mode with no running or stopping job',
  ],
};

function storePlan(input, variant) {
  const plan = collectionPlan(input);
  const { x, z } = laneOrigin(input.lane);
  const chest = { x: x + 2, y: STAND, z };
  const at = `${chest.x} ${STAND} ${z}`;
  const above = `${chest.x} ${STAND + 1} ${z}`;
  plan.points.chest = chest;
  plan.fixture.push(`setblock ${at} minecraft:chest[facing=west]{Items:[{Slot:0b,id:"${LOG}",count:3}]}`);
  if (variant === 'blocked') plan.fixture.push(`setblock ${above} minecraft:stone`);
  plan.prepare.push(`give ${input.bot} ${LOG} 4`);
  plan.cleanup.unshift(`setblock ${above} air`, `setblock ${at} air`);
  plan.reads = [`data get block ${at} Items`];
  return { ...plan, variant };
}

async function takeOverDuringInference(ctx) {
  let requests = 0,
    answer = false;
  try {
    const result = await ctx.agent({
      goal: STORE_GOAL,
      criteria: { collect: { block: LOG, count: QUOTA }, deposit: { item: LOG, count: QUOTA }, returnHome: true },
      model: ctx.options.model,
      allowActions: ALLOWED,
      fetchImpl: async (url, init) => {
        if (++requests !== 1) throw new Error('The agent sent another request after F8.');
        // Exercise a real, late model reply even when the consumer has already cancelled.
        const pending = fetch(url, {
          ...init,
          signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(ctx.options.modelTimeout * 1000)]),
        });
        pending.catch(() => {});
        await ctx.sleep(200);
        const state = await ctx.bridge.observe();
        ctx.check('control was held during inference', state.mode === 'agent' && state.job?.type === 'set_home');
        await ctx.keys.press('f8');
        const manual = await watchBridge(ctx, { timeoutMs: 3000, until: (s) => s.mode === 'manual' }).done;
        ctx.check('F8 took back control before delivering the reply', !manual.timedOut);
        const response = await pending;
        const data = await response.json();
        answer = response.ok && typeof data?.message?.content === 'string' && data.message.content.length > 0;
        return Response.json(data, { status: response.status });
      },
    });
    ctx.note('unexpectedAgentResult', result);
  } catch (error) {
    ctx.note('inferenceStop', error.message);
  }
  await ctx.sleep(2000);
  ctx.check('one real model answer arrived after the takeover', requests === 1 && answer, { requests, answer });
}

async function runStore(ctx, { variant, points: { chest }, marker }) {
  const home = await saveHome(ctx);
  const before = itemTotals(await ctx.server.inventory());
  const original = itemTotals(await ctx.server.items(chest));
  ctx.note('initial', { before, original, home });
  const result = await ctx.step('request eight additional logs, store eight and return home', () =>
    variant === 'f8' ? takeOverDuringInference(ctx) : runModelCli(ctx, variant),
  );
  const { state, timedOut } = await watchBridge(ctx, {
    timeoutMs: 5000,
    until: (s) => s.connected && s.mode === 'manual' && !s.stopping && s.job?.status !== 'running',
  }).done;
  const inventory = itemTotals(await ctx.server.inventory());
  const contents = itemTotals(await ctx.server.items(chest));
  const position = await ctx.server.position();
  const gain = (inventory[LOG] ?? 0) - (before[LOG] ?? 0);
  const stored = (contents[LOG] ?? 0) - (original[LOG] ?? 0);
  ctx.note('final', { inventory, contents, position, gain, stored, mode: state.mode, job: state.job });
  ctx.check(
    'the player has control and the server confirms inventory',
    !timedOut && sameTotals(inventory, bridgeItemTotals(state.inventory)),
  );
  if (variant === 'f8') {
    ctx.check(
      'no movement, inventory change or action after F8',
      state.job?.type === 'set_home' &&
        distance(position, home) <= HOME_RADIUS &&
        sameTotals(inventory, before) &&
        sameTotals(contents, original) &&
        (await ctx.server.testBlock(marker, LOG)),
    );
  } else if (variant === 'blocked') {
    ctx.check(
      'a blocked chest cannot yield success or move existing logs',
      result.status === 'failed' &&
        state.job?.type === 'deposit' &&
        state.job.status === 'failed' &&
        gain >= QUOTA &&
        sameTotals(contents, original),
    );
  } else {
    const checks = result.verification?.checks;
    ctx.check(
      'real decisions and fresh verification of all three criteria',
      result.model?.requests > 0 &&
        result.actionCounts?.collect > 0 &&
        result.actionCounts?.deposit > 0 &&
        result.status === 'criteria_met' &&
        checks?.inventory?.met &&
        checks?.home?.met &&
        checks?.deposit?.met &&
        checks.deposit.evidence === 'refreshed',
    );
    ctx.check(
      'server confirms eight new logs, eight stored, original stock intact and player home',
      gain >= 0 && gain + stored >= QUOTA && stored === QUOTA && distance(position, home) <= HOME_RADIUS,
    );
  }
}

export const storeModelScenarios = ['store', 'blocked', 'f8'].map((variant, i) => ({
  id: `fabric-store-model${i ? `-${variant}` : ''}`,
  lane: 165 + i,
  title: [
    'Real local model gathers, stores and returns home',
    'Real local model meets a blocked chest',
    'F8 while the local model is thinking',
  ][i],
  backends: ['fabric'],
  experimental: true,
  requiresModel: true,
  keyboard: variant === 'f8',
  release: ['Supplemental Fabric planner trial. No v0.1 release gate.'],
  plan: (input) => storePlan(input, variant),
  run: runStore,
  actions: [
    'mc-agent set-home',
    `agent "${STORE_GOAL}" --model <model> --steps 20 --minutes 10 --allow-actions ${ALLOWED} --verify-collect oak_log:8 --verify-deposit oak_log:8 --verify-home`,
    ...(variant === 'f8' ? ['press F8 during the first real request and deliver the late reply'] : []),
    ...(variant === 'blocked' ? ['use --max-failures 1 with a solid block above the chest'] : []),
  ],
  expect: [
    'the server confirms the inventory, chest and position and control returns to the player',
    ['eight new logs stored and player home', 'no false success or transfer', 'no actions after F8'][i],
  ],
}));
