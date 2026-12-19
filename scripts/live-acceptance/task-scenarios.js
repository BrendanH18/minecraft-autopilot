import { lowerFood, serverValue } from './vitals.js';
// These opt-in runs exercise the public command against both game clients. Success comes from independent
// server reads. Keep the expected shape and material counts here so a planner regression cannot grade itself.
import { setTimeout as delay } from 'node:timers/promises';
import { bridgeItemTotals, distance, itemTotals, sameTotals } from './nbt-parse.js';

const key = ({ x, y, z }) => `${x},${y},${z}`;
const pos = (p) => key(p).replaceAll(',', ' ');
const log = 'minecraft:oak_log';
const cobble = 'minecraft:cobblestone';
const coal = 'minecraft:coal';
const chestItems = `{Slot:0b,id:"${cobble}",count:64},{Slot:1b,id:"${log}",count:16},{Slot:2b,id:"${coal}",count:2}`;
const deliveries = new Set(['logs', 'stack', 'hungry', 'trees', 'rise', 'crown', 'stumps', 'bank']);
const decoys = [
  'minecraft:spruce_planks',
  'minecraft:birch_log',
  'minecraft:blackstone',
  'minecraft:cobbled_deepslate',
  'minecraft:charcoal',
];
const cases = [
  ['logs', 'Gather and store 8 oak logs and return home'],
  ['blocked', 'Gather and store 8 oak logs and return home'],
  ['tools', 'Replenish my stone tools'],
  ['charcoal', 'Make 16 charcoal'],
  ['shed', 'Build a small storage shed'],
  ['guard', 'Guard for 8 seconds'],
  ['stack', 'Gather and store 64 oak logs and return home'],
  ['guard-30m', 'Guard for 30 minutes'],
  ['full', 'Gather and store 8 oak logs and return home'],
  ['hungry', 'Gather and store 8 oak logs and return home'],
  ['warm', 'Make 1 charcoal', 162],
  ['trees', 'Gather and store 8 oak logs and return home', 163],
  ['rise', 'Gather and store 8 oak logs and return home', 164],
  ['crown', 'Gather and store 8 oak logs and return home', 168],
  ['stumps', 'Gather and store 8 oak logs and return home', 169],
  ['guard-meals', 'Guard for 60 minutes', 176],
];

const mealTimes = [10, 900, 1800, 2700, 3570];
const testsHunger = (kind) => kind === 'hungry' || kind === 'guard-meals';

