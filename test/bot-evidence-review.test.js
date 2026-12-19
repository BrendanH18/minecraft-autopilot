import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Command } from 'commander';
import { parseOptions } from '../scripts/live-bot-acceptance.js';
import { registerAcceptanceTools } from '../src/acceptance-tools.js';
import { testDirectory } from './helpers.js';

const commit = 'a'.repeat(40);
const jarSha256 = 'b'.repeat(64);
const cleanSource = { commit, dirty: false };
const candidate = { ...cleanSource, sourceAtFinish: cleanSource };
const run = (minute, scenarios, { model = null, environment = candidate, minecraft } = {}) => ({
  schema: 'minecraft-agent/live-bot-acceptance/1',
  finishedAt: `2026-11-22T10:0${minute}:00.000Z`,
  environment,
  minecraft: { serverLog: undefined, serverVersion: '1.21.1', jarSha256, ...minecraft },
  options: { model },
  scenarios: scenarios.map((scenario) => ({ checks: [{ pass: true }], ...scenario })),
});

async function review(t, runs) {
  const directory = await testDirectory(t, 'bot-evidence-');
  const defaultLog = join(directory, 'default-server.out');
  const defaultOutput = 'default server output';
  await writeFile(defaultLog, defaultOutput);
  const files = await Promise.all(
    runs.map(async (result, i) => {
      const file = join(directory, `results-${i}.json`);
      if (result.minecraft && Object.hasOwn(result.minecraft, 'serverLog') && !result.minecraft.serverLog) {
        result.minecraft = {
          serverLogSha256: createHash('sha256').update(defaultOutput).digest('hex'),
          ...result.minecraft,
          serverLog: defaultLog,
        };
      }
      await writeFile(file, JSON.stringify(result));
      return file;
    }),
  );
  const program = new Command();
  const reports = [];
  registerAcceptanceTools(program, { print: (report) => reports.push(report), directory });
  return {
    directory,
    files,
    reports,
    parse: (...options) =>
      program.parseAsync(['acceptance', 'review-bot', ...files, '--commit', commit, ...options], { from: 'user' }),
  };
}

test('review-bot groups coverage and prefers the latest attempt over older attempts and later skips', async (t) => {
  const { files, reports, parse } = await review(t, [
    run(2, [{ id: 'withdraw', status: 'fail', reason: 'No transfer' }]),
    run(
      1,
      [
        { id: 'recovery-timeout', status: 'pass' },
        { id: 'cobblestone-hostiles-dimension', status: 'pass' },
        { id: 'withdraw', status: 'pass' },
        { id: 'withdraw-craft-model', status: 'pass', observations: { model: 'local-model' } },
      ],
      { model: 'local-model' },
    ),
    run(3, [
      { id: 'withdraw-craft-model', status: 'skipped' },
      { id: 'stale-removal-model', status: 'skipped' },
    ]),
  ]);
  await parse();
  const [report] = reports;
  assert.deepEqual(report.rejected, []);
  assert.equal(report.offlineCoverage, undefined);
  assert.match(report.runs[0].serverLog, /default-server\.out$/);
  assert.deepEqual(report.runs[0].sourceAtFinish, cleanSource);
  const gate = (id) => report.gates.find(({ gate }) => gate === id);
  const withdraw = gate('bot-withdraw-craft');
  assert.equal(withdraw.offline.find(({ id }) => id === 'withdraw').status, 'fail');
  assert.equal(withdraw.offline.find(({ id }) => id === 'withdraw').file, files[0]);
  assert.equal(withdraw.offline.find(({ id }) => id === 'craft-bootstrap').status, 'missing');
  assert.equal(withdraw.realModel[0].status, 'pass');
  assert.equal(withdraw.realModel[0].model, 'local-model');
  assert.deepEqual(withdraw.summary.offline, { pass: 0, fail: 1, skipped: 0, missing: withdraw.offline.length - 1 });
  assert.deepEqual(withdraw.summary.realModel, { pass: 1, fail: 0, skipped: 0, missing: 0 });
  assert.equal(gate('collect-and-store-verification').realModel[0].status, 'skipped');
  assert.deepEqual(gate('cobblestone-hostiles-dimension').summary.offline, {
    pass: 1,
    fail: 0,
    skipped: 0,
    missing: 0,
  });
  for (const id of ['collection-pit-recovery', 'bot-mining-timeout'])
    assert.equal(gate(id).offline.find(({ id }) => id === 'recovery-timeout').status, 'pass');
  // The bot runs of the Fabric eating, full-inventory and tool-loss checks, and the richer-criteria scenarios, belong
  // to no bot gate; they are listed separately.
  assert.deepEqual(
    report.supplemental.map(({ id }) => id),
    [
      'restore-delivery-model',
      'limited-craft-model',
      'eat-timeout',
      'low-health-retreat',
      'eat-retreat-timeout',
      'collect-full-inventory',
      'collect-tool-loss',
      'collect-overflow',
      'collect-overflow-no-storage',
      'collect-overflow-storage-full',
      'tool-loss-withdraw',
      'tool-loss-craft',
      'tool-loss-no-replacement',
      'tool-loss-return-blocked',
      'ensure-pickaxe-withdraw',
      'ensure-pickaxe-craft',
      'stuck-water',
      'stuck-enclosure',
      'stuck-pit',
      'criteria-total',
      'criteria-total-stale',
      'criteria-waypoint',
      'criteria-total-at-waypoint',
      'criteria-time-budget',
      'task-logs',
      'task-blocked',
      'task-tools',
      'task-charcoal',
      'task-shed',
      'task-guard',
      'task-stack',
      'task-guard-30m',
      'task-full',
      'task-hungry',
      'task-warm',
      'task-trees',
      'task-rise',
      'task-crown',
      'task-stumps',
      'task-guard-meals',
      'delivery-trees-model',
      'delivery-rise-model',
      'delivery-stumps-model',
      'smelt-exact',
      'smelt-charcoal-logs',
      'smelt-place-furnace',
      'smelt-missing-fuel',
      'smelt-no-furnace',
      'smelt-furnace-in-use',
      'smelt-cancel',
      'smelt-stop',
      'build-floor',
      'build-wall',
      'build-bridge',
      'build-occupied',
      'build-missing-blocks',
      'build-unsupported',
      'build-cancel',
      'build-stop',
    ],
  );
  assert.ok(report.gates.every(({ offline }) => offline.every(({ id }) => !id.startsWith('eat-'))));
});

