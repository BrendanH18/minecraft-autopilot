import { randomUUID } from 'node:crypto';
import mineflayer from 'mineflayer';
import pathfinderPackage from 'mineflayer-pathfinder';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { dataDirectory, writePrivateJson } from './config.js';
import { Vec3 } from 'vec3';
import { OperationGate } from './operation-gate.js';
import { blockOf, editable, harvestCells, insideWalk, sameBlock, smeltingStock } from './task-area.js';
import { RECIPES, craftsFor, describeMissing, planCraft } from './recipes.js';
import { SMELT_STALL_MS, SMELTS, planSmelt, smeltMessages, smeltRoom } from './smelting.js';
import { BUILD_CONFIRM_MS, buildMessages, overlapsPlayer, planBuild } from './building.js';
import { escapingMessage, ProgressWatch, returnStuckMessage, StuckError, safeStep, yawToward } from './stuck-watch.js';

const { pathfinder, Movements, goals } = pathfinderPackage;
const COLLECT_BLOCKS = new Set([
  'oak_log',
  'birch_log',
  'spruce_log',
  'jungle_log',
  'acacia_log',
  'dark_oak_log',
  'cherry_log',
  'mangrove_log',
  'dirt',
  'cobblestone',
  'sand',
]);
// Nearby blocks reported per kind in observations, as the Fabric mod reports them.
const BLOCKS_PER_KIND = 3;
const EATING_BACKOFF_MS = 10_000;
const FAILED_EATING = 'Could not eat.';
const SAFE_FOOD = new Set([
  'bread',
  'apple',
  'golden_carrot',
  'carrot',
  'baked_potato',
  'cooked_beef',
  'cooked_porkchop',
  'cooked_chicken',
  'cooked_mutton',
  'cooked_rabbit',
  'cooked_cod',
  'cooked_salmon',
  'melon_slice',
  'beetroot',
]);
const CONTAINERS = new Set(['chest', 'trapped_chest', 'barrel']);
const AIR = new Set(['air', 'cave_air', 'void_air']);
const USABLE_SUPPORT = new Set([...CONTAINERS, 'crafting_table', 'furnace', 'blast_furnace', 'smoker']);
// Furnace window slots.
const FURNACE_INPUT = 0;
const FURNACE_FUEL = 1;
const FURNACE_OUTPUT = 2;
// Neighbours of the player's feet block tried for a crafting table or furnace, sides before corners.
const BESIDE = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1],
  [1, 1],
  [-1, 1],
  [-1, -1],
  [1, -1],
];
const CLOCKWISE = { north: 'east', east: 'south', south: 'west', west: 'north' };
const OFFSETS = { north: [0, 0, -1], east: [1, 0, 0], south: [0, 0, 1], west: [-1, 0, 0] };
// Saving a home re-reads the file, so homes another session saved since this one connected are kept (#127).
// Only a missing file counts as empty; an unreadable one is refused rather than overwritten.
async function readHomesForSave(path) {
  let homes;
  try {
    homes = JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw new Error(`Cannot save the home: ${path} could not be read (${error.message}); fix or remove it.`);
  }
  if (homes === null || typeof homes !== 'object' || Array.isArray(homes))
    throw new Error(`Cannot save the home: ${path} does not hold a map of homes; fix or remove it.`);
  return homes;
}
// Contents of an open container window, one entry per item name.
function windowContents(window) {
  const items = {};
  for (const item of window.containerItems())
    items[`minecraft:${item.name}`] = (items[`minecraft:${item.name}`] || 0) + item.count;
  return Object.entries(items).map(([name, count]) => ({ name, count }));
}
// A deposit that reached an open window reports where it went, even when it fails, so items moved before the failure are attributable.
// A new error, so abort reasons shared with later actions never carry this container.
const withContainer = (error, container) =>
  container && error instanceof Error && !error.container
    ? Object.assign(new Error(error.message, { cause: error }), { container })
    : error;
// A smelt or build that an abort stopped says what it had done. A new error for the same reason as above; the harness
// appends `progress` to the reason the job ended, and reports a build's `placed` cells.
const withProgress = (error, progress, placed) =>
  progress && error instanceof Error && !error.progress
    ? Object.assign(
        new Error(error.message, { cause: error }),
        error.container && { container: error.container },
        Array.isArray(placed) && { placed },
        { progress },
      )
    : error;
// Blocks with a screen or a use of their own: clicking one with a block in hand uses it instead of placing against it.
const INTERACTIVE = new Set([
  ...USABLE_SUPPORT,
  'ender_chest',
  'dispenser',
  'dropper',
  'crafter',
  'note_block',
  'jukebox',
  'loom',
  'cartography_table',
  'smithing_table',
  'respawn_anchor',
  'chiseled_bookshelf',
  'beehive',
  'bee_nest',
  'command_block',
  'chain_command_block',
  'repeating_command_block',
  'structure_block',
  'jigsaw',
]);
// A build's reach, from the eyes to a cell's centre. The server allows 5.5 blocks to the clicked block's nearest
// point; the walk aims for 4 so a stop up to 0.35 blocks off the path's last node is still well within reach.
const BUILD_REACH = 4.5;
const BUILD_WALK_REACH = 4;
const eyeDistance = (position, cell) =>
  Math.hypot(position.x - (cell.x + 0.5), position.y + 1.62 - (cell.y + 0.5), position.z - (cell.z + 0.5));
const cellKey = ({ x, y, z }) => `${x},${y},${z}`;
const toVec3 = ({ x, y, z }) => new Vec3(x, y, z);
/**
 * A pathfinder goal for building one cell: a standing node within reach whose hitbox stays clear of the cell, even
 * from 0.35 blocks off the node's centre, where the pathfinder may stop.
 */
class BuildSpot extends (goals.Goal ?? class {}) {
  constructor(cell) {
    super();
    this.cell = cell;
    Object.assign(this, { x: cell.x, y: cell.y, z: cell.z });
  }
  heuristic(node) {
    return Math.hypot(node.x - this.x, node.z - this.z) + Math.abs(node.y - this.y);
  }
  isEnd(node) {
    const { cell } = this;
    const centre = { x: node.x + 0.5, y: node.y, z: node.z + 0.5 };
    const near = 0.3 + 0.35;
    const overlaps =
      cell.x < centre.x + near &&
      cell.x + 1 > centre.x - near &&
      cell.z < centre.z + near &&
      cell.z + 1 > centre.z - near &&
      cell.y < centre.y + 1.8 &&
      cell.y + 1 > centre.y;
    return !overlaps && eyeDistance(centre, cell) <= BUILD_WALK_REACH;
  }
  hasChanged() {
    return false;
  }
  isValid() {
    return true;
  }
}
// Room for an item in the 36 main slots of an open window. bot.inventory only catches up when the window closes.
function windowRoom(window, type, stackSize) {
  let room = 0;
  for (let slot = window.inventoryStart; slot < window.inventoryEnd; slot++) {
    const item = window.slots[slot];
    if (!item) room += stackSize;
    else if (item.type === type) room += Math.max(0, stackSize - item.count);
  }
  return room;
}
const HOSTILES = new Set([
  'zombie',
  'husk',
  'drowned',
  'skeleton',
  'stray',
  'wither_skeleton',
  'creeper',
  'spider',
  'cave_spider',
  'endermite',
  'silverfish',
  'witch',
  'pillager',
  'vindicator',
  'evoker',
  'ravager',
  'guardian',
  'elder_guardian',
  'blaze',
  'ghast',
  'magma_cube',
  'slime',
  'phantom',
  'warden',
]);

export class MineflayerDriver {
  constructor(bot, options, homes, homesFile) {
    this.bot = bot;
    this.options = options;
    this.homes = homes;
    this.homesFile = homesFile;
    // Last contents this session read from each opened container, per world/player/dimension.
    this.containers = {};
    this.connected = true;
    this.lastError = null;
    this.survival = 'Ready';
    this.activeAction = false;
    this.idleController = null;
    this.idleTask = null;
    this.lastRetreat = 0;
    // As in the Fabric mod: after food use fails, automatic eating waits so it cannot defer a retreat indefinitely.
    this.eatingRetryAt = 0;
    this.operations = new OperationGate();
    this.controlController = null;
    this.controlIdentity = null;
    this.movements = new Movements(bot);
    this.movements.canDig = false;
    this.area = null;
    this.movements.exclusionAreasStep.push((block) =>
      this.area && !insideWalk(this.area, block.position) ? Infinity : 0,
    );
    bot.on('move', () => {
      if (this.area && this.controlController && !insideWalk(this.area, this.bot.entity?.position)) {
        this.controlController.abort(new Error('Reached the task boundary.'));
        this.stop();
      }
    });
    // Collection already permits breaking blocks; it may dig back out of the pits it creates.
    this.collectMovements = new Movements(bot);
    for (const movements of [this.movements, this.collectMovements]) {
      movements.allow1by1towers = false;
      movements.allowParkour = false;
      movements.allowSprinting = false;
      // Disabling towers still lets pathfinder spend dirt and cobblestone on steps and bridges.
      movements.scafoldingBlocks = [];
    }
    bot.pathfinder.setMovements(this.movements);
    bot.on('end', (reason) => {
      this.connected = false;
      this.lastError = String(reason || 'Disconnected');
      this.controlController?.abort(new Error(this.lastError));
    });
    bot.on('kicked', (reason) => {
      this.connected = false;
      this.lastError = typeof reason === 'string' ? reason : JSON.stringify(reason);
      this.controlController?.abort(new Error('Disconnected.'));
    });
    bot.on('error', (error) => {
      this.lastError = error.message;
    });
    bot.on('death', () => this.controlController?.abort(new Error('Player died.')));
    this.containerTimeoutMs = 5000;
    // How long an open furnace may produce nothing new before a smelt fails; tests shorten it.
    this.smeltStallMs = SMELT_STALL_MS;
    // How often an open furnace is checked for output.
    this.smeltPollMs = 100;
    // How long a build waits for the server to show a placed block, and how often it looks; tests shorten them.
    this.buildConfirmMs = BUILD_CONFIRM_MS;
    this.buildPollMs = 50;
    this.navigationNotice = null;
    // Stuck detection budgets (src/stuck-watch.js); tests shorten them.
    this.stuckTiming = {};
    bot.on('game', () => {
      if (this.controlIdentity && this.identity() !== this.controlIdentity)
        this.controlController?.abort(new Error('World or dimension changed.'));
    });
  }

