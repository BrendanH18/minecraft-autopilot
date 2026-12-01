import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Command } from 'commander';
import { registerProvisionsplanTools } from '../src/provisionsplan-tools.js';
import { CLI_PATH } from './cli-path.js';

test('all 25 food and farming recipes calculate their documented gross inputs and yield', () => {
  const program = new Command();
  let report;
  registerProvisionsplanTools(program, {
    print(value) {
      report = value;
    },
  });

  const guide = readFileSync(new URL('../docs/PROVISIONSPLAN.md', import.meta.url), 'utf8');
  const rows = [...guide.matchAll(/^\| `([\w-]+)` \| (\d+) `(\w+)` \| (.+?) \|$/gm)];
  const names = rows.map(([, name]) => name);
  const registeredNames = program.commands[0].commands.map((command) => command.name());
  assert.equal(new Set(names).size, 25);
  assert.deepEqual(registeredNames, names);

  for (const [, command, count, output, inputs] of rows) {
    const perCraft = Number(count);
    const requested = perCraft + 1;
    const ingredients = {};
    for (const entry of inputs.split(', ')) {
      const [, amount, item] = /^(\d+) `(\w+)`$/.exec(entry);
      ingredients[item] = 2 * Number(amount);
    }
    program.parse(['provisionsplan', command, String(requested)], { from: 'user' });
    assert.deepEqual(
      report.result,
      {
        requested,
        batches: 2,
        output,
        produced: 2 * perCraft,
        surplus: perCraft - 1,
        ingredients,
      },
      command,
    );
  }
});

test('the CLI can plan an unpacking recipe that needs containers', () => {
  const { result } = JSON.parse(
    execFileSync(process.execPath, [CLI_PATH, 'provisionsplan', 'honey-bottle-from-block', '5'], { encoding: 'utf8' }),
  );
  assert.deepEqual(result, {
    requested: 5,
    batches: 2,
    output: 'honey_bottle',
    produced: 8,
    surplus: 3,
    ingredients: { honey_block: 2, glass_bottle: 8 },
  });
});
