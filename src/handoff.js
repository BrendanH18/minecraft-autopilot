import { createHash, randomBytes } from 'node:crypto';
import { createConnection, isIP } from 'node:net';
import { createInterface } from 'node:readline/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { FabricAdapter } from './fabric-adapter.js';
import { Harness } from './harness.js';
import { assertPlayable } from './protocol.js';
import { approvalCode, planTask } from './task-plan.js';
import { requireSafeStart, runTask } from './tasks.js';

const api = '/v1/handoff';
const version = '1.21.1';
const departureTimeout = 3 * 60_000;
const returnTimeout = 30 * 60_000;

// Fabric numbers the main inventory, armor and offhand from 0 to 40. Mineflayer numbers
// slots in the player screen, with the crafting grid first and the hotbar near the end.
function playerSlot(index) {
  if (index < 9) return 44 - index;
  if (index < 36) return index;
  if (index < 45) return index - 36;
  return 40;
}

// The order of a stack's component changes can differ after a save and
// reload. Sort by protocol type ID, as Fabric does. All 1.21.1 component
// IDs fit in one VarInt byte. Preserve the order of lists inside values.
function orderedChanges(proto, components) {
  if (components.length < 2) return components;
  const key = (entry) => proto.createPacketBuffer('SlotComponentType', entry.type);
  return [...components].sort((a, b) => Buffer.compare(key(a), key(b)));
}

export function botProfile(driver) {
  const { bot, options } = driver;
  const inventory = bot.inventory;
  if (!driver.connected || !bot.player?.uuid || !bot.game?.dimension || bot.health <= 0)
    throw new Error('The bot lost the character.');
  if (
    bot.version !== version ||
    inventory?.slots?.length !== 46 ||
    bot.currentWindow ||
    inventory.selectedItem ||
    inventory.slots.slice(0, 5).some(Boolean)
  )
    throw new Error('Expected the vanilla 1.21.1 player inventory with an empty cursor and crafting grid.');
  const slots = [];
  for (const [index, stack] of inventory.slots.entries()) {
    if (!stack) continue;
    const wire = stack.constructor.toNotch(stack);
    const { proto } = bot._client.serializer;
    wire.components = orderedChanges(proto, wire.components);
    wire.removeComponents = orderedChanges(proto, wire.removeComponents);
    const raw = proto.createPacketBuffer('Slot', wire);
    slots.push({ slot: playerSlot(index), digest: createHash('sha256').update(raw).digest('hex') });
  }
  return {
    host: options.host,
    port: options.port,
    name: bot.username,
    uuid: bot.player.uuid,
    dimension: driver.dimension(),
    inventory: slots.sort((a, b) => a.slot - b.slot),
  };
}

function checkIdentity(current, expected) {
  if (
    current.host !== expected.host ||
    current.port !== expected.port ||
    current.uuid !== expected.uuid ||
    current.name !== expected.name ||
    current.dimension !== expected.dimension
  )
    throw new Error('Server, player UUID, profile name or dimension changed during handoff.');
}

async function matchProfile(read, expected, signal, label) {
  // The spawn and inventory packets can arrive on different ticks. Never accept a partial first read.
  const until = Date.now() + 10_000;
  let matches = 0,
    last;
  do {
    signal.throwIfAborted();
    const profile = await read();
    if (profile) {
      checkIdentity(profile, expected);
      last = profile.inventory;
      matches = isDeepStrictEqual(last, expected.inventory) ? matches + 1 : 0;
      if (matches >= 2) return;
    } else matches = 0;
    await delay(250, undefined, { signal });
  } while (Date.now() < until);
  const digests = (slots) => new Map(slots.map(({ slot, digest }) => [slot, digest]));
  const before = digests(expected.inventory);
  const after = digests(last ?? []);
  const differences = last
    ? [...new Set([...before.keys(), ...after.keys()])]
        .filter((slot) => before.get(slot) !== after.get(slot))
        .sort((a, b) => a - b)
    : [];
  const details = differences.length ? ` Changed player slots: ${differences.join(', ')}.` : '';
  throw new Error(`Could not verify every inventory slot and item component on the ${label}.${details}`);
}

export async function confirmDeparture(stage, signal, log, input = process.stdin) {
  const code = randomBytes(3).toString('hex');
  if (input.readableEnded || input.destroyed) throw new Error('Confirmation input is closed.');
  const prompt = createInterface({ input, terminal: false });
  const closed = new AbortController();
  prompt.once('close', () => closed.abort(new Error('Confirmation input is closed.')));
  const timeout = stage === 'bot' ? returnTimeout : departureTimeout;
  const deadline = AbortSignal.any([signal, closed.signal, AbortSignal.timeout(timeout)]);
  try {
    log(
      `Check the server log for the ${stage} departure and run list. You have ${timeout / 60_000} minutes. Only after the player is absent, type left ${code}`,
    );
    const answer = await prompt.question('', { signal: deadline });
    if (answer.trim() !== `left ${code}`) throw new Error('Server departure was not confirmed.');
  } catch (error) {
    throw deadline.aborted ? deadline.reason : error;
  } finally {
    prompt.close();
  }
}

