import { registerMaterialRecipes } from './material-recipes.js';

const recipes = [
  ['glass-pane', 'glass_pane', 16, { glass: 6 }],
  ['tinted-glass', 'tinted_glass', 2, { glass: 1, amethyst_shard: 4 }],
  ['red-stained-glass', 'red_stained_glass', 8, { glass: 8, red_dye: 1 }],
  ['blue-stained-glass-pane', 'blue_stained_glass_pane', 16, { blue_stained_glass: 6 }],
  ['white-concrete-powder', 'white_concrete_powder', 8, { sand: 4, gravel: 4, white_dye: 1 }],
  ['black-concrete-powder', 'black_concrete_powder', 8, { sand: 4, gravel: 4, black_dye: 1 }],
  ['cyan-concrete-powder', 'cyan_concrete_powder', 8, { sand: 4, gravel: 4, cyan_dye: 1 }],
  ['white-terracotta', 'white_terracotta', 8, { terracotta: 8, white_dye: 1 }],
  ['cyan-terracotta', 'cyan_terracotta', 8, { terracotta: 8, cyan_dye: 1 }],
  ['orange-glazed-terracotta', 'orange_glazed_terracotta', 1, { orange_terracotta: 1 }],
  ['purple-glazed-terracotta', 'purple_glazed_terracotta', 1, { purple_terracotta: 1 }],
  ['candle', 'candle', 1, { string: 1, honeycomb: 1 }],
  ['purple-candle', 'purple_candle', 1, { candle: 1, purple_dye: 1 }],
  ['flower-pot', 'flower_pot', 1, { brick: 3 }],
  ['mossy-cobblestone', 'mossy_cobblestone', 1, { cobblestone: 1, vine: 1 }],
  ['mossy-stone-bricks', 'mossy_stone_bricks', 1, { stone_bricks: 1, moss_block: 1 }],
  ['bricks', 'bricks', 1, { brick: 4 }],
  ['mud-bricks', 'mud_bricks', 4, { packed_mud: 4 }],
  ['packed-mud', 'packed_mud', 1, { mud: 1, wheat: 1 }],
  ['prismarine', 'prismarine', 1, { prismarine_shard: 4 }],
  ['prismarine-bricks', 'prismarine_bricks', 1, { prismarine_shard: 9 }],
  ['dark-prismarine', 'dark_prismarine', 1, { prismarine_shard: 8, black_dye: 1 }],
  ['purpur-block', 'purpur_block', 4, { popped_chorus_fruit: 4 }],
  ['red-nether-bricks', 'red_nether_bricks', 1, { nether_brick: 2, nether_wart: 2 }],
  ['chiseled-tuff', 'chiseled_tuff', 1, { tuff_slab: 2 }],
];

export function registerOrnamentplanTools(program, context) {
  registerMaterialRecipes(program, context, {
    name: 'ornamentplan',
    note: 'Budget direct ingredients for decorative blocks in vanilla Java 1.21.1.',
    recipes,
  });
}
