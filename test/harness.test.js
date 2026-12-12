import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { Harness } from '../src/harness.js';
import { DemoDriver } from '../src/demo-driver.js';
import { SMELT_BUDGET_MS } from '../src/smelting.js';

test('lease cannot be stolen, expires, and never accepts a delayed heartbeat', async (t) => {
  let now = 0;
  const driver = new DemoDriver();
  const harness = new Harness(driver, { now: () => now });
  t.after(() => harness.close());
  const owner = randomUUID();
  harness.acquire(owner);
  assert.throws(() => harness.acquire(randomUUID()), /Another agent/);
  now = 7000;
  harness.heartbeat(owner);
  now = 14_000;
  assert.equal(harness.observe().mode, 'agent');
  now = 15_000;
  assert.equal(harness.observe().mode, 'manual');
  assert.throws(() => harness.heartbeat(owner), /released or expired/);
  assert.throws(() => harness.start(owner, { type: 'goto', x: 10, y: 64, z: 0 }), /released or expired/);
  assert.ok(driver.stopCount > 0);
});

test('emergency stop interrupts movement without later changing position', async (t) => {
  const driver = new DemoDriver();
  const harness = new Harness(driver);
  t.after(() => harness.close());
  const owner = randomUUID();
  harness.acquire(owner);
  harness.start(owner, { type: 'goto', x: 50, y: 64, z: 0 });
  await delay(130);
  harness.release('Player took control.');
  const stoppedPosition = { ...driver.player.position };
  await harness.task;
  await delay(150);
  assert.deepEqual(driver.player.position, stoppedPosition);
  assert.equal(harness.observe().job.status, 'cancelled');
  assert.equal(harness.observe().mode, 'manual');
});

test('invalid actions do not start jobs or mutate the player', async (t) => {
  const driver = new DemoDriver();
  const harness = new Harness(driver);
  t.after(() => harness.close());
  const owner = randomUUID();
  harness.acquire(owner);
  assert.throws(() => harness.start(owner, { type: 'goto', x: NaN, y: 64, z: 0 }));
  assert.throws(() => harness.start(owner, { type: 'collect', block: 'oak_log', count: 1000 }));
  assert.throws(() => harness.start(owner, { type: 'shell', command: 'anything' }));
  assert.equal(harness.observe().job, null);
  assert.deepEqual(driver.player.position, { x: 0, y: 64, z: 0 });
});

test('deadline stops an action that does not finish', async (t) => {
  const harness = new Harness(new DemoDriver(), { jobTimeoutMs: 30 });
  t.after(() => harness.close());
  const owner = randomUUID();
  harness.acquire(owner);
  harness.start(owner, { type: 'goto', x: 50, y: 64, z: 0 });
  await harness.task;
  assert.equal(harness.observe().job.status, 'failed');
  assert.match(harness.observe().job.message, /timed out/);
});

test('a second action cannot replace a running action', async (t) => {
  const harness = new Harness(new DemoDriver());
  t.after(() => harness.close());
  const owner = randomUUID();
  harness.acquire(owner);
  harness.start(owner, { type: 'wait', seconds: 10 });
  assert.throws(() => harness.start(owner, { type: 'eat' }), /already running/);
  harness.cancel();
  await harness.task;
});

test('immediate handoff prevents a queued action from dispatching', async (t) => {
  const driver = new DemoDriver();
  let dispatched = false;
  driver.execute = async () => {
    dispatched = true;
  };
  const harness = new Harness(driver);
  t.after(() => harness.close());
  const owner = randomUUID();
  harness.acquire(owner);
  harness.start(owner, { type: 'eat' });
  harness.release();
  assert.throws(() => harness.acquire(randomUUID()), /still stopping/);
  await harness.task;
  assert.equal(dispatched, false);
  assert.equal(harness.observe().job.status, 'cancelled');
  harness.acquire(randomUUID());
});

test('dimension changes release an idle session and pending native work prevents takeover', async (t) => {
  const driver = new DemoDriver();
  let identity = 'overworld';
  let busy = false;
  driver.identity = () => identity;
  driver.isBusy = () => busy;
  const harness = new Harness(driver);
  t.after(() => harness.close());
  harness.acquire(randomUUID());
  identity = 'the_nether';
  assert.equal(harness.observe().mode, 'manual');
  busy = true;
  assert.throws(() => harness.acquire(randomUUID()), /still stopping/);
  busy = false;
  harness.acquire(randomUUID());
});

test('deposit jobs report their container, including a failed deposit that may have moved items', async (t) => {
  const driver = new DemoDriver();
  const harness = new Harness(driver);
  t.after(() => harness.close());
  const owner = randomUUID();
  harness.acquire(owner);
  driver.inventory.push({ slot: 1, name: 'minecraft:oak_log', count: 4 });
  harness.start(owner, { type: 'deposit', item: 'oak_log', count: 3 });
  await harness.task;
  const chest = { name: 'minecraft:chest', x: 3, y: 64, z: 3 };
  assert.deepEqual(harness.observe().job.container, { ...chest, before: [] });
  const execute = driver.execute;
  driver.execute = async () => {
    throw Object.assign(new Error('The chest at 3 64 3 is full; deposited 0 of 1 oak_log.'), {
      container: { ...chest, before: [{ name: 'minecraft:oak_log', count: 3, extra: true }] },
    });
  };
  harness.start(owner, { type: 'deposit', item: 'oak_log', count: 1 });
  await harness.task;
  const job = harness.observe().job;
  assert.equal(job.status, 'failed');
  assert.deepEqual(job.container, { ...chest, before: [{ name: 'minecraft:oak_log', count: 3 }] });
  driver.execute = execute;
  harness.start(owner, { type: 'eat' });
  await harness.task;
  assert.equal('container' in harness.observe().job, false);
});

