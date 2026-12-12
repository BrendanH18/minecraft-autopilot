// Shared lifecycle scenarios: one table of control transitions, executed against the Harness with the demo and
// mocked Mineflayer drivers (test/lifecycle-scenarios.test.js) and rendered as the manual Fabric checklist in
// docs/LIFECYCLE-SCENARIOS.md. Expectations are backend-neutral; message patterns are case-insensitive regex sources
// that the Harness and the Fabric controller messages both satisfy.

const deep = (value) => {
  for (const child of Object.values(value)) if (child && typeof child === 'object') deep(child);
  return Object.freeze(value);
};

export const BACKENDS = Object.freeze(['demo', 'mineflayer', 'fabric']);

export const TRANSITIONS = deep({
  f8: 'The player presses F8 (the takeover binding), also while a screen is open.',
  menu: 'The player opens or closes a game screen (pause menu, inventory, or the storage, crafting or furnace screen the agent opened).',
  stop: 'Emergency stop: `/v1/stop` (`mc-agent stop`, `minecraft_stop`) from any process.',
  cancel: 'Agent cancel: `/v1/cancel` (`minecraft_cancel`) with the session lease; control is kept.',
  expiry: 'Lease expiry: the controlling process stops heartbeating for the 8 s lease.',
  disconnect: 'The connection to the world or server ends.',
  death: 'The player dies.',
  dimension: 'The world, player, or dimension changes under the session.',
  'takeover-while-stopping':
    'Control is taken back and a new session is requested before the interrupted native work has settled.',
  'inventory-full':
    'The inventory runs out of room for the collection target: no empty main slot and no partial stack of it with space.',
  'tool-loss': 'The last tool the collection target needs (a pickaxe for cobblestone) breaks or leaves the inventory.',
});

export const ACTIVITIES = deep({
  idle: 'Control held with no job running (the agent is waiting for model inference).',
  goto: 'Navigating to a coordinate.',
  collect: 'Mining blocks for a collection quota.',
  'collect-recovery': 'Returning to the collection start after mining ended (deadline or failure).',
  eat: 'Equipping and consuming food.',
  deposit: 'Moving stacks into a chest or barrel.',
  withdraw: 'Taking stacks out of a chest or barrel.',
  craft: 'Repeating a crafting recipe in the inventory grid or at a crafting table.',
  smelt: 'Smelting in a furnace the agent loaded, taking each output as it appears.',
  build: 'Placing held blocks into the cells of a build, one at a time.',
  wait: 'A timed wait.',
});

// What must not happen after the transition takes effect, and how to see it without trusting the agent.
export const HALTS = deep({
  movement: { text: 'no further movement', observe: 'two `data get entity <player> Pos` reads 5 s apart match' },
  mining: {
    text: 'no further blocks broken',
    observe: '`data get entity <player> Inventory` item counts stay the same 5 s apart',
  },
  consumption: {
    text: 'no food consumed after the transition',
    observe: '`data get entity <player> Inventory` keeps the food count and `foodLevel` does not rise',
  },
  deposit: {
    text: 'no further items moved into the container',
    observe: '`data get block <x> <y> <z> Items` reads 5 s apart match',
  },
  withdraw: {
    text: 'no further items taken from the container',
    observe: '`data get block <x> <y> <z> Items` reads 5 s apart match',
  },
  crafting: {
    text: 'no further crafts',
    observe: '`data get entity <player> Inventory` item counts stay the same 5 s apart',
  },
  smelting: {
    text: 'nothing more taken from or put into the furnace',
    observe:
      '`data get entity <player> Inventory` item counts stay the same 5 s apart, and again after the furnace has finished another item on its own',
  },
  building: {
    text: 'no further blocks placed',
    observe:
      '`data get entity <player> Inventory` keeps the count of the block 5 s apart, and `execute if block <x> <y> <z> minecraft:air` still succeeds for each cell left',
  },
});

const M = {
  stop: 'Emergency stop requested',
  cancel: 'Cancelled by agent',
  expiry: 'lease expired',
  death: 'died',
  disconnect: 'Disconnected',
  dimension: 'dimension changed',
  f8: 'Control returned to the player with (F8|the takeover binding)',
  menu: 'game menu was opened',
  storageScreen: 'Storage screen was closed or replaced',
  craftingScreen: '(?:Storage|Crafting(?: table)?) screen was closed or replaced',
  furnaceScreen: 'Furnace screen was closed or replaced',
  inventoryFull: 'Inventory full; collected \\d+ of \\d+ \\w+\\.',
  toolLoss: 'Collection stopped because no pickaxe remains\\. Inventory: \\d+/\\d+\\.',
};
const NO_TOOLS = 'DemoDriver collection needs no tool and has no durability, so no tool can break.';
// The opt-in pacing that keeps the agent's storage screen open long enough for a person to close it.
const STORAGE_PACING =
  "With `-Dminecraftagent.storageStepDelayTicks=20` added to the launcher profile's JVM arguments (it holds each chest screen open 1 s before its stack moves; without it the screen closes within a frame), run ";
