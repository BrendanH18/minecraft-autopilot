import { readFile } from 'node:fs/promises';
import { planMaterialCapacity, planMaterialRecipe, planMaterialStock } from './material-recipes.js';
import { demand, readInput } from './offline-kit.js';

const NOTE = 'Vanilla Java 1.21.1 direct ingredients. Fuel and workstations are separate.';

async function loadCatalog() {
  const { default: recipes } = await import('./material-catalog.json', { with: { type: 'json' } });
  return recipes;
}

async function findRecipe(recipe) {
  const recipes = await loadCatalog();
  const entry = recipes.find(([id]) => id === recipe);
  demand(entry, `Unknown recipe: ${recipe}. Run material-plan list to find recipe IDs.`);
  return entry;
}

async function readInventory(file) {
  const input = await readFile(file, 'utf8');
  let inventory;
  try {
    inventory = JSON.parse(input);
  } catch {
    throw new Error('Inventory file must contain valid JSON.');
  }
  demand(
    inventory !== null && typeof inventory === 'object' && !Array.isArray(inventory),
    'Inventory must be a JSON object mapping item IDs to counts.',
  );
  for (const [item, count] of Object.entries(inventory)) {
    demand(/^[a-z0-9_]+$/.test(item), `Invalid inventory item ID ${JSON.stringify(item)}. Use an ID like oak_log.`);
    demand(
      Number.isSafeInteger(count) && count >= 0,
      `Inventory count for ${item} must be a nonnegative safe integer.`,
    );
  }
  return inventory;
}

export function registerMaterialPlanTools(program, { print }) {
  const group = program.command('material-plan').description('Browse and run 1,000 vanilla material recipe plans.');
  group
    .command('list [method]')
    .description('List available recipe IDs, optionally filtered by processing method.')
    .action(async (method) => {
      const recipes = await loadCatalog();
      const matching = method === undefined ? recipes : recipes.filter(([, recipeMethod]) => recipeMethod === method);
      if (matching.length === 0) {
        const methods = [...new Set(recipes.map(([, recipeMethod]) => recipeMethod))];
        throw new Error(`Unknown method: ${method}. Choose from ${methods.join(', ')}.`);
      }
      const result = matching.map(([id, recipeMethod, output]) => ({ id, method: recipeMethod, output }));
      print({ result, note: NOTE });
    });
  group
    .command('plan <recipe> <quantity>')
    .description('Calculate whole recipe batches, direct ingredients, and surplus for one recipe ID.')
    .option('--inventory <file>', 'Report batches covered and shortages using item counts from a JSON file.')
    .action(async (recipe, quantity, { inventory }) => {
      const requested = readInput(quantity, 'c');
      const [id, method, output, yieldPerBatch, ingredients] = await findRecipe(recipe);
      const plan = planMaterialRecipe(requested, output, yieldPerBatch, ingredients);
      const result = { id, method, ...plan };
      if (inventory !== undefined) {
        Object.assign(result, planMaterialStock(plan, yieldPerBatch, await readInventory(inventory)));
      }
      print({ result, note: NOTE });
    });
  group
    .command('capacity <recipe>')
    .description('Calculate the maximum whole batches the starting inventory supports for one recipe ID.')
    .requiredOption('--inventory <file>', 'Read item counts from a JSON file.')
    .action(async (recipe, { inventory }) => {
      const [id, method, output, yieldPerBatch, ingredients] = await findRecipe(recipe);
      const capacity = planMaterialCapacity(output, yieldPerBatch, ingredients, await readInventory(inventory));
      print({ result: { id, method, ...capacity }, note: NOTE });
    });
}
