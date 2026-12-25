import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { Command } from 'commander';
import { PLANNING_GROUPS } from '../src/planning-tools.js';
import { calculateOffline, readInput, registerOfflineGroups } from '../src/offline-kit.js';
import { SPATIAL_EXAMPLES } from '../src/planning-examples-spatial.js';
import { RESOURCE_CASES } from './planning-resources-cases.js';
import { ANALYSIS_CASES } from './planning-analysis-cases.js';
import { COORDINATION_CASES } from './planning-coordination-cases.js';
import { CLI_PATH } from './cli-path.js';

const cases = [...SPATIAL_EXAMPLES, ...RESOURCE_CASES, ...ANALYSIS_CASES, ...COORDINATION_CASES];

test('every batch 10 command is registered, documented and has an independent example', async () => {
  const caseNames = cases.map(([group, command]) => `${group} ${command}`);
  const program = new Command();
  registerOfflineGroups(program, PLANNING_GROUPS, { print() {} });
  const docs = (
    await Promise.all(
      ['SPATIAL', 'RESOURCES', 'ANALYSIS', 'COORDINATION'].map((name) =>
        readFile(new URL(`../docs/PLANNING-${name}.md`, import.meta.url), 'utf8'),
      ),
    )
  ).join('\n');
  for (const group of PLANNING_GROUPS) {
    assert.match(group.note, /Offline/, group.name);
    const names = group.commands.map((c) => c.signature.split(' ')[0]);
    assert.deepEqual(
      program.commands.find((c) => c.name() === group.name).commands.map((c) => c.name()),
      names,
    );
    for (const command of group.commands) {
      assert.ok(caseNames.includes(`${group.name} ${command.signature.split(' ')[0]}`), command.signature);
      assert.ok(docs.includes(command.signature), `${group.name}: guide missing ${command.signature}`);
    }
  }
});

test('offline inputs reject malformed, oversized, and nonfinite values', () => {
  for (const type of ['n', 'q', 'p', 'i', 'c', 's', 'r']) {
    for (const value of ['', ' ', 'NaN', 'Infinity', null, true, {}, '1000001']) {
      assert.throws(() => readInput(value, type), `${type}: ${value}`);
    }
  }
  for (const type of ['l', 'L', 'P', 'C', 'S']) {
    assert.throws(() => readInput('1,,2', type));
    assert.throws(() => readInput(Array(1002).join('1,'), type));
  }
  assert.throws(() => readInput('[[0,1],[3,2]]', 'intervals'));
  assert.throws(() => readInput('[[null,1]]', 'points2'));
  assert.throws(() => readInput('[[1,2,3]]', 'points2'));
  assert.throws(() => readInput('[]', 'points3'));
  const group = {
    name: 'test',
    note: 'Offline',
    commands: [{ signature: 'large <n>', types: ['c'], run: () => Array(1001).fill(0) }],
  };
  assert.throws(() => calculateOffline(group, 'large', ['1']));
  assert.throws(() => calculateOffline(group, 'missing', ['1']));
});

test('the CLI accepts a negative operand without a -- separator', () => {
  const output = execFileSync(process.execPath, [CLI_PATH, 'vector', 'scale', '[[1,2,3]]', '-2'], { encoding: 'utf8' });
  assert.deepEqual(JSON.parse(output).result, [[-2, -4, -6]]);
});

test('invalid batch 10 CLI input fails without emitting a successful report', () => {
  const result = spawnSync(process.execPath, [CLI_PATH, 'interval-set', 'covered', '[[2,1]]'], {
    encoding: 'utf8',
  });
  assert.notEqual(result.status, 0);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /Interval starts/);
});
