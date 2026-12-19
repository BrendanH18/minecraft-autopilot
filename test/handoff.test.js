import assert from 'node:assert/strict';
import test from 'node:test';
import minecraftProtocol from 'minecraft-protocol';
import minecraftData from 'minecraft-data';
import itemLoader from 'prismarine-item';
import { PassThrough } from 'node:stream';
import { handoff, botProfile, confirmDeparture, handoffSocket } from '../src/handoff.js';

test('only the specific departure challenge counts, and a closed prompt never hangs', async () => {
  for (const mode of ['right', 'wrong', 'closed', 'stop']) {
    const input = new PassThrough();
    const stop = new AbortController();
    const answer = confirmDeparture(
      'client',
      stop.signal,
      (line) => {
        const code = line.match(/type left ([a-f0-9]{6})$/)[1];
        queueMicrotask(() => {
          if (mode === 'closed') input.end();
          else if (mode === 'stop') stop.abort(new Error('F8'));
          else input.write(mode === 'right' ? `left ${code}\n` : 'yes\n');
        });
      },
      input,
    );
    if (mode === 'right') await answer;
    else await assert.rejects(answer, mode === 'stop' ? /F8/ : mode === 'wrong' ? /not confirmed/ : /input is closed/);
    input.destroy();
  }
});

const version = '1.21.1';
const Item = itemLoader(version);
const registry = minecraftData(version);
const settings = { auth: 'offline' };
const stack = (name, count = 1) => new Item(registry.itemsByName[name].id, count);

function rig() {
  const events = [];
  const slots = Array(46).fill(null);
  slots[36] = stack('bread', 4);
  const bot = {
    username: 'LocalTester',
    version,
    player: { uuid: '309cde2d-67d7-4571-9449-57171d41230c' },
    health: 20,
    game: { dimension: 'overworld' },
    inventory: { slots },
    _client: { serializer: minecraftProtocol.createSerializer({ version, state: 'play', isServer: false }) },
  };
  const driver = {
    connected: true,
    bot,
    options: { host: '127.0.0.1', port: 25565 },
    dimension: () => 'minecraft:overworld',
    async close() {
      if (this.connected) events.push('closed');
      this.connected = false;
      bot._client.ended = true;
    },
  };
  const profile = botProfile(driver);
  profile.endpoint = { host: '127.0.0.1', port: 25565 };
  const state = {
    backend: 'fabric',
    connected: true,
    mode: 'manual',
    controlEpoch: 'epoch',
    home: { x: 0, y: 64, z: 0 },
    player: {
      uuid: profile.uuid,
      health: 20,
      hunger: 20,
      position: { x: 0, y: 64, z: 0 },
      dimension: profile.dimension,
    },
    inventory: [{ slot: 0, name: 'minecraft:bread', count: 4 }],
  };
  let phase;
  const adapter = {
    async observe() {
      return structuredClone(state);
    },
    async request(path, { action, ticket, controlEpoch }) {
      assert.equal(path, '/v1/handoff');
      if (action === 'preview') return { profile: structuredClone(profile), controlEpoch: state.controlEpoch };
      if (action === 'begin') {
        assert.equal(controlEpoch, state.controlEpoch);
        events.push('begin');
        phase = 'OFFLINE';
        return { profile: structuredClone(profile), ticket: 'token' };
      }
      assert.equal(ticket, 'token');
      if (action !== 'poll') events.push(action);
      if (action === 'bot') phase = 'BOT';
      if (action === 'return') phase = 'RETURNING';
      return { phase, ...(phase === 'RETURNING' && { profile }) };
    },
  };
  const deps = {
    log() {},
    async connect(opts) {
      assert.equal(opts.account, bot.username);
      assert.equal(opts.host, '127.0.0.1');
      events.push('joined');
      return driver;
    },
    async confirm(who) {
      events.push(`confirmed-${who}`);
    },
  };
  const preview = async (opts = settings, goal) => handoff(adapter, goal, opts, deps);
  const run = async (goal) => {
    const { approvalCode } = await preview(settings, goal);
    return handoff(adapter, goal, { ...settings, run: true, approve: approvalCode }, deps);
  };
  return { driver, profile, adapter, state, deps, events, run, preview };
}