function fixture({ bot, lane }, kind, goal) {
  const x = 96 + 64 * lane;
  const p = (dx, dz = 0, dy = 0) => ({ x: x + dx, y: -60 + dy, z: dz });
  const start = p(0.5, 0.5);
  // The hungry run must also get back from a plot outside the chest's 16-block range.
  const chest = p(kind === 'hungry' ? -11 : 2, -1),
    station = p(2, 2),
    near = p(-1, 2),
    outside = p(-2, -1),
    protectedLog = p(4, 0);
  const origin = p(3, -1);
  const line = `${x - 16} -16 ${x + 16} 16`;
  const clear = `fill ${pos(p(-12, -10))} ${pos(p(16, 10, 6))} air`;
  const reset = [`clear ${bot}`, `effect clear ${bot}`];
  const prepare = [...reset, `tp ${bot} ${pos(start)}`];
  const commands = [`forceload add ${line}`, clear];
  // Peaceful difficulty refills hunger before the agent has a chance to eat.
  if (testsHunger(kind)) {
    commands.push('difficulty easy', 'gamerule naturalRegeneration false');
    reset.push(
      `effect give ${bot} minecraft:saturation 1 10 true`,
      'gamerule naturalRegeneration true',
      'difficulty peaceful',
    );
  }
  if (kind === 'guard-meals') {
    commands.push('gamerule doDaylightCycle true');
    reset.push('gamerule doDaylightCycle false', 'time set 1000');
  }
  const plot = [],
    cells = [],
    args = [],
    reads = [];
  const guarding = kind.startsWith('guard');
  if (!guarding) {
    args.push('--storage', key(chest));
    const items =
      kind === 'full'
        ? Array.from({ length: 27 }, (_, i) => `{Slot:${i}b,id:"minecraft:wooden_shovel",count:1}`).join(',')
        : chestItems;
    commands.push(
      `setblock ${pos(chest)} minecraft:chest[facing=west]{Items:[${items}]}`,
      `setblock ${pos(near)} minecraft:barrel`,
    );
    reads.push(`data get block ${pos(near)} Items`);
  }
  if (deliveries.has(kind) || kind === 'blocked' || kind === 'full') {
    let from = protectedLog,
      far;
    if (kind === 'trees') {
      // The nearest oak has head-height leaves on every side. The two beyond it
      // have enough clearance to reach their trunks and pick up all eight logs.
      const leaves = 'minecraft:oak_leaves';
      from = p(4, -7);
      far = p(14, 7, 4);
      for (const [dx, dz, height] of [
        [7, 0, 1],
        [12, -5, 2],
        [12, 5, 2],
      ]) {
        commands.push(
          `fill ${pos(p(dx - 2, dz - 2, height))} ${pos(p(dx + 2, dz + 2, 4))} ${leaves}[persistent=true]`,
          `fill ${pos(p(dx, dz))} ${pos(p(dx, dz, 3))} ${log}`,
        );
        for (let dy = 0; dy < 4; dy++) {
          const point = p(dx, dz, dy);
          if (height === 1) cells.push({ point, expected: log });
          else plot.push(point);
        }
      }
      cells.push({ point: p(5, 0, 1), expected: leaves });
    } else if (kind === 'crown') {
      // Recreate the last log after the lower trunk has been cut. It is
      // visible from below but no adjacent square at its height is walkable.
      from = p(4, -3);
      far = p(14, 3, 4);
      const leaves = 'minecraft:oak_leaves';
      commands.push(`fill ${pos(p(5, -4, 2))} ${pos(p(15, 4, 4))} ${leaves}[persistent=true]`);
      for (const dx of [7, 9, 11, 13]) {
        for (const dz of [-2, 2]) {
          const top = p(dx, dz, 3);
          commands.push(`setblock ${pos(p(dx, dz, 2))} air`, `setblock ${pos(top)} ${log}`);
          plot.push(top);
          cells.push({ point: p(dx - 1, dz, 2), expected: leaves });
        }
      }
    } else if (kind === 'stumps') {
      // Only the top faces are exposed. The first stump is beyond mining reach.
      from = p(5, -2, -1);
      far = p(15, 2, -1);
      for (const dx of [6, 9, 12, 15]) {
        for (const dz of [-2, 2]) {
          const stump = p(dx, dz, -1);
          commands.push(`setblock ${pos(stump)} ${log}`);
          reset.push(`setblock ${pos(stump)} minecraft:grass_block`);
          plot.push(stump);
          cells.push({ point: p(dx - 1, dz, -1), expected: 'minecraft:grass_block' });
        }
      }
    } else if (kind === 'bank') {
      // Only the downhill face is exposed. The cap is outside the plot.
      // A step back up and room under each log keep the drops reachable.
      from = p(8, -7, -1);
      far = p(8, 7, -1);
      commands.push(`fill ${pos(p(9, -9, -2))} ${pos(p(14, 9, -1))} air`);
      for (let dz = -8; dz <= 8; dz += 4) commands.push(`setblock ${pos(p(9, dz, -2))} minecraft:dirt`);
      for (let dz = -7; dz <= 7; dz += 2) {
        const lower = p(8, dz, -1);
        const cap = p(8, dz);
        commands.push(`setblock ${pos(p(8, dz, -2))} air`, `fill ${pos(lower)} ${pos(cap)} ${log}`);
        plot.push(lower);
        cells.push({ point: cap, expected: log });
      }
      reset.push(
        `fill ${pos(p(8, -9, -2))} ${pos(p(14, 9, -2))} minecraft:dirt`,
        `fill ${pos(p(8, -9, -1))} ${pos(p(14, 9, -1))} minecraft:grass_block`,
      );
    } else if (kind === 'rise') {
      // No standing block at the height of a log until it has been cut.
      from = p(4, -2);
      far = p(15, 2, 1);
      for (const dx of [6, 9, 12, 15]) {
        for (const dz of [-2, 2]) {
          const base = p(dx, dz);
          const top = p(dx, dz, 1);
          commands.push(`setblock ${pos(base)} minecraft:stone`, `setblock ${pos(top)} ${log}`);
          cells.push({ point: base, expected: 'minecraft:stone' });
          plot.push(top);
        }
      }
    } else {
      const first = kind === 'hungry' ? 9 : 5;
      far = p(first + 7, 3, 1);
      for (let dx = first; dx < first + 8; dx++)
        for (let dy = 0; dy < 2; dy++) for (let dz = 0; dz < 4; dz++) plot.push(p(dx, dz, dy));
      commands.push(`fill ${pos(p(first))} ${pos(far)} ${log}`);
    }
    commands.push(`setblock ${pos(outside)} ${log}`, `setblock ${pos(protectedLog)} ${log}`);
    if (kind === 'blocked') commands.push(`setblock ${pos(p(2, -1, 1))} minecraft:stone`);
    // The full stack must fit the task budget even without an axe.
    if (kind !== 'stack') prepare.push(`give ${bot} minecraft:iron_axe 1`);
    prepare.push(`give ${bot} ${log} 4`);
    if (kind === 'hungry') prepare.push(`give ${bot} minecraft:bread 8`);
    args.push('--plot', `${key(from)}:${key(far)}`, '--protect', `${key(protectedLog)}:${key(protectedLog)}`);
    for (const point of [outside, protectedLog]) cells.push({ point, expected: log });
  } else if (kind === 'warm') {
    commands.push(`setblock ${pos(station)} minecraft:furnace[lit=true]{BurnTime:1600s}`);
    args.push('--station', key(station));
    reads.push(`data get block ${pos(station)} Items`);
  } else if (kind === 'tools' || kind === 'charcoal') {
    for (const item of decoys) prepare.push(`give ${bot} ${item} 8`);
    commands.push(`setblock ${pos(station)} minecraft:${kind === 'tools' ? 'crafting_table' : 'furnace'}`);
    args.push('--station', key(station));
    if (kind === 'charcoal') reads.push(`data get block ${pos(station)} Items`);
  } else if (kind === 'shed') {
    args.push('--at', key(origin));
    for (let dy = 0; dy < 3; dy++)
      for (let dz = 0; dz < 4; dz++)
        for (let dx = 0; dx < 4; dx++)
          cells.push({
            point: p(3 + dx, dz - 1, dy),
            expected:
              dy < 2 && ((dx === 1 && dz === 0) || ([1, 2].includes(dx) && [1, 2].includes(dz)))
                ? 'minecraft:air'
                : cobble,
          });
  } else {
    commands.push(`fill ${pos(p(-2, -2, 3))} ${pos(p(2, 2, 3))} minecraft:polished_andesite`);
    prepare.push(`give ${bot} minecraft:bread 8`);
  }
  return {
    kind,
    goal,
    args,
    points: { start, ...(!guarding && { chest, near, station }) },
    cells,
    plot,
    ...(testsHunger(kind) && {
      hooks: {
        hunger: `effect give ${bot} minecraft:hunger 120 255 true`,
        sated: `effect clear ${bot} minecraft:hunger`,
      },
    }),
    fixture: commands,
    prepare,
    cleanup: [...reset, clear, `kill @e[type=item,x=${x},y=-60,z=0,distance=..32]`, `forceload remove ${line}`],
    reads: [...reads, ...cells.map(({ point, expected }) => `execute if block ${pos(point)} ${expected}`)],
  };
}

