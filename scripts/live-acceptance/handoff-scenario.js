import { isDeepStrictEqual } from 'node:util';
import { itemTotals, sameTotals } from './nbt-parse.js';
import { laneOrigin, STAND } from './scenarios.js';

const emptyRoster = /^There are 0 of a max of \d+ players online: ?$/;
const STOCK = { 'minecraft:oak_log': 3, 'minecraft:bread': 2 };

function planHandoff({ bot, lane }) {
  const origin = laneOrigin(lane);
  const { x, z } = origin;
  const start = { x: x + 0.5, y: STAND, z: z + 0.5 };
  return {
    origin,
    points: { start },
    fixture: [],
    prepare: [
      `clear ${bot}`,
      `tp ${bot} ${start.x} ${start.y} ${start.z}`,
      ...Object.entries(STOCK).map(([id, count]) => `give ${bot} ${id} ${count}`),
    ],
    reads: [`data get entity ${bot} UUID`, 'list'],
    cleanup: [],
  };
}

async function readPlayer(ctx, stage) {
  return ctx.step(`server reads after ${stage} joins`, async () => {
    const roster = await ctx.server.command('list');
    const players = /^There are 1 of a max of \d+ players online: (.+)$/.exec(roster);
    const uuid = await ctx.server.uuid();
    const inventory = await ctx.server.inventory();
    if (
      players?.[1] !== ctx.bot ||
      !Array.isArray(uuid) ||
      uuid.length !== 4 ||
      !uuid.every(Number.isInteger) ||
      !Array.isArray(inventory) ||
      !inventory.every(({ Slot }) => Number.isInteger(Slot))
    ) {
      throw new Error(`Invalid server snapshot for ${stage}: ${roster}, UUID ${JSON.stringify(uuid)}.`);
    }
    return { roster, uuid, inventory: [...inventory].sort((a, b) => a.Slot - b.Slot) };
  });
}

async function runHandoff(ctx, _plan, switchSession) {
  const before = await readPlayer(ctx, 'the first Fabric client');
  ctx.check('the first Fabric client has the fixture inventory', sameTotals(itemTotals(before.inventory), STOCK), {
    before,
  });

  await switchSession('bot');
  const bot = await readPlayer(ctx, 'the Mineflayer bot');
  ctx.check('the bot has the same UUID and inventory as the first Fabric client', isDeepStrictEqual(bot, before), {
    bot,
  });

  await switchSession('fabric');
  const after = await readPlayer(ctx, 'the returning Fabric client');
  ctx.check('the returning Fabric client has the original UUID and inventory', isDeepStrictEqual(after, before), {
    after,
  });
}

export const handoffScenario = {
  id: 'handoff-rehearsal',
  lane: 82,
  backends: ['fabric'],
  packagedOnly: true,
  longRunning: true,
  title: 'Rehearse the packaged Fabric → Mineflayer → Fabric handoff offline',
  release: ['RELEASE.md: client → bot → client handoff (offline rehearsal)'],
  plan: planHandoff,
  run: runHandoff,
  actions: [
    'stop the first Fabric client and confirm the server roster is empty before starting Mineflayer',
    'join Mineflayer in offline mode using the same username and read the server-side UUID and inventory',
    'stop Mineflayer and confirm the server roster is empty before relaunching the packaged Fabric client',
  ],
  expect: [
    'the three joins report the same UUID and exact inventory',
    'the server confirms each departure before the next connection',
  ],
};

