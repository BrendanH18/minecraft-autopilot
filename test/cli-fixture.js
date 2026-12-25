import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { startBridge } from '../src/bridge-server.js';
import { projectRoot } from '../src/config.js';
import { DemoDriver } from '../src/demo-driver.js';
import { FabricAdapter } from '../src/fabric-adapter.js';
import { Harness } from '../src/harness.js';
import { testDirectory } from './helpers.js';

export const cliPath = join(projectRoot, 'src/cli.js');

/** Runs the CLI without the caller's planner settings. Resolves whatever the exit code; `json` parses stdout when read. */
export function runCli(args, { env } = {}) {
  const inherited = { ...process.env };
  for (const name of ['MC_AGENT_MODEL', 'MC_AGENT_OLLAMA']) delete inherited[name];
  return new Promise((resolve) =>
    execFile(
      process.execPath,
      [cliPath, ...args],
      { timeout: 30_000, env: { ...inherited, ...env } },
      (error, stdout, stderr) =>
        resolve({
          error,
          code: error ? (error.code ?? 1) : 0,
          stdout,
          stderr,
          get json() {
            return stdout.trim() ? JSON.parse(stdout) : null;
          },
        }),
    ),
  );
}

/** Like runCli, but rejects on failure with stdout and stderr on the error. */
export async function execCli(args, options) {
  const { error, stdout, stderr } = await runCli(args, options);
  if (error) throw Object.assign(error, { stdout, stderr });
  return { stdout, stderr };
}

/** A bridge over a demo driver. `run` and `exec` call the CLI on it, `read` parses exec's output, `connect` adds a client. */
export async function demoBridge(t, { prefix = 'demo-bridge-', scenario, leaseMs, driver } = {}) {
  const directory = await testDirectory(t, prefix);
  const discoveryPath = join(directory, 'bridge.json');
  driver ??= new DemoDriver({ scenario });
  const harness = new Harness(driver, { leaseMs });
  const bridge = await startBridge(harness, { discoveryPath });
  const adapters = [];
  t.after(async () => {
    for (const adapter of adapters) await adapter.close();
    await bridge.close();
  });
  let acquisitions = 0;
  const acquire = harness.acquire.bind(harness);
  harness.acquire = (...args) => {
    acquisitions++;
    return acquire(...args);
  };
  const env = { MC_AGENT_HOME: directory };
  const exec = (...args) => execCli(['--bridge', discoveryPath, ...args], { env });
  return {
    directory,
    discoveryPath,
    driver,
    harness,
    bridge,
    acquisitions: () => acquisitions,
    run: (...args) => runCli(['--bridge', discoveryPath, ...args], { env }),
    exec,
    read: async (...args) => JSON.parse((await exec(...args)).stdout),
    async connect() {
      const adapter = await FabricAdapter.connect(discoveryPath);
      adapters.push(adapter);
      return adapter;
    },
  };
}

/** Serves `handler(request, body)`'s result as JSON on a local port, like Ollama, and returns the URL. */
export async function fakeOllama(t, handler) {
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    response.setHeader('Content-Type', 'application/json');
    response.end(
      JSON.stringify(await handler(request, chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null)),
    );
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  return `http://127.0.0.1:${server.address().port}`;
}

/** An MCP client connected to `mc-agent mcp` on the bridge. */
export async function mcpClient(t, discoveryPath) {
  const client = new Client({ name: 'minecraft-test', version: '1.0.0' });
  t.after(() => client.close());
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [cliPath, '--bridge', discoveryPath, 'mcp'],
      stderr: 'pipe',
    }),
  );
  return client;
}
