import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Command } from 'commander';
import { registerOrnamentplanTools } from '../src/ornamentplan-tools.js';

test('all 25 ornament commands budget the documented materials in whole batches', () => {
  const program = new Command();
  let report;
  registerOrnamentplanTools(program, {
    print(value) {
      report = value;
    },
  });
  const guide = readFileSync(new URL('../docs/ORNAMENTPLAN.md', import.meta.url), 'utf8');
  const rows = [...guide.matchAll(/^\| `([\w-]+)` \| ([^|]+) \| (\d+) \|$/gm)];
  const names = rows.map(([, name]) => name);
  assert.equal(new Set(names).size, 25);
  assert.deepEqual(
    program.commands[0].commands.map((command) => command.name()),
    names,
  );
  for (const [, name, materials, yieldCount] of rows) {
    const perBatch = Number(yieldCount);
    const requested = perBatch + 1;
    const ingredients = Object.fromEntries(
      materials.split(', ').map((entry) => {
        const [count, item] = entry.split(' ');
        return [item, 2 * Number(count)];
      }),
    );
    program.parse(['ornamentplan', name, String(requested)], { from: 'user' });
    assert.deepEqual(
      report.result,
      {
        requested,
        batches: 2,
        output: name.replaceAll('-', '_'),
        produced: perBatch * 2,
        surplus: perBatch - 1,
        ingredients,
      },
      name,
    );
  }
});