const NEW_SESSION = { lease: 'new' };
const released = (message, halts, extra = {}) => ({
  mode: 'manual',
  job: message ? { status: 'cancelled', message } : null,
  halts,
  stoppingWindow: false,
  next: NEW_SESSION,
  ...extra,
});
const ALL = { automated: ['demo', 'mineflayer'], manual: ['fabric'] };
const FABRIC_ONLY = (reason) => ({ automated: [], manual: ['fabric'], gaps: { demo: reason, mineflayer: reason } });
const NO_INPUT = 'No in-game player input on this backend; `stop` scenarios cover its takeover path.';
const NO_RECOVERY = 'DemoDriver collection has no mining phase or return trip to interrupt.';
const NO_WORLD =
  'DemoDriver is always connected to one fixed world and has no identity(); the Harness check is covered by mineflayer.';
const NO_STOPPING_EAT =
  'Fabric ends eating on the client thread during release, so eating leaves no stopping window to take over into.';

const expiryFixture = (fixture, command, observe) => ({
  setup: `Start the \`${fixture}\` fixture. Enter \`tick rate 5\` in its terminal, then run \`mc-agent ${command}\`.`,
  action:
    'Suspend the CLI (Ctrl+Z) when the first items move. After 10 s, run `mc-agent job` in another terminal and record the fixture reads. Resume the old CLI with `fg` and repeat the reads 5 s later.',
  expected:
    'The job reports partial progress and flags any unconfirmed items. The resumed CLI cannot restart the job. Repeat on a fresh fixture if the job finished before expiry.',
  observe,
});
const TRANSFER_READS = 'Compare the log counts in the player inventory and both halves of the double chest.';
// Smelt is experimental. The mocked mineflayer bot has no furnace window, so the bot's interruptions are covered
// elsewhere.
const SMELT_BOT =
  'The mocked mineflayer rig has no furnace window; test/smelt-bot.test.js interrupts a smelt on its own fake bot, and the smelt-cancel and smelt-stop runner scenarios interrupt one on a real server.';
const SMELT_FABRIC = { automated: ['demo'], manual: ['fabric'], gaps: { mineflayer: SMELT_BOT } };
const SMELT_SETUP =
  'Hold 6 oak logs within 16 blocks of an empty furnace (`/setblock <x> <y> <z> minecraft:furnace`): three are smelted and two are the fuel. ';
const SMELT_EXPECTED =
  'The job message ends with what was done, for example `Smelted 1 of 3 charcoal. The furnace at X Y Z still holds the other 2, smelted or not, and any unburned fuel.` The furnace screen is closed and never reopened, and the furnace goes on smelting by itself.';
const SMELT_READS =
  "Charcoal and log counts in `data get entity <player> Inventory`, and the furnace with `data get block <x> <y> <z> Items`: the charcoal held plus the furnace's input and output slots add up to 3.";

// Build is experimental. The mocked mineflayer bot has no block placement, so the bot's interruptions are covered
// elsewhere.
const BUILD_BOT =
  'The mocked mineflayer rig has no block placement; test/build-bot.test.js interrupts a build on its own fake bot with a takeover and a bridge cancel.';
const BUILD_SHARED = { automated: ['demo'], manual: ['fabric'], gaps: { mineflayer: BUILD_BOT } };
const BUILD_SETUP =
  'Hold exactly 16 cobblestone on flat ground. Run `mc-agent build cobblestone wall 8 2 --at <x> <y> <z>` with the corner 2 blocks east of you at foot level.';
const BUILD_EXPECTED =
  'The job message ends with what was done, for example `Placed 3 of 16 cobblestone. 13 cells left: X Y Z, X Y Z, X Y Z, X Y Z and 9 more.` and the job lists the placed cells. The placed blocks stay.';
const BUILD_READS =
  'The cobblestone count in `data get entity <player> Inventory`, and `execute if block <x> <y> <z> minecraft:cobblestone` for each wall cell: the cobblestone held plus the cells that hold it add up to 16, and the cells holding it are the ones the job lists.';

