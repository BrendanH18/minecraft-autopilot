package dev.minecraftagent;

import baritone.api.BaritoneAPI;
import baritone.api.IBaritone;
import baritone.api.Settings;
import baritone.api.pathing.goals.Goal;
import baritone.api.pathing.goals.GoalBlock;
import baritone.api.pathing.goals.GoalNear;
import baritone.api.utils.input.Input;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import java.io.IOException;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import net.minecraft.block.Block;
import net.minecraft.client.MinecraftClient;
import net.minecraft.client.gui.screen.DeathScreen;
import net.minecraft.client.gui.screen.GameMenuScreen;
import net.minecraft.client.gui.screen.Screen;
import net.minecraft.client.gui.screen.ingame.AbstractInventoryScreen;
import net.minecraft.client.network.ClientPlayerEntity;
import net.minecraft.client.option.KeyBinding;
import net.minecraft.client.world.ClientWorld;
import net.minecraft.component.DataComponentTypes;
import net.minecraft.entity.ItemEntity;
import net.minecraft.entity.mob.HostileEntity;
import net.minecraft.item.Item;
import net.minecraft.item.ItemStack;
import net.minecraft.registry.Registries;
import net.minecraft.registry.tag.ItemTags;
import net.minecraft.screen.slot.SlotActionType;
import net.minecraft.text.Text;
import net.minecraft.util.Hand;
import net.minecraft.util.Identifier;
import net.minecraft.util.WorldSavePath;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Vec3d;

/** State, player access, and Baritone commands are confined to Minecraft's thread. */
public final class AgentController {
    private static final Set<String> SAFE_FOOD = Set.of(
            "bread",
            "apple",
            "golden_carrot",
            "carrot",
            "baked_potato",
            "cooked_beef",
            "cooked_porkchop",
            "cooked_chicken",
            "cooked_mutton",
            "cooked_rabbit",
            "cooked_cod",
            "cooked_salmon",
            "melon_slice",
            "beetroot");
    private static final Map<String, String> COLLECT_DROPS = Map.ofEntries(
            Map.entry("oak_log", "oak_log"),
            Map.entry("birch_log", "birch_log"),
            Map.entry("spruce_log", "spruce_log"),
            Map.entry("jungle_log", "jungle_log"),
            Map.entry("acacia_log", "acacia_log"),
            Map.entry("dark_oak_log", "dark_oak_log"),
            Map.entry("cherry_log", "cherry_log"),
            Map.entry("mangrove_log", "mangrove_log"),
            Map.entry("dirt", "dirt"),
            Map.entry("cobblestone", "cobblestone"),
            Map.entry("sand", "sand"));
    private static final String BARITONE_DROP_LOADER = "baritone.api.utils.BlockOptionalMeta$ServerLevelStub";
    private static final String BUILD_STOPPING = "Previous build placement is still awaiting the server.";
    private final MinecraftClient client;
    private final ControlLease lease = new ControlLease();
    private final Map<String, Object> savedSettings = new HashMap<>();
    private final SavedHomes homes;
    private final SavedTasks savedTasks;
    private final FabricStorage storage;
    private final FabricBuilding building;
    private TaskArea taskArea;
    private TaskHarvest harvest;
    final TaskInbox inbox = new TaskInbox(System::nanoTime);
    private final ClientHandoff handoff = new ClientHandoff();
    private ClientWorld taskWorld;
    private ClientPlayerEntity taskPlayer;
    private String controlEpoch = UUID.randomUUID().toString();
    private JsonObject job;
    private JsonObject action;
    private long jobStarted;
    private final ActionTiming timing = new ActionTiming();
    private int targetCount;
    private int collectRequested;
    private BlockPos destination;
    private BlockPos collectStart;
    private boolean returning;
    private CollectionReturn collectionReturn;
    private long returnStarted;
    private boolean settling;
    private long settleStarted;
    private int settleCount;
    private BlockPos settleGoal;
    private ClientWorld controlledWorld;
    private ClientPlayerEntity controlledPlayer;
    private boolean previousPauseOnLostFocus;
    private boolean eating;
    private long eatStarted;
    private int foodCountBefore;
    private int foodSlot = -1;
    private int previousSlot = -1;
    private boolean recovering;
    private boolean resumeAfterEating;
    private String survivalMessage = "Idle";
    /** Terrain stuck detection for the current walk, and where that walk is headed. */
    private StuckWatch stuckWatch;

    private BlockPos watchedTarget;
    private String messageBeforeEscape;

    public AgentController(MinecraftClient client) {
        this.client = client;
        storage = new FabricStorage(client);
        building = new FabricBuilding(client);
        var directory = RuntimePaths.directory(client.runDirectory.toPath(), System.getenv("MC_AGENT_HOME"));
        homes = new SavedHomes(directory.resolve("homes.json"));
        savedTasks = new SavedTasks(directory.resolve("tasks.json"));
        if (homes.loadFailure() != null) AgentClient.LOGGER.warn("Saved homes unavailable", homes.loadFailure());
    }

    public JsonObject request(String path, JsonObject body) {
        checkControl();
        switch (path) {
            case "/v1/state":
                return snapshot();
            case "/v1/handoff": {
                String operation = string(body, "action");
                if (!operation.equals("preview") && !operation.equals("begin"))
                    return handoff.request(client, string(body, "ticket"), operation);
                if (!focusPaused()) requirePlayable();
                else requireLivingPlayer();
                if (canTakeBack() || storage.pendingOpen() || building.stopping())
                    throw new IllegalStateException("Wait for all activity to stop before handoff.");
                boolean begin = operation.equals("begin");
                if (begin && !controlEpoch.equals(string(body, "controlEpoch")))
                    throw new IllegalStateException("Control changed. Preview again.");
                requireSafeHandoff();
                JsonObject result = handoff.start(client, controlEpoch, begin);
                if (begin) controlEpoch = UUID.randomUUID().toString();
                return result;
            }
            case "/v1/tasks": {
                JsonObject response = inbox.handle(body);
                if ("report".equals(string(body, "action"))) announceTaskResult();
                return response;
            }
            case "/v1/stop":
                release("Emergency stop requested.");
                return ok();
            case "/v1/control": {
                String operation = string(body, "action");
                String id = string(body, "leaseId");
                switch (operation) {
                    case "acquire":
                    case "acquire_task": {
                        if (handoff.active()) throw new IllegalStateException("A server handoff is in progress.");
                        // Switching to a terminal to start the agent unfocuses the game, which opens the pause menu.
                        boolean focusPaused = focusPaused();
                        if (!focusPaused) requirePlayable();
                        else requireLivingPlayer();
                        if (storage.pendingOpen())
                            throw new IllegalStateException("Previous storage opening is still awaiting the server.");
                        if (building.stopping()) throw new IllegalStateException(BUILD_STOPPING);
                        TaskArea area = operation.equals("acquire_task")
                                ? TaskArea.parse(
                                        body.getAsJsonObject("task"),
                                        homes.get(identity()),
                                        TaskHarvest.cell(client.player.getBlockPos()))
                                : null;
                        String ticket = body.has("ticket") ? string(body, "ticket") : null;
                        if (area != null
                                && client.player.squaredDistanceTo(
                                                area.home().x(),
                                                area.home().y(),
                                                area.home().z())
                                        > 4)
                            throw new IllegalStateException("Start within two blocks of the original home.");
                        if (area != null && !controlEpoch.equals(string(body, "controlEpoch")))
                            throw new IllegalStateException("Control changed. Preview again.");
                        inbox.requireApproval(ticket, area != null ? body.getAsJsonObject("task") : null);
                        lease.acquire(id);
                        inbox.acquired(ticket);
                        taskArea = area;
                        storage.restrict(area, inbox.limits());
                        controlledWorld = client.world;
                        controlledPlayer = client.player;
                        previousPauseOnLostFocus = client.options.pauseOnLostFocus;
                        client.options.pauseOnLostFocus = false;
                        if (focusPaused) client.setScreen(null);
                        conservativeSettings();
                        if (area != null) stopMotion();
                        client.player.sendMessage(
                                Text.literal("Minecraft Agent has control. Press F8 to take it back."), true);
                        break;
                    }
                    case "heartbeat":
                        lease.heartbeat(id);
                        break;
                    case "release":
                        lease.require(id);
                        release("Agent session ended.");
                        break;
                    default:
                        throw new IllegalArgumentException("Unknown control operation.");
                }
                return ok();
            }
            case "/v1/actions": {
                lease.require(string(body, "leaseId"));
                requirePlayable();
                if (storage.pendingOpen())
                    throw new IllegalStateException("Previous storage opening is still awaiting the server.");
                if (building.stopping()) throw new IllegalStateException(BUILD_STOPPING);
                if (running()) throw new IllegalStateException("An action is already running. Cancel it first.");
                if (recovering) throw new IllegalStateException("Survival retreat is in progress.");
                return start(body.getAsJsonObject("action"));
            }
            case "/v1/cancel":
                lease.require(string(body, "leaseId"));
                cancel("Cancelled by agent.");
                return ok();
            default:
                throw new IllegalArgumentException("Unknown API endpoint.");
        }
    }

