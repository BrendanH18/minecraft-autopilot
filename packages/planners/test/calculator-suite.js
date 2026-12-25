import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { Command } from 'commander';
import { close } from './assert-close.js';
import { CLI_PATH } from './cli-path.js';

const LONG_LIST = Array(1001).fill('1').join(',');
// The input kinds named in the resource guides, with the values only that kind refuses.
const REFUSED_BY_KIND = {
  'number ≥0': [],
  'number >0': [0],
  'whole ≥0': [1.5],
  'whole >0': [0, 1.5],
  'fraction 0–1': [1.1],
  'number ≥0 list': [LONG_LIST],
  'number >0 list': [LONG_LIST],
  'whole-count list': [LONG_LIST],
};

const replaceAt = (args, position, value) => args.map((arg, i) => (i === position ? value : arg));

function testResults(group, calculate, register, cases, check) {
  for (const [command, args, expected] of cases) {
    test(`${group} ${command}: hand-calculated result`, async () => {
      check(calculate(command, args), expected);
      let printed;
      const program = new Command().exitOverride();
      register(program, {
        print: (value) => {
          printed = value;
        },
      });
      await program.parseAsync([group, command, ...args.map(String)], { from: 'user' });
      check(printed, expected);
    });
    test(`${group} ${command}: real CLI`, () => {
      const run = spawnSync(process.execPath, [CLI_PATH, group, command, ...args.map(String)], {
        encoding: 'utf8',
        timeout: 15000,
      });
      assert.equal(run.status, 0, run.stderr);
      check(JSON.parse(run.stdout), expected);
    });
  }
  test(`${group}: every registered command has a case`, () => {
    const registered = register(new Command(), { print() {} }).commands.map((command) => command.name());
    assert.deepEqual(cases.map(([command]) => command).sort(), registered.sort());
  });
  test(`${group}: unknown commands rejected`, () => {
    for (const command of ['unknown', 'toString']) assert.throws(() => calculate(command, []));
  });
}

// Geometry calculators report { result, note }, and a case expects the whole result.
export function testGeometryCalculator(group, calculate, register, cases) {
  testResults(group, calculate, register, cases, (report, expected) => {
    close(report.result, expected, 1e-8);
    assert.match(report.note, /Offline|Continuous|Abstract/);
  });
  for (const [command, args] of cases)
    test(`${group} ${command}: malformed input rejected`, () => {
      assert.throws(() => calculate(command, []));
      assert.throws(() => calculate(command, replaceAt(args, 0, 'NaN')));
    });
}

// Resource calculators report named fields, and a case expects some of them.
export function testResourceCalculator(group, calculate, register, cases) {
  testResults(group, calculate, register, cases, (report, expected) => {
    for (const [key, value] of Object.entries(expected)) close(report[key], value);
    assert.match(report.note, /Offline/);
  });
  const guide = readFileSync(new URL(`../docs/${group.toUpperCase()}.md`, import.meta.url), 'utf8');
  const rows = [...guide.matchAll(/^\| `([\w-]+)[^|]*\|[^|]*\| ([^|]+) \|$/gm)];
  const guideKinds = new Map(rows.map(([, command, kinds]) => [command, kinds.split(', ')]));
  for (const [command, args] of cases)
    test(`${group} ${command}: malformed input rejected`, () => {
      const kinds = guideKinds.get(command);
      assert.equal(kinds?.length, args.length, 'the guide names one input kind per argument');
      assert.throws(() => calculate(command, []));
      assert.throws(() => calculate(command, [...args, 1]));
      kinds.forEach((kind, position) => {
        assert.ok(REFUSED_BY_KIND[kind], `unknown input kind in the guide: ${kind}`);
        for (const value of ['NaN', '', ' ', -1, Infinity, 1000001, null, false, ...REFUSED_BY_KIND[kind]])
          assert.throws(
            () => calculate(command, replaceAt(args, position, value)),
            `argument ${position + 1} accepted ${String(value).slice(0, 20)}`,
          );
      });
    });
}
