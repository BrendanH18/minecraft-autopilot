import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Command } from 'commander';
import { registerDyeplanTools } from '../src/dyeplan-tools.js';

test('each documented dye recipe plans enough whole crafts for five dye', () => {
  const program = new Command();
  let report;
  registerDyeplanTools(program, {
    print(value) {
      report = value;
    },
  });
  const guide = readFileSync(new URL('../docs/DYEPLAN.md', import.meta.url), 'utf8');
  const rows = [...guide.matchAll(/^\| `([\w-]+)` \| ([^|]+) \| (\d+) (\w+) \|$/gm)];
  const names = rows.map(([, name]) => name);
  assert.equal(new Set(names).size, 25);
  assert.deepEqual(names.toSorted(), program.commands[0].commands.map((command) => command.name()).sort());
  for (const [, name, materials, yieldCount, output] of rows) {
    const batches = Math.ceil(5 / Number(yieldCount));
    const ingredients = Object.fromEntries(
      materials.split(', ').map((entry) => {
        const [count, item] = entry.split(' ');
        return [item, batches * Number(count)];
      }),
    );
    program.parse(['dyeplan', name, '5'], { from: 'user' });
    const produced = batches * Number(yieldCount);
    assert.deepEqual(
      report.result,
      { requested: 5, batches, output, produced, surplus: produced - 5, ingredients },
      name,
    );
  }
});
