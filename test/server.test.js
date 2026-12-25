import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import minecraftProtocol from 'minecraft-protocol';
import minecraftData from 'minecraft-data';
import { MineflayerDriver } from '../src/mineflayer-driver.js';
import { Harness } from '../src/harness.js';
import { testDirectory } from './helpers.js';

/** A local protocol server that logs each player in with `health`. */
async function protocolServer(health) {
  const data = minecraftData('1.21.1');
  const server = minecraftProtocol.createServer({
    host: '127.0.0.1',
    port: 0,
    version: '1.21.1',
    'online-mode': false,
    keepAlive: false,
    registryCodec: data.loginPacket.dimensionCodec,
  });
  server.on('playerJoin', (client) => {
    client.on('error', () => {});
    client.write('login', { ...data.loginPacket, entityId: 1 });
    client.write('position', { x: 0, y: 64, z: 0, yaw: 0, pitch: 0, flags: 0, teleportId: 1 });
    client.write('update_health', { health, food: 20, foodSaturation: 5 });
  });
  await once(server, 'listening');
  const close = () => {
    for (const client of Object.values(server.clients)) client.socket.destroy();
    server.close();
  };
  return { server, close };
}

test('standalone driver authenticates to a local protocol fixture, observes identity, saves home, and releases on death', {
  timeout: 15_000,
}, async (t) => {
  const directory = await testDirectory(t, 'server-');
  const { server, close } = await protocolServer(20);
  let peer;
  server.on('playerJoin', (client) => {
    peer = client;
  });
  let driver;
  let harness;
  const logged = [];
  const homesFile = join(directory, 'server-homes.json');
  await writeFile(homesFile, '{"a":');
  t.after(async () => {
    if (harness) await harness.close();
    else await driver?.close();
    close();
  });
  driver = await MineflayerDriver.connect(
    {
      host: '127.0.0.1',
      port: server.socketServer.address().port,
      account: 'HarnessTest',
      auth: 'offline',
      version: '1.21.1',
    },
    { log: (message) => logged.push(message), timeoutMs: 5000, storageDirectory: directory },
  );
  const state = driver.observe();
  assert.equal(state.player.name, 'HarnessTest');
  assert.equal(state.player.dimension, 'minecraft:overworld');
  assert.equal(state.player.health, 20);
  assert.equal(state.connected, true);
  const controller = new AbortController();
  // A damaged homes file is reported on joining and by `home`, not mistaken for having no homes.
  assert.ok(logged.some((message) => /^Saved homes are unavailable.*could not be read/.test(message)));
  await assert.rejects(
    driver.execute({ type: 'home' }, { signal: controller.signal, onProgress: () => {} }),
    /^Error: Saved homes are unavailable: .*could not be read .*fix or remove it\.$/,
  );
  await rm(homesFile);
  await driver.execute({ type: 'set_home' }, { signal: controller.signal, onProgress: () => {} });
  assert.deepEqual(driver.observe().home, state.player.position);
  const saved = JSON.parse(await readFile(homesFile, 'utf8'));
  assert.equal(Object.keys(saved).length, 1);
  harness = new Harness(driver);
  const { randomUUID } = await import('node:crypto');
  const owner = randomUUID();
  harness.acquire(owner);
  harness.start(owner, { type: 'wait', seconds: 30 });
  peer.write('update_health', { health: 0, food: 20, foodSaturation: 5 });
  await once(driver.bot, 'death');
  await harness.task;
  assert.match(harness.job.message, /died/);
  assert.equal(harness.observe().mode, 'manual');
  assert.equal(driver.bot.isAlive, false);
});

test('joining as a dead character fails promptly instead of waiting for a spawn that never comes', {
  timeout: 15_000,
}, async (t) => {
  const directory = await testDirectory(t, 'server-dead-');
  const { server, close } = await protocolServer(0);
  t.after(close);
  const started = Date.now();
  await assert.rejects(
    MineflayerDriver.connect(
      {
        host: '127.0.0.1',
        port: server.socketServer.address().port,
        account: 'DeadTest',
        auth: 'offline',
        version: '1.21.1',
      },
      { log: () => {}, timeoutMs: 10_000, storageDirectory: directory },
    ),
    /character is dead/,
  );
  assert.ok(Date.now() - started < 5000);
});
