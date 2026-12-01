import { registerMaterialRecipes } from './material-recipes.js';

const recipes = [
  ['black-from-ink', 'black_dye', 1, { ink_sac: 1 }],
  ['black-from-wither-rose', 'black_dye', 1, { wither_rose: 1 }],
  ['blue-from-lapis', 'blue_dye', 1, { lapis_lazuli: 1 }],
  ['blue-from-cornflower', 'blue_dye', 1, { cornflower: 1 }],
  ['brown-from-cocoa', 'brown_dye', 1, { cocoa_beans: 1 }],
  ['cyan-from-pitcher-plant', 'cyan_dye', 2, { pitcher_plant: 1 }],
  ['cyan-from-blue-green', 'cyan_dye', 2, { blue_dye: 1, green_dye: 1 }],
  ['gray-from-black-white', 'gray_dye', 2, { black_dye: 1, white_dye: 1 }],
  ['light-blue-from-orchid', 'light_blue_dye', 1, { blue_orchid: 1 }],
  ['light-blue-from-blue-white', 'light_blue_dye', 2, { blue_dye: 1, white_dye: 1 }],
  ['light-gray-from-black-white', 'light_gray_dye', 3, { black_dye: 1, white_dye: 2 }],
  ['light-gray-from-gray-white', 'light_gray_dye', 2, { gray_dye: 1, white_dye: 1 }],
  ['lime-from-green-white', 'lime_dye', 2, { green_dye: 1, white_dye: 1 }],
  ['magenta-from-lilac', 'magenta_dye', 2, { lilac: 1 }],
  ['magenta-from-blue-red-white', 'magenta_dye', 4, { blue_dye: 1, red_dye: 2, white_dye: 1 }],
  ['magenta-from-purple-pink', 'magenta_dye', 2, { purple_dye: 1, pink_dye: 1 }],
  ['orange-from-red-yellow', 'orange_dye', 2, { red_dye: 1, yellow_dye: 1 }],
  ['pink-from-peony', 'pink_dye', 2, { peony: 1 }],
  ['pink-from-red-white', 'pink_dye', 2, { red_dye: 1, white_dye: 1 }],
  ['purple-from-blue-red', 'purple_dye', 2, { blue_dye: 1, red_dye: 1 }],
  ['red-from-beetroot', 'red_dye', 1, { beetroot: 1 }],
  ['red-from-rose-bush', 'red_dye', 2, { rose_bush: 1 }],
  ['white-from-bone-meal', 'white_dye', 1, { bone_meal: 1 }],
  ['yellow-from-dandelion', 'yellow_dye', 1, { dandelion: 1 }],
  ['yellow-from-sunflower', 'yellow_dye', 2, { sunflower: 1 }],
];

export function registerDyeplanTools(program, context) {
  return registerMaterialRecipes(program, context, {
    name: 'dyeplan',
    note: 'Plan whole crafting batches for vanilla Java 1.21.1 dyes.',
    recipes,
  });
}
