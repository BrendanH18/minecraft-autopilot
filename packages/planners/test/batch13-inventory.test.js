import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { Command } from 'commander';
import { PLANNING_GROUPS, EXTENSION_GROUPS } from '../src/planning-tools.js';
import { STRUCTURE_GROUPS } from '../src/planning-structures.js';
import { OPERATION_GROUPS } from '../src/planning-operations.js';
import { registerOfflineGroups } from '../src/offline-kit.js';
import { STRUCTURE_CASES } from './planning-structures-cases.js';
import { OPERATION_CASES } from './planning-operations-cases.js';
import { CLI_PATH } from './cli-path.js';

const cases = [...STRUCTURE_CASES, ...OPERATION_CASES];
const guides = [
  ['../docs/PLANNING-STRUCTURES.md', STRUCTURE_GROUPS],
  ['../docs/PLANNING-OPERATIONS.md', OPERATION_GROUPS],
];

test('every batch 13 planner is registered, documented and has an independent example', async () => {
  assert.deepEqual(
    EXTENSION_GROUPS.map((group) => group.name),
    ['stairplan', 'roundplan', 'rampart', 'warehouse', 'stripmine', 'herd', 'signalplan', 'linkplan'],
  );
  assert.equal(new Set([...PLANNING_GROUPS, ...EXTENSION_GROUPS].map((group) => group.name)).size, 48);
  const caseNames = cases.map(([group, command]) => `${group} ${command}`);
  const program = new Command();
  registerOfflineGroups(program, EXTENSION_GROUPS, { print() {} });
  for (const [file, groups] of guides) {
    const guide = await readFile(new URL(file, import.meta.url), 'utf8');
    let number = 0;
    for (const group of groups) {
      const names = group.commands.map((spec) => spec.signature.split(' ')[0]);
      assert.deepEqual(
        program.commands.find((c) => c.name() === group.name).commands.map((c) => c.name()),
        names,
      );
      assert.ok(
        guide.includes(`## \`${group.name}\`\n\n${group.note}\n`),
        `${group.name}: guide section must open with the group note`,
      );
      for (const spec of group.commands) {
        number += 1;
        assert.ok(caseNames.includes(`${group.name} ${spec.signature.split(' ')[0]}`), spec.signature);
        // The guide row is the contract: number, signature, ordered input types, behavior.
        const row = `| ${number} | \`${spec.signature}\` | \`${spec.types.join(',')}\` | ${spec.description} |`;
        assert.ok(guide.includes(row), `${group.name}: guide must contain the row ${row}`);
        assert.match(spec.description, /^[A-Z].*\.$/, `${group.name} ${spec.signature}: description is a sentence`);
        assert.ok(!spec.description.includes('|'), spec.signature);
      }
      const [, command] = cases.find(([name]) => name === group.name);
      assert.ok(
        guide.includes(`mc-agent ${group.name} ${command} `),
        `${group.name}: guide example uses the first worked case`,
      );
    }
  }
});

test('every offline group appears once in top-level help', () => {
  const help = execFileSync(process.execPath, [CLI_PATH, '--help'], { encoding: 'utf8' });
  // No other test runs itinerary or workarea through the shipped CLI.
  const names = [...PLANNING_GROUPS, ...EXTENSION_GROUPS].map((group) => group.name);
  for (const name of [...names, 'itinerary', 'workarea']) {
    assert.equal(
      help.split('\n').filter((line) => line.startsWith(`  ${name} `) || line === `  ${name}`).length,
      1,
      name,
    );
  }
});
