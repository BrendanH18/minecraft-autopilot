# Stonecutter plans

Use `mc-agent stonecut <command> <quantity>` to budget input blocks for a build. Supply the number of finished blocks you need. Each command plans a direct cut from one input block per batch using the [vanilla Java 1.21.1 recipes](https://github.com/misode/mcmeta/tree/1.21.1-data/data/minecraft/recipe).

For example, `mc-agent stonecut cut-copper-slab 17` budgets three copper blocks for 24 slabs, leaving seven spare. The report includes the requested and produced counts, batch count, surplus and total ingredients.

| Command | Input block | Output per cut |
| --- | --- | ---: |
| `stone-slab` | `stone` | 2 |
| `stone-stairs` | `stone` | 1 |
| `stone-bricks` | `stone` | 1 |
| `stone-brick-slab` | `stone` | 2 |
| `stone-brick-stairs` | `stone` | 1 |
| `polished-deepslate` | `cobbled_deepslate` | 1 |
| `deepslate-bricks` | `cobbled_deepslate` | 1 |
| `deepslate-tiles` | `cobbled_deepslate` | 1 |
| `chiseled-deepslate` | `cobbled_deepslate` | 1 |
| `deepslate-tile-slab` | `cobbled_deepslate` | 2 |
| `polished-blackstone` | `blackstone` | 1 |
| `polished-blackstone-bricks` | `blackstone` | 1 |
| `chiseled-polished-blackstone` | `blackstone` | 1 |
| `polished-blackstone-brick-stairs` | `blackstone` | 1 |
| `cut-sandstone` | `sandstone` | 1 |
| `chiseled-sandstone` | `sandstone` | 1 |
| `sandstone-wall` | `sandstone` | 1 |
| `sandstone-slab` | `sandstone` | 2 |
| `quartz-pillar` | `quartz_block` | 1 |
| `chiseled-quartz-block` | `quartz_block` | 1 |
| `quartz-bricks` | `quartz_block` | 1 |
| `cut-copper` | `copper_block` | 4 |
| `cut-copper-slab` | `copper_block` | 8 |
| `cut-copper-stairs` | `copper_block` | 4 |
| `chiseled-copper` | `copper_block` | 4 |
