import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { startBridge } from '../../../src/bridge-server.js';
import { Harness } from '../../../src/harness.js';
import { DemoDriver } from '../../../src/demo-driver.js';
import { suppliesReport } from '../src/supplies.js';
import { surveyView } from '../src/survey.js';
import { stockReport } from '../src/stock-tools.js';
import { sceneReport } from '../src/scene-tools.js';
import { logisticsReport } from '../src/logistics-tools.js';
import { terrainReport } from '../src/terrain-tools.js';
import { expeditionReport } from '../src/expedition-tools.js';
import { testDirectory } from '../../../test/helpers.js';
import { CLI_PATH } from './cli-path.js';

const exec = promisify(execFile);
// One command per group; each group's own tests run every command through its registrar.
const reports = [
  ['supplies', suppliesReport, 'need', 'oak_log', '20'],
  ['survey', surveyView, 'vitals'],
  ['stock', stockReport, 'kit-check', 'oak_log=8'],
  ['scene', sceneReport, 'blocks-home', '16'],
  ['logistics', logisticsReport, 'bundle-shortage', '3', 'oak_log=64', 'bread=4'],
  ['terrain', terrainReport, 'blocks-corridor', '0,64,0', '20,64,0', '3'],
  ['expedition', expeditionReport, 'route-budget', '5', '1', '3,64,4', '6,64,8'],
];

test('every observation report group crosses the bridge during another controller lease', {
  timeout: 60000,
}, async (t) => {
  const directory = await testDirectory(t),
    discoveryPath = join(directory, 'bridge.json');
  const harness = new Harness(new DemoDriver({ scenario: 'stocked' }), { leaseMs: 120000 });
  const bridge = await startBridge(harness, { discoveryPath });
  t.after(() => bridge.close());
  // Establish home before the observer exercises home-relative reports.
  const owner = '11111111-1111-4111-8111-111111111111';
  harness.acquire(owner);
  harness.start(owner, { type: 'set_home' });
  await harness.task;
  harness.job = null;
  const before = await harness.observe();
  for (const [group, report, name, ...args] of reports) {
    const { stdout, stderr } = await exec(process.execPath, [
      CLI_PATH,
      '--bridge',
      discoveryPath,
      '--json',
      group,
      name,
      '--',
      ...args,
    ]);
    assert.deepEqual(JSON.parse(stdout), JSON.parse(JSON.stringify(report(before, name, args))), `${group} ${name}`);
    assert.equal(stderr, '', `${group} ${name}`);
    assert.equal(harness.owner, owner, `${group} ${name} retained owner`);
  }
  const after = await harness.observe();
  assert.equal(after.mode, before.mode);
  assert.equal(after.job, null);
  assert.deepEqual(after.player, before.player);
  assert.deepEqual(after.inventory, before.inventory);
  assert.deepEqual(after.containers, before.containers);
});
