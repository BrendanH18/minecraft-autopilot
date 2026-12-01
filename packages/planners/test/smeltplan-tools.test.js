import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { Command } from 'commander';
import { registerSmeltplanTools } from '../src/smeltplan-tools.js';

test('all 25 smeltplan commands convert their documented furnace inputs one for one', async () => {
  const program = new Command();
  const printed = [];
  registerSmeltplanTools(program, { print: (plan) => printed.push(plan) });
  const guide = await readFile(new URL('../docs/SMELTPLAN.md', import.meta.url), 'utf8');
  const routes = [...guide.matchAll(/^\| `([\w-]+)` \| `(\w+)` \| `(\w+)` \|$/gm)];
  assert.equal(routes.length, 25);
  const names = routes.map(([, name]) => name);
  assert.equal(new Set(names).size, 25);
  assert.deepEqual(program.commands[0].commands.map((command) => command.name()).sort(), names.sort());

  for (const [, name, input, output] of routes) {
    program.parse(['smeltplan', name, '17'], { from: 'user' });
    assert.deepEqual(printed.pop().result, {
      requested: 17,
      batches: 17,
      output,
      produced: 17,
      surplus: 0,
      ingredients: { [input]: 17 },
    });
  }
});
