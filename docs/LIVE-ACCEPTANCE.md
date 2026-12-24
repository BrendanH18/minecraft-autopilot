# Live bot acceptance runner

`scripts/live-bot-acceptance.js` automates [roadmap](ROADMAP.md) step 4, "Recheck bot recovery and verification live", against a local vanilla 1.21.1 server. It starts the server, builds each fixture with console commands, drives the Mineflayer bot through the repository CLI and bridge client, checks every outcome with independent server `data get` reads, and writes a JSON results file.

**Scope.** This covers the standalone **server bot** only. It does not cover the Fabric mod, a normal launcher, F8, or authenticated client → bot → client handoff; those [release](RELEASE.md) boxes stay open regardless of these results. The same scenarios can also run against the Fabric development client, or against the packaged jars in Fabric's production mode, as pre-checks; see [Fabric development client mode](#fabric-development-client-mode) and [Packaged jars](#packaged-jars).

**Results are not acceptance evidence by themselves.** A run produces machine-checked observations. They count toward a RELEASE.md box only after a person reviews the results file and `server.out`, confirms the fixtures behaved as intended, and records the commit, configuration, and outcome in [DEVELOPMENT.md](DEVELOPMENT.md#validation).

## Requirements

- Node.js 22.12+ with dependencies already installed (`sfw npm ci` was run earlier).
- A full Java 21 JDK on `PATH`, or `--java PATH`.
- The vanilla server jar that Loom caches during the mod build: `.gradle-user/caches/fabric-loom/1.21.1/minecraft-server.jar` (or `--server-jar PATH`). Build the mod once as described in the [development guide](DEVELOPMENT.md#setup-from-a-fresh-clone).
- A free local port (default 25566).

The runner never downloads anything. It refuses with a pointer to DEVELOPMENT.md when Java 21 or the jar is missing, and refuses to write `eula=true` unless you pass `--accept-eula` after reading the [Minecraft EULA](https://aka.ms/MinecraftEULA).

## Running

```sh
node scripts/live-bot-acceptance.js --dry-run --all            # print every command and check; starts nothing
node scripts/live-bot-acceptance.js --dry-run --fast
node scripts/live-bot-acceptance.js --dry-run --json --scenario craft-mixed-stone
node scripts/live-bot-acceptance.js --accept-eula --scenario collect-and-store
node scripts/live-bot-acceptance.js --accept-eula --fast
node scripts/live-bot-acceptance.js --accept-eula --all
node scripts/live-bot-acceptance.js --accept-eula --scenario stale-removal-model --model YOUR_LOCAL_MODEL [--no-thinking]
node scripts/live-bot-acceptance.js --accept-eula --scenario withdraw-craft-model --model YOUR_LOCAL_MODEL [--no-thinking]
```

Choose one of `--scenario ID` (repeatable), `--all`, `--fast`, `--recovery` or
`--takeover` (Fabric only). The fast preset
runs offline collection, storage, withdrawal, crafting, dimension-change, low-health
retreat and full-inventory scenarios. It omits the long-running scenarios (the three pit
recovery scenarios, `eat-timeout` and `eat-retreat-timeout`) and scenarios that require a
real model.
Use `--dry-run --json` to read the selected fixtures, actions, and checks as structured data.

Other options include `--port N`, `--out FILE` (default `results.json` in the run
directory), `--account NAME` (offline username, default `LiveBot`), `--java PATH`,
`--model NAME`, `--ollama URL`, `--no-thinking` and `--model-timeout SECONDS`
(each decision's limit, default 120 as for `mc-agent agent`) for model scenarios,
`--keep-server`, and for
the Fabric backend `--packaged [--archive ZIP]` ([Packaged jars](#packaged-jars)). Use
distinct ports and, if supplying `--out`, distinct output files for concurrent
runs.

Agents run it in Boat through the [Boat check script](DEVELOPMENT.md#boat-checks),
which also copies the results back:
`scripts/boat-check.sh --fetch .runtime/live-acceptance -- npm run acceptance:bot -- --accept-eula --fast`.
A `--fast` run includes the nine [collection recovery](#collection-recovery) scenarios. Adding `--experimental`
to a suite also runs its scenarios for experimental actions: the eight [smelting](#smelting) scenarios, which add
about two and a half minutes, and the eight [building](#building) scenarios. Without it a suite leaves them out, so the
[release candidate](#prechecking-a-release-candidate) suites and their reviews never depend on them. Before the combined total-and-waypoint
scenario was added, a run took about 6 minutes in Boat: the 27 before the
[richer-criteria scenarios](#totals-waypoints-and-time-budgets) took 4 min 12 s on
26 November 2026, and those four add about 1 min 40 s. A full offline `--all` run took about 13.5 minutes with 28
scenarios; the four survival scenarios add about a minute to it. The three pit scenarios each wait out the bot's 180-second
mining deadline; `eat-timeout` and `eat-retreat-timeout` take about 30 and 20
seconds on the bot and about 1 and 1.5 minutes on Fabric. See the
[observed results](DEVELOPMENT.md#validation).

## Pull request checks

The [Bot](../.github/workflows/bot-acceptance.yml) and [Fabric](../.github/workflows/fabric-acceptance.yml)
workflows run for changes to `src/`, the live runner, the server setup, npm dependencies,
shared CI setup or the respective workflow. Fabric also runs for changes anywhere in `mod/`.
Each job gets its own GitHub-hosted `ubuntu-24.04` runner, server and disposable world.

| Backend | Suite | Parallel jobs | Artifact names |
| --- | --- | ---: | --- |
| Bot | `--fast --experimental` | 2 | `bot-acceptance-fast-1` and `-2` |
| Bot | `--recovery` | 1 | `bot-acceptance-recovery` |
| Fabric development client | `--fast --experimental` | 3 | `fabric-acceptance-fast-1` through `-3` |
| Fabric development client | `--takeover --experimental` | 2 | `fabric-acceptance-takeover-1` and `-2` |
| Fabric development client | `--recovery` | 1 | `fabric-acceptance-recovery` |

The recovery jobs exercise the three pit cases, `eat-timeout` and `eat-retreat-timeout`.
The Fabric takeover jobs use Xvfb and xdotool for F8, menus, cancellation, expiry and
other interruptions. One failure leaves the other jobs running. Each job retains
`results.json`, `server.out` and any Fabric `client.out` for seven days. Reruns append
`-attempt-N` to the artifact name. A new push cancels superseded checks on that pull request.

Use `--shard N/M` to reproduce a single fast or takeover job on the same commit.
The runner selects the backend and suite first, then takes every Mth scenario
starting with N (counting from 1). Include `--experimental` to match the jobs above.
For example, inspect the second Bot job without starting a server or repeat the
first Fabric takeover job in Boat.

```sh
npm run acceptance:bot -- --fast --experimental --shard 2/2 --dry-run --json
scripts/boat-check.sh --fetch .runtime/live-acceptance -- npm run acceptance:fabric -- --accept-eula --takeover --experimental --shard 1/2
```

Weekly and manual runs keep their complete suites. To run Bot checks on demand,
select **Bot acceptance** and **Run workflow**. The default fast run produces one
`bot-acceptance` artifact. Packaged runs and full candidate reviews always use
unsharded reports.

## Prechecking a release candidate

In GitHub Actions, open [**Release candidate prechecks**](../.github/workflows/release-candidate-acceptance.yml),
choose **Run workflow**, and select the branch or tag at the candidate commit.
The workflow runs the full offline Bot suite, followed by the packaged Fabric
fast, takeover, and recovery suites at that commit. Recovery covers a mining
timeout, cancellation, and emergency stop in a pit, plus the eating and
retreat timeouts. Fabric still collects diagnostics if Bot fails. The
workflow uploads the candidate ZIP only when both prechecks pass. The final
**Review release candidate** job verifies the ZIP and all four reports together.
Open the workflow run summary for the candidate commit, the outcome of each
suite, and links to the available evidence. After a successful review, download
**Candidate bundle** there and compare the ZIP's SHA-256 with the one shown.
**Combined review** contains the full `review.json`. These links identify the
artifacts used by that review, including any reused from an earlier attempt.
An incomplete review shows which jobs ran and which artifacts are available.

To repeat the review locally, download `bot-acceptance`,
`fabric-acceptance-release-candidate`, and `fabric-candidate-release-candidate`
from that run. Pair the Fabric evidence and candidate bundle from the same
attempt. Extract the downloads under
`.runtime/release-candidate/` to keep the candidate checkout clean. Keep the
Bot run's `results.json` and `server/server.out` together. Set the suffixes below
to match the downloaded artifacts (for example, `-attempt-2`). A rerun of only
failed jobs may reuse the Bot artifact from an earlier attempt. From the
candidate checkout, run the review with the paths to those artifacts:

```sh
evidence=.runtime/release-candidate
bot_suffix=''
fabric_suffix=''
fabric_results="$evidence/fabric-acceptance-release-candidate$fabric_suffix"
npm start --silent -- acceptance review-candidate \
  --candidate-dir "$evidence/fabric-candidate-release-candidate$fabric_suffix" \
  --bot-results "$evidence/bot-acceptance$bot_suffix"/run-*/results.json \
  --fast-results "$fabric_results/fast-results.json" \
  --takeover-results "$fabric_results/takeover-results.json" \
  --recovery-results "$fabric_results/recovery-results.json"
```

The JSON report identifies the candidate commit and archive SHA-256. Bot results
must have a matching source commit and server log, and all three Fabric suites
must match the commit and archive SHA-256. The command exits unsuccessfully if
the bundle cannot be verified or any required precheck is incomplete. Record the
real-model, normal-launcher, and authenticated-handoff sessions separately using
the [release checklist](RELEASE.md).

## What a run does

1. Creates a private `.runtime/live-acceptance/run-<id>/` directory, copies the jar into its `server/` subdirectory, and writes `eula.txt` and `server.properties` (offline mode, `127.0.0.1`, fixed seed, superflat by default, spawn protection 0, peaceful, the tick watchdog off so a slow or swapping host cannot kill the server mid-run, and `sync-chunk-writes=false` so a disk with slow synchronous writes cannot stall chunk loads behind world saves). The server creates a fresh world in that directory. The [generated forest trials](#generated-forest-trials) each use their own normal world.
2. Starts `java -jar server.jar nogui` with stdin as the console and mirrors all output to `server.out`. Readiness is the `Done (…s)! For help` line; the reported version must be 1.21.1.
3. Applies world rules: peaceful, no daylight/weather cycle, no mob spawning, random tick speed 0, time 1000, clear weather.
4. For each scenario, in its own 64-block lane (beyond the bot's 48-block collection search): force-loads the lane, builds the fixture, starts a **fresh bot session** with `node src/cli.js --bridge <run-dir>/bridge.json server --host 127.0.0.1 --port N --account LiveBot --auth offline --version 1.21.1` and sets `MC_AGENT_HOME` to `<run-dir>/agent-home`. Then it resets the player, teleports it, and waits until the bridge and server agree on its position and inventory.
5. Runs the scenario, then always sends a bridge emergency stop, removes the fixture, and stops the bot process — also after a failed check, an exception, or Ctrl+C.
6. Stops the server (`stop`, then SIGTERM/SIGKILL if needed), captures the final Git state, writes the results file, and prints the paths to it and `server.out`. The report includes the log path even when `--out` puts the report elsewhere. Run directories are retained for review and accumulate on disk.

Independent verification uses only server console reads: `data get block X Y Z Items`, `data get entity NAME Inventory`, `data get entity NAME Pos`, `foodLevel` and `Health`, and, for blocks without data such as a crafting table, `execute if block X Y Z BLOCK` ("Test passed" or "Test failed"). The bot's own reports are compared against them, never trusted alone.

Ctrl+C stops the current scenario, cleans up its fixture even with `--keep-server`, skips the rest, stops the server, and writes results. The interrupt sequence has unit coverage with fake processes. A second Ctrl+C exits immediately and kills the child processes. After a normal run, `--keep-server` retains fixtures, keeps the server running with every bot session stopped, and forwards console commands until Ctrl+C or end of input.

## Player task trials

The [five chores](PLAYER-TASKS.md) have opt-in scenarios on both backends.
Use `--scenario` explicitly, or add `--experimental` to a suite. None of these
trials changes release eligibility. For a full-duration watch add
`--scenario task-guard-30m`. The short watch lasts eight seconds.

For a one-hour watch, select `--scenario task-guard-meals`. It enables the
daylight cycle on Easy with mob spawning and natural regeneration off.
The server lowers hunger at 10 seconds, 15, 30, 45 and 59½ minutes.
It must observe one bread consumed, food above 16 and full health each
time. The guard must finish under the same roof and release control.
This exercises sustained monitoring and eating in a prepared shelter.
It does not test combat or prove unattended survival.

```sh
npm run acceptance:bot -- --accept-eula --scenario task-logs --scenario task-stack \
  --scenario task-blocked --scenario task-full --scenario task-hungry --scenario task-trees \
  --scenario task-rise --scenario task-crown --scenario task-stumps \
  --scenario task-tools --scenario task-charcoal --scenario task-warm \
  --scenario task-shed --scenario task-guard
npm run acceptance:fabric -- --accept-eula --scenario task-panel --scenario task-panel-stop --scenario task-bank
npm run acceptance:fabric -- --accept-eula --scenario task-panel-saved --scenario task-panel-limits
npm run acceptance:fabric -- --accept-eula --scenario fabric-store-model \
  --scenario fabric-store-model-blocked --scenario fabric-store-model-f8 \
  --model qwen3.5:4b --no-thinking
```

Repeat the bot command with `acceptance:fabric` to use the client. Inspect the
server log alongside the report. Check the chest baseline, unchanged decoy
container, protected and unmarked logs, stock spent, inventory, position and
release. The log trials count every target block and check for leftover
oak drops. `task-trees` puts a low canopy over the nearest trunk. Its four logs
must stay intact while eight logs from two accessible trees reach the chest.
`task-crown` leaves eight isolated top logs in a canopy. It checks that
the player can gather them from below and that a leaf beside each stays intact.
`task-rise` puts eight logs on separate one-block rises. All eight must reach
the chest, with their supports intact and no loose logs left behind.
`task-stumps` starts beyond reach of eight logs flush with the ground.
Only their top faces are exposed. The grass next to each must stay intact.
In the Fabric-only `task-bank`, the upper log of each pair blocks the view
from above. Reach the lower eight from downhill and leave all eight caps intact.
`task-stack` starts without an axe and needs several minutes.
A chest full of unstackable tools must stop work before the
first log breaks. Starting hungry with bread must allow the player to eat,
gather beyond the chest's 16-block range, come back and finish.
Crafting and charcoal trials also give the character other
woods, stones and existing charcoal that should remain untouched.
`task-warm` checks a furnace with enough heat left to return one unused coal.
The shed trial checks each of 48 cells independently. The guard trial
records elapsed time and samples of health and hunger under a roof in a
controlled world. It cannot establish survival odds in a hostile world.

The panel trials enter a draft with real key presses. `task-panel` starts
the job. `task-panel-stop` suspends the helper, queues a start, presses F8
and resumes the helper. Select `task-panel-saved` explicitly to save a
six-log delivery and discard its preview. The trial checks that another
home cannot use the draft, then restores the original home and relaunches
the client and helper. Loading must leave the player in manual control with every
field intact. A fresh preview and Start must deliver six new logs, leave
four held and preserve the marked exclusions. `observations.configuredStartMs`
measures from the first connected player observation on rejoin to seeing the
task running. This includes waiting for terrain, helper startup, scripted
keys and the checks in the editor. `observations.panelStartMs` measures
just the part from F7 to running. Neither includes launcher or server
startup or human reading time.

`task-panel-limits` tries a 16-charcoal batch with a missing reserve.
Preview must refuse before taking control. Once the player has the four
logs and one coal to keep, a fresh run should stop at the one-minute
limit. The server checks the partial batch, the reserved items, the
selected chest and the untouched barrel. The furnace can keep burning
after control returns.

The separate local-model trials use the general planner, including
a blocked chest and a real reply delivered after takeover. CPU model trials
are pre-checks only. The keyboard, packaged client and account requirements
in the release checklist still apply.

## Scenarios

| ID | Fixture and action | Passes when | RELEASE.md box |
| --- | --- | --- | --- |
| `recovery-timeout` | Stone plateau with a 3×3, nine-deep oak-log shaft. Mining fatigue I; `collect oak_log 64`. | Job `failed` with "Collection timed out before reaching the requested quota"; the return attempt starts after ≈180 s and ends within 60 s (+10 s polling slack); server inventory holds more logs than before and matches the reported `Inventory: N/T` and the bridge; the reported return (or failure to return) agrees with server `Pos`. | "Force a bot mining timeout in a real pit…" (return, failure, inventory); bot half of "Run collection with partial progress and recovery from a pit…" |
| `recovery-cancel` | Same pit. When progress reports the return trip, wait 1 s, then cancel with the lease (`/v1/cancel`, as MCP cancel does). | Job `cancelled` by the agent; no job running or stopping within 5 s; three server `Pos` reads 1.5 s apart differ by ≤ 0.2 blocks; bridge and server positions agree; inventory preserved. | "…immediate cancellation during recovery" |
| `recovery-stop` | Same pit. During the return trip run `node src/cli.js --bridge … stop` from a second process. | As above, plus control returns to `manual`. | "…immediate cancellation during recovery" |
| `collect-and-store` | Chest pre-seeded with 5 cobblestone and 3 oak logs; 18 logs nearby; player holds 4 logs. Agent with criteria collect `oak_log:8`, deposit `oak_log:8`, home. | `criteria_met` with `refreshed` deposit evidence; server chest +8 logs, cobblestone untouched; net server increase across inventory and chest ≥ 8; agent counts equal server counts; server `Pos` within 2 blocks of home. | "Run collect-and-store with both criteria." |
| `stale-removal` | As above; while the agent awaits its `done` decision, `data remove block … Items` empties the chest. | Not `criteria_met`; deposit evidence `refreshed`; the agent's stored count equals the server's (no cached +8). | "Remove stored items during inference … stale contents must not produce success." |
| `blocked-lid` | As above; while the agent awaits `done`, a stone block is placed on the chest lid. Then a direct `inspect_storage`. | Not `criteria_met`; the deposit check carries "did not open"; the server shows the 8 logs really were stored; direct inspection fails. | "…and block inspection; stale contents must not produce success." |
| `inspect-preserves-home` | Home on a two-high platform with one step; empty chest 9 blocks away (out of reach, within 16). Agent: deposit 8 → home → done. | `criteria_met`; the home check is met after the final inspection walked to the chest and back; agent home distance matches server `Pos` (±0.5); chest +8. | "Verify final inspection preserves return-home criteria…" |
| `inspect-return-blocked` | Same platform; while the agent awaits `done`, the step is removed so the platform becomes a one-way drop. | Not `criteria_met`; an inspection error or unmet home is reported; agent home distance matches server `Pos`. | "…or reports failure." |
| `stale-removal-model` | Store fixture with a **real local model** (`--model`). The first model request after a completed deposit also empties the chest, concurrently with the inference. | `criteria_met` only if the refreshed server chest really holds +8; otherwise any non-success; stored counts agree with the server. Skipped without `--model`. | "Remove stored items during inference…" with an actual model |
| `restore-delivery-model` | An experimental trial with 24 oak logs, an axe and explicit permission to replace a lost delivery once. The server removes only the chest logs during inference. | Check the first eight delivered, then all eleven replaced. The server must find four still held, five uncut, five cobblestone still stored and the player home in manual control. | Supplemental only. Requires `--model`. |
| `withdraw` | Chest two blocks from the start, seeded with 20 oak logs and 5 cobblestone. `withdraw oak_log 8`. | Job completes and names the chest. The server shows eight logs moved to inventory and cobblestone preserved. The job's container baseline and bridge observations agree with server reads. | Bot withdraw and craft, exact count. |
| `withdraw-omitted` | Chest holds 84 logs in two stacks and 5 cobblestone. `withdraw oak_log`. | Job completes. The server shows all 84 logs moved to inventory and cobblestone preserved. | Bot withdraw and craft, omitted count. |
| `withdraw-no-candidate` | Seeded chest outside 16 blocks. The bot sees a nearby oak-log marker in the chest's chunk before `withdraw oak_log 8`. | Job fails without a candidate. The server shows the player's position, inventory, and chest contents stayed the same. | Bot withdraw and craft, no candidate. |
| `withdraw-short-stock` | Chest holds 20 logs. `withdraw oak_log 24`. | Job fails and reports 20 of 24 transferred. The server shows all 20 logs moved to inventory and cobblestone preserved. | Bot withdraw and craft, short container. |
| `withdraw-full-inventory` | Player holds 60 logs and 35 full stacks of cobblestone. `withdraw oak_log 8`. | Job fails and reports 4 of 8 transferred. The server shows 16 logs in the chest, 64 held, and cobblestone preserved. | Bot withdraw and craft, full inventory. |
| `craft-bootstrap` | Open ground, no crafting table; player holds 3 oak logs and 3 cobblestone. `craft oak_planks 12` → `crafting_table 1` → `stick 4` → `stone_pickaxe 1` → `wooden_pickaxe 1`. | Every craft `completed` and reports its amount; server inventory holds 1 stone pickaxe, 1 wooden pickaxe, and 3 planks with no logs, cobblestone, sticks, or crafting table left; `execute if block` finds no table on the eight blocks beside the start before, and exactly one after, at the block the `stone_pickaxe` job reported placing; the `wooden_pickaxe` job reuses it; bridge inventory agrees with the server. | Bot withdraw and craft, inventory-grid and table recipes and held-table placement. |
| `craft-missing-ingredients` | Player holds 2 oak logs. `craft oak_planks 12` needs 3. | Job fails with `Missing ingredients`; the server still shows both logs and no planks. | Bot withdraw and craft, missing ingredients. |
| `craft-full-inventory` | Player holds 2 oak logs and 35 full cobblestone stacks. `craft oak_planks 4` would consume one log, leaving every slot occupied. | Job fails with `Inventory full`; the server still shows all the starting items and no planks. | Bot withdraw and craft, full inventory. |
| `withdraw-craft-model` | Player holds two sticks near a crafting table and a chest with 5 cobblestone and 20 oak logs. A local model (`--model`) withdraws 4 cobblestone and crafts one stone pickaxe. | Agent reports `criteria_met` for both `--verify-withdraw cobblestone:1` and `--verify-craft stone_pickaxe:1`. The server shows a pickaxe and one cobblestone in inventory and one cobblestone and 20 oak logs in the chest. A separate bridge observation shows manual control. Skipped without `--model`. | Bot withdraw and craft, real-model workflow. |
| `deposit-barrel-exact` | Player holds 12 logs. `deposit oak_log 8` into a barrel holding logs and cobblestone. | The barrel gains exactly 8 logs, retains all cobblestone, and the player keeps 4 logs. | Bot storage verification, barrel. |
| `deposit-full-chest` | Every chest slot holds a full cobblestone stack. `deposit oak_log 8`. | Job reports a full chest and zero moved. Inventory and chest contents stay the same. | Bot storage verification, full chest. |
| `deposit-double-chest-omitted` | Each half of a double chest has one free slot. `deposit oak_log` with 80 held. | Both halves gain logs. Their combined gain is 80 and all cobblestone remains. | Bot storage verification, both chest halves and omitted count. |
| `deposit-over-held` | Player holds 4 logs. `deposit oak_log 8`. | Job reports that the player holds too few logs. Chest and inventory stay the same. | Bot storage verification, insufficient items. |
| `withdraw-barrel-exact` | Barrel holds 20 logs and 5 cobblestone. `withdraw oak_log 8`. | Job names the barrel and its correct baseline. The server shows exactly 8 logs moved. | Bot withdraw and craft, barrel. |
| `withdraw-no-matching-stock` | Chest holds cobblestone only. `withdraw oak_log 8`. | Job reports zero logs moved. Chest retains all cobblestone and inventory stays empty. | Bot withdraw and craft, missing item. |
| `craft-rounds-up` | Player holds 3 oak logs. `craft oak_planks 5`. | Job reports eight planks from two whole crafts. One log remains. | Bot withdraw and craft, whole crafts. |
| `craft-mixed-planks` | Player holds one oak and one birch plank. `craft stick 4`. | Server inventory holds four sticks and both planks were consumed. | Bot withdraw and craft, mixed inventory-grid inputs. |
| `craft-mixed-stone` | Player holds one each of cobblestone, blackstone, and cobbled deepslate plus two sticks. `craft stone_pickaxe 1` beside a table. | Server inventory holds one pickaxe and the existing table remains. | Bot withdraw and craft, mixed table inputs. |
| `craft-reuses-consumed-slot` | Player holds one log and 35 full cobblestone stacks. `craft oak_planks 4`. | The planks occupy the slot freed by the log. All cobblestone remains. | Bot withdraw and craft, full inventory with room after consumption. |
| `craft-no-table` | Player has the inputs for a stone pickaxe with no crafting table held or nearby. | Job reports that a table is required. The server confirms the inputs remain. | Bot withdraw and craft, missing table. |
| `cobblestone-hostiles-dimension` | The bot starts with an iron pickaxe near eight cobblestone blocks and two enclosed husks. The server teleports the bot to a Nether landing pad during navigation. | Server inventory confirms at least four cobblestone. The bridge includes the husk within 16 blocks. Navigation is cancelled on the dimension change and control returns to manual. Server position reads confirm the bot stays on the landing pad. | Bot half of the cobblestone, hostile observations, and dimension-change gate. |
| `eat-timeout` | Easy difficulty, natural regeneration off; the player holds eight bread that take 30 s to eat (`food={…,eat_seconds:30}`). Food is lowered to 12 or less with the hunger effect before control is taken. `eat`, then `wait 20`, recording each automatic eating attempt until the second one starts. Long-running: not in `--fast`. | `eat` fails with "Eating timed out." after the backend's consumption timeout (Fabric 5 s, bot 2.5 s); each automatic attempt ends "Could not eat." after that timeout and starts 10 s after the previous failure; on Fabric the wait still finishes, on the bot it fails with the interrupted attempt; the server shows 8 bread and food never rises. | Pre-check for the Fabric eating gate (eating timeout and backoff). |
| `low-health-retreat` | Easy difficulty, natural regeneration off, full health and food. `set_home`, `goto` 16 blocks east, `wait 60`, then `damage <player> 13` while it runs. | Server `Health` ≤ 8 and never regenerates; the wait job reports "Low health: retreating home" and fails with "Action interrupted for survival" within 60 s; server `Pos` within 2 blocks of home; mode stays `agent`. | Pre-check for the Fabric eating gate (retreat). |
| `eat-retreat-timeout` | As `eat-timeout`, plus `set_home`, `goto` 24 blocks east, and a bedrock shell around home (`fill … minecraft:bedrock hollow`). `wait 120`; `damage` while it runs; once the retreat starts, food is lowered to 12 or less. Long-running: not in `--fast`. | Fabric: automatic eating attempts keep failing during the retreat, and the job fails with "Survival retreat timed out." 60 s (± 2 s) after the retreat started. Bot: its retreat runs without the eating reflex and fails with "Action interrupted for survival" within 60 s; the reported failure's distance agrees with server `Pos`. Both: server `Pos` outside the shell, the shell intact, 8 bread and food not raised. | Pre-check for the Fabric eating gate (retreat deadline while eating fails). |
| `collect-full-inventory` | An iron axe, 34 full cobblestone stacks and 58 oak logs fill every main slot, leaving room for six logs; an 18-log patch five blocks west. `collect oak_log 8`, then `wait 1` with the same bridge client. | The job fails on its own with "Inventory full; collected 6 of 8 oak_log. Inventory: 64/66." long before the 180 s mining deadline; the reported return agrees with server `Pos`; the server shows exactly 64 logs, the axe and every cobblestone; the bridge agrees; mode stays `agent` and the same lease runs `wait 1`. | Both backends of the [`inventory-full-collect`](LIFECYCLE-SCENARIOS.md) row. |
| `collect-tool-loss` | Five cobblestone blocks in a row seven blocks west, out of reach from the start; the player holds only a wooden pickaxe with two uses left (`minecraft:wooden_pickaxe[minecraft:damage=57]`). `collect cobblestone 5`, then `wait 1` with the same bridge client. | The pickaxe breaks on the second block, which still drops. The job fails on its own with "Collection stopped because no pickaxe remains. Inventory: N/5." long before the 180 s mining deadline; the reported return agrees with server `Pos`; the server shows no pickaxe, the reported cobblestone count, and 3 of the 5 row blocks; on Fabric it holds both drops and none is left on the ground, and on the bot held plus dropped is 2; the bridge agrees; inventory, row and `Pos` are unchanged 5 s later; mode stays `agent` and the same lease runs `wait 1`. | Both backends of the [`tool-loss-collect`](LIFECYCLE-SCENARIOS.md) row. |
| `stuck-water` | A 1×1 water well three blocks deep in a 3×3 stone plug; the player starts submerged at its bottom. `goto` eight blocks east. | The goto completes within 60 s; server `Pos` is within 2 blocks of the target, on the ground; the bridge agrees. Any escape ("Stuck at X Y Z; trying to get free.") is recorded. | None: month 4 [terrain recovery](#terrain-recovery), supplemental. |
| `stuck-enclosure` | A bedrock box with a 1×1×2 interior around the player. `goto` eight blocks east. | The job reports one escape, then fails with "Stuck at X Y Z." naming the block of the server-read `Pos`, within the 10 s stall and 5 s escape budgets (+10 s); the player is still in the intact box and hasn't moved 1.5 s later; the bridge agrees and mode stays `agent`. | None: month 4 [terrain recovery](#terrain-recovery), supplemental. |
| `stuck-pit` | The same 3×3 stone plug as `stuck-water` with an open 1×1 shaft three blocks deep; the player starts on its floor. `goto` eight blocks east. | The job reports one escape, then fails with "Stuck at X Y Z." naming the column of the server-read `Pos` and its floor block, or the block above it when the last jump is still in the air; within the 10 s stall and 5 s escape budgets (+10 s). Once landed, the player is on the pit floor and hasn't moved 1.5 s later; the stone wall it faced is intact; the bridge agrees and mode stays `agent`. | None: month 4 [terrain recovery](#terrain-recovery), supplemental. |

### Eating, retreat, full inventory and tool loss

`eat-timeout`, `low-health-retreat`, `eat-retreat-timeout` and
`collect-full-inventory` pre-check the Fabric `fabric-eating-recovery` gate and
the `inventory-full-collect` checklist row, and run on both backends. They reuse
the [Fabric fixtures](#fabric-fixtures) of the same names: the same slow bread
(`eat_seconds:30`), and the same bedrock shell around home. Each runs in easy
difficulty with natural regeneration off (peaceful refills food and heals), and
its cleanup restores peaceful, regeneration, full health and full food.
Independent `foodLevel`, `Health`, `Inventory` and `Pos` reads back every
check; the bridge's `survival` status is polled every 100 ms to time each
eating attempt and the retreat.

`collect-tool-loss` checks the `tool-loss-collect` checklist row on both
backends the same way. A wooden pickaxe lasts 59 uses, so at damage 57 it
breaks on the second block it mines and that block still drops; a third block
mined fails the scenario. A new item can't be picked up for 10 ticks, so
Fabric stops mining and walks to matching drops near the player for up to
1.5 s before it returns
([#112](https://github.com/BrendanH18/minecraft-autopilot/issues/112)); on
Fabric the scenario requires both drops held and none left on the ground. The
bot gives up on a drop after a short wait and can leave the last one beside the
row, so on the bot it requires held plus dropped to be 2. On both, the reported
count must match the server. The row is out of reach from the start, so the bounded
return is a real trip and the message ends "Returned to the starting point."
(or "Could not return to the starting point." when server `Pos` agrees).

The backends legitimately differ, and each scenario checks each backend's own
behaviour:

- **Consumption timeout.** Fabric gives up eating after 5 s, the bot after
  2.5 s (Mineflayer's consume timeout). Both report "Eating timed out." for
  `eat` and "Could not eat." for automatic eating, and both then back off
  automatic eating for 10 s. Fabric pauses a running job to eat and resumes it;
  the bot interrupts the job to eat, so its `wait` fails with the failed attempt.
- **Eating during a retreat.** Fabric's tick keeps trying to eat during a
  retreat, and checks the 60 s retreat deadline first. The bot's action guard
  stops when its retreat starts, so it doesn't eat until the job has ended, and
  its pathfinder gives up on the walled-in home before the budget runs out,
  reporting how far away it stopped.

Neither result is evidence for the gate: Fabric runs use the development
client, and `acceptance review-bot` lists the bot runs as supplemental. The
interruption half of the gate (F8 and stop while eating or retreating) is in the
[takeover scenarios](#takeover-scenarios).

### Terrain recovery

`stuck-water`, `stuck-pit` and `stuck-enclosure` check the roadmap's month 4
terrain recovery ([getting unstuck](USAGE.md#getting-unstuck)) on both backends,
with independent `Pos` reads. All three are in `--fast`. They aren't a v0.1 gate, and
`acceptance review-bot` lists them as supplemental. The stall and escape
budgets come from [`src/stuck-watch.js`](../src/stuck-watch.js), which the
Fabric mod mirrors in `StuckWatch.java`.

In the well, neither pathfinder plans a way out from the bottom, so each gives
up at once. Before the walk has made progress, that is the trigger for the one
escape: the player faces the target, holds jump and swims forward until it
climbs out over the rim, and the walk then completes. In the box the escape
can't help, so the job fails with the shared message at the player's block.
The pit is the same: a `goto` may not break or place blocks, and a jump can't
climb three blocks, so the escape runs out and the job fails, with the walls
intact. The pit is open above, so the failure can come mid-jump, and the message
then names the block above the floor. The scenario accepts either block and
compares positions once the player has landed.
The [takeover scenario](#takeover-scenarios) `f8-goto-stuck` presses F8 during
that escape and checks that the player stops at once.

A stall (the pathfinder keeps trying, but the player doesn't move 2 blocks in
10 s) gets the same escape. No fixture forces one reliably, so unit tests cover
it on both backends (`test/stuck-watch.test.js`, `test/mineflayer-driver.test.js`
and `StuckWatchTest`).

On 8 December 2026 both scenarios passed in Boat on the bot, the Fabric
development client and the packaged jars, and so did `f8-goto-stuck`. In the
well, the bot's escape freed it in about 1 s and the goto finished in 4 s; on
Fabric, Baritone gave up after its 3 s grace and the goto finished in 6 s. The
box failed with the shared message after 6.3 s on the bot and 8.4 s on Fabric.
The same day `--fast` passed on both backends (35 bot, 36 Fabric scenarios),
with no escape outside the two new scenarios, as did the three `recovery-*`
pits and the Fabric collection-return takeover items. The first Fabric
`recovery-timeout` run found a false positive. Baritone digging out under mining
fatigue stood still for over 10 s while `isBreakingBlock()` read false, so the
return was cut short as stuck. Fabric now also counts a swinging hand as
working, and the pit return again gets back to the start.

On 10 December 2026 `stuck-pit` passed in Boat on the bot and the Fabric
development client, with `stuck-water` and `stuck-enclosure` passing again
alongside it. Both backends gave up at once and failed after the one escape:
in 6.1 s on the bot, naming the floor block, and in 8.5 s on Fabric, naming the
block above it mid-jump.

### Totals, waypoints and time budgets

These scenarios check the roadmap's month 4 [richer criteria](USAGE.md#totals-waypoints-and-time-budgets)
(`--verify-total`, `--verify-waypoint` and `--verify-within`) with the scripted planner below and
independent server reads. They run on both backends, aren't a v0.1 gate, and `acceptance review-bot`
lists them as supplemental. On 27 November the original four passed in Boat on both backends: in 1 min 40 s on the
bot and 2 min 53 s on the Fabric development client.

| Scenario | Setup and actions | Pass |
| --- | --- | --- |
| `criteria-total` | The collect-and-store chest (3 oak logs, 5 cobblestone), 4 held logs and the 18-log patch. Total `oak_log:15`: deposit 4 → collect 8 → done. | `criteria_met` with refreshed evidence; the agent's held and stored counts equal the server's `Inventory` and chest `Items`; the two add up to at least 15; cobblestone untouched. |
| `criteria-total-stale` | The same, with `data remove block … Items` while the agent awaits `done`. | Not `criteria_met`; refreshed evidence; the agent's stored count equals the emptied server chest. |
| `criteria-waypoint` | A waypoint four blocks out, radius 2, and a 300 s budget: goto it → done. | `criteria_met`; server `Pos` within 2 blocks, the agent's distance within 0.5 of it; the budget is met and the reported time is no longer than the runner's. |
| `criteria-total-at-waypoint` | Deposit 4 logs, then teleport to a waypoint outside chest reach during inference before `done`. | The refreshed chest proves the total and the server reports the player within one block of the waypoint after inspection. |
| `criteria-time-budget` | A 5 s budget: wait 10 → collect 8. | `time_budget` after one action; `collect` never dispatched; the server log count unchanged; reported time at least 5 s; mode `manual`. |

### Collection recovery

These scenarios check the opt-in [collection recovery](USAGE.md#collection-recovery)
(`collect --store-when-full`, `--ensure-pickaxe` and `--replace-tool`). Each
runs `src/collect-recovery.js` on its own bridge client, as the CLI, routines, MCP server and planner do, then
checks the outcome against independent server reads: `Inventory`, the chest's `Items`, the target
blocks still standing, item entities on the ground and `Pos`. Every one also checks that the bridge
inventory agrees with the server and that the same lease then runs `wait 1`. They run on both
backends and in `--fast`, aren't a v0.1 gate, and `acceptance review-bot` lists them as
supplemental. Their code is in `scripts/live-acceptance/recovery-scenarios.js`.

| Scenario | Setup and actions | Pass |
| --- | --- | --- |
| `collect-overflow` | The `collect-full-inventory` inventory (an iron axe, 34 cobblestone stacks and 58 logs: room for six) and log patch, plus an empty chest three blocks east. `collect oak_log 16` with store-when-full, then `inspect_storage` scoped to the reported container. | collect fails "Inventory full; collected 6 of 16 oak_log.", the 64 held logs go to the chest, and a second collect finishes; the report names the chest with empty `before` contents; the server chest holds exactly 64 logs and the inventory the remainder; every mined log is held, stored or on the ground; the scoped inspection agrees with the server chest. |
| `collect-overflow-no-storage` | The same without a chest. | The deposit fails "No chest or barrel within 16 blocks. Move near storage first." and the command fails with "Progress: collected 6 of 16 oak_log; stored 0 oak_log in 1 trip (no container)."; the server holds 64 logs. |
| `collect-overflow-storage-full` | The same with the chest full of cobblestone. | The deposit fails "The chest at X Y Z is full; deposited 0 of 64 oak_log." and the command keeps the progress; the chest is unchanged and the server holds 64 logs. |
| `tool-loss-withdraw` | Eight cobblestone blocks in a row seven blocks west; a wooden pickaxe with two uses left; an unopened chest three blocks east holding a stone pickaxe and five logs. `collect cobblestone 5` with replace-tool. | The pickaxe breaks after two blocks; asking the unopened chest for a wooden pickaxe opens it, then its stone pickaxe is withdrawn. Bot: the command finishes; the server holds the reported 5 or more cobblestone and a used stone pickaxe, the chest keeps its five logs, and no drop vanished. Fabric: see below. |
| `tool-loss-craft` | The row and worn pickaxe, two oak logs held, and a crafting table three blocks east. | Two cobblestone are too few for a stone pickaxe, so it crafts `oak_planks 8`, `stick 2` and `wooden_pickaxe 1`, then finishes; the server holds the reported cobblestone, a used wooden pickaxe, three planks and two sticks. |
| `tool-loss-no-replacement` | The row and worn pickaxe only. | The command fails with the no-pickaxe message, "No replacement pickaxe: no chest or barrel is within 16 blocks, and none can be crafted: ..." and the progress; exactly two blocks were mined; the server holds no pickaxe and the reported cobblestone; nothing changes 5 s later. |
| `tool-loss-return-blocked` | The player drops from a three-block-high bedrock platform to mine the row with a worn pickaxe. A stocked chest is within 16 blocks. | When the pickaxe breaks, the player cannot return. The command fails with the observed count and starts no further actions. The server confirms two blocks mined, the player below the platform and the chest unchanged. |
| `ensure-pickaxe-withdraw` | Start with no pickaxe and a chest holding a stone pickaxe and five logs. Run `collect cobblestone 5 --ensure-pickaxe`. | The agent withdraws the pickaxe before mining. The server confirms the used tool, the reported quota and five logs left in the chest. |
| `ensure-pickaxe-craft` | Start with two logs and a nearby crafting table. Run the same command. | The agent crafts planks, sticks and a wooden pickaxe before mining. The server confirms the used tool, the reported quota, three planks and two sticks. |

On 7 December 2026 the first six passed in Boat on both backends, with `collect-full-inventory` and
`collect-tool-loss` passing alongside them. The recovered commands took 10 to 39 s on the bot and
8 to 21 s on the Fabric development client.

The first Fabric run of `tool-loss-withdraw` found a Fabric limitation: a withdrawal fills main
inventory slots (9–35) first, and Fabric collection mined only with a pickaxe in the hotbar (slots
0–8), so the resumed collect broke the six remaining blocks by hand and lost every drop. A plain
`collect cobblestone` with the only pickaxe outside the hotbar had the same problem. The mod now
moves a pickaxe from the main inventory into the hotbar before mining cobblestone and whenever the
hotbar pickaxe breaks, so the scenario expects the same completed recovery on both backends. With that change, `tool-loss-withdraw` and the other recovery, tool-loss and stuck scenarios passed again
on the Fabric development client in Boat on 7 December 2026.

### Smelting

These scenarios check the experimental [`smelt` action](protocol.md): exact counts, logs as both
input and fuel, a held furnace placed first, the refusals, a furnace already in use, and cancel or
emergency stop mid-smelt. Each runs one `smelt` on its own bridge client and checks the job against
independent server reads: the player's `Inventory` and `Pos`, the furnace block
(`execute if block … minecraft:furnace`) and the furnace block entity's `Items` (slot 0 input, 1
fuel, 2 output). Every one also checks that the bridge inventory agrees with the server. The furnace
stands two blocks east of the start, within reach, and the runner waits until the bridge lists it
among nearby `blocks`. They run on both backends, by name or with `--fast --experimental` (a suite
without `--experimental` leaves them out), aren't a v0.1 gate, and `acceptance review-bot` lists them
as supplemental. Their code is in
`scripts/live-acceptance/smelt-scenarios.js`. A furnace takes 10 s an item, so the counts are small.

| Scenario | Setup and actions | Pass |
| --- | --- | --- |
| `smelt-exact` | An empty furnace; 3 cobblestone and 2 oak planks held. `smelt stone 3`. | The job completes with "Smelted 3 stone in the furnace at X Y Z." after reporting "Smelted 1 of 3 stone." and "Smelted 2 of 3 stone."; the server inventory holds exactly 3 stone; the furnace still stands with empty `Items`. |
| `smelt-charcoal-logs` | An empty furnace; 7 oak logs held. `smelt charcoal 4` (4 logs as input, 3 as fuel). | The job completes with "Smelted 4 charcoal in the furnace at X Y Z."; the server inventory holds exactly 4 charcoal and no logs; the furnace is empty. |
| `smelt-place-furnace` | No furnace within 16 blocks; a furnace, 1 cobblestone and 1 oak plank held. `smelt stone 1`. | The job completes with "Placed a furnace at X Y Z. Smelted 1 stone in the furnace at X Y Z."; none of the eight blocks beside the start was a furnace before, and exactly one is afterwards, at the reported position, with empty `Items`; the server inventory holds 1 stone and nothing else; the bridge lists the furnace among `blocks`. |
| `smelt-missing-fuel` | An empty furnace; 3 cobblestone held. `smelt stone 3`. | The job fails with "Missing fuel for 3 stone: need 1 coal or charcoal, or 2 planks or logs of one type beyond the input."; the inventory, the furnace and `Pos` (within 0.1 block) are unchanged. |
| `smelt-no-furnace` | No furnace within 16 blocks and none held; 3 cobblestone and 2 oak planks held. `smelt stone 3`. | The job fails with "Smelting stone needs a furnace; none is within 16 blocks and none is held."; the inventory and `Pos` are unchanged and no furnace stands beside the start. |
| `smelt-furnace-in-use` | A furnace whose output slot holds 64 iron ingots; 3 cobblestone and 2 oak planks held. `smelt stone 3`. | The job fails with "The furnace at X Y Z is in use (64 iron_ingot). Empty it first."; the furnace holds only the 64 ingots and the inventory is unchanged. |
| `smelt-cancel` | As `smelt-exact`. When the job reports "Smelted 1 of 3 stone.", the runner sends `/v1/cancel`. | The job is `cancelled` with "Cancelled by agent. Smelted 1 of 3 stone. The furnace at X Y Z still holds the other 2, smelted or not, and any unburned fuel." and the bridge settles within 5 s; the server inventory holds one stone and no cobblestone or planks; the inventory plus the furnace's cobblestone and stone account for all three items. The runner then reads the furnace until its next stone appears and once more 2 s later: that stone stays in the furnace, the inventory is unchanged and the job does not restart. |
| `smelt-stop` | The same, with `mc-agent stop` from a second process instead. | As `smelt-cancel` with "Emergency stop requested." as the reason, and mode `manual`. |

On 12 December 2026 all eight passed in Boat on the bot, in 2 min 37 s. Each output reached the
inventory 10 s after the one before, and both interrupted jobs settled within 0.4 s of the request;
the furnace then held 2 cobblestone and 1 plank, and 10 s later 1 cobblestone and 1 stone. They
have not yet run on the Fabric development client.

### Building

These scenarios check the experimental [`build` action](protocol.md): a floor, a wall that needs
its bottom layer first, a bridge out from a pillar, the three refusals before moving, and cancel or
emergency stop mid-build. Each runs one `build` of cobblestone, sent as absolute cells, on its own
bridge client. The runner reads every cell from the server on its own with `execute if block X Y Z
minecraft:cobblestone` (then `minecraft:air` and `minecraft:stone`), and checks the job's message
and its `placed` cells against those reads, the player's `Inventory` and `Pos`, and that the bridge
inventory agrees with the server. The player starts at the lane origin with only the cobblestone
for the build. They run on both backends, by name or with `--fast --experimental` (a suite without
`--experimental` leaves them out), aren't a v0.1 gate, and `acceptance review-bot` lists them as
supplemental. Their code is in `scripts/live-acceptance/build-scenarios.js`.

| Scenario | Setup and actions | Pass |
| --- | --- | --- |
| `build-floor` | 12 cobblestone held. Build a 3x3 floor on the ground, two blocks east of the start. | The job completes with "Placed 9 cobblestone."; the server shows cobblestone in all nine cells; the job's `placed` cells are those nine, each once; the server inventory holds the other 3 cobblestone. |
| `build-wall` | 8 cobblestone held. Build a wall four wide and two high, two blocks south; the cells list the top layer first. | The job completes with "Placed 8 cobblestone."; every cell holds cobblestone; in `placed`, each block rests on the ground or touches one placed before it, so every top block follows the one below it; no cobblestone is left. |
| `build-bridge` | A two-high stone pillar two blocks south-east; 3 cobblestone held. Build three cells at head height running east from the pillar, with nothing below them. | The job completes with "Placed 3 cobblestone."; every cell holds cobblestone; in `placed`, each block touches the pillar or one placed before it; both pillar blocks still stand. |
| `build-occupied` | A 3x3 floor whose middle cell holds stone; 9 cobblestone held. | The job fails with "The cell at X Y Z holds stone; a build fills only empty cells." and lists no `placed` cells; every cell holds what it held before; the inventory and `Pos` (within 0.1 block) are unchanged. |
| `build-missing-blocks` | A 3x3 floor; 5 cobblestone held. | The job fails with "Building needs 9 cobblestone; 5 held."; as for `build-occupied`, nothing changes. |
| `build-unsupported` | One cell on the ground and one floating three blocks above it; 2 cobblestone held. | The job fails with "Nothing to place the block at X Y Z against." naming the floating cell; the cell on the ground is still air, so nothing was placed before the refusal. |
| `build-cancel` | A row of 12 cells on the ground, two blocks south; 12 cobblestone held. When the job first reports "Placed K of 12 cobblestone.", the runner sends `/v1/cancel`. | The job is `cancelled` and the bridge settles within 5 s. With K the cobblestone the server shows: the first K cells of the row hold it and every other cell is air, the message is "Cancelled by agent. Placed K of 12 cobblestone. 12-K cells left: …", `placed` lists those K cells in order, and the inventory lost K. 3 s later nothing more was placed or broken and the job hasn't changed. |
| `build-stop` | The same, with `mc-agent stop` from a second process instead. | As `build-cancel` with "Emergency stop requested." as the reason, and mode `manual`. |

On 12 December 2026 all eight passed in Boat on the bot, in 71 s together. The floor took 3.9 s
from request to completion. Both interrupted builds stopped at 4 of 12 blocks and settled 0.9 and
1.3 s after the request, which includes waiting for the server to confirm a block already clicked.
They have not yet run on the Fabric development client.

### Collect-and-store without a model

The `agent` command always needs an Ollama model; there is no deterministic CLI routine that applies `--verify-collect`/`--verify-deposit`/`--verify-home`. The storage scenarios therefore call the same exported `runAgent` the CLI uses, in process, against the bot's bridge, with a **scripted planner** supplied as its model transport. No model or network is involved; the decisions are fixed (for example collect 8 → deposit 8 → home → done), while the criteria checks, each deposit's reported container baseline, the task-scoped final `inspect_storage`, the `done` rejections, and the bridge actions are the production code paths. The "during inference" changes happen while the agent is awaiting that scripted decision, which is the same window a model's inference occupies. The real-model variant is `stale-removal-model`; it is never simulated.

### Real-model pre-checks on Boat

`stale-removal-model` and `withdraw-craft-model` need a real model, and the
evidence for their gates comes from the owner's model on the Mac. Agents
pre-check them in Boat with a small model on the sandbox's CPU (owner decision,
26 November 2026), to find prompt, parsing and tool-call bugs before that
session:

```sh
scripts/boat-check.sh --fetch .runtime/live-acceptance -- npm run acceptance:bot -- --accept-eula \
  --scenario stale-removal-model --scenario withdraw-craft-model --model qwen3.5:4b --no-thinking
```

The [Boat check script](DEVELOPMENT.md#boat-checks) installs a pinned Ollama,
pulls the model and serves it at the default URL. It takes about 8 minutes on
the default 4 vCPU sandbox, plus the model download the first time. Each
decision takes 13 to 70 s, so leave `--no-thinking` on: with thinking, the
first decision overran the 120-second `--model-timeout`. Because the check
exports `MCA_BOAT_CHECK=1`, the results carry `modelPrecheck`, every
real-model `release` entry starts with `pre-check only (small model on a Boat
CPU)`, and `acceptance review-bot` rejects the file. Run offline scenarios in
a separate run if you want them reviewed.

`qwen3.5:4b` is the smallest model that passed both. `qwen3:1.7b` and
`qwen3:4b` follow the action format but don't plan the task: they answer
`done` with the goal as the reason, or repeat `collect` past the quota. A
failure with one of them says little about the code.

### Generated forest trials

Run one of `delivery-forest-20261219-model`, `delivery-forest-20261220-model`,
`delivery-forest-20261222-model` or `delivery-forest-20261223-model` by
itself. Each needs a fresh normal world with the indicated seed. They are
excluded from shared-world suites, including `--all --experimental`.
Preview a site without launching the game.

```sh
npm run acceptance:bot -- --dry-run --scenario delivery-forest-20261220-model
```

For a live run, supply `--accept-eula`, `--model NAME` and
`--no-thinking` in place of `--dry-run`. Both clients use a preselected
home and plot. The fixture places a chest and a decoy barrel in empty
space, clearing only short grass at those two positions. The server
checks for the protected log and a log above the plot, then records the
editable oak coordinates before starting the agent. The same seed can
produce different trees. Record a failed survey as a setup failure. The
model never took control in that case.

After a delivery the server must see exactly eight of those coordinates
changed to air, no loose oak drops, both checked logs intact, the original
inventory and eight additional logs in the chest. The player must be
back home in manual control. The [trial report](RUNPOD-TRIALS.md) includes
the setup failures and the gameplay results.

### GPU pre-checks with RunPod

The two storage tests answer different questions. The original safety test
starts with three logs in storage. After eight more arrive, removing all eleven
leaves ten uncut logs in its 18-log patch. It checks that stale data can never
justify success. Use `restore-delivery-model` to test recovery. Its larger patch
can supply all nineteen cuts. The replacement goal explicitly permits a
second trip. A [restricted delivery](USAGE.md#restrict-a-models-oak-delivery)
permits just the 8-log and conditional 11-log batches. Check the five
remaining blocks, four held logs, eleven stored logs, five untouched
cobblestone and manual control at home.

Use `delivery-trees-model`, `delivery-rise-model` and
`delivery-stumps-model` to run the public model CLI against the same
low canopy, raised logs and ground-level stumps as the player tasks.
These trials check the approved cuts, drops, protected blocks,
starting stock, storage, decoy barrel and control after the run.
Each takes an explicit `--scenario` and `--model` on either backend.

Compare `withdraw-craft-model` with `limited-craft-model`. Both ask for
the same pickaxe, check the same server counts and verify that control
returned. Only the supplemental trial passes `--withdraw-limit 4` and
`--allow-actions withdraw,craft`. It cannot stand in for the original
real-model check.

For an approved GPU experiment, run Ollama on a temporary RunPod GPU with
only SSH exposed. Set a provider stop time when creating the Pod. Keep the
operator key on the control machine. Bind Ollama to `127.0.0.1:11434` on
the Pod and use SSH local forwarding to a dedicated `127.0.0.1:21434` on
the control machine. Confirm the model name, digest and GPU use with
`ollama ps` and `/api/ps` on the Pod. Use only offline fixtures. The model
receives the task, test player observations and action history.

```sh
scripts/boat-check.sh --runpod --fetch .runtime/live-acceptance -- \
  npm run acceptance:bot -- --accept-eula --scenario stale-removal-model \
  --scenario restore-delivery-model --scenario withdraw-craft-model \
  --model qwen3.5:4b --no-thinking
```

The wrapper forwards port 21434 to loopback inside the credential-free Boat
sandbox for that check. It skips the CPU model setup and refuses a missing
tunnel. The operator provides the Pod and SSH tunnel and must close them
afterwards. Save the reports, terminate the Pod and verify the bill.
The runner records `modelPrecheck.host` as `runpod`. The review tool rejects
the whole file, including any offline scenarios. Run the normal Mac
acceptance sessions separately.

## Results file

```text
schema, startedAt, finishedAt
review: { reviewed: false, note }          # a person sets this when they accept the run
scope                                      # bot only; not Fabric or authenticated handoff
environment: { commit, dirty, node, java, platform, javaPreflight, sourceAtFinish: { commit, dirty } }
minecraft: { expectedVersion, serverVersion, jar, jarSha256, serverLog, serverLogSha256, seed, levelType }
options: { port, account, keepServer, model, noThinking, modelTimeout, scenarios }
scenarios[]: { id, title, release[], requiresModel, status: pass|fail|skipped, reason,
               startedAt, durationMs, steps[], observations{}, checks[], cleanup[] }
timings: { serverStartMs, worldSetupMs, scenariosMs, serverStopMs, totalMs }
summary: { pass, fail, skipped, error }, error
backend, client: { log, logSha256, gameDirectory }   # Fabric runs only
packaged: { archive, archiveSha256, build, modsDirectory, jars[], warnings[], smoke }   # --packaged only
modelPrecheck: { host: 'boat' | 'runpod', note }  # cloud model pre-checks are never evidence
```

`steps` record every console command, bridge/CLI action, and read with timing and outcome. Each cleanup step the scenario runner runs also has a `durationMs`, and `timings` gives the wall time of each run phase (`null` for a phase the run never reached; a phase that failed records how long it ran), so a slow run shows where its time went. `observations` hold baselines, final server state, job progress, agent verification, and position samples. `checks` list each pass/fail criterion with expected and actual values. `jarSha256` hashes the copied jar used to start the server. Candidate evidence requires the same clean source commit at the start and finish.

Cleanup failures fail the affected scenario. If the runner cannot stop the bot, it records the failure and skips the remaining scenarios. Failed runs include the last available bot output alongside the server log. A run exits unsuccessfully if it cannot hash the server log after shutdown or records zero passing scenarios, including a selection made up entirely of real-model scenarios without `--model`.

## Reviewing a run

To gather the offline bot results for a release candidate in GitHub Actions,
open **Bot acceptance**, select **Run workflow**, choose a branch or tag at the
candidate commit that contains the **full** suite option, and select **full**.
Confirm that the run's commit matches `sourceCommit` in the verified
candidate's `BUILD.json`. The
`bot-acceptance` artifact contains `results.json`, `server/server.out`, and
`review.json`, which groups the results by release gate and reports whether
every offline scenario passed. Download it within seven days. Reruns add an
`-attempt-N` suffix. The default manual suite and weekly runs use
`--fast --experimental`. The full suite runs `--all` without a model, so the real-model
scenarios still need a separate run.

Use the archive's `sourceCommit` from `dist/BUILD.json` to review one or more
runner results together:

```sh
npm start -- acceptance review-bot --commit "$candidate_commit" offline/results.json model/results.json
```

The JSON report shows `pass`, `fail`, `skipped`, or `missing` for each runner
scenario, with separate offline and real-model totals for each gate. Each
outcome points to its results file. `serverLogPath` uses the runner's recorded
log when available. For a copied `results.json`, the reviewer uses the
adjacent `server/server.out` if its SHA-256 matches the recorded log. The most
recently finished run that attempted a scenario takes precedence. A skip is
shown if no run attempted that scenario.
Unreadable, malformed, dirty, and different-commit files, Fabric pre-checks
and [Boat real-model pre-checks](#real-model-pre-checks-on-boat) are listed under
`rejected`, and the command exits unsuccessfully if any file was rejected.
Add `--require-offline` to use the same coverage check as the full Bot workflow.
It reports failed, skipped, and missing offline scenarios in `offlineCoverage`
and exits unsuccessfully when any is incomplete. Real-model coverage is
reported separately.
Passing scenarios must contain passing checks and identify the Minecraft
server version and jar SHA-256, and their server log must match its recorded
SHA-256. The reviewer rejects older passing runs without final Git provenance
and can still report runs containing only failed or skipped scenarios.
Real-model scenarios also identify the
configured model. The report lists all distinct server jar hashes so reviewers
can see which configurations the supplied runs cover. The report covers the
runner's share of the bot gates. A person records the sessions and signs off.

For each scenario, confirm in the results and `server.out` that the fixture built as intended (no command errors), the bot was in the expected place, and the checks reflect the RELEASE.md wording, not only that they passed. In particular: the pit run really timed out (not "No reachable matching blocks remain"), the cancel landed during the return trip, and storage changes happened before the final inspection. Then record the commit, jar checksum, server/bot/model configuration, scenario, and result in DEVELOPMENT.md before ticking a box.

## Known limitations

- The console reply patterns and SNBT formats are specific to vanilla 1.21.1. Check `server.out` when a console command fails or times out.
- The pit fixture relies on mining fatigue slowing Mineflayer's digging so 64 logs cannot be reached in 180 s. If the bot exhausts the shaft or reaches the quota, `recovery-timeout` fails rather than passing.
- The harness's overall `collect` deadline is the job limit + 75 s: the driver's 60 s return budget, which starts after the 180 s mining deadline, plus a 15 s margin. A `recovery-timeout` failure with "Action timed out." means the return overran that margin and should be reviewed as a finding.
- Cancellation races: if the return trip finishes before the cancel lands, the cancel scenarios fail with "interrupt issued while recovery was running".
- Server output is matched one command at a time. If a command times out, the console reader stops issuing commands so a late reply cannot be attributed to a later read. Timeouts are recorded in `steps`.

## Fabric development client mode

`--backend fabric` (or `npm run acceptance:fabric --`) runs the same scenarios
against the Fabric **development client** instead of the bot. It is a pre-check:
it finds Fabric bugs before the packaged keyboard sessions, so those sessions are
spent on what only a person can check.

```sh
npm run acceptance:fabric -- --dry-run --fast
npm run acceptance:fabric -- --accept-eula --scenario craft-bootstrap
npm run acceptance:fabric -- --accept-eula --fast
```

For each scenario the runner builds the fixture, then starts a fresh client with
`node scripts/gradle.js runClient -PquickPlay=127.0.0.1:PORT -PdevUsername=LiveFabric -PclientRunDir=RUN/client`
(the run directory is passed relative to `mod/`).
The client joins the runner's server as the offline player `LiveFabric` (or
`--account`). Its game directory is inside the run directory, with an
`options.txt` that turns off pause on focus loss, first-run screens, sound and the
narrator. `MC_AGENT_HOME` points at the run's `agent-home`, where the mod writes
`bridge.json`. The checks and independent `data get` reads are the same as the
bot's. The client is stopped after each scenario, so no scenario sees another's
opened containers, saved home or last job.

- **Not release evidence.** The results use their own schema,
  `minecraft-agent/live-fabric-acceptance/1`, and each `release` entry starts with
  `pre-check only`. `acceptance review-bot` rejects these files. The RELEASE.md
  Fabric boxes still need the packaged jars in a normal launcher.
- **Needs the cached client.** `scripts/gradle.js` runs offline and refuses if the
  Minecraft assets aren't cached. Run `node scripts/gradle.js downloadAssets --allow-downloads`
  once to cache them; on the Mac that needs approval first. The Boat check
  caches them on its own.
- **Needs a display.** On the Mac the client opens a window for each scenario.
  Leave it in the background: the client doesn't pause when it loses focus, and
  focusing it doesn't take over control. Don't press keys in it. In a Boat
  sandbox, `scripts/boat-check.sh -- npm run acceptance:fabric -- --accept-eula --fast`
  runs it headless under Xvfb with software OpenGL. See [Boat checks](DEVELOPMENT.md#boat-checks).
- **Waits for the game to be playable.** After joining, Fabric reports
  `paused` while the terrain-loading screen is open. Settling waits for that to
  clear, because the mod refuses actions until it does.
- **Output.** `client/client.out` collects every session's Gradle and game
  output, and the results file records its path and SHA-256 under `client`.
  Minecraft's own log is `client/logs/latest.log`, and it only covers the last
  session.
- **Slow starts.** Each scenario waits up to ten minutes for the bridge, because
  Gradle starts again every time. Settling at the start position allows 60
  seconds, not 15, because the client has to load the teleported chunks.
- **Results.** On 25 November 2026 all 25 `--fast` scenarios passed, in about
  ten minutes, and so did the three `recovery-*` scenarios, which `--fast`
  leaves out (run them with `--scenario`; each takes about 3.5 minutes).
  `inspect-preserves-home` used to end five blocks from home
  ([#78](https://github.com/BrendanH18/minecraft-autopilot/issues/78)); its
  results now record the server `Pos` before each planner request.
  On 26 November 2026 the four [survival scenarios](#eating-retreat-full-inventory-and-tool-loss)
  passed on the development client: two failed automatic eating attempts
  10.0 s apart, four failed attempts during a retreat that gave up 60.0 s after
  it started, and an inventory-full failure after exactly six logs.
- **Packaged and manual checks.** Run the packaged jars with
  [`--packaged`](#packaged-jars), including the
  [offline handoff rehearsal](#offline-handoff-rehearsal). The normal launcher
  and [authenticated handoff](#authenticated-handoff-session) require the
  owner's session. The [takeover scenarios](#takeover-scenarios) pre-check F8,
  menus, stop, expiry, death and dimension changes.

### Takeover scenarios

`--takeover` (Fabric only) runs the [Fabric checklist](LIFECYCLE-SCENARIOS.md#fabric-checklist)
items that need no person, so the keyboard session starts from known results.
Each scenario has the checklist item's id (`f8-idle`, `menu-collect`,
`expiry-goto`, ...) and takes its expected outcome from
[`src/lifecycle-scenarios.js`](../src/lifecycle-scenarios.js). They live in
[`scripts/live-acceptance/takeover-scenarios.js`](../scripts/live-acceptance/takeover-scenarios.js).

```sh
npm run acceptance:fabric -- --dry-run --takeover
scripts/boat-check.sh --fetch .runtime/live-acceptance -- npm run acceptance:fabric -- --accept-eula --takeover
scripts/boat-check.sh --fetch .runtime/live-acceptance -- npm run acceptance:fabric -- --accept-eula --scenario f8-collect --scenario stop-goto
scripts/boat-check.sh --fetch .runtime/live-acceptance -- npm run acceptance:fabric -- --accept-eula --scenario expiry-deposit --scenario expiry-withdraw --scenario expiry-craft
```

- **How the transitions happen.** Keys are real X key presses: `xdotool`
  focuses the client window on the Xvfb display and presses F8, Escape or E
  (Tab and Enter press Respawn on the death screen). A key counts only when the
  bridge then shows the transition. After the kick, `disconnect-collect`
  rejoins through the client's own screens: Tab and Enter press "Back to
  server list" on the disconnect screen, a click presses Direct Connection
  (quick play adds its server hidden, so the list has no entry to join; the
  point comes from the window size and Minecraft's automatic GUI scale), and
  the address is typed over the field's text before Enter. "Waiting for model inference" is the
  in-process agent with a scripted planner whose first request is held open.
  For `expiry-idle` the real `mc-agent agent` runs as a second process against a
  loopback stand-in for Ollama, and is suspended with SIGSTOP. `mc-agent stop`
  and `mc-agent job` run as separate processes, `expiry-goto` kills
  `mc-agent goto` with SIGKILL, and server commands kill, kick, teleport to the
  Nether or fill the last inventory slot. In `tool-loss-collect` nothing is
  sent: the wooden pickaxe it is given, with two uses left, breaks on its own
  as it mines the second of five cobblestone blocks.
- **Lease expiry during storage and crafting.** `expiry-deposit` and
  `expiry-withdraw` transfer 12 stacks of oak logs between the player and a
  double chest. `expiry-craft` starts with 512 planks and requests 64 chests.
  Once the server shows partial progress, the runner suspends the controlling
  CLI with SIGSTOP and lets its eight-second lease expire. A separate
  `mc-agent job` must show manual control and a cancelled job that names
  lease expiry. The runner compares the reported progress, including any
  unconfirmed items, with the server inventory and both chest halves for
  transfers. After SIGCONT, the old CLI must leave control with the player
  and item counts must stay unchanged for five seconds. Use the
  [expiry fixtures](#fabric-fixtures) for the normal launcher session.
- **Smelt (experimental).** `f8-smelt`, `menu-smelt-close`, `stop-smelt`,
  `cancel-smelt` and `expiry-smelt` run `smelt charcoal 3` with six oak logs
  held and an empty furnace two blocks away: three logs are smelted, two are
  the fuel and one stays in the inventory. A furnace takes 10 s for each item
  and its screen stays open for the whole job, so these need no pacing. F8,
  stop and expiry interrupt once the first charcoal is held; Escape and cancel
  as soon as the job reports the furnace loaded. Besides the usual checks, the
  runner reads the furnace block entity's `Items` by slot. The job message
  must end with `Smelted K of 3 charcoal. The furnace at X Y Z still holds the
  other 3-K, smelted or not, and any unburned fuel.`; K must be the charcoal
  in the server inventory, and the furnace's input and output slots must hold
  the other 3-K. The runner then waits until the furnace has finished another
  item on its own (up to 30 s) and 2 s more: that item must still be in the
  furnace, the inventory unchanged and control as the transition left it.
  Smelt is outside the v0.1.0 release gates, so these map to no RELEASE.md
  box, and they run by name or with `--takeover --experimental`: plain
  `--takeover`, which the packaged review requires in full, leaves them out.
- **Build (experimental).** `f8-build`, `menu-build`, `stop-build`,
  `cancel-build` and `expiry-build` build an 8 by 2 cobblestone wall whose
  corner is two blocks east of the start, with exactly the 16 cobblestone it
  needs held. The client runs with the storage pacing
  (`-Dminecraftagent.storageStepDelayTicks=20`), which also holds each build
  placement 20 ticks, so the wall takes about 16 s and outlasts the lease.
  Every transition comes once the job reports the first block in place
  (`Placed 1 of 16 cobblestone.`); `menu-build` presses Escape and closes the
  pause menu 3 s later. Besides the usual checks, the runner reads every wall
  cell with `execute if block` (cobblestone, else air) and the player
  inventory. The job message must end with `Placed K of 16 cobblestone.
  16-K cells left: ...` naming the first four cells left, the job must list
  the K placed cells, and at both reads after the transition exactly those
  cells hold cobblestone, every other wall cell is air and 16-K cobblestone
  are still held. Like smelt, build maps to no RELEASE.md box and runs by
  name or with `--takeover --experimental`.
- **A pausable proxy for the server's replies.** The takeover scenarios' client
  joins through a loopback TCP forwarder
  ([`scripts/live-acceptance/proxy.js`](../scripts/live-acceptance/proxy.js))
  in front of the offline server. It forwards bytes unchanged and parses
  nothing; a scenario can hold one direction and release it later. Only the
  three `takeover-while-stopping-*` items hold anything: they hold the server's
  replies so the agent's container click stays unanswered. A deposit or
  withdrawal is held once its first stack has moved; a craft (`craft chest 4`
  with 32 planks) is held before it starts, because it opens its table only
  once. The click counts as made when a fresh session's acquire is refused as
  "awaiting the server". Then `mc-agent stop` runs as a second process, the
  bridge must show `stopping: true`, and `mc-agent goto` three blocks west is
  started at once; for 2.5 s a fresh acquire must still be refused and no job
  may start. The replies are then released (the hold is capped at 8 s, well
  under the 15 s keep-alive), `stopping` must clear, and the goto must run and
  complete. Chest or inventory reads at the stop, 1 s after the release and
  5 s later must match. If the click is never seen awaiting the server, or
  `stopping` never appears, the scenario fails with a check named
  `not observed: ...`; it never passes without seeing the window.
- **What is checked.** The runner checks the bridge mode and job message
  against the lifecycle table and compares independent `data get` reads
  (position, inventory, `foodLevel`, `Dimension`, both halves of the chest,
  the furnace).
  When the runner holds the old lease, it tests that the bridge refuses
  heartbeats and actions after release. A suspended CLI keeps its own lease
  ID private, so the runner checks that resuming the process leaves control
  manual and starts no new work. A new session must be refused while the
  player is dead or disconnected and otherwise run only when explicitly
  started (`wait 1`). After an agent cancel the same lease stays active. After
  the rejoin, `disconnect-collect` also checks that the bridge shows the player
  again; that mode, job and independent reads (position, inventory and the
  target logs) at the rejoin, 1 s later and 5 s after that show nothing
  resumed; that `mc-agent job` shows manual control at the disconnect screen
  and after the rejoin; and that the old lease is still refused. If the client
  doesn't rejoin within 60 s, the scenario fails with `not observed: ...` and
  starts no new session.
- **Storage pacing.** Unpaced, the agent's container screen opens when the
  server's reply is handled at the start of a frame and closes in that frame's
  tick, so no key press can reach it (holding the replies in the proxy doesn't
  help: the screen and its contents arrive together). `menu-storage-close` and
  `menu-storage-close-withdraw` therefore start their client with storage
  pacing. `stop-deposit` and `stop-withdraw` also use pacing so the stop CLI
  can start and interrupt a transfer after its first stack. `expiry-deposit`
  and `expiry-withdraw` use the same delay so the lease can expire before
  the last stack moves. The mod's opt-in
  JVM property `-Dminecraftagent.storageStepDelayTicks=20` (Gradle
  `-PstorageStepDelayTicks=20`) holds each deposit or withdrawal screen
  open for 20 ticks (1 s) once its contents arrive, before its stack moves.
  Control checks still run every tick of the hold. The property defaults to 0
  (no hold), is clamped to 0 to 40 ticks, ignores malformed values and works
  in the packaged jars, so a person can add it to the launcher's JVM arguments
  for the keyboard session. Every other scenario runs unpaced.
- **Retries.** Eating lasts 1.6 s, so an eat scenario repeats (up to three
  times) when the food is eaten before the key lands. Escape can still land in
  the few ticks between two storage screens, so `menu-storage-close` and
  `menu-storage-close-withdraw` repeat up to four times when Escape opens the
  pause menu instead.
- **Not in `--fast`.** Each takeover scenario starts its own client. On
  Fabric, `--all` includes every `--takeover` scenario.
- **Keyboard setup.** Boat installs Xvfb and xdotool. The runner and Fabric
  client share one display. Before a keyboard scenario, the runner focuses the
  Minecraft window and checks which window has input focus. If it cannot reach
  the window or the client stays paused at scenario startup, the report records
  the setup failure and skips the remaining scenarios after cleanup.
- **Not proof for the packaged gates.** Synthetic key presses on Xvfb reach the
  development client through XTEST, not a person's keyboard in a normal
  launcher with the packaged jars. `fabric-f8-takeover` and the RELEASE.md
  boxes still need the keyboard sessions; `acceptance review-bot` rejects these
  results like any Fabric result.
- **Results (26 November 2026).** On the development client in Boat, 32 of the
  34 scenarios pass (17 min 38 s in all). `menu-storage-close` and
  `menu-storage-close-withdraw` were then expected failures, because the
  unpaced storage screen closed within a frame. With the
  storage pacing above (27 November) both pass on their first
  attempt (33 s each): Escape closed the agent's chest screen, the job ended
  "Storage screen was closed or replaced", and the chest didn't change
  afterwards. `f8-deposit`, `f8-withdraw` and the unpaced `withdraw` and
  `deposit-double-chest-omitted` passed in the same run (3 min 20 s for all
  six), and the runner no longer has an expected-failure status. The first runs
  found two Fabric bugs, now fixed: a takeover key press (F8) or the pause
  menu between storage stacks was lost, so the transfer went on, and a new
  session at the death screen was refused as "paused" instead of asking the
  player to respawn. The three `takeover-while-stopping-*` items, scripted on
  26 November, pass at about 28 s each: the replies were held for 3.3 to 3.7 s,
  `stopping` was `true` throughout, `mc-agent goto` started no job until the
  release and then completed, and the chest or inventory didn't change after
  the stop. They found no bugs. The rejoin in `disconnect-collect`, scripted on
  26 November, passed four runs out of four in Boat (the last with the final cancelled-job check; 55 to 62 s each, all 18
  checks): the client was back in the world about 5 s after the first key
  press, through a second proxy connection, and the collect job stayed
  `cancelled`, with the same position, one held log and 17 target logs at the
  rejoin, 1 s later and 5 s later. It found no bugs.

### Packaged jars

`--packaged` (Fabric only) runs the same scenarios on the release archive's
three jars instead of the development client. The development client runs
Loom's named classes, so it can't catch what only the release jars can break:
intermediary remapping, the mixin refmap, nested jars (nether-pathfinder inside
Baritone) and the bundled dependency set.

```sh
npm run acceptance:fabric -- --dry-run --packaged --fast
scripts/boat-check.sh --fetch .runtime/live-acceptance -- 'npm run build:mod && npm run acceptance:fabric -- --accept-eula --packaged --fast'
scripts/boat-check.sh --fetch .runtime/live-acceptance -- 'npm run build:mod && npm run acceptance:fabric -- --accept-eula --packaged --recovery'
scripts/boat-check.sh --fetch .runtime/live-acceptance -- 'npm run build:mod && npm run acceptance:fabric -- --accept-eula --packaged --scenario f8-collect'
```

For a release candidate on GitHub, manually run the **Fabric acceptance**
workflow on the candidate ref and select `release-candidate`. It builds one
release ZIP and runs `--fast`, `--takeover`, and `--recovery` against its jars.
Download `fabric-acceptance-release-candidate` for `fast-results.json`,
`takeover-results.json`, `recovery-results.json`, the server and client logs,
and the coverage report in `review.json`. The job uploads
`fabric-candidate-release-candidate` after all three suites pass, the review
verifies their scenario coverage and clean source against the candidate,
and preflight verifies the bundled jars. The candidate artifact contains the
tested ZIP, `BUILD.json`, and `ARCHIVE_SHA256SUMS`.

To run just one suite, dispatch `packaged` for fast gameplay,
`packaged-takeover` for takeover, or `packaged-recovery` for recovery. Each uploads its acceptance results and, on
success, its tested candidate. For `packaged`, read the fast coverage in
`review.json` from `fabric-acceptance-packaged`. The artifacts are
retained for seven days. On a rerun, match the `-attempt-N` suffix on the
candidate and its results.

To repeat the review locally, use a clean checkout of the workflow run's
commit. This uses the candidate's pinned dependencies and expected scenarios.

```sh
npm start -- acceptance review-fabric path/to/takeover-results.json \
  --fast-results path/to/fast-results.json --recovery-results path/to/recovery-results.json \
  --candidate-dir path/to/candidate
```

The command verifies the ZIP, compares its checksum and source commit with
all three runs, and reports coverage for each suite. A mismatched candidate,
interrupted run, or incomplete suite exits unsuccessfully. Skipped, duplicate,
and unsuccessful scenario records appear under `failed`. For a standalone
`packaged-takeover` run, pass its results as the only file. For `packaged`
or `packaged-recovery`, pass the corresponding results file with `--suite fast`
or `--suite recovery`.

For the normal-launcher keyboard session, keep the candidate files together
and install the jars from the ZIP. Pass the downloaded bundle directory as `--candidate-dir`
and the launcher profile's `mods` folder as `--mods-dir` to
[`acceptance preflight` and `acceptance start`](ACCEPTANCE.md#workflow).
The headless results are a pre-check for that session.

- **The archive.** By default the runner uses `dist/minecraft-agent-0.1.0.zip`
  and refuses if it's missing: run `npm run build:mod` first. `--archive PATH`
  names another copy; it must keep that name and have its
  `ARCHIVE_SHA256SUMS` and `BUILD.json` beside it, as `npm run build:mod`
  and the CI bundle leave them. Before the server starts, the runner copies the
  three jars out of the archive into the run's `client/mods` (nothing else goes
  there, as in a launcher profile) and checks the archive and the copies with
  the same provenance code as `acceptance start --mods-dir`: the archive
  checksum, `BUILD.json` inside and beside the ZIP, the bundle's own
  `SHA256SUMS` and the pinned dependency hashes, and each copied jar against
  its archive entry. A failure stops the run. A different commit or an
  unclean build is only a warning, printed and recorded, because a pre-check
  may run any candidate.
- **The launch.** Each scenario starts a fresh client with
  `node scripts/gradle.js runProductionClient` and the same `-PquickPlay`,
  `-PdevUsername` and `-PclientRunDir` properties as the development client.
  That task is Loom's production run task (`mod/build.gradle`): Fabric Loader
  in production mode on the official client jar, deobfuscated to intermediary
  at launch, with only the jars in the game directory's `mods` folder; nothing
  from the current build is added.
- **Packaged smoke check.** Once each client's bridge is ready, the scenario
  checks (`packaged-smoke`) that Fabric Loader deobfuscated the game jar into
  `client/.fabric/remappedJars` (production mode; a development client writes
  none), that `client/logs/latest.log` lists the mods `minecraft_agent`,
  `fabric-api` and `baritone`, with nether-pathfinder loaded from inside the
  Baritone jar (`dev_babbaj_nether-pathfinder`), and that it has no mixin, refmap or linkage
  error (`NoSuchMethodError` and the like). If any of that fails, the scenario
  fails before its fixture is prepared.
- **Needs one more library.** The production classpath also needs the
  intermediary mappings jar, which the development setup doesn't cache. Run
  `node scripts/gradle.js prepareProductionClient --allow-downloads` once (on
  the Mac, ask first). The Boat check and the Fabric acceptance workflow run it
  for `--packaged`. Without it the offline Gradle run fails and no download is
  made.
- **Not release evidence.** The results use the schema
  `minecraft-agent/live-fabric-packaged-acceptance/1`, record the archive path
  and SHA-256, its `BUILD.json` summary, each jar's SHA-256 and the first
  session's smoke report under `packaged`, and each `release` entry starts with
  `pre-check only (Fabric packaged jars, development launcher)`. It is still
  Loom's launcher on Xvfb with an offline account, not a normal launcher, so
  `acceptance review-bot` rejects these files like any Fabric result, and the
  `fabric-packaged-install` gate and the RELEASE.md boxes still need the
  keyboard sessions.
- **Results (26 November 2026).** In Boat, all 27 `--fast` scenarios passed
  on the packaged jars in 10 min 34 s, about as long as the development
  client. Fabric Loader 0.20.1 ran in production mode and loaded 57 mods, with
  `dev_babbaj_nether-pathfinder` 1.6 nested in Baritone, and the client log had
  no mixin or refmap warning. `f8-collect`, `menu-collect`, `stop-goto` and
  `takeover-while-stopping-deposit` also passed (2 min 6 s), so xdotool reaches
  the production client too. No packaging bug turned up. On 27 November
  `menu-storage-close` and `menu-storage-close-withdraw` passed on the
  packaged jars as well (first attempt each), with the client log showing
  the storage pacing property reached the production client, and the unpaced
  `deposit-double-chest-omitted` passed beside them (2 min 12 s for all three).

### Local model and MCP pre-checks

To rehearse the local-model and MCP workflows with the packaged mod, run both
Fabric agent scenarios on a large Boat sandbox. This gives the server, the
software-rendered client and Ollama room to run together.

```sh
MCA_BOAT_TYPE=large scripts/boat-check.sh --fetch .runtime/live-acceptance -- 'npm run build:mod && npm run acceptance:fabric -- --accept-eula --packaged --scenario fabric-collect-model --scenario fabric-collect-mcp --model qwen3.5:4b --no-thinking'
```

- `fabric-collect-model` runs the CLI with real Ollama inference and the
  `--verify-collect oak_log:8` and `--verify-home` criteria. Independent server
  inventory and position reads confirm collection and return. It requires
  `--model` and is excluded from `--fast`.
- `fabric-collect-mcp` starts `mc-agent mcp` over stdio and calls its tools to
  observe, acquire control, collect one oak log and stop. The server confirms
  the log was removed and picked up. The scenario runs in Fabric `--fast`.

Both confirm that control returns to manual. The normal-launcher run with
the owner's local model and an actual MCP agent is still required for the
[release checklist](RELEASE.md#live-checks-required-before-shipping).

### Offline handoff rehearsal

Run the packaged Fabric client, Mineflayer, and the returning Fabric client
in sequence against one disposable offline server in Boat:

```sh
scripts/boat-check.sh --fetch .runtime/live-acceptance -- 'npm run build:mod && npm run acceptance:fabric -- --packaged --accept-eula --scenario handoff-rehearsal'
```

The rehearsal uses the same offline player name for both clients. Server
reads check that the UUID and inventory match through all three sessions and
that the player leaves before each next join. Review `results.json` and
`server.out` together. The `authenticated-handoff` gate still requires the
[account owner's run on an online-mode server](#authenticated-handoff-session).

Use the experimental [guided handoff](PLAYER-TASKS.md#4-continue-on-a-dedicated-server)
trials to exercise the same running client, the CLI prompts and the menu keys.

```sh
npm run acceptance:fabric -- --accept-eula --scenario handoff-task \
  --scenario handoff-stop --scenario handoff-craft
```

The runner disconnects the player on the disposable server, checks the
roster, answers the CLI and reconnects through Direct Connection. The watch
checks an unchanged inventory, including the offhand and a tool with
a custom name, an enchantment and damage.
The interruption case presses F8 from the disconnect screen while the bot
is active. The crafting case checks the three new tools and remaining
ingredients on return. Only `127.0.0.1` and an offline profile are used.

## Fabric fixtures

The fixture helper starts a fresh vanilla 1.21.1 server for a packaged Fabric
session and prepares one scenario. It uses the same cached jar and Java
requirements as the bot runner. The server binds to loopback in offline mode,
and setup clears the named player's inventory in this disposable world.

```sh
npm run acceptance:fabric-fixtures -- --dry-run
npm run acceptance:fabric-fixtures -- --dry-run --scenario deposit-double-chest --player YourName
npm run acceptance:fabric-fixtures -- --scenario deposit-double-chest --player YourName --accept-eula
```

1. Use `--dry-run` to print all fixture commands and independent reads, or
   select one with `--scenario`. Dry runs require neither a server jar nor
   EULA acceptance.
2. For a live run, enter the exact Minecraft profile name with `--player`.
   Join `127.0.0.1:25567` from the packaged Fabric profile when prompted.
   Override the port with `--port` if needed. The helper waits up to five
   minutes for that player, teleports and equips them, and prints the
   server's baseline reads. It also saves the timestamped baseline to
   `checkpoints.json` in the fixture run directory.
3. Once it prints `Fixture ready`, use `mc-agent observe` in a separate
   terminal to confirm the CLI is attached to your Fabric profile. Follow the
   [Fabric checklist](LIFECYCLE-SCENARIOS.md#fabric-checklist), including any
   additional player setup it calls for. At each observation point, enter
   `read <label>` in the fixture terminal to run and save the same independent
   reads, for example `read after-f8` and `read five-seconds-later`. A checkpoint
   records the time range, each command, and each value or error. Manual server
   commands still work in the fixture terminal. Wait for the fixture command
   confirmation in chat before starting the next observation. If the session
   ends during a read, the checkpoint saves completed reads and marks itself
   interrupted. Use a fresh
   run for each alternative or retry. Use a different `--port` for each run
   in the same client session, or restart the Minecraft client before
   reusing an address. Fabric remembers storage observations by server
   address while the client is open.
4. Enter `stop` or press Ctrl+C to stop the server. The world and
   `server.out` are retained under `.runtime/live-fabric-fixtures/run-*/server/`.
   Keep `checkpoints.json` from the run directory alongside the server log.
   Record the relevant checkpoint reads and the separate CLI observations in
   the candidate's acceptance session.

| Fixtures | Setup and reads |
| --- | --- |
| `takeover` | Oak logs and mining fatigue give the operator time to press F8, open and close the inventory, or send emergency stop during mining. For expiry, use `kill -9 <pid>` on the controlling CLI during navigation and verify that the lease expired and cancelled the job. Use fresh runs and compare server inventory and position five seconds apart after each interruption. The inference check uses a real local model. |
| `cobblestone-hostiles-dimension` | Cobblestone blocks, an iron pickaxe, and a stationary husk enclosed in glass. Read player inventory after collection and compare `mc-agent threats` with server positions. During the printed navigation run, enter the provided teleport command to land on a prepared Nether platform. Verify that the dimension change cancelled the job and repeat the player position and dimension reads. |
| `pit` | Bot runner's oak-log shaft and mining fatigue, with player inventory and position reads before collection and after recovery. |
| `deposit-chest`, `deposit-barrel`, `deposit-full-chest`, `deposit-double-chest` | Three stacks of logs and nearby storage. The single chest setup also prints the contents-removal and blocked-lid commands for fresh inspection. The double chest prints item reads for both halves. |
| `deposit-blocked-chest` | A stone block over the lid before the first deposit. Read the lid, chest contents, and player inventory to verify the failure leaves all counts unchanged. |
| `deposit-return` | The bot runner's elevated home and chest out of reach. Optionally remove the step once the player is back at home to test the blocked return. |
| `inspect-scoped-storage` | Deposit into a chest and barrel, then change the barrel stock and block the chest. The barrel-only refresh must read the changed count and preserve the start position. A chest-only refresh must report failure. |
| `withdraw`, `withdraw-omitted`, `withdraw-no-candidate`, `withdraw-short-stock`, `withdraw-full-inventory` | The bot runner's stocks, distances, and player inventories, with independent chest and player reads. |
| `craft-bootstrap`, `craft-missing-ingredients`, `craft-full-inventory` | Start with the bot runner's supplies. Bootstrap also reads the possible crafting-table placement blocks before and after crafting. |
| `withdraw-craft-model` | A stocked chest, crafting table, and two sticks for a real Ollama run with withdrawal and crafting criteria. |
| `mcp-collection` | A single oak log and an iron axe for an actual MCP agent to collect, with independent block, inventory, and position reads. |
| `eat-interruption` | Bread and measured hunger reduced to about ten, with food level and inventory reads for F8, menu, or stop during the eating animation. |
| `eat-timeout` | Bread with a 30-second consumption time. Run explicit eating to observe the five-second timeout, then run a fresh wait case to measure the ten-second backoff between automatic attempts. Read bread count and hunger independently. |
| `low-health-retreat` | Disabled regeneration. Save home while healthy, move away, start a wait job, then apply poison and observe or interrupt the retreat. |
| `eat-retreat-timeout` | The same slow bread and a home enclosed in bedrock after the player moves away. Lower health during a wait and measure the retreat's 60-second budget while eating attempts continue. |
| `collection-return` | Two sand blocks and a shovel for a partial collection and interruption on the way back. |
| `collection-unreachable-return` | One sand block at a distance and a bedrock enclosure added around the starting point once the character leaves. Read the sand, enclosure, inventory, and position to verify a partial collection followed by a failed return. |
| `collect-full-inventory` | An axe, 34 stacks, and enough time to fill the last slot during mining and verify the bounded return. |
| `withdraw-multi-stack` | A double chest stocked with three stacks and independent reads for both halves after interruption. |
| `craft-interruption` | A placed crafting table and enough planks for four chests to check interruption between crafts. |
| `deposit-expiry`, `withdraw-expiry`, `craft-expiry` | A double chest and 36 stacks to transfer, or 64 chests to craft. Slow the fixture server to five ticks per second and suspend the controlling CLI after the first items move. Observe partial progress, the lease-expired cancellation, and unchanged counts after resuming the old CLI. |
| `death-navigation`, `disconnect-mining` | Dedicated player death or kick steps during an active job, with the server left running for follow-up observations after respawn or rejoin. |

Fixture startup verifies server setup and baseline reads. The packaged client
actions, F8, model and MCP sessions, and authenticated handoff still require
the observations in [the release checklist](RELEASE.md).

### Packaged Fabric model and MCP sessions

Install the candidate jars in a normal launcher profile and start each
[acceptance session](ACCEPTANCE.md#workflow) with `--backend fabric` and that
profile's `--mods-dir`. Use the fixture helper to start a fresh server for each
session and run the printed commands only after `Fixture ready`.

1. **Real local model (`fabric-local-model`).** Start `withdraw-craft-model`
   and record the installed Ollama model name and version. Capture the initial
   chest and player inventory reads, then use the printed `mc-agent agent`
   command with that model. It asks for four cobblestone so one remains in
   inventory after crafting, satisfying `--verify-withdraw cobblestone:1`
   alongside `--verify-craft stone_pickaxe:1`. Record `criteria_met`, the final
   chest contents (20 oak logs and one cobblestone), the final player inventory
   (one stone pickaxe and one cobblestone), the server position, and manual
   control from a separate `mc-agent observe`. These observations also cover
   the real-model step of `fabric-withdraw-craft`.
2. **Actual MCP agent (`fabric-mcp-agent`).** Start `mcp-collection`. Connect
   an [MCP client](USAGE.md#connect-an-mcp-agent) to the packaged profile's bridge
   and have the agent observe, explicitly take control, collect one oak log,
   and stop with `minecraft_stop`. Record the client name and version, allowed
   tools, call sequence, and raw tool results. After stop, repeat the server
   reads to confirm the log block is gone and the player has one oak log. Record
   the inventory gain and `mode: manual` from a separate `mc-agent observe`.

## Authenticated handoff session

The account owner runs this session on the Mac with the candidate's three jars
in a normal Fabric launcher profile. Use a Minecraft Java 1.21.1 dedicated
server with `online-mode=true` and access to its console and timestamped log.
Use the same server and world for the whole session. The account owner handles
Microsoft device sign-in locally and keeps device codes, account identifiers,
authentication caches, and bridge credentials out of shared evidence.

From the clean candidate checkout, set `CANDIDATE_DIR` to the bundle directory
and `MODS_DIR` to the launcher profile's `mods` directory. Record the actual
launcher and server configuration in the session.

```sh
npm start -- acceptance show authenticated-handoff
npm start -- acceptance preflight --backend both \
  --candidate-dir "$CANDIDATE_DIR" --mods-dir "$MODS_DIR"
npm start -- acceptance start authenticated-handoff --backend both \
  --require-candidate --candidate-dir "$CANDIDATE_DIR" --mods-dir "$MODS_DIR" \
  --launcher "Minecraft Launcher, Fabric Loader 0.20.1" \
  --server "vanilla 1.21.1, online mode"
```

At each connected stage, run these commands in the **server console** with
`PLAYER` replaced by the Minecraft profile name. Keep the raw timestamped
reads with the private session evidence. Compare the UUID and the inventory
by slot, including item counts and components.

```text
list
data get entity PLAYER UUID
data get entity PLAYER Inventory
```

1. Join in the packaged Fabric profile with the Microsoft account. Use a safe
   location and a recognizable, nonempty inventory. Record the first UUID and
   inventory reads and the server's join entry. Keep the inventory unchanged
   for the rest of the session.
2. Disconnect in Minecraft. Wait for the server's leave entry and run `list`
   to confirm that the player is absent. Then start the bot from the same
   candidate checkout. Replace `SERVER_HOST` and `SERVER_PORT` with the
   server's actual host and port, and `ACCOUNT_IDENTIFIER` with the identifier
   for the same Microsoft account. Give the bot its own discovery file so the
   Fabric profile can stay attached.

   ```sh
   npm start -- --bridge .runtime/handoff-bot-bridge.json server \
     --host SERVER_HOST --port SERVER_PORT --account ACCOUNT_IDENTIFIER \
     --auth microsoft --version 1.21.1
   ```

   After the bot joins, record the server's join entry and repeat the UUID
   and inventory reads. Both should match the Fabric baseline.
3. Press Ctrl+C in the bot terminal and wait for the process to exit. Confirm
   the server's leave entry and the player's absence in `list`. Rejoin in the
   packaged Fabric profile, then record the server's join entry and repeat the
   reads. Both should match the first two stages.
4. Use the server log and `list` results to confirm the sequence of Fabric join,
   Fabric leave, bot join, bot leave, and Fabric rejoin. Record the connect and
   disconnect times and the observations for the two gaps in the session.

Set `SESSION` to the ID printed by `acceptance start`. Record each numbered
result, substituting its step number and observation. Use `fail` in place of
`pass` when a step fails.

```sh
npm start -- acceptance step "$SESSION" 1 pass --note "First Fabric join, UUID and inventory recorded"
```

Finish the session, then review the report. Use `fail` or `blocked` with
`--note "Reason"` when the session cannot pass.

```sh
npm start -- acceptance finish "$SESSION" pass
npm start -- acceptance report --session "$SESSION"
```

Keep the gate open until the owner reviews the evidence against the
[release checklist](RELEASE.md#live-checks-required-before-shipping).