    private JsonObject start(JsonObject requested) {
        String type = string(requested, "type");
        // Validate everything before touching game state.
        BlockPos goal = null;
        int count = 0;
        String block = null;
        double wait = 0;
        Item depositItem = null;
        CraftingRecipes.Recipe recipe = null;
        SmeltingRecipes.Recipe smelt = null;
        List<BlockPos> inspectTargets = null;
        List<BuildingRules.Cell> cells = null;
        switch (type) {
            case "goto":
                goal = new BlockPos(
                        (int) Math.floor(number(requested, "x", -29_999_984, 29_999_984)),
                        (int) Math.floor(number(requested, "y", -64, 320)),
                        (int) Math.floor(number(requested, "z", -29_999_984, 29_999_984)));
                break;
            case "home": {
                JsonObject home = homes.get(identity());
                if (home == null)
                    throw new IllegalStateException(
                            homes.loadFailure() != null
                                    ? homes.loadFailure().getMessage()
                                    : "No usable home is saved for this world, player, and dimension. Use set-home first.");
                goal = new BlockPos(
                        home.get("x").getAsInt(),
                        home.get("y").getAsInt(),
                        home.get("z").getAsInt());
                break;
            }
            case "collect": {
                block = string(requested, "block").replaceFirst("^minecraft:", "");
                if (!COLLECT_DROPS.containsKey(block))
                    throw new IllegalArgumentException("Supported collection targets: " + COLLECT_DROPS.keySet());
                if (block.equals("cobblestone") && !hasPickaxe())
                    throw new IllegalStateException("A pickaxe is required to collect cobblestone.");
                if (taskArea == null && !baritoneDropsReady())
                    throw new IllegalStateException(
                            "Baritone is still loading block data. Try again in a few seconds.");
                double quantity = number(requested, "count", 1, 64);
                if (quantity != Math.floor(quantity)) throw new IllegalArgumentException("count must be an integer.");
                count = (int) quantity;
                break;
            }
            case "wait":
                wait = number(requested, "seconds", 1, 3600);
                break;
            case "deposit":
                depositItem = item(string(requested, "item"));
                // Omitted, it stores every held matching item. Too few held fails the job, as on the bot.
                count = requested.has("count") ? integer(requested, "count", 1, 2304) : 0;
                break;
            case "withdraw":
                depositItem = item(string(requested, "item"));
                // Omitted, it takes every matching item from the chosen container.
                count = requested.has("count") ? integer(requested, "count", 1, 2304) : 0;
                break;
            case "craft": {
                String name = string(requested, "item");
                if (!name.matches("(?:minecraft:)?[a-z0-9_]{1,100}"))
                    throw new IllegalArgumentException("Invalid item identifier.");
                recipe = CraftingRecipes.get(name);
                if (recipe == null)
                    throw new IllegalArgumentException("Not a supported crafting output. Craftable: "
                            + String.join(", ", CraftingRecipes.outputs()));
                count = integer(requested, "count", 1, CraftingRecipes.MAX_COUNT);
                break;
            }
            case "smelt": {
                String name = string(requested, "item");
                if (!name.matches("(?:minecraft:)?[a-z0-9_]{1,100}"))
                    throw new IllegalArgumentException("Invalid item identifier.");
                smelt = SmeltingRecipes.get(name);
                if (smelt == null)
                    throw new IllegalArgumentException("Not a supported smelting output. Smeltable: "
                            + String.join(", ", SmeltingRecipes.outputs()));
                count = integer(requested, "count", 1, SmeltingRecipes.MAX_COUNT);
                break;
            }
            case "inspect_storage":
                if (requested.has("containers")) inspectTargets = containerPositions(requested.get("containers"));
                break;
            case "build": {
                String name = string(requested, "block");
                if (!name.matches("(?:minecraft:)?[a-z0-9_]{1,100}"))
                    throw new IllegalArgumentException("Invalid block identifier.");
                block = name.contains(":") ? name : "minecraft:" + name;
                if (!BuildingRules.isBuildable(block))
                    throw new IllegalArgumentException(BuildingRules.notBuildable(block));
                cells = cells(requested.get("cells"), true);
                break;
            }
            case "inspect_blocks":
                cells = cells(requested.get("cells"), false);
                break;
            case "eat":
            case "set_home":
                break;
            default:
                throw new IllegalArgumentException("Unsupported action: " + type);
        }
        if (taskArea != null) taskArea.requireAction(type, requested, cells);
        harvest = null;
        stopMotion();
        endEating();
        resumeAfterEating = false;
        action = requested.deepCopy();
        job = new JsonObject();
        job.addProperty("id", UUID.randomUUID().toString());
        job.addProperty("type", type);
        job.addProperty("status", "running");
        job.addProperty("message", "Started " + type);
        jobStarted = System.nanoTime();
        // A furnace takes 10 s for each item, so a smelt's budget grows with its count; a build's grows with its cells.
        timing.start(
                jobStarted,
                switch (type) {
                    case "wait" -> (long) (wait * 1e9) + 5_000_000_000L;
                    case "smelt" -> SmeltingRecipes.budgetNanos(count);
                    case "build" -> BuildingRules.budgetNanos(cells.size());
                    case "collect" -> taskArea == null ? 180_000_000_000L : 180_000_000_000L + count * 5_000_000_000L;
                    default -> 180_000_000_000L;
                });
        destination = goal;
        returning = false;
        collectionReturn = null;
        settling = false;
        stuckWatch = null;
        try {
            switch (type) {
                case "set_home": {
                    saveHome();
                    finish("completed", "Saved home in this world and dimension.");
                    break;
                }
                case "goto":
                case "home":
                    BaritoneAPI.getSettings().allowBreak.value = false;
                    baritone().getCustomGoalProcess().setGoalAndPath(travelGoal());
                    break;
                case "collect":
                    targetCount = inventoryCount(COLLECT_DROPS.get(block)) + count;
                    collectRequested = count;
                    collectStart = client.player.getBlockPos();
                    action.addProperty("block", block);
                    if (taskArea != null) {
                        harvest = new TaskHarvest(client, taskArea, count);
                        break;
                    }
                    BaritoneAPI.getSettings().allowBreak.value = true;
                    if (block.equals("cobblestone")) pickaxeInHotbar();
                    baritone().getMineProcess().mineByName(targetCount, "minecraft:" + block);
                    break;
                case "eat":
                    if (client.player.getHungerManager().isNotFull()) {
                        if (!beginEating())
                            finish("failed", "No supported food in inventory, or an inventory screen is open.");
                    } else finish("completed", "Hunger is already full.");
                    break;
                case "wait":
                    break;
                case "deposit":
                    storage.beginDeposit(
                            identity(),
                            depositItem,
                            count,
                            inventoryCount(Registries.ITEM.getId(depositItem).getPath()));
                    break;
                case "withdraw":
                    storage.beginWithdraw(identity(), depositItem, count);
                    break;
                case "craft":
                    storage.beginCraft(identity(), recipe, count);
                    break;
                case "smelt":
                    storage.beginSmelt(identity(), smelt, count);
                    break;
                case "inspect_storage":
                    storage.beginInspect(identity(), inspectTargets);
                    break;
                case "build":
                    building.begin(block, cells, inbox.limits());
                    job.addProperty("message", building.progressMessage());
                    break;
                case "inspect_blocks":
                    job.add("blocks", inspectBlocks(cells));
                    finish("completed", BuildingRules.inspected(cells.size()));
                    break;
            }
        } catch (Exception exception) {
            AgentClient.LOGGER.warn("Job {} failed to start", type, exception);
            finish("failed", JobMessages.failureReason(exception));
        }
        return job.deepCopy();
    }