// Microsoft sign-in can finish *after* the bot's spawn timeout or F8. minecraft-protocol
// calls connect after authentication. Gate the actual socket too, before sending a login.
export function handoffSocket(profile, auth, signal, poll, open = createConnection) {
  let used = false;
  return async (client) => {
    if (used || signal.aborted) return;
    used = true;
    try {
      if (auth === 'microsoft') {
        const selected = client.session?.selectedProfile;
        if (
          !selected?.id ||
          selected.name !== profile.name ||
          selected.id.replaceAll('-', '').toLowerCase() !== profile.uuid.replaceAll('-', '').toLowerCase()
        )
          throw new Error('Microsoft signed in to a different Minecraft profile. No connection was opened.');
      }
      // A takeover during device sign-in can precede the next heartbeat. Ask the
      // game for a fresh decision here, without reusing an in-flight heartbeat.
      if ((await poll()).phase !== 'BOT') throw new Error('The bot is no longer authorized to join.');
      if (signal.aborted) return;
      const { host, port } = profile.endpoint;
      client.setSocket(open({ host, port, signal }));
    } catch (error) {
      // minecraft-protocol does not await the callback. Route failures to the
      // existing connection error listener instead of rejecting its promise.
      if (!signal.aborted) client.emit('error', error);
    }
  };
}

async function connectBot(options, context) {
  const { MineflayerDriver } = await import('./mineflayer-driver.js');
  return MineflayerDriver.connect(options, context);
}

// Keep the temporary bot private. Only this one approved task can reach its in-process harness.
async function runApprovedTask(driver, plan, goal, options, signal, progress) {
  driver.homes[driver.identity()] = { ...plan.area.home };
  const harness = new Harness(driver);
  const adapter = new FabricAdapter();
  adapter.request = async (path, body, signal) => {
    signal?.throwIfAborted();
    return harness.request(path, body);
  };
  try {
    const approved = { ...plan, controlEpoch: harness.controlEpoch };
    const report = await runTask(adapter, goal, options, { approved, signal, progress });
    const { plan: _plan, manualControl: released, ...receipt } = report;
    signal.throwIfAborted();
    if (!released) throw new Error('The last bot action is still settling.');
    const final = botProfile(driver);
    await matchProfile(() => botProfile(driver), final, signal, 'departing bot');
    return { task: { ...receipt, released }, final };
  } finally {
    await adapter.close();
    await harness.close();
  }
}

async function waitFor(check, signal, description, timeout) {
  const until = Date.now() + timeout;
  do {
    signal.throwIfAborted();
    const result = await check();
    if (result) return result;
    await delay(400, undefined, { signal });
  } while (Date.now() < until);
  throw new Error(`Timed out waiting for ${description}.`);
}

