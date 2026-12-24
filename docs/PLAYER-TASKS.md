# Hand over a chore and take back your character

A player who already has a world should be able to ask for eight oak logs in a
chest, come back to their original shelter, and resume play. The player can
interrupt any step, including a slow model decision. If a chest fills or a
path fails, the player needs to know what changed and what remains.

**Where we are.** The experimental Fabric panel and the `task` command run
five specific chores. Start with the eight-log run below. The general planner
still works separately. Neither mode can promise unattended survival. Use a
copy of your world and stay close enough to take back control.

- [Run a chore in Minecraft](#run-a-chore-in-minecraft)
- [Save a chore for another session](#save-a-chore-for-another-session)
- [Try the workshop without Minecraft](#try-the-workshop-without-minecraft)
- [Choose materials and boundaries](#choose-materials-and-boundaries)
- [Check the result](#check-the-result)
- [Continue on a dedicated server](#4-continue-on-a-dedicated-server)

## 1. Keep one release candidate stable

Keep the Minecraft Java 1.21.1 preview separate from development of new tasks.
Build once from a clean commit. Match the bot run and the packaged Fabric fast,
takeover and recovery reports to the same commit and ZIP. Save the bundle,
SHA-256, server logs and combined review before the workflow artifacts expire.
Follow the [release checklist](RELEASE.md) and [candidate procedure](LIVE-ACCEPTANCE.md#prechecking-a-release-candidate).

The 12 open boxes in the release checklist correspond to **13 acceptance
checks and 15 records**. The packaged Fabric model and MCP agent share a
box but need separate checks. Both clients need a pit recovery record and
a record covering cobblestone, hostile mobs and dimension changes.
Several records can come from one play session.

| Session | What to demonstrate | Who verifies it |
| --- | --- | --- |
| Bot review | Pit recovery, mining timeout, cobblestone and dimension change, stale storage, withdrawal and crafting | A reviewer checks the candidate's server logs. Run both model cases with the owner's model. |
| Installed Fabric, control | Normal launcher, existing character, pit recovery, tool and dimension checks, F8 during inference and movement, menus, stop and expiry | A player at the keyboard in single-player and on a test server |
| Installed Fabric, tasks | Failed eating and retreat, storage, crafting, a real local model and a real MCP agent | A player using the same launcher profile and independent reads |
| Account handoff | Same UUID and exact inventory across client → bot → client with a confirmed departure before each join | The account owner on an online-mode server |

Use [strict acceptance sessions](ACCEPTANCE.md#workflow). Save the output of
`mc-agent acceptance status --require-eligible` before closing any remaining
box. Keep the original ZIP. A change to the candidate needs fresh evidence.
Headless runs are rehearsals. No new release gates apply to smelting or building.

## 2. Make a task safe to start, interrupt and inspect

### Run a chore in Minecraft

1. Start Minecraft Java 1.21.1 with the Fabric mod built from the same revision
   as the CLI. [Attach to your running profile](../README.md#install-the-fabric-mod)
   and run `npm start -- play` in a terminal. Leave the helper running.
   It waits for requests without taking control. No model is required.
2. Stand on a solid block at the shelter. Open **F7**, click **Set home here**
   and select **Logs**. This saves a waypoint for this player, world and dimension.
   Check the request says “Gather and store 8 oak logs”.
3. Give the coordinates of one single chest or barrel and two opposite corners
   enclosing at least eight reachable oak logs. Use whole block coordinates
   `x,y,z`. The **+** beside a field copies the block you were looking at
   when you opened the panel. Close it, look at the next block and reopen it
   to keep marking. A plot includes both corners. Exclude any wood you want
   left alone. The agent cannot tell a house from a tree.
4. Return within two blocks of home. Press **Enter** for a preview. Read the
   costs and the blocks that can change. Scroll with the wheel or arrow keys.
   The helper checks the chest, workstation and site in the world after you
   start. Previewing cannot move your character or open a chest.
5. Select **Start** (Ctrl+Enter, Command+Enter on macOS). Watch progress, health
   and hunger on the HUD. **F8** takes control back even while a request is
   queued. Use your configured takeover binding if you changed it. Opening
   the pause menu or inventory also stops a running task. A separate terminal
   can run `npm start -- stop`.
6. Reopen **F7** to see the result and remaining work. Edit the last request
   to repeat it. Another world, a different character, a stop or an expired
   request invalidates a pending start. Preview again to get a new approval.

If the helper is missing, the preview button stays disabled. Check the
attachment and run one helper per game. The panel stays live while you edit,
so use a safe location. Movement keys alone do not take back control.

### Save a chore for another session

Once you've set home and marked a plot, you can save the form and reuse it
after restarting Minecraft. For example, to save an oak delivery while
keeping four logs for yourself, enter `oak_log:4` in **Keep**. Set
**Minutes** to `7` for a seven-minute limit, or leave it blank for the
usual limit. These fields also work for one-off tasks.

1. In the F7 editor, click **Save** or press **Ctrl+S**. Give the draft a
   name of up to 32 characters and press **Enter**. Names are case-sensitive.
   Replacing an existing name needs confirmation. You can save an incomplete
   form without the helper running.
2. When you return, start `npm start -- play` with the matching CLI and mod.
   Open **F7** and choose **Open** or **Ctrl+O**. Select **Load** next to the
   name. **Enter** loads the first entry when the list opens. This replaces
   all the fields in the editor and leaves you in control.
3. Check the coordinates and exclusions against the world today. Press
   **Enter** to preview again. The helper checks your current inventory
   and home, so the costs can change. Storage is checked after Start.
   Read the new plan and choose **Start** or **Ctrl+Enter**.
   If you no longer hold four logs, this example stops at preview. **F8**
   still cancels a queued or running chore.

Use **Command** in place of **Ctrl** on macOS. To remove a draft, choose
**Delete** in the saved list and confirm. This leaves the current form
alone. Unsaved edits last only for this game session.

Each player has up to 12 named drafts at each home block in a particular
world and dimension. Moving home clears the editor. Set home back at the
original block to see its drafts again. Single-player worlds use the save
folder, and multiplayer uses the exact server address used for the saved
home. A new world at the same path or address can have different terrain.
Always check what the saved coordinates point at before starting.

The mod saves names and form fields in `config/minecraft-agent/tasks.json`
in the game profile, beside `homes.json`. Keep that file private. It can
include base coordinates. It never stores an approval or restarts a task.
The local helper sees the form only when you request a preview or start.
The file holds up to 128 home locations or 512 KiB of data, whichever
limit comes first. Delete old drafts from their original homes to free space.
If the file is damaged, the mod leaves it intact and you can still enter
a task by hand.

### Try the workshop without Minecraft

From an installed checkout, run this in the first terminal and leave it running.

```sh
npm start -- demo --scenario workshop
```

In a second terminal, preview a request against the simulated chest and trees.

```sh
npm start -- task "Gather and store 8 oak logs" \
  --storage 3,64,3 --plot 6,64,4:9,67,7
```

The preview prints the steps, quantities and an approval code. Read it, then
repeat the same command with `--run --approve CODE`, replacing `CODE` below.

```sh
npm start -- task "Gather and store 8 oak logs" \
  --storage 3,64,3 --plot 6,64,4:9,67,7 --run --approve CODE
```

Look for `verified`, a storage gain of 8 oak logs and `manualControl: true`.
A changed plan, a stop or an intervening lease invalidates the code.
Restart the workshop between examples to restore the original supplies.
Use `--json` before `task` for machine-readable output. The same command
works against an attached Fabric client or server bot with suitable coordinates.

### Choose materials and boundaries

| Request | Workshop flags | What the task may spend or change |
| --- | --- | --- |
| Gather and store 64 oak logs and return home | `--storage 3,64,3 --plot 6,64,4:9,67,7` | Break at most the requested number of oak logs, from 1 to 64. Store that many. Bring an axe for speed. |
| Replenish my stone tools | `--storage 3,64,3 --station 2,64,1` | Make the missing stone pickaxe, axe and shovel at the selected table. Damaged tools count as present. Starting with none costs seven cobblestone and six sticks. One oak log makes enough planks for eight sticks. |
| Make 16 charcoal | `--storage 3,64,3 --station 2,64,-1` | Smelt 1–16 oak logs in an empty plain furnace. Review the fuel choice of coal, oak planks or extra oak logs. Existing charcoal is never fuel for this request. |
| Build a small storage shed | `--storage 3,64,3 --at=-5,64,0` | Spend 38 cobblestone. From the lowest north-west corner, build four blocks east by four south, three high, on a flat full-block floor. Leave a two-block-high north opening and a 2×2 interior. Supply your own door and chest. |
| Guard for 30 minutes | No extra flags | Monitor a prepared shelter for 1–3600 seconds or 1–60 minutes. Carry supported food. The guard eats, attempts to return home on danger or displacement and stops for you to check. It cannot fight, repair the shelter or guarantee safety. |

Use the exact requests above as a starting point. Unsupported instructions
stop at preview. Counts and recipe batches come from code. These tasks never
fall through to a model when they cannot parse the whole request.

- The default walking area is a square around the saved home block. Set
  `--radius` from 6 to 64, default 24. Both horizontal block offsets must
  stay strictly below the radius. The boundary stops control if reached.
  It cannot prevent knockback, falling, overshoot or incidental changes such
  as trampling farmland. Avoid edges and leave a clear walking route.
- The harvest box covers at most 4,096 cells. `--protect x,y,z:x,y,z`
  excludes cells from task harvest, construction and direct storage or station
  use. It allows walking through the area. Mark one box in F7 or up to eight
  with repeated CLI flags. Keep floors, roofs, supports and builds out of the plot.
  Start within two blocks of saved home. Leave a clear route to the trees.
  On Fabric, put an axe on the hotbar or keep a hotbar slot empty.
  The server bot preserves the block
  under its starting position so it can return. Choose trees with two
  blocks of headroom beside the trunk. Fabric can walk under a top log
  once the lower trunk is clear, or approach a log from downhill. Leave
  a step back up. Low leaves and one-block gaps under overhangs can still
  put drops out of reach. The task cannot clear leaves or cut extra logs
  to replace lost drops.
- Keep all storage, workstations and shed cells within 12 blocks of home.
  Use a single untrapped chest or barrel and an existing crafting table or
  furnace. The task checks the open container for room before harvesting a
  delivery. Leave the shed footprint clear of both home and the player.
  The task uses held supplies first. A plot can supply missing logs,
  otherwise the selected container can supply logs, coal and cobblestone.
  When you only supply a plot, the charcoal task can craft its own plank fuel.
  The preview budgets fuel for a cold furnace. If the furnace is still hot,
  unused fuel can come back into your inventory.
- Use `--keep oak_log:4` on the CLI to reserve four held logs. Repeat for
  `oak_planks`, `stick`, `cobblestone` or `coal`. In F7, separate items
  with commas, as in `oak_log:4,coal:1`. List each item once. The task can
  consume food, change equipped items and wear out a tool. Different stacks of the same
  material, including renamed items, are interchangeable. Put valuables away.
- Guard checks for a solid floor under the player, two air blocks
  and a solid roof two to four blocks above the feet. Save home off carpets
  and slabs. Check the walls yourself. Guard rechecks shelter after a change
  of block, every 15 seconds and before reporting success.
  Low health, a visible threat within five blocks, displacement or running
  short of food while hungry can end the watch early.
- `--minutes` sets a positive limit up to 120 minutes. F7 takes whole
  minutes from 1 to 120. The default is ten minutes, or the requested
  watch rounded up to minutes plus two. Leave
  enough time for gathering by hand, smelting and the walk back.

### Check the result

A completed action alone cannot establish success. The task checks the
character, dimension, position, inventory and any required blocks or newly
opened storage. It compares net material use with the preview and requires
the exact delivery amount. Extra oak logs and sticks picked up while gathering
stay in inventory and appear on the receipt. Other changes to the same
materials can make verification fail. A receipt lists completed
steps and changes to your items. The player returns home before the last
storage inspection. Items removed on the way home can fail the delivery.
If the chest is out of reach, the player walks to open it and comes back.
The receipt describes the contents at that last read. Other players can
still change them after the chest closes.
On a stop, check the last observed contents, the furnace and any partial build.
A transfer sent to the server can still settle. No automatic rollback or
restart occurs. Inspect the world before approving a retry.

## 3. Target tasks for development and verification

These are the test cases for the five requests. Building still uses at most
64 held, allowlisted blocks per action. The [live trials](LIVE-ACCEPTANCE.md#player-task-trials)
exercise success, refusal and interruption separately.

| Example request | Independent success check | Failure to exercise |
| --- | --- | --- |
| Gather and store 64 oak logs and return home | Count the net gain across inventory and freshly reopened storage, the storage increase and the distance from the original home | Full or blocked chest, moving existing logs, interrupted collection |
| Replenish my stone tools | Check the requested tools in inventory and account for stock consumed | Insufficient stock, missing table, full inventory |
| Make 16 charcoal | Check the output gain and fuel budget | Missing fuel, occupied furnace, interrupted batch |
| Build a small storage shed | Check materials, supported empty cells, doorway and actual finished blocks | Occupied site, protected block, partial construction |
| Guard for 30 minutes | Record health, food, position, time and return to manual control | Low health, missing food or shelter, failed retreat |

Alongside the deterministic tasks, run the original real-model task on Fabric.
Save home near a single accessible chest, with oak in a disposable gathering
area. Compare inventory, chest and position with independent reads. Repeat
with F8 during inference and with a blocked chest.

```sh
npm start -- agent "Collect eight additional oak logs, deposit eight and return home" \
  --model qwen3.5:4b-mlx --no-thinking --steps 20 --minutes 10 \
  --allow-actions collect,deposit,home \
  --verify-collect oak_log:8 --verify-deposit oak_log:8 --verify-home
```

This example uses the general planner. Its `--fence` limits only explicit
`goto` targets. Mining can alter terrain. Use a test world even with the
action list restricted. A waypoint alone does not make a shelter safe.

For the same eight-log job with enforced boundaries, use a
[restricted oak delivery](USAGE.md#restrict-a-models-oak-delivery).
It needs a marked plot, a single destination and matching verification
counts. Leave `--replace-lost-logs` out unless you approve a second
harvest after a verified loss.

## 4. Continue on a dedicated server

Use the experimental `handoff` command when you can see the server log and
run `list` on the server console. A temporary bot can run **one** approved
chore, then disconnect. Minecraft must stay open so that F8 can stop the
handoff from the menu. A closed single-player world cannot keep running.
For a longer independent session, see [the standalone bot](USAGE.md#use-the-server-bot).

Start on a private Java 1.21.1 test server that allows bots. Use the same
Microsoft account throughout. Set `MC_AGENT_ACCOUNT` locally to the account
identifier used by Mineflayer. Keep the authentication cache, sign-in codes
and bridge file private. Do not run a standalone bot alongside this command.

1. Attach the CLI to your Fabric profile. While connected and in manual
   control, clear the crafting grid and cursor, close inventory screens and
   carry at least one item. Stand in a safe place with room for the bot.
   To check the transfer alone, omit the goal from both commands. For a
   chore, save home first and use the same [task flags](#choose-materials-and-boundaries).
   Every transfer needs health of at least 12, hunger of at least 7 and
   no visible threat within five blocks. The bot checks again before a chore.
2. Preview the transfer. Check the server address, occupied slots, materials
   and proposed work. Repeat with the returned approval code.

   ```sh
   npm start -- handoff "Guard for 30 seconds"
   npm start -- handoff "Guard for 30 seconds" --run --approve CODE
   ```

3. Wait for the terminal to ask you to disconnect. In Minecraft, disconnect
   within three minutes and stay in the menu. At the next prompt you have
   three minutes to check the departure in the server log and confirm
   that `list` no longer includes the player. Only then type the requested
   `left` phrase with its one-time code. Complete Microsoft sign-in if asked.
4. After sign-in the helper checks the Microsoft profile and asks the game
   if the handoff is still active. Only then can the bot connect to the same
   server address. It compares the name, UUID, dimension and every
   occupied inventory slot, including item components, armor and offhand.
   It refuses work on a mismatch. Keep the terminal and game open. The
   temporary bot has no externally accessible bridge.
5. After the bot disconnects, you have 30 minutes to verify its departure
   on the server and type the new confirmation phrase. **Wait for the rejoin
   prompt.** Rejoin the same server from the original client within another
   30 minutes. Leave inventory alone until
   the terminal checks it against the departing bot and confirms manual
   control. A server name that routes you to a different address or port
   on return fails the check. A completed chore can change your inventory. If the last check
   fails, compare the reported player slots with the server inventory.
   Slots 0–8 are the hotbar, 9–35 the main inventory, 36–39 armor from
   boots to helmet, and 40 the offhand.

Use **F8** in Minecraft, Ctrl+C in the terminal, or `npm start -- stop`
against the same Fabric bridge to cancel. The helper notices a cancellation
on its next poll. A stop just after the last login check can briefly let
the bot join before that poll disconnects it. If the transfer stops, the
terminal exits, or either connection is uncertain, **check the server log and player list before
joining again**. An early rejoin can kick the bot before the helper detects
the connection. Never start two clients for the same account. Inspect
inventory, storage and partial work before retrying with a fresh preview.
The server confirmations are yours to verify. A local socket closing alone
cannot prove the server saved the player.

This procedure still needs the [account owner's authenticated session](LIVE-ACCEPTANCE.md#authenticated-handoff-session).
The offline trials use a disposable loopback server.

## How to judge progress

The [December trial report](RUNPOD-TRIALS.md) covers repeated tasks,
four generated forests, storage losses, F8 and two hour-long shelter
watches. It separates completed chores from safe stops and setup failures.

Record the commit, Minecraft version, model, backend, starting conditions,
elapsed time, outcome, unexpected changes and whether manual control returned.
Vary the starting worlds. Count failed attempts and report denominators. Track
blocked or interrupted trials separately from successes. Preserve results for
failed trials too.

The proposed targets are 95% completion for routine gathering, 90% for
multi-stage tasks and 95% for thirty-minute guard sessions in defined
conditions. Aim for under 30 seconds from entering a configured world to
starting a task. Investigate every false success, unauthorized edit, failed
takeover or account mismatch. A single successful run cannot establish a
reliability rate. These measures guide development and leave v0.1 acceptance
unchanged.
