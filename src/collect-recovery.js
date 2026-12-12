// Opt-in collection recovery shared by the CLI, routines, the MCP server, and the planner. It composes the existing collect,
// deposit, withdraw, and craft actions on the client side, so the bridge protocol and both backends stay unchanged.
// Between steps it rechecks the abort signal, the lease, and the control mode, so cancel, stop, F8, expiry, and death
// end the whole sequence and no step starts after control returns to the player.
import { setTimeout as delay } from 'node:timers/promises';
import { distanceTo, inventoryView } from './cli-views.js';
import { normalizeAction } from './protocol.js';
import { describeMissing, PLANKS, previewCraft, RECIPES, STONE_MATERIALS } from './recipes.js';

/** Store trips one command may make when the inventory fills. */
export const MAX_STORE_TRIPS = 3;
/** Replacement pickaxes one command may obtain after the last one breaks. */
const MAX_TOOL_REPLACEMENTS = 1;
/** Withdraw attempts per pickaxe: an unopened container is opened by asking it for a pickaxe. */
const MAX_WITHDRAW_ATTEMPTS = 3;
/** The most a single collect action may request. */
const MAX_COLLECT = 64;
// The driver's 16-block search measures to the block corner; container records here are compared the same way, with
// half a block of slack, and the withdraw action itself enforces the exact limit.
const STORAGE_RANGE = 16.5;
// Automatic eating or a settling stop may briefly hold the player between steps; wait for it like eat --until does.
const SETTLE_MS = 30_000;

/** Best first. Any pickaxe mines cobblestone, the only collection target that needs a tool. */
export const PICKAXES = Object.freeze(
  ['netherite', 'diamond', 'iron', 'stone', 'golden', 'wooden'].map((tier) => `minecraft:${tier}_pickaxe`),
);
const STICK = 'minecraft:stick';
const STONE_PICKAXE = 'minecraft:stone_pickaxe';
const WOODEN_PICKAXE = 'minecraft:wooden_pickaxe';
/** Planks recipes by the log each consumes, from the crafting allowlist. */
const PLANKS_FROM_LOG = Object.freeze(
  Object.fromEntries(
    Object.values(RECIPES)
      .filter((recipe) => PLANKS.includes(recipe.output) && recipe.ingredients.length === 1)
      .map((recipe) => [recipe.ingredients[0].items[0], recipe.output]),
  ),
);

const INVENTORY_FULL = /^Inventory full; collected \d+ of \d+ /;
const TOOL_LOSS = /^Collection stopped because no pickaxe remains\./;
export const isInventoryFull = (message) => INVENTORY_FULL.test(message ?? '');
export const isToolLoss = (message) => TOOL_LOSS.test(message ?? '');

const short = (name) => name.replace('minecraft:', '');
const held = (state, name) =>
  (state.inventory || []).filter((stack) => stack.name === name).reduce((sum, stack) => sum + stack.count, 0);
const heldPickaxes = (state) => PICKAXES.filter((name) => held(state, name) > 0);
const toMap = (inventory) => {
  const map = new Map();
  for (const { name, count } of inventory || []) if (count > 0) map.set(name, (map.get(name) || 0) + count);
  return map;
};
const toInventory = (map) => [...map].filter(([, count]) => count > 0).map(([name, count]) => ({ name, count }));
const sumOf = (map, names) => names.reduce((sum, name) => sum + (map.get(name) || 0), 0);
const where = ({ name, x, y, z }) => `${name ? `${short(name)} ` : ''}at ${x} ${y} ${z}`;
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** Normalized recovery options, or null when none is enabled (the plain collect path). */
export function recoveryOptions({ storeWhenFull = false, replaceTool = false, ensurePickaxe = false } = {}) {
  if (![storeWhenFull, replaceTool, ensurePickaxe].every((value) => typeof value === 'boolean'))
    throw new Error('storeWhenFull, replaceTool and ensurePickaxe must be booleans when supplied.');
  if (!storeWhenFull && !replaceTool && !ensurePickaxe) return null;
  return { storeWhenFull, replaceTool, ...(ensurePickaxe && { ensurePickaxe }) };
}

/**
 * The craft steps that would make a replacement pickaxe from held items, or null with the reason none can be made.
 * A stone pickaxe is preferred when stone materials allow; sticks and planks may be crafted first, planks only from held
 * logs. Each step is checked with the `craft --dry-run` preview against the inventory the earlier steps leave.
 * A crafting table is not planned: table recipes need one within 16 blocks or held, and the craft action says so.
 */
