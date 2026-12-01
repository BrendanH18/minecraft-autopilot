import { registerMaterialRecipes } from './material-recipes.js';

const recipes = [
  ['stone-slab', 'stone_slab', 2, { stone: 1 }],
  ['stone-stairs', 'stone_stairs', 1, { stone: 1 }],
  ['stone-bricks', 'stone_bricks', 1, { stone: 1 }],
  ['stone-brick-slab', 'stone_brick_slab', 2, { stone: 1 }],
  ['stone-brick-stairs', 'stone_brick_stairs', 1, { stone: 1 }],
  ['polished-deepslate', 'polished_deepslate', 1, { cobbled_deepslate: 1 }],
  ['deepslate-bricks', 'deepslate_bricks', 1, { cobbled_deepslate: 1 }],
  ['deepslate-tiles', 'deepslate_tiles', 1, { cobbled_deepslate: 1 }],
  ['chiseled-deepslate', 'chiseled_deepslate', 1, { cobbled_deepslate: 1 }],
  ['deepslate-tile-slab', 'deepslate_tile_slab', 2, { cobbled_deepslate: 1 }],
  ['polished-blackstone', 'polished_blackstone', 1, { blackstone: 1 }],
  ['polished-blackstone-bricks', 'polished_blackstone_bricks', 1, { blackstone: 1 }],
  ['chiseled-polished-blackstone', 'chiseled_polished_blackstone', 1, { blackstone: 1 }],
  ['polished-blackstone-brick-stairs', 'polished_blackstone_brick_stairs', 1, { blackstone: 1 }],
  ['cut-sandstone', 'cut_sandstone', 1, { sandstone: 1 }],
  ['chiseled-sandstone', 'chiseled_sandstone', 1, { sandstone: 1 }],
  ['sandstone-wall', 'sandstone_wall', 1, { sandstone: 1 }],
  ['sandstone-slab', 'sandstone_slab', 2, { sandstone: 1 }],
  ['quartz-pillar', 'quartz_pillar', 1, { quartz_block: 1 }],
  ['chiseled-quartz-block', 'chiseled_quartz_block', 1, { quartz_block: 1 }],
  ['quartz-bricks', 'quartz_bricks', 1, { quartz_block: 1 }],
  ['cut-copper', 'cut_copper', 4, { copper_block: 1 }],
  ['cut-copper-slab', 'cut_copper_slab', 8, { copper_block: 1 }],
  ['cut-copper-stairs', 'cut_copper_stairs', 4, { copper_block: 1 }],
  ['chiseled-copper', 'chiseled_copper', 4, { copper_block: 1 }],
];

export function registerStonecutTools(program, context) {
  return registerMaterialRecipes(program, context, {
    name: 'stonecut',
    note: 'Budget input blocks for vanilla Java 1.21.1 stonecutter recipes.',
    recipes,
  });
}