async function verifyPlot(ctx, plan, quota) {
  if (!plan.plot.length) return;
  let logs = 0,
    air = 0;
  for (const p of plan.plot) {
    if (await ctx.server.testBlock(p, log)) logs++;
    else if (await ctx.server.testBlock(p, 'minecraft:air')) air++;
  }
  const { x, y, z } = plan.points.start;
  const drops = await ctx.server.command(
    `execute if entity @e[type=item,nbt={Item:{id:"${log}"}},x=${x},y=${y},z=${z},distance=..32]`,
  );
  ctx.check(
    'the exact approved log count was broken with no spare oak drops',
    logs === plan.plot.length - quota && air === quota && /^Test failed/.test(drops),
    { logs, air, drops, quota },
  );
}

// Keep the same lease and process running. The server, not the task's
// progress log, must witness the hunger drop, food recovery and bread use.
async function checkMeals(ctx, plan, child, signal) {
  const started = ctx.now();
  const readBread = async () => itemTotals(await ctx.server.inventory())['minecraft:bread'] ?? 0;
  const meals = [];
  for (const second of mealTimes) {
    const wait = Math.max(0, started + second * 1000 - ctx.now());
    if (await Promise.race([child.exited, delay(wait, null, { signal })]))
      throw new Error('Guard exited before the last meal.');
    const before = await readBread();
    const low = await lowerFood(ctx, plan, 16);
    const deadline = ctx.now() + 15_000;
    let food = low;
    while (food <= 16 && ctx.now() < deadline) {
      await ctx.sleep(250);
      food = await serverValue(ctx, `data get entity ${ctx.bot} foodLevel`);
    }
    const after = await readBread();
    const health = await serverValue(ctx, `data get entity ${ctx.bot} Health`);
    const meal = { second, low, food, before, after, health };
    meals.push(meal);
    ctx.note('meals', meals);
    const ate = low >= 12 && low <= 16 && food > 16 && after === before - 1 && health === 20;
    ctx.check(`guard ate one bread without damage at ${second}s`, ate, meal);
    if (!ate) throw new Error('The server could not confirm the guard meal.');
  }
}

