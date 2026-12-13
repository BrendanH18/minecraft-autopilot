# Minecraft Autopilot v0.1.0 (experimental preview)

TODO(release): This is a draft written on 7 December 2026, before the live acceptance sessions. Fill in or remove every `TODO(release):` line before tagging, and rewrite the relative links below as absolute `https://github.com/BrendanH18/minecraft-autopilot/blob/v0.1.0/...` URLs before pasting the notes into the GitHub release.

v0.1.0 is the first release of Minecraft Autopilot: an **experimental preview** for **Minecraft Java 1.21.1**. It lets you hand the character you're already playing to a local AI agent for a bounded task, such as "collect eight logs, store them, and come home", and take it back with one key. The agent can be a local Ollama model or any MCP client. It acts through a Fabric client mod that drives your logged-in player, or through a standalone server bot that keeps a server session going while your game is closed. Every action goes through an authenticated local bridge with exclusive control, time limits, and an emergency stop.

This is a preview. Expect rough edges, use it in worlds you don't mind changing, and read the [known issues](#known-issues-and-limitations) before you start.

## Highlights

- **Two backends.** The Fabric mod controls the player already logged into Minecraft, in single-player or multiplayer, using Baritone for movement and mining. The server bot (Mineflayer) joins a Java 1.21.1 server with Microsoft device authentication, or with offline authentication for development servers. A simulated demo runs the same bridge without Minecraft.
- **Actions.** Observe health, hunger, inventory, position, saved home, nearby blocks, containers and hostile mobs. Walk to coordinates or a saved home. Collect logs, dirt, sand or cobblestone, then return to the starting point. Deposit into a chest or barrel within 16 blocks. Eat when hungry and retreat to a saved shelter when health is low.
- **Experimental withdraw and craft.** `withdraw ITEM [COUNT]` takes items from a chest or barrel within 16 blocks. `craft ITEM COUNT` makes planks, sticks, crafting tables, torches, chests, furnaces, and wooden or stone pickaxes, axes and shovels, placing a held crafting table if none is nearby. `craft ... --dry-run` previews batches and shortages from your inventory.
- **Experimental smelt.** `smelt ITEM COUNT` makes 1–16 of ten outputs in a plain furnace within 16 blocks, placing a held furnace if none is nearby: charcoal, stone, smooth stone, glass, iron ingots, four cooked meats and baked potatoes. It burns coal, charcoal, planks or logs from the inventory. It was pre-checked headless only and has no live acceptance gate in this release.
- **Experimental build.** `build BLOCK SHAPE DIMS... --at X Y Z` places up to 64 held blocks into empty cells as a floor, wall, pillar or box, or into cells listed in a file: stone, cobblestone, dirt, glass, planks or logs. It never breaks a block and keeps what it placed when interrupted. `--verify-build` re-reads the placed cells. Like smelt, it was pre-checked headless only and has no live acceptance gate in this release.
- **Local planner.** `mc-agent agent` runs a bounded Ollama loop that picks one checked, structured action at a time within step and time limits. It refuses premature `done` replies, repeated no-op actions, and overwriting a home you saved.
- **MCP server.** `mc-agent mcp` gives an MCP client, such as Claude Code, 11 tools. The agent observes freely, but must explicitly take control before acting and release it afterwards.
- **Independent verification.** `--verify-collect`, `--verify-home`, `--verify-deposit`, `--verify-withdraw`, `--verify-craft`, `--verify-total`, `--verify-waypoint` and `--verify-within` are checked against the game's actual state, not the model's description. Deposit criteria reopen only the containers the task deposited into; when held items alone fall short, `--verify-total` counts stored items only after reopening every container opened in the session. The run ends with `criteria_met`, or exits with code 2 if a criterion is unmet or the step limit is reached first; cancellation, lost control and other errors exit with code 1 (see the [result table](USAGE.md#run-an-ollama-task)).
- **Taking control back.** F8 or opening any game menu returns control in Fabric, and closing the menu does not resume the agent. Dying, disconnecting or changing dimension also returns control. `stop` ends any session from any terminal. If the controlling process dies, its lease expires after eight seconds and all activity stops.
- **Verified packaging.** The installation ZIP holds the three mod jars, install instructions, the license, jar checksums and build metadata naming the source commit. The Fabric API and Baritone jars are unmodified, checksum-pinned releases.

The CLI also includes offline planning calculators in the `@minecraft-autopilot/planners` workspace package. They don't control the game and aren't part of the gameplay claims above. The full list of changes is in the [changelog](../CHANGELOG.md).

## Install

Requirements:

- Minecraft Java **1.21.1** with **Fabric Loader 0.16.14 or newer** (the mod declares `>=0.16.14`; the headless pre-checks used Fabric Loader 0.20.1).
- **Java 21** for the game. Building from source needs a full Java 21 JDK (`java`, `javac` and `jar`) and `unzip`.
- **Node.js 22.12 or newer** for the CLI, which is installed from source with `npm ci`. It isn't published to npm.
- For the planner, [Ollama](https://ollama.com/) and a model that supports structured JSON output. `qwen3.5:4b-mlx` passed the recorded live tests.

Download `minecraft-agent-0.1.0.zip` and its checksum from this release. Copy all three jars from its `mods` directory into your Fabric 1.21.1 profile's `mods` folder:

- `minecraft-agent-0.1.0.jar`
- `fabric-api-0.116.18+1.21.1.jar` (Fabric API 0.116.18, Apache-2.0)
- `baritone-api-fabric-1.11.3.jar` (Baritone 1.11.3, LGPL-3.0)

Then check out this tag, run `npm ci`, and attach the CLI to the running game. The [README](../README.md) has the full steps, and the [usage guide](USAGE.md) covers every command, the [server bot](USAGE.md#use-the-server-bot), [Ollama tasks](USAGE.md#run-an-ollama-task), [MCP agents](USAGE.md#connect-an-mcp-agent) and [troubleshooting](USAGE.md#troubleshooting). `npm start -- demo --smoke` tries the whole flow on a simulated player without Minecraft.

## Release candidate

- TODO(release): Candidate commit — the full SHA the `v0.1.0` tag points to.
- TODO(release): Archive — `minecraft-agent-0.1.0.zip`, SHA-256 `<sha256>`, matching `dist/ARCHIVE_SHA256SUMS` and the saved `acceptance status` snapshot.
- TODO(release): Build metadata — confirm `dist/BUILD.json` names the candidate commit with `sourceModified: false`.
- TODO(release): Remote CI — link the passing CI run (`node`, `planners` and `mod` jobs) on the candidate commit.
- TODO(release): Release candidate prechecks — link the successful workflow run whose combined review report names this commit and archive SHA-256.

## Tested configurations

Results come in two kinds, and only the first counts toward the release. **Evidence** is a live session observed and reviewed by a person. **Pre-checks** are scripted runs in Boat sandboxes or GitHub Actions; they find bugs before the live sessions but are not release evidence. The full record is in the [validation section of the development guide](DEVELOPMENT.md#validation) and the [release checklist](RELEASE.md#live-checks-required-before-shipping).

### Evidence gathered by a person

These were observed on earlier code against a local offline vanilla 1.21.1 server or a single-player world.

| Configuration | What was verified | Date and source |
| --- | --- | --- |
| Server bot (Mineflayer), offline account, with `qwen3.5:4b-mlx` on Apple silicon (Ollama 0.40.6 on 20 October) | `--verify-collect oak_log:8 --verify-home` ended `criteria_met` with thinking on and off. On 27 October a collect-and-store task with `--verify-deposit oak_log:8` also ended `criteria_met`. Every run ended in manual control. Release checklist box ticked. | 20 and 27 October 2026, [DEVELOPMENT.md](DEVELOPMENT.md#validation) |
| Server bot (Mineflayer), offline account, with Claude Code 2.1.312 headless as the MCP client (five Minecraft tools) | Observe, take control, save home, collect 3 sand, stop, then manual mode confirmed by a separate `observe`. Release checklist box ticked. | 27 October 2026, [DEVELOPMENT.md](DEVELOPMENT.md#validation) |
| Server bot (Mineflayer), offline account | Navigation, collection with return, eating and retreat, stop, lease expiry, Ctrl+C disconnect, release on death, cobblestone with and without a pickaxe, hostile observations, release on dimension change, chest and barrel deposits checked with server reads. | October 2026, [DEVELOPMENT.md](DEVELOPMENT.md#validation) |
| Fabric development client, multiplayer and single-player | Observation, takeover of a paused world, `set-home`, `goto`, `home`, collection, eating, low-health retreat, emergency stop, lease expiry, release on death. With a person at the keyboard, F8 and Esc returned control and closing the menu did not resume it. | October 2026, [DEVELOPMENT.md](DEVELOPMENT.md#validation) |
| Fabric development client | Exact and omitted-count deposits, fresh storage inspection, a blocked lid, a full barrel, a double chest, and F8 during a transfer, checked with server reads. | 11 November 2026, [DEVELOPMENT.md](DEVELOPMENT.md#validation) |

These are historical results on development builds, not acceptance of the release candidate.

TODO(release): Record the owner's answer to roadmap decision 3: do the October bot Ollama and MCP ticks still stand for this candidate, now that MCP has grown from five tools to eleven? If not, add the fresh sessions to the table below.

### Release gates on the candidate

Each gate in the [release checklist](RELEASE.md#live-checks-required-before-shipping) that was still open when this draft was written. Fill in each row from its `mc-agent acceptance` session. Every gate must pass before the tag, as RELEASE.md requires; if one can't, the release waits and the roadmap records the open gate.

| Gate | Backend | Result |
| --- | --- | --- |
| `fabric-packaged-install` | Fabric, packaged | TODO(release): `fabric-packaged-install` — fill in from the acceptance session (candidate commit, archive SHA-256, date, result, launcher and Fabric Loader version, single-player or server). |
| `collection-pit-recovery` | Fabric and bot | TODO(release): `collection-pit-recovery` — fill in from the acceptance sessions for both backends (candidate commit, archive SHA-256, date, result). |
| `fabric-f8-takeover` | Fabric, packaged | TODO(release): `fabric-f8-takeover` — fill in from the acceptance session (candidate commit, archive SHA-256, date, result). |
| `fabric-eating-recovery` | Fabric, packaged | TODO(release): `fabric-eating-recovery` — fill in from the acceptance session (candidate commit, archive SHA-256, date, result). |
| `bot-mining-timeout` | Bot | TODO(release): `bot-mining-timeout` — fill in from the reviewed run on the candidate (candidate commit, archive SHA-256, date, result). |
| `fabric-storage-deposits` | Fabric, packaged | TODO(release): `fabric-storage-deposits` — fill in from the acceptance session (candidate commit, archive SHA-256, date, result). |
| `fabric-withdraw-craft` | Fabric, packaged | TODO(release): `fabric-withdraw-craft` — fill in from the acceptance session (candidate commit, archive SHA-256, date, result, model for `--verify-withdraw` and `--verify-craft`). |
| `bot-withdraw-craft` | Bot | TODO(release): `bot-withdraw-craft` — fill in from the reviewed run and the real-model session (candidate commit, archive SHA-256, date, result, model). |
| `collect-and-store-verification` | Bot | TODO(release): `collect-and-store-verification` — fill in from the reviewed run and the real-model session (candidate commit, archive SHA-256, date, result, model). |
| `fabric-local-model` | Fabric, packaged | TODO(release): `fabric-local-model` — fill in from the acceptance session (candidate commit, archive SHA-256, date, result, Ollama version and model). |
| `fabric-mcp-agent` | Fabric, packaged | TODO(release): `fabric-mcp-agent` — fill in from the acceptance session (candidate commit, archive SHA-256, date, result, MCP client and version). |
| `authenticated-handoff` | Fabric and bot | TODO(release): `authenticated-handoff` — fill in from the account owner's session (candidate commit, archive SHA-256, date, result, server type). |
| `cobblestone-hostiles-dimension` | Fabric and bot | TODO(release): `cobblestone-hostiles-dimension` — fill in from the acceptance sessions for both backends (candidate commit, archive SHA-256, date, result). |

### Pre-checks (not release evidence)

Scripted runs in Boat sandboxes on Linux x64 against an offline vanilla 1.21.1 server. The recorded November runs used Mineflayer 4.39.0, Node 24.22.1 and OpenJDK 21.0.13.1. Fabric runs used Loom's launcher with software OpenGL under Xvfb, not a normal launcher, and Xvfb key presses, not a person at the keyboard. Bot runner results count toward a bot gate only after a person reviews them on the release candidate.

| Configuration | What ran | Date |
| --- | --- | --- |
| Server bot, `acceptance:bot` | Ten recovery and storage scenarios on `1b1d7f4` and eight withdrawal and crafting scenarios on `f0eecd8`, all passed. | 20 November 2026 |
| Server bot and Fabric development client, candidate `3fca55b` | Bot `--all` passed 28 scenarios (real-model ones skipped); Fabric `--fast` passed 25 of 25 and `--takeover` 29 of 31, the two failures being the then-expected storage-screen-close items. | 26 November 2026 |
| Fabric packaged jars in production mode, Fabric Loader 0.20.1 | All 27 `--fast` scenarios and four takeover scenarios passed; the client log had no mixin, refmap or linkage errors. | 26 November 2026 |
| Fabric development client and packaged jars, `--takeover` | 32 of 34 takeover scenarios passed; the two storage-screen-close items then passed with `-Dminecraftagent.storageStepDelayTicks=20`. | 26 and 27 November 2026 |
| Server bot with Ollama 0.40.17 and `qwen3.5:4b` on a 4 vCPU CPU, `--no-thinking` | `stale-removal-model` and `withdraw-craft-model` passed two runs out of two. | 27 November 2026 |
| Server bot and Fabric, tool loss | `collect-tool-loss` passed on both backends, and the scripted `tool-loss-collect` takeover item on Fabric. | 7 December 2026 |

TODO(release): Add the release-candidate prechecks run on the final candidate (Bot `--all` and packaged Fabric fast, takeover and recovery suites), with its date and the archive SHA-256 from the combined review report.

## Known issues and limitations

- **Experimental.** This is a preview, released with the limitations below.
- **Not supported:** combat, building beyond 64 held allowlisted blocks or anything that breaks blocks, smelting beyond the allowlisted outputs or in a blast furnace or smoker, crafting beyond the allowlisted basic recipes, seamless reconnect or account transfer between the client and the bot, automatic takeover from ordinary mouse or movement input, and guaranteed survival. Guard provides health and hunger reflexes only; it can't fight or build shelter.
- **Withdraw and craft are experimental.** They are newer than the other actions.
- TODO(release): Roadmap owner decision 1 — if Fabric withdraw and craft were still unstable after week 3, state here that they ship marked bot-only, or that the release was held. Remove this line if both passed on Fabric.
- **Collecting digs terrain.** Mining can dig into the ground, so use an area you don't mind changing. Counts mean additional items, not a final total. Cobblestone needs a pickaxe.
- **A saved home is a waypoint, not a guarantee of safety.** Save it inside a shelter you built.
- **Use automation only where it is allowed.** Check a server's rules before running the bot or the mod there.
- **Never connect the bot and your regular client as the same account at the same time.**
- **A single-player world can't continue through the bot.** The bot needs a server. Single-player automation needs the game running and unpaused, and the computer awake.
- **Model choice matters.** Use `qwen3.5:4b-mlx` or a stronger model. `granite4.2:3b`, `qwen3:1.7b` and `qwen3:4b` failed the recorded tests as planners. `--no-thinking` is much faster but can make small models stop early.
- **Bot collection is slow.** The bot digs logs by hand (about 3 s each) and skips logs it can't reach. Once nearby trees are gone, a large quota can exceed the 180 s job limit; another `collect` continues it.
- **An idle bot has no reflexes.** In manual mode a server bot can be killed by mobs. Respawn it in the regular client, then reconnect the bot.
- **Harmless bot log noise.** On join the bot logs a non-fatal `PartialReadError` while decoding a 1.21.1 recipe or armor-trim packet, and minecraft-data labels some 1.21.1 entity attributes with older names. Gameplay is unaffected.
- **One unreproduced release.** Once during testing a release reported "a game menu was opened" after a window click. Releases now log the screen class and window focus to diagnose a recurrence.
- **Treat bridge files and sign-in caches like passwords.**

The development guide keeps the current [known issues](DEVELOPMENT.md#known-issues) list.

TODO(release): Re-check `gh issue list --state open` on the day of release and list any open bugs that affect v0.1.0 here, with links. When this draft was written, no other open issues affected the release.

## Upgrading and feedback

This is the first release, so there is nothing to upgrade from. Later releases replace all three jars in your `mods` folder; check out the matching tag and run `npm ci` again for the CLI. Version 0.1.x targets Minecraft 1.21.1 only.

Report bugs and suggestions in [GitHub issues](https://github.com/BrendanH18/minecraft-autopilot/issues). Include the release or commit, your OS, Node and Java versions, Fabric or bot, the model if relevant, exact commands and whether manual control came back. Say whether you used a normal launcher, an offline development server or an authenticated server. Leave out bearer tokens, bridge files, sign-in caches and private world or server details. [CONTRIBUTING.md](../CONTRIBUTING.md) has more.

Minecraft Autopilot is [MIT licensed](../LICENSE). Not an official Minecraft product. Not approved by or associated with Mojang or Microsoft.
