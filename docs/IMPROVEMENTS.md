# Improvement batches

This page lists the command groups in the [planner package](../packages/planners/README.md)
and links each group to its guide. The headings are the batches they were added in.
Run `npm start -- GROUP --help` for a group's arguments.

`study` runs planners over many cases; see [planning studies](../packages/planners/docs/PLANNING-STUDIES.md).
`material-plan` covers 1,000 vanilla recipes, with inventory and capacity checks; see
[material plans](../packages/planners/docs/MATERIAL-PLAN.md).

## Batch 4: 100 planning and reporting additions

Four CLI groups each add 25 documented commands (100 total):

| Numbers | Group | Numbered command inventory |
| --- | --- | --- |
| 1–25 | `supplies` | [Inventory and storage](../packages/planners/docs/SUPPLIES.md) |
| 26–50 | `survey` | [Position and nearby observations](../packages/planners/docs/SURVEY.md) |
| 51–75 | `nav` | [Offline coordinates and routes](../packages/planners/docs/NAVIGATION.md) |
| 76–100 | `routine` | [Offline routine tools](../packages/planners/docs/ROUTINE-TOOLS.md) |

## Batch 5: 100 stock, spatial, geometry, and workbench additions

This batch adds 100 independently callable CLI commands, in four groups of 25.
The numbered inventories, arguments, examples, and limitations are in:

- `stock`: [Stock planning: additions 1–25](../packages/planners/docs/STOCK.md)
- `scene`: [Spatial observation queries: additions 26–50](../packages/planners/docs/SCENE.md) (local numbering 1–25)
- `geometry`: [Geometry: additions 51–75](../packages/planners/docs/GEOMETRY.md) (local numbering 1–25)
- `workbench`: [Routine workbench: additions 76–100](../packages/planners/docs/WORKBENCH.md) (local numbering 1–25)

## Batch 6: 100 logistics, terrain, routine audit, and timeline additions

Four independently callable CLI groups each add 25 commands (100 total):

| Numbers | Group | Numbered command inventory |
| --- | --- | --- |
| 1–25 | `logistics` | [Stock logistics](../packages/planners/docs/LOGISTICS.md) |
| 26–50 | `terrain` | [Observed terrain](../packages/planners/docs/TERRAIN.md) |
| 51–75 | `audit` | [Routine audit](../packages/planners/docs/ROUTINE-AUDIT.md) |
| 76–100 | `timeline` | [Snapshot timelines](../packages/planners/docs/TIMELINE.md) |

## Batch 7: 100 expedition, blueprint, checkpoint, and composition additions

Four independently callable CLI groups each add 25 commands (100 total):

| Numbers | Group | Command inventory |
| --- | --- | --- |
| 1–25 | `expedition` | [Trip, food, collection, hauling, and supplied production budgets](../packages/planners/docs/EXPEDITION.md) |
| 26–50 | `blueprint` | [Block-count material plans for structures and workloads](../packages/planners/docs/BLUEPRINT.md) |
| 51–75 | `checkpoint` | [Saved-observation predicates and data-quality checks](../packages/planners/docs/CHECKPOINT.md) |
| 76–100 | `compose` | [Routine range edits, coordinate transforms, and appended workflows](../packages/planners/docs/COMPOSE.md) |

## Batch 8: 200 offline planning and evidence analysis additions

Eight independently callable CLI groups each add 25 commands (200 total):

| Numbers | Group | Numbered command inventory |
| --- | --- | --- |
| 1–25 | `itinerary` | [Multi-stop scheduling, distance budgets, and visit alternatives](../packages/planners/docs/ITINERARY.md) |
| 26–50 | `workarea` | [Inclusive block cells, grid coverage, and disjoint work partitions](../packages/planners/docs/WORKAREA.md) |
| 51–75 | `ledger` | [Carried composition, quota, food, and packing comparisons](../packages/planners/docs/LEDGER.md) |
| 76–100 | `depot` | [Stored-stock changes and container evidence comparisons](../packages/planners/docs/DEPOT.md) |
| 101–125 | `journal` | [Transcript run inspection, filters, and line provenance](../packages/planners/docs/JOURNAL.md) |
| 126–150 | `diagnose` | [Recorded outcomes, timing gaps, usage, budgets, and requests](../packages/planners/docs/DIAGNOSE.md) |
| 151–175 | `compare-routines` | [Aligned, sequence, multiset, quota, and policy comparisons](../packages/planners/docs/ROUTINE-COMPARE.md) |
| 176–200 | `select-routine` | [Item, occurrence, spatial, wait, and section extraction](../packages/planners/docs/ROUTINE-SELECT.md) |

