# Local bridge protocol v1

Discover the bridge through this project's `.runtime/bridge.json`, an installed game profile's `config/minecraft-agent/bridge.json` selected with `attach`, or a file selected with `--bridge`. Its `url` is an HTTP origin on `127.0.0.1`, `token` is a bearer token, `protocol` is 1, and `backend` is `fabric`, `mineflayer`, or `demo`. Treat the file as a credential. JSON requests are capped at 8192 bytes; authentication is required for every endpoint. The adjacent `.lock` file records a process ID and random ownership nonce; a second bridge cannot replace a live owner's discovery file.

Every request uses `Authorization: Bearer TOKEN`. POST requests also use `Content-Type: application/json`. Browser-origin requests are rejected. Responses are JSON; failed calls return `{ "error": "explanation" }` with a non-2xx HTTP status.

| Method | Endpoint | Request | Response |
| --- | --- | --- | --- |
| GET | `/v1/state` | None | State observation. |
| POST | `/v1/control` | `{ "action": "acquire", "leaseId": "UUID" }` | `{ "ok": true }` |
| POST | `/v1/control` | `{ "action": "heartbeat", "leaseId": "UUID" }` | `{ "ok": true }` |
| POST | `/v1/control` | `{ "action": "release", "leaseId": "UUID" }` | `{ "ok": true }` |
| POST | `/v1/control` | `acquire_task` with `leaseId`, `controlEpoch`, `task` and an optional panel `ticket` | Acquires one restricted task session. |
| POST | `/v1/tasks` | Fabric helper operations `poll`, `preview`, `progress` and `report` | Panel request, or acknowledgment. |
| POST | `/v1/handoff` | Fabric operations `preview`, `begin`, `poll`, `bot`, `return`, `finish` | Local handoff ticket, phase or profile. |
| POST | `/v1/actions` | `{ "leaseId": "UUID", "action": { ... } }` | Started job. |
| POST | `/v1/cancel` | `{ "leaseId": "UUID" }` | `{ "ok": true }` |
| POST | `/v1/stop` | `{}` | `{ "ok": true }` |

Create a fresh canonical UUID for each control session. Acquire is exclusive, and heartbeat/release/action/cancel require the current owner. Stop requires the bridge bearer token but no lease, allowing a second process to stop the owner. An expired or released UUID cannot renew control. After manual takeover, only a new explicit acquire starts another session.

Heartbeat every two seconds. After eight seconds without a heartbeat, movement, digging, and item use are cancelled. Fabric checks the monotonic lease clock each client tick; Node uses a 250 ms watchdog. A paused/frozen game cannot execute ticks; lease expiry is enforced when its event loop resumes. Minecraft requests are dispatched on the client thread, with queued requests discarded if they time out before execution.

The [player task](PLAYER-TASKS.md) clients obtain `controlEpoch` from the
preview observation and send it back at acquisition. Release or stop
invalidates the value. The preview code binds the plan to the player,
dimension and epoch. It is a user confirmation, never a bridge credential.
Older bridges reject the separate `acquire_task` operation.

The `task` object records a saved home, walking radius, optional plot,
exclusions, storage, station, build cells, fuel and an ordered list of
material-changing batches. Each such action consumes one authorized batch.
It cannot repeat after a failed action. Read-only inspections, eating, waiting
and returning home are allowed without a batch. Storage targets must be the
selected single chest or barrel. During a task, a fresh container read
includes `oakLogRoom`, the number of plain oak logs that fit in the open
window. Each `inspect_blocks` result also has a `solid` flag for full,
non-interactive support blocks. The boundaries apply to the scoped lease.
Any other holder of the bearer token can still request ordinary control when
the lease is free. Keep that token and the helper private.