export function replacementCraftPlan(inventory) {
  const reasons = [];
  for (const pickaxe of [STONE_PICKAXE, WOODEN_PICKAXE]) {
    const plan = craftChain(pickaxe, inventory);
    if (plan) return { pickaxe, steps: plan };
    // Any planks will do; name them as one item rather than eleven.
    const missing = previewCraft(pickaxe, 1, inventory).missingIngredients.map((entry) =>
      entry.items === PLANKS ? { ...entry, items: ['minecraft:planks'] } : entry,
    );
    reasons.push(`a ${short(pickaxe)} needs ${describeMissing(missing)}`);
  }
  return { pickaxe: null, steps: [], reason: `${reasons.join(', and ')}, which held logs cannot make up` };
}

function craftChain(pickaxe, inventory) {
  const have = toMap(inventory);
  const recipe = RECIPES[pickaxe];
  const stoneNeeded = recipe.ingredients.find((ingredient) => ingredient.items === STONE_MATERIALS)?.count ?? 0;
  if (sumOf(have, STONE_MATERIALS) < stoneNeeded) return null;
  const sticksShort = Math.max(0, 2 - (have.get(STICK) || 0));
  const stickCrafts = Math.ceil(sticksShort / RECIPES[STICK].yield);
  const planksNeeded =
    (recipe.ingredients.find((ingredient) => ingredient.items === PLANKS)?.count ?? 0) + 2 * stickCrafts;
  let logCrafts = Math.ceil(Math.max(0, planksNeeded - sumOf(have, PLANKS)) / 4);
  const steps = [];
  for (const [log, planks] of Object.entries(PLANKS_FROM_LOG)) {
    if (!logCrafts) break;
    const crafts = Math.min(logCrafts, have.get(log) || 0);
    if (crafts) steps.push({ item: planks, count: crafts * 4 });
    logCrafts -= crafts;
  }
  if (logCrafts) return null;
  if (sticksShort) steps.push({ item: STICK, count: sticksShort });
  steps.push({ item: pickaxe, count: 1 });
  // Replay with the dry-run preview so the plan never relies on an ingredient an earlier step consumed.
  for (const step of steps) {
    const preview = previewCraft(step.item, step.count, toInventory(have));
    if (preview.missingIngredients.length) return null;
    for (const { name, count } of preview.ingredientsFromInventory) have.set(name, have.get(name) - count);
    have.set(step.item, (have.get(step.item) || 0) + preview.plannedOutput);
  }
  return steps;
}

/** Thrown when recovery cannot continue; the message keeps the progress, and `recovery` the partial report. */
export class CollectRecoveryError extends Error {
  constructor(message, { cause, recovery, container } = {}) {
    super(message, cause ? { cause } : undefined);
    this.name = 'CollectRecoveryError';
    if (cause?.status === 'cancelled') this.status = 'cancelled';
    this.recovery = recovery;
    if (container) this.container = container;
  }
}

/**
 * Runs `collect` with opt-in recovery. With storeWhenFull, an inventory-full failure deposits every held stack of the
 * collected item (whole stacks free whole slots; items held before the command are stored too and counted in `stored`)
 * into the nearest chest or barrel within 16 blocks, at most MAX_STORE_TRIPS times. With replaceTool, a "no pickaxe
 * remains" failure withdraws a pickaxe from storage within 16 blocks or crafts one, at most once. With ensurePickaxe,
 * the same steps can supply a missing pickaxe before mining cobblestone. Either craft's cobblestone is collected again.
 * Resolves to a report. Rejects with the abort reason when the signal aborts, and otherwise with a CollectRecoveryError
 * whose message keeps the progress so far and whose `recovery` holds the partial report (its `stores` name every
 * container a deposit used). No step starts after control returned to the player.
 * `refuse(action)` may return a reason to skip a step (the agent's item-source rules); a refused step counts as failed.
 * `beforeStep(state)` can throw to stop the sequence before the next action, using the latest observation.
 */
