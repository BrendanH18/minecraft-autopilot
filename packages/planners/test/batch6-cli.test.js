import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { timelineReport } from '../src/timeline-tools.js';
import { AUDIT_COMMANDS, routineAudit } from '../src/routine-audit.js';
import { testDirectory } from '../../../test/helpers.js';
import { CLI_PATH } from './cli-path.js';

const exec = promisify(execFile);

test('all 25 audit commands and a timeline command run offline as real CLI processes', {
  timeout: 120000,
}, async (t) => {
  const directory = await testDirectory(t);
  const samples = [
    {
      savedAt: '2026-01-01T00:00:00Z',
      player: { position: { x: 0, y: 64, z: 0 }, dimension: 'minecraft:overworld', health: 20, hunger: 15 },
      inventory: [{ name: 'minecraft:dirt', count: 2 }],
    },
    {
      savedAt: '2026-01-01T00:01:00Z',
      player: { position: { x: 3, y: 64, z: 4 }, dimension: 'minecraft:overworld', health: 17, hunger: 20 },
      inventory: [{ name: 'minecraft:dirt', count: 7 }],
    },
  ];
  const actions = [
    { type: 'set_home' },
    { type: 'collect', block: 'minecraft:oak_log', count: 8 },
    { type: 'wait', seconds: 6 },
    { type: 'goto', x: 4, y: 64, z: 0 },
    { type: 'deposit', item: 'minecraft:oak_log', count: 8 },
    { type: 'home' },
  ];
  const files = samples.map((_, i) => join(directory, `snapshot-${i}.json`)),
    routine = join(directory, 'routine.json');
  await Promise.all([
    ...files.map((file, i) => writeFile(file, JSON.stringify(samples[i]))),
    writeFile(routine, JSON.stringify(actions)),
  ]);
  const auditArgs = {
    allowlist: ['collect', 'wait'],
    'collect-ceiling': ['4'],
    'wait-ceiling': ['4'],
    'deposit-ceiling': ['4'],
    'travel-ceiling': ['10'],
    'altitude-bands': ['16'],
    'collect-streaks': ['2'],
    'wait-budget': ['4'],
    'execution-sections': ['2'],
    'split-collect': ['4'],
    'split-waits': ['4'],
    'split-deposits': ['4'],
    'pause-before': ['collect', '2'],
    'checkpoint-after': ['collect'],
    'repeat-step': ['2', '2'],
    'remove-range': ['1', '1'],
    'set-goto-height': ['70'],
  };
  assert.equal(AUDIT_COMMANDS.length, 25);
  const runs = AUDIT_COMMANDS.map(([signature]) => {
    const name = signature.split(' ')[0],
      args = auditArgs[name] ?? [];
    return ['audit', name, [routine, ...args], routineAudit(actions, name, ...args)];
  });
  runs.push(['timeline', 'item-rate', ['dirt', ...files], timelineReport(samples, 'item-rate', ['dirt'])]);
  for (const [group, name, params, expected] of runs) {
    // A nonexistent bridge proves these commands do not need a running backend.
    const { stdout, stderr } = await exec(process.execPath, [
      CLI_PATH,
      '--bridge',
      join(directory, 'does-not-exist.json'),
      '--json',
      group,
      name,
      ...params,
    ]);
    assert.deepEqual(JSON.parse(stdout), expected, `${group} ${name}`);
    assert.equal(stderr, '', `${group} ${name}`);
  }
});