// The player must confirm the server-side departure separately. A local socket closing alone
// cannot prove that an online-mode server has already persisted and released that account.
export async function handoff(
  adapter,
  goal,
  options,
  { signal: outer, log = console.error, confirm = confirmDeparture, connect = connectBot } = {},
) {
  outer?.throwIfAborted();
  const state = await adapter.observe();
  assertPlayable(state);
  if (state.backend !== 'fabric' || state.mode !== 'manual' || state.stopping)
    throw new Error('Start with manual control in the attached Fabric game on a dedicated server.');
  requireSafeStart(state);
  const { profile, controlEpoch } = await adapter.request(api, { action: 'preview' }, outer);
  if (
    !profile ||
    !controlEpoch ||
    state.controlEpoch !== controlEpoch ||
    state.player?.uuid !== profile.uuid ||
    state.player.dimension !== profile.dimension
  )
    throw new Error('Character changed during preview. Try again.');
  const { host, port } = profile;
  const auth = options.auth ?? 'microsoft';
  const peer = profile.endpoint;
  if (!peer || !isIP(peer.host) || !Number.isInteger(peer.port) || peer.port < 1 || peer.port > 65535)
    throw new Error('Cannot verify the current server connection. Use a matching Fabric mod.');
  if (
    !['microsoft', 'offline'].includes(auth) ||
    (auth === 'offline' && (host !== '127.0.0.1' || peer.host !== '127.0.0.1'))
  )
    throw new Error('Offline handoff is only available on a local 127.0.0.1 test server.');
  const account = auth === 'offline' ? profile.name : options.account;
  if (!account) throw new Error('Choose the same Microsoft account with MC_AGENT_ACCOUNT or --account.');
  if (!profile.inventory.length) throw new Error('Carry at least one item so the inventory can be verified.');
  const plan = goal ? planTask(goal, options, state) : null;
  const code = approvalCode({ profile, auth, account, controlEpoch, plan });
  if (!options.run) {
    const { player: _player, ...summary } = plan ?? {};
    return {
      status: 'preview',
      server: { host, port, version, auth },
      occupiedSlots: profile.inventory.length,
      task: plan ? summary : null,
      approvalCode: code,
      startWith: `--run --approve ${code}`,
      instructions: 'Keep Minecraft open. You will need the server console to confirm both departures.',
    };
  }
  if (code !== options.approve)
    throw new Error('Preview the handoff again. Use --run --approve with the current code.');
  const started = await adapter.request(api, { action: 'begin', controlEpoch }, outer);
  if (!started.ticket) throw new Error('No handoff ticket was issued. Stay in the game.');
  const lost = new AbortController();
  const signal = outer ? AbortSignal.any([outer, lost.signal]) : lost.signal;
  const request = (action) => adapter.request(api, { action, ticket: started.ticket }, signal);
  const poll = () => request('poll');
  let pending, driver, task;
  let recovery =
    'Stay in the game if still connected. If disconnected, check the server log and list before rejoining. Never join twice.';
  const heartbeat = setInterval(() => {
    if (!pending && !signal.aborted)
      pending = poll()
        .catch((error) => lost.abort(error))
        .finally(() => {
          pending = null;
        });
  }, 750);
  heartbeat.unref();
  try {
    if (!isDeepStrictEqual(started.profile, profile)) throw new Error('Inventory or player changed. Preview again.');
    log(
      'Disconnect in Minecraft now. You have 3 minutes. Stay in the multiplayer menu with Minecraft open. Use F8 to cancel.',
    );
    await waitFor(
      async () => (await poll()).phase === 'OFFLINE',
      signal,
      'the game connection to close',
      departureTimeout,
    );
    await confirm('client', signal, log);
    signal.throwIfAborted();
    if ((await request('bot')).phase !== 'BOT') throw new Error('Client departure was interrupted.');
    recovery = 'Keep the bot stopped. Check the server log and list before joining manually. Never join twice.';
    log('Connecting the bot. Stay in the menu until the return prompt.');
    driver = await connect(
      { host, port, version, auth, account },
      { signal, log, connect: handoffSocket(profile, auth, signal, poll) },
    );
    await matchProfile(() => botProfile(driver), profile, signal, 'bot');
    log('Bot identity and inventory verified.');
    let final = profile;
    if (plan) {
      ({ task, final } = await runApprovedTask(driver, plan, goal, options, signal, log));
      signal.throwIfAborted();
      checkIdentity(final, profile);
      log(task.status === 'verified' ? 'Chore verified.' : `Chore stopped. ${task.reason}`);
    }
    await driver.close();
    if (driver.connected || !driver.bot._client.ended) throw new Error('Could not confirm the bot connection closed.');
    recovery =
      'The bot disconnected. Confirm its departure in the server log and list before rejoining manually. Never join twice.';
    await confirm('bot', signal, log);
    signal.throwIfAborted();
    if ((await request('return')).phase !== 'RETURNING') throw new Error('Could not prepare the return.');
    recovery =
      'The bot has left. If already connected, stay in the game and check your character. Otherwise rejoin the original server manually.';
    log('Rejoin the same server now. You have 30 minutes. Wait for the inventory check before playing.');
    await waitFor(async () => (await poll()).profile, signal, 'the Fabric player to rejoin', returnTimeout);
    await matchProfile(
      async () => {
        const current = (await poll()).profile;
        if (current && !isDeepStrictEqual(current.endpoint, peer))
          throw new Error('The connected server address or port changed on return.');
        return current;
      },
      final,
      signal,
      'returning client',
    );
    const state = await adapter.observe();
    signal.throwIfAborted();
    if (
      !state.connected ||
      state.mode !== 'manual' ||
      state.stopping ||
      state.player?.uuid !== profile.uuid ||
      state.player.dimension !== profile.dimension
    )
      throw new Error('Could not confirm that the player is back in control.');
    return {
      status: task?.status ?? 'verified',
      manualControl: true,
      botDisconnected: true,
      identityVerified: true,
      inventoryVerified: true,
      ...(task && { task }),
    };
  } catch (error) {
    const reason = signal.aborted ? signal.reason : error;
    const message = reason?.name === 'TimeoutError' ? 'Handoff timed out.' : reason.message;
    throw new Error(`${message} ${recovery} Check inventory, storage and any partial work before retrying.`);
  } finally {
    clearInterval(heartbeat);
    // A failed connect can leave the sign-in provider running with a pending callback.
    lost.abort(new Error('This handoff has ended.'));
    await pending;
    await driver?.close().catch(() => {});
    await adapter.request(api, { action: 'finish', ticket: started.ticket }).catch(() => {});
  }
}