export async function collectWithRecovery(
  adapter,
  action,
  { storeWhenFull, replaceTool, ensurePickaxe, signal, log = () => {}, refuse, beforeStep } = {},
) {
  const options = recoveryOptions({ storeWhenFull, replaceTool, ensurePickaxe });
  const parsed = normalizeAction({ ...action, type: 'collect' });
  const { block, count: requested } = parsed;
  const name = short(block);
  const report = {
    status: 'running',
    type: 'collect',
    block,
    requested,
    collected: 0,
    stored: 0,
    storeTrips: 0,
    containers: [],
    stores: [],
    replacement: null,
    recovery: options ?? { storeWhenFull: false, replaceTool: false },
    steps: [],
  };
  // Cobblestone a crafted stone pickaxe consumed; collected again so the command still adds `requested` items.
  let consumed = 0;
  const remaining = () => requested - (report.collected - consumed);
  const toolDescription = (tool) =>
    `a ${short(tool.pickaxe)} ${tool.source === 'storage' ? 'from storage' : 'crafted from held items'}`;
  const progress = () => {
    const parts = [`collected ${report.collected} of ${requested} ${name}`];
    if (report.storeTrips)
      parts.push(
        `stored ${report.stored} ${name} in ${plural(report.storeTrips, 'trip')} (${report.containers.map(where).join(', ') || 'no container'})`,
      );
    if (report.initialPickaxe?.pickaxe) parts.push(`started with ${toolDescription(report.initialPickaxe)}`);
    if (report.replacement?.pickaxe) parts.push(`replaced the pickaxe with ${toolDescription(report.replacement)}`);
    if (consumed) parts.push(`crafting used ${consumed} ${name}`);
    return `Progress: ${parts.join('; ')}.`;
  };
  const fail = (message, extra) =>
    new CollectRecoveryError(`${message} ${progress()}`, { ...extra, recovery: { ...report, status: 'failed' } });
  const onProgress = (job) => log(job.message);

  // Never continue once control returned to the player; let automatic eating finish before the next step.
  let cancelled = null;
  const controlled = async (recordProgress) => {
    signal?.throwIfAborted();
    if (cancelled) throw cancelled;
    if (adapter.leaseError) throw adapter.leaseError;
    let state = await adapter.observe();
    for (const until = Date.now() + SETTLE_MS; ; ) {
      recordProgress?.(state);
      signal?.throwIfAborted();
      if (state.mode !== 'agent' || adapter.leaseError)
        throw adapter.leaseError || new Error('Control returned to the player.');
      if (!(state.recovering || state.stopping) || Date.now() >= until) return state;
      await delay(500, undefined, { signal });
      state = await adapter.observe();
    }
  };
  // After a failed step: if control was lost meanwhile, stop with its message and the progress; else the fresh state.
  const afterFailure = async (error) => {
    if (signal?.aborted) throw signal.reason;
    try {
      return await controlled();
    } catch (lost) {
      if (signal?.aborted) throw signal.reason;
      throw fail(error.message, { cause: lost });
    }
  };
  const step = async (type, fields) => {
    const stepAction = normalizeAction({ type, ...fields });
    const refused = refuse?.(stepAction);
    if (refused) {
      report.steps.push({ action: stepAction, status: 'failed', message: refused, refused: true });
      return { error: new Error(refused) };
    }
    try {
      const job = await adapter.execute(stepAction, { signal, onProgress });
      report.steps.push({ action: stepAction, status: 'completed', message: job?.message ?? null });
      return { job };
    } catch (error) {
      report.steps.push({ action: stepAction, status: 'failed', message: error.message });
      // A cancel from any client, F8, stop, or expiry ends the whole sequence once the caller has counted this step's
      // partial effects: every failed step reaches controlled(), through afterFailure, before anything else runs.
      if (error.status === 'cancelled') cancelled = error;
      return { error };
    }
  };

  async function store(current, cause) {
    if (report.storeTrips >= MAX_STORE_TRIPS)
      throw fail(`${cause.message} The inventory filled again after ${plural(MAX_STORE_TRIPS, 'store trip')}.`, {
        cause,
      });
    const amount = held(current, block);
    if (!amount)
      throw fail(`${cause.message} No ${name} is held to store; storing other items is not attempted.`, { cause });
    beforeStep?.(current);
    report.storeTrips++;
    log(`Inventory full: storing ${amount} ${name} (trip ${report.storeTrips} of ${MAX_STORE_TRIPS}).`);
    const { job, error } = await step('deposit', { item: block });
    const after = await adapter.observe();
    const moved = Math.max(0, amount - held(after, block));
    const container = job?.container ?? error?.container ?? null;
    report.stored += moved;
    // Every attempt is listed, so a planner can track a container a failed deposit still moved items into.
    report.stores.push({ count: moved, container });
    const same = (known) => known.x === container.x && known.y === container.y && known.z === container.z;
    if (container && moved && !report.containers.some(same)) report.containers.push(container);
    if (error) {
      if (signal?.aborted) throw signal.reason;
      await afterFailure(error);
      throw fail(`${cause.message} Could not store ${name}: ${error.message}`, { cause: error, container });
    }
    const next = await controlled();
    if (!moved) throw fail(`${cause.message} The deposit moved no ${name}.`, { cause, container });
    return next;
  }

  async function obtainPickaxe(current, cause, brokenTypes = []) {
    const tool = { pickaxe: null, source: null, attempts: [] };
    if (cause) report.replacement = tool;
    else report.initialPickaxe = tool;
    const reason = cause?.message ?? 'A pickaxe is required to collect cobblestone.';
    const kind = cause ? 'replacement ' : '';
    let state = current;
    // Withdraw first: the action prefers a container last seen holding the named pickaxe; an unopened one is opened
    // by asking it for the type that broke (or stone at the start), and its contents steer the next attempt.
    const reasons = [];
    // Skip failed requests from known storage unless a deposit freed space for a retry.
    // Probes of unopened storage don't count because another container may hold the same type.
    const tried = new Set();
    const allowed = (pickaxe) =>
      !tried.has(pickaxe) && !refuse?.(normalizeAction({ type: 'withdraw', item: pickaxe, count: 1 }));
    for (let attempt = 0; attempt < MAX_WITHDRAW_ATTEMPTS; attempt++) {
      const nearby = (state.containers || []).filter((container) => {
        try {
          return distanceTo(state, container).distance <= STORAGE_RANGE;
        } catch {
          return false;
        }
      });
      const known = PICKAXES.find(
        (pickaxe) =>
          allowed(pickaxe) &&
          nearby.some((container) =>
            (container.items || []).some((stack) => stack.name === pickaxe && stack.count > 0),
          ),
      );
      const unopened = nearby.some((container) => !Array.isArray(container.items));
      if (!known && !unopened) {
        reasons.push(
          nearby.length
            ? 'no chest or barrel within 16 blocks was seen holding a pickaxe'
            : 'no chest or barrel is within 16 blocks',
        );
        break;
      }
      const item = known ?? [...brokenTypes, STONE_PICKAXE, ...PICKAXES].find(allowed);
      if (!item) {
        reasons.push('no pickaxe the task allows is left to ask storage for');
        break;
      }
      beforeStep?.(state);
      log(`Withdrawing a ${short(item)} from storage.`);
      const { job, error } = await step('withdraw', { item, count: 1 });
      if (!error) {
        state = await controlled();
        if (heldPickaxes(state).length) {
          Object.assign(tool, { pickaxe: item, source: 'storage', container: job?.container ?? null });
          return state;
        }
        reasons.push(`the withdrawal of a ${short(item)} left no pickaxe held`);
        break;
      }
      tool.attempts.push({ item, message: error.message });
      reasons.push(error.message.replace(/\.$/, ''));
      state = await afterFailure(error);
      if (error.message.startsWith('Inventory full; withdrew 0 of 1 ')) {
        // A deposit must free a slot for the pickaxe and another for drops. Otherwise keep the ingredients for crafting.
        if (
          !options?.storeWhenFull ||
          attempt + 1 >= MAX_WITHDRAW_ATTEMPTS ||
          inventoryView(state, { item: block }).occupiedSlots < 2
        )
          break;
        state = await store(state, error);
      } else if (known) tried.add(item);
    }
    const plan = replacementCraftPlan(state.inventory);
    if (!plan.pickaxe)
      throw fail(
        `${reason} No ${kind}pickaxe: ${reasons.join('; ') || 'storage held none'}, and none can be crafted: ${plan.reason}.`,
        { cause },
      );
    log(`Crafting a ${kind}${short(plan.pickaxe)}.`);
    const targetBefore = held(state, block);
    const crafted = [];
    for (const { item, count } of plan.steps) {
      if (crafted.length) state = await controlled();
      beforeStep?.(state);
      if (!crafted.length) Object.assign(tool, { source: 'crafted', crafted });
      const { error } = await step('craft', { item, count });
      if (error) {
        if (signal?.aborted) throw signal.reason;
        await afterFailure(error);
        throw fail(`${reason} Could not craft a ${kind}${short(plan.pickaxe)}: ${error.message}`, {
          cause: error,
        });
      }
      crafted.push({ item, count });
    }
    // The first observation confirming the craft can also report a handoff. Record it once, before checking control.
    state = await controlled((after) => {
      if (tool.pickaxe || !held(after, plan.pickaxe)) return;
      tool.pickaxe = plan.pickaxe;
      const used = Math.max(0, targetBefore - held(after, block));
      consumed += used;
      if (used) tool.consumed = used;
    });
    if (!held(state, plan.pickaxe))
      throw fail(`${reason} The crafted ${short(plan.pickaxe)} is not in the inventory.`, { cause });
    return state;
  }

  try {
    return await run();
  } catch (error) {
    // Control lost or the caller aborting still leaves earlier deposits a planner must track.
    if (error && typeof error === 'object' && !error.recovery) error.recovery = { ...report, status: 'interrupted' };
    throw error;
  }

  async function run() {
    await adapter.acquire();
    let state = await controlled();
    if (options?.ensurePickaxe && block === 'minecraft:cobblestone' && !heldPickaxes(state).length)
      state = await obtainPickaxe(state);
    while (remaining() > 0) {
      if (report.steps.length) state = await controlled();
      beforeStep?.(state);
      const before = held(state, block);
      const pickaxesBefore = heldPickaxes(state);
      const amount = Math.min(MAX_COLLECT, remaining());
      if (report.steps.length) log(`Collecting the remaining ${amount} ${name}.`);
      const { error } = await step('collect', { block, count: amount });
      // Count pickups before Ctrl+C, but keep the cancellation reason even if the last read fails.
      let gain;
      try {
        gain = Math.max(0, held(await adapter.observe(), block) - before);
        report.collected += gain;
      } finally {
        signal?.throwIfAborted();
      }
      if (!error) {
        if (gain < amount) throw fail(`Collection finished but inventory gained only ${gain} of ${amount} ${name}.`);
        continue;
      }
      // Both backends append the outcome of the return to the mining failure. Never recover at the wrong location.
      if (/could not return to the starting point/i.test(error.message)) throw fail(error.message, { cause: error });
      state = await afterFailure(error);
      if (options?.storeWhenFull && isInventoryFull(error.message)) {
        state = await store(state, error);
        continue;
      }
      if (options?.replaceTool && isToolLoss(error.message)) {
        // The bot can pick up the last drop on its way back: with the quota met and the return done, nothing is missing.
        if (remaining() <= 0) break;
        if (report.replacement)
          throw fail(
            `${error.message} The replacement pickaxe broke too; at most ${MAX_TOOL_REPLACEMENTS} replacement is made per command.`,
            { cause: error },
          );
        state = await obtainPickaxe(state, error, pickaxesBefore);
        continue;
      }
      throw fail(error.message, { cause: error });
    }
    report.status = 'completed';
    const notes = [];
    if (report.storeTrips)
      notes.push(
        `stored ${report.stored} ${name} in ${plural(report.storeTrips, 'trip')} to ${report.containers.map(where).join(', ')}`,
      );
    if (report.initialPickaxe) notes.push(`started with ${toolDescription(report.initialPickaxe)}`);
    if (report.replacement) notes.push(`replaced the broken pickaxe with ${toolDescription(report.replacement)}`);
    report.message = `Collected ${report.collected} ${name}${notes.length ? `; ${notes.join('; ')}` : ''}.`;
    return report;
  }
}

/** The report without container contents or step details, for a planner's history. */
export function recoverySummary(report) {
  const at = (container) => container && { name: container.name, x: container.x, y: container.y, z: container.z };
  const tool = ({ pickaxe, source, container }) => ({
    pickaxe,
    source,
    ...(container && { container: at(container) }),
  });
  return {
    status: report.status,
    message: report.message,
    collected: report.collected,
    requested: report.requested,
    stored: report.stored,
    storeTrips: report.storeTrips,
    containers: report.containers.map(at),
    ...(report.initialPickaxe && { initialPickaxe: tool(report.initialPickaxe) }),
    ...(report.replacement && { replacement: tool(report.replacement) }),
  };
}
