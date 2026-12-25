import test from 'node:test';
import assert from 'node:assert/strict';
import { access, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Harness } from '../src/harness.js';
import { DemoDriver } from '../src/demo-driver.js';
import { startBridge } from '../src/bridge-server.js';
import { FabricAdapter } from '../src/fabric-adapter.js';
import { demoBridge } from './cli-fixture.js';
import { testDirectory } from './helpers.js';

async function fixture(t) {
  const demo = await demoBridge(t);
  return { ...demo, adapter: await demo.connect() };
}

test('bridge rejects missing credentials, browser origins, wrong methods, and oversized requests', async (t) => {
  const { bridge, discoveryPath } = await fixture(t);
  const url = bridge.config.url;
  assert.equal((await stat(discoveryPath)).mode & 0o777, 0o600);
  assert.equal((await fetch(`${url}/v1/state`)).status, 401);
  const headers = { Authorization: `Bearer ${bridge.config.token}` };
  assert.equal(
    (await fetch(`${url}/v1/state`, { headers: { ...headers, Origin: 'https://example.com' } })).status,
    403,
  );
  assert.equal((await fetch(`${url}/v1/actions`, { headers })).status, 405);
  assert.equal((await fetch(`${url}/v1/actions`, { method: 'POST', headers, body: 'x'.repeat(9000) })).status, 413);
});

test('bridge stops accepting requests and releases ownership even when its driver fails to close', async (t) => {
  const directory = await testDirectory(t, 'bridge-close-');
  const discoveryPath = join(directory, 'bridge.json');
  const driver = new DemoDriver();
  const driverClosing = Promise.withResolvers();
  driver.close = () => driverClosing.promise;
  const bridge = await startBridge(new Harness(driver), { discoveryPath });
  const adapter = await FabricAdapter.connect(discoveryPath);
  assert.equal((await adapter.observe()).mode, 'manual');
  const closing = assert.rejects(bridge.close(), /Driver failed to close/);
  try {
    await assert.rejects(adapter.observe(), /Cannot reach the Minecraft bridge/);
  } finally {
    driverClosing.reject(new Error('Driver failed to close.'));
    await closing;
  }
  await assert.rejects(access(discoveryPath), { code: 'ENOENT' });
  await assert.rejects(access(`${discoveryPath}.lock`), { code: 'ENOENT' });
});

test('adapter performs a round trip, additional collection, eating, and manual handoff', async (t) => {
  const { adapter } = await fixture(t);
  await adapter.execute({ type: 'set_home' });
  await adapter.execute({ type: 'goto', x: 5, y: 64, z: 5 });
  await adapter.execute({ type: 'collect', block: 'oak_log', count: 8 });
  await adapter.execute({ type: 'collect', block: 'oak_log', count: 2 });
  await adapter.execute({ type: 'eat' });
  await adapter.execute({ type: 'home' });
  await adapter.release();
  const state = await adapter.observe();
  assert.equal(state.mode, 'manual');
  assert.deepEqual(state.player.position, state.home);
  assert.equal(state.player.hunger, 20);
  assert.equal(state.inventory.find((item) => item.name === 'minecraft:oak_log').count, 10);
});

test('a second process can stop the owner and the owner cannot resume', async (t) => {
  const { adapter, bridge, harness } = await fixture(t);
  const second = new FabricAdapter(bridge.config);
  const executing = adapter.execute({ type: 'wait', seconds: 30 });
  while (!harness.job) await delay(10);
  await second.emergencyStop();
  await assert.rejects(executing, /stop|cancelled|released/i);
  await assert.rejects(adapter.execute({ type: 'eat' }), /released or expired|control/i);
  assert.equal((await adapter.observe()).mode, 'manual');
});

test('closing during a slow takeover releases the late lease without starting a heartbeat', async (t) => {
  const { adapter, harness } = await fixture(t);
  const request = adapter.request.bind(adapter);
  const acquired = Promise.withResolvers();
  const reply = Promise.withResolvers();
  adapter.request = async (path, body, signal) => {
    const result = await request(path, body, signal);
    if (body?.action === 'acquire') {
      acquired.resolve();
      await reply.promise;
    }
    return result;
  };
  const rejected = assert.rejects(adapter.acquire(), /cancelled/);
  await acquired.promise;
  assert.equal(harness.observe().mode, 'agent');
  const closing = adapter.close();
  reply.resolve();
  await Promise.all([rejected, closing]);
  assert.equal(adapter.leaseId, null);
  assert.equal(adapter.timer, null);
  assert.equal(harness.observe().mode, 'manual');
  await assert.rejects(adapter.acquire(), /closed/);
});

test('closing an adapter interrupts its action and rejects overlapping submissions', async (t) => {
  const { adapter, harness } = await fixture(t);
  const started = Promise.withResolvers();
  const rejected = assert.rejects(
    adapter.execute(
      { type: 'wait', seconds: 30 },
      {
        onProgress: () => started.resolve(),
      },
    ),
    /released/,
  );
  await started.promise;
  await assert.rejects(adapter.execute({ type: 'eat' }), /already running/);
  await adapter.close();
  await rejected;
  assert.equal(harness.observe().mode, 'manual');
  assert.equal(harness.observe().job.status, 'cancelled');
});