test('handoff verifies the complete vanilla inventory including armor, offhand, damage and slots', () => {
  const { driver } = rig();
  const { slots } = driver.bot.inventory;
  slots[5] = stack('iron_helmet');
  slots[8] = stack('iron_boots');
  slots[12] = stack('torch', 7);
  slots[44] = stack('carrot');
  slots[45] = stack('bread', 4);
  const first = botProfile(driver);
  assert.deepEqual(
    first.inventory.map((s) => s.slot),
    [0, 8, 12, 36, 39, 40],
  );
  assert.equal(first.inventory[0].digest, first.inventory[5].digest);
  slots[8].components.push({ type: 'damage', data: 3 });
  const worn = botProfile(driver);
  assert.notEqual(worn.inventory[3].digest, first.inventory[3].digest);
  slots[12].count = 8;
  assert.notDeepEqual(botProfile(driver), worn);
  slots[1] = stack('stone');
  assert.throws(() => botProfile(driver), /cursor and crafting grid/);
  slots[1] = null;
  driver.bot.inventory.selectedItem = stack('oak_log');
  assert.throws(() => botProfile(driver), /cursor and crafting grid/);
});

test('handoff ignores component enumeration order but checks every value and removal without changing the inventory', () => {
  const { driver } = rig();
  const tool = stack('iron_axe');
  driver.bot.inventory.slots[37] = tool;
  const name = { type: 'custom_name', data: { type: 'string', value: 'Workshop Axe' } };
  const damage = { type: 'damage', data: 7 };
  tool.components = [name, damage];
  tool.removedComponents = [{ type: 'repair_cost' }, { type: 'attribute_modifiers' }];
  const before = botProfile(driver);
  assert.equal(tool.components[0], name);
  assert.equal(tool.removedComponents[0].type, 'repair_cost');
  tool.components.reverse();
  tool.removedComponents.reverse();
  assert.deepEqual(botProfile(driver), before);
  name.data.value = 'Other Axe';
  assert.notDeepEqual(botProfile(driver), before);
  name.data.value = 'Workshop Axe';
  tool.removedComponents.pop();
  assert.notDeepEqual(botProfile(driver), before);
});

test('approval binds the profile and server without exposing the account or inventory digests', async () => {
  const { profile, adapter, events, deps, preview } = rig();
  const account = 'tester@example.invalid';
  const data = await preview({ auth: 'microsoft', account });
  assert.ok(!JSON.stringify(data).includes(account));
  assert.ok(!JSON.stringify(data).includes(profile.inventory[0].digest));
  assert.ok(!JSON.stringify(data).includes(profile.uuid));
  const { approvalCode } = await preview();
  profile.inventory[0].slot = 1;
  await assert.rejects(
    handoff(adapter, undefined, { ...settings, run: true, approve: approvalCode }, deps),
    /Preview the handoff/,
  );
  profile.host = 'example.invalid';
  await assert.rejects(preview(), /127.0.0.1/);
  assert.deepEqual(events, []);
});

test('the temporary bot can join only between confirmed departures and closes before a rejoin', async () => {
  const { events, run } = rig();
  assert.equal((await run()).status, 'verified');
  assert.deepEqual(events, [
    'begin',
    'confirmed-client',
    'bot',
    'joined',
    'closed',
    'confirmed-bot',
    'return',
    'finish',
  ]);
});