    private void announceTaskResult() {
        if (client.player != null)
            client.player.sendMessage(Text.literal("Autopilot: " + inbox.status() + " (F7 for details)"), false);
    }

    /** Check on requests as well as ticks, before an old lease can submit more work. */
    private void checkControl() {
        handoff.tick(client);
        if (client.world != taskWorld || client.player != taskPlayer) {
            taskWorld = client.world;
            taskPlayer = client.player;
            controlEpoch = UUID.randomUUID().toString();
            inbox.reset();
        }
        // A queued start has already closed the editor. Its timeout needs an in-game notice too.
        boolean queued = inbox.phase() == TaskInbox.Phase.QUEUED;
        inbox.tick();
        if (queued && inbox.phase() == TaskInbox.Phase.REPORT) announceTaskResult();
        if (inbox.pending()
                && (client.player == null
                        || client.player.isDead()
                        || (client.currentScreen != null && !(client.currentScreen instanceof TaskScreen))))
            inbox.cancel("Task cancelled before takeover.");
        storage.maintain();
        // An interrupted build's report is final once its last placement settles; no new job starts before then.
        String settled = building.maintain(System.nanoTime());
        if (settled != null && job != null && job.get("type").getAsString().equals("build")) {
            job.addProperty("message", settled);
            job.add("placed", building.placedJson());
        }
        if (!lease.active()) return;
        if (lease.expired()) {
            release("Control lease expired; agent stopped responding.");
            return;
        }
        if (inbox.runExpired()) {
            String message = "Task timed out. Check the last action before retrying.";
            inbox.cancel(message);
            release(message);
            announceTaskResult();
            return;
        }
        // Servers can send the death screen before the health update.
        if (client.player == null
                || client.world == null
                || client.player.isDead()
                || client.currentScreen instanceof DeathScreen) {
            release("Disconnected or player died.");
            return;
        }
        if (client.world != controlledWorld || client.player != controlledPlayer) {
            release("World or dimension changed. Start a new session explicitly.");
            return;
        }
        if (taskArea != null && !taskArea.within(TaskHarvest.cell(client.player.getBlockPos()))) {
            release("Reached the task boundary.");
            return;
        }
        if (storage.screenClosedByPlayer()) {
            release(storage.screenName() + " screen was closed or replaced. Control returned to the player.");
            return;
        }
        if (client.isPaused() || (client.currentScreen != null && !storage.ownsScreen())) {
            String screen = client.currentScreen == null
                    ? "pause"
                    : client.currentScreen.getClass().getSimpleName();
            AgentClient.LOGGER.info(
                    "Releasing control: screen {} opened (window focused: {})", screen, client.isWindowFocused());
            release("A game menu was opened (" + screen + "). Control returned to the player.");
        }
    }

