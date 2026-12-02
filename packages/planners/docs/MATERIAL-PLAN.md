# Vanilla material plans

Use `material-plan` to budget direct ingredients for vanilla Minecraft Java
1.21.1. The catalog has 1,000 distinct plans, with one entry per processing
method, output, yield, and concrete ingredient combination.

```sh
mc-agent material-plan list
mc-agent material-plan list stonecutting
mc-agent material-plan plan cyan-stained-glass 9
```

`list` returns each recipe's `id`, `method`, and `output`. Copy its `id` into
`plan` and supply a whole quantity between 0 and 1,000,000. The result includes
the number of whole `batches`, `produced` units, `surplus`, and total
`ingredients`. For recipes that accept several ingredients, the result is a
bill for the specific ingredient combination shown. Different processing
methods have separate IDs so you can budget for the workstation you have.

Quantities are gross recipe outputs. For example, `material-plan plan
netherite-upgrade-smithing-template 2` budgets one existing template, seven
diamonds, and one netherrack to produce two templates, a net gain of one.

The calculations only cover the immediate recipe. Budget fuel, containers and
workstations separately, and plan any recipes needed to make the ingredients.

## Check your inventory

Add `--inventory <file>` to compare a plan with the stock you already have.
Save your counts as a JSON object with whole numbers from 0 through
9,007,199,254,740,991. Use the unqualified item IDs shown in the plan's
`ingredients` map, such as `glass` or `cyan_dye`. Omitted items count as zero.

For example, save this as `inventory.json`.

```json
{"glass": 10, "cyan_dye": 1}
```

```sh
mc-agent material-plan plan cyan-stained-glass 9 --inventory inventory.json
```

The full plan budgets two batches. The inventory covers one whole batch
(`stockedBatches: 1`), which produces eight blocks (`stockedOutput: 8`).
`missingIngredients` lists six glass and one cyan dye to complete the full
plan. When stock covers the request, the shortages map is empty and the
stocked batch count equals the requested batch count.

The check uses the concrete ingredients shown in the plan. All ingredients
for the requested batches are budgeted up front, including the existing
template required for smithing template duplication. The calculation runs
offline using the counts in the file.

## Find your production capacity

Use `capacity` when you have an inventory and want to find how much one recipe
can produce. It accepts the same inventory file for every one of the 1,000
recipe IDs from `list`. This command uses the example inventory above.

```sh
mc-agent material-plan capacity cyan-stained-glass --inventory inventory.json
```

The result shows one whole batch (`batches`) and eight blocks of
`cyan_stained_glass` (`produced`). It uses eight glass and one cyan dye
(`ingredients`), leaving two glass and zero dye (`remainingIngredients`).
`limitingIngredients` includes both glass and cyan dye because each falls
short of another batch. The ingredient maps cover the recipe's inputs and
include zero counts.

Capacity is based on starting ingredients. If an ingredient is missing, the
report shows zero batches and identifies every ingredient that prevents the
first batch. For recipes that also use their output as an ingredient, each
batch needs its seed from starting stock. `produced` is gross output. A result
that would exceed the safe integer range fails with an error.

## Catalog maintenance

The catalog is derived from the vanilla recipe and item tag data in Mojang's
Minecraft Java 1.21.1 server JAR. The generator verifies the release checksum,
extracts concrete ingredient counts, and excludes equivalent plans from the
eight earlier material planner groups. [Minecraft Java 1.21.1 release](https://www.minecraft.net/en-us/article/minecraft-java-edition-1-21-1)

Regenerate from the repository root with Python 3.11 or newer, using the cached
server JAR in a Boat sandbox. Add `--check` to verify the checked-in catalog.

```sh
python3 packages/planners/scripts/generate-material-catalog.py \
  .gradle-user/caches/fabric-loom/1.21.1/minecraft-server.jar
```