// Exercise the player's actual CLI, the same running Fabric process and the vanilla disconnect screen.
// Damage, armor and offhand slots prevent a comparison of item totals from passing as an exact transfer.
function guidedPlan(input, kind) {
  const plan = planHandoff(input);
  const { x, z } = plan.origin;
  plan.kind = kind;
  plan.goal = kind === 'craft' ? 'Make stone tools' : kind === 'stop' ? 'Guard for 60 seconds' : 'Guard for 8 seconds';
  plan.arguments = kind === 'craft' ? ['--station', `${x + 2},${STAND},${z + 2}`] : [];
  plan.fixture.push(`forceload add ${x} ${z}`, `setblock ${x} ${STAND + 3} ${z} minecraft:stone`);
  plan.prepare.push(
    `give ${input.bot} minecraft:iron_axe[minecraft:damage=7,minecraft:custom_name='"Workshop Axe"',minecraft:enchantments={levels:{"minecraft:efficiency":2}}] 1`,
  );
  if (kind === 'craft') {
    const table = `${x + 2} ${STAND} ${z + 2}`;
    plan.fixture.push(`setblock ${table} minecraft:crafting_table`);
    plan.prepare.push(`give ${input.bot} minecraft:cobblestone 7`);
    plan.cleanup.push(`setblock ${table} air`);
  }
  plan.equip = [
    `item replace entity ${input.bot} armor.feet with minecraft:iron_boots[minecraft:damage=3]`,
    `item replace entity ${input.bot} weapon.offhand with minecraft:torch 6`,
  ];
  plan.cleanup.push(`setblock ${x} ${STAND + 3} ${z} air`, `forceload remove ${x} ${z}`);
  return plan;
}
async function runGuided(ctx, plan) {
  for (const command of plan.equip) await ctx.server.command(command);
  await ctx.sleep(500);
  await ctx.bridge.execute({ type: 'set_home' });
  await ctx.bridge.release();
  const before = await readPlayer(ctx, 'Fabric');
  const args = ['--json', 'handoff', plan.goal, ...plan.arguments, '--auth', 'offline'];
  const preview = await ctx.cli.run(args);
  if (preview.code !== 0) throw new Error(`Handoff preview exited with code ${preview.code}.`);
  const { approvalCode } = JSON.parse(preview.stdout);
  const cli = ctx.cli.start([...args, '--run', '--approve', approvalCode]);
  // The transcript contains one-time departure codes. Keep it in memory
  // for matching only, including when a wait times out or the CLI exits.
  const waitFor = async (regex, ms = 30000) => {
    const until = ctx.now() + ms;
    while (ctx.now() < until) {
      const matched = regex.exec(cli.output().stderr);
      if (matched) return matched;
      const early = await Promise.race([cli.exited, ctx.sleep(150)]);
      if (early) throw new Error(`Handoff exited with code ${early.code} before ${regex}.`);
    }
    throw new Error(`Timeout waiting for ${regex}.`);
  };
  async function waitForEmptyRoster() {
    const until = ctx.now() + 5000;
    do {
      const roster = await ctx.server.command('list');
      if (emptyRoster.test(roster)) return roster;
      await ctx.sleep(150);
    } while (ctx.now() < until);
    throw new Error('Cannot confirm a departure while the server roster is not empty.');
  }
  async function confirm(stage) {
    const [, code] = await waitFor(new RegExp(`${stage} departure.+type left ([0-9a-f]{6})`));
    const roster = await waitForEmptyRoster();
    ctx.note(`${stage}Left`, roster);
    cli.answer(`left ${code}`);
  }
  async function waitForExit(ms) {
    let timer;
    return Promise.race([
      cli.exited,
      new Promise((resolve) => {
        timer = setTimeout(resolve, ms);
      }),
    ]).finally(() => clearTimeout(timer));
  }
  try {
    await ctx.step('disconnect the client and confirm the roster is empty', async () => {
      await waitFor(/Disconnect in Minecraft now/);
      await ctx.server.command(`kick ${ctx.bot}`);
      await confirm('client');
    });
    await waitFor(/Bot identity and inventory verified/);
    ctx.check(
      'the fixture includes armor, offhand and a named, enchanted, damaged axe',
      before.inventory.some((s) => s.Slot === 100) &&
        before.inventory.some((s) => s.Slot === -106) &&
        before.inventory.some(
          ({ id, components }) =>
            id === 'minecraft:iron_axe' &&
            components?.['minecraft:damage'] === 7 &&
            components['minecraft:custom_name']?.includes('Workshop Axe') &&
            components['minecraft:enchantments']?.levels?.['minecraft:efficiency'] === 2,
        ),
      { inventory: before.inventory },
    );
    if (plan.kind !== 'craft') {
      const bot = await readPlayer(ctx, 'Mineflayer');
      ctx.check('same UUID, inventory slots, item damage, armor and offhand on bot', isDeepStrictEqual(before, bot), {
        before,
        bot,
      });
    }
    if (plan.kind === 'stop') {
      await ctx.step('interrupt the active bot with F8 from the disconnected game', async () => {
        await waitFor(/Guarding at home/);
        await ctx.keys.press('f8');
        const exit = await waitForExit(10000);
        const roster = await waitForEmptyRoster();
        ctx.check(
          'the helper refused to resume, the bot left and no rejoin was authorized',
          exit?.code === 1 &&
            /Handoff stopped/.test(exit.stderr) &&
            !/Rejoin the same server now/.test(exit.stderr) &&
            emptyRoster.test(roster),
          { roster, code: exit?.code },
        );
        if (!exit || !emptyRoster.test(roster))
          throw new Error('Cannot safely reconnect while bot departure is uncertain.');
      });
    } else {
      await ctx.step('wait for the chore and confirm the bot has left', async () => {
        await confirm('bot');
        await waitFor(/Rejoin the same server now/);
      });
    }
    await ctx.step('rejoin from the original client and wait for the inventory check', async () => {
      await ctx.keys.press('tab');
      await ctx.keys.press('enter');
      await ctx.sleep(1500);
      await ctx.keys.click('direct-connection');
      await ctx.sleep(1500);
      await ctx.keys.type(`127.0.0.1:${ctx.options.port}`);
      await ctx.keys.press('enter');
      if (plan.kind === 'stop') {
        const end = ctx.now() + 30000;
        while (!(await ctx.bridge.observe()).connected) {
          if (ctx.now() > end) throw new Error('Manual rejoin timed out.');
          await ctx.sleep(250);
        }
        return;
      }
      const exit = await waitForExit(75000);
      if (exit?.code !== 0) throw new Error(`Failed to return to the player. Exit code ${exit?.code ?? 'unknown'}.`);
      const result = JSON.parse(exit.stdout);
      ctx.check(
        'verified task and return with bot disconnected',
        result.status === 'verified' &&
          (plan.kind === 'craft' ? result.task?.checks?.tools?.met : result.task?.guard?.seconds >= 8) &&
          result.identityVerified &&
          result.inventoryVerified &&
          result.manualControl &&
          result.botDisconnected,
        { result },
      );
    });
    const after = await readPlayer(ctx, 'returning Fabric');
    if (plan.kind === 'craft') {
      const expected = {
        ...itemTotals(before.inventory),
        'minecraft:oak_log': 2,
        'minecraft:cobblestone': 0,
        'minecraft:stick': 2,
        'minecraft:stone_axe': 1,
        'minecraft:stone_shovel': 1,
        'minecraft:stone_pickaxe': 1,
      };
      const equipment = (slots) =>
        slots.filter((s) => s.Slot === 100 || s.Slot === -106 || s.id === 'minecraft:iron_axe');
      ctx.check(
        'server confirms the tools, actual ingredients spent and unchanged armor and offhand',
        isDeepStrictEqual(after.uuid, before.uuid) &&
          isDeepStrictEqual(equipment(after.inventory), equipment(before.inventory)) &&
          sameTotals(itemTotals(after.inventory), expected) &&
          (await ctx.bridge.observe()).mode === 'manual',
        { after, expected },
      );
      return;
    }
    ctx.check(
      'same UUID and exact inventory in the returning client',
      isDeepStrictEqual(after, before) && (await ctx.bridge.observe()).mode === 'manual',
      { after },
    );
  } finally {
    await cli.stop();
  }
}

