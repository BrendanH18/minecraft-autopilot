import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Command } from 'commander';
import { registerMaterialPlanTools } from '../src/material-plan-tools.js';
import { registerToolGroups } from '../src/tool-groups.js';
import { CLI_PATH } from './cli-path.js';

const catalog = JSON.parse(readFileSync(new URL('../src/material-catalog.json', import.meta.url), 'utf8'));
const methods = new Set([
  'crafting',
  'stonecutting',
  'smelting',
  'blasting',
  'smoking',
  'campfire_cooking',
  'smithing',
]);
const legacyMethods = {
  dyeplan: 'crafting',
  stonecut: 'stonecutting',
  smeltplan: 'smelting',
  redstoneplan: 'crafting',
  woodplan: 'crafting',
  provisionsplan: 'crafting',
  ornamentplan: 'crafting',
  utilityplan: 'crafting',
};

function transformation(method, output, produced, ingredients) {
  return JSON.stringify([method, output, produced, Object.entries(ingredients).sort()]);
}

function createRunner() {
  const program = new Command().exitOverride();
  let report;
  const context = { print: (value) => (report = value) };

  async function run(...args) {
    report = undefined;
    await program.parseAsync(args, { from: 'user' });
    return report.result;
  }

  return { program, context, run };
}

test('all 1,000 catalog entries are distinct, discoverable and runnable', async () => {
  assert.equal(catalog.length, 1000);
  const { program, context, run } = createRunner();
  registerMaterialPlanTools(program, context);
  assert.deepEqual(
    await run('material-plan', 'list'),
    catalog.map(([id, method, output]) => ({ id, method, output })),
  );
  const ids = new Set();
  const transformations = new Set();
  for (const [id, method, output, yieldCount, ingredients] of catalog) {
    assert.match(id, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    assert.ok(methods.has(method), `${id} has an unknown method`);
    assert.match(output, /^[a-z0-9_]+$/);
    assert.ok(Number.isSafeInteger(yieldCount) && yieldCount > 0, `${id} has an invalid yield`);
    const inputs = Object.entries(ingredients);
    assert.ok(inputs.length > 0, `${id} has no ingredients`);
    for (const [item, count] of inputs) {
      assert.match(item, /^[a-z0-9_]+$/);
      assert.ok(Number.isSafeInteger(count) && count > 0, `${id} has an invalid amount of ${item}`);
    }
    assert.ok(!ids.has(id), `Duplicate recipe ID ${id}`);
    ids.add(id);
    const key = transformation(method, output, yieldCount, ingredients);
    assert.ok(!transformations.has(key), `${id} duplicates a material plan`);
    transformations.add(key);
    const requested = yieldCount + 1;
    assert.deepEqual(await run('material-plan', 'plan', id, String(requested)), {
      id,
      method,
      requested,
      batches: 2,
      output,
      produced: yieldCount * 2,
      surplus: yieldCount - 1,
      ingredients: Object.fromEntries(inputs.map(([item, count]) => [item, count * 2])),
    });
  }
});

test('catalog does not duplicate the 200 existing material plans', async () => {
  const { program, context, run } = createRunner();
  await registerToolGroups(program, context);
  const transformations = new Set(catalog.map(([, ...recipe]) => transformation(...recipe)));
  let legacyCount = 0;
  for (const [group, groupMethod] of Object.entries(legacyMethods)) {
    const commands = program.commands.find((command) => command.name() === group).commands;
    for (const command of commands) {
      const { output, produced, ingredients } = await run(group, command.name(), '1');
      const glazedTerracotta = group === 'ornamentplan' && output.endsWith('_glazed_terracotta');
      const method = glazedTerracotta ? 'smelting' : groupMethod;
      assert.ok(
        !transformations.has(transformation(method, output, produced, ingredients)),
        `${group} ${command.name()}`,
      );
      legacyCount++;
    }
  }
  assert.equal(legacyCount, 200);
});

test('method filters reject unknown methods and recipe lookup rejects invalid input', async () => {
  const { program, context, run } = createRunner();
  registerMaterialPlanTools(program, context);
  const stonecutting = await run('material-plan', 'list', 'stonecutting');
  assert.ok(stonecutting.length > 0 && stonecutting.length < catalog.length);
  assert.deepEqual(
    stonecutting,
    catalog.filter(([, method]) => method === 'stonecutting').map(([id, method, output]) => ({ id, method, output })),
  );
  await assert.rejects(run('material-plan', 'list', 'constructor'), /method/i);
  await assert.rejects(run('material-plan', 'plan', 'constructor', '1'), /recipe/i);
  const [id] = catalog[0];
  await assert.rejects(run('material-plan', 'plan', id, '1.5'), /whole|integer/i);
  await assert.rejects(run('material-plan', 'plan', id, '1000001'), /1[,.]?000[,.]?000|range/i);
});

test('core CLI budgets two batches for nine cyan stained glass blocks', () => {
  const { result } = JSON.parse(
    execFileSync(process.execPath, [CLI_PATH, 'material-plan', 'plan', 'cyan-stained-glass', '9'], {
      encoding: 'utf8',
    }),
  );
  assert.deepEqual(result, {
    id: 'cyan-stained-glass',
    method: 'crafting',
    requested: 9,
    batches: 2,
    output: 'cyan_stained_glass',
    produced: 16,
    surplus: 7,
    ingredients: { glass: 16, cyan_dye: 2 },
  });
});