test('review-bot requires complete offline coverage and permits skipped real-model scenarios', async (t) => {
  const { scenarios } = parseOptions(['--all'], {});
  const records = scenarios.map(({ id, requiresModel }) => ({ id, status: requiresModel ? 'skipped' : 'pass' }));
  const { reports, parse } = await review(t, [run(1, records.slice(0, 4)), run(2, records.slice(4))]);
  await parse('--require-offline');
  assert.deepEqual(reports[0].offlineCoverage, {
    complete: true,
    summary: { pass: records.filter(({ status }) => status === 'pass').length, fail: 0, skipped: 0, missing: 0 },
    incomplete: [],
  });
});

test('review-bot strict coverage reports failed, skipped, and missing offline scenarios', async (t) => {
  const { scenarios } = parseOptions(['--all'], {});
  const records = scenarios
    .filter(({ requiresModel, id }) => !requiresModel && id !== 'criteria-waypoint')
    .map(({ id }) => ({ id, status: id === 'collect-full-inventory' ? 'skipped' : 'pass' }));
  const { files, reports, parse } = await review(t, [
    run(1, records),
    run(2, [{ id: 'withdraw', status: 'fail', reason: 'No transfer' }]),
  ]);
  await assert.rejects(() => parse('--require-offline'), /3 offline bot scenario\(s\) lack a passing result/);
  const { complete, summary, incomplete } = reports[0].offlineCoverage;
  assert.equal(complete, false);
  assert.deepEqual(summary, { pass: records.length - 2, fail: 1, skipped: 1, missing: 1 });
  assert.deepEqual(
    incomplete.map(({ id, status }) => ({ id, status })),
    [
      { id: 'withdraw', status: 'fail' },
      { id: 'collect-full-inventory', status: 'skipped' },
      { id: 'criteria-waypoint', status: 'missing' },
    ],
  );
  assert.equal(incomplete[0].file, files[1]);
  assert.equal(incomplete[0].reason, 'No transfer');
});

