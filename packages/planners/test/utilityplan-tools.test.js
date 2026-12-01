import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Command } from 'commander';
import { registerUtilityplanTools } from '../src/utilityplan-tools.js';
import { CLI_PATH } from './cli-path.js';

test('each utility command budgets its documented ingredients in whole batches', () => {
  const program = new Command();
  let report;
  registerUtilityplanTools(program, { print: (value) => (report = value) });
  const guide = readFileSync(new URL('../docs/UTILITYPLAN.md', import.meta.url), 'utf8');
  const rows = [...guide.matchAll(/^\| `([\w-]+)` \| (\d+) \| (.+?) \|$/gm)];
  assert.equal(rows.length, 25);
  assert.deepEqual(
    program.commands[0].commands.map((cmd) => cmd.name()),
    rows.map((row) => row[1]),
  );

  for (const [, command, yieldCount, inputs] of rows) {
    const perBatch = Number(yieldCount);
    const requested = perBatch + 1;
    const ingredients = {};
    for (const entry of inputs.split(', ')) {
      const [, amount, item] = /^(\d+) (.+)$/.exec(entry);
      ingredients[item.replaceAll(' ', '_')] = 2 * Number(amount);
    }
    program.parse(['utilityplan', command, String(requested)], { from: 'user' });
    assert.deepEqual(report.result, {
      requested,
      output: command.replaceAll('-', '_'),
      batches: 2,
      ingredients,
      produced: 2 * perBatch,
      surplus: perBatch - 1,
    });
  }
});

test('core CLI discovers utility plans and rounds a rail order to whole batches', () => {
  const result = JSON.parse(
    execFileSync(process.execPath, [CLI_PATH, 'utilityplan', 'rail', '17'], { encoding: 'utf8' }),
  ).result;
  assert.deepEqual(result, {
    requested: 17,
    batches: 2,
    output: 'rail',
    produced: 32,
    surplus: 15,
    ingredients: { iron_ingot: 12, stick: 2 },
  });
});
