import { planMaterialRecipe } from './material-recipes.js';
import { demand, readInput } from './offline-kit.js';

const NOTE = 'Vanilla Java 1.21.1 direct ingredients. Fuel and workstations are separate.';

async function loadCatalog() {
  const { default: recipes } = await import('./material-catalog.json', { with: { type: 'json' } });
  return recipes;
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
    .action(async (recipe, quantity) => {
      const requested = readInput(quantity, 'c');
      const recipes = await loadCatalog();
      const entry = recipes.find(([id]) => id === recipe);
      demand(entry, `Unknown recipe: ${recipe}. Run material-plan list to find recipe IDs.`);
      const [id, method, output, yieldPerBatch, ingredients] = entry;
      print({
        result: { id, method, ...planMaterialRecipe(requested, output, yieldPerBatch, ingredients) },
        note: NOTE,
      });
    });
}