test('an action is cancelled only when it may be running, so a refusal leaves an automatic retreat alone', async (t) => {
  const { adapter, driver, harness } = await fixture(t);
  let cancels = 0;
  const cancel = harness.cancel.bind(harness);
  harness.cancel = (message) => {
    cancels++;
    return cancel(message);
  };
  const count = async (run) => {
    cancels = 0;
    await run();
    return cancels;
  };
  await adapter.acquire();

  // The bridge refuses an action while a retreat or meal is under way.
  driver.isBusy = () => true;
  assert.equal(await count(() => assert.rejects(adapter.execute({ type: 'eat' }), /already running or stopping/)), 0);
  driver.isBusy = () => false;

  // The job ended by itself, so a cancel could only reach a retreat that began afterwards.
  driver.execute = async () => {
    throw new Error('No path.');
  };
  assert.equal(await count(() => assert.rejects(adapter.execute({ type: 'eat' }), /No path/)), 0);

  const waiting = (_action, { signal }) =>
    new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  const request = adapter.request.bind(adapter);
  for (const [lost, message] of [
    [new Error('Cannot reach the Minecraft bridge: socket hang up'), /socket hang up/],
    [Object.assign(new Error('Minecraft did not answer.'), { refused: false }), /did not answer/],
  ]) {
    driver.execute = waiting;
    adapter.request = async (path, body, signal) => {
      const result = await request(path, body, signal);
      if (path === '/v1/actions') throw lost;
      return result;
    };
    assert.equal(await count(() => assert.rejects(adapter.execute({ type: 'wait', seconds: 30 }), message)), 1);
    assert.equal(harness.observe().job.status, 'cancelled');
    adapter.request = request;
    await harness.task;
  }

  const controller = new AbortController();
  const aborted = adapter.execute(
    { type: 'wait', seconds: 30 },
    { signal: controller.signal, onProgress: () => controller.abort(new Error('Stopped by user.')) },
  );
  assert.equal(await count(() => assert.rejects(aborted, /Stopped by user/)), 1);
  assert.equal(harness.observe().job.status, 'cancelled');
});

test('only a 4xx reply counts as a refusal, since a timed-out Minecraft may still start the action', async (t) => {
  let status;
  const server = createServer((_request, response) => {
    response.writeHead(status, { 'Content-Type': 'application/json' }).end('{"error":"No."}');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const adapter = new FabricAdapter({ url: `http://127.0.0.1:${server.address().port}`, token: 'test' });
  for (const [code, refused] of [
    [400, true],
    [503, false],
  ]) {
    status = code;
    await assert.rejects(adapter.request('/v1/actions', {}), { message: 'No.', refused });
  }
});

test('takeover waits for a previous command’s cancelled native work to settle', async (t) => {
  const { adapter, driver } = await fixture(t);
  driver.operations = { busy: true };
  driver.isBusy = () => driver.operations.busy;
  setTimeout(() => {
    driver.operations.busy = false;
  }, 600);
  await adapter.execute({ type: 'set_home' });
  assert.equal(driver.operations.busy, false);
});

test('an interrupted build is returned only once its last block has settled, with every placed cell', async (t) => {
  const { adapter, driver, harness } = await fixture(t);
  const cells = [
    { x: 2, y: 64, z: 0 },
    { x: 3, y: 64, z: 0 },
  ];
  // The second block is in flight when the cancel lands; the driver counts it after the server answers, 400 ms on.
  driver.execute = async (action, { signal }) => {
    assert.equal(action.type, 'build');
    setTimeout(() => harness.cancel(), 50);
    await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
    await new Promise((resolve) => setTimeout(resolve, 400));
    throw Object.assign(signal.reason, { progress: 'Placed 2 of 2 cobblestone.', placed: cells });
  };
  await assert.rejects(adapter.execute({ type: 'build', block: 'cobblestone', cells }), (error) => {
    assert.equal(error.status, 'cancelled');
    assert.equal(error.message, 'Cancelled by agent. Placed 2 of 2 cobblestone.');
    assert.deepEqual(error.placed, cells);
    return true;
  });
});

test('demo deposits are bounded by the held count and storage inspection refreshes the read time', async (t) => {
  const { adapter, driver } = await fixture(t);
  driver.inventory.push({ slot: 1, name: 'minecraft:oak_log', count: 20 });
  await adapter.execute({ type: 'deposit', item: 'oak_log', count: 8 });
  let state = await adapter.observe();
  assert.equal(state.inventory.find((item) => item.name === 'minecraft:oak_log').count, 12);
  assert.deepEqual(state.containers[0].firstSeen, []);
  assert.deepEqual(state.containers[0].items, [{ name: 'minecraft:oak_log', count: 8 }]);
  const lastRead = state.containers[0].observedAt;
  await adapter.execute({ type: 'inspect_storage' });
  state = await adapter.observe();
  assert.ok(state.containers[0].observedAt >= lastRead);
  await assert.rejects(adapter.execute({ type: 'deposit', item: 'oak_log', count: 13 }), /Only 12/);
  await adapter.execute({ type: 'deposit', item: 'oak_log' });
  await adapter.release();
  state = await adapter.observe();
  assert.equal(state.mode, 'manual');
  assert.equal(state.containers[0].items[0].count, 20);
});
