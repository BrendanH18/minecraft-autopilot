import { registerMaterialRecipes } from './material-recipes.js';

const recipes = [
  ['bread', 'bread', 1, { wheat: 3 }],
  ['cookie', 'cookie', 8, { wheat: 2, cocoa_beans: 1 }],
  ['pumpkin-pie', 'pumpkin_pie', 1, { pumpkin: 1, sugar: 1, egg: 1 }],
  ['cake', 'cake', 1, { milk_bucket: 3, sugar: 2, egg: 1, wheat: 3 }],
  ['mushroom-stew', 'mushroom_stew', 1, { brown_mushroom: 1, red_mushroom: 1, bowl: 1 }],
  ['rabbit-stew', 'rabbit_stew', 1, { cooked_rabbit: 1, carrot: 1, baked_potato: 1, brown_mushroom: 1, bowl: 1 }],
  ['beetroot-soup', 'beetroot_soup', 1, { beetroot: 6, bowl: 1 }],
  ['golden-apple', 'golden_apple', 1, { apple: 1, gold_ingot: 8 }],
  ['golden-carrot', 'golden_carrot', 1, { carrot: 1, gold_nugget: 8 }],
  ['glistering-melon-slice', 'glistering_melon_slice', 1, { melon_slice: 1, gold_nugget: 8 }],
  ['melon', 'melon', 1, { melon_slice: 9 }],
  ['melon-seeds', 'melon_seeds', 1, { melon_slice: 1 }],
  ['pumpkin-seeds', 'pumpkin_seeds', 4, { pumpkin: 1 }],
  ['hay-block', 'hay_block', 1, { wheat: 9 }],
  ['wheat-from-hay', 'wheat', 9, { hay_block: 1 }],
  ['sugar-from-cane', 'sugar', 1, { sugar_cane: 1 }],
  ['sugar-from-honey', 'sugar', 3, { honey_bottle: 1 }],
  ['paper', 'paper', 3, { sugar_cane: 3 }],
  ['honey-block', 'honey_block', 1, { honey_bottle: 4 }],
  ['honey-bottle-from-block', 'honey_bottle', 4, { honey_block: 1, glass_bottle: 4 }],
  ['dried-kelp-block', 'dried_kelp_block', 1, { dried_kelp: 9 }],
  ['dried-kelp-from-block', 'dried_kelp', 9, { dried_kelp_block: 1 }],
  ['bone-block', 'bone_block', 1, { bone_meal: 9 }],
  ['bone-meal-from-bone', 'bone_meal', 3, { bone: 1 }],
  ['bone-meal-from-block', 'bone_meal', 9, { bone_block: 1 }],
];

export function registerProvisionsplanTools(program, context) {
  registerMaterialRecipes(program, context, {
    name: 'provisionsplan',
    note: 'Budget gross crafting inputs for vanilla Java 1.21.1 food and farm products.',
    recipes,
  });
}