async function choreCommand(ctx, { goal, args }) {
  const command = ['--json', 'task', goal, ...args];
  await ctx.step('preview with no control', async () => {
    const { stdout, stderr, code } = await ctx.cli.run(command);
    if (code !== 0) throw new Error(stderr || stdout);
    const preview = JSON.parse(stdout);
    ctx.check(
      'preview leaves the player in control',
      preview.status === 'preview' && (await ctx.bridge.observe()).mode === 'manual',
    );
    command.push('--approve', preview.approvalCode, '--run');
    return preview.plan;
  });
  return command;
}

function deliveryCommand({ goal, args }, { model, ollama, noThinking, modelTimeout }) {
  return [
    '--json',
    'agent',
    goal,
    ...args,
    '--model',
    model,
    '--ollama',
    ollama,
    '--model-timeout',
    String(modelTimeout),
    '--minutes',
    '10',
    '--steps',
    '20',
    '--verify-collect',
    'oak_log:8',
    '--verify-deposit',
    'oak_log:8',
    '--verify-home',
    ...(noThinking ? ['--no-thinking'] : []),
  ];
}

async function run(ctx, plan) {
  const {
    kind,
    points: { start, chest, near, station },
  } = plan;
  await ctx.step('save home from the original position', () => ctx.bridge.execute({ type: 'set_home' }));
  await ctx.bridge.release();
  if (kind === 'hungry') {
    const food = await lowerFood(ctx, plan, 14);
    ctx.check('player starts hungry', food >= 7 && food <= 16, { food });
  }
  const before = itemTotals(await ctx.server.inventory());
  const command = plan.model ? deliveryCommand(plan, ctx.options) : await choreCommand(ctx, plan);
  const duration = kind === 'guard-meals' ? 3600 : kind === 'guard-30m' ? 1800 : 8;
  const result = await ctx.step(
    plan.model ? 'run the bounded model CLI' : 'execute the previewed request once',
    async () => {
      const child = ctx.cli.start(command);
      const timer = new AbortController();
      try {
        const signal = AbortSignal.any([ctx.signal, timer.signal]);
        const started = ctx.now();
        if (kind === 'guard-meals') await checkMeals(ctx, plan, child, signal);
        const timeout = Math.max(660_000, (duration + 180) * 1000);
        const exit = await Promise.race([
          child.exited,
          delay(Math.max(0, started + timeout - ctx.now()), null, { signal }),
        ]);
        if (!exit) throw new Error('Task did not release control by its deadline.');
        if (!exit.stdout.trim()) throw new Error(exit.stderr || 'Missing CLI report.');
        const report = JSON.parse(exit.stdout);
        ctx.note('result', report);
        if (plan.model) {
          ctx.note('modelUsage', report.model);
          ctx.check(
            'model used exactly one batch and refreshed storage',
            exit.code === 0 &&
              report.status === 'criteria_met' &&
              report.model?.requests > 0 &&
              report.actionCounts?.collect === 1 &&
              report.actionCounts?.deposit === 1 &&
              report.verification?.checks?.deposit?.evidence === 'refreshed',
          );
          return report;
        }
        const normal = !['blocked', 'full'].includes(kind);
        ctx.check(
          'the command reports the expected outcome and confirms release',
          report.status === (normal ? 'verified' : 'stopped') && report.manualControl && exit.code === (normal ? 0 : 1),
          { status: report.status, code: exit.code, reason: report.reason },
        );
        return report;
      } finally {
        timer.abort();
        await child.stop();
      }
    },
  );
  const state = await ctx.bridge.observe();
  const after = itemTotals(await ctx.server.inventory());
  const position = await ctx.server.position();
  ctx.note('final', { position, before, after, job: state.job, mode: state.mode });
  ctx.check(
    'manual at the original home with server-confirmed inventory',
    state.mode === 'manual' &&
      !state.stopping &&
      state.job?.status !== 'running' &&
      distance(start, position) <= 2 &&
      sameTotals(after, bridgeItemTotals(state.inventory)),
    { position },
  );
  if (chest) {
    const contents = itemTotals(await ctx.server.items(chest));
    ctx.check('the other container is untouched', (await ctx.server.items(near)).length === 0);
    const expected = kind === 'full' ? { 'minecraft:wooden_shovel': 27 } : { [log]: 16, [cobble]: 64, [coal]: 2 };
    if (kind === 'full')
      ctx.check(
        'all 27 single-item slots occupied, task refused before mining',
        sameTotals(before, after) && /too little room/.test(result.reason),
      );
    if (kind === 'hungry') {
      const food = await serverValue(ctx, `data get entity ${ctx.bot} foodLevel`);
      ctx.check('ate before working', food > 16 && after['minecraft:bread'] < before['minecraft:bread'], { food });
    }
    if (kind === 'blocked')
      ctx.check(
        'the blocked lid stops the task before collection',
        sameTotals(before, after) && /open|block|lid/i.test(result.reason),
      );
    if (deliveries.has(kind)) {
      expected[log] += kind === 'stack' ? 64 : 8;
      ctx.check('new logs went into storage and existing inventory was kept', before[log] === after[log]);
    }
    if (kind === 'tools' || kind === 'charcoal') {
      for (const name of decoys) {
        const made = kind === 'charcoal' && name === 'minecraft:charcoal' ? 16 : 0;
        ctx.check(`preserved existing ${name}`, before[name] === 8 && after[name] === 8 + made);
      }
    }
    if (kind === 'tools') {
      expected[log]--;
      expected[cobble] -= 7;
      ctx.check(
        'all three stone tools and two unused sticks are held',
        ['axe', 'pickaxe', 'shovel'].every((tool) => after[`minecraft:stone_${tool}`] === 1) &&
          after['minecraft:stick'] === 2,
      );
    }
    if (kind === 'warm') {
      expected[log]--;
      expected[coal]--;
      ctx.check(
        'the lit furnace saved the coal without changing the log or output requirement',
        after['minecraft:charcoal'] === 1 &&
          after[coal] === 1 &&
          !after[log] &&
          result.checks?.materials?.unusedFuel?.count === 1 &&
          (await ctx.server.items(station)).length === 0,
        { after },
      );
    }
    if (kind === 'charcoal') {
      expected[log] = 0;
      expected[coal] = 0;
      ctx.check(
        '16 charcoal taken and no ingredients left in furnace',
        after['minecraft:charcoal'] - before['minecraft:charcoal'] === 16 &&
          (await ctx.server.items(station)).length === 0,
      );
    }
    if (kind === 'shed') expected[cobble] -= 38;
    ctx.check('server confirms the exact storage delta', sameTotals(expected, contents), { expected, contents });
  } else {
    if (kind === 'guard-meals')
      ctx.check(
        'only the five scheduled meals consumed bread',
        before['minecraft:bread'] - after['minecraft:bread'] === mealTimes.length,
      );
    ctx.check(
      'observed full guard duration with food and no damage',
      result.guard?.seconds >= duration &&
        result.guard.minHealth === 20 &&
        result.guard.minHunger >= 12 &&
        result.guard.samples >= duration * 0.75,
      result.guard,
    );
  }
  await verifyPlot(ctx, plan, ['blocked', 'full'].includes(kind) ? 0 : kind === 'stack' ? 64 : 8);
  await verifyCells(ctx, plan);
}

