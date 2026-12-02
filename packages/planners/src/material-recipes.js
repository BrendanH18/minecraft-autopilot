import { registerOfflineGroups } from './offline-kit.js';

export function planMaterialRecipe(requested, output, yieldPerBatch, inputs) {
  const batches = Math.ceil(requested / yieldPerBatch);
  const produced = batches * yieldPerBatch;
  const ingredients = Object.fromEntries(Object.entries(inputs).map(([id, count]) => [id, count * batches]));
  return { requested, batches, output, produced, surplus: produced - requested, ingredients };
}

export function registerMaterialRecipes(program, context, { name, note, recipes }) {
  const commands = recipes.map(([command, output, yieldPerBatch, inputs]) => ({
    signature: `${command} <quantity>`,
    types: ['c'],
    description: `Plan ${output} from ${Object.keys(inputs).join(', ')}.`,
    run(requested) {
      return planMaterialRecipe(requested, output, yieldPerBatch, inputs);
    },
  }));
  registerOfflineGroups(program, [{ name, note, commands }], context);
}
