import { registerMaterialRecipes } from './material-recipes.js';

const recipes = [
  ['redstone-torch', 'redstone_torch', 1, { redstone: 1, stick: 1 }],
  ['redstone-block', 'redstone_block', 1, { redstone: 9 }],
  ['repeater', 'repeater', 1, { redstone_torch: 2, redstone: 1, stone: 3 }],
  ['comparator', 'comparator', 1, { redstone_torch: 3, quartz: 1, stone: 3 }],
  ['observer', 'observer', 1, { cobblestone: 6, redstone: 2, quartz: 1 }],
  ['piston', 'piston', 1, { oak_planks: 3, cobblestone: 4, iron_ingot: 1, redstone: 1 }],
  ['sticky-piston', 'sticky_piston', 1, { piston: 1, slime_ball: 1 }],
  ['dispenser', 'dispenser', 1, { cobblestone: 7, bow: 1, redstone: 1 }],
  ['dropper', 'dropper', 1, { cobblestone: 7, redstone: 1 }],
  ['hopper', 'hopper', 1, { iron_ingot: 5, chest: 1 }],
  ['lever', 'lever', 1, { stick: 1, cobblestone: 1 }],
  ['stone-button', 'stone_button', 1, { stone: 1 }],
  ['oak-button', 'oak_button', 1, { oak_planks: 1 }],
  ['stone-pressure-plate', 'stone_pressure_plate', 1, { stone: 2 }],
  ['oak-pressure-plate', 'oak_pressure_plate', 1, { oak_planks: 2 }],
  ['light-weighted-pressure-plate', 'light_weighted_pressure_plate', 1, { gold_ingot: 2 }],
  ['heavy-weighted-pressure-plate', 'heavy_weighted_pressure_plate', 1, { iron_ingot: 2 }],
  ['tripwire-hook', 'tripwire_hook', 2, { iron_ingot: 1, stick: 1, oak_planks: 1 }],
  ['target', 'target', 1, { hay_block: 1, redstone: 4 }],
  ['redstone-lamp', 'redstone_lamp', 1, { glowstone: 1, redstone: 4 }],
  ['daylight-detector', 'daylight_detector', 1, { glass: 3, quartz: 3, oak_slab: 3 }],
  ['powered-rail', 'powered_rail', 6, { gold_ingot: 6, stick: 1, redstone: 1 }],
  ['detector-rail', 'detector_rail', 6, { iron_ingot: 6, stone_pressure_plate: 1, redstone: 1 }],
  ['activator-rail', 'activator_rail', 6, { iron_ingot: 6, stick: 2, redstone_torch: 1 }],
  ['note-block', 'note_block', 1, { oak_planks: 8, redstone: 1 }],
];

export function registerRedstoneplanTools(program, context) {
  registerMaterialRecipes(program, context, {
    name: 'redstoneplan',
    note: 'Plan direct crafting ingredients for vanilla Java 1.21.1 redstone components.',
    recipes,
  });
}