async function verifyCells(ctx, plan) {
  for (const { point, expected } of plan.cells)
    ctx.check(`${key(point)} is ${expected}`, await ctx.server.testBlock(point, expected));
}

const taskScenario = ([kind, goal, lane], i) => ({
  id: `task-${kind}`,
  lane: lane ?? 150 + i,
  title: `Bounded task: ${goal}${({ blocked: ' (blocked lid)', full: ' (full chest)', hungry: ' (starting hungry)', trees: ' (low canopy)', rise: ' (one-block rises)', crown: ' (last logs under leaves)', stumps: ' (ground-level stumps)', bank: ' (downhill approach)' })[kind] ?? ''}`,
  experimental: true,
  longRunning: ['guard-30m', 'guard-meals', 'stack', 'charcoal'].includes(kind),
  release: ['Experimental player task. No v0.1 release gate.'],
  plan: (input) => fixture(input, kind, goal),
  ...(testsHunger(kind) && {
    during: (plan) =>
      Array(kind === 'guard-meals' ? mealTimes.length : 1)
        .fill([plan.hooks.hunger, plan.hooks.sated])
        .flat(),
  }),
  actions: (plan) => [
    'set-home',
    `task "${goal}" ${plan.args.join(' ')}`,
    'repeat with --run --approve <preview code>',
  ],
  expect: ['independent server position, block and inventory reads agree with the outcome, and control returns'],
  run,
});

