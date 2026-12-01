import { registerOfflineGroups } from './offline-kit.js';

export function registerMaterialRecipes(program, context, { name, note, recipes }) {
  const commands = recipes.map(([command, output, yieldPerBatch, inputs]) => ({
    signature: `${command} <quantity>`,
    types: ['c'],
    description: `Plan ${output} from ${Object.keys(inputs).join(', ')}.`,
    run(requested) {
      const batches = Math.ceil(requested / yieldPerBatch);
      const produced = batches * yieldPerBatch;
      const ingredients = Object.fromEntries(Object.entries(inputs).map(([id, count]) => [id, count * batches]));
      return { requested, batches, output, produced, surplus: produced - requested, ingredients };
    },
  }));
  registerOfflineGroups(program, [{ name, note, commands }], context);
}
