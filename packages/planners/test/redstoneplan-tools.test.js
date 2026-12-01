import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Command } from 'commander';
import { registerRedstoneplanTools } from '../src/redstoneplan-tools.js';
import { CLI_PATH } from './cli-path.js';

test('each redstone command budgets its documented ingredients in whole batches', () => {
  const program = new Command();
  let report;
  registerRedstoneplanTools(program, { print: (value) => (report = value) });
  const guide = readFileSync(new URL('../docs/REDSTONEPLAN.md', import.meta.url), 'utf8');
  const rows = [...guide.matchAll(/^\| `([\w-]+)` \| (\d+) \| (.+?) \|$/gm)];
  assert.equal(rows.length, 25);
  assert.deepEqual(
    program.commands[0].commands.map((cmd) => cmd.name()),
    rows.map((row) => row[1]),
  );
  for (const [, command, yieldCount, inputs] of rows) {
    const requested = Number(yieldCount) + 1;
    const ingredients = {};
    for (const entry of inputs.split(', ')) {
      const [, amount, item] = /^(\d+) (.+)$/.exec(entry);
      ingredients[item.replaceAll(' ', '_')] = 2 * Number(amount);
    }
    program.parse(['redstoneplan', command, String(requested)], { from: 'user' });
    assert.deepEqual(report.result, {
      requested,
      output: command.replaceAll('-', '_'),
      batches: 2,
      ingredients,
      produced: 2 * Number(yieldCount),
      surplus: Number(yieldCount) - 1,
    });
  }
  for (const quantity of ['1.5', '1000001', 'bad']) {
    assert.throws(() => program.parse(['redstoneplan', 'lever', quantity], { from: 'user' }));
  }
});

test('core CLI discovers the workspace planners and prints the requested material plan', () => {
  const result = JSON.parse(
    execFileSync(process.execPath, [CLI_PATH, 'redstoneplan', 'powered-rail', '13'], { encoding: 'utf8' }),
  ).result;
  assert.deepEqual(result.ingredients, { gold_ingot: 18, stick: 3, redstone: 3 });
  assert.equal(result.surplus, 5);
});
