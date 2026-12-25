# Changelog

Changes being prepared for the initial experimental release. Acceptance is tracked in [docs/RELEASE.md](docs/RELEASE.md).

## Unreleased — intended for v0.1.0

### Changed

- Fabric's `mc-agent job` now reports how many items moved or were crafted before an interruption. It keeps the reason, distinguishes confirmed transfers from crafting estimates, and flags any pending batch. Three [takeover scenarios](docs/LIVE-ACCEPTANCE.md#takeover-scenarios) check lease expiry during deposits, withdrawals and crafting.

- A failed trip back from mining now ends collection recovery immediately, even if the last drop meets the quota. The error preserves the reason and observed progress. Collection also fails if inventory falls short on return. The server bot no longer spends dirt or cobblestone to build steps or bridges while navigating.

- Cancelling an action now stops the entire routine, even with `run --continue-on-error` and an active control session.

- Navigation notices when the player is stuck, on both the Fabric mod and the server bot. After 10 s without getting 2 blocks closer, `goto`, `home`, the return after collection and the walks to and from storage make one escape attempt of at most 5 s, facing the target and jumping or swimming up and out of water, never breaking or placing blocks. A `goto` or `home` whose path gives up before the player has moved, such as from a sealed space or the bottom of a well, gets the same attempt. If the player still can't move, the job fails promptly with "Stuck at X Y Z." on both backends, and a stuck collection return ends "Could not return to the starting point; stuck at X Y Z.". The bot's "Navigation got stuck near X Y Z." failure now reads "Stuck at X Y Z.", as on Fabric.

- Fabric moves a pickaxe from the main inventory into the hotbar before mining cobblestone and whenever the hotbar pickaxe breaks. Baritone mines only with hotbar tools, so with the only pickaxe outside the hotbar, cobblestone used to break by hand and drop nothing.

- When the last pickaxe breaks during a cobblestone collection, the server bot now fails with Fabric's message, "Collection stopped because no pickaxe remains.", after the same bounded return. It no longer breaks another block by hand when the inventory still lists the pickaxe its last dig broke. A new `tool-loss-collect` lifecycle scenario checks this on the bot and adds it to the Fabric checklist.

- The offline planners, planning studies and the report and tool groups moved into the `@minecraft-autopilot/planners` npm workspace package in `packages/planners/`, with their tests and reference docs. `npm install` in the repository root still installs them, and the commands are unchanged. The core CLI runs without the package: core commands never load it, and other commands then report that the package isn't installed.

- The server bot now reports up to three nearby blocks of each kind in its observations, nearest first, as Fabric does. It used to report the 24 nearest of all kinds, which near the ground were usually all dirt, so the planner couldn't see logs or crafting tables.

- The planner's output schema caps `done`'s reason at 1,000 characters, the limit the validator already enforced, so a model can't write its plan there until the decision times out. An invalid model action now says what was wrong with it.

- Core commands such as `stop`, `observe` and `mcp` no longer load the offline tool groups (supplies, survey, ledger and the rest). Those load only for their own commands, root help and unknown-command suggestions. Help output is unchanged.

### Added

