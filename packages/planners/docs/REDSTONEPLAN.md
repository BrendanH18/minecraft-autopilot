# Redstone component recipes

Use `mc-agent redstoneplan <component> <quantity>` to plan the last crafting step for a build. For example, `mc-agent redstoneplan powered-rail 13` budgets three crafts, using 18 gold ingots, three sticks and three redstone dust. It yields 18 rails with five spare.

Quantities are whole items from 0 to 1,000,000. The planner assumes vanilla Java 1.21.1 recipes, an empty starting inventory of the output, and a crafting table when required. Ingredient IDs name one valid choice for each recipe slot. Counts include finished parts such as chests and redstone torches.

| Component command | Output per craft | Ingredients per craft |
| --- | ---: | --- |
| `redstone-torch` | 1 | 1 redstone, 1 stick |
| `redstone-block` | 1 | 9 redstone |
| `repeater` | 1 | 2 redstone torch, 1 redstone, 3 stone |
| `comparator` | 1 | 3 redstone torch, 1 quartz, 3 stone |
| `observer` | 1 | 6 cobblestone, 2 redstone, 1 quartz |
| `piston` | 1 | 3 oak planks, 4 cobblestone, 1 iron ingot, 1 redstone |
| `sticky-piston` | 1 | 1 piston, 1 slime ball |
| `dispenser` | 1 | 7 cobblestone, 1 bow, 1 redstone |
| `dropper` | 1 | 7 cobblestone, 1 redstone |
| `hopper` | 1 | 5 iron ingot, 1 chest |
| `lever` | 1 | 1 stick, 1 cobblestone |
| `stone-button` | 1 | 1 stone |
| `oak-button` | 1 | 1 oak planks |
| `stone-pressure-plate` | 1 | 2 stone |
| `oak-pressure-plate` | 1 | 2 oak planks |
| `light-weighted-pressure-plate` | 1 | 2 gold ingot |
| `heavy-weighted-pressure-plate` | 1 | 2 iron ingot |
| `tripwire-hook` | 2 | 1 iron ingot, 1 stick, 1 oak planks |
| `target` | 1 | 1 hay block, 4 redstone |
| `redstone-lamp` | 1 | 1 glowstone, 4 redstone |
| `daylight-detector` | 1 | 3 glass, 3 quartz, 3 oak slab |
| `powered-rail` | 6 | 6 gold ingot, 1 stick, 1 redstone |
| `detector-rail` | 6 | 6 iron ingot, 1 stone pressure plate, 1 redstone |
| `activator-rail` | 6 | 6 iron ingot, 2 stick, 1 redstone torch |
| `note-block` | 1 | 8 oak planks, 1 redstone |