    public void tick() {
        checkControl();
        if (!lease.active()) return;
        long now = System.nanoTime();
        // Deadlines are checked before eating, including when consumption never succeeds.
        if (recovering && timing.retreatExpired(now)) {
            stopMotion();
            endEating();
            recovering = false;
            survivalMessage = "Retreat timed out";
            if (running()) finish("failed", "Survival retreat timed out. Check your health and shelter.");
            return;
        }
        if (running() && !recovering && timing.expired(now)) {
            if (returning) finishCollectionReturn(false, "Could not return to the starting point in time.");
            else if (collecting())
                beginReturn(now, CollectionReturn.failed("Collection timed out before reaching the requested quota."));
            else finish("failed", interruptionMessage("Action timed out."));
            return;
        }
        if (eating) {
            // Keep food selected; Baritone is stopped while eating.
            client.player.getInventory().selectedSlot = foodSlot;
            client.options.useKey.setPressed(true);
            if (now - eatStarted > 250_000_000L
                    && (inventoryCountOfSlot(foodSlot) < foodCountBefore
                            || !client.player.getHungerManager().isNotFull())) {
                endEating();
                if (running() && string(action, "type").equals("eat")) finish("completed", "Ate food.");
                else if (resumeAfterEating) resumeMotion();
            } else if (now - eatStarted > 5_000_000_000L) {
                endEating();
                timing.eatingFailed(now);
                if (running() && string(action, "type").equals("eat")) finish("failed", "Eating timed out.");
                else if (resumeAfterEating) resumeMotion();
                survivalMessage = "Could not eat.";
            }
            return;
        }
        // Reflexes run locally every tick, independent of model latency.
        if (client.player.getHungerManager().getFoodLevel() <= 16
                && timing.canAutoEat(now, storage.active() || building.active())
                && beginEating()) {
            resumeAfterEating = running() || recovering;
            if (running()) job.addProperty("message", "Paused to eat.");
            survivalMessage = "Eating";
            return;
        }
        if (client.player.getHealth() <= 8 && !recovering && timing.canRetreat(now)) {
            stopMotion();
            endEating();
            if (storage.active()) {
                String message = storage.interruptionMessage(
                        "Storage action interrupted for survival. Check inventory and storage before retrying.");
                storage.cancel();
                finishWithoutStopping("failed", message);
            }
            if (building.active()) {
                String message =
                        building.interruptionMessage("Build interrupted for survival. Check your health and shelter.");
                building.cancel();
                finishWithoutStopping("failed", message);
            }
            timing.retreatAttempted(now);
            JsonObject home = homes.get(identity());
            if (home != null) {
                destination = new BlockPos(
                        home.get("x").getAsInt(),
                        home.get("y").getAsInt(),
                        home.get("z").getAsInt());
                // Mining can leave the player in a pit; a collection session already permits breaking to get out.
                BaritoneAPI.getSettings().allowBreak.value = taskArea == null && collecting();
                baritone().getCustomGoalProcess().setGoalAndPath(new GoalNear(destination, 1));
                timing.startRetreat(now);
                recovering = true;
                survivalMessage = "Low health: retreating home";
                if (running()) job.addProperty("message", survivalMessage);
            } else {
                survivalMessage = "Low health; no saved shelter. Take control or save a home.";
                if (running()) finish("failed", survivalMessage);
            }
        }
        if (recovering) {
            if (nearDestination()) {
                stopMotion();
                recovering = false;
                survivalMessage = "Retreat ended";
                if (running()) finish("failed", "Action interrupted for survival. Check your health and shelter.");
            }
            return;
        }
        if (!running()) return;
        String type = string(action, "type");
        if (watchNavigation(now, type)) return;
        switch (type) {
            case "goto":
            case "home": {
                // Stopping as soon as the player was near cut Baritone off half way up a step, and momentum carried the
                // player off a home platform (#78). Stopping short of the block is accepted only once Baritone stops.
                Vec3d position = client.player.getPos();
                switch (Arrival.state(
                        Arrival.inBlock(
                                position.x,
                                position.y,
                                position.z,
                                destination.getX(),
                                destination.getY(),
                                destination.getZ()),
                        client.player.isOnGround(),
                        baritone().getCustomGoalProcess().isActive()
                                || baritone().getPathingBehavior().isPathing(),
                        nearDestination(),
                        now - jobStarted > 3_000_000_000L)) {
                    case ARRIVED -> finish("completed", "Reached destination.");
                    case STOPPED -> {
                        // Baritone gave up. Before the walk made any progress the player is likely trapped (a sealed
                        // space, the bottom of a well): one escape attempt first.
                        if (stuckWatch != null
                                && stuckWatch.gaveUp(now, position.x, position.y, position.z)
                                        == StuckWatch.Verdict.ESCAPE) beginEscape(position, destination);
                        else finish("failed", "No path to destination.");
                    }
                    case WALKING -> {}
                }
                break;
            }
            case "collect": {
                if (returning) {
                    if (nearDestination()) finishCollectionReturn(true, "Returned to the starting point.");
                    else if (now - returnStarted > 3_000_000_000L
                            && !baritone().getCustomGoalProcess().isActive()
                            && !baritone().getPathingBehavior().isPathing())
                        finishCollectionReturn(false, "Could not return to the starting point.");
                    break;
                }
                String drop = COLLECT_DROPS.get(string(action, "block"));
                int have = inventoryCount(drop);
                job.addProperty("message", "Inventory: " + have + "/" + targetCount);
                if (have >= targetCount) beginReturn(now, CollectionReturn.quotaReached());
                else if (settling) settleDrop(now, drop, have);
                else if (string(action, "block").equals("cobblestone") && !pickaxeInHotbar()) {
                    // Stop mining at once, but pick up the drop of the block that broke the pickaxe before returning.
                    stopMotion();
                    BaritoneAPI.getSettings().allowBreak.value = false;
                    settling = true;
                    settleStarted = now;
                    settleCount = have;
                    settleGoal = null;
                    settleDrop(now, drop, have);
                }
                // Checked every tick: mining stops as soon as no drop could be picked up, not at the 180 s deadline.
                else if (!hasRoomFor(drop))
                    beginReturn(
                            now,
                            CollectionReturn.failed(InventoryRoom.fullMessage(
                                    have - (targetCount - collectRequested),
                                    collectRequested,
                                    string(action, "block"))));
                else if (harvest != null) {
                    try {
                        if (!harvest.tick(now, have))
                            beginReturn(now, new CollectionReturn(harvest.exhaustionMessage(), true));
                    } catch (RuntimeException e) {
                        beginReturn(now, CollectionReturn.failed(JobMessages.failureReason(e)));
                    }
                } else if (now - jobStarted > 3_000_000_000L
                        && !baritone().getMineProcess().isActive())
                    beginReturn(now, CollectionReturn.noReachableBlocks());
                break;
            }
            case "wait":
                if (now - jobStarted >= action.get("seconds").getAsDouble() * 1e9)
                    finish("completed", "Wait finished.");
                break;
            case "deposit":
            case "withdraw":
            case "craft":
            case "smelt":
            case "inspect_storage": {
                FabricStorage.Result result = storage.tick(now);
                if (result != null) finish(result.success() ? "completed" : "failed", result.message());
                else {
                    // A smelt runs for a long time with its furnace open; its message says how far it is.
                    String progress = storage.progressMessage();
                    if (progress != null) job.addProperty("message", progress);
                }
                break;
            }
            case "build": {
                FabricBuilding.Result result = building.tick(now);
                if (result != null) finish(result.success() ? "completed" : "failed", result.message());
                else if (building.active()) job.addProperty("message", building.progressMessage());
                break;
            }
        }
    }

    /**
     * Terrain stuck detection ({@link StuckWatch}) for goto, home, the collection return and storage walks; a survival
     * retreat has its own budget. Returns true when this tick belongs to the escape.
     */
    private boolean watchNavigation(long now, String type) {
        BlockPos target = navigationTarget(type);
        if (target == null) {
            stuckWatch = null;
            watchedTarget = null;
            return false;
        }
        Vec3d position = client.player.getPos();
        if (stuckWatch == null || !target.equals(watchedTarget)) {
            stuckWatch = new StuckWatch(now, position.x, position.y, position.z);
            watchedTarget = target;
        }
        if (stuckWatch.escaping()) {
            switch (stuckWatch.sample(
                    now, position.x, position.y, position.z, false, client.player.isTouchingWater())) {
                case FREE -> endEscape(type);
                // A short escape can reach a goal under 2 blocks away; the walk's own arrival check then finishes it.
                case STUCK -> {
                    if (Set.of("goto", "home", "collect").contains(type) && nearDestination()) {
                        // A fresh watch next tick: the spent one would report stuck again before arrival is checked.
                        stuckWatch = null;
                        endEscape(type);
                    } else failStuck(type, position);
                }
                default -> pressEscapeKeys(target);
            }
            return true;
        }
        // Breaking a block (the collection return may dig out) and a stopped Baritone are not stalls. Baritone's own
        // block breaking can leave isBreakingBlock() false; the swinging hand shows it (a log under mining fatigue
        // takes about 10 s).
        boolean busy = !baritoneWalking() || client.interactionManager.isBreakingBlock() || client.player.handSwinging;
        if (stuckWatch.sample(now, position.x, position.y, position.z, busy) != StuckWatch.Verdict.ESCAPE) return false;
        beginEscape(position, target);
        return true;
    }

    private BlockPos navigationTarget(String type) {
        return switch (type) {
            case "goto", "home" -> destination;
            case "collect" -> returning ? collectStart : null;
            case "deposit", "withdraw", "craft", "smelt", "inspect_storage" -> storage.navigationTarget();
            default -> null;
        };
    }

    private boolean baritoneWalking() {
        return baritone().getCustomGoalProcess().isActive()
                || baritone().getPathingBehavior().isPathing();
    }

    private void beginEscape(Vec3d position, BlockPos target) {
        messageBeforeEscape = job.get("message").getAsString();
        stopMotion();
        job.addProperty("message", StuckWatch.escapingMessage(position.x, position.y, position.z));
        AgentClient.LOGGER.info("Not making progress toward {}; trying to get free.", target.toShortString());
        pressEscapeKeys(target);
    }

