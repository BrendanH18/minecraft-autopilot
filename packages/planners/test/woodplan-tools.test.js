import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Command } from 'commander';
import { registerWoodplanTools } from '../src/woodplan-tools.js';
import { CLI_PATH } from './cli-path.js';

test('each woodworking command reports the documented output, inputs, and batching', () => {
  const program = new Command();
  let report;
  registerWoodplanTools(program, { print: (value) => (report = value) });
  const guide = readFileSync(new URL('../docs/WOODPLAN.md', import.meta.url), 'utf8');
  const rows = [...guide.matchAll(/^\| `([\w-]+)` \| (\d+) \| (.+?) \|$/gm)];
  assert.equal(rows.length, 25);
  assert.deepEqual(
    program.commands[0].commands.map((cmd) => cmd.name()),
    rows.map((row) => row[1]),
  );
  for (const [, command, yieldCount, inputs] of rows) {
    const yieldPerCraft = Number(yieldCount);
    const requested = yieldPerCraft + 1;
    const ingredients = {};
    for (const entry of inputs.split(', ')) {
      const [, amount, item] = /^(\d+) (.+)$/.exec(entry);
      ingredients[item.replaceAll(' ', '_')] = Number(amount) * 2;
    }
    program.parse(['woodplan', command, String(requested)], { from: 'user' });
    assert.deepEqual(report.result, {
      output: command.replaceAll('-', '_'),
      requested,
      batches: 2,
      produced: yieldPerCraft * 2,
      surplus: yieldPerCraft - 1,
      ingredients,
    });
  }
});

test('core CLI budgets two batches for seven oak hanging signs', () => {
  const { result } = JSON.parse(
    execFileSync(process.execPath, [CLI_PATH, 'woodplan', 'oak-hanging-sign', '7'], { encoding: 'utf8' }),
  );
  assert.deepEqual(result, {
    output: 'oak_hanging_sign',
    requested: 7,
    batches: 2,
    produced: 12,
    surplus: 5,
    ingredients: { stripped_oak_log: 12, chain: 4 },
  });
});