export const guidedHandoffScenarios = ['task', 'stop', 'craft'].map((kind, i) => ({
  id: `handoff-${kind}`,
  lane: 170 + i,
  backends: ['fabric'],
  experimental: true,
  longRunning: true,
  keyboard: true,
  title: {
    task: 'Guided transfer to a temporary bot for one approved chore and back',
    stop: 'F8 in the disconnected game stops the temporary bot',
    craft: 'Return with newly crafted stone tools and the same character',
  }[kind],
  release: ['Offline loopback rehearsal only. Authenticated handoff still requires the account owner.'],
  plan: (input) => guidedPlan(input, kind),
  run: runGuided,
  actions: (plan) => [
    ...plan.equip,
    'set-home',
    `handoff "${plan.goal}" ${plan.arguments.join(' ')} --auth offline`,
    kind === 'stop'
      ? 'approve, disconnect, confirm client departure, interrupt the bot with F8 and verify departure before rejoining manually'
      : 'approve in a second call, disconnect, confirm both departures and rejoin through Direct Connection',
  ],
  expect: [
    'same UUID, armor, offhand and damage on return',
    kind === 'stop'
      ? 'bot disconnects after F8 before authorizing a rejoin'
      : kind === 'craft'
        ? 'player has the crafted tools and expected materials'
        : 'bot finishes one watch before the player resumes manual control',
  ],
}));