In Fabric, the player creates the draft and starts the task in game. The
helper polls the same authenticated bridge. It can submit a preview but
cannot turn a pending preview into a start request. The ticket and previewed
work area must match the local start. Fabric checks the radius, protected
box and each requested target against the form, including every shed cell.
Saved drafts and their names stay local to the mod. Only the current form
is sent in the response to a `poll` for a preview or queued start. Loading
a draft creates no ticket. The helper includes the resolved `minutes` and
`reserve` (a map of namespaced item IDs to held counts) in the `preview`
reply alongside `area` and `lines`. Fabric refuses missing or changed
player-entered limits, including previews from older helpers that ignore them.
The F7 timer starts on acquisition. The helper times the whole run, including
acquisition, and Fabric checks its own deadline on ticks and requests.
Fabric checks reserved amounts before starting a deposit, craft, smelt
or build, and checks again before each transfer, grid fill, furnace load
or placement. These local checks use the current inventory. Server changes
can still race an interaction.

Closing an unstarted preview, F8, a
player or world change, or expiry invalidates the ticket. The helper has
12 seconds to preview and 8 seconds to claim a queued start. The player has
90 seconds to approve. The normal heartbeat and release rules then apply.

The guided handoff is separate from a gameplay lease. `preview` reads the
dedicated server, profile and control epoch. `begin` requires the same epoch
and returns a fresh ticket and profile. Each occupied player inventory slot
has an index (0–40) and a SHA-256 digest of its encoded 1.21.1 Slot, including
components. Both sides order added and removed components by numeric type
ID before encoding. Component values and lists inside them retain their
wire representation. The profile also includes the connected server's numeric
address and port. The helper uses that destination for the temporary bot,
keeping the original host for the handshake. Before opening a socket it
checks that the signed-in Microsoft profile matches the original player
and makes a fresh `poll` for the `BOT` phase after sign-in. A failed poll
or a local stop during that check prevents the connection.
Clients must keep these data private.
Further operations require the ticket, which blocks other control
acquisitions while active.

The helper polls every 750 ms. Fabric waits in `LEAVING` until the original
connection is closed and the world and player are gone. Only then does
`OFFLINE` allow `bot`. The operator confirms each server departure in the CLI.
The helper closes its private bot before sending `return` from `BOT`.
`RETURNING` exposes the new client profile after the world loads. The CLI
checks that the original host and connected endpoint match, and verifies
the player and inventory before reporting success. `finish`, F8, stop, an early world
join or eight seconds without a heartbeat invalidates the ticket. The mod
does not sign in or initiate connections.

Actions:

```json
{ "type": "goto", "x": 10, "y": 64, "z": -20 }
{ "type": "set_home" }
{ "type": "home" }
{ "type": "collect", "block": "minecraft:oak_log", "count": 8 }
{ "type": "eat" }
{ "type": "deposit", "item": "minecraft:oak_log", "count": 8 }
{ "type": "inspect_storage" }
{ "type": "inspect_storage", "containers": [{ "x": 3, "y": 64, "z": -2 }] }
{ "type": "withdraw", "item": "minecraft:oak_log", "count": 8 }
{ "type": "craft", "item": "minecraft:stone_pickaxe", "count": 1 }
{ "type": "smelt", "item": "minecraft:charcoal", "count": 8 }
{ "type": "build", "block": "minecraft:cobblestone", "shape": "floor", "x": 10, "y": 64, "z": -4, "width": 3, "depth": 3 }
{ "type": "build", "block": "minecraft:glass", "cells": [{ "x": 10, "y": 66, "z": -4 }, { "x": 11, "y": 66, "z": -4 }] }
{ "type": "inspect_blocks", "cells": [{ "x": 10, "y": 64, "z": -4 }] }
{ "type": "wait", "seconds": 30 }
```

