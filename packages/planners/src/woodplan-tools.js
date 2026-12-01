import { registerMaterialRecipes } from './material-recipes.js';

const recipes = [
  ['oak-boat', 'oak_boat', 1, { oak_planks: 5 }],
  ['oak-chest-boat', 'oak_chest_boat', 1, { chest: 1, oak_boat: 1 }],
  ['bamboo-raft', 'bamboo_raft', 1, { bamboo_planks: 5 }],
  ['bamboo-chest-raft', 'bamboo_chest_raft', 1, { chest: 1, bamboo_raft: 1 }],
  ['oak-door', 'oak_door', 3, { oak_planks: 6 }],
  ['oak-trapdoor', 'oak_trapdoor', 2, { oak_planks: 6 }],
  ['oak-fence', 'oak_fence', 3, { oak_planks: 4, stick: 2 }],
  ['oak-fence-gate', 'oak_fence_gate', 1, { oak_planks: 2, stick: 4 }],
  ['oak-slab', 'oak_slab', 6, { oak_planks: 3 }],
  ['oak-stairs', 'oak_stairs', 4, { oak_planks: 6 }],
  ['oak-sign', 'oak_sign', 3, { oak_planks: 6, stick: 1 }],
  ['oak-hanging-sign', 'oak_hanging_sign', 6, { stripped_oak_log: 6, chain: 2 }],
  ['ladder', 'ladder', 3, { stick: 7 }],
  ['barrel', 'barrel', 1, { oak_planks: 6, oak_slab: 2 }],
  ['bookshelf', 'bookshelf', 1, { oak_planks: 6, book: 3 }],
  ['chiseled-bookshelf', 'chiseled_bookshelf', 1, { oak_planks: 6, oak_slab: 3 }],
  ['lectern', 'lectern', 1, { oak_slab: 4, bookshelf: 1 }],
  ['cartography-table', 'cartography_table', 1, { oak_planks: 4, paper: 2 }],
  ['fletching-table', 'fletching_table', 1, { oak_planks: 4, flint: 2 }],
  ['loom', 'loom', 1, { oak_planks: 2, string: 2 }],
  ['smithing-table', 'smithing_table', 1, { oak_planks: 4, iron_ingot: 2 }],
  ['grindstone', 'grindstone', 1, { oak_planks: 2, stick: 2, stone_slab: 1 }],
  ['bamboo-mosaic', 'bamboo_mosaic', 1, { bamboo_slab: 2 }],
  ['bamboo-mosaic-slab', 'bamboo_mosaic_slab', 6, { bamboo_mosaic: 3 }],
  ['bamboo-mosaic-stairs', 'bamboo_mosaic_stairs', 4, { bamboo_mosaic: 6 }],
];

export function registerWoodplanTools(program, context) {
  registerMaterialRecipes(program, context, {
    name: 'woodplan',
    note: 'Plan direct crafting ingredients for vanilla Java 1.21.1 woodwork and watercraft.',
    recipes,
  });
}