// Use the same terrain, protected cells, decoy container and independent
// server checks for the planner and the deterministic player task.
function modelDelivery(kind, index) {
  const goal = 'Gather and store 8 oak logs and return home';
  return {
    ...taskScenario([kind, goal, 177 + index]),
    id: `delivery-${kind}-model`,
    title: `Real model delivers eight logs on the ${kind} fixture`,
    requiresModel: true,
    plan: (input) => ({ ...fixture(input, kind, goal), model: true }),
    actions: (plan) => [
      'set-home',
      `agent "${goal}" ${plan.args.join(' ')} --model <model> --verify-collect oak_log:8 --verify-deposit oak_log:8 --verify-home`,
    ],
  };
}

// Vanilla generates the trees and ground. Keep the plots small so the
// server can survey every block. Protect an oak on the upper boundary
// and check the log immediately above it too.
const at = (x, y, z) => ({ x, y, z });
const forests = [
  {
    seed: '20261219',
    home: at(-307, 73, -65),
    chest: at(-306, 73, -65),
    near: at(-307, 73, -64),
    min: at(-311, 71, -68),
    max: at(-310, 77, -62),
    top: at(-311, 77, -65),
  },
  {
    seed: '20261220',
    home: at(20, 66, 76),
    chest: at(21, 66, 76),
    near: at(19, 66, 76),
    min: at(15, 66, 75),
    max: at(24, 70, 79),
    top: at(24, 70, 79),
  },
  {
    seed: '20261222',
    home: at(119, 63, 192),
    chest: at(120, 63, 192),
    near: at(118, 63, 192),
    min: at(114, 63, 189),
    max: at(122, 67, 191),
    top: at(119, 67, 189),
  },
  {
    seed: '20261223',
    home: at(609, 63, 631),
    chest: at(610, 63, 631),
    near: at(608, 63, 631),
    min: at(606, 63, 632),
    max: at(614, 66, 635),
    top: at(609, 66, 635),
  },
];

