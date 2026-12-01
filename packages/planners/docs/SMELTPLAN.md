# Furnace material plans

Use `mc-agent smeltplan <command> <quantity>` to budget furnace feedstock for a target number of finished items. Each command uses one vanilla Java 1.21.1 furnace recipe. For example, `mc-agent smeltplan terracotta 12` calls for 12 clay **blocks**. To make individual bricks, `mc-agent smeltplan brick 12` calls for 12 clay **balls**.

Each batch consumes one of the listed items and produces one output. Glass uses ordinary sand and charcoal uses oak logs. For several processing stages, plan each stage separately. To produce smooth stone from cobblestone, run `smooth-stone` for the stone requirement and then `stone` for the cobblestone requirement. Plan fuel and furnace capacity with [fuelplan](FUELPLAN.md).

| Command | Furnace input | Output |
| --- | --- | --- |
| `iron-ingot` | `raw_iron` | `iron_ingot` |
| `gold-ingot` | `raw_gold` | `gold_ingot` |
| `copper-ingot` | `raw_copper` | `copper_ingot` |
| `stone` | `cobblestone` | `stone` |
| `smooth-stone` | `stone` | `smooth_stone` |
| `deepslate` | `cobbled_deepslate` | `deepslate` |
| `smooth-sandstone` | `sandstone` | `smooth_sandstone` |
| `smooth-red-sandstone` | `red_sandstone` | `smooth_red_sandstone` |
| `smooth-quartz` | `quartz_block` | `smooth_quartz` |
| `smooth-basalt` | `basalt` | `smooth_basalt` |
| `cracked-stone-bricks` | `stone_bricks` | `cracked_stone_bricks` |
| `cracked-nether-bricks` | `nether_bricks` | `cracked_nether_bricks` |
| `cracked-polished-blackstone-bricks` | `polished_blackstone_bricks` | `cracked_polished_blackstone_bricks` |
| `cracked-deepslate-bricks` | `deepslate_bricks` | `cracked_deepslate_bricks` |
| `cracked-deepslate-tiles` | `deepslate_tiles` | `cracked_deepslate_tiles` |
| `glass` | `sand` | `glass` |
| `brick` | `clay_ball` | `brick` |
| `nether-brick` | `netherrack` | `nether_brick` |
| `terracotta` | `clay` | `terracotta` |
| `charcoal` | `oak_log` | `charcoal` |
| `sponge` | `wet_sponge` | `sponge` |
| `popped-chorus-fruit` | `chorus_fruit` | `popped_chorus_fruit` |
| `cooked-beef` | `beef` | `cooked_beef` |
| `baked-potato` | `potato` | `baked_potato` |
| `cooked-cod` | `cod` | `cooked_cod` |