    /** Faces the target and holds jump; forward only in water or onto safe footing. Never breaks or places blocks. */
    private void pressEscapeKeys(BlockPos target) {
        ClientPlayerEntity player = client.player;
        double dx = target.getX() + 0.5 - player.getX();
        double dz = target.getZ() + 0.5 - player.getZ();
        float yaw = (float) (Math.toDegrees(Math.atan2(dz, dx)) - 90);
        player.setYaw(yaw);
        BlockPos ahead = BlockPos.ofFloored(
                player.getX() - Math.sin(Math.toRadians(yaw)),
                player.getY(),
                player.getZ() + Math.cos(Math.toRadians(yaw)));
        boolean forward = player.isTouchingWater()
                || StuckWatch.safeStep(
                        hasCollision(ahead), client.world.getBlockState(ahead).isAir(), hasCollision(ahead.down()));
        client.options.sprintKey.setPressed(false);
        client.options.jumpKey.setPressed(true);
        client.options.forwardKey.setPressed(forward);
    }

    private boolean hasCollision(BlockPos pos) {
        return !client.world
                .getBlockState(pos)
                .getCollisionShape(client.world, pos)
                .isEmpty();
    }

    private void endEscape(String type) {
        stopMotion();
        job.addProperty("message", messageBeforeEscape);
        AgentClient.LOGGER.info("Free again; continuing.");
        switch (type) {
            case "goto", "home" -> {
                BaritoneAPI.getSettings().allowBreak.value = false;
                baritone().getCustomGoalProcess().setGoalAndPath(travelGoal());
            }
            case "collect" -> {
                BaritoneAPI.getSettings().allowBreak.value = taskArea == null;
                baritone().getCustomGoalProcess().setGoalAndPath(new GoalNear(collectStart, 1));
            }
            default -> storage.resumeNavigation();
        }
    }

    private void failStuck(String type, Vec3d position) {
        if (type.equals("collect"))
            finishCollectionReturn(false, StuckWatch.returnStuck(position.x, position.y, position.z));
        else finish("failed", interruptionMessage(StuckWatch.stuck(position.x, position.y, position.z)));
    }

    private boolean beginEating() {
        if (client.currentScreen != null || !client.player.getHungerManager().isNotFull()) return false;
        for (int slot = 0; slot < 36; slot++) {
            ItemStack stack = client.player.getInventory().getStack(slot);
            if (stack.isEmpty()
                    || !stack.contains(DataComponentTypes.FOOD)
                    || !SAFE_FOOD.contains(
                            Registries.ITEM.getId(stack.getItem()).getPath())) continue;
            stopMotion();
            // Eating interrupts any escape; the walk starts a fresh watch once it resumes.
            stuckWatch = null;
            previousSlot = client.player.getInventory().selectedSlot;
            foodSlot = slot < 9 ? slot : previousSlot;
            if (slot >= 9)
                client.interactionManager.clickSlot(
                        client.player.playerScreenHandler.syncId, slot, foodSlot, SlotActionType.SWAP, client.player);
            client.player.getInventory().selectedSlot = foodSlot;
            foodCountBefore = inventoryCountOfSlot(foodSlot);
            client.interactionManager.interactItem(client.player, Hand.MAIN_HAND);
            client.options.useKey.setPressed(true);
            eating = true;
            eatStarted = System.nanoTime();
            return true;
        }
        return false;
    }

    private void endEating() {
        if (!eating) return;
        try {
            client.options.useKey.setPressed(false);
            if (client.player != null
                    && client.player == controlledPlayer
                    && client.world == controlledWorld
                    && client.interactionManager != null) {
                try {
                    client.interactionManager.stopUsingItem(client.player);
                } finally {
                    if (previousSlot >= 0) client.player.getInventory().selectedSlot = previousSlot;
                }
            }
        } finally {
            eating = false;
            foodSlot = -1;
            previousSlot = -1;
        }
    }

    private void resumeMotion() {
        resumeAfterEating = false;
        if (recovering || (running() && Set.of("goto", "home").contains(string(action, "type")))) {
            BaritoneAPI.getSettings().allowBreak.value = taskArea == null && recovering && collecting();
            baritone().getCustomGoalProcess().setGoalAndPath(travelGoal());
        } else if (collecting() && settling) {
            settleGoal = null; // The next tick walks to the drop again.
        } else if (collecting()) {
            BaritoneAPI.getSettings().allowBreak.value = taskArea == null;
            if (returning) baritone().getCustomGoalProcess().setGoalAndPath(new GoalNear(collectStart, 1));
            else if (harvest != null) harvest.resume();
            else {
                if (string(action, "block").equals("cobblestone")) pickaxeInHotbar();
                baritone().getMineProcess().mineByName(targetCount, "minecraft:" + string(action, "block"));
            }
        }
    }

    /** Bounded by {@link DropSettle}; takeover, stop, expiry, death and the collection deadline still end it at once. */
    private void settleDrop(long now, String drop, int have) {
        Item target = Registries.ITEM.get(Identifier.of("minecraft", drop));
        ItemEntity nearest = null;
        for (ItemEntity item : client.world.getEntitiesByClass(
                ItemEntity.class,
                client.player.getBoundingBox().expand(DropSettle.REACH),
                entity -> entity.isAlive() && entity.getStack().isOf(target)))
            if (nearest == null || item.squaredDistanceTo(client.player) < nearest.squaredDistanceTo(client.player))
                nearest = item;
        double distance = nearest == null ? Double.POSITIVE_INFINITY : nearest.distanceTo(client.player);
        switch (DropSettle.step(now - settleStarted, have > settleCount, distance)) {
            case DONE -> beginReturn(now, CollectionReturn.failed("Collection stopped because no pickaxe remains."));
            case WALK -> {
                // Never breaks a block: no pickaxe remains, and the drop lies in the space its block left.
                BlockPos at = nearest.getBlockPos();
                if (!at.equals(settleGoal)) {
                    settleGoal = at;
                    baritone().getCustomGoalProcess().setGoalAndPath(new GoalBlock(at));
                }
            }
            case WAIT -> {}
        }
    }

    /** Mining often digs downward; walk back to the start, breaking blocks if needed, so later navigation is not trapped. */
    private void beginReturn(long now, CollectionReturn reason) {
        stopMotion();
        endEating();
        resumeAfterEating = false;
        settling = false;
        collectionReturn = reason;
        returning = true;
        returnStarted = now;
        timing.start(now, 60_000_000_000L);
        destination = collectStart;
        if (nearDestination()) {
            finishCollectionReturn(true, "At the starting point.");
            return;
        }
        job.addProperty("message", reason.returningMessage());
        BaritoneAPI.getSettings().allowBreak.value = taskArea == null;
        baritone().getCustomGoalProcess().setGoalAndPath(new GoalNear(collectStart, 1));
    }

    private void finishCollectionReturn(boolean returned, String message) {
        int have = inventoryCount(COLLECT_DROPS.get(string(action, "block")));
        CollectionReturn.Outcome outcome = collectionReturn.finish(returned, have, targetCount, message);
        if (outcome.success() && harvest != null && !harvest.confirmed(have - targetCount)) {
            finish("failed", "Harvest inconclusive. Loose logs may have counted. Check the plot and inventory.");
            return;
        }
        finish(outcome.success() ? "completed" : "failed", outcome.message());
    }

    private boolean collecting() {
        return running() && string(action, "type").equals("collect");
    }

