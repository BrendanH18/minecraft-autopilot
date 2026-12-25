import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';

import { calculateOffline } from '../src/offline-kit.js';
import { ALL_PLANNING_GROUPS, BUILD_PLANNING_GROUPS } from '../src/planning-tools.js';
import { CLI_PATH } from './cli-path.js';

const groups = [
  'scaffold-plan',
  'beacon-plan',
  'tunnel-vent',
  'canal-lock',
  'sponge-plan',
  'ice-road',
  'furnace-bank',
  'brewing-bench',
  'orchardplan',
  'greenhouse',
  'maproom',
  'bookbind',
  'bannerhall',
  'harborplan',
  'aqueduct',
  'viaduct',
  'textile',
  'note-score',
  'library-plan',
  'mural',
];

test('the build planning inventory contains exactly 500 distinct commands', () => {
  assert.deepEqual(
    BUILD_PLANNING_GROUPS.map(({ name }) => name),
    groups,
  );
  const studyGroups = new Set(ALL_PLANNING_GROUPS.map(({ name }) => name));
  const commands = new Set();
  for (const { name, commands: specs } of BUILD_PLANNING_GROUPS) {
    assert.ok(studyGroups.has(name), `${name} is missing from the study inventory`);
    assert.equal(specs.length, 25, name);
    for (const { signature } of specs) commands.add(`${name} ${signature.split(' ')[0]}`);
  }
  assert.equal(commands.size, 500);
});

const samples = {
  'scaffold-plan': ['frame-grid', '9', '5', '4', '5'],
  'ice-road': ['turn-mix', '[[0,0],[3,0],[3,5],[0,5]]'],
};

// Every group registers through the same code, so two samples stand for all of them.
for (const [groupName, [command, ...args]] of Object.entries(samples)) {
  test(`mc-agent discovers and runs ${groupName} offline`, () => {
    const group = BUILD_PLANNING_GROUPS.find(({ name }) => name === groupName);
    const help = execFileSync(process.execPath, [CLI_PATH, groupName, '--help'], { encoding: 'utf8' });
    for (const { signature } of group.commands) {
      assert.ok(help.includes(signature), `Help is missing ${signature}`);
    }
    const output = execFileSync(process.execPath, [CLI_PATH, groupName, command, ...args], { encoding: 'utf8' });
    const direct = JSON.parse(output);
    assert.deepEqual(direct, calculateOffline(group, command, args));
    const request = JSON.stringify({ cases: [args] });
    const batch = execFileSync(process.execPath, [CLI_PATH, 'study', 'batch', groupName, command, request], {
      encoding: 'utf8',
    });
    assert.deepEqual(JSON.parse(batch).cases[0].result, direct.result);
  });
}