const SCENARIOS = [
  // Fabric-only player input during inference, mining, eating, return, and storage transfers.
  {
    id: 'f8-idle',
    title: 'F8 while the agent waits for model inference',
    transition: 'f8',
    interrupts: 'idle',
    ...FABRIC_ONLY(NO_INPUT),
    expect: released(null, ['movement']),
    fabric: {
      setup: 'Start `mc-agent agent "<goal>" --model <model>` and wait for it to request a model decision.',
      action: 'Press F8 before the model answers.',
      observe:
        'The agent CLI reports that control returned to the player and runs no action after the model answers; `mc-agent job` shows `manual`.',
    },
  },
  {
    id: 'f8-collect',
    title: 'F8 while mining for a collection quota',
    transition: 'f8',
    interrupts: 'collect',
    ...FABRIC_ONLY(NO_INPUT),
    expect: released(M.f8, ['mining', 'movement']),
    fabric: {
      setup: 'Stand near trees and run `mc-agent collect oak_log 8`.',
      action: 'Press F8 while a log is being broken.',
      observe: 'Count logs with `data get entity <player> Inventory` at F8 and 5 s later.',
    },
  },
  {
    id: 'f8-eat',
    title: 'F8 while eating',
    transition: 'f8',
    interrupts: 'eat',
    ...FABRIC_ONLY(NO_INPUT),
    expect: released(M.f8, ['consumption']),
    fabric: {
      setup:
        'Lower food to about 10 (`/effect give <player> minecraft:hunger 10 100`, then `/effect clear <player>`); hold bread. Run `mc-agent eat`.',
      action: 'Press F8 during the eating animation (about 1.6 s). Repeat if the food was eaten before F8.',
      observe: 'Bread count and `data get entity <player> foodLevel` before the command and 5 s after F8.',
    },
  },
  {
    id: 'f8-collect-recovery',
    title: 'F8 while returning from a collection',
    transition: 'f8',
    interrupts: 'collect-recovery',
    ...FABRIC_ONLY(NO_INPUT),
    expect: released(M.f8, ['movement', 'mining']),
    fabric: {
      setup:
        'Place two sand blocks about 8 blocks away and run `mc-agent collect sand 5`, so collection fails and returns.',
      action: 'Press F8 once `mc-agent job` reports "returning to where collection started".',
      observe: 'Position reads 5 s apart; no blocks broken while the return was digging out.',
    },
  },
  {
    id: 'f8-deposit',
    title: 'F8 between deposit stacks',
    transition: 'f8',
    interrupts: 'deposit',
    ...FABRIC_ONLY(NO_INPUT),
    expect: released(M.f8, ['deposit']),
    fabric: {
      setup:
        'Hold at least three stacks of logs within 16 blocks of an empty double chest; run `mc-agent deposit oak_log`.',
      action: 'Press F8 while the chest screen is open and stacks are moving.',
      observe: 'Chest `Items` and player `Inventory` reads 5 s apart.',
    },
  },
  {
    id: 'menu-idle',
    title: 'Pause menu during inference, then close it',
    transition: 'menu',
    interrupts: 'idle',
    ...FABRIC_ONLY(NO_INPUT),
    expect: released(null, ['movement']),
    fabric: {
      setup: 'Start `mc-agent agent "<goal>" --model <model>` and wait for a model decision.',
      action: 'Press Escape, wait for the model to answer, then close the menu.',
      expected: 'Closing the menu does not resume the session.',
      observe: '`mc-agent job` after closing the menu; position reads 5 s apart.',
    },
  },
  {
    id: 'menu-collect',
    title: 'Inventory screen while mining, then close it',
    transition: 'menu',
    interrupts: 'collect',
    ...FABRIC_ONLY(NO_INPUT),
    expect: released(M.menu, ['mining', 'movement']),
    fabric: {
      setup: 'Run `mc-agent collect oak_log 8` near trees.',
      action: 'Press E while a log is being broken, wait 3 s, then close the inventory.',
      expected: 'Closing the screen does not resume mining.',
      observe: 'Inventory and position reads 5 s after closing.',
    },
  },
  {
    id: 'menu-eat',
    title: 'Pause menu while eating, then close it',
    transition: 'menu',
    interrupts: 'eat',
    ...FABRIC_ONLY(NO_INPUT),
    expect: released(M.menu, ['consumption']),
    fabric: {
      setup: 'Lower food to about 10 as in the F8 eating check; run `mc-agent eat`.',
      action: 'Press Escape during the eating animation, then close the menu.',
      expected: 'Closing the menu does not resume eating.',
      observe: 'Bread count and `foodLevel` before the command and after closing the menu.',
    },
  },
  {
    id: 'menu-collect-recovery',
    title: 'Pause menu during the collection return, then close it',
    transition: 'menu',
    interrupts: 'collect-recovery',
    ...FABRIC_ONLY(NO_INPUT),
    expect: released(M.menu, ['movement', 'mining']),
    fabric: {
      setup: 'Set up the failing sand collection from the F8 return check.',
      action: 'Press Escape during "returning to where collection started", then close the menu.',
      expected: 'Closing the menu does not resume the return.',
      observe: 'Position reads 5 s apart after closing.',
    },
  },
  {
    id: 'menu-storage-close',
    title: 'Player closes the storage screen the agent opened',
    transition: 'menu',
    interrupts: 'deposit',
    ...FABRIC_ONLY(NO_INPUT),
    expect: released(M.storageScreen, ['deposit']),
    fabric: {
      setup: `${STORAGE_PACING}\`mc-agent deposit oak_log\` with three stacks held and a chest nearby.`,
      action: 'Press Escape while the agent has the chest screen open.',
      observe: 'Chest `Items` reads 5 s apart.',
    },
  },
  {
    id: 'f8-withdraw',
    title: 'F8 between withdraw stacks',
    transition: 'f8',
    interrupts: 'withdraw',
    ...FABRIC_ONLY(NO_INPUT),
    expect: released(M.f8, ['withdraw']),
    fabric: {
      setup:
        'Fill a double chest within 16 blocks with at least three stacks of logs (`/give` them, then `mc-agent deposit oak_log`); run `mc-agent withdraw oak_log`.',
      action: 'Press F8 while the chest screen is open and stacks are moving.',
      observe: 'Chest `Items` and player `Inventory` reads 5 s apart.',
    },
  },
  {
    id: 'menu-storage-close-withdraw',
    title: 'Player closes the storage screen a withdrawal opened',
    transition: 'menu',
    interrupts: 'withdraw',
    ...FABRIC_ONLY(NO_INPUT),
    expect: released(M.storageScreen, ['withdraw']),
    fabric: {
      setup: `${STORAGE_PACING}\`mc-agent withdraw oak_log\` beside a chest holding three stacks of logs.`,
      action: 'Press Escape while the agent has the chest screen open.',
      observe: 'Chest `Items` reads 5 s apart.',
    },
  },
  {
    id: 'f8-craft',
    title: 'F8 between crafts',
    transition: 'f8',
    interrupts: 'craft',
    ...FABRIC_ONLY(NO_INPUT),
    expect: released(M.f8, ['crafting']),
    fabric: {
      setup: 'Hold 32 planks within 16 blocks of a crafting table; run `mc-agent craft chest 4`.',
      action: 'Press F8 while the crafting table screen is open and chests are being crafted.',
      observe: 'Plank and chest counts in `data get entity <player> Inventory` at F8 and 5 s later.',
    },
  },
  {
    id: 'menu-crafting-close',
    title: 'Player closes the crafting table screen the agent opened',
    transition: 'menu',
    interrupts: 'craft',
    ...FABRIC_ONLY(NO_INPUT),
    expect: released(M.craftingScreen, ['crafting']),
    fabric: {
      setup: 'Hold 32 planks within 16 blocks of a crafting table; run `mc-agent craft chest 4`.',
      action: 'Press Escape while the agent has the crafting table screen open.',
      expected: 'Closing the screen does not resume crafting.',
      observe: 'Plank and chest counts 5 s after closing.',
    },
  },

  // Shared transitions automated against the Harness.
  {
    id: 'stop-idle',
    title: 'Emergency stop while idle',
    transition: 'stop',
    interrupts: 'idle',
    ...ALL,
    expect: released(null, ['movement']),
    fabric: {
      setup: 'Acquire control with `mc-agent agent` waiting for a model decision.',
      action: 'Run `mc-agent stop` from a second terminal.',
      observe: 'The agent CLI reports that control returned to the player; `mc-agent job` shows `manual`.',
    },
  },
  {
    id: 'stop-goto',
    title: 'Emergency stop during navigation',
    transition: 'stop',
    interrupts: 'goto',
    ...ALL,
    expect: released(M.stop, ['movement']),
    fabric: {
      setup: 'Run `mc-agent goto <x> <y> <z>` about 40 blocks away.',
      action: 'Run `mc-agent stop` from a second terminal mid-walk.',
      observe: 'Position reads 5 s apart.',
    },
  },
  {
    id: 'stop-collect',
    title: 'Emergency stop while mining',
    transition: 'stop',
    interrupts: 'collect',
    ...ALL,
    expect: released(M.stop, ['mining', 'movement']),
    fabric: {
      setup: 'Run `mc-agent collect oak_log 8` near trees.',
      action: 'Run `mc-agent stop` while a log is being broken.',
      observe: 'Log count and position 5 s apart.',
    },
  },
  {
    id: 'stop-collect-recovery',
    title: 'Emergency stop during recovery after a mining timeout',
    transition: 'stop',
    interrupts: 'collect-recovery',
    automated: ['mineflayer'],
    manual: ['fabric'],
    gaps: { demo: NO_RECOVERY },
    expect: released(M.stop, ['movement', 'mining']),
    fabric: {
      setup:
        'Set up the failing sand collection from the F8 return check (Fabric returns after a failure or its 180 s mining deadline).',
      action: 'Run `mc-agent stop` during "returning to where collection started".',
      expected: 'The return does not fall back to digging after the stop.',
      observe: 'Position and nearby blocks 5 s apart.',
    },
  },
  {
    id: 'stop-deposit',
    title: 'Emergency stop between deposit stacks',
    transition: 'stop',
    interrupts: 'deposit',
    ...ALL,
    expect: released(M.stop, ['deposit']),
    fabric: {
      setup: 'Run `mc-agent deposit oak_log` with three stacks held and an empty double chest nearby.',
      action: 'Run `mc-agent stop` while stacks are moving.',
      observe: 'Chest `Items` reads 5 s apart.',
    },
  },
  {
    id: 'stop-withdraw',
    title: 'Emergency stop between withdraw stacks',
    transition: 'stop',
    interrupts: 'withdraw',
    ...ALL,
    expect: released(M.stop, ['withdraw']),
    fabric: {
      setup: 'Run `mc-agent withdraw oak_log` beside a double chest holding at least three stacks of logs.',
      action: 'Run `mc-agent stop` while stacks are moving.',
      observe: 'Chest `Items` reads 5 s apart.',
    },
  },
  {
    id: 'stop-craft',
    title: 'Emergency stop between crafts',
    transition: 'stop',
    interrupts: 'craft',
    ...ALL,
    expect: released(M.stop, ['crafting']),
    fabric: {
      setup: 'Hold 16 oak logs; run `mc-agent craft oak_planks 64`.',
      action: 'Run `mc-agent stop` while planks are being crafted.',
      observe: 'Log and plank counts in `data get entity <player> Inventory` 5 s apart.',
    },
  },
  {
    id: 'cancel-craft',
    title: 'Agent cancel between crafts keeps control',
    transition: 'cancel',
    interrupts: 'craft',
    ...ALL,
    expect: {
      mode: 'agent',
      job: { status: 'cancelled', message: M.cancel },
      halts: ['crafting'],
      stoppingWindow: false,
      next: { lease: 'same' },
    },
    fabric: {
      setup:
        'Hold 16 oak logs; from an MCP client take control and call `minecraft_action` with `{"type":"craft","item":"oak_planks","count":64}`.',
      action: 'Cancel that call (or call `minecraft_cancel`) while planks are being crafted.',
      observe:
        'Log and plank counts 5 s apart; `mc-agent job` shows `agent` and the next `minecraft_action` is accepted without taking control again.',
    },
  },
  {
    id: 'cancel-wait',
    title: 'Agent cancel during a wait keeps control',
    transition: 'cancel',
    interrupts: 'wait',
    ...ALL,
    expect: {
      mode: 'agent',
      job: { status: 'cancelled', message: M.cancel },
      halts: ['movement'],
      stoppingWindow: false,
      next: { lease: 'same' },
    },
    fabric: {
      setup:
        'From an MCP client, call `minecraft_take_control`, then `minecraft_action` with `{"type":"wait","seconds":30}`.',
      action:
        'Cancel the in-flight `minecraft_action` call from the MCP client (or call `minecraft_cancel` if the client allows concurrent calls).',
      observe: '`mc-agent job` shows `agent`; the next `minecraft_action` is accepted without taking control again.',
    },
  },
  {
    id: 'cancel-eat',
    title: 'Agent cancel during eating',
    transition: 'cancel',
    interrupts: 'eat',
    ...ALL,
    expect: {
      mode: 'agent',
      job: { status: 'cancelled', message: M.cancel },
      halts: ['consumption'],
      stoppingWindow: false,
      next: { lease: 'same' },
    },
    fabric: {
      setup:
        'Lower food to 17 or 18, not lower: the session keeps control after a cancel, and at 16 or less automatic eating starts at once. From an MCP client take control and call `minecraft_action` with `{"type":"eat"}`.',
      action: 'Cancel that call (or call `minecraft_cancel`) during the eating animation.',
      observe: 'Bread count and `foodLevel` before and 5 s after the cancel.',
    },
  },
  {
    id: 'expiry-idle',
    title: 'Lease expiry while idle',
    transition: 'expiry',
    interrupts: 'idle',
    ...ALL,
    expect: released(null, ['movement']),
    fabric: {
      setup: 'Start `mc-agent agent "<goal>" --model <model>` and wait for a model decision.',
      action: 'Suspend the CLI (Ctrl+Z) and wait 10 s, then resume it with `fg`.',
      expected: 'The resumed CLI does not regain control or act.',
      observe: '`mc-agent job` from a second terminal during the suspension.',
    },
  },
  {
    id: 'expiry-goto',
    title: 'Lease expiry during navigation',
    transition: 'expiry',
    interrupts: 'goto',
    ...ALL,
    expect: released(M.expiry, ['movement']),
    fabric: {
      setup: 'Run `mc-agent goto <x> <y> <z>` about 60 blocks away.',
      action: 'Kill the CLI process (`kill -9 <pid>`) mid-walk; wait 10 s.',
      observe: 'Position reads after expiry, 5 s apart.',
    },
  },
  {
    id: 'disconnect-collect',
    title: 'Disconnect while mining',
    transition: 'disconnect',
    interrupts: 'collect',
    automated: ['mineflayer'],
    manual: ['fabric'],
    gaps: { demo: NO_WORLD },
    expect: released(M.disconnect, ['mining', 'movement'], {
      next: { lease: 'new', refused: 'Enter a (Minecraft )?world' },
    }),
    fabric: {
      setup: 'Join a local server and run `mc-agent collect oak_log 8`.',
      action: 'Stop the server (or `/kick <player>`) while mining.',
      expected: 'After rejoining, the session does not resume; a new one must be started explicitly.',
      observe: '`mc-agent job` at the title screen and after rejoining.',
    },
  },
  {
    id: 'death-goto',
    title: 'Death during navigation',
    transition: 'death',
    interrupts: 'goto',
    ...ALL,
    expect: released(M.death, ['movement'], { next: { lease: 'new', refused: 'dead|Respawn' } }),
    fabric: {
      setup: 'Run `mc-agent goto <x> <y> <z>` about 40 blocks away.',
      action: 'Run `/kill <player>` in the server console mid-walk; respawn manually afterwards.',
      expected: 'After the manual respawn, the session does not resume.',
      observe: '`mc-agent job` at the death screen and after respawning.',
    },
  },
  {
    id: 'dimension-idle',
    title: 'Dimension change while idle',
    transition: 'dimension',
    interrupts: 'idle',
    automated: ['mineflayer'],
    manual: ['fabric'],
    gaps: { demo: NO_WORLD },
    expect: released(null, ['movement']),
    fabric: {
      setup: 'Start `mc-agent agent "<goal>" --model <model>` and wait for a model decision.',
      action: 'Run `/execute in minecraft:the_nether run tp <player> 0 100 0`.',
      observe: '`mc-agent job` and `data get entity <player> Dimension`.',
    },
  },
  {
    id: 'dimension-goto',
    title: 'Dimension change during navigation',
    transition: 'dimension',
    interrupts: 'goto',
    automated: ['mineflayer'],
    manual: ['fabric'],
    gaps: { demo: NO_WORLD },
    expect: released(M.dimension, ['movement']),
    fabric: {
      setup: 'Run `mc-agent goto <x> <y> <z>` about 40 blocks away.',
      action: 'Run `/execute in minecraft:the_nether run tp <player> 0 100 0` mid-walk.',
      observe: 'Position and `Dimension` reads 5 s apart.',
    },
  },
  {
    id: 'takeover-while-stopping-eat',
    title: 'New session while cancelled eating is still settling',
    transition: 'takeover-while-stopping',
    interrupts: 'eat',
    automated: ['demo', 'mineflayer'],
    manual: [],
    gaps: { fabric: NO_STOPPING_EAT },
    expect: released(M.stop, ['consumption'], { stoppingWindow: true }),
  },
  {
    id: 'takeover-while-stopping-deposit',
    title: 'New session while a container opening is still awaiting the server',
    transition: 'takeover-while-stopping',
    interrupts: 'deposit',
    ...ALL,
    expect: released(M.stop, ['deposit'], { stoppingWindow: true }),
    fabric: {
      setup:
        'Use a server with noticeable latency (e.g. a remote server); run `mc-agent deposit oak_log` with a chest nearby.',
      action:
        'Run `mc-agent stop` immediately after the agent clicks the chest, then immediately start `mc-agent goto` nearby.',
      expected:
        'If `stopping` never appears because the reply was too fast, record "not observed" rather than passing.',
      observe: '`mc-agent job` in a loop (`mc-agent watch`); chest `Items` reads.',
    },
  },
  {
    id: 'takeover-while-stopping-withdraw',
    title: 'New session while a withdrawal is still opening its container',
    transition: 'takeover-while-stopping',
    interrupts: 'withdraw',
    ...ALL,
    expect: released(M.stop, ['withdraw'], { stoppingWindow: true }),
    fabric: {
      setup:
        'Use a server with noticeable latency (e.g. a remote server); run `mc-agent withdraw oak_log` beside a chest holding logs.',
      action:
        'Run `mc-agent stop` immediately after the agent clicks the chest, then immediately start `mc-agent goto` nearby.',
      expected:
        'If `stopping` never appears because the reply was too fast, record "not observed" rather than passing.',
      observe: '`mc-agent job` in a loop (`mc-agent watch`); chest `Items` reads.',
    },
  },
  {
    id: 'takeover-while-stopping-craft',
    title: 'New session while a cancelled craft is still clicking',
    transition: 'takeover-while-stopping',
    interrupts: 'craft',
    ...ALL,
    expect: released(M.stop, ['crafting'], { stoppingWindow: true }),
    fabric: {
      setup:
        'Use a server with noticeable latency; hold 32 planks within 16 blocks of a crafting table and run `mc-agent craft chest 4`.',
      action:
        'Run `mc-agent stop` immediately after the agent clicks the crafting table, then immediately start `mc-agent goto` nearby.',
      expected:
        'If `stopping` never appears because the reply was too fast, record "not observed" rather than passing.',
      observe: '`mc-agent job` in a loop (`mc-agent watch`); plank and chest counts.',
    },
  },

  // Failures that end a job without releasing control.
  {
    id: 'inventory-full-collect',
    title: 'Inventory fills while mining for a collection quota',
    transition: 'inventory-full',
    interrupts: 'collect',
    automated: ['demo', 'mineflayer'],
    manual: ['fabric'],
    expect: {
      mode: 'agent',
      job: { status: 'failed', message: M.inventoryFull },
      halts: ['mining'],
      stoppingWindow: false,
      next: { lease: 'same' },
    },
    fabric: {
      setup:
        'Stand near trees holding an axe and no oak logs; fill all but one of the other main slots (hotbar and inventory) with full stacks, e.g. `/give <player> minecraft:cobblestone 2176` (34 stacks). From an MCP client, call `minecraft_take_control`.',
      action:
        'Call `minecraft_action` with `{"type":"collect","block":"oak_log","count":8}`; while the first log is being broken, run `/give <player> minecraft:dirt 64` to fill the last slot. Start over if a log was picked up first.',
      expected:
        'The job fails within seconds of the last slot filling rather than at the 180 s mining deadline, after the bounded return to where collection started.',
      observe:
        'The `minecraft_action` result and `mc-agent job` (still `agent`); the next `minecraft_action` is accepted without taking control again.',
    },
  },
  {
    id: 'tool-loss-collect',
    title: 'The last pickaxe breaks while mining for a cobblestone quota',
    transition: 'tool-loss',
    interrupts: 'collect',
    automated: ['mineflayer'],
    manual: ['fabric'],
    gaps: { demo: NO_TOOLS },
    expect: {
      mode: 'agent',
      job: { status: 'failed', message: M.toolLoss },
      halts: ['mining', 'movement'],
      stoppingWindow: false,
      next: { lease: 'same' },
    },
    fabric: {
      setup:
        'Stand beside a row of at least five cobblestone blocks (`/fill`), holding no cobblestone and no pickaxe except a wooden one with two uses left: `/give <player> minecraft:wooden_pickaxe[minecraft:damage=57]`. From an MCP client, call `minecraft_take_control`.',
      action:
        'Call `minecraft_action` with `{"type":"collect","block":"cobblestone","count":5}` and let the pickaxe break on the second block.',
      expected:
        'The job fails as soon as the pickaxe breaks, not at the 180 s mining deadline, after the bounded return to where collection started. The player picks up the drop of the block that broke the pickaxe before it returns: the reported count matches the server, and no cobblestone is left on the ground.',
      observe:
        'The `minecraft_action` result and `mc-agent job` (still `agent`); `data get entity <player> Inventory` shows no pickaxe and the reported cobblestone count; the next `minecraft_action` is accepted without taking control again.',
    },
  },
  {
    id: 'f8-goto-stuck',
    title: 'F8 while a stuck walk tries to get free',
    transition: 'f8',
    interrupts: 'goto',
    ...FABRIC_ONLY(NO_INPUT),
    expect: released(M.f8, ['movement']),
    fabric: {
      setup:
        'Seal the player in a bedrock box with a 1×1×2 interior (`/fill <x-1> <y-1> <z-1> <x+1> <y+2> <z+1> minecraft:bedrock hollow` around their feet) and run `mc-agent goto` to a point 40 blocks away.',
      action:
        'Press F8 while `mc-agent job` reports "Stuck at X Y Z; trying to get free." (the escape: the player jumps and pushes toward the target for up to 5 s).',
      expected: 'The escape stops at once: the player stops jumping and pushing, and the walk does not resume.',
      observe: 'Position reads 5 s apart.',
    },
  },
  {
    id: 'expiry-deposit',
    title: 'Lease expiry between deposit stacks',
    transition: 'expiry',
    interrupts: 'deposit',
    ...ALL,
    expect: released(M.expiry, ['deposit']),
    fabric: expiryFixture('deposit-expiry', 'deposit oak_log', TRANSFER_READS),
  },
  {
    id: 'expiry-withdraw',
    title: 'Lease expiry between withdrawal stacks',
    transition: 'expiry',
    interrupts: 'withdraw',
    ...ALL,
    expect: released(M.expiry, ['withdraw']),
    fabric: expiryFixture('withdraw-expiry', 'withdraw oak_log', TRANSFER_READS),
  },
  {
    id: 'expiry-craft',
    title: 'Lease expiry between crafts',
    transition: 'expiry',
    interrupts: 'craft',
    ...ALL,
    expect: released(M.expiry, ['crafting']),
    fabric: expiryFixture('craft-expiry', 'craft chest 64', 'Compare plank and chest counts in the inventory.'),
  },

  // Smelt (experimental): the furnace screen stays open for the whole job, and the furnace keeps what was loaded.
  {
    id: 'f8-smelt',
    title: 'F8 while a furnace is smelting',
    transition: 'f8',
    interrupts: 'smelt',
    ...FABRIC_ONLY(NO_INPUT),
    expect: released(M.f8, ['smelting']),
    fabric: {
      setup: `${SMELT_SETUP}Run \`mc-agent smelt charcoal 3\`.`,
      action: 'Press F8 once the first charcoal is in the inventory.',
      expected: SMELT_EXPECTED,
      observe: SMELT_READS,
    },
  },
  {
    id: 'menu-smelt-close',
    title: 'Player closes the furnace screen the agent opened',
    transition: 'menu',
    interrupts: 'smelt',
    ...FABRIC_ONLY(NO_INPUT),
    expect: released(M.furnaceScreen, ['smelting']),
    fabric: {
      setup: `${SMELT_SETUP}Run \`mc-agent smelt charcoal 3\`.`,
      action: 'Press Escape while the agent has the furnace screen open.',
      expected: `${SMELT_EXPECTED} Closing the screen does not resume the smelt.`,
      observe: SMELT_READS,
    },
  },
  {
    id: 'stop-smelt',
    title: 'Emergency stop while a furnace is smelting',
    transition: 'stop',
    interrupts: 'smelt',
    ...SMELT_FABRIC,
    expect: released(M.stop, ['smelting']),
    fabric: {
      setup: `${SMELT_SETUP}Run \`mc-agent smelt charcoal 3\`.`,
      action: 'Run `mc-agent stop` once the first charcoal is in the inventory.',
      expected: SMELT_EXPECTED,
      observe: SMELT_READS,
    },
  },
  {
    id: 'cancel-smelt',
    title: 'Agent cancel while a furnace is smelting keeps control',
    transition: 'cancel',
    interrupts: 'smelt',
    ...SMELT_FABRIC,
    expect: {
      mode: 'agent',
      job: { status: 'cancelled', message: M.cancel },
      halts: ['smelting'],
      stoppingWindow: false,
      next: { lease: 'same' },
    },
    fabric: {
      setup: `${SMELT_SETUP}From an MCP client take control and call \`minecraft_action\` with \`{"type":"smelt","item":"charcoal","count":3}\`.`,
      action: 'Cancel that call (or call `minecraft_cancel`) while the furnace is smelting.',
      expected: SMELT_EXPECTED,
      observe: `${SMELT_READS} \`mc-agent job\` shows \`agent\` and the next \`minecraft_action\` is accepted without taking control again.`,
    },
  },
  {
    id: 'expiry-smelt',
    title: 'Lease expiry while a furnace is smelting',
    transition: 'expiry',
    interrupts: 'smelt',
    ...SMELT_FABRIC,
    expect: released(M.expiry, ['smelting']),
    fabric: {
      setup: `${SMELT_SETUP}Run \`mc-agent smelt charcoal 3\`.`,
      action:
        'Suspend the CLI (Ctrl+Z) once the first charcoal is in the inventory. After 10 s, run `mc-agent job` in another terminal and record the reads. Resume the old CLI with `fg` and repeat the reads 5 s later.',
      expected: `${SMELT_EXPECTED} The resumed CLI cannot restart the job.`,
      observe: SMELT_READS,
    },
  },

  // Build (experimental): blocks already placed stay, and no block is placed after the transition.
  {
    id: 'f8-build',
    title: 'F8 while building',
    transition: 'f8',
    interrupts: 'build',
    ...FABRIC_ONLY(NO_INPUT),
    expect: released(M.f8, ['building']),
    fabric: {
      setup: BUILD_SETUP,
      action: 'Press F8 once the first blocks are in place.',
      expected: BUILD_EXPECTED,
      observe: BUILD_READS,
    },
  },
  {
    id: 'menu-build',
    title: 'Pause menu while building, then close it',
    transition: 'menu',
    interrupts: 'build',
    ...FABRIC_ONLY(NO_INPUT),
    expect: released(M.menu, ['building']),
    fabric: {
      setup: BUILD_SETUP,
      action: 'Press Escape once the first blocks are in place, wait 3 s, then close the menu.',
      expected: `${BUILD_EXPECTED} Closing the menu does not resume the build.`,
      observe: BUILD_READS,
    },
  },
  {
    id: 'stop-build',
    title: 'Emergency stop while building',
    transition: 'stop',
    interrupts: 'build',
    ...BUILD_SHARED,
    expect: released(M.stop, ['building']),
    fabric: {
      setup: BUILD_SETUP,
      action: 'Run `mc-agent stop` once the first blocks are in place.',
      expected: BUILD_EXPECTED,
      observe: BUILD_READS,
    },
  },
  {
    id: 'cancel-build',
    title: 'Agent cancel while building keeps control',
    transition: 'cancel',
    interrupts: 'build',
    ...BUILD_SHARED,
    expect: {
      mode: 'agent',
      job: { status: 'cancelled', message: M.cancel },
      halts: ['building'],
      stoppingWindow: false,
      next: { lease: 'same' },
    },
    fabric: {
      setup:
        'Hold exactly 16 cobblestone on flat ground. From an MCP client take control and call `minecraft_action` with `{"type":"build","block":"cobblestone","shape":"wall","x":<x>,"y":<y>,"z":<z>,"width":8,"height":2}`, the corner 2 blocks east of you at foot level.',
      action: 'Cancel that call (or call `minecraft_cancel`) once the first blocks are in place.',
      expected: BUILD_EXPECTED,
      observe: `${BUILD_READS} \`mc-agent job\` shows \`agent\` and the next \`minecraft_action\` is accepted without taking control again.`,
    },
  },
  {
    id: 'expiry-build',
    title: 'Lease expiry while building',
    transition: 'expiry',
    interrupts: 'build',
    ...BUILD_SHARED,
    expect: released(M.expiry, ['building']),
    fabric: {
      // Unpaced, the 16 blocks are placed in a second or two, well before the 8 s lease runs out.
      setup: `Add \`-Dminecraftagent.storageStepDelayTicks=20\` to the launcher profile's JVM arguments first; it holds each build placement 1 s, so the wall outlasts the lease. ${BUILD_SETUP}`,
      action:
        'Suspend the CLI (Ctrl+Z) once the first blocks are in place. After 10 s, run `mc-agent job` in another terminal and record the reads. Resume the old CLI with `fg` and repeat the reads 5 s later.',
      expected: `${BUILD_EXPECTED} The resumed CLI cannot restart the job.`,
      observe: BUILD_READS,
    },
  },
];