- [Saved F7 chores](docs/PLAYER-TASKS.md#save-a-chore-for-another-session). Save the request, marked blocks, material reserves and time limit at your current home. Reopen the form after restarting Minecraft and review a fresh plan before giving the agent control.

- [Player chores](docs/PLAYER-TASKS.md) on Minecraft 1.21.1. Press F7 with the local `play` helper running, or preview with `task`. Approve one bounded job to store oak, replenish stone tools, make charcoal, build a shed or watch a shelter. F8 takes back control. The general Ollama planner also sees how much is left to gather and store.

- Experimental [guided handoff](docs/PLAYER-TASKS.md#4-continue-on-a-dedicated-server) for one server task. The CLI checks the character and inventory at each join and asks you to confirm both departures. Microsoft-authenticated handoff still needs live acceptance.

- Experimental `mc-agent build BLOCK SHAPE DIMS... --at X Y Z` places up to 64 held blocks into empty cells: a `floor`, `wall`, `pillar` or `box` grown from its lowest corner, or any layout listed in a JSON file with `--cells`. Buildable: `cobblestone`, `cobbled_deepslate`, `stone`, `smooth_stone`, `stone_bricks`, `dirt`, `glass`, planks and logs. It never breaks a block, and checks the count, the 16-block range, loaded and empty cells and support for every block before moving. It works on Fabric, the server bot and the demo, in routines, for the planner and through MCP. A new `inspect_blocks` action (`mc-agent inspect-blocks`) reads cells without moving, and `--verify-build block:count` uses it to re-read the cells the task's builds placed. A cancelled or interrupted build keeps what it placed and reports the cells left. Build is outside the v0.1.0 release gates. [Build blocks](docs/USAGE.md#build-blocks)

- Experimental `mc-agent smelt ITEM COUNT` makes 1–16 items in a plain furnace within 16 blocks, placing a held furnace if none is nearby. Outputs: `charcoal`, `stone`, `smooth_stone`, `glass`, `iron_ingot`, `cooked_beef`, `cooked_porkchop`, `cooked_chicken`, `cooked_mutton` and `baked_potato`. It burns coal, charcoal, planks or logs from the inventory, picking the fuel that wastes the least, and checks input, fuel, room and the furnace before inserting anything. It works on Fabric, the server bot and the demo, in routines, for the planner and through MCP, with a new `--verify-smelt item:count` criterion. A cancelled or interrupted smelt reports what it took and leaves the rest in the furnace, which must be emptied by hand before smelting there again. Smelt is outside the v0.1.0 release gates. [Smelt items](docs/USAGE.md#smelt-items)

- `collect cobblestone COUNT --ensure-pickaxe` withdraws or crafts a pickaxe before mining if you have none. It also works with `run`, `agent` and MCP's `recovery.ensurePickaxe`. Use `--replace-tool` as well to replace a broken pickaxe once. [Collection recovery](docs/USAGE.md#collection-recovery)

- `mc-agent run FILE` accepts `--store-when-full` and `--replace-tool`. Each `collect` step can make up to three storage trips and replace one broken pickaxe. The routine checks `--stop-below-health` before each recovery action and reports partial progress if interrupted. [Routine controls](docs/USAGE.md#routine-controls-mcp-overview-tools-and-diagnostics)

- `mc-agent collect BLOCK COUNT --store-when-full` stores every held stack of the collected item in the nearest chest or barrel within 16 blocks when the inventory fills, then collects the rest (at most 3 trips). The result reports the amounts collected and stored and each container with its contents before the deposit, so `--verify-total` and scoped `inspect-storage` keep working. [Collection recovery](docs/USAGE.md#collection-recovery)

- `mc-agent collect cobblestone COUNT --replace-tool` replaces a broken last pickaxe once and finishes the quota: it withdraws one from storage within 16 blocks, or crafts a stone or wooden pickaxe from held items, crafting sticks and planks first.

- Both recovery flags are opt-in and combine. They also work as `mc-agent agent --store-when-full --replace-tool` for planner collects and as the MCP `recovery` argument. They chain the existing collect, deposit, withdraw and craft actions on the client, so the bridge protocol is unchanged. Failures end with the progress so far, and cancel, stop, F8, lease expiry and death end the whole sequence.

- `mc-agent craft ITEM COUNT --dry-run` previews whole batches, output, ingredient shortages, and the crafting-table requirement from the player's inventory while they keep control.

- Three more `mc-agent agent` criteria, brought forward from the roadmap's month 4: `--verify-total item:count` (held plus stored, with storage counted only after every opened container is reopened), `--verify-waypoint name[,radius]` (the final position near a saved waypoint) and `--verify-within seconds` (a time budget; once it is spent the task stops between actions with status `time_budget` and exit code 2). Four new runner scenarios check them against independent server reads on both backends.

- An opt-in JVM argument, `-Dminecraftagent.storageStepDelayTicks=<0-40>` (default 0), holds the agent's chest or barrel screen open for that many ticks before each deposit or withdrawal stack moves, so a person can close it. Unpaced, the screen closes within a frame. The `menu-storage-close` and `menu-storage-close-withdraw` takeover scenarios set it to 20 and must now pass; the runner's expected-failure status is gone.

- Release acceptance status detects evidence from mixed candidate commits or archives. Packaged Fabric and authenticated handoff sessions verify the installed jar hashes against the candidate archive with `acceptance start --mods-dir`.

- Experimental `withdraw` and `craft` actions. `withdraw ITEM [COUNT]` takes an
  item from a chest or barrel within 16 blocks and reports the container like a
  deposit. `craft ITEM COUNT` makes 1–64 of an allowlisted item (planks, sticks,
  crafting tables, torches, chests, furnaces, wooden and stone pickaxes, axes
  and shovels), using a crafting table within 16 blocks or placing a held one.
  Both are available from the CLI, routines, MCP, and the Ollama planner, with
  `--verify-withdraw` and `--verify-craft` criteria that check the final held
  increase. The planner refuses actions that would satisfy one gain criterion
  through another, such as withdrawing a collection quota. Fabric and bot
  behaviour still need live acceptance.

- Fabric parity for task-scoped storage verification and the full-inventory
  collection stop. Fabric deposit jobs now report `container` (canonical
  position, block name, and the `before` contents read from the opened screen
  before any click) on completed, failed, and cancelled jobs, and Fabric
  `inspect_storage` honours `containers`, reopening only those inventories
  (either half of a double chest selects it once; an unopened position fails
  before anything moves). The planner's `--verify-deposit` now takes the
  scoped path on Fabric too, so unrelated storage opened earlier no longer has
  to stay within 16 blocks. Fabric collection stops with `Inventory full;
  collected N of M <block>.` as soon as no main slot can take the drop, keeps
  its progress, and makes the bounded return attempt. Decision logic lives in
  Minecraft-free helpers (`InventoryRoom`, `StorageTargets`) with JUnit
  coverage, and the `inventory-full-collect` lifecycle scenario now has a
  manual Fabric check. Both changes still need live Fabric acceptance.

- Task-scoped storage verification on the server bot and demo (Fabric followed; see above). Deposits report
  the container they used and its live contents just before the transfer; with
  `--verify-deposit`, the agent counts only those containers against those
  baselines and reopens only them before accepting `done`. A container opened
  earlier elsewhere in the session no longer fails a correct task. Stale,
  blocked, merged-with-unread, or unattributed storage still fails closed.
  `inspect_storage` accepts an optional `containers` list (1–16 positions;
  `inspect-storage --container x,y,z`). Fabric honours it too; see the Fabric
  parity entry above. See [usage](docs/USAGE.md).

- Collection stops promptly when the inventory is full (server bot and demo).
  Instead of breaking blocks whose drops cannot be picked up until the 180 s
  mining deadline, collection fails with `Inventory full; collected N of M
  <block>.`, keeps its progress, and still makes the bounded return attempt.
  A new `inventory-full-collect` [lifecycle scenario](docs/LIFECYCLE-SCENARIOS.md)
  covers both backends; Fabric followed (see the Fabric parity entry above). The demo now
  respects 64-item stacks, so the `full` scenario refuses further collection.

- v0.1 acceptance tooling. `mc-agent acceptance` (`list`, `show`, `start`,
  `step`, `finish`, `sessions`, `report`, `status`) records live release-gate
  sessions with commit, worktree, build and archive provenance, and reports
  which sessions are eligible evidence. It never edits the release checklist.
  `npm run acceptance:bot` runs scripted bot recovery and storage scenarios
  against a local vanilla server with independent `data get` checks; offline
  runs on 20 November 2026 are recorded in
  [DEVELOPMENT.md](docs/DEVELOPMENT.md#validation). A shared lifecycle scenario table is
  tested against the demo driver and the bot driver on a mocked bot, and generates the Fabric manual
  checklist; see [acceptance](docs/ACCEPTANCE.md),
  [live bot acceptance](docs/LIVE-ACCEPTANCE.md), and
  [lifecycle scenarios](docs/LIFECYCLE-SCENARIOS.md).

- Offline planners in the [planner package](packages/planners/README.md): read-only
  reports on inventory, storage and surroundings, transcript, routine and
  checkpoint tools, and calculators for routes, builds, farms and resources.
  `study` compares planner results and runs worked examples. `material-plan`
  budgets 1,000 vanilla Java 1.21.1 recipes, with inventory and capacity checks.
  None of these extends the gameplay claims. See the
  [command index](docs/IMPROVEMENTS.md).

- Ten focused CLI commands, six final-state verification criteria/options, and planner/storage reliability improvements.
- Ten read-only overview/search/snapshot commands, planner dry runs, transcripts, fences, action allow-lists and tuning options, two more criteria, JSON routines, three MCP tools, demo scenarios, and an Ollama doctor check.
- Watch/wait-idle/risk/census/slots/route commands, named waypoints, offline snapshot diffs, planner health stops, invalid-output retries, sampling controls, model usage stats, prompt previews, transcript summaries, two more criteria, routine step/repeat/error/health controls, three MCP tools, a full-inventory demo scenario, `doctor --strict`, and `paths`.

- Fabric 1.21.1 control of the logged-in character through Baritone.
- Mineflayer server bot with Microsoft device authentication and explicit offline development mode.
- CLI observation, waypoints, navigation, collection, eating, guard, profile attachment, diagnostics, and cleanup.
- Authenticated localhost bridge with exclusive leases, heartbeats, bounded jobs, cancellation, and emergency stop.
- MCP stdio tools and a bounded Ollama planner using structured actions.
- Simulation, Node/Java regression tests, and CI installation artifacts.
- Independent inventory/home checks through `--verify-collect` and `--verify-home`.
- Chest and barrel deposits for Fabric, the server bot, and demo through `deposit`, MCP, and the planner, with container observations and an independent `--verify-deposit` check.
- Planner progress against explicit criteria, `--model-timeout`, and `--no-thinking` for faster local models.
- Verified installation ZIP with license, checksums, and source commit/checkout metadata.
- Usage, contributor, roadmap, protocol, troubleshooting, and release documentation.

### Fixed

- An action refused during an automatic retreat or meal no longer cancels it. The CLI and MCP used to send a cancel after any refusal, which left a badly hurt player standing still, with no new retreat for 10 s on Fabric. `guard` now waits for the retreat or meal to end.

- A model request cut off by `--verify-within` always ends the task with status `time_budget`. It sometimes failed with a timeout error instead, when the timer fired just before the clock reached the deadline.

- Both backends now count every mob that implements Minecraft's `Monster` interface as a threat. The bot missed zombie villagers, bogged, breezes, vexes, shulkers and others, and Fabric missed slimes, magma cubes, phantoms, ghasts, hoglins, shulkers and the ender dragon. On the bot, neutral members such as endermen and zombified piglins now count too, as they already did on Fabric, so one in sight within 5 blocks blocks a task start or ends a shelter watch.

- Fabric now reports the three nearest blocks of each kind, nearest first. It used to report the first three it scanned, which could skip an adjacent log for one 10 blocks away.

- Fabric shows a job's own message again after a meal, and its survival status no longer stays on "Eating" or text from an earlier session. Takeover prompts name the key you bound instead of always saying F8. A plot harvest gives each sweep for loose logs its full time.

- Inspecting storage when none was opened before now says so, on Fabric and the server bot, instead of claiming a refresh.

- The server bot no longer tries to place a crafting table or furnace against blocks that open or act when clicked, keeps the server's kick reason after the connection closes, and reports a damaged saved-homes file instead of acting as if no home was saved.

- Clearer errors: starting a second bridge says one is already running, an out-of-range `--verify-*` count names the allowed range, `waypoint add NAME X Y Z` outside a world asks for `--dimension`, and cancelling during an automatic meal or retreat gives the real reason.

- Offline planners no longer add or drop a unit, refuse an exact fit or miss a tie when decimal amounts divide evenly. This affected spacing, stock, ration, allocation, herd, distribution and other commands.

- Inventory reports accept items from mods, assuming a stack of 64. `routine warnings` flags build steps, `journal settings` shows every recorded limit, `survey block-directions` measures from the player's block, `itinerary hub` reports `totalDistance` instead of a time without a speed, `snapshot-query key-frequency` counts only field names, `compare-routines changed-fields` no longer lists identical cells or containers, and constant readings give an unknown skewness and fit.

- `npm run build:mod` works after a mod or Baritone version change without clearing `dist/mods` by hand. Live acceptance `--help` lists every scenario, its dry run shows the `criteria-total-at-waypoint` teleport, and a packaged smoke check with many log problems still reports the versions it found.

- Server-bot collection now steps into the mined block's landing spot when headroom is clear, follows a scattered drop entity if it bounced out of pickup range, and sweeps nearby matching ground drops before reporting that no blocks remain. Drop pickup used to stop adjacent to the mined block (distance 1), leaving drops behind whenever they popped away from the bot, which caused `collect-overflow` to run out of blocks short of its quota. Recovery scenarios also now sum `Item.count` across ground item entities instead of counting entities, so merged stacks are not misreported as vanished items.

- Saving a home keeps homes another session saved since this one connected. The server bot and the Fabric mod used to write back the whole map they loaded at start-up, so with two bots (or two clients) sharing a runtime directory, one session's `set_home` erased the other's saved home ([#127](https://github.com/BrendanH18/minecraft-autopilot/issues/127)). Both now re-read the file when saving and refuse to overwrite one they can't read.

- When the last pickaxe breaks during a cobblestone collection, Fabric now picks up the drop of the block that broke it before returning. It used to start the return at once and could leave that cobblestone on the ground. On Fabric, the `collect-tool-loss` scenario and the `tool-loss-collect` takeover item now require both drops held and none on the ground. ([#112](https://github.com/BrendanH18/minecraft-autopilot/issues/112))

- Fabric `home` now walks into the saved home block, and an inventory inspection walks back into the block it started in. Both used to stop as soon as the player was within 1.75 blocks, which could be half way up a step. The planner's final inspection then counted the step below as "returned", and each retried inspection started where the last stopped, so `inspect-preserves-home` ended five blocks from home ([#78](https://github.com/BrendanH18/minecraft-autopilot/issues/78)). If Baritone can't enter the home block, `home` still finishes beside it.
- Fabric: F8, or opening the pause menu or inventory, between storage stacks no longer gets lost. Each container screen the agent opened cleared the pending key press before the end of the tick, or replaced the player's menu, so the deposit or withdrawal went on. The takeover binding now acts when the key arrives, and the player's menu returns control as it opens.
- A new session at the death screen is refused with "Your character is dead. Respawn manually", not "Minecraft is paused", because Fabric's death screen also reports paused.
- Fabric's bridge now sends `"items": null` for containers it hasn't opened. It used to leave the field out, so the planner rejected Fabric state, and every storage task with an unopened chest nearby failed verification. The scripted Fabric run found this.
- Fabric job messages now match the bot's wording for deposits, withdrawals and crafting. For example, `Deposited 8 oak_log into the chest at X Y Z.` and `Placed a crafting table at X Y Z.`, with no `minecraft:` prefixes. A Fabric deposit with too few items held now fails as a job, as on the bot, instead of the request being refused.

- Core CLI commands, including `stop`, `observe`, and `mcp`, start without
  loading the offline planner catalog.

- Fabric checks for lost control before processing queued bridge requests,
  preserves existing saved homes if a write fails, and validates the crafting
  grid and recipe yield before taking output.

- Acceptance evidence validates the archived build manifest and serializes
  updates to the session file. New bot scenarios and Fabric fixtures exercise
  additional storage, crafting, and player lifecycle cases.

- Fabric defers automatic eating during storage and crafting, and waits for
  server confirmation before using a newly placed crafting table. A regression
  test keeps the Fabric and Node crafting allowlists in sync.

- The server bot moves a craft's result directly into inventory and refreshes
  the crafting window before proceeding, preventing stale cursor state from
  interrupting a batch of planks.

- Give bot collection a 15 s margin past its 60 s return budget, so a full-length return after a mining timeout reports its inventory progress instead of "Action timed out."
- End bot jobs interrupted by death, disconnect, or a world/dimension change as `cancelled` with the shared lifecycle message, matching the demo and Fabric, instead of `failed` with the driver's raw reason.
- Check Fabric action/retreat deadlines before eating and back off failed consumption, with isolated timing-policy regression tests.
- Reserve bot collection recovery time after a mining timeout while preserving immediate handoff cancellation.
- Verify gather-and-store against net inventory/storage gains, refresh container baselines and final contents, and reject stale success when storage cannot be inspected.

- Prevent delayed actions/model replies/inventory operations from resuming after handoff or cancellation.
- Recover from collection pits and unmet quotas; report unsuccessful returns as failures.
- Require cobblestone harvesting tools and recover when the last pickaxe breaks.
- Refuse dead-character bot joins instead of waiting indefinitely for spawn.
- Eat before low-health retreat and replan after interrupted collection.
- Handle focus-loss takeover, preload Baritone mining data, and scope homes to world/player/dimension.
- Detect runtime-only Java and follow the selected profile without exposing credentials.
- Reject premature model `done` replies while explicit criteria are unmet, refuse planner `set_home` over an existing home, use an 8192-token Ollama context, and explain model timeouts.
- Constrain model output with a flat schema that Ollama's llama.cpp runner enforces, and refuse repeated actions that changed nothing.
- Fail bot navigation that stops short of its goal, and hop free when the pathfinder is stuck on a block edge instead of waiting for the job timeout.
- Collect logs about 40% faster with the bot by failing fast on logs it cannot reach and walking to where drops land.
