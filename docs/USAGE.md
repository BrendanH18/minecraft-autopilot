# Usage and troubleshooting

Start with the [README](../README.md) for installation. Run commands from the checkout. Examples assume a running Fabric bridge, server bot, or demo.

## CLI reference

```sh
npm start -- --help
npm start -- task --help
npm start -- handoff --help
npm start -- agent --help
npm start -- server --help
```

| Command | Purpose |
| --- | --- |
| `observe` / `status` | Read state without taking control |
| `attach FILE` | Remember a game profile's discovery file |
| `set-home` | Save the current location for this world/server, player, and dimension |
| `goto X Y Z [--relative]` | Navigate without placing or breaking blocks; `--relative` offsets from the current position |
| `collect BLOCK COUNT` | Collect 1–64 additional items and attempt to return; see [pickaxe setup and recovery](#collection-recovery) |
| `deposit ITEM [COUNT]` | Store an item (all of it when COUNT is omitted) in the nearest chest or barrel |
| `withdraw ITEM [COUNT]` | Take an item (all of it in that container when COUNT is omitted) from a chest or barrel within 16 blocks; experimental |
| `craft ITEM COUNT [--dry-run]` | Craft an [allowlisted item](#craft-items) in whole batches, or preview the ingredients against your inventory (experimental) |
| `smelt ITEM COUNT` | Smelt 1–16 of an [allowlisted item](#smelt-items) in a furnace within 16 blocks, or a held one it places, and take the output (experimental) |
| `build BLOCK SHAPE DIMS... --at X Y Z` / `build BLOCK --cells FILE --at X Y Z` | Place up to 64 held blocks of an [allowlisted type](#build-blocks) into empty cells, never breaking any (experimental) |
| `inspect-blocks --at X Y Z [--cells FILE]` | Read what one cell, or the listed cells, hold without moving |
| `eat [--until HUNGER]` / `home` | Eat supported food, optionally repeating up to a hunger level / navigate to the saved home |
| `guard --seconds N` | Maintain a session with eating/retreat reflexes for 1–3600 seconds |
| `play` | Keep the local [F7 task panel](PLAYER-TASKS.md#run-a-chore-in-minecraft) connected while playing in Fabric |
| `handoff [REQUEST] [--run --approve CODE]` | [Guide a transfer](PLAYER-TASKS.md#4-continue-on-a-dedicated-server) from a connected Fabric player to a temporary bot and back, optionally doing one chore |
| `task "REQUEST" [--run --approve CODE]` | [Preview, then run a bounded chore](PLAYER-TASKS.md#choose-materials-and-boundaries) on Fabric, a server bot or the workshop demo |
| `agent [GOAL] --model MODEL` | Run a bounded local Ollama planner; `--goal-file` reads the goal from a file |
| `models` | List locally installed Ollama models |
| `mcp` | Start the MCP stdio server |
| `run FILE [--dry-run]` | Validate and run a JSON routine of 1–100 actions under one control session with optional [routine controls and collection recovery](#routine-controls-mcp-overview-tools-and-diagnostics) |
| `watch` / `wait-idle` | Stream compact observations / wait until no job is running, without taking control |
| `waypoint add\|list\|remove\|goto` | Named waypoints in an owner-only local file; `goto` checks the dimension first |
| `transcript-summary FILE` | Summarize a planner transcript offline |
| `paths` | Show data and discovery file locations without contacting the bridge |
| `stop` | Emergency stop, including another controller's session |
| `doctor [--ollama URL] [--strict]` | Inspect prerequisites and discovery files offline; optionally check a local Ollama; `--strict` exits 1 unless ready |
| `clean --dry-run` | Preview selective cleanup |
| `demo [--smoke] [--scenario NAME]` | Run a simulation, optionally from a preset state or as a smoke check that exits |
| `server --host HOST --account ACCOUNT` | Connect the standalone bot |

Global options go before the command. `--bridge FILE` selects a discovery file; `--json` suppresses normal CLI progress and prints errors as JSON. Results are JSON even without it. `--cli-version` or `-V` prints the CLI version; `server --version` selects the Minecraft protocol version.

```sh
npm start -- --bridge "/path/to/bridge.json" --json observe
npm start -- --cli-version
```

## Select a profile or backend

Fabric writes `config/minecraft-agent/bridge.json` inside its game profile. This contains a localhost URL and bearer token. `attach` validates it and stores the path rather than copying the token:

```sh
npm start -- attach "/path/to/game-directory/config/minecraft-agent/bridge.json"
npm start -- doctor
npm start -- observe
```

Default runtime state is in this checkout's `.runtime/`, regardless of shell working directory. Starting a demo or bot selects it locally; close the attached bridge before switching. To isolate a profile, set `MC_AGENT_HOME` consistently for Minecraft and the CLI, or pass `--bridge`. Two bridges cannot share a discovery file; the ownership lock rejects the second process.

Nearby blocks and hostile entities are partial observations of loaded terrain. Inventory slots differ between backends; identify items by namespaced name. A home observation does not prove the location is safe.

## Use the server bot

Mineflayer connects independently. On authenticated servers, the account's Minecraft UUID determines server-side character data. Microsoft-authenticated handoff is implemented but has not yet been validated live.

If the game is still open and you have server console access, use the
[guided handoff](PLAYER-TASKS.md#4-continue-on-a-dedicated-server) for a
single task. It takes the server address from Fabric and uses
`MC_AGENT_ACCOUNT` or `--account` for Microsoft sign-in. You confirm each
departure with a new code. Disconnect and confirm the player's departure
within three minutes of each prompt. After the bot stops, you have 30
minutes for its departure check and another 30 to rejoin.
Bot sign-in and spawn have a two-minute limit. A
cancelled or late sign-in cannot start a new bot connection.
`--auth offline` is restricted to a local test server
at `127.0.0.1`. The instructions below cover a separate standalone session.

Disconnect your regular client before connecting the same account. Leave this terminal running:

```sh
npm start -- server --host your-server.example \
  --account YOUR_ACCOUNT_IDENTIFIER --version 1.21.1
```

Follow the Microsoft device sign-in instructions. The account identifier selects the authentication cache; the authenticated profile determines the player identity. No password is accepted. `.runtime/auth/` must remain private.

Run gameplay commands from another terminal. `stop` releases the controller while leaving the bot connected. **Ctrl+C in the server terminal disconnects the bot**; wait for it to exit before reconnecting the regular client. A dead character must be respawned manually in the regular client before retrying; the bot does not respawn automatically.

For an owned offline development server only:

```sh
npm start -- server --host 127.0.0.1 --port 25565 \
  --account DevPlayer --auth offline --version 1.21.1
```

Offline usernames have different identity semantics and cannot bypass online-mode authentication. The bot can use other versions supported by Mineflayer, but recorded gameplay validation targets 1.21.1. Automatic client/bot transfer is not implemented. A closed single-player world requires dedicated hosting before the bot can continue independently.

## Run an Ollama task

Start Ollama and install a model supporting structured JSON output. Model installation is separate; recorded bot results and tested models are in the development guide. Fabric model acceptance remains pending.

```sh
npm start -- set-home
npm start -- agent "Collect eight additional oak logs and return home" \
  --model YOUR_LOCAL_MODEL --steps 20 --minutes 10 \
  --verify-collect oak_log:8 --verify-home
```

`--steps` defaults to 30 (range 1–1000); `--minutes` defaults to 15 (range 1–1440). Each decision waits up to `--model-timeout` seconds (default 120, maximum 3600) and runs with an 8192-token context. Thinking models such as `granite4.2` and `qwen3.5` can take a minute per decision; `--no-thinking` asks them to answer directly, which was about 15–20× faster in local tests but can make small models stop early. `--ollama` changes the endpoint; only localhost HTTP/HTTPS hosts are accepted. Three consecutive action failures stop the loop. The harness does not expose shell commands or arbitrary code to the model.

`--verify-collect` accepts `oak_log:8` or `minecraft:oak_log:8`, with 1–64 additional items. `--verify-home` requires a home saved before the task and checks the original waypoint within a two-block three-dimensional radius. The planner cannot replace a home saved before the task; move it yourself with `set-home`. `--verify-deposit oak_log:8` checks that storage holds at least 8 more of the item than before the task stored anything. On the Fabric mod, server bot, and demo, only the containers the task's own deposits used count: each deposit reports its container and the contents it read there just before transferring, and the first such read for each container is its baseline. Unrelated storage opened earlier in the session is neither counted nor reopened. A backend whose deposits do not report their container instead counts every known container against its contents when the task started; a container first opened during the task uses what it held when first opened as its baseline. It requires a bridge that reports container contents, including the current Fabric mod, server bot, and demo. When both collection and deposit criteria name the same item, collection checks the net increase across inventory and storage: collecting eight new logs and storing those eight can satisfy both, while moving eight pre-existing logs cannot satisfy collection. Other players' contributions are not distinguished from gathering.

`--verify-withdraw cobblestone:3` (1–2304) and `--verify-craft stone_pickaxe:1` (1–64, allowlisted outputs only) check that the player finally holds at least that many more of the item than at the start of the task, however it got there. The gain is the final held count minus the starting held count, so items a later craft consumes no longer count: planks turned into sticks reduce a planks gain. Put the craft criterion on the final product, or craft enough extra. `--verify-smelt charcoal:4` (1–16, [smeltable outputs](#smelt-items) only) checks a smelted item's gain the same way; charcoal that later burns as fuel no longer counts. `--verify-build cobblestone:9` (1–2304, [buildable blocks](#build-blocks) only) counts cells instead of items: the cells this task's builds placed that hold the block when they are read again at `done`. When `--verify-deposit` names the same item as `--verify-craft` or `--verify-smelt`, stored items count toward that gain, as with collection. One item can be the target of only one of `--verify-collect`, `--verify-withdraw`, `--verify-craft`, and `--verify-smelt`, and `--verify-withdraw` cannot name the `--verify-deposit` item; those combinations are rejected before the task starts. During a task the planner refuses a `collect`, `withdraw`, `craft`, or `smelt` that would supply another gain criterion's item (for example withdrawing the logs a collection criterion counts), and refuses withdrawing the deposit criterion's item. Withdrawals are never added to deposit-tracked storage; a withdrawal from a container the task deposited into lowers that container's stored count.

With deposit criteria on the Fabric mod, server bot, and demo, the planner runs `inspect_storage` with `containers` before accepting `done`, reopening only the containers the task deposited into, including inventories a merge or split derived from them. It may walk to reach them and returns near its inspection starting point without digging. Keep those containers within 16 blocks; a blocked, missing, distant, or unreachable task container prevents verified success. A failed deposit that moved some items still counts its container. A completed deposit that does not report its container, or a task container that merges with, or had already split from, other known storage whose starting contents the task never read, also prevents verified success. On a backend whose deposits do not report their container, the planner instead runs `inspect_storage` for every container previously opened in the session before establishing the baseline and before accepting `done`, so all of them must be within 16 blocks. If that starting inspection is interrupted to eat successfully, it retries before establishing the baseline; takeover, cancellation, and other errors still stop it. Known chest halves that merge count as one inventory while retaining all starting stock, including stock first seen during the task. If they split or a former half becomes a barrel, current inventories are counted separately while historical baseline stock is subtracted once. These inspections use the overall task time budget and ordinary action limits, and remain cancellable; they do not consume model decisions. Final deposit evidence is labelled `refreshed`; progress/step-limit snapshots use `last_observed`. Inspection is a sequence of server reads, not an atomic snapshot or a guarantee that another player will leave items there afterward. All checks require the original player and dimension, a connected backend, and a living player. The model sees the check results each turn. A `done` while a check is unmet is sent back twice; the third ends the task as `criteria_unmet`.

| Result | Exit code | Meaning |
| --- | --- | --- |
| `criteria_met` | 0 | Explicit checks passed when the model stopped |
| `criteria_unmet` | 2 | The model stopped with a requested check unmet |
| `model_finished` | 0 | The model stopped; no criteria were configured |
| `step_limit` | 2 with criteria; otherwise 0 | The decision budget ran out; inspect verification and state |
| Error | 1 | Invalid input, timeout, cancellation, lost control, or model/action-failure limit |

The model's `reason` is its explanation; check `status` and `verification` before treating the task as successful. Criteria do not verify other requirements in goal text. Decisions/failures go to stderr and results to stdout. For example:

```sh
node src/cli.js agent "Collect eight additional oak logs and return home" \
  --model YOUR_LOCAL_MODEL --verify-collect oak_log:8 --verify-home \
  > .runtime/task-result.json
```

In live testing, `qwen3.5:4b-mlx` completed this task and `granite4.2:3b` did not (see [validation](DEVELOPMENT.md#validation)). Small models can repeat an action that changed nothing; the planner refuses an exact repeat until the model chooses a different action. Automated tests use mocked model responses; a successful simulation is not a real Ollama gameplay validation.

### Limit what the planner can withdraw

Use `--verify-withdraw cobblestone:1 --withdraw-limit 4` with
`--verify-craft stone_pickaxe:1` when you want to take four cobblestone,
craft with three and keep one. The limit applies across the entire run.
It restricts withdrawals to that item and requires an explicit amount
for each request. A failed action can move part of a stack, so even
failed attempts spend the full requested amount. Crafting does not
replenish it. Set the limit between the verified gain and 2,304.
Omit collection recovery flags. The limit controls quantity only.
Use a player task when you need to select a specific supply chest.

For a job that needs only these two actions, add
`--allow-actions withdraw,craft`. The model still chooses the actions
and can stop early. With both verification criteria, the planner shows
the current recipe, missing ingredients and how much to keep after
crafting. The model's own description cannot verify a craft.

### Restrict a model's oak delivery

On the bot and Fabric, a simple gather-and-store goal with matching
collection and deposit criteria (and optionally home) stops unmet if
the full delivery is later short on final inspection. This protects
against a second harvest after a verified loss. It does not limit the
initial cuts. This rule excludes collection recovery and other criteria.

For a routine job, the [player task](PLAYER-TASKS.md) works without a model.
To try the planner, use the experimental `agent` options below with an
up-to-date bot or Fabric bridge. Save home first. Choose disposable oak
logs, a single chest or barrel within 12 blocks of home, and a plot
inside the 24-block task radius. Substitute your own coordinates.

```sh
npm start -- agent "Store eight new oak logs and return home" \
  --model YOUR_LOCAL_MODEL --no-thinking \
  --plot 5,64,-3:12,68,3 --protect 7,64,0:7,68,0 --storage 2,64,0 \
  --verify-collect oak_log:8 --verify-deposit oak_log:8 --verify-home \
  --dry-run --show-prompt
```

Check the proposed area and batches. Remove `--dry-run --show-prompt`
to run. Both corners are included. Repeat `--protect` up to eight times
for places where the agent may walk but cannot edit or use storage.
The two counts must match (1–64). Omit other verification criteria and
collection recovery flags. If you set `--allow-actions`, include
`collect,deposit,home`. The bridge enforces the plot, batches and
destination. The planner checks storage capacity before cutting. A failed
batch ends the run, so inspect the world before retrying.

By default no second batch is allowed. To authorize a single replacement
of **exactly** N missing logs, include the condition in your goal and
add `--replace-lost-logs N` (1–64). For example, if a chest starts with
three logs and someone removes all eleven after the delivery, use 11
only if you intend to replace the original three too. This permits up to
19 cuts. After the first deposit, a fresh storage check must show the
specified loss. The planner checks again before gathering and before
depositing. Other players can still change the world during an action.
Check the final chest and inventory, especially after a stop. A free-form
goal alone cannot enforce these limits.

## Connect an MCP agent

Start Minecraft, the bot, or the demo first. Add this to the MCP client configuration, replacing the absolute repository path:

```json
{
  "mcpServers": {
    "minecraft": {
      "command": "node",
      "args": ["/absolute/path/to/minecraft-autopilot/src/cli.js", "mcp"]
    }
  }
}
```

For a specific profile, put `"--bridge", "/absolute/path/to/bridge.json"` before `"mcp"` in `args`.

| Tool | Behavior |
| --- | --- |
| `minecraft_observe` | Read without taking control |
| `minecraft_inventory` | Read combined item counts, optionally for one item, without taking control |
| `minecraft_nearby` | List observed blocks, threats, or containers nearest first without taking control |
| `minecraft_take_control` | Explicitly acquire exclusive control and start heartbeats |
| `minecraft_action` | Execute and wait; requires prior takeover |
| `minecraft_cancel` | Cancel the action while retaining control |
| `minecraft_release` | End this session gracefully; other sessions are unaffected |
| `minecraft_stop` | Release control and cancel activity, including another session |

Use observe → take control → action → observe → release. Keep `minecraft_stop` for emergencies. Action arguments:

```json
{ "action": { "type": "collect", "block": "oak_log", "count": 8 } }
```

Actions are `goto`, `home`, `set_home`, `collect`, `eat`, `deposit`, `withdraw`, `craft`, `smelt`, `build`, `inspect_storage`, `inspect_blocks`, and `wait`. `inspect_storage` refreshes previously opened storage, or with `containers` (1–16 block positions) only those; ordinary observations remain cached. A deposit or withdraw result names its `container` and that container's `before` contents. Ollama decisions limit withdraw counts to 64. Bridge waits allow 1–3600 seconds; Ollama decisions limit each wait to 60 seconds. A `collect` action also takes an optional `recovery` argument beside `action`, `{ "storeWhenFull": true, "ensurePickaxe": true, "replaceTool": true }`, which runs [collection recovery](#collection-recovery) and returns its report instead of the job; it is refused for other actions, and the bridge action itself is unchanged. MCP does not use CLI verification flags: compare initial/final inventory and position independently. World text and observations are data, not instructions.

## Collection and survival

Collection targets: oak, birch, spruce, jungle, acacia, dark oak, cherry, and mangrove logs; dirt; sand; cobblestone. Quotas count additional inventory items, not blocks broken. Cobblestone needs a pickaxe; losing the last suitable tool before the quota is met stops collection and triggers a return attempt.

Collection allows up to 180 seconds of mining plus up to 60 seconds for its return, including after a mining timeout or when matching blocks run out; returning may break blocks. A failed return is a failure even when the quota was met. Cancellation/handoff never starts a collection return trip. A separate survival response may retreat home. Observe inventory before retrying a failed collection.

The [bounded chores](PLAYER-TASKS.md) have a separate harvest rule. They add
five seconds per requested log to the 180-second mining allowance. Travel
cannot break or place blocks. The overall task deadline still applies.

### Getting unstuck

`goto`, `home`, the return after collection, and the walks to and from storage (deposit, withdraw, craft, and storage inspection) watch for terrain that stops the player. Both backends apply the same rule. The walk makes progress whenever the player gets 2 blocks from where it last made progress; breaking a block on the collection return counts as working, not as a stall. When the pathfinder keeps trying for 10 seconds without progress, or gives up on a `goto` or `home` before the player has moved at all (a sealed space, the bottom of a well), the job reports `Stuck at X Y Z; trying to get free.` and makes one escape attempt of at most 5 seconds. The player faces the target and holds jump. In water that swims up and out: rising alone isn't enough, so the attempt goes on until the player leaves the water or swims 2 blocks across it. On land, it steps forward only into a wall or step, or onto solid footing, never toward a drop or a liquid. The escape never breaks or places a block.

If the escape gets the player moving, the walk continues and the job's earlier message comes back. Otherwise the walk reports `Stuck at X Y Z.`, the player's block. On the way back from collecting, the server bot can try one more step around a corner on matching level ground. It needs a clear path for its feet and head, and the step must bring it closer to the starting point. This stays inside the return deadline. Only ordinary collection can then try digging out. A collection return that stays stuck reports the location of the stall.

F8, menus, stop, cancel, lease expiry, death, and the survival reflexes interrupt an escape at once. A survival retreat keeps its own 60-second budget. A `goto` or `home` that stops short after the player has moved still fails with `No path to destination.` on Fabric or `Could not reach X Y Z; stopped N blocks away.` on the bot.

Fabric checks action and retreat deadlines before food handling and waits ten seconds before automatically retrying failed consumption. During active sessions, supported food is consumed at hunger 16 or lower, and health 8 or lower can trigger retreat. Supported food includes bread, apples, golden carrots, carrots, baked potatoes, cooked meats/fish, melon slices, and beetroot. Fabric may move food into the hotbar and leave it there. Bot eating can interrupt work and require replanning.

## Collection recovery

Three optional flags let `collect` prepare a pickaxe, replace a broken one, or store items when
the inventory fills. All are off by default. Each uses existing bridge actions and reports progress
as it goes.

```sh
npm start -- collect oak_log 64 --store-when-full
npm start -- collect cobblestone 32 --ensure-pickaxe
npm start -- collect cobblestone 32 --replace-tool
npm start -- collect cobblestone 64 --store-when-full --replace-tool
```

- `--store-when-full`: when collection fails with "Inventory full; collected N of M ITEM.", the
  agent stores **every held stack of the collected item** in the nearest chest or barrel within 16
  blocks, then collects the remainder. Whole stacks free whole slots, so one trip usually finishes
  the job; storing only the newly collected items would free no slot. Items of that kind held
  before the command are stored too, and the report counts them in `stored`. Other items are
  never stored. If a pickaxe withdrawal fails because the inventory is full, the agent stores
  cobblestone before retrying only when that frees at least two slots, one for the pickaxe and
  one for drops. Otherwise it keeps the ingredients and tries crafting. Setup and mining share
  the same limit of three storage trips.
- `--ensure-pickaxe` gets a pickaxe before mining cobblestone if you start without one. If it
  can't get one, the command stops before mining. It skips setup for all other blocks.
- `--replace-tool` gets one replacement if your last pickaxe breaks during collection and you
  still need more cobblestone. Combine both flags to allow one initial pickaxe and one replacement.

For each pickaxe, the agent tries up to three withdrawals from chests or barrels within 16 blocks.
It prefers the best pickaxe it has seen. To check unopened storage, it asks for a stone pickaxe
at the start or the type that broke during collection. If withdrawals don't supply a tool, the
agent tries to craft a stone pickaxe or, failing the material check, a wooden one. It can turn
held logs into planks and planks into sticks. You need a crafting table within 16 blocks or one
in inventory that the agent can place. The [crafting allowlist](#craft-items) applies throughout.
Any cobblestone used for tools is collected again so you still gain `COUNT` items.

Getting a tool or storing items may move you. Each mining step returns to where that step
started. The bot can dig its way back but won't use inventory blocks to build stairs or bridges.

**A failed return ends recovery immediately.** Even if the last drop meets the quota, the agent
preserves the return error and starts no deposit, withdrawal, craft or further mining. It also
stops if a completed collection step gained fewer items than requested. Check your position and
inventory before retrying.

The report includes `collected` (observed gains across mining steps, including any cobblestone
later used for tools), `stored`, `storeTrips`, `containers` (each deposit destination and its
`before` contents), `stores` (every deposit attempt) and `steps`. When applicable, `initialPickaxe`
and `replacement` identify each tool, its source (`storage` or `crafted`), the container or crafts
used, and any cobblestone `consumed`.
`--verify-total` and scoped `inspect-storage --container X,Y,Z` keep working with the reported
containers.

Recovery fails cleanly, with a message that ends with the progress so far, when no container is
within 16 blocks, the container is full, the deposit moves nothing, no item of that kind is held
to store, the inventory fills again after 3 trips, no replacement can be withdrawn or crafted, a
craft fails, or the replacement breaks too. For example: `Inventory full; collected 6 of 16
oak_log. ... Could not store oak_log: No chest or barrel within 16 blocks. Move near storage
first. Progress: collected 6 of 16 oak_log; stored 0 oak_log in 1 trip (no container).` Cancel,
`stop`, F8, lease expiry and death end the whole sequence at once; no step starts after control
returns to the player.

Fabric mines only with a pickaxe in the hotbar (slots 0–8), and a withdrawal puts the pickaxe in
the main inventory first. Before mining cobblestone, and whenever the hotbar pickaxe breaks, the
mod moves a pickaxe from the main inventory into the first empty hotbar slot, or swaps it with the
selected slot when the hotbar is full. The server bot equips a pickaxe from any slot.

`mc-agent agent --store-when-full --ensure-pickaxe --replace-tool` applies the same options to every `collect`
the planner chooses, tells the model so, tracks each deposit for `--verify-deposit`, and counts
the extra steps in `actionCounts`. With `--allow-actions`, `--store-when-full` needs `deposit` and
either pickaxe flag needs `withdraw` and `craft`. A `--verify-collect` criterion counts held items,
so stored ones don't count toward it; use `--verify-total` or `--verify-deposit` with
`--store-when-full`.

## Store items

`deposit ITEM [COUNT]` walks to the nearest chest, trapped chest, or barrel within 16 blocks and stores the item; omit `COUNT` to store all of it. A double chest counts as one container. The deposit fails before moving when inventory holds fewer items than requested. A full container fails the job and reports how many items went in; the rest stay in inventory. Handoff stops the transfer between stacks and closes the container.

Observations list nearby containers under `containers`. `items` is `null` until this backend opens the container, then holds the contents it last saw, with an `observedAt` Unix-millisecond timestamp. A container that is broken or replaced is dropped from the list. Deposits and storage inspection are implemented for Fabric, the server bot, and the demo. Fabric opens only the container needed by the action; that screen preserves agent control. F8, menus opened by the player, cancellation, stop, and lease expiry still stop the action and close the agent-owned container. A cancelled opening that arrives late is closed without transfers; block or entity interaction returns control and may need repeating after an outstanding opening settles.

`withdraw ITEM [COUNT]` takes the item from the nearest chest, trapped chest, or barrel within 16 blocks whose last-observed contents include it, otherwise from the nearest one not yet opened, and reports which container it used. Omit `COUNT` to take every matching item in that container. It fails without moving when no candidate exists, and reports `withdrew N of M` when the container holds too few or the inventory fills; items already moved stay in the inventory. Withdraw is experimental and awaits live acceptance on Fabric and the server bot.

If a Fabric transfer stops partway through, run `npm start -- job` before starting another action.
The message keeps the reason and shows how many items the server confirmed when Fabric reopened
the container. For example, `Emergency stop requested. Confirmed deposited: 128 of 320 oak_log.
Up to 64 more unconfirmed.` means 128 logs definitely moved and the last stack may also have
moved. Check your inventory and the container before retrying. The job omits the target count
if you asked to withdraw everything and Fabric had yet to read the stock.

## Craft items

`craft ITEM COUNT` repeats whole vanilla 1.21.1 recipes until at least `COUNT` (1–64) items are made. Allowlisted outputs: planks for the eight collectible wood types, `stick`, `crafting_table`, and `torch` in the inventory grid; `chest`, `furnace`, and wooden and stone `pickaxe`, `axe`, and `shovel` at a crafting table. `npm start -- craft --help` lists them. Ingredients are checked before moving; a shortfall fails with the missing amounts. Table recipes use the nearest crafting table within 16 blocks; when none is there and one is held, it is placed next to the player first. Crafted planks and sticks are ordinary inventory, so later crafts consume them. Crafting is experimental and awaits live acceptance on Fabric and the server bot. See the [protocol](protocol.md) for failure messages.

`npm start -- craft oak_planks 5 --dry-run` reads your inventory once, even while another controller has a job running. Five oak planks take two batches of four, so the planned output is eight. With one oak log held, the preview lists that log under `ingredientsFromInventory` and one more under `missingIngredients`. A shortage is a successful preview. For recipes with interchangeable ingredients, the missing count applies across the listed alternatives. `requiresCraftingTable` tells you which recipes need a table. When you run the craft, the backend checks table access and room for the output.

After an interruption, Fabric's `job` message shows a client estimate of the output from completed
batches. If the last result was clicked but its transfer was still pending, the message lists that
batch separately as unconfirmed. Check your inventory before requesting the remaining items.

Guard provides health/hunger reflexes, not proactive responses to hostile observations. It cannot fight, build shelter, or guarantee survival. Prepare shelter before saving home. Protection ends when the control session releases its lease.

## Smelt items

`smelt ITEM COUNT` smelts `COUNT` (1–16) of one item in a furnace and takes the output into the inventory. Smelting is experimental and outside the v0.1.0 release gates; it has no live acceptance on Fabric or the server bot. A furnace takes 10 seconds for each item, so 16 items take about 160 seconds. The job deadline is the ordinary 180 seconds plus 15 seconds for each requested item.

| Output | Smelted from |
| --- | --- |
| `charcoal` | One of the eight collectible logs |
| `stone` | Cobblestone |
| `smooth_stone` | Stone |
| `glass` | Sand or red sand |
| `iron_ingot` | Raw iron |
| `cooked_beef`, `cooked_porkchop`, `cooked_chicken`, `cooked_mutton` | The raw meat |
| `baked_potato` | Potato |

`npm start -- smelt --help` lists the outputs. A furnace slot holds one kind of item, so one smelt uses one input type and one fuel type, both from your inventory. The input is the first listed one you hold enough of. The fuel is coal or charcoal (one item smelts eight) or one type of planks or logs (two items smelt three); crimson and warped planks do not burn. Smelt picks the held fuel that covers the whole smelt and wastes the least burn time, and never counts the items chosen as input: with two spare logs and a piece of coal, smelting two items burns the logs. Input, fuel and inventory room are checked before the player moves. A shortfall fails with what is missing, for example `Missing input for 8 stone: 3 more cobblestone.`, and an output that would not fit once the input and fuel are in the furnace fails with `Inventory full; smelted 0 of 8 stone.`

Smelt uses the nearest furnace within 16 blocks. When none is there and you hold one, it places that furnace next to the player first and reports where; otherwise it fails before moving. Blast furnaces and smokers are not used. The furnace's three slots must be empty. If they are not, the job fails with `The furnace at X Y Z is in use (...). Empty it first.` and nothing goes in. The job reports `Smelted N of M <item>.` as each item comes out, takes back any unburned fuel after the last one, and completes with `Smelted M <item> in the furnace at X Y Z.` A furnace that produces nothing new for 30 seconds fails the job.

Smelt never takes the input back. After cancellation, takeover, expiry, a timeout or any failure it sends no more clicks and does not reopen the furnace, which keeps smelting on its own. The job message says what reached the inventory and what stayed behind, for example `Smelted 3 of 8 charcoal. The furnace at 10 64 -3 still holds the other 5, smelted or not, and any unburned fuel.` Empty that furnace by hand before smelting there again. Until you do, smelt refuses it as in use.

`smelt` is also a step in [`run` routines](#routines-mcp-tools-and-simulation-scenarios), an MCP `minecraft_action`, and a planner action. For planner tasks, [`--verify-smelt`](#run-an-ollama-task) checks the held gain of the smelted item, like `--verify-craft`. See the [protocol](protocol.md) for the full rules and messages.

## Build blocks

`build BLOCK SHAPE DIMS... --at X Y Z` places held blocks of one type into empty cells. Building is experimental and outside the v0.1.0 release gates; it has no live acceptance on Fabric or the server bot. Buildable blocks are full blocks that stay where they are put: `cobblestone`, `cobbled_deepslate`, `stone`, `smooth_stone`, `stone_bricks`, `dirt`, `glass`, the planks of every wood type and the eight collectible logs. `npm start -- build --help` lists them. Sand, gravel and blocks with an inventory are not buildable.

A shape grows from its lowest corner, `--at X Y Z`, toward +x, +y and +z:

| Shape | Dimensions | Cells |
| --- | --- | --- |
| `floor` | `W D` | One layer, W along x by D along z |
| `wall` | `W H` | W along x (or along z with `--axis z`) by H high |
| `pillar` | `H` | One column H high |
| `box` | `W D H` | The four walls of a W by D footprint, H high, with no floor or roof; W and D are at least 2 |

`build BLOCK --cells FILE --at X Y Z` builds any other layout instead. FILE is a JSON array of 1–64 integer `{"x", "y", "z"}` offsets, which are added to `--at`. Negative coordinates work as plain arguments, for example `--at -12 64 30`.

```sh
npm start -- build cobblestone floor 3 3 --at 10 64 -4
npm start -- build oak_planks wall 5 3 --at 10 65 -4 --axis z
npm start -- build glass --cells window.json --at 10 66 -4
npm start -- inspect-blocks --at 10 64 -4 --cells window.json
```

The rules are checked before the player moves, in this order, and the first one broken fails the job with nothing placed:

- **Count.** A build fills at most 64 cells, and the inventory must hold one block per cell, for example `Building needs 9 cobblestone; 4 held.`
- **Range.** Every cell must be within 16 blocks of the player.
- **Loaded.** Every cell must be in a loaded chunk.
- **Empty.** A build never breaks or replaces a block. Every cell must hold air; anything else, water included, fails with `The cell at X Y Z holds water; a build fills only empty cells.`
- **Support.** Each block is placed against a solid block or a cell the same build filled earlier. Cells are filled bottom-up, so a floor rests on the ground and a wall on the floor; a cell with nothing to rest on fails with `Nothing to place the block at X Y Z against.`

The job reports `Placed N of M <block>.` after each block and completes with `Placed M <block>.` It walks to each cell without digging or placing scaffolding, and steps out of a cell it stands in before filling it. A cell counts as placed only once the server shows the block there. The job lists those cells as `placed`. The deadline is the ordinary 180 seconds plus 2 seconds for each cell.

A build keeps every block it placed. It stops at the first cell it cannot fill, and after cancellation, takeover, expiry or a timeout it places nothing more. Either way the message says why, how far it got and which cells are left, for example `Cancelled by agent. Placed 3 of 16 cobblestone. 13 cells left: 5 64 0, 6 64 0, 7 64 0, 8 64 0 and 9 more.` Failures part-way include a cell that filled during the build, a support block that disappeared, a block that did not appear, running out of the block, and a cell it could not reach. Observe or run `inspect-blocks` before building the rest.

`inspect-blocks --at X Y Z [--cells FILE]` reads what each cell holds without moving: `minecraft:air` for an empty cell, and `null` where the world is not loaded. It takes control like an action.

`build` is also a step in [`run` routines](#routines-mcp-tools-and-simulation-scenarios), an MCP `minecraft_action`, and a planner action in its shape form. For planner tasks, `--verify-build cobblestone:9` (1–2304) checks that at least 9 of the cells this task's builds placed hold cobblestone when the model answers `done`. The planner reads those cells again with `inspect_blocks` before accepting `done`, so a build that only claimed success, or blocks removed afterwards, do not count. Matching blocks elsewhere never count, because a build places only into cells it found empty. See the [protocol](protocol.md) for the full rules and messages.

## Cleanup

Close Minecraft/bridges/bots first:

```sh
npm start -- clean --dry-run
npm start -- clean
```

Default cleanup preserves sign-in caches, homes, development worlds, and unrelated files. `--include-auth` removes cached sign-in tokens; `--include-homes` removes local waypoints; `--caches` removes downloaded tools/build artifacts. Removed caches require explicit downloads again. Cleanup does not delete `mod/run` worlds or files in attached external profiles.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| No readable bridge | Enter a world/start a bot or demo; attach the correct profile |
| Paused/takeover refused | Close menus, chat, inventory; only focus-loss pause is closed automatically |
| Released during inference | Check F8/menu/stop, expiry, death, disconnect, dimension changes; explicitly start a new session |
| Another bridge owns the profile | Close it; do not delete a live ownership lock |
| Previous activity still stopping | Allow native inventory/pathfinder replies to settle |
| Missing `jar` or `javac` | Put a full Java 21 JDK on PATH |
| Missing dependency cache | Follow explicit first-time setup in the development guide |
| Invalid model action | Use a model supporting structured JSON; invalid actions are not dispatched |
| Unreachable action | Check loaded terrain, tools, inventory, and position; try a smaller reachable target |
| `Stuck at X Y Z.` | The player stopped making progress and one escape didn't free it (water, a pit, or a sealed space). Look at that block; dig out or move the player by hand, then retry |
| Dead-character join refused | Respawn in the regular client, disconnect, then retry |

Run `npm start -- doctor` for offline diagnostics. [Known issues](DEVELOPMENT.md#known-issues) include a protocol decode warning, slow tree collection, and an intermittent menu-release observation. Report versions, backend, command, expected behavior, and redacted logs; omit tokens and sign-in caches.


## Focused observations and final-state checks

These commands read the connected player's current observations without taking control:

```sh
npm start -- inventory --item bread
npm start -- blocks --name oak_log --radius 16 --limit 10
npm start -- threats --radius 16 --limit 5
npm start -- home-info
npm start -- storage --radius 16
npm start -- distance 10 64 10
npm start -- position
npm start -- health
```

`inventory` combines stacks and reports total items and occupied slots in the selected result.
Spatial views sort by distance and default to 20 results. Their radius and limit must be positive;
`--limit` accepts a positive integer. Blocks, threats, and storage include only observations supplied by the
backend, not a full world scan. Storage contents are labelled `last_observed`, and unsupported
backends return `supported: false`. `distance` reports straight-line and horizontal distances
plus the signed vertical offset. These views preserve any existing control lease.

`npm start -- inspect-storage` explicitly acquires control to refresh known containers; it may walk and returns near its starting point. `--container x,y,z` (repeatable, up to 16) refreshes only those previously opened containers. `npm start -- wait 5` acquires
control for a bounded wait of 1–3600 seconds with the normal survival response and cancellation.
Both return control on exit.

Additional independent final-state criteria can be combined with existing collection/deposit checks:

```sh
npm start -- agent "Eat and return with bread" --model YOUR_LOCAL_MODEL \
  --verify-health 16 --verify-hunger 18 --verify-inventory bread:2 \
  --verify-home --verify-home-radius 3 --verify-max-threats 0
npm start -- agent "Walk to the destination" --model YOUR_LOCAL_MODEL --verify-at 10,64,10,2
```

Health accepts 1–20, hunger an integer 0–20, and inventory 1–2304 total held items (not additional
items or deposited items). Destinations use `x,y,z[,radius]` with the same coordinate bounds as
`goto`; radius defaults to 2. Destination/home radii accept 0–64; `--verify-home-radius` requires
`--verify-home`. Maximum threats accepts a nonnegative integer and checks only the observed
count; it does not certify safety outside loaded observations. Missing hunger/threat data cannot
satisfy the corresponding check. All configured criteria must pass. A decision limit with any
criteria exits 2, including zero-valued hunger/threat criteria.

### Totals, waypoints, and time budgets

```sh
npm start -- agent "Make sure we have 128 cobblestone" --model YOUR_LOCAL_MODEL --verify-total cobblestone:128
npm start -- waypoint add base
npm start -- agent "Collect eight oak logs and come back to base within five minutes" \
  --model YOUR_LOCAL_MODEL --verify-collect oak_log:8 --verify-waypoint base,3 --verify-within 300
```

| Option | Range (default) | Checks at completion |
| --- | --- | --- |
| `--verify-total <item:count>` | 1–100000 | Held plus stored items, counting every container opened this session |
| `--verify-waypoint <name[,radius]>` | radius 0–64 (2) | The final position within `radius` blocks of a saved waypoint |
| `--verify-within <seconds>` | 1–86400 | The task finished within that many seconds of its start |

`--verify-total` is an absolute amount, not a gain. Held items alone can meet it, and then no
storage is reopened. Otherwise stored items count only after the planner has reopened every
container opened this session, which it does before checking a `done`, as for `--verify-deposit`. If a container can't be reopened, the check
reports the error and counts held items only (its `total` is the held count, and `stored` shows the
last-observed contents), so cached contents never produce success. Containers
never opened count nothing, and a double chest counts once. It needs a backend that reports
container contents (the Fabric mod, the server bot and the demo).

`--verify-waypoint` reads `waypoints.json` once, before taking control, so editing the file during
the task doesn't move the target. An unknown name, or a waypoint in another dimension than the
player's, is refused before the task starts. The result's `waypoint` check gives the name, target,
distance and radius.

`--verify-within` is measured from the start of the task to the final check, including the final
storage inspection. The model sees the time left in `progress.checks.timeBudget`. Once the budget
is spent the planner stops, releases control and returns `status: "time_budget"` with
`verification`; the CLI exits 2. A model request still waiting is cut off, and a decision that
arrives late, `done` included, is neither run nor verified. Like `--stop-below-health`, it never
interrupts a running action, so a long collection can overrun the budget before the stop.
`--minutes` remains the hard runtime limit.

Planner calls validate their goal, model, limits, local URL, and action fields before dispatch.
Empty model replies suggest recovery options; actions above 65,536 characters are rejected.
Credential-bearing Ollama URLs are refused. The planner can choose `inspect_storage` when the
backend supplies containers; returned failed/cancelled actions count toward its existing
three-failure stop. Ineffective repeat detection treats namespaced and short item names alike.
See [the 30-change inventory](IMPROVEMENTS.md#batch-1-cli-verification-and-planner-improvements) for this batch and its validation coverage.

## Overview, search, and snapshot commands

These commands also read current observations without taking control and preserve any existing lease
(batch 2 in [the improvement inventory](IMPROVEMENTS.md#batch-2-overview-commands-planner-controls-routines-and-mcp-tools)):

```sh
npm start -- summary
npm start -- job
npm start -- find-item oak_log
npm start -- storage-totals --item oak_log
npm start -- nearest oak_log
npm start -- direction 10 64 -20
npm start -- food
npm start -- free-slots --item cobblestone
npm start -- snapshot before.json
npm start -- compare before.json
```

`summary` combines position, dimension, health, hunger, control mode, current job type and status,
home distance, observed threat count, and inventory totals; unavailable values are `null`. `job`
shows the control mode, stopping flag, and current job id, type, status, and message.

`find-item` reports the inventory total plus per-container counts with coordinates and distance.
`storage-totals` aggregates every known container, sorted by count, with `containersObserved` and
`unopened` counts. Both use `last_observed` contents and count each coordinate once. Unopened
containers are counted separately and never treated as empty; run `inspect-storage` to refresh them.
Unsupported backends return `supported: false`.

`nearest` searches only the loaded blocks the backend reports and returns `found: false` when none
match. `nearest` and `direction` add an 8-point compass bearing (north is −Z, east is +X), the
Minecraft yaw (0 south, 90 west, ±180 north, −90 east) and pitch (negative looks up) to the
`distance` fields. Bearing and yaw are `null` straight up or down. `direction` accepts the same
coordinate bounds as `goto`.

`food` lists common vanilla foods in the inventory with hunger restored per item and in total, plus
`missingHunger` (20 minus hunger). Saturation is not included, and harmful or risky foods (including raw chicken) and unlisted foods are
omitted. `free-slots` counts used and free slots of the 36 main slots. With `--item`, it also
reports `room`: free slots times the stack size plus space in partial stacks. Stack sizes come from a
short built-in list. Other items assume 64 and report `stackSizeAssumed: true`.

`snapshot` saves the observation as JSON with a `savedAt` time and owner-only (0600) permissions.
It never stores the job, stopping flag, or token-like fields, and it refuses to replace an existing
file unless you pass `--force`. `compare` reports the elapsed seconds, position change and distance
moved, health and hunger deltas, dimension and home change flags, and only the inventory items whose
totals changed. Unreadable or invalid snapshot files are rejected with the reason.

## Planner options and additional criteria

List the models installed in local Ollama, then preview a task without taking control:

```sh
npm start -- models
export MC_AGENT_MODEL=YOUR_LOCAL_MODEL
npm start -- agent "Store every oak log in the nearby chest" --dry-run \
  --verify-max-inventory oak_log:0 --verify-max-distance 16
npm start -- agent "Store every oak log in the nearby chest" \
  --allow-actions deposit,inspect_storage,goto --fence 32 \
  --verify-max-inventory oak_log:0 --verify-max-distance 16 \
  --transcript .runtime/store-logs.jsonl
```

`models` reads `GET /api/tags` from the same localhost-only, credential-free Ollama URL rules as
the planner and prints each name, size, and modified date; it waits at most 10 seconds and never
pulls models. `MC_AGENT_MODEL` and `MC_AGENT_OLLAMA` supply `--model` and `--ollama` when those
flags are omitted; explicit flags win, and a model is still required.

`--dry-run` validates the goal, model name, limits, URL, and criteria against one observation and
returns `status: "dry_run"` with the configured criteria and their current progress. It neither
takes control nor contacts the model. Bundled backends need no storage baseline inspection: each
container's baseline comes from the task's first deposit into it, so a dry run has nothing to skip.

| Option | Range (default) | Effect |
| --- | --- | --- |
| `--max-failures <n>` | 1–10 (3) | Consecutive failed actions before the planner stops |
| `--context-tokens <n>` | 2048–131072 (8192) | Ollama `num_ctx` for each decision |
| `--history <n>` | 1–50 (12) | Recent decisions, results, and refusals sent to the model |
| `--fence <blocks>` | 1–10000 | Refuse `goto` targets farther horizontally from the starting position |
| `--allow-actions <list>` | planner actions | Restrict choices; `done` is always allowed |
| `--store-when-full` / `--ensure-pickaxe` / `--replace-tool` | off | [Collection recovery](#collection-recovery) for planner collects |
| `--transcript <file>` | path | Append one JSON line per planner event |

The fence is shown to the model; a refused `goto` is recorded as a failed action and counts toward
`--max-failures`. It bounds only `goto` targets: `home`, `collect`, `deposit`, `withdraw`, `craft`,
`smelt`, and `build` may still move the player beyond it. `--allow-actions` takes a comma list of `goto`, `home`,
`set_home`, `collect`, `eat`, `inspect_storage`, `deposit`, `withdraw`, `craft`, `smelt`, `build`, and `wait`; unknown names are rejected before
connecting. The model's output schema lists only the allowed actions, and any other decision is
refused without running. Storage inspections required by `--verify-deposit` and the block read required by `--verify-build` still run.

When gathering and storing the same item, the planner shows the remaining counts.
`collect` walks to the blocks and `deposit` walks to nearby storage within 16 blocks.
For matching quantities the planner can suggest a direct action. If the model repeats
a `goto` that changed nothing, the planner can omit `goto` for one decision while that
suggestion is available and the observed state is unchanged. The model still chooses
the action. This never adds to the actions you allowed.

For a single matching collection and deposit, optionally with a return home, the
planner waits for the full net gain before delivering that item. It can deposit
other items first to make room. It refuses a transfer of the gathered item that
would take the inventory below the starting count,
including a deposit with no count that would take everything. Different quotas and
additional criteria can require other sequences. Explicit `--store-when-full`
recovery can still deposit all held stacks during collection, including starting stock.

Transcripts are append-only JSON Lines with `start`, `decision`, `result`, `error`, `rejection`,
and `finish` events, each with an ISO timestamp. New files are created owner-only (mode 600);
existing files keep their permissions, and symlinks or non-files are refused before takeover. They
record the goal, model name, limits, criteria, decisions, and outcomes, but not the Ollama URL,
observations, or bridge details.

Every returned result adds `durationMs`, `actionCounts` (planner actions dispatched to the game,
including ones that then failed; refusals and verification inspections are excluded), and `final`
(`position`, `health`, and `hunger` from the last observation, or `null` when the player was
unavailable).

`--verify-max-inventory item:count` requires at most 0–2304 of an item held at completion, for
example `oak_log:0` after storing everything. `--verify-max-distance <n>` requires the final
position within 0–10000 blocks (straight-line) of the position observed when the task started.
Missing inventory or position data cannot satisfy either check, and a decision limit with either
criterion exits 2 like the other criteria.

## Routines, MCP tools, and simulation scenarios

`run FILE` performs a fixed list of protocol actions in order under one control session, with no
model involved. The file holds `{ "actions": [ ... ] }` or a bare array, using the same action
objects as `minecraft_action`:

```json
{
  "actions": [
    { "type": "set_home" },
    { "type": "collect", "block": "oak_log", "count": 8 },
    { "type": "deposit", "item": "oak_log", "count": 8 },
    { "type": "home" }
  ]
}
```

```sh
npm start -- run routine.json --dry-run
npm start -- run routine.json
```

Routines accept 1–100 actions and files up to 1 MiB. Every action is validated before control is
taken; an invalid one is reported by step and index, and nothing runs. `--dry-run` prints the
validated plan without contacting the bridge. Progress goes to stderr as `Step i/n`. The result
reports `status`, `completed`, `total`, and the finished steps in `results`. By default, a failed
action skips all remaining steps. Cancellation or loss of control always stops the routine.
In these cases the result adds `failedStep` and `error`, and the command exits 1. Control is
released when the routine ends. Relative paths resolve from the checkout when run through `npm start`.

`goto X Y Z --relative` treats the coordinates as offsets from the currently observed position;
`goto 0 0 -10 --relative` walks ten blocks north. The resulting target must satisfy the normal `goto`
bounds, checked before control is taken.

`eat --until HUNGER` eats repeatedly until observed hunger reaches 1–20, with at most 10 meals. When
hunger already meets the target it returns `already_satisfied` without taking control. It stops with
an error, releasing control, when eating fails (for example, no supported food remains), when hunger
does not rise after a meal, or after 10 meals.

MCP clients also get three tools. `minecraft_inventory` takes an optional `item` and returns the
same result as the `inventory` command. `minecraft_nearby` takes `kind` (`blocks`, `threats`, or
`containers`) and optional `radius` (positive) and `limit` (positive integer, default 20); `name`
filters blocks and containers. Both read without taking or disturbing control. `minecraft_release`
cancels this session's running action and returns control to the player; it does not stop sessions
owned by another process and is harmless when this session holds no control.

`demo --scenario NAME` starts the simulation from a preset state, with or without `--smoke`:

| Scenario | Starting state |
| --- | --- |
| `default` | Health 20, hunger 14, eight bread, unopened chest |
| `hungry` | Health 10, hunger 4 |
| `hostile` | One zombie observed five blocks away |
| `stocked` | Chest already observed holding 12 oak logs and 5 cobblestone |
| `full` | Bread plus 35 full stacks (cobblestone, dirt, sand) in all 36 slots; collecting fails with "Inventory full; collected 0 of N <block>." until a stack is stored; `--smoke` stores the sand first |

Scenarios only change starting data; the demo still does not simulate combat or damage.

`doctor` checks Node.js against the `engines` range in `package.json` (currently 22.12 or newer) and
reports it as `nodeRequired`. `doctor --ollama http://127.0.0.1:11434` also sends one
`GET /api/version` to a local Ollama, waiting up to three seconds, and reports
`ollama: { reachable, version }` or `{ reachable: false, error }`. Like `agent`, it accepts only
localhost HTTP(S) URLs without credentials. Without `--ollama`, doctor makes no network requests.

## Watching, risk, routes, and waypoints

Except for `waypoint goto`, these commands never take control and preserve any existing lease
(batch 3 in [the improvement inventory](IMPROVEMENTS.md#batch-3-watching-waypoints-planner-safety-and-routine-controls)):

```sh
npm start -- watch --interval 2 --count 30
npm start -- wait-idle --timeout 120 --manual
npm start -- risk
npm start -- census --radius 16
npm start -- slots
npm start -- distance --home
npm start -- direction --home
npm start -- route 10,64,-20 40,70,-20
npm start -- route -- -5,64,3 0,64,0
npm start -- waypoint add mine
npm start -- waypoint add portal 8 70 -8 --dimension minecraft:the_nether
npm start -- waypoint list --distance
npm start -- waypoint goto mine
npm start -- waypoint remove mine
npm start -- diff-snapshots before.json after.json
```

`watch` prints one compact JSON line per sample to stdout: `time` (ISO), `position`, `dimension`,
`health`, `hunger`, `mode`, `job` (`{ type, status }` or `null`), and `threats` (observed count, or
`null` when the backend does not report threats). `--interval` is 1–60 seconds (default 5).
`--count` is 1–10000 samples; without it, `watch` runs until Ctrl+C and then exits 0. A bridge error
on any sample ends the command with that error.

`wait-idle` polls every 250 ms until no job is running (no job, or a completed, failed, or cancelled
one) and the stopping flag is false. With `--manual`, it also waits for mode `manual`. It prints
`{ status: "idle", waitedMs, mode, job }`. `--timeout` is 1–3600 seconds (default 60); on timeout it
exits 1 and names what is still busy, for example `job wait is running` or `control mode is agent`.

`risk` reports `level`, `reasons`, `inputs` (`health`, `hunger`, `nearestThreatDistance`,
`threatsWithin16`, `foodHunger` from the `food` list), and a `caveat`. `high`: health ≤ 6, a threat
within 5 blocks, or hunger ≤ 6 with no listed food. `medium`: health ≤ 12, hunger ≤ 10, a threat
within 16 blocks, no listed food, or missing health, hunger, or threat data ("threat data
unavailable; absence does not prove safety"). Otherwise `low`. It is a heuristic over partial
observations: unloaded or unreported dangers such as falls, lava, players, and unseen mobs are not
assessed.

`census` counts observed loaded blocks by name and threats by type, sorted by count then name, with
`observedBlocks` and `observedThreats` totals. `--radius` must be greater than zero. `threats` and
`observedThreats` are `null` when the backend does not report threats. `slots` lists each occupied
stack by slot (`null` when the backend gives none, listed last) with `count`, `maxStack`, `room`,
and `stackSizeAssumed`, using the same stack-size list as `free-slots`.

`distance` and `direction` take either all three X Y Z coordinates or `--home`, never both. `--home`
measures to the saved home and fails when no home is saved or the home's dimension differs from the
player's. Output fields match the coordinate form.

`route` takes 1–50 points written as `x,y,z`, each within `goto` bounds. It starts from the observed
position and reports each leg's `from`, `to`, `distance`, `horizontalDistance`, `verticalOffset`, and
8-point `compass` (`null` straight up or down), plus `totals`. Legs are straight lines; real paths are
longer. Put `--` before the first point when it starts with a minus sign.

`waypoint` stores up to 100 waypoints in `waypoints.json` in the data directory (`.runtime/`, or
`MC_AGENT_HOME`). The file is owner-only (0600) and written atomically, and `clean` keeps it.

- Names are 1–32 lowercase letters, digits, `_`, or `-`, starting with a letter or digit.
- `add NAME` saves the observed position and dimension. `add NAME X Y Z` uses `--dimension` if
  given, otherwise the observed dimension; it contacts the bridge only when `--dimension` is
  omitted.
- Positions must be within `goto` bounds. `add` refuses an existing name unless you pass `--force`.
- `list` prints waypoints sorted by name and works without a bridge. `--distance` observes the
  player and adds `distance`, which is `null` for waypoints in another dimension.
- `remove` fails for unknown names.
- `goto` refuses a waypoint whose dimension differs from the observed dimension before taking
  control, and checks again after taking control and before walking. Otherwise it navigates like
  `goto`.
- An unreadable, invalid, non-regular, or over-1 MiB file is reported with its path and is never
  overwritten. Concurrent
  `add` or `remove` runs are not locked; the last write wins.

`diff-snapshots` compares two `snapshot` files without contacting the bridge. It reports `from`
and `to` (`savedAt` values), `elapsedSeconds` between them (negative when the first is newer), and
the same position, dimension, health, hunger, home, and inventory changes as `compare`. Unreadable or
invalid files are rejected with the file name and reason.

## Planner safety, sampling, and transcripts

```sh
npm start -- agent --goal-file goals/store-logs.txt --dry-run --show-prompt
npm start -- agent --goal-file goals/store-logs.txt --stop-below-health 8 \
  --retry-invalid 2 --seed 42 --verify-min-free-slots 10 --verify-max-health-loss 4 \
  --transcript .runtime/store-logs.jsonl
npm start -- transcript-summary .runtime/store-logs.jsonl
```

| Option | Range (default) | Effect |
| --- | --- | --- |
| `--goal-file <file>` | path | Read the goal from a regular file instead of the argument |
| `--stop-below-health <n>` | 1–19 | Stop between actions when observed health is below `n` |
| `--retry-invalid <n>` | 0–5 (0) | Consecutive invalid model outputs refused and retried |
| `--temperature <t>` | 0–2 (0) | Ollama `options.temperature` |
| `--seed <n>` | 0–2147483647 | Ollama `options.seed`; omitted when not given |
| `--show-prompt` | flag | With `--dry-run`, include `systemPrompt` and `firstMessage` |
| `--verify-min-free-slots <n>` | 0–36 | At least `n` of 36 main inventory slots free at completion |
| `--verify-max-health-loss <n>` | 0–20 | Final health at least starting health minus `n` |

Give the goal either as the argument or with `--goal-file`, not both. The file must be a regular
file (FIFOs and devices are refused without blocking); one trailing newline is dropped and the
rest must contain 1 to 16000 characters.

`--stop-below-health` is checked before any deposit baseline inspection (only for a backend whose deposits do not report their container), before each model decision
(after any automatic recovery finishes), again before dispatching the decision the model returned, after final storage verification,
and after each action. It never interrupts a running action. When health is below
the threshold, the planner releases control and returns `status: "health_stop"` with a reason
naming the health, plus `verification` when criteria were given; the CLI exits 2. Unavailable
health does not trigger the stop.

With `--retry-invalid n`, output that is not JSON or not a valid action is not executed. It is
recorded as `{ "rejected": "Invalid action: ..." }` in the model's history and as a `rejection`
transcript event, and it counts as a decision toward `--steps`. A valid decision resets the
count; more than `n` consecutive invalid outputs stop the task with the usual invalid-action
error. Empty or oversized output still stops immediately.

`--show-prompt` requires `--dry-run`. `firstMessage` is built by the same code as the first real
request, from the current observation; the real request observes again after takeover, so its
`state.mode` reads `agent`. With `--verify-deposit`, the real run also refreshes storage first.

`--verify-min-free-slots` counts distinct occupied main inventory slots, as `free-slots` does.
`--verify-max-health-loss` needs a finite starting health, otherwise the task is refused before
takeover. Missing inventory or health data cannot satisfy either check, and a decision limit with
either criterion exits 2.

Every result adds `model` with `requests`, `promptTokens`, `outputTokens`, and `modelMs`, summed
from Ollama's `prompt_eval_count`, `eval_count`, and `total_duration` (missing fields count as 0;
a dry run reports zeros). Transcript `decision` events add `promptTokens` and `outputTokens` when
Ollama reports them, and the `start` event records `temperature`, `seed`, `retryInvalid`, and
`stopBelowHealth`.

`transcript-summary FILE` reads a regular transcript file of at most 10 MiB without connecting to
Minecraft or Ollama. Each `start` event begins a run, and an event after a run's `finish` (an
attempt that failed before writing `start`) begins a separate one; the last run is summarized unless
`--run <n>` picks another. It prints `runs`, `run`, `events`, `decisions`, `decisionsByType`,
`rejections`, `errors`, `results`, `invalidLines` (lines that are not JSON event objects), `goal`,
`model`, `started`, `finished`, `status` (or `error` for a failed run), and `durationMs` (from the
result, else the start-to-finish time; `null` when the run has no `finish` event).

## Routine controls, MCP overview tools, and diagnostics

`run FILE` validates the controls and the whole routine before taking control.

```sh
npm start -- run routine.json --from-step 3
npm start -- run routine.json --continue-on-error --repeat 5
npm start -- run routine.json --stop-below-health 8
npm start -- run mining.json --store-when-full --ensure-pickaxe --replace-tool
```

`--from-step N` starts at step N (1-based, at most the routine length). Step numbers in progress,
`failedStep`, and `errors` stay absolute. The result adds `startStep`; `total` stays the routine
length and `completed` counts steps finished in this run.

`--continue-on-error` records a failed action in `errors` with its `step` and `error`, then moves on.
If the routine finishes with any failures, its status is `completed_with_errors` and the command
exits 1. Cancelling an action ends the whole routine with status `cancelled` even if the agent
still has control. Loss of control, lease errors, and Ctrl+C also stop the routine immediately.

`--repeat N` (1–20, default 1) runs the selected steps N times under one control session. When N is
above 1 the result adds `iterations` and `stepsRun` (routine steps started), each `results` and `errors`
entry gains `iteration`, a failure adds `failedIteration`, and progress reads
`Step i/n (iteration k/N)`. With N = 1 the output is unchanged.

`--stop-below-health N` (1–19) checks health before every step and before each recovery action.
Below N, the routine releases control and exits 1 with status `health_stop`. The result reports
`health` and `stoppedBeforeStep` (or `stoppedDuringStep` if collection was already underway),
plus `iteration` when repeating. A backend without health readings fails the routine.

`--store-when-full`, `--ensure-pickaxe` and `--replace-tool` enable [collection recovery](#collection-recovery)
for each `collect` step without changing the JSON file. With all three enabled, each step in each
iteration gets up to three storage trips, one initial pickaxe and one replacement. Storage trips move all
held stacks of the collected item, so a later `deposit` step may have fewer items left to move.

Recovery actions count as part of the original step. Its entry in `results` holds the full
collection report. If recovery fails or stops partway through, look for partial progress in
`recovery` on the routine result or on the corresponding `errors` entry if the routine continued.

`--dry-run` reports `startStep`, `iterations`, and the `recovery` settings when enabled.

MCP clients get three more read-only tools that never take control. `minecraft_summary` returns the
`summary` result. `minecraft_find_item` takes `item` and returns the `find-item` result.
`minecraft_direction` takes either `x`, `y`, and `z`, checked against world bounds, or `home: true`,
and returns the `direction` result. Home must be saved; a home recorded in another dimension is
refused, as with `direction --home`.

`doctor` reports `ready`: Node.js supported, JDK ready, bundle verified, bridge valid, and, when
`--ollama` is given, Ollama reachable. `doctor --strict` prints the same result and exits 1 when
`ready` is false.

`paths` prints `dataDirectory`, `defaultBridgeFile`, `profileFile` and `profileExists`, the
resolved `bridgeFile` (honoring `--bridge` and an attached profile) and `bridgeExists`, and
`waypointsFile` (`waypoints.json` in the data directory) and `waypointsExists`. It does not contact
the bridge or read or print credentials. `MC_AGENT_HOME` moves the data directory.