test('a late Microsoft sign-in or wrong profile cannot open a socket', async () => {
  const { events, profile, run, deps } = rig();
  let delayed;
  deps.connect = async (_options, context) => {
    delayed = context.connect;
    throw new Error('Server connection timed out.');
  };
  await assert.rejects(run(), /connection timed out/);
  assert.equal(events.at(-1), 'finish');
  const selectedProfile = { name: profile.name, id: profile.uuid.replaceAll('-', '') };
  const client = {
    session: { selectedProfile },
    emit: (_event, error) => {
      throw error;
    },
    setSocket: (socket) => events.push(socket),
  };
  // Even a successful sign-in provider callback after the failed run cannot touch the client.
  await delayed({
    get session() {
      throw new Error('Unexpected late authentication.');
    },
  });
  const stop = new AbortController();
  const open = ({ host, port }) => `${host}:${port}`;
  const connect = () => handoffSocket(profile, 'microsoft', stop.signal, async () => ({ phase: 'BOT' }), open);
  const dial = connect();
  await dial(client);
  await dial(client);
  assert.equal(events.filter((e) => e === '127.0.0.1:25565').length, 1);
  selectedProfile.id = 'different';
  await assert.rejects(connect()(client), /different Minecraft profile/);
  stop.abort();
  await connect()(client);
  assert.equal(events.filter((e) => e === '127.0.0.1:25565').length, 1);
});

test('a takeover before the next heartbeat or during the final ticket check prevents a login', async () => {
  for (const fault of ['cancelled', 'returning', 'abort']) {
    const { profile } = rig();
    const stop = new AbortController();
    const events = [];
    const client = {
      session: { selectedProfile: { name: profile.name, id: profile.uuid } },
      emit(event, error) {
        events.push([event, error.message]);
      },
      setSocket() {
        events.push('socket');
      },
    };
    const poll = async () => {
      events.push('checked');
      assert.equal(stop.signal.aborted, false);
      if (fault === 'cancelled') throw new Error('F8 cancelled the ticket.');
      if (fault === 'returning') return { phase: 'RETURNING' };
      stop.abort();
      return { phase: 'BOT' };
    };
    const dial = handoffSocket(profile, 'microsoft', stop.signal, poll, () => events.push('opened'));
    await dial(client);
    await dial(client);
    assert.deepEqual(
      events,
      fault === 'abort'
        ? ['checked']
        : [
            'checked',
            ['error', fault === 'cancelled' ? 'F8 cancelled the ticket.' : 'The bot is no longer authorized to join.'],
          ],
    );
  }
});

test('offline handoff refuses an address that resolves outside loopback', async () => {
  const { profile, preview } = rig();
  profile.endpoint.host = '192.0.2.1';
  await assert.rejects(preview(), /127.0.0.1/);
});

test('a missing departure, wrong player, failed close or early takeover never tells the client to rejoin', async () => {
  for (const fault of ['unconfirmed', 'uuid', 'dimension', 'close', 'takeover']) {
    const { driver, deps, events, run } = rig();
    if (fault === 'unconfirmed')
      deps.confirm = async () => {
        throw new Error('Absent confirmation.');
      };
    if (fault === 'uuid') driver.bot.player.uuid = 'different';
    if (fault === 'dimension') driver.dimension = () => 'minecraft:the_nether';
    if (fault === 'close') driver.close = async () => {};
    if (fault === 'takeover') {
      const stop = new AbortController();
      deps.signal = stop.signal;
      deps.confirm = async () => stop.abort(new Error('F8'));
    }
    await assert.rejects(run(), /Never join twice/);
    assert.ok(!events.includes('return'), fault);
    if (['unconfirmed', 'takeover'].includes(fault)) assert.ok(!events.includes('joined'), fault);
    if (['uuid', 'dimension'].includes(fault)) assert.ok(events.includes('closed'), fault);
    assert.equal(events.at(-1), 'finish');
  }
});

