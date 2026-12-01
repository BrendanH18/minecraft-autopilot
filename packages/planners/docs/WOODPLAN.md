# Woodworking and watercraft recipes

Use `mc-agent woodplan <item> <quantity>` to budget the ingredients for the final craft. For example, `mc-agent woodplan oak-hanging-sign 7` budgets 12 stripped oak logs and four chains. Two crafts yield 12 signs, leaving five spare.

Quantities are whole items from 0 to 1,000,000. The plans use vanilla Java 1.21.1 recipes and assume a crafting table when needed. Oak planks and slabs are the defaults for recipes that accept multiple wood materials. Ingredients can include crafted parts such as a chest, boat or bookshelf.

| Item command | Output per craft | Ingredients per craft |
| --- | ---: | --- |
| `oak-boat` | 1 | 5 oak planks |
| `oak-chest-boat` | 1 | 1 chest, 1 oak boat |
| `bamboo-raft` | 1 | 5 bamboo planks |
| `bamboo-chest-raft` | 1 | 1 chest, 1 bamboo raft |
| `oak-door` | 3 | 6 oak planks |
| `oak-trapdoor` | 2 | 6 oak planks |
| `oak-fence` | 3 | 4 oak planks, 2 stick |
| `oak-fence-gate` | 1 | 2 oak planks, 4 stick |
| `oak-slab` | 6 | 3 oak planks |
| `oak-stairs` | 4 | 6 oak planks |
| `oak-sign` | 3 | 6 oak planks, 1 stick |
| `oak-hanging-sign` | 6 | 6 stripped oak log, 2 chain |
| `ladder` | 3 | 7 stick |
| `barrel` | 1 | 6 oak planks, 2 oak slab |
| `bookshelf` | 1 | 6 oak planks, 3 book |
| `chiseled-bookshelf` | 1 | 6 oak planks, 3 oak slab |
| `lectern` | 1 | 4 oak slab, 1 bookshelf |
| `cartography-table` | 1 | 4 oak planks, 2 paper |
| `fletching-table` | 1 | 4 oak planks, 2 flint |
| `loom` | 1 | 2 oak planks, 2 string |
| `smithing-table` | 1 | 4 oak planks, 2 iron ingot |
| `grindstone` | 1 | 2 oak planks, 2 stick, 1 stone slab |
| `bamboo-mosaic` | 1 | 2 bamboo slab |
| `bamboo-mosaic-slab` | 6 | 3 bamboo mosaic |
| `bamboo-mosaic-stairs` | 4 | 6 bamboo mosaic |
