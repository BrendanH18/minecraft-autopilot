import { registerMaterialRecipes } from './material-recipes.js';

const recipes = [
  ['iron-ingot', 'iron_ingot', 1, { raw_iron: 1 }],
  ['gold-ingot', 'gold_ingot', 1, { raw_gold: 1 }],
  ['copper-ingot', 'copper_ingot', 1, { raw_copper: 1 }],
  ['stone', 'stone', 1, { cobblestone: 1 }],
  ['smooth-stone', 'smooth_stone', 1, { stone: 1 }],
  ['deepslate', 'deepslate', 1, { cobbled_deepslate: 1 }],
  ['smooth-sandstone', 'smooth_sandstone', 1, { sandstone: 1 }],
  ['smooth-red-sandstone', 'smooth_red_sandstone', 1, { red_sandstone: 1 }],
  ['smooth-quartz', 'smooth_quartz', 1, { quartz_block: 1 }],
  ['smooth-basalt', 'smooth_basalt', 1, { basalt: 1 }],
  ['cracked-stone-bricks', 'cracked_stone_bricks', 1, { stone_bricks: 1 }],
  ['cracked-nether-bricks', 'cracked_nether_bricks', 1, { nether_bricks: 1 }],
  ['cracked-polished-blackstone-bricks', 'cracked_polished_blackstone_bricks', 1, { polished_blackstone_bricks: 1 }],
  ['cracked-deepslate-bricks', 'cracked_deepslate_bricks', 1, { deepslate_bricks: 1 }],
  ['cracked-deepslate-tiles', 'cracked_deepslate_tiles', 1, { deepslate_tiles: 1 }],
  ['glass', 'glass', 1, { sand: 1 }],
  ['brick', 'brick', 1, { clay_ball: 1 }],
  ['nether-brick', 'nether_brick', 1, { netherrack: 1 }],
  ['terracotta', 'terracotta', 1, { clay: 1 }],
  ['charcoal', 'charcoal', 1, { oak_log: 1 }],
  ['sponge', 'sponge', 1, { wet_sponge: 1 }],
  ['popped-chorus-fruit', 'popped_chorus_fruit', 1, { chorus_fruit: 1 }],
  ['cooked-beef', 'cooked_beef', 1, { beef: 1 }],
  ['baked-potato', 'baked_potato', 1, { potato: 1 }],
  ['cooked-cod', 'cooked_cod', 1, { cod: 1 }],
];

export function registerSmeltplanTools(program, context) {
  return registerMaterialRecipes(program, context, {
    name: 'smeltplan',
    note: 'Plan furnace inputs for vanilla Java 1.21.1. Budget fuel separately with fuelplan.',
    recipes,
  });
}
