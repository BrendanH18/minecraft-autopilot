import test from 'node:test';
import assert from 'node:assert/strict';
import { access, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { Harness } from '../src/harness.js';
import { DemoDriver } from '../src/demo-driver.js';
import { startBridge } from '../src/bridge-server.js';
import { FabricAdapter } from '../src/fabric-adapter.js';
import { testDirectory } from './helpers.js';

async function fixture(t) {
  const directory = await testDirectory(t, 'bridge-');
  const discoveryPath = join(directory, 'bridge.json');
  const driver = new DemoDriver();
  const harness = new Harness(driver);
  const bridge = await startBridge(harness, { discoveryPath });
  const adapter = await FabricAdapter.connect(discoveryPath);
  t.after(async () => {
    await adapter.close();
    await bridge.close();
    await rm(directory, { recursive: true, force: true });
  });
  return { bridge, adapter, driver, harness, discoveryPath };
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
  let finishClose;
  const driverClosing = new Promise((_, reject) => {
    finishClose = () => reject(new Error('Driver failed to close.'));
  });
  driver.close = () => driverClosing;
  const bridge = await startBridge(new Harness(driver), { discoveryPath });
  const adapter = await FabricAdapter.connect(discoveryPath);
  assert.equal((await adapter.observe()).mode, 'manual');
  const closing = assert.rejects(bridge.close(), /Driver failed to close/);
  try {
    await assert.rejects(adapter.observe(), /Cannot reach the Minecraft bridge/);
  } finally {
    finishClose();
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
  await new Promise((resolve) => {
    const timer = setInterval(() => {
      if (harness.job) {
        clearInterval(timer);
        resolve();
      }
    }, 10);
  });
  await second.emergencyStop();
  await assert.rejects(executing, /stop|cancelled|released/i);
  await assert.rejects(adapter.execute({ type: 'eat' }), /released or expired|control/i);
  assert.equal((await adapter.observe()).mode, 'manual');
});

test('closing during a slow takeover releases the late lease without starting a heartbeat', async (t) => {
  const { adapter, harness } = await fixture(t);
  const request = adapter.request.bind(adapter);
  let acquired;
  const ready = new Promise((resolve) => {
    acquired = resolve;
  });
  let reply;
  const response = new Promise((resolve) => {
    reply = resolve;
  });
  adapter.request = async (path, body, signal) => {
    const result = await request(path, body, signal);
    if (body?.action === 'acquire') {
      acquired();
      await response;
    }
    return result;
  };
  const rejected = assert.rejects(adapter.acquire(), /cancelled/);
  await ready;
  assert.equal(harness.observe().mode, 'agent');
  const closing = adapter.close();
  reply();
  await Promise.all([rejected, closing]);
  assert.equal(adapter.leaseId, null);
  assert.equal(adapter.timer, null);
  assert.equal(harness.observe().mode, 'manual');
  await assert.rejects(adapter.acquire(), /closed/);
});

test('closing an adapter interrupts its action and rejects overlapping submissions', async (t) => {
  const { adapter, harness } = await fixture(t);
  let running;
  const started = new Promise((resolve) => {
    running = resolve;
  });
  const rejected = assert.rejects(
    adapter.execute(
      { type: 'wait', seconds: 30 },
      {
        onProgress: () => running(),
      },
    ),
    /released/,
  );
  await started;
  await assert.rejects(adapter.execute({ type: 'eat' }), /already running/);
  await adapter.close();
  await rejected;
  assert.equal(harness.observe().mode, 'manual');
  assert.equal(harness.observe().job.status, 'cancelled');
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

// The simulated driver proves dispatch and verification integration, not real Fabric gameplay.
test('Fabric-labelled connections dispatch bounded deposits and storage inspection through the bridge', async (t) => {
  const { adapter, driver } = await fixture(t);
  adapter.config.backend = 'fabric';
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