## Batch 9: 500 offline planning and evidence improvements

Twenty independently callable groups each add 25 commands (500 total).
The linked guides enumerate the commands, their arguments, examples, and limits.

| Numbers | Group | Guide |
| --- | --- | --- |
| 1–25 | `bearing` | [Orientation and angle calculations](../packages/planners/docs/BEARING.md) |
| 26–50 | `grid` | [Chunk and region coordinates](../packages/planners/docs/GRID.md) |
| 51–75 | `shape` | [Planar polygon calculations](../packages/planners/docs/SHAPE.md) |
| 76–100 | `earthworks` | [Excavation and fill estimates](../packages/planners/docs/EARTHWORKS.md) |
| 101–125 | `railplan` | [Rail material and grade estimates](../packages/planners/docs/RAILPLAN.md) |
| 126–150 | `lightplan` | [Abstract lighting geometry](../packages/planners/docs/LIGHTPLAN.md) |
| 151–175 | `perimeter` | [Boundary and fence estimates](../packages/planners/docs/PERIMETER.md) |
| 176–200 | `packing` | [Stack and slot logistics](../packages/planners/docs/PACKING.md) |
| 201–225 | `production` | [User-supplied production ratios](../packages/planners/docs/PRODUCTION.md) |
| 226–250 | `fuelplan` | [User-supplied fuel budgets](../packages/planners/docs/FUELPLAN.md) |
| 251–275 | `tradeplan` | [User-supplied exchange budgets](../packages/planners/docs/TRADEPLAN.md) |
| 276–300 | `farmplan` | [Abstract plot and yield estimates](../packages/planners/docs/FARMPLAN.md) |
| 301–325 | `ration` | [Consumption and reserve budgets](../packages/planners/docs/RATION.md) |
| 326–350 | `allocation` | [Resource allocation calculations](../packages/planners/docs/ALLOCATION.md) |
| 351–375 | `inventory-series` | [Recorded inventory trends](../packages/planners/docs/INVENTORY-SERIES.md) |
| 376–400 | `storage-series` | [Recorded storage evidence trends](../packages/planners/docs/INVENTORY-SERIES.md) |
| 401–425 | `vitals-series` | [Recorded vitals and movement trends](../packages/planners/docs/INVENTORY-SERIES.md) |
| 426–450 | `routine-metrics` | [Static routine metrics](../packages/planners/docs/ROUTINE-METRICS.md) |
| 451–475 | `event-query` | [Transcript event queries](../packages/planners/docs/EVENT-QUERY.md) |
| 476–500 | `snapshot-query` | [Saved snapshot queries](../packages/planners/docs/SNAPSHOT-QUERY.md) |

## Batch 10: 1,000 offline planning and analysis improvements

Forty groups add exactly 25 independently callable commands each. The four
linked guides enumerate all 1,000 signatures and describe their inputs,
examples, assumptions, and limits.