    private void stopMotion() {
        baritone().getPathingBehavior().cancelEverything();
        baritone().getInputOverrideHandler().clearAllKeys();
        for (KeyBinding key : List.of(
                client.options.forwardKey,
                client.options.backKey,
                client.options.leftKey,
                client.options.rightKey,
                client.options.jumpKey,
                client.options.sneakKey,
                client.options.sprintKey,
                client.options.attackKey,
                client.options.useKey)) key.setPressed(false);
        if (client.interactionManager != null) client.interactionManager.cancelBlockBreaking();
    }

    private void finishWithoutStopping(String status, String message) {
        job.addProperty("status", status);
        job.addProperty("message", message);
        // A deposit or withdrawal whose container opened names it on every terminal status: items may have moved before
        // a failure or cancel.
        String type = job.get("type").getAsString();
        JsonObject container = type.equals("deposit") || type.equals("withdraw") ? storage.transferContainer() : null;
        if (container != null) job.add("container", container);
        // A build names every cell the server showed its block in, whether it completed, failed or was interrupted.
        JsonArray placed = type.equals("build") ? building.placedJson() : null;
        if (placed != null) job.add("placed", placed);
    }

    private void finish(String status, String message) {
        stopMotion();
        endEating();
        building.cancel();
        storage.cancel();
        finishWithoutStopping(status, message);
    }

    /** The reason a job stopped, with what a storage job or a build had done by then. */
    private String interruptionMessage(String reason) {
        return building.interruptionMessage(storage.interruptionMessage(reason));
    }

    private boolean running() {
        return job != null && job.get("status").getAsString().equals("running");
    }

    private void cancel(String message) {
        message = interruptionMessage(message);
        try {
            stopMotion();
        } finally {
            try {
                endEating();
            } finally {
                try {
                    building.cancel();
                    storage.cancel();
                } finally {
                    resumeAfterEating = false;
                    recovering = false;
                    if (running()) finishWithoutStopping("cancelled", message);
                }
            }
        }
    }

    boolean hasControl() {
        return lease.active();
    }

    boolean canTakeBack() {
        return hasControl() || inbox.pending() || handoff.active();
    }

    SavedTasks.Library taskLibrary() throws IOException {
        var player = client.player;
        var world = client.world;
        var screen = client.currentScreen;
        if (player == null
                || world == null
                || player != taskPlayer
                || world != taskWorld
                || !(screen instanceof TaskScreen)) throw new IOException("World changed. Reopen F7.");
        String id = identity();
        boolean singleplayer = client.getServer() != null;
        var home = homes.get(id);
        int sequence = inbox.sequence();
        return savedTasks.open(
                id,
                singleplayer,
                home,
                () -> client.currentScreen == screen
                        && client.player == player
                        && client.world == world
                        && !player.isDead()
                        && !canTakeBack()
                        && inbox.phase() == TaskInbox.Phase.EDIT
                        && inbox.sequence() == sequence
                        && (client.getServer() != null) == singleplayer
                        && id.equals(identity())
                        && home.equals(homes.get(id)));
    }

    boolean taskHomeWouldMove() {
        requireLivingPlayer();
        var previous = homes.get(identity());
        return previous != null && !previous.equals(position(client.player.getBlockPos()));
    }

    private void saveHome() throws IOException {
        boolean moved = taskHomeWouldMove();
        homes.save(identity(), position(client.player.getBlockPos()));
        // Both F7 and set_home can move home. Discard the previous location's open form only after a successful save.
        if (moved) inbox.reset();
    }

    void saveTaskHome() throws IOException {
        requireLivingPlayer();
        if (client.player != taskPlayer || client.world != taskWorld)
            throw new IOException("World changed. Reopen F7.");
        if (canTakeBack()) throw new IOException("Stop the current task first.");
        try {
            saveHome();
            controlEpoch = UUID.randomUUID().toString();
        } catch (IOException e) {
            throw new IOException("Could not save home.", e);
        }
    }

    String taskHome() {
        requireLivingPlayer();
        var home = homes.get(identity());
        return home == null ? "Home needed" : "Home " + home.get("x") + "," + home.get("y") + "," + home.get("z");
    }

    String taskStatus() {
        if (handoff.active()) return "Server handoff in progress. Follow the terminal instructions.";
        if (inbox.phase() == TaskInbox.Phase.QUEUED) return inbox.status();
        if (!taskActive()) return "";
        if (eating || recovering) return survivalMessage;
        if (running()) return job.get("message").getAsString();
        return inbox.progress().isEmpty() ? "Autopilot is checking the task" : inbox.progress();
    }

    boolean taskActive() {
        return lease.active() && taskArea != null;
    }

    void itemPickup(int item, int collector, int count) {
        if (harvest != null && client.player != null && taskActive())
            harvest.itemPickup(item, count, collector == client.player.getId());
    }

    /** The pause menu and the player's own inventory only ever open from the player's keys during a session. */
    void playerScreenOpened(Screen screen) {
        if (lease.active() && (screen instanceof GameMenuScreen || screen instanceof AbstractInventoryScreen<?>))
            // A readable label: class names are intermediary names (class_433) in the packaged mod.
            release("A game menu was opened (" + (screen instanceof GameMenuScreen ? "pause menu" : "inventory")
                    + "). Control returned to the player.");
    }

    boolean playerStorageInteraction() {
        if (storage.agentOpening() || building.placing()) return true;
        // Navigation opens doors/gates with Baritone's forced use input, not physical player input.
        // Never exempt a click while an agent container opening is unresolved.
        if ((storage.navigating() || building.walking())
                && !storage.pendingOpen()
                && baritone().getInputOverrideHandler().isInputForcedDown(Input.CLICK_RIGHT)) return true;
        boolean pending = storage.pendingOpen();
        if (storage.active() || building.active() || pending)
            release("Player interacted with a block or entity. Control returned to the player.");
        // The vanilla server's ordered acknowledgement disambiguates late opening replies.
        return !pending;
    }

    public void release(String message) {
        handoff.cancel();
        controlEpoch = UUID.randomUUID().toString();
        if (inbox.pending()) inbox.cancel(message);
        else inbox.released(message);
        if (!lease.active()) return; // Do not interfere with manual play or a user's own Baritone session.
        lease.release();
        survivalMessage = message;
        try {
            cancel(message);
        } finally {
            harvest = null;
            taskArea = null;
            storage.restrict(null, TaskLimits.NONE);
            controlledWorld = null;
            controlledPlayer = null;
            client.options.pauseOnLostFocus = previousPauseOnLostFocus;
            restoreSettings();
        }
    }

    /**
     * Baritone 1.11.3 loads drop tables on first use and then joins work scheduled on this client thread, which deadlocks
     * when that first use is a mining command dispatched here. Start the load at client startup so ticks can finish it.
     */
    public static void prepareBaritoneDrops() {
        try {
            Class.forName(BARITONE_DROP_LOADER, true, AgentController.class.getClassLoader());
        } catch (Throwable throwable) {
            AgentClient.LOGGER.warn("Could not preload Baritone block data", throwable);
        }
    }

    private static boolean baritoneDropsReady() {
        try {
            java.lang.reflect.Field field = Class.forName(
                            BARITONE_DROP_LOADER, false, AgentController.class.getClassLoader())
                    .getDeclaredField("registryAccess");
            field.setAccessible(true);
            CompletableFuture<?> loading = (CompletableFuture<?>) field.get(null);
            return loading != null && loading.isDone() && !loading.isCompletedExceptionally();
        } catch (ReflectiveOperationException | RuntimeException exception) {
            AgentClient.LOGGER.warn("Cannot confirm Baritone block data is loaded", exception);
            return false; // Refuse mining rather than risk freezing the game.
        }
    }