function forestPlan({ home, chest, near, min, max, top }, bot, goal) {
  const start = at(home.x + 0.5, home.y, home.z + 0.5);
  const line = `${home.x - 16} ${home.z - 16} ${home.x + 16} ${home.z + 16}`;
  const plot = [];
  for (let x = min.x; x <= max.x; x++)
    for (let y = min.y; y <= max.y; y++)
      for (let z = min.z; z <= max.z; z++) if (x !== top.x || y !== top.y || z !== top.z) plot.push(at(x, y, z));
  const cells = [top, at(top.x, top.y + 1, top.z)].map((point) => ({ point, expected: log }));
  return {
    kind: 'trees',
    goal,
    model: true,
    points: { start, chest, near },
    args: ['--storage', key(chest), '--plot', `${key(min)}:${key(max)}`, '--protect', `${key(top)}:${key(top)}`],
    plot,
    cells,
    fixture: [`forceload add ${line}`],
    prepare: [
      `clear ${bot}`,
      `tp ${bot} ${pos(start)}`,
      // Player placement can replace short grass. setblock keep needs air.
      // Only clear that vegetation on the two storage cells, never the trees.
      ...[chest, near].map((p) => `fill ${pos(p)} ${pos(p)} air replace minecraft:short_grass`),
      `setblock ${pos(chest)} minecraft:chest{Items:[${chestItems}]} keep`,
      `setblock ${pos(near)} minecraft:barrel keep`,
      `give ${bot} minecraft:iron_axe 1`,
      `give ${bot} ${log} 4`,
    ],
    cleanup: [`clear ${bot}`, `forceload remove ${line}`],
    reads: [
      `execute if block ${pos(chest)} minecraft:chest`,
      `execute if block ${pos(near)} minecraft:barrel`,
      `data get block ${pos(near)} Items`,
      ...[...plot, ...cells.map((c) => c.point)].map((p) => `execute if block ${pos(p)} ${log}`),
    ],
  };
}

export const forestScenarios = forests.map((site, index) => ({
  ...modelDelivery('trees', index),
  id: `delivery-forest-${site.seed}-model`,
  title: `Eight logs from naturally generated trees on seed ${site.seed}`,
  lane: 181 + index,
  world: { seed: site.seed, levelType: 'minecraft:normal' },
  plan: ({ bot }) => forestPlan(site, bot, 'Gather and store 8 oak logs and return home'),
  async run(ctx, site) {
    // Even with a fixed seed we have seen different trees in a given
    // square. Count what is actually present before handing over control.
    const plot = await ctx.step('survey generated oak and confirm the protected logs and containers', async () => {
      for (const { point, expected } of site.cells)
        if (!(await ctx.server.testBlock(point, expected))) throw new Error(`Generated oak missing at ${key(point)}.`);
      const { chest, near } = site.points;
      const storage = await ctx.server.testBlock(chest, 'minecraft:chest');
      const decoy = await ctx.server.testBlock(near, 'minecraft:barrel');
      if (!storage || !decoy) throw new Error('Generated terrain occupied one of the storage positions.');
      const logs = [];
      for (const p of site.plot) if (await ctx.server.testBlock(p, log)) logs.push(p);
      if (logs.length < 8) throw new Error(`Only ${logs.length} editable oak logs in the generated plot.`);
      return logs;
    });
    const plan = { ...site, plot };
    try {
      await run(ctx, plan);
    } catch (error) {
      // Preserve the failed pickup or navigation state before stopping the client.
      try {
        ctx.note('final', {
          mode: (await ctx.bridge.observe()).mode,
          position: await ctx.server.position(),
          after: itemTotals(await ctx.server.inventory()),
          chest: itemTotals(await ctx.server.items(plan.points.chest)),
        });
        await verifyPlot(ctx, plan, 8);
        await verifyCells(ctx, plan);
      } catch (readError) {
        ctx.note('diagnosticError', readError.message);
      }
      throw error;
    }
  },
}));

export const taskScenarios = [...cases.map(taskScenario), ...['trees', 'rise', 'stumps'].map(modelDelivery)];
export const bankScenario = {
  ...taskScenario(['bank', 'Gather and store 8 oak logs and return home', 174]),
  backends: ['fabric'],
};