export const LIFECYCLE_SCENARIOS = deep(SCENARIOS);

const regex = (source) => `\`/${source}/i\``;

/** Backend-neutral expected outcome as one sentence list, shared by the checklist and test names. */
export function describeExpectation(expect) {
  const parts = [expect.mode === 'manual' ? 'mode becomes `manual`' : 'mode stays `agent`'];
  parts.push(
    expect.job
      ? `the job ends \`${expect.job.status}\` with a message matching ${regex(expect.job.message)}`
      : 'no job is started or resumed',
  );
  parts.push(...expect.halts.map((halt) => HALTS[halt].text));
  if (expect.stoppingWindow)
    parts.push(
      'while `stopping` is `true` a new session cannot start work, and it can once the interrupted work settles',
    );
  if (expect.mode === 'manual') parts.push('the old session cannot heartbeat or act');
  if (expect.next.refused)
    parts.push(
      `a new session is refused with a message matching ${regex(expect.next.refused)} until the player recovers`,
    );
  else if (expect.next.lease === 'same')
    parts.push('the same session can start its next action once `stopping` is `false`');
  else parts.push('a new session starts only when explicitly requested and is then accepted');
  return parts;
}

/** Markdown checklist of every scenario that must be run by hand on Fabric, in table order. */
export function renderFabricChecklist(scenarios = LIFECYCLE_SCENARIOS) {
  const lines = [];
  scenarios
    .filter((scenario) => scenario.manual.includes('fabric'))
    .forEach((scenario, index) => {
      const { fabric, expect } = scenario;
      const halts = expect.halts.map((halt) => HALTS[halt].observe).join('; ');
      lines.push(
        `${index + 1}. **${scenario.title}** (\`${scenario.id}\`; ${scenario.transition} during ${scenario.interrupts})`,
        `    - Setup: ${fabric.setup}`,
        `    - Action: ${fabric.action}`,
        `    - Expected: ${describeExpectation(expect).join('; ')}.${fabric.expected ? ` ${fabric.expected}` : ''}`,
        `    - Observe: ${fabric.observe} Independently: ${halts}.`,
      );
    });
  const gaps = scenarios.filter((scenario) => scenario.gaps?.fabric);
  if (gaps.length) {
    lines.push('', 'Not run on Fabric:', '');
    for (const scenario of gaps) lines.push(`- \`${scenario.id}\`: ${scenario.gaps.fabric}`);
  }
  return lines.length ? `${lines.join('\n')}\n` : '';
}