test('review-bot rejects passes without supported server provenance and runs with changed or unverified source', async (t) => {
  const passing = [{ id: 'withdraw', status: 'pass' }];
  const { reports, parse } = await review(t, [
    run(1, passing, { minecraft: { serverVersion: null } }),
    run(2, passing, { minecraft: { serverVersion: '1.21.4' } }),
    run(3, passing, { minecraft: { jarSha256: undefined } }),
    run(4, passing, { minecraft: { jarSha256: 'incorrect' } }),
    run(5, passing, { environment: { commit, dirty: false, sourceAtFinish: { commit, dirty: true } } }),
    run(6, passing, {
      environment: { commit, dirty: false, sourceAtFinish: { commit: 'c'.repeat(40), dirty: false } },
    }),
    run(7, passing, { environment: { commit, dirty: false, sourceAtFinish: { commit: null, dirty: null } } }),
    run(8, passing, { environment: cleanSource }),
  ]);
  await assert.rejects(parse, /8 bot result file\(s\) rejected/);
  const [report] = reports;
  assert.deepEqual(report.runs, []);
  assert.deepEqual(report.serverJarSha256s, []);
  assert.match(report.rejected[0].reason, /Minecraft 1\.21\.1 server; recorded unknown/);
  assert.match(report.rejected[1].reason, /Minecraft 1\.21\.1 server; recorded 1\.21\.4/);
  for (const { reason } of report.rejected.slice(2, 4)) assert.match(reason, /server jar SHA-256/);
  for (const { reason } of report.rejected.slice(4, 7)) assert.match(reason, /same clean candidate commit/);
  assert.match(report.rejected[7].reason, /source state at finish/);
});

test('review-bot finds copied logs and reports distinct server jars across passing runs', async (t) => {
  const otherJar = 'a'.repeat(64);
  const log = 'server output';
  const serverLogSha256 = createHash('sha256').update(log).digest('hex');
  const { directory, files, reports, parse } = await review(t, [
    run(1, [{ id: 'withdraw', status: 'pass' }], {
      minecraft: { serverLog: '/runner/server.out', serverLogSha256 },
    }),
    run(2, [{ id: 'craft-bootstrap', status: 'pass' }], { minecraft: { jarSha256: otherJar } }),
    run(3, [{ id: 'stale-removal-model', status: 'skipped' }], {
      minecraft: { serverVersion: null, jarSha256: null },
    }),
  ]);
  const logDirectory = join(directory, 'server');
  await mkdir(logDirectory);
  const logFile = join(logDirectory, 'server.out');
  await writeFile(logFile, log);
  const artifactFile = join(directory, 'results.json');
  await rename(files[0], artifactFile);
  files[0] = artifactFile;

  await parse();
  const [report] = reports;
  assert.deepEqual(report.serverJarSha256s, [otherJar, jarSha256]);
  assert.equal(report.runs[0].serverLogPath, logFile);
  assert.equal(report.runs[0].serverLog, '/runner/server.out');
  assert.equal(report.runs[0].serverLogSha256, serverLogSha256);
  assert.equal(report.runs[0].serverVersion, '1.21.1');
  assert.equal(report.runs[0].serverJarSha256, jarSha256);
  assert.deepEqual(report.runs[0].sourceAtFinish, { commit, dirty: false });
  assert.match(report.runs[1].serverLogPath, /default-server\.out$/);
  assert.equal(report.runs[2].serverJarSha256, null);

  await writeFile(logFile, 'an unrelated run');
  await assert.rejects(parse, /1 bot result file\(s\) rejected/);
  assert.match(reports.at(-1).rejected[0].reason, /server log matching the recorded SHA-256/);
});

test('review-bot prefers the recorded log when the results file sits beside another run', async (t) => {
  const original = await testDirectory(t, 'original-bot-log-');
  const recorded = join(original, 'server.out');
  await writeFile(recorded, 'actual server log');
  const { directory, files, reports, parse } = await review(t, [
    run(1, [{ id: 'withdraw', status: 'pass' }], {
      minecraft: {
        serverLog: recorded,
        serverLogSha256: createHash('sha256').update('actual server log').digest('hex'),
      },
    }),
  ]);
  await mkdir(join(directory, 'server'));
  await writeFile(join(directory, 'server', 'server.out'), 'different server log');
  const result = join(directory, 'results.json');
  await rename(files[0], result);
  files[0] = result;
  await parse();
  assert.equal(reports[0].runs[0].serverLogPath, recorded);
});

