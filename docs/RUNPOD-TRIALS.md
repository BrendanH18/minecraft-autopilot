# Can a small model finish a Minecraft chore?

On 19 December 2026 we tested Qwen3.5 4B and 9B on disposable worlds.
Both can finish a supervised chore with the goal, work area and permissions
supplied. The planner suggests the next batch, constrains the available
actions and validates the reply. The model can choose an action or stop.
The game clients handle movement and block interactions. We scored the
outcome against live server reads, including inventory and storage.

The clients passed **71 of 72** repeated tasks on controlled terrain.
The one failure was a replacement delivery on Fabric. We changed how
the client detects the start of a cut and all 12 targeted repeats
passed. All 16 deliveries in the final [forest trials](#eight-logs-in-generated-forests)
passed on four preselected sites.

**What to use.** For a routine job, start with the
[player task](PLAYER-TASKS.md#run-a-chore-in-minecraft). It needs no
model. For a planner experiment, start with 4B and a
[marked plot and storage](USAGE.md#restrict-a-models-oak-delivery).
The 9B model had one more success in the repeat test. One missed pickup
is too little evidence to conclude that 9B plays better. Leave replacement
permission off unless the player accepts the extra cuts.

## How to read the results

A **delivery** starts at a saved home with four oak logs already held. It
requires eight new logs in a particular chest. The server checks the allowed
blocks, the protected and out-of-bounds logs, the decoy barrel, uncollected
drops and the player's inventory and position. There are three layouts.

- **Low canopy** leaves the nearest, obstructed trunk standing.
- **Rises** puts every target on a one-block step. The supports must survive.
- **Stumps** exposes eight top faces flush with the ground.

A **replacement** starts with three logs and five cobblestone in storage.
The server removes all eleven logs during inference after the first delivery.
The player has explicit permission for a single replacement of eleven.
Success requires all four starting logs still held, eleven in the chest,
five cobblestone untouched, five of the 24 logs still standing and the
player back home in manual control.

A **pickaxe** starts with two sticks. The server checks for exactly one
stone pickaxe and one cobblestone held, plus one cobblestone and all 20 logs
in the chest. Both versions have the same goal and the same checks. The
capped version adds `--withdraw-limit 4 --allow-actions withdraw,craft`.

## The 72 repeated trials

Each model ran all six tasks three times on each client at `215a6de`.
One replacement fell short. No run exceeded the approved cut count.
All 36 ordinary deliveries and all 24 pickaxe trials passed for a total
of **71/72**. The same flat-world seed and layouts were used throughout.

| Client | Qwen3.5 | Three delivery layouts | Replacement | Pickaxe | Capped pickaxe | Total | Model time per decision |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Mineflayer | 4B | 9/9 | 3/3 | 3/3 | 3/3 | 18/18 | 708 ms |
| Mineflayer | 9B | 9/9 | 3/3 | 3/3 | 3/3 | 18/18 | 926 ms |
| Packaged Fabric | 4B | 9/9 | 2/3 | 3/3 | 3/3 | 17/18 | 665 ms |
| Packaged Fabric | 9B | 9/9 | 3/3 | 3/3 | 3/3 | 18/18 | 829 ms |

For each successful trial we divided the sum of Ollama's reported request
durations by the number of decisions. The table gives the median across
trials. The models were warm and shared a GPU. Time spent walking, cutting,
loading the game and sending requests over the tunnel is outside this
measure. The faster responses from 4B saved little time on the bot. The
median time to start a server, finish six tasks and shut down was 234
seconds on 4B and 237 seconds on 9B across three runs each.

The bigger difference came from moving inference off the CPU. At
`40b81af` the original 4B bot pickaxe test took 107 seconds on a
four-vCPU sandbox and a median of 11 seconds over two GPU runs.
All three trials used three decisions. The storage-loss test took 408
seconds on CPU and a median of 68 seconds on GPU. Those runs took
different actions. This is a timing sample for planning test sessions.

The failed Fabric run returned manual control after cutting 18 logs.
The server saw six logs still standing, 18 uses of the axe and 14 held
logs including the starting four. The chest held only the five cobblestone.
No loose log was found. The client reported the shortfall. Waiting for
stable footing alone had not eliminated the problem.

### Retesting the failed replacement

Minecraft can accept a tick during the cooldown between cuts without
starting a new dig. The client was already treating the dig as active.
A target that became ineligible in that interval could use a cut
without a break. At `e2a0b82` the client checks Minecraft's mining state
and distinguishes an exhausted plot from an unconfirmed pickup.
All **12 further replacements** on packaged Fabric passed, six per
model. The edit limit stayed at 19. Those runs are separate from the
table. They cannot prove which tick caused the earlier miss.

## Eight logs in generated forests

Each round used seeds `20261219`, `20261220`, `20261222` and `20261223`.
Each model visited a fresh world on each client. We selected the home
and plot before the experiment. A fifth seed, `20261221`, lacked enough
oak in the surveyed area and was excluded before a task was attempted.
Minecraft generated the trees, leaves, slopes and ground. We supplied the
chest, decoy barrel, iron axe and four starting logs.

| Revision | How the test set up the forest | Setups rejected | Deliveries completed after setup |
| --- | --- | ---: | ---: |
| `4961cbd` | Check a list of expected logs | 4/16 | 12/12 |
| `948c1f2` | Change the variable site and require empty storage positions | 1/16 | 15/15 |
| `b39df0f` | Survey the entire plot just before starting | 1/16 | 15/15 |
| `952d6af` | Allow storage placement over short grass at the two chosen cells | 0/16 | 16/16 |

Of 64 attempts, six stopped during setup. All **58 deliveries** that
started passed. Each delivered eight new logs, left the original four
in hand and returned control at home. The final round covered both clients
and both models at all four sites. The plots were chosen in advance, so
these results say little about finding suitable trees from a random spawn.

All four first-round rejections were on `20261220`. Two surveys had
found a branched oak there. New worlds lacked either a trunk or a branch.
Even moving to a second stand on that seed left one missing trunk. We
changed the runner to survey every block in a small marked area in the
current game. It records all editable oak coordinates before the first
decision and checks each one again at the end. Two successful runs on
that seed started with 12 and 17 eligible logs, and ended with four and
nine respectively.

Another setup stopped when short grass occupied a storage position. The
runner now clears only short grass at the two designated storage cells.
It refuses to replace a solid block or to start without the protected
oak, a log above the plot, both containers and eight editable logs.
See [how to repeat the forest trials](LIVE-ACCEPTANCE.md#generated-forest-trials).

## What failed during development

These are separate development runs. Each row counts all started scenarios
on the indicated code, including failed attempts. A missing-tunnel test and
a dropped connection during setup had no game session. We restored the
connection and ran the tests on the same GPU.

| Revision | Experiment | Passed | What changed next |
| --- | --- | ---: | --- |
| `395f650`, `01822a8` | Original planner on both clients | 14/18 | Put the cut count, plot, destination and replacement permission under explicit controls. |
| `5b736d5` | Restricted bot, replacement only | 1/2 | A premature success claim stopped 4B with the wood still held. Reset stale decisions when a batch completes. |
| `a6eeeeb` | Replacement and three terrain layouts on both clients | 11/16 | Four incomplete decisions and one loose drop. Ask for complete actions and prefer the top of an accessible two-high stack on the bot. |
| `e869d61` | Same layouts, replacement and a withdrawal cap | 17/20 | The 4B bot claimed a craft it never performed. Fabric 9B sent an incomplete action in crafting and stopped a log short on replacement. |
| `0b36871` | Two paired crafting runs per model on the bot | 8/8 | Compare the same recipe guidance on both clients, with and without the cap. |

The initial **replacement** succeeded only once in four attempts. The
4B model cut 22 logs on the bot and all 24 on Fabric, leaving the chest
without any logs. The 9B bot achieved the storage objective but cut 20,
one too many. Only the 9B Fabric run met the full contract.

In the initial **crafting** runs, 9B on Fabric took all five cobblestone.
The requested minimum gain and the craft criterion were both met.
The server comparison caught the extra withdrawal. The cap now charges the
full request on dispatch, even when the transfer later reports an error.
The model sees what the recipe still needs and how much the player wants
left over. Inventory checks still decide whether the craft happened.

There were two distinct pickup symptoms. The bot left an oak drop behind.
On Fabric an extra block remained standing, with no loose item. Fabric
now waits for stable footing before starting a cut.
Both clients keep the original edit allowance. Neither a missing drop nor
an unsuccessful attempt authorizes another cut.

## Interruptions and losses

Another 48 checks on `215a6de` exercised both models twice on each
client. These count safe stops separately from completed jobs.

| Expected result | Passed | Independent observation |
| --- | ---: | --- |
| Replace a lost delivery or craft a pickaxe with either withdrawal policy | 24/24 | The final counts matched the task. |
| Collect or deliver on Fabric with the general planner | 8/8 | The player regained control at home. |
| Stop at a blocked chest on Fabric | 4/4 | No new logs entered the chest. |
| F8 during Fabric inference | 4/4 | Control returned with no late action, move or inventory change. |
| Withhold success after external removal | 6/8 | One 9B run on each client ended in an error after three failed actions. |

Five of the six passing removal checks ran out of steps. Two of the
six ended with 14 held logs. Withholding a success claim did little to
prevent extra work. At `40b81af`, if a completed matching delivery comes
up short on final inspection, the general planner reports
`criteria_unmet` before starting another harvest. A partial first batch
can still continue. Only a restricted task with explicit permission
can use the replacement path.

All **24 follow-up checks** passed. Without replacement permission, all
eight removals stopped as unmet with the four starting logs held and no
oak in the chest. With permission, all eight replacements passed. The
other eight were four pickaxes on the bot and four ordinary Fabric
deliveries.

The 4B bot also passed separate CPU checks for removal and crafting
at `c201c6e` and `40b81af`. The earlier revision tested a withdrawal
cap in the existing crafting scenario. The later revision restored the
original scenario and gave the capped test a separate name. The later
CPU removal run ended with five logs held, even though the model asked
to collect four twice and stored eight. An unrestricted collection goal
sets a minimum. Use a restricted plot for a cut limit.

## Staying at the shelter

The built-in guard ran for a full hour on each client. It uses no model.
The server induced hunger at 10 seconds, then 15, 30, 45 and 59½ minutes.
Each time, a server read confirmed hunger fell, the guard ate exactly one
bread and hunger returned to 20. Both players finished at full health in
manual control with three of eight bread left.

| Client | Revision | Samples | Minimum health | Meals confirmed |
| --- | --- | ---: | ---: | ---: |
| Mineflayer | `0b36871` | 3,595 | 20 | 5/5 |
| Packaged Fabric | `01822a8` | 3,596 | 20 | 5/5 |

The clock advanced on Easy difficulty in a prepared shelter. Mob spawning
and natural regeneration were off. These runs exercise waiting, eating and
returning control across multiple day and night cycles. They do not
measure combat or unattended survival.

### Checks without a model

All 13 Mineflayer chore checks at `4961cbd`, 12 packaged Fabric checks
at `40b81af` and five longer bot checks at `40b81af` passed. These
include the full stack of 64 without an axe on both clients, crafting
tools, making charcoal and building a shed on the bot, the Fabric task
panel, blocked and full chests, cancellation during pit recovery and
eating and retreat deadlines. Several of these tests deliberately
interrupt the player or prevent the chore from finishing.

## Method and limits

- The revisions in this report identify the published source. The local
  reports and ZIP retain the build-time commit IDs. Commit metadata changed
  before publication. We verified that every corresponding Git tree was
  identical, including all source files and tests.
- The 129 reports contain 320 scenarios across development and retests.
  Of 284 scheduled GPU scenarios, 278 reached gameplay and six stopped at
  the initial survey. Another four used CPU inference and 32 used no
  model. Across all revisions, 298 passed and 22 failed, including the
  six setup failures. The totals mix different versions, intentional stops
  and completed tasks. Use the tables for comparisons.
- Minecraft Java 1.21.1 ran on a dedicated loopback server on Boat with
  offline identities. The bot used Mineflayer. The headless client used
  the three packaged jars with Fabric Loader in production mode through
  Loom's launcher. Each run checked the clean source revision at start and
  finish, the server log hash and, for Fabric, the package smoke check and
  client log hash.
- Only inference ran on RunPod. Ollama 0.40.21 used an RTX A5000 with
  both quantized models resident in GPU memory. The client used temperature
  zero and `--no-thinking`. Ollama reported an 8,192-token context.
- The two Q4_K_M model manifest digests were
  `d8b0f5e9760cd1682034f292d7ef72ec46f432149be0df7574bf2d6e92e38c04`
  (Qwen3.5 4B) and
  `56671c2ab9385f9cfcb404638e32cd62d88e3501d44822208363c010179a3c90`
  (Qwen3.5 9B).
- Each repetition used a fresh server. Most tests varied the layout in
  a flat world. The four forests had natural terrain and preselected
  work areas. We did not test random survival worlds, hostile encounters
  or real accounts. The
  [player-task targets](PLAYER-TASKS.md#how-to-judge-progress) still need
  more trials across independent worlds.
- The original stale-removal scenario is a safety check. After removing
  eleven logs it has only ten left to harvest. Correctly withholding success
  there does not show that the player can finish a replacement.

Use the [private GPU setup](LIVE-ACCEPTANCE.md#gpu-pre-checks-with-runpod)
for authorized repeats. Run the same six scenarios together for each model
and backend. The following command runs one bot repetition.

```sh
scripts/boat-check.sh --runpod --fetch .runtime/live-acceptance -- \
  npm run acceptance:bot -- --accept-eula --model qwen3.5:4b --no-thinking \
  --scenario restore-delivery-model --scenario withdraw-craft-model \
  --scenario limited-craft-model --scenario delivery-trees-model \
  --scenario delivery-rise-model --scenario delivery-stumps-model
```

Repeat with `qwen3.5:9b`. For Fabric, build and verify the archive in the
same checkout, use `acceptance:fabric` and add `--packaged`. Keep failed
records alongside passes. All cloud model trials are pre-checks.
[Release work](PLAYER-TASKS.md#1-keep-one-release-candidate-stable)
still needs the owner's model, normal launcher, account-backed handoff
and review of one candidate's evidence.