| Numbers | Group | Command guide |
| --- | --- | --- |
| 1–25 | `vector` | [Spatial planning](../packages/planners/docs/PLANNING-SPATIAL.md#vector) |
| 26–50 | `voxel` | [Spatial planning](../packages/planners/docs/PLANNING-SPATIAL.md#voxel) |
| 51–75 | `tunnel` | [Spatial planning](../packages/planners/docs/PLANNING-SPATIAL.md#tunnel) |
| 76–100 | `bridgeplan` | [Spatial planning](../packages/planners/docs/PLANNING-SPATIAL.md#bridgeplan) |
| 101–125 | `roofplan` | [Spatial planning](../packages/planners/docs/PLANNING-SPATIAL.md#roofplan) |
| 126–150 | `facade` | [Spatial planning](../packages/planners/docs/PLANNING-SPATIAL.md#facade) |
| 151–175 | `spiral` | [Spatial planning](../packages/planners/docs/PLANNING-SPATIAL.md#spiral) |
| 176–200 | `symmetry` | [Spatial planning](../packages/planners/docs/PLANNING-SPATIAL.md#symmetry) |
| 201–225 | `landmark` | [Spatial planning](../packages/planners/docs/PLANNING-SPATIAL.md#landmark) |
| 226–250 | `district` | [Spatial planning](../packages/planners/docs/PLANNING-SPATIAL.md#district) |
| 251–275 | `queueplan` | [Resources planning](../packages/planners/docs/PLANNING-RESOURCES.md#queueplan) |
| 276–300 | `replenish` | [Resources planning](../packages/planners/docs/PLANNING-RESOURCES.md#replenish) |
| 301–325 | `haul` | [Resources planning](../packages/planners/docs/PLANNING-RESOURCES.md#haul) |
| 326–350 | `bufferplan` | [Resources planning](../packages/planners/docs/PLANNING-RESOURCES.md#bufferplan) |
| 351–375 | `batchflow` | [Resources planning](../packages/planners/docs/PLANNING-RESOURCES.md#batchflow) |
| 376–400 | `durability` | [Resources planning](../packages/planners/docs/PLANNING-RESOURCES.md#durability) |
| 401–425 | `harvest` | [Resources planning](../packages/planners/docs/PLANNING-RESOURCES.md#harvest) |
| 426–450 | `blending` | [Resources planning](../packages/planners/docs/PLANNING-RESOURCES.md#blending) |
| 451–475 | `apportion` | [Resources planning](../packages/planners/docs/PLANNING-RESOURCES.md#apportion) |
| 476–500 | `project-cost` | [Resources planning](../packages/planners/docs/PLANNING-RESOURCES.md#project-cost) |
| 501–525 | `series` | [Analysis planning](../packages/planners/docs/PLANNING-ANALYSIS.md#series) |
| 526–550 | `distribution` | [Analysis planning](../packages/planners/docs/PLANNING-ANALYSIS.md#distribution) |
| 551–575 | `association` | [Analysis planning](../packages/planners/docs/PLANNING-ANALYSIS.md#association) |
| 576–600 | `anomaly` | [Analysis planning](../packages/planners/docs/PLANNING-ANALYSIS.md#anomaly) |
| 601–625 | `smooth` | [Analysis planning](../packages/planners/docs/PLANNING-ANALYSIS.md#smooth) |
| 626–650 | `trend` | [Analysis planning](../packages/planners/docs/PLANNING-ANALYSIS.md#trend) |
| 651–675 | `probability` | [Analysis planning](../packages/planners/docs/PLANNING-ANALYSIS.md#probability) |
| 676–700 | `experiment` | [Analysis planning](../packages/planners/docs/PLANNING-ANALYSIS.md#experiment) |
| 701–725 | `scorecard` | [Analysis planning](../packages/planners/docs/PLANNING-ANALYSIS.md#scorecard) |
| 726–750 | `forecast` | [Analysis planning](../packages/planners/docs/PLANNING-ANALYSIS.md#forecast) |
| 751–775 | `interval-set` | [Coordination planning](../packages/planners/docs/PLANNING-COORDINATION.md#interval-set) |
| 776–800 | `shiftplan` | [Coordination planning](../packages/planners/docs/PLANNING-COORDINATION.md#shiftplan) |
| 801–825 | `dependency` | [Coordination planning](../packages/planners/docs/PLANNING-COORDINATION.md#dependency) |
| 826–850 | `pathplan` | [Coordination planning](../packages/planners/docs/PLANNING-COORDINATION.md#pathplan) |
| 851–875 | `pointcloud` | [Coordination planning](../packages/planners/docs/PLANNING-COORDINATION.md#pointcloud) |
| 876–900 | `index-set` | [Coordination planning](../packages/planners/docs/PLANNING-COORDINATION.md#index-set) |
| 901–925 | `tiling` | [Coordination planning](../packages/planners/docs/PLANNING-COORDINATION.md#tiling) |
| 926–950 | `elevation` | [Coordination planning](../packages/planners/docs/PLANNING-COORDINATION.md#elevation) |
| 951–975 | `reach` | [Coordination planning](../packages/planners/docs/PLANNING-COORDINATION.md#reach) |
| 976–1000 | `patrol` | [Coordination planning](../packages/planners/docs/PLANNING-COORDINATION.md#patrol) |

## Batch 13: 200 planners and three study workflows

Eight groups add 25 planners each. This batch also added the `factorial`,
`summarize` and `pareto` [study workflows](../packages/planners/docs/PLANNING-STUDIES.md).

| Numbers | Addition | Count | Guide |
| --- | --- | --- | --- |
| 1–25 | `stairplan` planners | 25 | [Structures](../packages/planners/docs/PLANNING-STRUCTURES.md#stairplan) |
| 26–50 | `roundplan` planners | 25 | [Structures](../packages/planners/docs/PLANNING-STRUCTURES.md#roundplan) |
| 51–75 | `rampart` planners | 25 | [Structures](../packages/planners/docs/PLANNING-STRUCTURES.md#rampart) |
| 76–100 | `warehouse` planners | 25 | [Structures](../packages/planners/docs/PLANNING-STRUCTURES.md#warehouse) |
| 101–125 | `stripmine` planners | 25 | [Operations](../packages/planners/docs/PLANNING-OPERATIONS.md#stripmine) |
| 126–150 | `herd` planners | 25 | [Operations](../packages/planners/docs/PLANNING-OPERATIONS.md#herd) |
| 151–175 | `signalplan` planners | 25 | [Operations](../packages/planners/docs/PLANNING-OPERATIONS.md#signalplan) |
| 176–200 | `linkplan` planners | 25 | [Operations](../packages/planners/docs/PLANNING-OPERATIONS.md#linkplan) |

## Batch 14: 200 offline build planners

Eight groups each add 25 direct CLI commands.

| Numbers | CLI group | Count | Guide |
| --- | --- | ---: | --- |
| 1–25 | `scaffold-plan` | 25 | [Scaffolds](../packages/planners/docs/PLANNING-CONSTRUCTION.md#scaffold-plan) |
| 26–50 | `beacon-plan` | 25 | [Beacons](../packages/planners/docs/PLANNING-CONSTRUCTION.md#beacon-plan) |
| 51–75 | `tunnel-vent` | 25 | [Tunnel ventilation](../packages/planners/docs/PLANNING-INFRASTRUCTURE.md#tunnel-vent) |
| 76–100 | `canal-lock` | 25 | [Canal locks](../packages/planners/docs/PLANNING-INFRASTRUCTURE.md#canal-lock) |
| 101–125 | `sponge-plan` | 25 | [Underwater draining](../packages/planners/docs/PLANNING-WATERWAYS.md#sponge-plan) |
| 126–150 | `ice-road` | 25 | [Ice roads](../packages/planners/docs/PLANNING-WATERWAYS.md#ice-road) |
| 151–175 | `furnace-bank` | 25 | [Furnace banks](../packages/planners/docs/PLANNING-STATIONS.md#furnace-bank) |
| 176–200 | `brewing-bench` | 25 | [Brewing benches](../packages/planners/docs/PLANNING-STATIONS.md#brewing-bench) |
| | **Total** | **200** | |

## Batch 15: 200 settlement planners

Each group adds 25 commands for planning a Minecraft settlement offline.

| Groups | Commands | Reference |
| --- | ---: | --- |
| `orchardplan`, `greenhouse` | 50 | [Gardens](../packages/planners/docs/PLANNING-GARDENS.md) |
| `maproom`, `bookbind`, `bannerhall` | 75 | [Settlements](../packages/planners/docs/PLANNING-SETTLEMENTS.md) |
| `harborplan`, `aqueduct`, `viaduct` | 75 | [Crossings](../packages/planners/docs/PLANNING-CROSSINGS.md) |

## Batch 16: 100 creative project planners

| CLI group | Commands | Guide |
| --- | ---: | --- |
| `textile` | 25 | [Textiles](../packages/planners/docs/PLANNING-TEXTILES.md) |
| `note-score` | 25 | [Note-block scores](../packages/planners/docs/PLANNING-SCORE.md) |
| `library-plan` | 25 | [Libraries](../packages/planners/docs/PLANNING-LIBRARY.md) |
| `mural` | 25 | [Pixel murals](../packages/planners/docs/PLANNING-MURAL.md) |

## Batch 17: 100 material recipe plans

Each command budgets direct ingredients for a requested quantity of one output
using a specific vanilla Java 1.21.1 recipe.

| Commands | Group | Recipe inventory |
| --- | --- | --- |
| 1–25 | `dyeplan` | [Dyes](../packages/planners/docs/DYEPLAN.md) |
| 26–50 | `stonecut` | [Stonecutting](../packages/planners/docs/STONECUT.md) |
| 51–75 | `smeltplan` | [Furnace processing](../packages/planners/docs/SMELTPLAN.md) |
| 76–100 | `redstoneplan` | [Redstone components](../packages/planners/docs/REDSTONEPLAN.md) |

## Batch 18: 100 more material recipe plans

Each command calculates whole recipe batches, direct ingredients, and surplus
for a requested output quantity in vanilla Java 1.21.1.

| Commands | Group | Recipe inventory |
| --- | --- | --- |
| 1–25 | `woodplan` | [Woodworking and boats](../packages/planners/docs/WOODPLAN.md) |
| 26–50 | `provisionsplan` | [Food and farming](../packages/planners/docs/PROVISIONSPLAN.md) |
| 51–75 | `ornamentplan` | [Decorative blocks](../packages/planners/docs/ORNAMENTPLAN.md) |
| 76–100 | `utilityplan` | [Equipment and workstations](../packages/planners/docs/UTILITYPLAN.md) |