    /** home walks into the saved block, which was standable when saved; goto and a survival retreat stop beside it. */
    private Goal travelGoal() {
        return !recovering && running() && string(action, "type").equals("home")
                ? new GoalBlock(destination)
                : new GoalNear(destination, 1);
    }

    private boolean nearDestination() {
        return destination != null && destination.isWithinDistance(client.player.getPos(), 1.75);
    }

    private IBaritone baritone() {
        return BaritoneAPI.getProvider().getPrimaryBaritone();
    }

    private int inventoryCountOfSlot(int slot) {
        return client.player.getInventory().getStack(slot).getCount();
    }

    private boolean hasPickaxe() {
        for (int slot = 0; slot < 36; slot++) {
            ItemStack stack = client.player.getInventory().getStack(slot);
            if (!stack.isEmpty() && stack.isIn(ItemTags.PICKAXES)) return true;
        }
        return false;
    }

    /**
     * Whether collection still has a pickaxe, first moving one from the main inventory into the hotbar, the only slots
     * Baritone mines with. A pickaxe it cannot move yet (an open screen, or eating) still counts; a later tick moves it.
     */
    private boolean pickaxeInHotbar() {
        boolean[] pickaxe = new boolean[HotbarTool.INVENTORY_SLOTS];
        boolean[] empty = new boolean[HotbarTool.INVENTORY_SLOTS];
        boolean any = false;
        for (int slot = 0; slot < HotbarTool.INVENTORY_SLOTS; slot++) {
            ItemStack stack = client.player.getInventory().getStack(slot);
            empty[slot] = stack.isEmpty();
            pickaxe[slot] = !stack.isEmpty() && stack.isIn(ItemTags.PICKAXES);
            any |= pickaxe[slot];
        }
        HotbarTool.Swap swap = HotbarTool.swap(pickaxe, empty, client.player.getInventory().selectedSlot);
        if (swap != null && client.currentScreen == null && !eating)
            client.interactionManager.clickSlot(
                    client.player.playerScreenHandler.syncId,
                    swap.from(),
                    swap.to(),
                    SlotActionType.SWAP,
                    client.player);
        return any;
    }

    private boolean hasRoomFor(String item) {
        Item drop = Registries.ITEM.get(Identifier.of("minecraft", item));
        return InventoryRoom.hasRoom(FabricCrafting.mainSlots(client.player.getInventory(), new ItemStack(drop)));
    }

    private int inventoryCount(String item) {
        Item target = Registries.ITEM.get(Identifier.of("minecraft", item));
        int count = 0;
        for (int i = 0; i < 36; i++) {
            ItemStack stack = client.player.getInventory().getStack(i);
            if (stack.isOf(target)) count += stack.getCount();
        }
        return count;
    }

    private String identity() {
        String world = client.getServer() != null
                ? client.getServer()
                        .getSavePath(WorldSavePath.ROOT)
                        .toAbsolutePath()
                        .normalize()
                        .toString()
                : client.getCurrentServerEntry() != null ? client.getCurrentServerEntry().address : "unknown";
        return (world == null ? "unknown" : world) + "|" + client.player.getUuid() + "|"
                + client.world.getRegistryKey().getValue();
    }

    /** Only the pause menu that Minecraft opened because the window lost focus; other screens mean the player is busy. */
    private boolean focusPaused() {
        return client.player != null
                && client.world != null
                && client.currentScreen instanceof GameMenuScreen
                && !client.isWindowFocused();
    }

    private void requirePlayable() {
        requireLivingPlayer();
        if (client.isPaused() || client.currentScreen != null)
            throw new IllegalStateException("Close the game menu and resume Minecraft first.");
    }

    // The helper sees at most 16 threats. Check the whole area at preview and again on the ticket tick.
    private void requireSafeHandoff() {
        var player = client.player;
        var threats = client.world.getEntitiesByClass(
                HostileEntity.class,
                player.getBoundingBox().expand(5),
                mob -> mob.isAlive() && mob.distanceTo(player) <= 5 && player.canSee(mob));
        if (player.getHealth() < 12 || player.getHungerManager().getFoodLevel() < 7 || !threats.isEmpty())
            throw new IllegalStateException("Move to safety, eat and recover before handoff.");
    }

    private void requireLivingPlayer() {
        if (client.player == null || client.world == null)
            throw new IllegalStateException("Enter a Minecraft world first.");
        if (client.player.isDead() || client.currentScreen instanceof DeathScreen)
            throw new IllegalStateException("Respawn manually first.");
    }

    public JsonObject snapshot() {
        JsonObject state = new JsonObject();
        state.addProperty("controlEpoch", controlEpoch);
        state.addProperty("taskScreen", client.currentScreen instanceof TaskScreen);
        state.addProperty("taskPhase", inbox.phase().name());
        state.addProperty("taskHelper", inbox.connected());
        if (inbox.phase() == TaskInbox.Phase.REPORT) state.addProperty("taskResult", inbox.status());
        state.addProperty("protocol", 1);
        state.addProperty("backend", "fabric");
        state.addProperty("connected", client.player != null && client.world != null);
        state.addProperty("mode", lease.active() ? "agent" : "manual");
        state.addProperty("paused", client.isPaused() || (client.currentScreen != null && !storage.ownsScreen()));
        state.addProperty("focusPaused", focusPaused());
        state.addProperty("survival", survivalMessage);
        state.addProperty("recovering", recovering);
        state.addProperty("stopping", (storage.pendingOpen() && !storage.active()) || building.stopping());
        state.add("job", job == null ? null : job.deepCopy());
        if (client.player != null && client.world != null) {
            state.addProperty("timeOfDay", Math.floorMod(client.world.getTimeOfDay(), 24000L));
            JsonObject player = new JsonObject();
            player.addProperty("name", client.player.getName().getString());
            player.addProperty("uuid", client.player.getUuidAsString());
            player.addProperty("health", client.player.getHealth());
            player.addProperty("hunger", client.player.getHungerManager().getFoodLevel());
            player.addProperty(
                    "dimension", client.world.getRegistryKey().getValue().toString());
            JsonObject coordinates = new JsonObject();
            coordinates.addProperty("x", client.player.getX());
            coordinates.addProperty("y", client.player.getY());
            coordinates.addProperty("z", client.player.getZ());
            player.add("position", coordinates);
            state.add("player", player);
            JsonArray inventory = new JsonArray();
            for (int i = 0; i < 36; i++) {
                ItemStack stack = client.player.getInventory().getStack(i);
                if (stack.isEmpty()) continue;
                JsonObject item = new JsonObject();
                item.addProperty("slot", i);
                item.addProperty("name", Registries.ITEM.getId(stack.getItem()).toString());
                item.addProperty("count", stack.getCount());
                inventory.add(item);
            }
            state.add("inventory", inventory);
            state.add("containers", storage.observe(identity()));
            state.add("home", homes.get(identity()));
            JsonArray threats = new JsonArray();
            for (HostileEntity entity : client.world.getEntitiesByClass(
                    HostileEntity.class, client.player.getBoundingBox().expand(16), entity -> entity.isAlive())) {
                JsonObject threat = new JsonObject();
                threat.addProperty(
                        "type", Registries.ENTITY_TYPE.getId(entity.getType()).toString());
                threat.addProperty("distance", entity.distanceTo(client.player));
                threat.addProperty("visible", client.player.canSee(entity));
                threat.addProperty("x", entity.getX());
                threat.addProperty("y", entity.getY());
                threat.addProperty("z", entity.getZ());
                threats.add(threat);
                if (threats.size() >= 16) break;
            }
            state.add("threats", threats);
            JsonArray blocks = new JsonArray();
            Map<String, Integer> found = new HashMap<>();
            for (BlockPos pos : BlockPos.iterate(
                    client.player.getBlockPos().add(-12, -4, -12),
                    client.player.getBlockPos().add(12, 8, 12))) {
                if (!client.world.isChunkLoaded(pos)) continue;
                Block block = client.world.getBlockState(pos).getBlock();
                String name = Registries.BLOCK.getId(block).getPath();
                // Crafting tables and furnaces are reported too, so a planner can see where table recipes will be
                // crafted and where a smelt will run. A lit furnace is the same block; blast furnaces and smokers
                // are not used.
                if (!(COLLECT_DROPS.containsKey(name) || name.equals("crafting_table") || name.equals("furnace"))
                        || found.getOrDefault(name, 0) >= 3) continue;
                JsonObject entry = position(pos);
                entry.addProperty("name", "minecraft:" + name);
                blocks.add(entry);
                found.merge(name, 1, Integer::sum);
            }
            state.add("blocks", blocks);
        }
        return state;
    }