  static async connect(
    options,
    { log = console.error, timeoutMs = 120_000, storageDirectory = dataDirectory, signal, connect } = {},
  ) {
    signal?.throwIfAborted();
    const profilesFolder = join(storageDirectory, 'auth');
    await mkdir(profilesFolder, { recursive: true, mode: 0o700 });
    signal?.throwIfAborted();
    const bot = mineflayer.createBot({
      host: options.host,
      port: options.port,
      username: options.account,
      auth: options.auth,
      version: options.version,
      ...(connect && { connect }),
      profilesFolder,
      respawn: false,
      logErrors: false, // Logged below to stderr; mineflayer would print raw errors to stdout.
      hideErrors: true, // Also keep minecraft-protocol's partial-packet dumps out of CLI JSON.
      onMsaCode: (code) => log(`Microsoft sign-in: open ${code.verification_uri} and enter ${code.user_code}`),
    });
    bot.loadPlugin(pathfinder);
    // Keep error listeners installed throughout authentication and shutdown.
    bot.on('error', (error) => log(`Minecraft connection: ${error.message}`));
    try {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => finish(new Error('Server connection timed out.')), timeoutMs);
        const onSpawn = () => finish();
        const onError = (error) => finish(error);
        const onEnd = (reason) => finish(new Error(`Disconnected before spawning: ${reason}`));
        const onKicked = (reason) => finish(new Error(`Server rejected the connection: ${JSON.stringify(reason)}`));
        const onAbort = () => finish(signal.reason);
        // Mineflayer never emits spawn for a character that joins dead, and this bot does not respawn on its own.
        const onDeath = () =>
          finish(
            new Error(
              'This character is dead. Respawn it in your regular Minecraft client, disconnect, then try again.',
            ),
          );
        function finish(error) {
          clearTimeout(timer);
          bot.off('spawn', onSpawn);
          bot.off('error', onError);
          bot.off('end', onEnd);
          bot.off('kicked', onKicked);
          bot.off('death', onDeath);
          signal?.removeEventListener('abort', onAbort);
          if (error) reject(error);
          else resolve();
        }
        bot.once('spawn', onSpawn);
        bot.once('error', onError);
        bot.once('end', onEnd);
        bot.once('kicked', onKicked);
        bot.once('death', onDeath);
        signal?.addEventListener('abort', onAbort, { once: true });
        if (signal?.aborted) onAbort();
      });
      const homesFile = join(storageDirectory, 'server-homes.json');
      let homes = {};
      try {
        homes = JSON.parse(await readFile(homesFile, 'utf8'));
      } catch {}
      return new MineflayerDriver(bot, options, homes, homesFile);
    } catch (error) {
      // Ending an already closed connection arms a 30-second close timer that keeps the CLI alive.
      if (!bot._client.ended) bot.quit();
      throw error;
    }
  }

  identity() {
    return `${this.options.host}:${this.options.port}|${this.bot.player?.uuid || this.bot._client.uuid}|${this.bot.game.dimension}`;
  }
  dimension() {
    const dimension = this.bot.game.dimension;
    return dimension?.includes(':') ? dimension : `minecraft:${dimension}`;
  }
  healthState() {
    return { connected: this.connected, player: { health: this.bot.health, position: this.bot.entity?.position } };
  }
  isBusy() {
    return this.activeAction || !!this.idleTask || this.operations.busy;
  }

  setControlled(controlled, area = null) {
    this.area = area;
    clearInterval(this.idleTimer);
    if (!controlled) {
      this.controlController?.abort(new Error('Control released.'));
      this.controlController = null;
      this.controlIdentity = null;
      this.idleController?.abort(new Error('Control released.'));
      return;
    }
    this.controlController = new AbortController();
    this.controlIdentity = this.identity();
    this.idleTimer = setInterval(() => {
      if (!this.controlController || this.controlController.signal.aborted || this.identity() !== this.controlIdentity)
        return;
      if (this.isBusy() || !this.connected || this.bot.health <= 0) return;
      const controller = (this.idleController = new AbortController());
      const signal = AbortSignal.any([controller.signal, this.controlController.signal]);
      const home = this.homes[this.identity()];
      let behavior;
      // Task sessions feed between steps and during a shelter watch. Starting another
      // idle meal here races the task's next request. Active actions keep their reflex.
      if (!this.area && this.wantsToEat()) {
        this.survival = 'Eating';
        behavior = () => this.eat(signal);
      } else if (this.bot.health <= 8 && home && Date.now() - this.lastRetreat > 10_000) {
        this.lastRetreat = Date.now();
        this.survival = 'Low health: retreating home';
        behavior = () => this.goTo(home, AbortSignal.any([signal, AbortSignal.timeout(60_000)]));
      }
      if (!behavior) return;
      this.idleTask = Promise.resolve()
        .then(() => {
          signal.throwIfAborted();
          return behavior();
        })
        .then(
          () => {
            this.survival = 'Ready';
          },
          (error) => {
            if (signal.aborted) this.survival = 'Survival response stopped.';
            // eat() reports its own failure ("Could not eat.").
            else if (this.survival !== FAILED_EATING) this.survival = `Survival response failed: ${error.message}`;
          },
        )
        .finally(() => {
          this.idleTask = null;
          this.idleController = null;
        });
    }, 250);
    this.idleTimer.unref();
  }

  // Treat a nearby mob as dangerous unless the client sees a wall in the way.
  visibleThreat(entity) {
    const { world, entity: player } = this.bot;
    if (!world?.raycast) return true;
    const eye = player.position.offset(0, 1.62, 0);
    const delta = entity.position.offset(0, (entity.height ?? 1.8) * 0.85, 0).minus(eye);
    const distance = delta.norm();
    return (
      distance < 0.01 || !world.raycast(eye, delta.normalize(), distance, (block) => block?.boundingBox === 'block')
    );
  }

  observe() {
    const bot = this.bot;
    if (!this.connected || !bot.entity)
      return { backend: 'mineflayer', connected: false, paused: false, error: this.lastError, player: null };
    // Crafting tables and furnaces are reported too, so a planner can see where table recipes and smelts will run.
    // Up to three of each kind, as Fabric reports them, nearest first: the nearest of all kinds together are
    // nearly always the dirt underfoot, which hid every log and table from the planner.
    const here = bot.entity.position;
    const positions = [...COLLECT_BLOCKS, 'crafting_table', 'furnace']
      .map((name) => bot.registry.blocksByName[name]?.id)
      .filter((id) => id !== undefined)
      .flatMap((id) => bot.findBlocks({ matching: id, maxDistance: 16, count: BLOCKS_PER_KIND }))
      .sort((a, b) => a.distanceTo(here) - b.distanceTo(here));
    return {
      backend: 'mineflayer',
      connected: true,
      timeOfDay: bot.time?.timeOfDay,
      paused: false,
      survival: this.survival,
      recovering: !!this.idleTask,
      player: {
        name: bot.username,
        uuid: bot.player?.uuid || bot._client.uuid,
        health: bot.health,
        hunger: bot.food,
        dimension: this.dimension(),
        position: { x: bot.entity.position.x, y: bot.entity.position.y, z: bot.entity.position.z },
      },
      inventory: bot.inventory
        .items()
        .map((item) => ({ slot: item.slot, name: `minecraft:${item.name}`, count: item.count })),
      home: this.homes[this.identity()] || null,
      threats: Object.values(bot.entities)
        .filter(
          (entity) =>
            entity.position && HOSTILES.has(entity.name) && entity.position.distanceTo(bot.entity.position) <= 16,
        )
        .slice(0, 16)
        .map((entity) => ({
          type: `minecraft:${entity.name}`,
          distance: entity.position.distanceTo(bot.entity.position),
          ...(this.area && { visible: this.visibleThreat(entity) }),
          x: entity.position.x,
          y: entity.position.y,
          z: entity.position.z,
        })),
      blocks: positions.map((position) => ({
        name: `minecraft:${bot.blockAt(position).name}`,
        x: position.x,
        y: position.y,
        z: position.z,
      })),
      containers: this.observeContainers(),
    };
  }

  // A double chest is one inventory; key it by its lower half so its contents are never counted twice.
  containerPosition(position) {
    const block = this.bot.blockAt(position);
    const { facing, type } = block?.getProperties?.() || {};
    if (!CLOCKWISE[facing] || !['left', 'right'].includes(type)) return position;
    const direction =
      type === 'left' ? CLOCKWISE[facing] : Object.keys(CLOCKWISE).find((key) => CLOCKWISE[key] === facing);
    const partner = position.offset(...OFFSETS[direction]);
    if (this.bot.blockAt(partner)?.name !== block.name) return position;
    return partner.x < position.x || partner.z < position.z ? partner : position;
  }

  nearbyContainers() {
    const ids = [...CONTAINERS]
      .map((name) => this.bot.registry.blocksByName[name]?.id)
      .filter((id) => id !== undefined);
    const found = new Map();
    for (const position of this.bot.findBlocks({ matching: ids, maxDistance: 16, count: 32 })) {
      const key = this.containerPosition(position);
      if (!found.has(key.toString())) found.set(key.toString(), { position: key, name: this.bot.blockAt(key).name });
    }
    return [...found.values()].sort(
      (a, b) => a.position.distanceTo(this.bot.entity.position) - b.position.distanceTo(this.bot.entity.position),
    );
  }

  containerMembers(position) {
    const canonical = this.containerPosition(position);
    const { facing, type } = this.bot.blockAt(canonical)?.getProperties?.() || {};
    const members = [canonical];
    if (CLOCKWISE[facing] && ['left', 'right'].includes(type)) {
      const direction =
        type === 'left' ? CLOCKWISE[facing] : Object.keys(CLOCKWISE).find((key) => CLOCKWISE[key] === facing);
      const partner = canonical.offset(...OFFSETS[direction]);
      if (this.bot.blockAt(partner)?.name === this.bot.blockAt(canonical)?.name) members.push(partner);
    }
    return members.map(({ x, y, z }) => ({ x, y, z }));
  }

  normalizeContainers() {
    const identity = this.identity();
    const normalized = {};
    for (const [oldKey, record] of Object.entries(this.containers[identity] || {})) {
      const candidates = new Map();
      for (const member of record.members || [record]) {
        const at = new Vec3(member.x, member.y, member.z);
        const block = this.bot.blockAt(at);
        // Preserve unloaded members until the world can confirm whether the container survived.
        if (block && `minecraft:${block.name}` !== record.name) continue;
        const position = this.containerPosition(at);
        candidates.set(position.toString(), position);
      }
      for (const [key, position] of candidates) {
        const previous = normalized[key];
        const sources = [
          ...new Map(
            [...(previous?.sources || []), ...(record.sources || [])].map((source) => [source.id, source]),
          ).values(),
        ];
        const totals = new Map();
        for (const source of sources)
          for (const item of source.items) totals.set(item.name, (totals.get(item.name) || 0) + item.count);
        const firstSeen = [...totals].map(([name, count]) => ({ name, count }));
        const members = this.containerMembers(position);
        const changed = previous || key !== oldKey || JSON.stringify(members) !== JSON.stringify(record.members);
        // Sources track historical baseline stock; members describe only the inventories shared right now.
        normalized[key] = {
          ...record,
          x: position.x,
          y: position.y,
          z: position.z,
          sources,
          members,
          firstSeen,
          items: changed ? null : record.items,
        };
      }
    }
    this.containers[identity] = normalized;
    return normalized;
  }

  observeContainers() {
    const known = this.normalizeContainers();
    // Forget a container that was broken or replaced; unloaded chunks (null) keep their last contents.
    for (const [key, record] of Object.entries(known)) {
      const block = this.bot.blockAt(new Vec3(record.x, record.y, record.z));
      if (block && `minecraft:${block.name}` !== record.name) delete known[key];
    }
    const unopened = this.nearbyContainers()
      .filter(({ position }) => !known[position.toString()])
      .slice(0, 8)
      .map(({ position, name }) => ({
        name: `minecraft:${name}`,
        x: position.x,
        y: position.y,
        z: position.z,
        items: null,
      }));
    return [...Object.values(known).map((record) => structuredClone(record)), ...unopened];
  }

  recordContainer(position, name, window) {
    const contents = windowContents(window);
    // Keep the slot information needed for the task preflight before combining equal ids.
    const slots = this.area ? window.containerItems() : null;
    const oakLogRoom =
      slots &&
      (window.inventoryStart - slots.length) * 64 +
        slots.reduce((room, stack) => {
          if (stack.name !== 'oak_log' || stack.components?.length || stack.removedComponents?.length || stack.nbt)
            return room;
          return room + Math.max(0, 64 - stack.count);
        }, 0);
    const known = this.normalizeContainers();
    position = this.containerPosition(position);
    const previous = known[position.toString()];
    // firstSeen is the contents before this session's first deposit, a baseline for independent verification.
    known[position.toString()] = {
      name: `minecraft:${name}`,
      x: position.x,
      y: position.y,
      z: position.z,
      items: contents,
      ...(slots && { oakLogRoom }),
      firstSeen: previous?.firstSeen ?? contents,
      observedAt: Date.now(),
      sources: previous?.sources ?? [{ id: randomUUID(), items: contents }],
      members: this.containerMembers(position),
    };
  }

  // Mineflayer cannot cancel an opening, and a blocked lid never answers, so stop waiting rather than hold the operation gate.
  // A window the server opens late performs no clicks, and the next opening replaces it.
  async openContainer(block) {
    const area = this.area;
    let timer;
    try {
      const window = await Promise.race([
        this.bot.openContainer(block),
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('The container did not open; something may be blocking its lid.')),
            this.containerTimeoutMs,
          );
        }),
      ]);
      if (
        area &&
        (window.inventoryStart !== 27 ||
          !sameBlock(block.position, area.storage) ||
          this.containerMembers(block.position).length !== 1)
      ) {
        window.close();
        throw new Error('The selected single container changed before opening.');
      }
      return window;
    } finally {
      clearTimeout(timer);
    }
  }

  stop() {
    this.bot.pathfinder.setGoal(null);
    this.bot.clearControlStates();
    // clearControlStates leaves a pressed jump queued for the next physics tick.
    this.bot.jumpQueued = false;
    this.bot.deactivateItem();
    this.bot.stopDigging();
  }

  cancelActivities(message) {
    this.idleController?.abort(new Error(message));
    this.stop();
  }

  async abortable(operation, signal) {
    return this.operations.run(operation, signal, () => this.stop());
  }

  /** Hungry, holding safe food, and not backing off after a failed attempt. */
  wantsToEat() {
    return (
      this.bot.food <= 16 &&
      Date.now() >= this.eatingRetryAt &&
      this.bot.inventory.items().some((item) => SAFE_FOOD.has(item.name))
    );
  }

  async eat(signal) {
    if (this.bot.food >= 20) return;
    const food = this.bot.inventory.items().find((item) => SAFE_FOOD.has(item.name));
    if (!food) throw new Error('No supported food in inventory.');
    this.stop();
    try {
      await this.abortable(() => this.bot.equip(food, 'hand'), signal);
      await this.abortable(() => this.bot.consume(), signal);
      this.eatingRetryAt = 0;
      if (this.survival === FAILED_EATING) this.survival = 'Ready';
    } catch (error) {
      if (signal.aborted) {
        // A stop or cancel ends the attempt; don't leave the bridge reporting it.
        if (this.survival === 'Eating') this.survival = 'Survival response stopped.';
        throw error;
      }
      // Mineflayer stops waiting for the server after a few seconds (food that takes longer, or a refused use) but
      // leaves the item in use; release it so the server can't finish eating after the failure is reported.
      this.bot.deactivateItem();
      this.eatingRetryAt = Date.now() + EATING_BACKOFF_MS;
      this.survival = FAILED_EATING;
      throw /timed out/i.test(error.message) ? new Error('Eating timed out.') : error;
    }
  }

  async execute(action, { signal, onProgress, collectionTimeoutMs = 180_000 }) {
    signal.throwIfAborted();
    if (this.isBusy()) throw new Error('Previous activity is still running or stopping; wait before acting.');
    this.activeAction = true;
    const scopedSignal = this.controlController ? AbortSignal.any([signal, this.controlController.signal]) : signal;
    const identity = this.identity();
    const local = new AbortController();
    const combined = AbortSignal.any([scopedSignal, local.signal]);
    let reflexBusy = false;
    let eatingTask = null;
    let interruptedForSurvival = false;
    let interruptedForFood = false;
    const check = async () => {
      if (reflexBusy || scopedSignal.aborted || local.signal.aborted) return;
      if (this.identity() !== identity) {
        local.abort(new Error('World or dimension changed.'));
        return;
      }
      if (action.type !== 'eat' && this.wantsToEat()) {
        reflexBusy = true;
        interruptedForFood = true;
        this.survival = 'Eating';
        local.abort(new Error('Interrupted to eat.'));
        eatingTask = this.eat(scopedSignal).finally(() => {
          reflexBusy = false;
        });
        // Observed below; prevent an unhandled rejection while the action unwinds.
        eatingTask.catch(() => {});
        return;
      }
      // Eat first when possible: health cannot regenerate while hungry, so retreating alone repeats forever.
      if (this.bot.health <= 8 && action.type !== 'eat') {
        interruptedForSurvival = true;
        local.abort(new Error('Low health: interrupted for survival.'));
      }
    };
    const guard = setInterval(() => {
      check().catch((error) => local.abort(error));
    }, 250);
    // A navigation escape reports itself, then puts back the job's last progress message.
    let lastProgress = `Started ${action.type}`;
    const report = (message) => {
      lastProgress = message;
      onProgress?.(message);
    };
    this.navigationNotice = {
      escaping: (position) => onProgress?.(escapingMessage(position)),
      resumed: () => onProgress?.(lastProgress),
    };
    // Mineflayer's playerCollect event omits the count. The server packet
    // disambiguates a partial pickup by someone else, even on the return trip.
    const packets = action.type === 'collect' && this.area ? this.bot._client : null;
    const existing = packets ? new Map() : undefined;
    const pickup = ({ collectedEntityId, collectorEntityId, pickupItemCount }) => {
      const drop = existing.get(collectedEntityId);
      if (
        !drop ||
        !Number.isInteger(collectorEntityId) ||
        !Number.isInteger(this.bot.entity?.id) ||
        !Number.isInteger(pickupItemCount) ||
        pickupItemCount <= 0
      )
        return;
      const amount = Math.min(drop.remaining, pickupItemCount);
      drop.remaining -= amount;
      if (collectorEntityId === this.bot.entity.id) drop.received += amount;
    };
    try {
      packets?.on('collect', pickup);
      const outcome = await this.perform(action, {
        signal: combined,
        onProgress: report,
        collectionTimeoutMs,
        existing,
      });
      return typeof outcome === 'object' && outcome ? outcome : { message: outcome || 'Completed.' };
    } catch (error) {
      // A smelt or build interrupted here says what it had done in the failure itself; only an abort of the whole
      // action leaves that to the harness. A build's placed cells go with every failure.
      const said = (message) => (error?.progress ? `${message} ${error.progress}` : message);
      const placed = Array.isArray(error?.placed) ? error.placed : undefined;
      const fresh = (message) => Object.assign(new Error(said(message)), placed && { placed });
      if (interruptedForFood && !scopedSignal.aborted) {
        clearInterval(guard);
        await eatingTask.catch((eatingError) => {
          if (scopedSignal.aborted) throw withProgress(scopedSignal.reason, error?.progress, placed);
          throw withContainer(
            fresh(`Interrupted to eat, but could not eat (${eatingError.message}). Replan from fresh state.`),
            error?.container,
          );
        });
        this.survival = 'Ate food; replan from current state';
        // Restart from the current inventory/position without duplicating a collection quota.
        throw withContainer(fresh('Interrupted to eat. Food consumed; replan from fresh state.'), error?.container);
      }
      if (interruptedForSurvival && !scopedSignal.aborted) {
        clearInterval(guard);
        this.stop();
        const home = this.homes[identity];
        if (home) {
          this.survival = 'Low health: retreating home';
          onProgress(this.survival);
          const retreatSignal = AbortSignal.any([scopedSignal, AbortSignal.timeout(60_000)]);
          await this.goTo(
            home,
            retreatSignal,
            action.type === 'collect' && !this.area ? this.collectMovements : this.movements,
          ).catch((retreatError) => {
            if (scopedSignal.aborted) throw withProgress(scopedSignal.reason, error?.progress, placed);
            this.survival = `Retreat failed: ${retreatError.message}`;
          });
        } else this.survival = 'Low health; no saved shelter';
        throw withContainer(
          fresh('Action interrupted for survival. Check health and shelter before continuing.'),
          error?.container,
        );
      }
      // timers/promises rejects with a generic AbortError; report why control ended (e.g. death) instead.
      // A cancelled transfer keeps the container it reported, because items may already have moved, and an
      // interrupted smelt or build keeps its progress.
      throw scopedSignal.aborted
        ? withProgress(withContainer(scopedSignal.reason, error?.container), error?.progress, placed)
        : error;
    } finally {
      packets?.off('collect', pickup);
      clearInterval(guard);
      this.navigationNotice = null;
      if (!eatingTask) this.stop();
      this.activeAction = false;
    }
  }

  /**
   * Walks to `position`. A watched trip (`watched`) gets terrain stuck detection (src/stuck-watch.js): a stall or, with
   * `escapeWhenBlocked`, a give-up before any progress gets one bounded escape, and no progress after it fails with
   * "Stuck at X Y Z.". Survival retreats and drop pickups have budgets of their own and are not watched.
   */
  async goTo(
    position,
    signal,
    movements = this.movements,
    { exactNode, watched = false, escapeWhenBlocked = false } = {},
  ) {
    this.bot.pathfinder.setMovements(movements);
    try {
      const destination = new Vec3(position.x, position.y, position.z).floored();
      const { x, y, z } = exactNode ?? destination;
      const goal = exactNode ? new goals.GoalBlock(x, y, z) : new goals.GoalNear(x, y, z, 1);
      // mineflayer-pathfinder resolves goto when it finds no path segment, even if the goal is unreachable.
      // Apply the pathfinder's own arrival test.
      const arrived = () => {
        const block = this.bot.entity.position.floored();
        return exactNode ? block.equals(destination) : goal.isEnd(block) || goal.isEnd(block.offset(0, 1, 0));
      };
      await this.navigate(goal, signal, { target: destination, arrived, watched, escapeWhenBlocked });
      if (!arrived()) {
        throw new Error(
          `Could not reach ${goal.x} ${goal.y} ${goal.z}; stopped ${this.bot.entity.position.distanceTo(position).toFixed(1)} blocks away.`,
        );
      }
    } finally {
      if (movements !== this.movements) this.bot.pathfinder.setMovements(this.movements);
    }
  }

  /**
   * One pathfinder trip toward `goal`, returning when the pathfinder finishes (the caller judges arrival).
   * Physics can wedge the bot against a block edge (x = 32.3 beside a block ending at 32), and the pathfinder then
   * reports `stuck` forever. A hop in place frees it; repeated stalls in one place fail the trip.
   */
  async navigate(goal, signal, { target, arrived, watched = false, escapeWhenBlocked = false } = {}) {
    const watch = watched ? new ProgressWatch(Date.now(), this.bot.entity.position, this.stuckTiming) : null;
    let lastStall = null;
    for (let hops = 0; ; ) {
      const interrupt = new AbortController();
      const onReset = (reason) => {
        if (reason === 'stuck' && !interrupt.signal.aborted) interrupt.abort('hop');
      };
      // Digging (a collection return may dig out) is work, not a stall.
      const poll =
        watch &&
        setInterval(() => {
          const busy = Boolean(this.bot.targetDigBlock);
          if (watch.sample(Date.now(), this.bot.entity.position, busy) === 'escape') interrupt.abort('escape');
        }, 250);
      this.bot.on('path_reset', onReset);
      let noPath = null;
      try {
        await this.abortable(() => this.bot.pathfinder.goto(goal), AbortSignal.any([signal, interrupt.signal]));
      } catch (error) {
        if (signal.aborted || (!interrupt.signal.aborted && !(escapeWhenBlocked && error?.name === 'NoPath')))
          throw error;
        if (!interrupt.signal.aborted) noPath = error;
      } finally {
        clearInterval(poll);
        this.bot.off('path_reset', onReset);
      }
      const reason = interrupt.signal.aborted ? interrupt.signal.reason : null;
      if (reason === 'hop') {
        // Stalls far apart are separate obstacles; only repeated stalls in one place fail the trip.
        const here = this.bot.entity.position.clone();
        if (lastStall && lastStall.distanceTo(here) > 2) hops = 0;
        lastStall = here;
        if (hops++ >= 2) throw new StuckError(here);
        await this.abortable(async () => {
          this.bot.setControlState('jump', true);
          await delay(400, undefined, { signal });
          this.bot.clearControlStates();
          await delay(600, undefined, { signal });
        }, signal);
        continue;
      }
      if (!reason) {
        // Without an arrival test the caller judges arrival once the pathfinder finishes.
        if (!noPath && (arrived?.() ?? true)) return;
        if (!escapeWhenBlocked || !watch || watch.gaveUp(Date.now(), this.bot.entity.position) !== 'escape') {
          if (noPath) throw noPath;
          return;
        }
      }
      // Only a real arrival test may end an escape early; an escape that arrived needs no further trip.
      await this.escape(watch, target, signal, arrived);
      if (arrived?.()) return;
    }
  }

  /**
   * The one bounded escape after a stall: face the target and hold jump (swimming up in water), stepping forward in water
   * or onto safe footing only. Resolves once the player has made progress; throws StuckError when the escape runs out.
   */
  async escape(watch, target, signal, arrived) {
    const notice = this.navigationNotice;
    notice?.escaping(this.bot.entity.position);
    // A pathfinder that found no path keeps its goal; clear it so only the escape moves the player.
    this.bot.pathfinder.setGoal(null);
    try {
      await this.abortable(async () => {
        while (true) {
          const position = this.bot.entity.position;
          const verdict = watch.sample(Date.now(), position, false, Boolean(this.bot.entity.isInWater));
          // A short escape can reach a goal under 2 blocks away; the trip's own arrival check then finishes it.
          if (verdict === 'free' || arrived?.()) return;
          if (verdict === 'stuck') throw new StuckError(position);
          const yaw = yawToward(position, target);
          await this.bot.look(yaw, 0, true);
          signal.throwIfAborted();
          this.bot.setControlState('jump', true);
          this.bot.setControlState('forward', Boolean(this.bot.entity.isInWater) || this.safeStepAhead(yaw));
          await delay(250, undefined, { signal });
        }
      }, signal);
    } finally {
      this.bot.clearControlStates();
    }
    notice?.resumed();
  }

  /** The block one step along `yaw` from the feet, classified for safeStep. */
  safeStepAhead(yaw) {
    const ahead = this.bot.entity.position.offset(-Math.sin(yaw), 0, -Math.cos(yaw)).floored();
    const kind = (block) => {
      if (!block) return 'unknown';
      if (block.boundingBox === 'block') return 'solid';
      return ['air', 'cave_air', 'void_air'].includes(block.name) ? 'air' : 'other';
    };
    return safeStep(kind(this.bot.blockAt(ahead)), kind(this.bot.blockAt(ahead.offset(0, -1, 0))));
  }

  // Unreachable blocks (high in trees) cost the pathfinder's whole planning budget; nearby reachable ones plan in well under a second.
  async approach(position, signal, patient = false) {
    const thinkTimeout = this.bot.pathfinder.thinkTimeout;
    if (!patient) this.bot.pathfinder.thinkTimeout = 2000;
    try {
      await this.abortable(
        () => this.bot.pathfinder.goto(new goals.GoalGetToBlock(position.x, position.y, position.z)),
        signal,
      );
    } finally {
      this.bot.pathfinder.thinkTimeout = thinkTimeout;
    }
  }

  /** Dropped item entities matching `name` within `maxDistance` of `from`, nearest first. */
  nearbyDrops(name, maxDistance, from, area, excluded) {
    return Object.values(this.bot.entities || {})
      .filter((entity) => {
        if (entity?.name !== 'item' || !entity.position || excluded?.has(entity.id)) return false;
        if (entity.position.distanceTo(from) > maxDistance) return false;
        if (area && (!insideWalk(area, entity.position) || !editable(area, blockOf(entity.position)))) return false;
        return entity.getDroppedItem?.()?.name === name;
      })
      .sort((a, b) => a.position.distanceTo(from) - b.position.distanceTo(from));
  }

  /** Walks into `target`'s block when headroom is clear (else adjacent), bounded so an unreachable drop never stalls. */
  async walkToDrop(target, signal, timeoutMs = 5000) {
    const cell = new Vec3(target.x, target.y, target.z).floored();
    const standable =
      this.bot.blockAt(cell)?.boundingBox !== 'block' &&
      this.bot.blockAt(cell.offset(0, 1, 0))?.boundingBox !== 'block';
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
    const thinkTimeout = this.bot.pathfinder.thinkTimeout;
    if (thinkTimeout > 2000) this.bot.pathfinder.thinkTimeout = 2000;
    try {
      await this.goTo(cell, bounded, this.movements, standable ? { exactNode: cell } : {}).catch(() =>
        signal.throwIfAborted(),
      );
    } finally {
      if (thinkTimeout !== undefined) this.bot.pathfinder.thinkTimeout = thinkTimeout;
    }
  }

  dropLanding(position) {
    let landing = position;
    while (landing.y > position.y - 16 && this.bot.blockAt(landing.offset(0, -1, 0))?.boundingBox === 'empty')
      landing = landing.offset(0, -1, 0);
    return landing;
  }

  // A low oak canopy can leave room for a dropped log but none for the player.
  // A marked harvest cannot clear leaves or cut replacements. Get beside the
  // landing cell before spending a cut, even when the trunk is in digging reach.
  async approachPlotLog(position, landing, signal, area) {
    const target = position.offset(0.5, 0.5, 0.5);
    const empty = (p) => this.bot.blockAt(p)?.boundingBox === 'empty';
    const clearAfterCut = (p) => p.equals(position) || empty(p);
    const sides = [
      landing.offset(1, 0, 0),
      landing.offset(-1, 0, 0),
      landing.offset(0, 0, 1),
      landing.offset(0, 0, -1),
    ];
    const candidates = [landing, ...sides];
    // For a change of level we need a route into the landing after the cut.
    // The lower side of a one-block step needs a third clear cell for the jump.
    if (
      clearAfterCut(landing) &&
      clearAfterCut(landing.offset(0, 1, 0)) &&
      this.bot.blockAt(landing.offset(0, -1, 0))?.boundingBox === 'block'
    ) {
      const canStepDown = clearAfterCut(landing.offset(0, 2, 0));
      for (const side of sides) {
        if (empty(side.offset(0, 1, 0))) candidates.push(side.offset(0, -1, 0));
        if (canStepDown) candidates.push(side.offset(0, 1, 0));
      }
    }
    const stands = candidates.filter(
      (p) =>
        insideWalk(area, p) &&
        p.offset(0.5, 1.62, 0.5).distanceTo(target) <= 4 &&
        empty(p) &&
        empty(p.offset(0, 1, 0)) &&
        this.bot.blockAt(p.offset(0, -1, 0))?.boundingBox === 'block',
    );
    if (!stands.length) return false;
    const goal = new goals.GoalCompositeAny(stands.map((p) => new goals.GoalBlock(p.x, p.y, p.z)));
    const arrived = () => goal.isEnd(this.bot.entity.position.floored());
    // Use the full watched approach budget, not the short timeout for a scattered item.
    if (!arrived()) await this.navigate(goal, signal, { target: landing, watched: true, arrived });
    return arrived() && this.bot.entity.position.offset(0, 1.62, 0).distanceTo(target) <= 4;
  }

  // If the drop bounced out of pickup range, make one bounded walk to the nearest matching item.
  async pickUpDrop(position, collected, signal, name, area = this.area, excluded) {
    const landing = this.dropLanding(position);
    await this.walkToDrop(landing, signal);
    for (let waited = 0; !collected() && waited < 750; waited += 250) await delay(250, undefined, { signal });
    if (collected() || !name) return;
    const drop = this.nearbyDrops(name, 4, landing, area, excluded)[0];
    if (!drop) return;
    await this.walkToDrop(drop.position, signal, 3000);
    for (let waited = 0; !collected() && waited < 500; waited += 250) await delay(250, undefined, { signal });
  }

  // GoalNear also accepts the block above our feet. On a lower terrace
  // that can still be over two blocks from the original fractional position.
  async reachCollectionStart(start, signal, movements) {
    await this.goTo(start, signal, movements, { watched: true });
    if (start.distanceTo(this.bot.entity.position) <= 2) return;
    signal.throwIfAborted();
    await this.goTo(start, signal, movements, { exactNode: this.landingNode(start), watched: true });
  }

  // A diagonal route can keep clipping a canopy or the end of a pile of
  // logs. Try one clear cardinal step on matching ground before giving up.
  async walkBackFromHarvest(start, area, signal) {
    // A stall and its escape can spend 15 s. Give the next walk a fresh
    // budget while keeping time for ordinary collection to dig out.
    const walk = (ms) => {
      const attempt = area ? signal : AbortSignal.any([signal, AbortSignal.timeout(ms)]);
      return this.reachCollectionStart(start, attempt, this.movements);
    };
    try {
      await walk(20_000);
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof StuckError) || (area && !area.plot)) throw error;
      // Let the last hop settle before checking the floor.
      if (!this.bot.entity.onGround) await delay(500, undefined, { signal });
      const { position, onGround } = this.bot.entity;
      if (!onGround) throw error;
      if (position.distanceTo(start) <= 2) return;
      const feet = position.floored();
      const floor = this.bot.blockAt(feet.offset(0, -1, 0));
      if (!this.clickable(floor)) throw error;
      // A single slab and a double slab share a type but have different collision shapes.
      const level = (support) => support?.type === floor.type && this.clickable(support);
      const distance = (p) => p.offset(0.5, 0, 0.5).distanceTo(start);
      const step = Object.values(OFFSETS)
        .map((offset) => feet.offset(...offset))
        .filter(
          (p) =>
            (!area || insideWalk(area, p)) &&
            distance(p) < distance(feet) &&
            AIR.has(this.bot.blockAt(p)?.name) &&
            AIR.has(this.bot.blockAt(p.offset(0, 1, 0))?.name) &&
            level(this.bot.blockAt(p.offset(0, -1, 0))),
        )
        .sort((a, b) => distance(a) - distance(b))[0];
      if (!step) throw error;
      try {
        await this.goTo(step, AbortSignal.any([signal, AbortSignal.timeout(5000)]), this.movements, {
          exactNode: step,
        });
      } catch {
        signal.throwIfAborted();
        throw error; // Keep the location of the stall if the detour fails.
      }
      signal.throwIfAborted();
      if (this.bot.entity.position.distanceTo(start) > 2) await walk(15_000);
    }
  }

  /** Returns null once back at the start, else why the bounded return failed. */
  async returnFromCollection(start, signal, area = this.area) {
    signal.throwIfAborted();
    const failed = 'Could not return to the starting point.';
    if (start.distanceTo(this.bot.entity.position) <= 2) return null;
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(60_000)]);
    try {
      await this.walkBackFromHarvest(start, area, bounded);
      return start.distanceTo(this.bot.entity.position) <= 2 ? null : failed;
    } catch (error) {
      signal.throwIfAborted();
      if (area) return `${failed} ${error.message}`;
      if (bounded.aborted) return failed;
    }
    try {
      await this.reachCollectionStart(start, bounded, this.collectMovements);
      return start.distanceTo(this.bot.entity.position) <= 2 ? null : failed;
    } catch (error) {
      signal.throwIfAborted();
      return error instanceof StuckError ? returnStuckMessage(error.position) : failed;
    }
  }

  async perform(action, { signal, onProgress, collectionTimeoutMs = 180_000, existing = new Map() }) {
    switch (action.type) {
      case 'set_home': {
        // Take the identity and position before reading, and stop if a dimension change cancelled the save meanwhile.
        const identity = this.identity();
        const { x, y, z } = this.bot.entity.position;
        const homes = await readHomesForSave(this.homesFile);
        signal?.throwIfAborted();
        homes[identity] = { x, y, z };
        await writePrivateJson(this.homesFile, homes);
        this.homes = homes;
        return;
      }
      case 'home': {
        const home = this.homes[this.identity()];
        if (!home) throw new Error('No home saved for this server, player, and dimension.');
        await this.goTo(home, signal, this.movements, {
          watched: true,
          escapeWhenBlocked: true,
          ...(this.area && { exactNode: this.landingNode(home) }),
        });
        return;
      }
      case 'goto':
        await this.goTo(action, signal, this.movements, { watched: true, escapeWhenBlocked: true });
        return;
      case 'eat':
        await this.eat(signal);
        return;
      case 'deposit':
        return this.deposit(action, signal);
      case 'withdraw':
        return this.withdraw(action, signal);
      case 'craft':
        return this.craft(action, signal, onProgress);
      case 'smelt':
        return this.smelt(action, signal, onProgress);
      case 'build':
        return this.build(action, signal, onProgress);
      case 'inspect_blocks':
        return this.inspectBlocks(action.cells);
      case 'inspect_storage':
        return this.inspectStorage(signal, action.containers);
      case 'wait':
        await delay(action.seconds * 1000, undefined, { signal });
        return;
      case 'collect': {
        const name = action.block.replace('minecraft:', '');
        if (!COLLECT_BLOCKS.has(name))
          throw new Error(`Supported collection targets: ${[...COLLECT_BLOCKS].join(', ')}`);
        const blockId = this.bot.registry.blocksByName[name]?.id;
        if (blockId === undefined) throw new Error(`Block ${name} is unavailable in this Minecraft version.`);
        const harvestTools = this.bot.registry.blocksByName[name].harvestTools;
        // A tool whose last use a dig spent. The server removes it, but the inventory can still list it when the next
        // dig starts, which would then break a block by hand and lose its drop.
        let spent = null;
        const isSpent = (item) =>
          !!spent &&
          item.slot === spent.slot &&
          item.type === spent.type &&
          item.durabilityUsed === spent.durabilityUsed;
        const usable = (item) => !!item && !!harvestTools[item.type] && !isSpent(item);
        // Once the inventory shows the tool gone, a spare later moved into its slot is not the spent one.
        const forgetSpent = () => {
          if (spent && !this.bot.inventory.items().some(isSpent)) spent = null;
        };
        const hasTool = () => {
          if (!harvestTools) return true;
          forgetSpent();
          return this.bot.inventory.items().some(usable);
        };
        if (!hasTool())
          throw new Error(`A suitable harvesting tool is required to collect ${name}; cobblestone needs a pickaxe.`);
        const count = () =>
          this.bot.inventory
            .items()
            .filter((item) => item.name === name)
            .reduce((sum, item) => sum + item.count, 0);
        const target = count() + action.count;
        // Pickups only land in the 36 main slots (items() and emptySlotCount() exclude armor, offhand, and crafting);
        // a partial stack of the target with room still counts as space.
        const stackSize = this.bot.registry.itemsByName[name]?.stackSize ?? 64;
        const hasRoom = () => {
          const items = this.bot.inventory.items();
          const empty =
            typeof this.bot.inventory.emptySlotCount === 'function'
              ? this.bot.inventory.emptySlotCount()
              : 36 - items.length;
          return empty > 0 || items.some((item) => item.name === name && item.count < (item.stackSize ?? stackSize));
        };
        const inventoryFull = () =>
          new Error(
            `Inventory full; collected ${Math.max(0, count() - target + action.count)} of ${action.count} ${name}.`,
          );
        const start = this.bot.entity.position.clone();
        const failed = new Map();
        // Keep the plot on the operation even if the lease is released during a native call.
        const area = this.area;
        const plot = area ? Array.from(harvestCells(area), (p) => new Vec3(p.x, p.y, p.z)) : null;
        const returnFloor = start.floored().offset(0, -1, 0);
        // Retry a stalled or slow approach once after the other candidates.
        // A route blocked by leaves may be clear from the next tree.
        const slow = new Set();
        const triedDrops = new Set();
        const landings = [];
        // A nearby loose stack may have been there before we broke any wood.
        // Don't walk to it or count a possible pickup toward a marked harvest.
        const rememberLooseLogs = () => {
          for (const drop of this.nearbyDrops(name, Infinity, start)) {
            if (!insideWalk(area, drop.position)) continue;
            const old = existing.get(drop.id) ?? { remaining: 0, received: 0 };
            old.remaining = Math.max(old.remaining, drop.getDroppedItem().count ?? 1);
            existing.set(drop.id, old);
          }
        };
        if (plot) rememberLooseLogs();
        const exhausted = new Error('No reachable matching blocks remain in loaded chunks.');
        let collectionError;
        // Only the mining phase expires here. The session signal still cancels both mining and recovery immediately.
        const miningDeadline = AbortSignal.timeout(collectionTimeoutMs);
        const miningSignal = AbortSignal.any([signal, miningDeadline]);
        try {
          while (count() < target) {
            miningSignal.throwIfAborted();
            // The same message as Fabric when the last pickaxe breaks mid-collection (cobblestone is the only target
            // that needs a tool).
            if (!hasTool()) throw new Error('Collection stopped because no pickaxe remains.');
            if (!hasRoom()) throw inventoryFull();
            const positions = plot
              ? (landings.length >= action.count ? [] : plot).filter(
                  (p) => this.bot.blockAt(p)?.type === blockId && !p.equals(returnFloor),
                )
              : this.bot.findBlocks({ matching: blockId, maxDistance: 48, count: 64 });
            positions.sort((a, b) => a.distanceTo(this.bot.entity.position) - b.distanceTo(this.bot.entity.position));
            // Cutting the lower log changes where an upper log will land. Reconsider
            // it once the pickup route can change, without looping on the same site.
            const candidates = positions.filter((pos) => {
              const previous = failed.get(pos.toString());
              return previous === undefined || (plot && previous !== this.dropLanding(pos).y);
            });
            // A pickup can put us on the last stump. Prefer other logs, then let
            // the bounded approach walk off it. The dig still checks our feet.
            const underfoot = plot && this.bot.entity.position.floored().offset(0, -1, 0);
            let position =
              candidates.find((pos) => !sameBlock(pos, underfoot) && !slow.has(pos.toString())) || candidates[0];
            // Cutting the bottom of a two-high stack first can leave its drop
            // under a solid ceiling. Prefer the upper cut when it has headroom
            // and is itself an eligible target. A blocked approach defers it
            // as usual, so a low canopy can still be harvested bottom up.
            if (plot && position && this.bot.blockAt(position.offset(0, 2, 0))?.boundingBox === 'empty') {
              const upper = position.offset(0, 1, 0);
              if (
                !sameBlock(upper, underfoot) &&
                !slow.has(upper.toString()) &&
                candidates.some((p) => p.equals(upper))
              )
                position = upper;
            }
            if (!position) {
              // A drop can settle after we leave a tree. Revisit nearby drops from
              // our cut sites without spending another cut or chasing unrelated items.
              if (plot && triedDrops.size >= landings.length) throw exhausted;
              const drop = this.nearbyDrops(name, plot ? Infinity : 16, this.bot.entity.position, area, existing).find(
                (entity) =>
                  !triedDrops.has(entity.id) && (!plot || landings.some((p) => p.distanceTo(entity.position) <= 3)),
              );
              if (!drop) throw exhausted;
              triedDrops.add(drop.id);
              const before = count();
              await this.walkToDrop(drop.position, miningSignal);
              for (let waited = 0; count() === before && this.bot.entities?.[drop.id] && waited < 750; waited += 250)
                await delay(250, undefined, { signal: miningSignal });
              onProgress(`Inventory: ${count()}/${target}`);
              continue;
            }
            const key = position.toString();
            const landing = plot ? this.dropLanding(position) : null;
            const patient = slow.has(key);
            // A single block can stall the pathfinder for a minute or more; skip it and try another.
            const step = AbortSignal.any([miningSignal, AbortSignal.timeout(20_000)]);
            try {
              if (plot) {
                if (!(await this.approachPlotLog(position, landing, step, area))) {
                  failed.set(key, landing.y);
                  continue;
                }
              } else await this.approach(position, step, patient);
              const block = this.bot.blockAt(position);
              if (!block || block.type !== blockId) continue;
              forgetSpent();
              let tool = this.bot.pathfinder.bestHarvestTool(block);
              // The pathfinder can pick the spent tool; use a spare instead. Never break a block that needs a tool by
              // hand: with none usable, the next pass reports the missing tool.
              if (harvestTools && !usable(tool)) tool = this.bot.inventory.items().find(usable);
              if (harvestTools && !tool) continue;
              if (tool) await this.abortable(() => this.bot.equip(tool, 'hand'), step);
              // Judge the item actually in hand: equipping can move the tool to another slot, or it can break meanwhile.
              const held = harvestTools && this.bot.heldItem !== undefined ? this.bot.heldItem : tool;
              if (harvestTools && !usable(held)) continue;
              if (!this.bot.canDigBlock(block)) {
                failed.set(key, landing?.y ?? null);
                continue;
              }
              // Items picked up on the way can take the last slot; never break a block whose drop cannot be kept.
              if (!hasRoom()) continue;
              const before = count();
              const lastUse =
                harvestTools &&
                (held.maxDurability ?? this.bot.registry.items[held.type]?.maxDurability ?? Infinity) -
                  (held.durabilityUsed ?? 0) <=
                  1 &&
                !held.enchants?.some((enchant) => enchant.name === 'unbreaking') &&
                !held.componentMap?.has('unbreakable');
              // Mineflayer normally awaits lookAt inside dig, before stopDigging
              // can cancel it. Finish the look first and recheck the lease.
              if (plot) await this.abortable(() => this.bot.lookAt(position.offset(0.5, 0.5, 0.5)), step);
              await this.abortable(() => {
                step.throwIfAborted();
                if (!plot) return this.bot.dig(block);
                const current = this.bot.blockAt(position);
                if (
                  current?.type !== blockId ||
                  !this.bot.canDigBlock(current) ||
                  count() >= target ||
                  !hasRoom() ||
                  position.equals(this.bot.entity.position.floored().offset(0, -1, 0))
                )
                  throw new Error('The selected block or quota changed.');
                // A new landing needs a new approach. The failed-site filter
                // reconsiders this log when its support height has changed.
                const actual = this.dropLanding(position);
                if (!actual.equals(landing)) throw new Error('The log landing changed.');
                if (!landings.length) rememberLooseLogs();
                landings.push(actual);
                return this.bot.dig(current, 'ignore');
              }, step);
              if (lastUse) spent = { slot: held.slot, type: held.type, durabilityUsed: held.durabilityUsed };
              // A drop the inventory cannot take is not worth walking to; the next pass reports the full inventory.
              if (hasRoom()) await this.pickUpDrop(position, () => count() > before, step, name, area, existing);
              onProgress(`Inventory: ${count()}/${target}`);
            } catch (error) {
              miningSignal.throwIfAborted();
              const retryPlot = plot && (step.aborted || error instanceof StuckError);
              if (!patient && (/Took to+ long to decide path/.test(error.message) || retryPlot)) slow.add(key);
              else failed.set(key, landing?.y ?? null);
            }
          }
        } catch (error) {
          // Handoff, death, and survival interrupts must never start a recovery trip.
          signal.throwIfAborted();
          collectionError = miningDeadline.aborted
            ? new Error('Collection timed out before reaching the requested quota.')
            : error;
        }
        // Mining often digs downward; return so later navigation, which cannot dig, is not trapped in a pit.
        const moved = start.distanceTo(this.bot.entity.position) > 2;
        let progress = collectionError ? 'Collection failed' : 'Collected requested items';
        if (collectionError === exhausted) progress = 'No reachable matching blocks remain';
        if (moved) onProgress(`${progress}; returning to where collection started.`);
        const returnFailure = await this.returnFromCollection(start, signal, area);
        // The server can credit a late drop or remove held items while the bot is returning.
        if (!collectionError && count() < target)
          collectionError = new Error('Inventory fell below the requested quota during the return.');
        if (collectionError && (collectionError !== exhausted || count() < target)) {
          if (plot && collectionError === exhausted) {
            const gathered = Math.max(0, count() - target + action.count);
            const reason =
              landings.length === action.count
                ? 'The approved cut limit counts attempts, including failed digs. Check the ground for loose logs.'
                : 'No more reachable oak logs in the plot. Check for a clear route under the leaves.';
            throw new Error(
              `Gathered ${gathered} of ${action.count} new oak log${action.count === 1 ? '' : 's'}. ${reason} ${returnFailure ?? 'Returned to the starting point.'}`,
            );
          }
          throw new Error(
            `${collectionError.message} Inventory: ${count()}/${target}. ${returnFailure ?? 'Returned to the starting point.'}`,
          );
        }
        if (returnFailure)
          throw new Error(
            `Collected requested items (inventory: ${count()}/${target}), but ${returnFailure[0].toLowerCase()}${returnFailure.slice(1)}`,
          );
        if (plot) {
          let ambiguous = 0;
          for (const [id, { remaining, received }] of existing) {
            const stack = this.bot.entities[id]?.getDroppedItem?.();
            ambiguous += received + Math.max(0, remaining - (stack?.name === name ? (stack.count ?? 1) : 0));
          }
          if (landings.length < action.count || count() - ambiguous < target)
            throw new Error('Harvest inconclusive. Loose logs may have counted. Check the plot and inventory.');
        }
        return moved ? 'Collected requested items and returned to the starting point.' : 'Collected requested items.';
      }
    }
  }

  taskContainer() {
    const { x, y, z } = this.area.storage;
    return { position: new Vec3(x, y, z) };
  }

  async reachContainer(position, signal, scoped = false) {
    const block = this.bot.blockAt(position);
    if (!block || !CONTAINERS.has(block.name))
      throw new Error(`The container at ${position.x} ${position.y} ${position.z} is gone.`);
    if (this.area && this.bot.entity.position.distanceTo(position) > 16)
      throw new Error('The selected container must be within 16 blocks. Return near it first.');
    if (this.bot.entity.position.distanceTo(position) > 16)
      throw new Error(
        scoped
          ? `Storage inspection requires the requested containers to be within 16 blocks; the ${block.name} at ${position.x} ${position.y} ${position.z} is farther. Return near it before finishing.`
          : 'Storage inspection requires all previously opened containers to be within 16 blocks. Return near storage before finishing.',
      );
    if (!(await this.walkIntoReach(position, signal)))
      throw new Error(`Could not reach the ${block.name} at ${position.x} ${position.y} ${position.z}.`);

    signal.throwIfAborted();
    const current = this.bot.blockAt(position);
    if (!current || !CONTAINERS.has(current.name))
      throw new Error('The container disappeared before it could be opened.');
    if (
      this.area &&
      (!sameBlock(position, this.area.storage) ||
        current.name === 'trapped_chest' ||
        this.containerMembers(position).length !== 1)
    )
      throw new Error('Task storage must be the selected single chest or barrel.');
    return current;
  }

  // Walks (never digs) until the block is within reach, 4 blocks from the eyes; returns whether it is.
  async walkIntoReach(position, signal) {
    // Use the block from wherever it is in reach; a walk to an adjacent block can fail beside furniture and walls.
    const inReach = () => this.bot.entity.position.offset(0, 1.62, 0).distanceTo(position.offset(0.5, 0.5, 0.5)) <= 4;
    // The pathfinder can give up planning ("Took to long to decide path") after walking most of the way; judge by reach.
    for (let attempt = 0; attempt < 2 && !inReach(); attempt++) {
      await this.navigate(new goals.GoalGetToBlock(position.x, position.y, position.z), signal, {
        target: position,
        watched: true,
      }).catch((error) => {
        if (signal.aborted || error instanceof StuckError) throw error;
      });
    }
    return inReach();
  }

  // A requested position names a known record by its key or any current member, so either half of a double chest selects it once.
  requestedContainers(known, requested) {
    const records = new Map();
    for (const { x, y, z } of requested) {
      const record = Object.values(known).find((candidate) =>
        [candidate, ...(candidate.members || [])].some((at) => at.x === x && at.y === y && at.z === z),
      );
      if (!record) {
        const block = this.bot.blockAt(new Vec3(x, y, z));
        if (block && !CONTAINERS.has(block.name)) throw new Error(`There is no chest or barrel at ${x} ${y} ${z}.`);
        throw new Error(
          `The container at ${x} ${y} ${z} has not been opened in this session, so it has no contents to refresh.`,
        );
      }
      records.set(`${record.x},${record.y},${record.z}`, record);
    }
    return [...records.values()];
  }

  // Pathfinder represents a partial-height support by the node above it. Arrival is
  // still checked against the original feet block, including when returning to a slab.
  landingNode(position, grounded = true) {
    const feet = new Vec3(position.x, position.y, position.z).floored();
    const support = grounded && position.y - feet.y > 0.001 ? this.bot.blockAt(feet) : null;
    return support && !this.movements.emptyBlocks.has(support.type) ? feet.offset(0, 1, 0) : feet;
  }

  async inspectStorage(signal, requested) {
    // Never substitute cached contents when a required container is gone, blocked, or out of reach.
    const known = this.normalizeContainers();
    const records = this.area
      ? [this.area.storage]
      : requested
        ? this.requestedContainers(known, requested)
        : Object.values(known);
    const start = this.bot.entity.position.clone();
    const feet = start.floored();
    const returnNode = this.landingNode(start, !!this.bot.entity.onGround);
    for (const record of records) {
      signal.throwIfAborted();
      const position = new Vec3(record.x, record.y, record.z);
      const block = await this.reachContainer(position, signal, !!requested);
      await this.abortable(async () => {
        const window = await this.openContainer(block);
        try {
          signal.throwIfAborted();
          this.recordContainer(position, block.name, window);
        } finally {
          window.close();
        }
      }, signal);
    }
    // Even a short approach can move the player out of a waypoint's verification radius.
    if (!feet.equals(this.bot.entity.position.floored())) {
      try {
        await this.goTo(start, signal, this.movements, { exactNode: returnNode, watched: true });
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof StuckError) throw error;
        throw new Error(`Could not return to the storage inspection starting block: ${error.message}`, {
          cause: error,
        });
      }
    }
    return requested
      ? 'Refreshed the requested storage from the server.'
      : 'Refreshed previously opened storage from the server.';
  }

  async deposit(action, signal) {
    const name = action.item.replace('minecraft:', '');
    const type = this.bot.registry.itemsByName[name]?.id;
    if (type === undefined) throw new Error(`Unknown item ${name}.`);
    const held = () =>
      this.bot.inventory
        .items()
        .filter((item) => item.name === name)
        .reduce((sum, item) => sum + item.count, 0);
    const before = held();
    if (before === 0) throw new Error(`No ${name} in inventory to deposit.`);
    if (action.count > before) throw new Error(`Only ${before} ${name} in inventory; cannot deposit ${action.count}.`);
    const amount = action.count ?? before;
    const target = this.area ? this.taskContainer() : this.nearbyContainers()[0];
    if (!target) throw new Error('No chest or barrel within 16 blocks. Move near storage first.');
    const { position } = target;
    const block = await this.reachContainer(position, signal);
    let depositError;
    let deposited = 0;
    // Set once the window opens: where items went and that container's live contents just before this deposit.
    let container;
    // Count from the container: after a failed click, leftovers sit on the cursor until the window closes.
    const stored = (window) =>
      window
        .containerItems()
        .filter((item) => item.type === type)
        .reduce((sum, item) => sum + item.count, 0);
    await this.abortable(async () => {
      const window = await this.openContainer(block);
      const initial = stored(window);
      container = {
        name: `minecraft:${block.name}`,
        x: position.x,
        y: position.y,
        z: position.z,
        before: windowContents(window),
      };
      try {
        this.recordContainer(position, block.name, window);
        // Move one stack per click sequence so handoff stops the transfer between stacks (16 for pearls, 1 for tools).
        const stack = this.bot.registry.items[type].stackSize;
        for (let remaining = amount; remaining > 0; remaining -= Math.min(stack, remaining)) {
          signal.throwIfAborted();
          await window.deposit(type, null, Math.min(stack, remaining));
        }
      } catch (error) {
        depositError = error;
      } finally {
        deposited = stored(window) - initial;
        this.recordContainer(position, block.name, window);
        window.close();
      }
    }, signal).catch((error) => {
      throw withContainer(error, container);
    });
    const where = `${block.name} at ${position.x} ${position.y} ${position.z}`;
    if (depositError?.message === 'destination full')
      throw withContainer(new Error(`The ${where} is full; deposited ${deposited} of ${amount} ${name}.`), container);
    if (depositError) throw withContainer(depositError, container);
    return { message: `Deposited ${deposited} ${name} into the ${where}.`, container };
  }

  // The nearest container within 16 blocks last seen holding the item, else the nearest one whose contents are unknown.
  withdrawSource(item) {
    const here = this.bot.entity.position;
    const known = this.normalizeContainers();
    const holding = Object.values(known)
      .map((record) => ({ record, position: new Vec3(record.x, record.y, record.z) }))
      .filter(
        ({ record, position }) =>
          record.items?.some((stack) => stack.name === item && stack.count > 0) &&
          here.distanceTo(position) <= 16 &&
          CONTAINERS.has(this.bot.blockAt(position)?.name),
      )
      .sort((a, b) => here.distanceTo(a.position) - here.distanceTo(b.position));
    if (holding.length) return holding[0];
    // A record whose inventory merged or split has no current contents either, so it counts as unopened.
    return this.nearbyContainers().find(({ position }) => !known[position.toString()]?.items);
  }

  async withdraw(action, signal) {
    const name = action.item.replace('minecraft:', '');
    const type = this.bot.registry.itemsByName[name]?.id;
    if (type === undefined) throw new Error(`Unknown item ${name}.`);
    const source = this.area ? this.taskContainer() : this.withdrawSource(action.item);
    if (!source)
      throw new Error(
        `No chest or barrel within 16 blocks is known to hold ${name}, and none nearby is unopened. Move near storage that holds it first.`,
      );
    const { position } = source;
    const block = await this.reachContainer(position, signal);
    const where = `${block.name} at ${position.x} ${position.y} ${position.z}`;
    const stackSize = this.bot.registry.items[type].stackSize;
    let withdrawError;
    let withdrawn = 0;
    let available = 0;
    let requested = action.count;
    // Set once the window opens: where items came from and that container's live contents just before this withdrawal.
    let container;
    // Count from the container, never the click API: a failed click can leave items on the cursor until the window closes.
    const stored = (window) =>
      window
        .containerItems()
        .filter((item) => item.type === type)
        .reduce((sum, item) => sum + item.count, 0);
    await this.abortable(async () => {
      const window = await this.openContainer(block);
      available = stored(window);
      requested ??= available;
      container = {
        name: `minecraft:${block.name}`,
        x: position.x,
        y: position.y,
        z: position.z,
        before: windowContents(window),
      };
      try {
        this.recordContainer(position, block.name, window);
        const goal = Math.min(requested, available);
        // One stack per click sequence, sized to the room left, so handoff stops between stacks and no click
        // leaves items on the cursor that closing the window would drop on the ground.
        for (let moved = 0; moved < goal; moved = available - stored(window)) {
          signal.throwIfAborted();
          const room = windowRoom(window, type, stackSize);
          if (room === 0) throw new Error('inventory full');
          // At most the next source slot, so a takeover between calls cannot let one call sweep further stacks.
          const next = window.slots.slice(0, window.inventoryStart).find((item) => item?.type === type);
          const batch = Math.min(stackSize, goal - moved, room, next?.count ?? stackSize);
          await this.bot.transfer({
            window,
            itemType: type,
            metadata: null,
            count: batch,
            sourceStart: 0,
            sourceEnd: window.inventoryStart,
            destStart: window.inventoryStart,
            destEnd: window.inventoryEnd,
          });
          if (available - stored(window) === moved) throw new Error(`The ${where} released no ${name}.`);
        }
      } catch (error) {
        withdrawError = error;
      } finally {
        withdrawn = available - stored(window);
        this.recordContainer(position, block.name, window);
        window.close();
      }
    }, signal).catch((error) => {
      throw withContainer(error, container);
    });
    const fail = (message) => withContainer(new Error(message), container);
    if (['inventory full', 'destination full'].includes(withdrawError?.message))
      throw fail(`Inventory full; withdrew ${withdrawn} of ${requested} ${name}.`);
    if (withdrawError) throw withContainer(withdrawError, container);
    if (available === 0)
      throw fail(
        action.count === undefined
          ? `The ${where} holds no ${name}.`
          : `The ${where} holds no ${name}; withdrew 0 of ${requested} ${name}.`,
      );
    if (withdrawn < requested)
      throw fail(`The ${where} held only ${available} ${name}; withdrew ${withdrawn} of ${requested} ${name}.`);
    return { message: `Withdrew ${withdrawn} ${name} from the ${where}.`, container };
  }

  heldStacks() {
    return this.bot.inventory
      .items()
      .map((item) => ({ slot: item.slot, name: `minecraft:${item.name}`, count: item.count }));
  }

  // The nearest block of one kind (`crafting_table`, `furnace`) within 16 blocks. A lit furnace is the same block.
  nearestBlock(name) {
    if (this.area) {
      const p = this.area.station;
      const at = p && new Vec3(p.x, p.y, p.z);
      if (!at || this.bot.blockAt(at)?.name !== name || at.distanceTo(this.bot.entity.position) > 16)
        throw new Error(`Task needs the selected ${name} within 16 blocks.`);
      return at;
    }
    const id = this.bot.registry.blocksByName[name]?.id;
    if (id === undefined) return null;
    const here = this.bot.entity.position;
    const positions = this.bot.findBlocks({ matching: id, maxDistance: 16, count: 8 });
    positions.sort((a, b) => a.distanceTo(here) - b.distanceTo(here));
    return positions.find((position) => position.distanceTo(here) <= 16) ?? null;
  }

  // Places a held crafting table or furnace on an empty block beside the player's feet, standing on solid ground.
  async placeHeldBlock(name, signal) {
    const label = name.replace('_', ' ');
    const item = this.bot.inventory.items().find((stack) => stack.name === name);
    const at = this.bot.entity.position;
    const feet = at.floored();
    // The player is 0.6 wide; a block overlapping that box cannot be placed.
    const clear = (cell) =>
      at.x + 0.3 <= cell.x || at.x - 0.3 >= cell.x + 1 || at.z + 0.3 <= cell.z || at.z - 0.3 >= cell.z + 1;
    const cell = BESIDE.map(([dx, dz]) => feet.offset(dx, 0, dz)).find(
      (cell) =>
        AIR.has(this.bot.blockAt(cell)?.name) &&
        this.bot.blockAt(cell.offset(0, -1, 0))?.boundingBox === 'block' &&
        // Clicking a block with a screen opens it instead of placing the block on it.
        !USABLE_SUPPORT.has(this.bot.blockAt(cell.offset(0, -1, 0))?.name) &&
        clear(cell),
    );
    if (!cell) throw new Error(`There is no free block with solid ground next to the player to place the ${label} on.`);
    await this.abortable(() => this.bot.equip(item, 'hand'), signal);
    await this.abortable(() => this.bot.placeBlock(this.bot.blockAt(cell.offset(0, -1, 0)), new Vec3(0, 1, 0)), signal);
    if (this.bot.blockAt(cell)?.name !== name)
      throw new Error(`The ${label} was not placed at ${cell.x} ${cell.y} ${cell.z}.`);
    return cell;
  }

  // A vanilla recipe shape for one craft, with each ingredient cell filled from the items the allowlist plan consumes.
  // minecraft-data lists one shape per material, so a mix such as oak and birch planks needs its own copy.
  craftingRecipe(recipe, consume, withTable) {
    const registry = this.bot.registry;
    const name = (id) => `minecraft:${registry.items[id]?.name}`;
    const group = (id) => recipe.ingredients.find((ingredient) => ingredient.items.includes(name(id)));
    const cells = (template) => [...(template.inShape?.flat() ?? []), ...(template.ingredients ?? [])];
    const outputId = registry.itemsByName[recipe.output.replace('minecraft:', '')].id;
    const template = this.bot
      .recipesAll(outputId, null, withTable ? true : null)
      .find(
        (candidate) =>
          candidate.result.count === recipe.yield && cells(candidate).every((cell) => cell.id === -1 || group(cell.id)),
      );
    if (!template) throw new Error(`This Minecraft version has no ${recipe.output} recipe matching the allowlist.`);
    const pool = new Map(consume.map((entry) => [entry.name, entry.count]));
    const fill = (cell) => {
      if (cell.id === -1) return cell;
      const item = group(cell.id).items.find((candidate) => pool.get(candidate) > 0);
      pool.set(item, pool.get(item) - 1);
      return { ...cell, id: registry.itemsByName[item.replace('minecraft:', '')].id, metadata: null };
    };
    return {
      ...template,
      inShape: template.inShape?.map((row) => row.map(fill)) ?? null,
      ingredients: template.ingredients?.map(fill) ?? null,
    };
  }

  // Opens a crafting table's or furnace's screen (`type` is the window type's prefix) within the container timeout,
  // failing with `failure`. The caller closes the window it gets.
  async openScreen(block, type, failure) {
    let timer;
    let onOpen;
    const window = await new Promise((resolve, reject) => {
      // Our own listener, removed on every exit: mineflayer's openBlock would accept a later action's window instead.
      onOpen = resolve;
      this.bot.once('windowOpen', onOpen);
      timer = setTimeout(() => {
        this.closeLateScreen(type);
        reject(new Error(failure));
      }, this.containerTimeoutMs);
      Promise.resolve()
        .then(() => this.bot.activateBlock(block))
        .catch(reject);
    }).finally(() => {
      clearTimeout(timer);
      this.bot.removeListener('windowOpen', onOpen);
    });
    if (window.type?.startsWith(type)) return window;
    this.bot.closeWindow(window);
    throw new Error(failure);
  }

  // One craft at a crafting table. Closing the table returns grid and cursor items.
  async craftAtTable(block, shaped, signal) {
    const window = await this.openScreen(block, 'minecraft:crafting', 'The crafting table did not open.');
    try {
      await this.craftInGrid(window, 3, shaped, signal);
    } finally {
      this.bot.closeWindow(window);
    }
  }

  // A screen that opens after its action gave up is closed, unless another action has started and may own the window.
  closeLateScreen(type) {
    const late = (window) => {
      if (!this.activeAction && !this.operations.busy && window.type?.startsWith(type)) this.bot.closeWindow(window);
    };
    this.bot.once('windowOpen', late);
    setTimeout(() => this.bot.removeListener('windowOpen', late), 3 * this.containerTimeoutMs).unref?.();
  }

  // One craft in the player's own 2x2 grid. Nothing closes that grid, so items left in it are moved back by hand.
  async craftInInventory(shaped, signal) {
    const window = this.bot.inventory;
    let crafted = false;
    try {
      await this.craftInGrid(window, 2, shaped, signal);
      crafted = true;
    } finally {
      // Shift-click each leftover ingredient back. Each click waits for the server, so it is bounded, skipped once
      // disconnected, and never replaces the error that ended the craft.
      for (let slot = 1; slot <= 4 && !crafted && this.connected; slot++)
        if (window.slots[slot]) await this.bounded(this.bot.clickWindow(slot, 0, 1));
    }
  }

  // Waits for a native reply for at most the container timeout, ignoring its failure.
  bounded(promise) {
    let timer;
    const timeout = new Promise((resolve) => {
      timer = setTimeout(resolve, this.containerTimeoutMs);
    });
    return Promise.race([promise, timeout])
      .catch(() => {})
      .finally(() => clearTimeout(timer));
  }

  // Places one ingredient per click, checking cancellation before every click, then takes the result only once the
  // server has put it in slot 0. mineflayer's own crafting predicts the result instead, which loses items when the
  // server's reply lags, and keeps clicking after a takeover.
  async craftInGrid(window, width, shaped, signal) {
    const cells = [];
    (shaped.inShape ?? []).forEach((row, y) => {
      row.forEach((cell, x) => {
        if (cell.id !== -1) cells.push({ id: cell.id, slot: 1 + x + width * y });
      });
    });
    (shaped.ingredients ?? []).forEach((cell, index) => {
      cells.push({ id: cell.id, slot: 1 + index });
    });
    const putBack = async () => {
      if (window.selectedItem)
        await this.bot.putSelectedItemRange(window.inventoryStart, window.inventoryEnd, window, null);
    };
    try {
      for (const { id, slot } of cells) {
        if (signal.aborted) break;
        if (window.selectedItem?.type !== id) {
          await putBack();
          if (signal.aborted) break;
          const source = window.findInventoryItem(id, null);
          if (!source) throw new Error('An ingredient went missing while crafting.');
          await this.bot.clickWindow(source.slot, 0, 0);
          if (signal.aborted) break;
        }
        await this.bot.clickWindow(slot, 1, 0);
      }
      // A cancelled fill goes straight to the bounded cleanup below.
      signal.throwIfAborted();
      // On the normal path the rest of the source stack must really go back before the result is taken.
      await putBack();
    } finally {
      // Whatever else ended the fill, try to return the cursor without masking that error.
      if (window.selectedItem && this.connected) await this.bounded(putBack());
    }
    signal.throwIfAborted();
    // Every cell holds one item, so taking the result crafts exactly once.
    for (let waited = 0; window.slots[0]?.type !== shaped.result.id; waited += 50) {
      signal.throwIfAborted();
      if (waited >= this.containerTimeoutMs) throw new Error('The crafting grid produced no result.');
      await delay(50);
    }
    signal.throwIfAborted();
    // A stale cursor makes a result click unsafe.
    if (window.selectedItem) throw new Error('Could not return the remaining ingredients from the cursor.');
    // Shift-click puts the result straight into the inventory. Picking it up first lets a delayed server
    // update restore the old cursor between this craft and the next. There is only one craft in the grid.
    await this.bot.clickWindow(0, 0, 1);
    // Each cell's single item was used up; mirror that locally as mineflayer's own crafting does.
    for (let slot = 1; slot <= width * width; slot++) window.updateSlot(slot, null);
    // The first result-slot update can arrive before the rest of the server's inventory updates.
    // Refresh the active window before closing a table or starting another craft.
    await this.operations.withSignal(this.bot._syncWindow(window), AbortSignal.timeout(this.containerTimeoutMs));
  }

  // Room for one craft's output in the main slots once that craft's ingredients are used up.
  craftRoom(recipe, consume) {
    const stacks = this.heldStacks().sort((a, b) => a.slot - b.slot);
    for (const { name, count } of consume) {
      let remaining = count;
      for (const stack of stacks.filter((stack) => stack.name === name)) {
        const taken = Math.min(stack.count, remaining);
        stack.count -= taken;
        remaining -= taken;
      }
    }
    const used = stacks.filter((stack) => stack.count > 0);
    const stackSize = this.bot.registry.itemsByName[recipe.output.replace('minecraft:', '')]?.stackSize ?? 64;
    return (
      (36 - used.length) * stackSize +
      used
        .filter((stack) => stack.name === recipe.output)
        .reduce((sum, stack) => sum + Math.max(0, stackSize - stack.count), 0)
    );
  }

  async craft(action, signal, onProgress = () => {}) {
    const recipe = RECIPES[action.item];
    const name = action.item.replace('minecraft:', '');
    if (!recipe) throw new Error(`${name} is not a supported crafting output.`);
    const crafts = craftsFor(recipe, action.count);
    const plan = planCraft(recipe, crafts, this.heldStacks());
    if (!plan.ok) throw new Error(`Missing ingredients for ${action.count} ${name}: ${describeMissing(plan.missing)}.`);
    let table = null;
    let placed = '';
    if (recipe.table) {
      let position = this.nearestBlock('crafting_table');
      if (!position) {
        if (!this.bot.inventory.items().some((item) => item.name === 'crafting_table'))
          throw new Error(`Crafting ${name} needs a crafting table; none is within 16 blocks and none is held.`);
        position = await this.placeHeldBlock('crafting_table', signal);
        placed = `Placed a crafting table at ${position.x} ${position.y} ${position.z}. `;
        onProgress(placed.trim());
      }
      if (!(await this.walkIntoReach(position, signal)))
        throw new Error(`${placed}Could not reach the crafting table at ${position.x} ${position.y} ${position.z}.`);
      signal.throwIfAborted();
      table = this.bot.blockAt(position);
      if (table?.name !== 'crafting_table')
        throw new Error(`${placed}The crafting table at ${position.x} ${position.y} ${position.z} is gone.`);
    }
    const count = () =>
      this.heldStacks()
        .filter((stack) => stack.name === action.item)
        .reduce((sum, stack) => sum + stack.count, 0);
    const initial = count();
    const made = () => Math.max(0, count() - initial);
    for (let done = 0; done < crafts; done++) {
      // Cancellation, takeover, expiry, and stop are checked between crafts; completed crafts stay in the inventory.
      signal.throwIfAborted();
      const once = planCraft(recipe, 1, this.heldStacks());
      if (!once.ok)
        throw new Error(
          `${placed}Ran out of ingredients; crafted ${made()} of ${action.count} ${name}: ${describeMissing(once.missing)}.`,
        );
      // A result with nowhere to go would be dropped on the ground.
      if (this.craftRoom(recipe, once.consume) < recipe.yield)
        throw new Error(`${placed}Inventory full; crafted ${made()} of ${action.count} ${name}.`);
      const shaped = this.craftingRecipe(recipe, once.consume, !!table);
      await this.abortable(
        () => (table ? this.craftAtTable(table, shaped, signal) : this.craftInInventory(shaped, signal)),
        signal,
      ).catch((error) => {
        if (signal.aborted) throw error;
        throw new Error(`${placed}Crafting ${name} failed after ${made()} of ${action.count}: ${error.message}`);
      });
      onProgress(`Crafted ${made()} of ${action.count} ${name}.`);
    }
    // Count from the inventory, not the craft calls; the last result can land a moment after its click is confirmed.
    for (let waited = 0; made() < action.count && waited < 1000; waited += 100) await delay(100, undefined, { signal });
    if (made() < action.count) throw new Error(`${placed}Crafted only ${made()} of ${action.count} ${name}.`);
    return `${placed}Crafted ${made()} ${name}.`;
  }

  /**
   * Smelts `count` of an allowlisted output in a plain furnace and takes each one as it appears (src/smelting.js has
   * the allowlist and every sentence). An abort at any point sends no more clicks, closes the furnace and rejects with
   * the reason, carrying `progress`: what the job had placed, loaded and taken.
   */
  async smelt(action, signal, onProgress = () => {}) {
    const { item, count } = action;
    const recipe = SMELTS[item];
    if (!recipe) throw new Error(`${item.replace('minecraft:', '')} is not a supported smelting output.`);
    const stacks = this.heldStacks();
    const plan = planSmelt(recipe, count, this.area ? smeltingStock(stacks, {}, this.area.fuel, count) : stacks);
    if (this.area && plan.ok && plan.fuel.name !== this.area.fuel)
      throw new Error('The approved fuel is no longer available.');
    if (!plan.ok) throw new Error(plan.message);
    if (smeltRoom(plan, item, stacks) < count) throw new Error(smeltMessages.inventoryFull(0, count, item));
    // What the job has done so far, for the sentence an interrupted smelt ends with.
    const job = { item, count, placed: null, at: null, loaded: false, taken: 0 };
    try {
      return await this.smeltSteps(plan, job, signal, onProgress);
    } catch (error) {
      if (!signal.aborted) throw error;
      const reason = signal.reason instanceof Error ? signal.reason : error;
      throw withProgress(reason, smeltMessages.interrupted(job));
    }
  }

  async smeltSteps(plan, job, signal, onProgress) {
    const { item } = job;
    let at = this.nearestBlock('furnace');
    if (!at) {
      if (!this.bot.inventory.items().some((stack) => stack.name === 'furnace'))
        throw new Error(smeltMessages.noFurnace(item));
      at = await this.placeHeldBlock('furnace', signal);
      job.placed = { x: at.x, y: at.y, z: at.z };
      onProgress(smeltMessages.placed(at).trim());
    }
    job.at = { x: at.x, y: at.y, z: at.z };
    // Every later sentence of a job that placed its furnace starts with where it stands.
    const placed = job.placed ? smeltMessages.placed(job.placed) : '';
    if (!(await this.walkIntoReach(at, signal))) throw new Error(placed + smeltMessages.unreachable(at));
    signal.throwIfAborted();
    const block = this.bot.blockAt(at);
    if (block?.name !== 'furnace') throw new Error(placed + smeltMessages.gone(at));
    // The furnace session ends itself on an abort, as every wait in it is bounded and watches the signal, so it is
    // awaited in full: the progress an interrupted smelt reports then counts what really moved.
    const fuelLeft = await this.operations
      .run(
        () => this.smeltInFurnace(block, plan, job, signal, (message) => onProgress(placed + message)),
        new AbortController().signal,
      )
      .catch((error) => {
        if (signal.aborted || !placed) throw error;
        throw new Error(placed + error.message, { cause: error });
      });
    return { message: placed + smeltMessages.done(job.count, item, at, fuelLeft) };
  }

  // Loads an empty furnace, keeps it open and shift-clicks each output into the inventory until `job.count` are taken.
  // Resolves to whether unburned fuel stayed behind. The window is closed on every way out and never reopened, and
  // input is never taken back; closing it returns anything on the cursor to the inventory.
  async smeltInFurnace(block, plan, job, signal, report) {
    const { at, item, count } = job;
    const registry = this.bot.registry;
    const id = (name) => registry.itemsByName[name.replace('minecraft:', '')].id;
    const output = id(item);
    const window = await this.openScreen(block, 'minecraft:furnace', smeltMessages.notOpened(at));
    const held = () => {
      let total = 0;
      for (let slot = window.inventoryStart; slot < window.inventoryEnd; slot++)
        if (window.slots[slot]?.type === output) total += window.slots[slot].count;
      return total;
    };
    // Fuel of the output's own type (charcoal burnt to make charcoal) leaves the inventory without being smelted.
    const before = held() - (plan.fuel.name === item ? plan.fuel.count : 0);
    // The inventory's gain of the output, never a count of clicks. It means nothing until the furnace is loaded.
    const taken = () => Math.min(count, Math.max(0, held() - before));
    let loading = true;
    const closed = () => this.bot.currentWindow !== window;
    const click = async (slot, button, mode) => {
      signal.throwIfAborted();
      // mineflayer would send the click to the player's own inventory instead.
      if (closed()) throw new Error(smeltMessages.closed(at, job.taken, count, item));
      await this.bot.clickWindow(slot, button, mode);
    };
    // Clicks on a furnace are predicted locally and the server only answers one it disagrees with, so ask it for
    // the whole window before counting what moved. Without its answer the prediction is not counted: the job fails.
    const confirm = async () => {
      signal.throwIfAborted();
      if (closed()) return;
      const bounded = AbortSignal.any([signal, AbortSignal.timeout(this.containerTimeoutMs)]);
      await this.operations.withSignal(this.bot._syncWindow(window), bounded).catch((error) => {
        signal.throwIfAborted();
        if (closed()) return;
        throw new Error(
          `The server did not confirm what moved in the furnace at ${at.x} ${at.y} ${at.z}; smelted ${job.taken} of ${count} ${item.replace('minecraft:', '')}.`,
          { cause: error },
        );
      });
    };
    try {
      signal.throwIfAborted();
      const inside = [FURNACE_INPUT, FURNACE_FUEL, FURNACE_OUTPUT].map((slot) => window.slots[slot]).filter(Boolean);
      if (inside.length)
        throw new Error(
          smeltMessages.inUse(
            at,
            inside.map((stack) => ({ name: `minecraft:${stack.name}`, count: stack.count })),
          ),
        );
      for (const [target, { name, count: amount }] of [
        [FURNACE_INPUT, plan.input],
        [FURNACE_FUEL, plan.fuel],
      ]) {
        const type = id(name);
        for (let remaining = amount; remaining > 0; ) {
          let source = null;
          for (let slot = window.inventoryStart; slot < window.inventoryEnd && !source; slot++)
            if (window.slots[slot]?.type === type) source = { slot, count: window.slots[slot].count };
          if (!source) throw new Error(`The ${name.replace('minecraft:', '')} for the furnace went missing.`);
          await click(source.slot, 0, 0);
          // From the first item on the cursor, some of it may be in the furnace.
          job.loaded = true;
          if (source.count <= remaining) {
            // The whole stack goes in with one click.
            await click(target, 0, 0);
            remaining -= source.count;
          } else {
            // One item per right-click, then the rest of the stack goes back where it came from.
            for (; remaining > 0; remaining--) await click(target, 1, 0);
            await click(source.slot, 0, 0);
          }
        }
      }
      await confirm();
      loading = false;
      report(smeltMessages.started(count, item, at));
      const stackSize = registry.items[output].stackSize;
      let lastGain = Date.now();
      while (job.taken < count) {
        signal.throwIfAborted();
        if (closed()) throw new Error(smeltMessages.closed(at, job.taken, count, item));
        if (window.slots[FURNACE_OUTPUT]?.type === output) {
          // An output with no room in the main slots stays in the furnace.
          if (windowRoom(window, output, stackSize) === 0)
            throw new Error(smeltMessages.inventoryFull(job.taken, count, item));
          await click(FURNACE_OUTPUT, 0, 1);
          await confirm();
          // A furnace that closed before the server answered confirmed nothing, so the predicted take is not counted.
          if (closed()) throw new Error(smeltMessages.closed(at, job.taken, count, item));
          const now = taken();
          if (now > job.taken) {
            job.taken = now;
            lastGain = Date.now();
            report(smeltMessages.progress(now, count, item));
            continue;
          }
        }
        if (Date.now() - lastGain >= this.smeltStallMs)
          throw new Error(smeltMessages.stalled(at, job.taken, count, item));
        await delay(this.smeltPollMs, undefined, { signal });
      }
      if (!window.slots[FURNACE_FUEL]) return false;
      // Fuel the furnace did not need, because it was already lit, comes back when there is room for it.
      await click(FURNACE_FUEL, 0, 1);
      await confirm();
      return !!window.slots[FURNACE_FUEL];
    } catch (error) {
      if (signal.aborted) {
        // An interrupted smelt counts what the inventory shows as the window goes.
        if (!loading && !closed()) job.taken = Math.max(job.taken, taken());
        throw error;
      }
      if (!job.loaded) throw error;
      throw new Error(error.message + smeltMessages.keeps(at, count - job.taken), { cause: error });
    } finally {
      if (!closed()) this.bot.closeWindow(window);
    }
  }

  /**
   * Whether a placement may click `block`: a full, solid cube without a screen or a use of its own. Fluids, plants,
   * slabs and other partial blocks are not.
   */
  clickable(block) {
    if (block?.boundingBox !== 'block' || INTERACTIVE.has(block.name) || block.name.endsWith('shulker_box'))
      return false;
    const shapes = block.shapes;
    if (!Array.isArray(shapes)) return true;
    return shapes.length === 1 && shapes[0].join(',') === '0,0,0,1,1,1';
  }

  /** The world as src/building.js reads it: null for an unloaded or out-of-height cell, else its name and whether it is clickable. */
  buildingBlockAt(cell) {
    // Outside the dimension's build height reads as not loaded, as on Fabric.
    const { minY, height } = this.bot.game;
    if (Number.isInteger(minY) && Number.isInteger(height) && (cell.y < minY || cell.y >= minY + height)) return null;
    const block = this.bot.blockAt(toVec3(cell));
    return block ? { name: `minecraft:${block.name}`, solid: this.clickable(block) } : null;
  }

  /** Reads the listed cells without moving; an unloaded cell's name is null. */
  inspectBlocks(cells) {
    const blocks = cells.map(({ x, y, z }) => {
      const block = this.buildingBlockAt({ x, y, z });
      return { x, y, z, name: block?.name ?? null, ...(this.area && { solid: !!block?.solid }) };
    });
    return { message: buildMessages.inspected(blocks.length), blocks };
  }

  /**
   * Places one held block type into empty cells, in the order src/building.js plans (each against a solid block or a
   * cell placed before it), walking without digging or placing anything else. It never breaks a block. Every result
   * and failure carries `placed`, the cells the server showed the block in; a failure part-way says what was done and
   * what is left, and an abort stops at once and rejects with the reason, carrying that as `progress`.
   */
  async build(action, signal, onProgress = () => {}) {
    const { block, cells } = action;
    const plan = planBuild({ block, cells, inventory: this.heldStacks(), position: this.bot.entity.position }, (cell) =>
      this.buildingBlockAt(cell),
    );
    if (!plan.ok) throw Object.assign(new Error(plan.message), { placed: [] });
    const count = plan.order.length;
    const placed = [];
    const done = new Set();
    onProgress(buildMessages.started(count, block));
    try {
      for (const cell of plan.order) {
        await this.buildCell(cell, block, done, signal);
        placed.push({ x: cell.x, y: cell.y, z: cell.z });
        done.add(cellKey(cell));
        onProgress(buildMessages.progress(placed.length, count, block));
      }
      // An abort that landed while the last block was being confirmed still ends the job as interrupted.
      signal.throwIfAborted();
    } catch (error) {
      const remaining = plan.order.filter((cell) => !done.has(cellKey(cell))).map(({ x, y, z }) => ({ x, y, z }));
      const progress = buildMessages.interrupted({ placed: placed.length, count, block, remaining });
      if (signal.aborted) {
        const reason = signal.reason instanceof Error ? signal.reason : error;
        throw withProgress(reason, progress, placed);
      }
      if (!placed.length) throw Object.assign(new Error(error.message, { cause: error }), { placed });
      throw Object.assign(new Error(`${error.message} ${progress}`, { cause: error }), { placed });
    }
    return { message: buildMessages.done(count, block), placed };
  }

  /** Walks into reach of one planned cell, checks it again, places the block and waits for the server to show it. */
  async buildCell(cell, block, done, signal) {
    const name = block.replace('minecraft:', '');
    signal.throwIfAborted();
    if (!(await this.reachCell(cell, signal))) throw new Error(buildMessages.unreachable(cell));
    signal.throwIfAborted();
    const here = this.bot.blockAt(toVec3(cell));
    if (!here) throw new Error(buildMessages.unreachable(cell));
    if (!AIR.has(here.name)) throw new Error(buildMessages.filled(cell, `minecraft:${here.name}`));
    const support = this.bot.blockAt(toVec3(cell.against));
    if (!this.clickable(support) && !(done.has(cellKey(cell.against)) && support?.name === name))
      throw new Error(buildMessages.supportGone(cell));
    const item = this.bot.inventory.items().find((stack) => stack.name === name);
    if (!item) throw new Error(buildMessages.ranOut(block));
    if (this.bot.heldItem?.name !== name) await this.abortable(() => this.bot.equip(item, 'hand'), signal);
    if (this.bot.heldItem?.name !== name) throw new Error(buildMessages.ranOut(block));
    if (overlapsPlayer(cell, this.bot.entity.position)) throw new Error(buildMessages.unreachable(cell));
    if (!(await this.placeAndConfirm(support, cell, name, signal))) throw new Error(buildMessages.notPlaced(cell));
  }

  /** Walks (never digs, never places) until the cell is within reach and clear of the player's hitbox. */
  async reachCell(cell, signal) {
    const ready = () => {
      const position = this.bot.entity.position;
      return !overlapsPlayer(cell, position) && eyeDistance(position, cell) <= BUILD_REACH;
    };
    this.bot.pathfinder.setMovements(this.movements);
    for (let attempt = 0; attempt < 2 && !ready(); attempt++) {
      await this.navigate(new BuildSpot(cell), signal, { target: toVec3(cell), arrived: ready, watched: true }).catch(
        (error) => {
          if (signal.aborted) throw error;
        },
      );
    }
    return ready();
  }

  /**
   * Looks at `support`'s face toward `cell`, then clicks it with the held block and resolves to whether the server
   * showed `name` there within the confirmation time. The look is the last point an abort can stop the block:
   * mineflayer's placeBlock awaits its own look before sending, so an abort during that look could not stop the
   * packet. Here the click is sent synchronously right after the abort check. The wait after it does not watch the
   * abort signal, so an interrupted build counts a block the server placed after its click.
   */
  async placeAndConfirm(support, cell, name, signal) {
    const face = new Vec3(cell.x - cell.against.x, cell.y - cell.against.y, cell.z - cell.against.z);
    const point = support.position.offset(0.5 + face.x * 0.5, 0.5 + face.y * 0.5, 0.5 + face.z * 0.5);
    await this.abortable(() => this.bot.lookAt(point, true), signal);
    signal.throwIfAborted();
    // With the look already done, _genericPlace writes the block_place packet before its first await.
    this.bot._genericPlace(support, face, { forceLook: 'ignore', swingArm: 'right' }).catch(() => {});
    const deadline = Date.now() + this.buildConfirmMs;
    // After a dimension change blockAt reads the new world, where the same block at the same place proves nothing.
    const dimension = this.bot.game.dimension;
    while (true) {
      if (this.bot.game.dimension !== dimension) return false;
      if (this.bot.blockAt(toVec3(cell))?.name === name) return true;
      if (Date.now() >= deadline) return false;
      await delay(this.buildPollMs);
    }
  }

  close() {
    this.closing ??= (async () => {
      this.setControlled(false);
      this.stop();
      if (this.connected) {
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, 2000);
          this.bot.once('end', () => {
            clearTimeout(timer);
            resolve();
          });
          this.bot.quit('Agent bridge stopped.');
        });
      }
      await this.idleTask;
    })();
    return this.closing;
  }
}