test('an unsafe start refuses the transfer before asking the player to disconnect', async () => {
  const goal = 'Guard for 5 seconds';
  const { adapter, preview, deps, state, events } = rig();
  const { approvalCode } = await preview(settings, goal);
  state.player.health = 11;
  await assert.rejects(preview(), /Move to safety/);
  await assert.rejects(preview(settings, goal), /Move to safety/);
  state.player.health = 20;
  state.player.hunger = 6;
  await assert.rejects(
    handoff(adapter, goal, { ...settings, run: true, approve: approvalCode }, deps),
    /Move to safety/,
  );
  state.player.hunger = 20;
  state.threats = [{ distance: 4, visible: true }];
  await assert.rejects(
    handoff(adapter, goal, { ...settings, run: true, approve: approvalCode }, deps),
    /Move to safety/,
  );
  assert.deepEqual(events, []);
});

test('a rejected heartbeat during a chore cancels the task, closes the bot and never issues a return', async () => {
  const { driver, adapter, events, state, run } = rig();
  Object.assign(driver, {
    homes: {},
    identity: () => state.player.uuid,
    stop() {},
    observe: () =>
      structuredClone({ connected: true, player: state.player, inventory: state.inventory, home: state.home }),
    execute(action) {
      events.push(action.type);
      if (action.type === 'home') return;
      assert.equal(action.type, 'inspect_blocks');
      return {
        blocks: action.cells.map((p) => {
          const solid = p.y === 63 || p.y === 67;
          return { ...p, name: solid ? 'minecraft:stone' : 'minecraft:air', solid };
        }),
      };
    },
  });
  const request = adapter.request.bind(adapter);
  adapter.request = async (path, body) => {
    if (body.action === 'poll' && events.includes('inspect_blocks')) throw new Error('Handoff stopped by F8.');
    return request(path, body);
  };
  await assert.rejects(run('Guard for 8 seconds'), /Handoff stopped by F8/);
  assert.deepEqual(events, [
    'begin',
    'confirmed-client',
    'bot',
    'joined',
    'home',
    'inspect_blocks',
    'closed',
    'finish',
  ]);
});

test('a dimension change after the last matching profile invalidates the return', async () => {
  const { adapter, events, run } = rig();
  const observe = adapter.observe.bind(adapter);
  adapter.observe = async () => {
    const state = await observe();
    if (events.includes('return')) state.player.dimension = 'minecraft:the_nether';
    return state;
  };
  await assert.rejects(run(), /back in control/);
  assert.equal(events.at(-1), 'finish');
});

test('a different server behind the same name cannot be verified on return', async () => {
  const { adapter, events, run, profile } = rig();
  const request = adapter.request.bind(adapter);
  adapter.request = async (path, body) => {
    const reply = await request(path, body);
    if (body.action === 'poll' && reply.phase === 'RETURNING')
      return { ...reply, profile: { ...profile, endpoint: { ...profile.endpoint, port: 25566 } } };
    return reply;
  };
  await assert.rejects(run(), /address or port changed on return/);
  assert.equal(events.at(-1), 'finish');
});

test('a returning inventory mismatch identifies changed slots and leaves the player in game', async (t) => {
  const { adapter, events, run, profile } = rig();
  // Advance only the wall clock used by the matching deadline, after the rejoin.
  t.mock.timers.enable({ apis: ['Date'] });
  const request = adapter.request.bind(adapter);
  adapter.request = async (path, body) => {
    const reply = await request(path, body);
    if (body.action === 'poll' && reply.phase === 'RETURNING') {
      t.mock.timers.tick(11000);
      return { ...reply, profile: { ...profile, inventory: [{ ...profile.inventory[0], slot: 40 }] } };
    }
    return reply;
  };
  await assert.rejects(run(), (error) => {
    assert.match(error.message, /returning client.*slots: 0, 40.*stay in the game/);
    assert.ok(!error.message.includes(profile.inventory[0].digest));
    assert.doesNotMatch(error.message, /Keep the bot stopped/);
    return true;
  });
  assert.deepEqual(events.slice(-4), ['closed', 'confirmed-bot', 'return', 'finish']);
});