    private void conservativeSettings() {
        Settings settings = BaritoneAPI.getSettings();
        setting("allowBreak", settings.allowBreak, false);
        setting("allowPlace", settings.allowPlace, false);
        setting("allowSprint", settings.allowSprint, false);
        setting("allowParkour", settings.allowParkour, false);
        setting("allowParkourPlace", settings.allowParkourPlace, false);
        setting("allowWaterBucketFall", settings.allowWaterBucketFall, false);
        setting("exploreForBlocks", settings.exploreForBlocks, false);
    }

    private <T> void setting(String name, Settings.Setting<T> setting, T value) {
        savedSettings.put(name, setting.value);
        setting.value = value;
    }

    @SuppressWarnings("unchecked")
    private void restoreSettings() {
        for (Map.Entry<String, Object> entry : savedSettings.entrySet()) {
            try {
                Settings.Setting<Object> setting = (Settings.Setting<Object>)
                        Settings.class.getField(entry.getKey()).get(BaritoneAPI.getSettings());
                setting.value = entry.getValue();
            } catch (ReflectiveOperationException exception) {
                AgentClient.LOGGER.warn("Could not restore Baritone setting {}", entry.getKey(), exception);
            }
        }
        savedSettings.clear();
    }

    private static JsonObject position(BlockPos pos) {
        JsonObject json = new JsonObject();
        json.addProperty("x", pos.getX());
        json.addProperty("y", pos.getY());
        json.addProperty("z", pos.getZ());
        return json;
    }

    private static JsonObject ok() {
        JsonObject result = new JsonObject();
        result.addProperty("ok", true);
        return result;
    }

    private static String string(JsonObject object, String key) {
        if (object == null
                || !object.has(key)
                || !object.get(key).isJsonPrimitive()
                || !object.getAsJsonPrimitive(key).isString())
            throw new IllegalArgumentException("Missing or invalid " + key);
        return object.get(key).getAsString();
    }
    /** A scoped inspect_storage's integer block positions; the client validates them too, but the bridge does not rely on it. */
    private static List<BlockPos> containerPositions(JsonElement value) {
        if (!value.isJsonArray()
                || value.getAsJsonArray().size() == 0
                || value.getAsJsonArray().size() > StorageTargets.MAX_REQUESTED)
            throw new IllegalArgumentException(
                    "containers must list 1 to " + StorageTargets.MAX_REQUESTED + " block positions.");
        List<BlockPos> positions = new ArrayList<>();
        for (JsonElement element : value.getAsJsonArray()) {
            JsonObject position = element.isJsonObject() ? element.getAsJsonObject() : null;
            positions.add(new BlockPos(
                    integer(position, "x", -29_999_984, 29_999_984),
                    integer(position, "y", -64, 320),
                    integer(position, "z", -29_999_984, 29_999_984)));
        }
        return positions;
    }

    /**
     * A build's or inspect_blocks' cells: 1 to 64 integer block positions, each listed once for a build. The Node adapter
     * validates them too, but the bridge does not rely on it.
     */
    private static List<BuildingRules.Cell> cells(JsonElement value, boolean unique) {
        if (value == null
                || !value.isJsonArray()
                || value.getAsJsonArray().size() == 0
                || value.getAsJsonArray().size() > BuildingRules.MAX_CELLS)
            throw new IllegalArgumentException("cells must list 1 to " + BuildingRules.MAX_CELLS + " block positions.");
        List<BuildingRules.Cell> cells = new ArrayList<>();
        for (JsonElement element : value.getAsJsonArray()) {
            JsonObject position = element.isJsonObject() ? element.getAsJsonObject() : null;
            BuildingRules.Cell cell = new BuildingRules.Cell(
                    integer(position, "x", -29_999_984, 29_999_984),
                    integer(position, "y", -64, 320),
                    integer(position, "z", -29_999_984, 29_999_984));
            if (unique && cells.contains(cell)) throw new IllegalArgumentException("Each cell may appear once.");
            cells.add(cell);
        }
        return cells;
    }

    /** What each listed cell holds, without moving: the block id, or null when its chunk is not loaded. */
    private JsonArray inspectBlocks(List<BuildingRules.Cell> cells) {
        JsonArray blocks = new JsonArray();
        for (BuildingRules.Cell cell : cells) {
            BlockPos pos = new BlockPos(cell.x(), cell.y(), cell.z());
            JsonObject entry = position(pos);
            if (taskArea != null)
                entry.addProperty(
                        "solid",
                        client.world.isChunkLoaded(pos)
                                && !client.world.isOutOfHeightLimit(pos)
                                && FabricBuilding.clickable(client.world, pos, client.world.getBlockState(pos)));
            entry.addProperty(
                    "name",
                    client.world.isChunkLoaded(pos)
                            ? Registries.BLOCK
                                    .getId(client.world.getBlockState(pos).getBlock())
                                    .toString()
                            : null);
            blocks.add(entry);
        }
        return blocks;
    }

    /** A namespaced or bare item identifier that names a registered item. */
    private static Item item(String name) {
        if (!name.matches("(?:minecraft:)?[a-z0-9_]{1,100}"))
            throw new IllegalArgumentException("Invalid item identifier.");
        Identifier id = Identifier.of(name.contains(":") ? name : "minecraft:" + name);
        if (!Registries.ITEM.containsId(id) || id.getPath().equals("air"))
            throw new IllegalArgumentException("Unknown item " + name);
        return Registries.ITEM.get(id);
    }

    private static int integer(JsonObject object, String key, int min, int max) {
        double value = number(object, key, min, max);
        if (value != Math.floor(value)) throw new IllegalArgumentException(key + " must be an integer.");
        return (int) value;
    }

    private static double number(JsonObject object, String key, double min, double max) {
        if (object == null
                || !object.has(key)
                || !object.get(key).isJsonPrimitive()
                || !object.getAsJsonPrimitive(key).isNumber())
            throw new IllegalArgumentException("Missing or invalid " + key);
        double value = object.get(key).getAsDouble();
        if (!Double.isFinite(value) || value < min || value > max)
            throw new IllegalArgumentException(key + " is out of range.");
        return value;
    }
}
