import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Command } from 'commander';
import { registerToolGroups } from '../src/tool-groups.js';

// '2 redstone torch, 1 redstone' or '3 `milk_bucket`' as [[count, item], ...].
const quantities = (cell) =>
  cell
    .replaceAll('`', '')
    .split(', ')
    .map((entry) => {
      const [, count, item] = /^(\d+) (.+)$/.exec(entry);
      return [Number(count), item.replaceAll(' ', '_')];
    });
const itemNamed = (command) => command.replaceAll('-', '_');
const yieldThenInputs = (command, count, inputs) => [Number(count), itemNamed(command), quantities(inputs)];

// Each guide lists its columns differently. A reader returns [yield, output, inputs per batch].
const guideReaders = {
  dyeplan: (_command, inputs, output) => [...quantities(output)[0], quantities(inputs)],
  ornamentplan: (command, inputs, count) => [Number(count), itemNamed(command), quantities(inputs)],
  provisionsplan: (_command, output, inputs) => [...quantities(output)[0], quantities(inputs)],
  redstoneplan: yieldThenInputs,
  smeltplan: (_command, input, output) => [1, output.replaceAll('`', ''), [[1, input.replaceAll('`', '')]]],
  stonecut: (command, input, count) => [Number(count), itemNamed(command), [[1, input.replaceAll('`', '')]]],
  utilityplan: yieldThenInputs,
  woodplan: yieldThenInputs,
};

for (const [group, readRow] of Object.entries(guideReaders))
  test(`${group} commands budget their documented ingredients in whole batches`, async (t) => {
    const program = new Command();
    let report;
    await registerToolGroups(program, {
      print(value) {
        report = value;
      },
    });
    const guide = readFileSync(new URL(`../docs/${group.toUpperCase()}.md`, import.meta.url), 'utf8');
    const rows = [...guide.matchAll(/^\| `([\w-]+)` \| ([^|]+) \| ([^|]+) \|$/gm)];
    assert.equal(rows.length, 25);
    assert.deepEqual(
      program.commands.find((command) => command.name() === group).commands.map((command) => command.name()),
      rows.map(([, command]) => command),
    );
    for (const [, command, ...cells] of rows)
      await t.test(`${group} ${command}`, async () => {
        const [perBatch, output, inputs] = readRow(command, ...cells);
        const requested = 2 * perBatch + 1;
        await program.parseAsync([group, command, String(requested)], { from: 'user' });
        assert.deepEqual(report.result, {
          requested,
          batches: 3,
          output,
          produced: 3 * perBatch,
          surplus: perBatch - 1,
          ingredients: Object.fromEntries(inputs.map(([count, item]) => [item, 3 * count])),
        });
      });
    for (const quantity of ['1.5', '1000001', 'bad'])
      await assert.rejects(program.parseAsync([group, rows[0][1], quantity], { from: 'user' }));
  });