Coordinates must be finite, X/Z within ±29,999,984 and Y within -64..320. Collection count must be an integer in 1..64. Deposit count is optional (all held items when omitted) and must be an integer in 1..2304. Wait duration is 1..3600 seconds. `inspect_storage` `containers`, when present, lists 1..16 integer block positions within the same world bounds. Collection targets are listed in the [usage guide](USAGE.md#collection-and-survival). Most actions have a 180-second timeout; wait's timeout is its duration plus five seconds. Survival retreat has a separate 60-second limit. Collection is measured by inventory increase, not blocks broken. Real backends require a pickaxe for cobblestone collection and fail if no usable pickaxe remains while mining. Deposit stores the item in the nearest chest, trapped chest, or barrel within 16 blocks. It fails without moving when too few items are held, and fails with the stored count when the container fills. Fabric also supports deposits and storage inspection; only the container opened by the active action is exempt from screen-triggered takeover.

Withdraw takes an item from one chest, trapped chest, or barrel within 16 blocks. It chooses the nearest container whose last-observed contents include the item, then the nearest container not yet opened this session, and reports which container it used. Withdraw count is optional (every matching item in that container when omitted) and must be an integer in 1..2304. It fails without moving when no candidate exists. It fails with `withdrew N of M` when the container holds fewer than requested, and with `Inventory full; withdrew N of M <item>.` when no main inventory slot or matching stack has room; items already moved stay in the inventory. Like deposit, the job carries `container` with the contents read immediately before the transfer, and the container's observation is updated with the contents read during the action.

Craft makes at least `count` (1..64) of one allowlisted output by repeating whole vanilla 1.21.1 recipes: `<wood>_planks` for the eight overworld wood types listed for collection, `stick`, `crafting_table`, and `torch` in the player's 2×2 grid; `chest`, `furnace`, and wooden and stone `pickaxe`, `axe`, and `shovel` at a crafting table. `src/recipes.js` lists the allowlist, yields, and accepted ingredients. Craft checks ingredients before moving and fails with the missing amounts, for example `Missing ingredients for 1 stone_pickaxe: 1 more of cobblestone/blackstone/cobbled_deepslate.` A table recipe uses the nearest crafting table within 16 blocks, walking into reach without digging. When none is within 16 blocks and a crafting table is held, craft first places it on a free block next to the player and reports its coordinates; otherwise it fails before moving. Cancellation, takeover, expiry, and stop are checked between crafts; completed crafts stay in the inventory, and an inventory with no room for the output fails with `Inventory full; crafted N of M <item>.` The job message reports how many items were crafted. Only the crafting table screen opened by the active craft is exempt from screen-triggered takeover on Fabric.

Smelt is experimental. It makes `count` (1..16) of one allowlisted output in a plain furnace and takes the output into the inventory: `charcoal` from one of the eight collectible logs, `stone` from cobblestone, `smooth_stone` from stone, `glass` from sand or red sand, `iron_ingot` from raw iron, `cooked_beef`, `cooked_porkchop`, `cooked_chicken` and `cooked_mutton` from the raw meat, and `baked_potato` from a potato. `src/smelting.js` lists the allowlist, the accepted fuels, the limits, and every job message. A furnace slot holds one kind of item, so one smelt uses one input type and one fuel type. The input is the first listed one held in full. The fuel is coal or charcoal (eight items each) or one type of planks or log (one and a half items each; crimson and warped planks do not burn): the held type that covers the whole smelt and wastes the least burn time, never counting the items chosen as input. Smelt checks all of this before moving and fails with what is missing, for example `Missing input for 8 stone: 3 more cobblestone.` or `Missing fuel for 4 charcoal: need 1 coal or charcoal, or 3 planks or logs of one type beyond the input.` It also fails before moving with `Inventory full; smelted 0 of N <item>.` when the output would not fit once the input and fuel are in the furnace.

Smelt uses the nearest furnace within 16 blocks, walking into reach without digging. When none is within 16 blocks and a furnace is held, it first places it on a free block next to the player and reports its coordinates; otherwise it fails before moving. Blast furnaces and smokers are not used. The furnace's three slots must be empty: otherwise the job fails with `The furnace at X Y Z is in use (...). Empty it first.` and nothing is inserted. Smelt then loads the input and fuel, keeps the furnace open, and takes each output as it appears, reporting `Smelted N of M <item>.` as it goes. N is the inventory's gain of the output since loading, so the same item picked up from the ground meanwhile counts too. When the last one is taken it takes back any unburned fuel and completes with `Smelted M <item> in the furnace at X Y Z.` A furnace that produces nothing new for 30 seconds fails the job. The job deadline is the ordinary 180 seconds plus 15 seconds for each requested item.

Smelt never takes back input, and after cancellation, takeover, expiry, a timeout or any failure it sends no more clicks and does not reopen the furnace. The furnace keeps smelting on its own, so the terminal message says what reached the inventory and what stayed behind, for example `Smelted 3 of 8 charcoal. The furnace at 10 64 -3 still holds the other 5, smelted or not, and any unburned fuel.` Empty that furnace by hand before smelting there again. Real backends report nearby furnaces in `blocks`, as they do crafting tables.

Build is experimental. It places held blocks of one allowlisted `block` into 1..64 cells: full blocks that stay put, namely `cobblestone`, `cobbled_deepslate`, `stone`, `smooth_stone`, `stone_bricks`, `dirt`, `glass`, every planks type and the eight collectible logs. `src/building.js` lists the allowlist, the shapes, the limits, and every job message. Give either `cells`, a list of distinct integer block positions, or a `shape` with its lowest corner `x`, `y`, `z`: `floor` (`width` along x, `depth` along z), `wall` (`width` along `axis`, `x` by default or `z`, and `height`), `pillar` (`height`), or `box` (the four walls of a `width` by `depth` footprint, both at least 2, `height` high, with no floor or roof). Shapes grow toward +x, +y and +z; the Node client (CLI, planner, MCP and the bridge adapter) and the bot and demo bridges expand a shape into cells before the backend sees it, while the Fabric bridge accepts only `cells`. A shape over 64 cells or past the coordinate limits is refused. A cell outside the dimension's build height reads as not loaded.

Build checks, before moving and in this order, that the inventory holds one block per cell (`Building needs 9 cobblestone; 4 held.`), that every cell is within 16 blocks of the player and loaded, that every cell holds air (`The cell at X Y Z holds water; a build fills only empty cells.`), and that every cell can be placed against a solid block or a cell filled earlier in the same build (`Nothing to place the block at X Y Z against.`). It never breaks or replaces a block. Cells are filled bottom-up. Each one is checked again just before it is filled, the player walks into reach without digging and steps out of a cell it stands in, and a cell counts as placed only once the server shows the block there. The job reports `Placed N of M <block>.` as it goes and completes with `Placed M <block>.` The job deadline is the ordinary 180 seconds plus 2 seconds for each cell.

A build keeps the blocks it placed. A failure part-way (`The cell at X Y Z filled with <block> during the build.`, `The block to place X Y Z against is gone.`, `The block at X Y Z did not appear.`, `Ran out of <block>.`, `Could not reach the cell at X Y Z.`) and an interruption by cancellation, takeover, expiry or the timeout both end the message with the progress and up to four of the cells left, for example `Cancelled by agent. Placed 3 of 16 cobblestone. 13 cells left: 5 64 0, 6 64 0, 7 64 0, 8 64 0 and 9 more.` No block is placed after the job ends.

`inspect_blocks` reads 1..64 listed cells without moving and completes with `blocks`: each cell's `x`, `y`, `z` and `name`, the block id (`minecraft:air` when empty) or `null` when the chunk is not loaded. It is the independent read the planner uses for `--verify-build`.

Jobs contain `id`, `type`, `status`, and `message`. A deposit job that opened its container also carries `container`: `name`, `x`, `y`, `z` (the canonical position, the lower half of a double chest) and `before`, that container's contents read in the same window immediately before the transfer. It is present on failed and cancelled deposits too, because items may have moved before the failure. A build job carries `placed` once it ends, completed, failed or cancelled: the `x`, `y`, `z` of every cell the server showed its block in, in placement order. A completed `inspect_blocks` job carries `blocks`. Fabric reads `before` from the first contents packet the opened screen receives, before any click; it adds `container` when the job ends, so a running deposit job does not carry it. Status is `running`, `completed`, `failed`, or `cancelled`. Poll state to track the current job; at most one action runs at a time. The last terminal job remains observable until a new action starts. A terminal status means the action stopped, not that the agent's broader goal succeeded.

When Fabric interrupts a deposit, withdrawal or craft, the terminal `message` retains the reason and appends progress. Transfer counts include only changes confirmed by a fresh server inventory read. Crafted output is a client estimate from completed batches. A pending stack or batch appears separately as an upper bound on additional items. Check current inventory and storage before retrying. Interruption never triggers another container opening to verify the counts.

The CLI planner's explicit inventory/home criteria are checked separately by the client; they are not bridge endpoints. See [Ollama task verification](USAGE.md#run-an-ollama-task) for their scope and exit statuses.

Real-backend collection completes only when its item quota is met and the player is back near the starting point. An unreachable return trip is `failed` even if the inventory quota was met. When matching blocks run out before the quota is met, collection attempts the return trip and remains `failed`; the message reports the inventory total/target and return outcome. When no main inventory slot (hotbar and inventory, not armour or offhand) is empty and no stack of the drop has room, collection stops promptly on every backend with a message containing `Inventory full; collected N of M <block>.`, keeps its progress, and makes the same bounded return attempt. Always observe fresh inventory before retrying a partial collection. Cancellation, lease expiry, death, or a survival interruption does not start a collection return trip. Both real backends allow up to 180 seconds of mining plus up to 60 additional seconds to return, including after a mining deadline. The bot harness reserves that recovery budget separately from mining; session cancellation still stops both phases.

State includes `protocol`, `backend`, `connected`, `paused`, `mode` (`manual` or `agent`), `job`, and, when connected, `player`, `inventory`, `home`, `threats`, `blocks`, and `survival`. All current backends expose `containers`: nearby and previously opened containers with `name`, `x`, `y`, `z`, and `items` (`null` until opened, then the last contents seen). Opened containers also carry `firstSeen`, their contents when this session first opened them, and `observedAt`, the Unix-millisecond time of the latest read. Fabric and the bot also report `members` (coordinates sharing the inventory now) and `sources` (stable baseline IDs with their first-observed `items`). Merges combine baseline sources; splits preserve that history on the resulting inventories. Verification counts current inventories by canonical coordinate and subtracts each baseline source once, including sources first discovered during the task. Historical baseline IDs do not identify which containers share an inventory now. `inspect_storage` without `containers` reopens every previously opened container for the current identity, requires each to be within 16 blocks when approached, and returns near the inspection start without digging. With `containers`, it reopens only the listed positions instead; a position may name either half of a double chest, and each inventory is read once. A listed position that this session has not opened, or that holds no chest or barrel, fails the action before anything moves, and only the listed containers must be within 16 blocks. It fails if inspection or return fails, rather than silently using old contents. It has the ordinary action deadline and cancellation semantics. On every bundled backend, the planner verifies deposits against the containers its own deposits reported, each baselined by its `before` contents at the task's first deposit into it, and reopens only those (plus inventories descended from them through chest merges or splits) before the final check. For a backend that does not report deposit containers, it inspects every known container before the baseline and the final deposit check. Ordinary observations and intermediate progress are still cached snapshots. Reads across containers are sequential, not atomic. Fabric also exposes `recovering` and `focusPaused`. `focusPaused` is true when the only blocker is the pause menu Minecraft opened because its window lost focus (for example, switching to a terminal to run the CLI); acquire closes that menu and disables pause-on-focus-loss for the session. Other screens, such as inventories, chat, or a menu the player opened while focused, still block takeover. Nearby blocks and threats are partial loaded-world observations. Fabric and Mineflayer threats include `type`, `distance`, and entity coordinates `x`, `y`, `z` for spatial reports. Older backends may omit coordinates; those entries remain counted as unlocated. Different backends can expose additional fields.

Bridges also expose `stopping`. Fabric uses it while a cancelled container opening awaits its ordered server acknowledgement; a late screen reply is closed without clicks. Player block or entity interaction during storage releases control, and a new interaction is held while that earlier opening is unresolved. Cancellation stops inputs immediately, but an inventory or pathfinder operation can still be awaiting a reply. While it settles, the bridge rejects new actions and takeover instead of overlapping operations. A world, player, or dimension change releases control even when no action is running.

Player data includes name, UUID, health, hunger, dimension, and position. Inventory entries include slot, namespaced item name, and count. Item slots follow the underlying backend's inventory model and are observational; clients should identify items by name rather than assume the same slot numbers in both backends.
