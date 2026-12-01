import { registerMaterialRecipes } from './material-recipes.js';

const recipes = [
  ['anvil', 'anvil', 1, { iron_block: 3, iron_ingot: 4 }],
  ['blast-furnace', 'blast_furnace', 1, { iron_ingot: 5, furnace: 1, smooth_stone: 3 }],
  ['stonecutter', 'stonecutter', 1, { stone: 3, iron_ingot: 1 }],
  ['enchanting-table', 'enchanting_table', 1, { obsidian: 4, diamond: 2, book: 1 }],
  ['brewing-stand', 'brewing_stand', 1, { blaze_rod: 1, cobblestone: 3 }],
  ['cauldron', 'cauldron', 1, { iron_ingot: 7 }],
  ['shulker-box', 'shulker_box', 1, { shulker_shell: 2, chest: 1 }],
  ['ender-chest', 'ender_chest', 1, { obsidian: 8, ender_eye: 1 }],
  ['bucket', 'bucket', 1, { iron_ingot: 3 }],
  ['shears', 'shears', 1, { iron_ingot: 2 }],
  ['compass', 'compass', 1, { iron_ingot: 4, redstone: 1 }],
  ['recovery-compass', 'recovery_compass', 1, { echo_shard: 8, compass: 1 }],
  ['clock', 'clock', 1, { gold_ingot: 4, redstone: 1 }],
  ['spyglass', 'spyglass', 1, { amethyst_shard: 1, copper_ingot: 2 }],
  ['brush', 'brush', 1, { feather: 1, copper_ingot: 1, stick: 1 }],
  ['flint-and-steel', 'flint_and_steel', 1, { flint: 1, iron_ingot: 1 }],
  ['shield', 'shield', 1, { oak_planks: 6, iron_ingot: 1 }],
  ['fishing-rod', 'fishing_rod', 1, { stick: 3, string: 2 }],
  ['chain', 'chain', 1, { iron_nugget: 2, iron_ingot: 1 }],
  ['iron-bars', 'iron_bars', 16, { iron_ingot: 6 }],
  ['lightning-rod', 'lightning_rod', 1, { copper_ingot: 3 }],
  ['rail', 'rail', 16, { iron_ingot: 6, stick: 1 }],
  ['minecart', 'minecart', 1, { iron_ingot: 5 }],
  ['iron-door', 'iron_door', 3, { iron_ingot: 6 }],
  ['iron-trapdoor', 'iron_trapdoor', 1, { iron_ingot: 4 }],
];

export function registerUtilityplanTools(program, context) {
  registerMaterialRecipes(program, context, {
    name: 'utilityplan',
    note: 'Plan direct crafting ingredients for vanilla Java 1.21.1 equipment and workstations.',
    recipes,
  });
}