test('a withdrawal cancelled by the agent still reports the container it opened', async (t) => {
  const driver = new DemoDriver();
  const harness = new Harness(driver);
  t.after(() => harness.close());
  const owner = randomUUID();
  harness.acquire(owner);
  const chest = { name: 'minecraft:chest', x: 3, y: 64, z: 3 };
  let running;
  const started = new Promise((resolve) => {
    running = resolve;
  });
  driver.execute = async (_action, { signal }) => {
    running();
    await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
    throw Object.assign(new Error('aborted'), {
      container: { ...chest, before: [{ name: 'minecraft:oak_log', count: 20 }] },
    });
  };
  harness.start(owner, { type: 'withdraw', item: 'oak_log', count: 8 });
  await started;
  harness.cancel();
  await harness.task;
  const job = harness.observe().job;
  assert.equal(job.status, 'cancelled');
  assert.equal(job.message, 'Cancelled by agent.');
  assert.deepEqual(job.container, { ...chest, before: [{ name: 'minecraft:oak_log', count: 20 }] });
});

const SMELTED =
  'Smelted 1 of 3 stone. The furnace at 2 64 0 still holds the other 2, smelted or not, and any unburned fuel.';
/** A driver whose action runs until it is aborted, then rejects as `rejection()` says. */
function untilAborted(driver, rejection) {
  let running;
  const started = new Promise((resolve) => {
    running = resolve;
  });
  driver.execute = async (_action, { signal }) => {
    running();
    // The harness's deadline timer is unreferenced, so hold the event loop open until the abort arrives.
    const alive = setInterval(() => {}, 1000);
    await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
    clearInterval(alive);
    throw rejection();
  };
  return started;
}

test('a smelt gets 15 s more for each requested item before its deadline', async (t) => {
  const driver = new DemoDriver();
  untilAborted(driver, () => new Error('aborted'));
  const harness = new Harness(driver, { jobTimeoutMs: 1000 });
  t.after(() => harness.close());
  const owner = randomUUID();
  harness.acquire(owner);
  const delays = [];
  const schedule = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (callback, ms, ...rest) => {
    delays.push(ms);
    return schedule(callback, ms, ...rest);
  });
  for (const [action, timeoutMs] of [
    [{ type: 'smelt', item: 'stone', count: 1 }, 1000 + SMELT_BUDGET_MS],
    [{ type: 'smelt', item: 'charcoal', count: 16 }, 1000 + 16 * SMELT_BUDGET_MS],
    [{ type: 'craft', item: 'stick', count: 4 }, 1000],
    [{ type: 'wait', seconds: 2 }, 7000],
  ]) {
    delays.length = 0;
    harness.start(owner, action);
    assert.deepEqual(delays, [timeoutMs], action.type);
    harness.cancel();
    await harness.task;
  }
  assert.equal(SMELT_BUDGET_MS, 15_000);
});

test('the progress of an interrupted action follows the reason the job ended, once', async (t) => {
  const interrupted = () => Object.assign(new Error('aborted'), { progress: SMELTED });
  const endings = [
    ['cancelled', 'Cancelled by agent.', (harness) => harness.cancel()],
    ['cancelled', 'Emergency stop requested.', (harness) => harness.request('/v1/stop')],
    ['cancelled', 'Control lease expired.', (harness, clock) => (clock.now += 8000) && harness.observe()],
  ];
  for (const [status, reason, end] of endings) {
    const clock = { now: 0 };
    const driver = new DemoDriver();
    const started = untilAborted(driver, interrupted);
    const harness = new Harness(driver, { now: () => clock.now });
    t.after(() => harness.close());
    const owner = randomUUID();
    harness.acquire(owner);
    harness.start(owner, { type: 'smelt', item: 'stone', count: 3 });
    await started;
    end(harness, clock);
    // The job ends at once with the reason; the progress follows when the driver settles.
    assert.equal(harness.observe().job.message, reason);
    await harness.task;
    assert.deepEqual(
      [harness.observe().job.status, harness.observe().job.message],
      [status, `${reason} ${SMELTED}`],
      reason,
    );
    // Releasing afterwards neither repeats nor replaces it.
    harness.release();
    assert.equal(harness.observe().job.message, `${reason} ${SMELTED}`);
  }
  const driver = new DemoDriver();
  untilAborted(driver, interrupted);
  const timed = new Harness(driver, { jobTimeoutMs: 30 });
  t.after(() => timed.close());
  const owner = randomUUID();
  timed.acquire(owner);
  timed.start(owner, { type: 'goto', x: 50, y: 64, z: 0 });
  await timed.task;
  assert.deepEqual(
    [timed.observe().job.status, timed.observe().job.message],
    ['failed', `Action timed out. ${SMELTED}`],
  );
});

test('an empty or missing progress leaves the job message alone', async (t) => {
  for (const progress of ['', undefined, 3]) {
    const driver = new DemoDriver();
    const started = untilAborted(driver, () => Object.assign(new Error('aborted'), { progress }));
    const harness = new Harness(driver);
    t.after(() => harness.close());
    const owner = randomUUID();
    harness.acquire(owner);
    harness.start(owner, { type: 'smelt', item: 'stone', count: 3 });
    await started;
    harness.cancel();
    await harness.task;
    assert.equal(harness.observe().job.message, 'Cancelled by agent.');
  }
});
