import test from 'node:test';
import assert from 'node:assert/strict';
import { access, readFile, writeFile, mkdir } from 'node:fs/promises';
import { execFile, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { projectRoot } from '../src/config.js';
import { cleanupRuntime } from '../src/runtime.js';
import { Harness } from '../src/harness.js';
import { DemoDriver } from '../src/demo-driver.js';
import { startBridge } from '../src/bridge-server.js';
import { testDirectory } from './helpers.js';

test('the default CLI runtime is project-local regardless of shell working directory', async (t) => {
  const env = { ...process.env };
  delete env.MC_AGENT_HOME;
  const config = JSON.stringify(new URL('../src/config.js', import.meta.url));
  const script = `import { dataDirectory } from ${config}; process.stdout.write(dataDirectory);`;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: await testDirectory(t, 'elsewhere-'),
    env,
    encoding: 'utf8',
  });
  assert.equal(result.stdout, join(projectRoot, '.runtime'), result.stderr);
});

test('starting another bridge cannot replace a live bridge’s discovery file', async (t) => {
  const directory = await testDirectory(t, 'ownership-');
  const discoveryPath = join(directory, 'bridge.json');
  const first = await startBridge(new Harness(new DemoDriver()), { discoveryPath });
  t.after(() => first.close());
  const before = await readFile(discoveryPath, 'utf8');
  const unused = new Harness(new DemoDriver());
  t.after(() => unused.close());
  await assert.rejects(
    startBridge(unused, { discoveryPath }),
    /already running for .* Close it before starting another/,
  );
  assert.equal(await readFile(discoveryPath, 'utf8'), before);
  await assert.rejects(cleanupRuntime({ directory }), /Close the game/);
});

test('cleanup preserves sign-in tokens, homes, and unrelated files unless explicitly selected', async (t) => {
  const directory = await testDirectory(t, 'cleanup-');
  await mkdir(join(directory, 'auth'));
  await writeFile(join(directory, 'auth/token'), 'test-token');
  await writeFile(join(directory, 'server-homes.json'), '{}');
  await writeFile(join(directory, 'notes.txt'), 'keep this');
  await writeFile(join(directory, 'profile.json'), '{}');
  const preview = await cleanupRuntime({ directory, dryRun: true });
  assert.deepEqual(preview.paths, [join(directory, 'profile.json')]);
  await access(join(directory, 'profile.json'));
  await cleanupRuntime({ directory });
  await assert.rejects(access(join(directory, 'profile.json')));
  await access(join(directory, 'auth/token'));
  await access(join(directory, 'server-homes.json'));
  await access(join(directory, 'notes.txt'));
  await cleanupRuntime({ directory, includeAuth: true, includeHomes: true });
  await assert.rejects(access(join(directory, 'auth')));
  await assert.rejects(access(join(directory, 'server-homes.json')));
  await access(join(directory, 'notes.txt'));
});

test('server --version selects the Minecraft version instead of printing the CLI version', async (t) => {
  const directory = await testDirectory(t, 'cli-version-');
  const cli = join(projectRoot, 'src/cli.js');
  const result = await new Promise((resolve) =>
    execFile(
      process.execPath,
      [
        cli,
        '--bridge',
        join(directory, 'bridge.json'),
        'server',
        '--host',
        '127.0.0.1',
        '--port',
        '1',
        '--account',
        'Tester',
        '--auth',
        'offline',
        '--version',
        '1.21.1',
      ],
      { timeout: 20_000 },
      (error, stdout, stderr) => resolve({ error, stdout, stderr }),
    ),
  );
  assert.equal(result.stdout.trim(), '');
  assert.match(result.stderr, /Connecting to 127\.0\.0\.1:1/);
  assert.match(result.stderr, /ECONNREFUSED/);
  assert.equal(result.error?.killed, false, 'a refused connection should exit promptly');
});

test('a stop arriving while the demo bridge starts removes late startup files', async (t) => {
  const directory = await testDirectory(t, 'demo-stop-');
  const discoveryPath = join(directory, 'bridge.json');
  // Deliver the signal while startBridge still owns the listener and has not returned it to the CLI.
  const preload = `
    import fs from 'node:fs/promises';
    import { syncBuiltinESMExports } from 'node:module';
    const rename = fs.rename;
    fs.rename = async (from, to) => {
      await rename(from, to);
      if (to === ${JSON.stringify(discoveryPath)}) process.emit('SIGTERM');
    };
    syncBuiltinESMExports();
  `;
  const cli = join(projectRoot, 'src/cli.js');
  const result = await new Promise((resolve) =>
    execFile(
      process.execPath,
      ['--import', `data:text/javascript,${encodeURIComponent(preload)}`, cli, '--bridge', discoveryPath, 'demo'],
      { timeout: 5_000 },
      (error, stdout, stderr) => resolve({ error, stdout, stderr }),
    ),
  );
  assert.equal(result.error?.killed, false, result.stderr);
  assert.match(result.stderr, /Stopped by user/);
  await assert.rejects(access(discoveryPath), { code: 'ENOENT' });
  await assert.rejects(access(`${discoveryPath}.lock`), { code: 'ENOENT' });
});
