# Decorative block plans

Use `mc-agent ornamentplan <command> <quantity>` to budget whole crafting or smelting batches for a requested number of blocks. The report includes the direct ingredients, batch count, total output and surplus. The recipe data comes from vanilla Java 1.21.1. [Versioned recipe data](https://github.com/misode/mcmeta/tree/1.21.1-data/data/minecraft/recipe)

For example, `mc-agent ornamentplan tinted-glass 5` budgets three glass blocks and twelve amethyst shards for six tinted glass blocks, leaving one spare.

The glazed terracotta recipes use a furnace. Budget their fuel separately with `fuelplan`. Use water in the world to turn the concrete powder into concrete.

| Command | Ingredients per batch | Output per batch |
| --- | --- | ---: |
| `glass-pane` | 6 glass | 16 |
| `tinted-glass` | 1 glass, 4 amethyst_shard | 2 |
| `red-stained-glass` | 8 glass, 1 red_dye | 8 |
| `blue-stained-glass-pane` | 6 blue_stained_glass | 16 |
| `white-concrete-powder` | 4 sand, 4 gravel, 1 white_dye | 8 |
| `black-concrete-powder` | 4 sand, 4 gravel, 1 black_dye | 8 |
| `cyan-concrete-powder` | 4 sand, 4 gravel, 1 cyan_dye | 8 |
| `white-terracotta` | 8 terracotta, 1 white_dye | 8 |
| `cyan-terracotta` | 8 terracotta, 1 cyan_dye | 8 |
| `orange-glazed-terracotta` | 1 orange_terracotta | 1 |
| `purple-glazed-terracotta` | 1 purple_terracotta | 1 |
| `candle` | 1 string, 1 honeycomb | 1 |
| `purple-candle` | 1 candle, 1 purple_dye | 1 |
| `flower-pot` | 3 brick | 1 |
| `mossy-cobblestone` | 1 cobblestone, 1 vine | 1 |
| `mossy-stone-bricks` | 1 stone_bricks, 1 moss_block | 1 |
| `bricks` | 4 brick | 1 |
| `mud-bricks` | 4 packed_mud | 4 |
| `packed-mud` | 1 mud, 1 wheat | 1 |
| `prismarine` | 4 prismarine_shard | 1 |
| `prismarine-bricks` | 9 prismarine_shard | 1 |
| `dark-prismarine` | 8 prismarine_shard, 1 black_dye | 1 |
| `purpur-block` | 4 popped_chorus_fruit | 4 |
| `red-nether-bricks` | 2 nether_brick, 2 nether_wart | 1 |
| `chiseled-tuff` | 2 tuff_slab | 1 |
