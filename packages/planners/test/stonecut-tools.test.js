import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Command } from 'commander';
import { registerStonecutTools } from '../src/stonecut-tools.js';

test('all 25 stonecut commands budget the documented direct input and yield', () => {
  const program = new Command();
  let report;
  registerStonecutTools(program, {
    print(value) {
      report = value;
    },
  });
  const guide = readFileSync(new URL('../docs/STONECUT.md', import.meta.url), 'utf8');
  const rows = [...guide.matchAll(/^\| `([\w-]+)` \| `(\w+)` \| (\d+) \|$/gm)];
  assert.equal(rows.length, 25);
  assert.deepEqual(
    program.commands[0].commands.map((c) => c.name()),
    rows.map((row) => row[1]),
  );
  for (const [, command, input, count] of rows) {
    const perCut = Number(count);
    const requested = perCut + 1;
    program.parse(['stonecut', command, String(requested)], { from: 'user' });
    assert.deepEqual(
      report.result,
      {
        requested,
        batches: 2,
        output: command.replaceAll('-', '_'),
        produced: perCut * 2,
        surplus: perCut - 1,
        ingredients: { [input]: 2 },
      },
      command,
    );
  }
});
