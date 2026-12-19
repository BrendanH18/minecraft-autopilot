# Hand over a chore and take back your character

A player who already has a world should be able to ask for eight oak logs in a
chest, come back to their original shelter, and resume play. The player can
interrupt any step, including a slow model decision. If a chest fills or a
path fails, the player needs to know what changed and what remains.

## 1. Keep one release candidate stable

Keep the Minecraft Java 1.21.1 preview separate from development of new tasks.
Build once from a clean commit. Match the bot run and the packaged Fabric fast,
takeover and recovery reports to the same commit and ZIP. Save the bundle,
SHA-256, server logs and combined review before the workflow artifacts expire.
Follow the [release checklist](RELEASE.md) and [candidate procedure](LIVE-ACCEPTANCE.md#prechecking-a-release-candidate).

At the start of this plan, 13 open checks needed 15 records. Two checks have
separate Fabric and bot records. Several records can come from one play session.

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

Start in a copy of a world. Give the player control of which blocks can change,
which inventory and storage can be used and where the agent can go. Show the
plan before it takes control. Use a saved shelter, a small work area and an
explicit storage destination. Reject requests that cannot be kept inside the
selected limits. Avoid guessing which logs belong to the player's house.

Let the player enter a task in the game, reuse an earlier task, check health,
food and progress, and take back control. Show the outcome, the remaining work
and any uncertainty about actions already sent to the server. A late reply
must never start a new session.

## 3. Target tasks for development and verification

These are proposed trials. Building uses at most 64 held, allowlisted blocks
per action. Guard relies on food, retreat and a shelter the player prepared.

Translate supported requests into a plan and explicit completion checks. Let
code compute quantities, shortages and recipe batches. Re-read the world along
the way. Replan only within the original permissions. Unsupported requests
should stop with a useful explanation.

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

## 4. Continue on a dedicated server

Make handoff explicit and reversible. Wait until the old connection has
closed, check identity and inventory at the next join, and make every failure
leave a clear recovery instruction. Keep Microsoft sign-in local. Stop the
bot before reconnecting the client. A closed single-player world cannot keep
running through the bot.

## How to judge progress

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