async function panel(ctx, plan) {
  const {
    points: { start, chest, near },
    kind,
  } = plan;
  await ctx.bridge.execute({ type: 'set_home' });
  await ctx.bridge.release();
  const helper = ctx.cli.start(['play']);
  async function waitFor(label, predicate, ms = 15000) {
    const until = ctx.now() + ms;
    let last;
    do {
      last = await ctx.bridge.observe();
      if (predicate(last)) return last;
      if (last.taskPhase === 'REPORT' && last.taskScreen) break;
      await ctx.sleep(150);
    } while (ctx.now() < until);
    throw new Error(
      `${label} failed. ${last.taskPhase} ${last.taskResult ?? ''} ${last.job?.message ?? ''}. ${helper.output().stderr.slice(-400)}`,
    );
  }
  try {
    await ctx.step('F7 opens the player task form', async () => {
      await waitFor('connect helper', (s) => s.taskHelper);
      await ctx.keys.press('tasks');
      await waitFor('open panel', (s) => s.taskScreen && s.taskPhase === 'EDIT');
    });
    await ctx.step('enter the request and mark a plot, one excluded log and the chosen chest', async () => {
      const [plotStart, plotEnd] = plan.args[plan.args.indexOf('--plot') + 1].split(':');
      await ctx.keys.type('Gather and store 8 oak logs');
      for (const field of [key(chest), null, plotStart, plotEnd, plotStart, plotStart]) {
        await ctx.keys.press('tab');
        if (field) await ctx.keys.type(field);
      }
      await ctx.keys.press('enter');
      const ready = await waitFor('preview', (s) => s.taskPhase === 'READY');
      ctx.check('manual during preview', ready.mode === 'manual' && ready.taskScreen);
    });
    if (kind === 'panel-stop') helper.suspend();
    await ctx.keys.press('startTask');
    if (kind === 'panel-stop') {
      await waitFor('queued', (s) => s.taskPhase === 'QUEUED');
      await ctx.keys.press('f8');
      await waitFor('F8', (s) => s.taskPhase === 'REPORT');
      helper.resume();
      await ctx.sleep(2000);
      const later = await ctx.bridge.observe();
      ctx.check(
        'delayed helper cannot take control after F8',
        later.taskPhase === 'REPORT' && later.mode === 'manual' && later.job?.type === 'set_home',
      );
    } else {
      await waitFor('start', (s) => s.mode === 'agent' && s.taskPhase === 'RUNNING');
      const result = await waitFor(
        'confirm report',
        (s) => s.mode === 'manual' && s.taskResult?.startsWith('Verified'),
        150000,
      );
      ctx.check('verified and manual after the last server read', !result.stopping && !result.taskScreen, {
        status: result.taskResult,
      });
    }
    const position = await ctx.server.position();
    const held = itemTotals(await ctx.server.inventory());
    const stored = itemTotals(await ctx.server.items(chest));
    ctx.check(
      'server confirms the exact gain and return home',
      distance(start, position) <= 2 && held[log] === 4 && stored[log] === (kind === 'panel-stop' ? 16 : 24),
      { position, held, stored },
    );
    ctx.check('the other container is untouched', (await ctx.server.items(near)).length === 0);
    await verifyPlot(ctx, plan, kind === 'panel-stop' ? 0 : 8);
    for (const { point, expected } of plan.cells)
      ctx.check(`${key(point)} is ${expected}`, await ctx.server.testBlock(point, expected));
  } finally {
    helper.resume();
    await helper.stop();
    ctx.note('helper', helper.output().stderr.slice(-1000));
  }
}
export const panelScenarios = ['panel', 'panel-stop'].map((kind, i) => ({
  id: `task-${kind}`,
  lane: 160 + i,
  backends: ['fabric'],
  experimental: true,
  keyboard: true,
  title:
    kind === 'panel'
      ? 'F7 previews and runs a protected task'
      : 'F8 cancels a queued F7 request before a suspended helper wakes',
  release: ['Experimental player controls. No v0.1 release gate.'],
  plan: (input) => ({ ...fixture(input, 'logs', 'Gather and store 8 oak logs'), kind }),
  actions: [
    'set-home',
    'play',
    'F7, enter the goal and coordinates, Enter to preview, Ctrl+Enter to start',
    ...(i ? ['suspend the helper before starting, press F8 while queued, resume helper'] : []),
  ],
  expect: ['manual at home, exact server-confirmed inventory and storage, excluded logs intact'],
  run: panel,
}));