test('review-bot rejects dirty, different-commit and malformed files without counting their passes', async (t) => {
  const passing = [{ id: 'withdraw', status: 'pass' }];
  const modelPass = { id: 'withdraw-craft-model', status: 'pass', observations: { model: 'local-model' } };
  const { reports, files, parse } = await review(t, [
    run(1, passing, { environment: { commit, dirty: true } }),
    run(2, passing, { environment: { commit: 'b'.repeat(40), dirty: false } }),
    run(3, [...passing, ...passing]),
    {},
    run(4, [{ ...passing[0], checks: [] }]),
    run(5, [{ ...passing[0], checks: [{ pass: false }] }]),
    run(6, [modelPass], { model: 'local-model' }),
    run(7, [modelPass], { model: 'different-model' }),
    { ...run(8, passing), minecraft: {} },
    run(9, [...passing, { id: 'withdraww', status: 'skipped' }]),
    run(9, passing, { minecraft: { serverLogSha256: null } }),
  ]);
  await assert.rejects(parse, /10 bot result file\(s\) rejected/);
  const [report] = reports;
  assert.match(report.rejected[0].reason, /clean worktree/);
  assert.match(report.rejected[1].reason, /does not match/);
  assert.match(report.rejected[2].reason, /duplicate scenario IDs/);
  assert.match(report.rejected[4].reason, /at least one check/);
  assert.match(report.rejected[5].reason, /all checks must pass/);
  assert.match(report.rejected[6].reason, /did not record the configured real model/);
  assert.match(report.rejected[7].reason, /serverLog/);
  assert.match(report.rejected[8].reason, /Unknown bot scenario: withdraww/);
  assert.match(report.rejected[9].reason, /server log matching the recorded SHA-256/);
  assert.deepEqual(
    report.runs.map(({ file }) => file),
    [files[6]],
  );
  const gate = report.gates.find(({ gate }) => gate === 'bot-withdraw-craft');
  assert.equal(gate.offline.find(({ id }) => id === 'withdraw').status, 'missing');
  assert.equal(gate.realModel[0].status, 'pass');
  assert.equal(gate.realModel[0].file, files[6]);
});

test('review-bot never counts Fabric development-client pre-check results as bot evidence', async (t) => {
  const passing = [{ id: 'withdraw', status: 'pass' }];
  const { reports, parse } = await review(t, [
    { ...run(1, passing), schema: 'minecraft-agent/live-fabric-acceptance/1', backend: 'fabric' },
  ]);
  await assert.rejects(parse, /1 bot result file\(s\) rejected/);
  const [report] = reports;
  assert.equal(report.runs.length, 0);
  assert.equal(report.rejected.length, 1);
});

test('review-bot rejects packaged-jar Fabric pre-checks, and any Fabric result relabelled with the bot schema', async (t) => {
  const passing = [{ id: 'withdraw', status: 'pass' }];
  const packaged = { archive: '/dist/minecraft-agent-0.1.0.zip', archiveSha256: 'c'.repeat(64), jars: [] };
  const { reports, parse } = await review(t, [
    { ...run(1, passing), schema: 'minecraft-agent/live-fabric-packaged-acceptance/1', backend: 'fabric', packaged },
    { ...run(2, passing), backend: 'fabric', packaged },
    { ...run(3, passing), packaged },
    { ...run(4, passing), backend: 'fabric' },
  ]);
  await assert.rejects(parse, /4 bot result file\(s\) rejected/);
  const [report] = reports;
  assert.equal(report.runs.length, 0);
  for (const { reason } of report.rejected)
    assert.match(
      reason,
      /Fabric pre-check results \(development client or packaged jars\) are never bot or release evidence/,
    );
  const gate = report.gates.find(({ gate }) => gate === 'bot-withdraw-craft');
  assert.equal(gate.offline.find(({ id }) => id === 'withdraw').status, 'missing');
});

test('review-bot refuses the offline portion of RunPod pre-checks too', async (t) => {
  const { reports, parse } = await review(t, [
    { ...run(1, [{ id: 'withdraw', status: 'pass' }]), modelPrecheck: { host: 'runpod' } },
  ]);
  await assert.rejects(parse, /1 bot result file\(s\) rejected/);
  assert.equal(reports[0].runs.length, 0);
  assert.match(reports[0].rejected[0].reason, /RunPod pre-check/);
});

test('review-bot rejects Boat real-model pre-checks, including their offline scenarios', async (t) => {
  const modelPass = { id: 'withdraw-craft-model', status: 'pass', observations: { model: 'qwen3:1.7b' } };
  const modelPrecheck = { host: 'boat', note: 'Real-model pre-check: a small model on the CPU of a Boat sandbox.' };
  const { reports, parse } = await review(t, [
    { ...run(1, [modelPass, { id: 'withdraw', status: 'pass' }], { model: 'qwen3:1.7b' }), modelPrecheck },
  ]);
  await assert.rejects(parse, /1 bot result file\(s\) rejected/);
  const [report] = reports;
  assert.equal(report.runs.length, 0);
  assert.match(report.rejected[0].reason, /Real-model pre-check results \(a small model on a Boat CPU\)/);
  const gate = report.gates.find(({ gate }) => gate === 'bot-withdraw-craft');
  assert.equal(gate.realModel[0].status, 'missing');
  assert.equal(gate.offline.find(({ id }) => id === 'withdraw').status, 'missing');
});
