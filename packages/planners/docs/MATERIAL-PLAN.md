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
