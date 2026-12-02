import { demand, registerOfflineGroups } from './offline-kit.js';

function inventoryCount(inventory, id) {
  return Object.hasOwn(inventory, id) ? inventory[id] : 0;
}

export function planMaterialRecipe(requested, output, yieldPerBatch, inputs) {
  const batches = Math.ceil(requested / yieldPerBatch);
  const produced = batches * yieldPerBatch;
  const ingredients = Object.fromEntries(Object.entries(inputs).map(([id, count]) => [id, count * batches]));
  return { requested, batches, output, produced, surplus: produced - requested, ingredients };
}

export function planMaterialStock({ batches, ingredients }, yieldPerBatch, inventory) {
  let stockedBatches = batches;
  const shortages = [];
  for (const [id, required] of Object.entries(ingredients)) {
    const onHand = inventoryCount(inventory, id);
    if (onHand >= required) continue;
    shortages.push([id, required - onHand]);
    const perBatch = required / batches;
    stockedBatches = Math.min(stockedBatches, Math.floor(onHand / perBatch));
  }
  return {
    stockedBatches,
    stockedOutput: stockedBatches * yieldPerBatch,
    missingIngredients: Object.fromEntries(shortages),
  };
}

export function planMaterialCapacity(output, yieldPerBatch, inputs, inventory) {
  const stock = Object.entries(inputs).map(([id, perBatch]) => [id, perBatch, inventoryCount(inventory, id)]);
  const batches = Math.min(...stock.map(([, perBatch, onHand]) => Math.floor(onHand / perBatch)));
  const produced = batches * yieldPerBatch;
  demand(Number.isSafeInteger(produced), 'Recipe capacity output exceeds the safe integer limit.');

  const consumed = [];
  const remaining = [];
  const limitingIngredients = [];
  for (const [id, perBatch, onHand] of stock) {
    const used = perBatch * batches;
    const left = onHand - used;
    consumed.push([id, used]);
    remaining.push([id, left]);
    if (left < perBatch) limitingIngredients.push(id);
  }
  return {
    output,
    batches,
    produced,
    ingredients: Object.fromEntries(consumed),
    remainingIngredients: Object.fromEntries(remaining),
    limitingIngredients,
  };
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
