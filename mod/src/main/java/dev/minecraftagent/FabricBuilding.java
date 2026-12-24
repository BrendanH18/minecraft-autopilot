package dev.minecraftagent;

import baritone.api.BaritoneAPI;
import baritone.api.IBaritone;
import baritone.api.pathing.goals.Goal;
import baritone.api.pathing.goals.GoalBlock;
import baritone.api.pathing.goals.GoalComposite;
import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import net.minecraft.block.Block;
import net.minecraft.block.BlockState;
import net.minecraft.block.NoteBlock;
import net.minecraft.block.RespawnAnchorBlock;
import net.minecraft.client.MinecraftClient;
import net.minecraft.client.network.ClientPlayerEntity;
import net.minecraft.client.world.ClientWorld;
import net.minecraft.entity.player.PlayerInventory;
import net.minecraft.item.Item;
import net.minecraft.item.ItemStack;
import net.minecraft.registry.Registries;
import net.minecraft.screen.slot.SlotActionType;
import net.minecraft.util.ActionResult;
import net.minecraft.util.Hand;
import net.minecraft.util.Identifier;
import net.minecraft.util.hit.BlockHitResult;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Direction;
import net.minecraft.util.math.Vec3d;

/**
 * The experimental build action: places one held block type into the planned cells, bottom-up, each against a solid
 * block or a block this build placed. It walks with Baritone without breaking or placing anything, places with the
 * same block interaction a right click sends, and counts a block only once the server shows it. It never breaks a
 * block. All access is on the Minecraft client thread.
 */
final class FabricBuilding {
    record Result(boolean success, String message) {}

    /** Eye-to-click distance a placement is made from: vanilla survival reach, inside what the server accepts. */
    static final double REACH = 4.5;
    /** Standing spots are chosen within this, so the player is still in reach anywhere in the spot's block. */
    private static final double SPOT_REACH = 4.0;
    /** Baritone stopped short of every standing spot for this long: the cell is unreachable. */
    private static final long WALK_STALL_NANOS = 1_500_000_000L;
    /** A walk to one cell that takes longer than this is given up. */
    private static final long WALK_LIMIT_NANOS = 30_000_000_000L;
    /** The nearest standing spots offered to Baritone as one goal. */
    private static final int MAX_SPOTS = 24;
    /** A standing player's eyes above their feet. */
    private static final double EYE_HEIGHT = 1.62;

    private final MinecraftClient client;
    /** The current placement's interaction; its acknowledgement follows the server's block updates. */
    private final StorageOpening placement = new StorageOpening();
    /** The opt-in storage pacing also holds each placement, so a scripted interruption can land between blocks. */
    private final StoragePacing pacing = StoragePacing.fromSystemProperty();

    private ClientWorld actionWorld;
    private ClientPlayerEntity actionPlayer;
    private ClientWorld placementWorld;
    private String blockId;
    private Block block;
    private Item item;
    private TaskLimits limits;
    private List<BuildingRules.Step> order = List.of();
    /** The next step to place; steps before it are confirmed. */
    private int index;
    /** Cells the server showed this build's block in, in placement order. Kept after the job ends for its report. */
    private final List<BuildingRules.Cell> placed = new ArrayList<>();

    private boolean active;
    /** True only while this build's own interactBlock runs, so the use-block hook does not take it for the player. */
    private boolean placing;
    /** A placement was sent and the server has not yet shown its block. */
    private boolean awaiting;
    /** An interruption left a placement awaiting its acknowledgement; this ends the job's message once it settles. */
    private String stoppingReason;

    private long sentAt;
    private boolean walking;
    private long walkStarted;

    FabricBuilding(MinecraftClient client) {
        this.client = client;
        StoragePackets.attach(this);
    }

    boolean active() {
        return active;
    }

    boolean placing() {
        return placing;
    }

    /** Walking to a standing spot, where Baritone may open a door or gate with its own right click. */
    boolean walking() {
        return active && walking;
    }

    void interactionSent(int sequence) {
        placement.sent(sequence);
    }

    void acknowledged(int sequence) {
        placement.acknowledge(sequence);
    }

    /** An interrupted build is waiting for its last placement's acknowledgement before its report is final. */
    boolean stopping() {
        return stoppingReason != null;
    }

    /**
     * Settles a placement an interruption left awaiting the server, on every tick and request. Returns the job's final
     * message once settled, else null: the block counts only if the acknowledgement arrived and the server state then
     * shows it in the same world, for the same player, within {@link BuildingRules#CONFIRM_MS}.
     */
    String maintain(long now) {
        if (stoppingReason == null) {
            if (placementWorld != client.world) placement.reset();
            return null;
        }
        boolean same = actionWorld == client.world && actionPlayer == client.player && client.world != null;
        if (same && placement.pending() && now - sentAt <= BuildingRules.CONFIRM_MS * 1_000_000L) return null;
        if (same && !placement.pending() && isBlockAt(order.get(index).cell())) confirm();
        String message = stoppingReason + " " + interrupted();
        stoppingReason = null;
        cancel();
        return message;
    }

    /**
     * Plans the build from the client world, the 36 main inventory slots and the player position, and fails with the
     * shared sentence before anything moves.
     */
    void begin(String blockId, List<BuildingRules.Cell> cells, TaskLimits limits) {
        placed.clear();
        order = List.of();
        index = 0;
        awaiting = false;
        walking = false;
        placement.reset();
        this.blockId = blockId;
        this.limits = limits;
        Identifier id = Identifier.of(blockId);
        block = Registries.BLOCK.get(id);
        item = Registries.ITEM.get(id);
        ClientPlayerEntity player = client.player;
        List<BuildingRules.Stack> inventory = new ArrayList<>();
        for (int slot = 0; slot < InventoryRoom.MAIN_SLOTS; slot++) {
            ItemStack stack = player.getInventory().getStack(slot);
            if (!stack.isEmpty())
                inventory.add(new BuildingRules.Stack(
                        Registries.ITEM.getId(stack.getItem()).toString(), stack.getCount()));
        }
        BuildingRules.Plan plan =
                BuildingRules.plan(blockId, cells, inventory, player.getX(), player.getY(), player.getZ(), this::found);
        if (!plan.ok()) throw new IllegalStateException(plan.message());
        limits.requireSpend(
                blockId,
                BuildingRules.heldCount(inventory, blockId),
                plan.order().size());
        order = plan.order();
        actionWorld = client.world;
        actionPlayer = player;
        active = true;
        pacing.restart();
        BaritoneAPI.getSettings().allowBreak.value = false;
        BaritoneAPI.getSettings().allowPlace.value = false;
    }

    /** The running build's message: started, then how many blocks the server has shown. */
    String progressMessage() {
        if (!active) return null;
        return placed.isEmpty()
                ? BuildingRules.started(order.size(), blockId)
                : BuildingRules.progress(placed.size(), order.size(), blockId);
    }

    /**
     * The reason a running build stopped, with what it had done. An acknowledged placement counts if the server state
     * shows its block. One still awaiting its acknowledgement is not counted yet: the build is {@link #stopping()}
     * until {@link #maintain} settles it and returns the final message.
     */
    String interruptionMessage(String reason) {
        if (!active) return reason;
        if (awaiting) {
            boolean same = actionWorld == client.world && actionPlayer == client.player && client.world != null;
            if (same && placement.pending()) stoppingReason = reason;
            else if (same && isBlockAt(order.get(index).cell())) confirm();
        }
        return reason + " " + interrupted();
    }

    /** The cells the server showed this build's block in, for the job's {@code placed}; null before any build. */
    JsonArray placedJson() {
        if (blockId == null) return null;
        JsonArray cells = new JsonArray();
        for (BuildingRules.Cell cell : placed) {
            JsonObject json = new JsonObject();
            json.addProperty("x", cell.x());
            json.addProperty("y", cell.y());
            json.addProperty("z", cell.z());
            cells.add(json);
        }
        return cells;
    }

    /**
     * Stops at once: nothing more is placed. Keeps {@code placed}, and while {@link #stopping()} the placement awaiting
     * its acknowledgement; otherwise a late acknowledgement is ignored.
     */
    void cancel() {
        active = false;
        walking = false;
        placing = false;
        if (stoppingReason != null) return;
        awaiting = false;
        placement.reset();
        actionWorld = null;
        actionPlayer = null;
    }

    Result tick(long now) {
        if (!active) return null;
        try {
            if (awaiting) {
                BuildingRules.Cell cell = order.get(index).cell();
                // After the acknowledgement the client world holds the server's state, not its own prediction.
                if (!placement.pending() && isBlockAt(cell)) confirm();
                else if (now - sentAt > BuildingRules.CONFIRM_MS * 1_000_000L) {
                    awaiting = false;
                    placement.reset();
                    throw new IllegalStateException(BuildingRules.notPlaced(cell));
                }
                return index >= order.size() ? new Result(true, BuildingRules.done(order.size(), blockId)) : null;
            }
            if (index >= order.size()) return new Result(true, BuildingRules.done(order.size(), blockId));
            BuildingRules.Step step = order.get(index);
            ClientPlayerEntity player = client.player;
            BlockHitResult hit = hit(step);
            boolean clear = !BuildingRules.overlapsPlayer(step.cell(), player.getX(), player.getY(), player.getZ());
            if (clear && player.getEyePos().distanceTo(hit.getPos()) <= REACH) {
                if (walking && pathing()) {
                    stopWalking();
                    return null;
                }
                // Not mid-jump or falling; a player flying in creative places from the air, as by hand.
                if ((!player.isOnGround() && !player.getAbilities().flying) || !pacing.ready()) return null;
                place(step, hit, now);
                return null;
            }
            if (!walking) {
                walk(step, now);
                return null;
            }
            if (now - walkStarted > WALK_LIMIT_NANOS || (!pathing() && now - walkStarted > WALK_STALL_NANOS)) {
                stopWalking();
                throw new IllegalStateException(BuildingRules.unreachable(step.cell()));
            }
            return null;
        } catch (RuntimeException exception) {
            AgentClient.LOGGER.warn("Build failed", exception);
            String message = JobMessages.failureReason(exception) + " " + interrupted();
            cancel();
            return new Result(false, message);
        }
    }

    private String interrupted() {
        List<BuildingRules.Cell> remaining = order.subList(index, order.size()).stream()
                .map(BuildingRules.Step::cell)
                .toList();
        return BuildingRules.interrupted(placed.size(), order.size(), blockId, remaining);
    }

    private void confirm() {
        placed.add(order.get(index).cell());
        index++;
        awaiting = false;
        walking = false;
        pacing.restart();
    }

    /** Re-checks the cell, its support and the held block, then clicks the support's face toward the cell. */
    private void place(BuildingRules.Step step, BlockHitResult hit, long now) {
        ClientWorld world = client.world;
        BlockState state = world.getBlockState(pos(step.cell()));
        String name = Registries.BLOCK.getId(state.getBlock()).toString();
        if (!BuildingRules.EMPTY.contains(name))
            throw new IllegalStateException(BuildingRules.filled(step.cell(), name));
        BlockPos against = pos(step.against());
        boolean ours = placed.contains(step.against()) && isBlockAt(step.against());
        if (!ours && !clickable(world, against, world.getBlockState(against)))
            throw new IllegalStateException(BuildingRules.supportGone(step.cell()));
        PlayerInventory inventory = client.player.getInventory();
        int slot = heldSlot(inventory);
        if (slot < 0) throw new IllegalStateException(BuildingRules.ranOut(blockId));
        int previous = inventory.selectedSlot;
        if (slot >= HotbarTool.HOTBAR_SLOTS) {
            // As the pickaxe is moved for mining: into an empty hotbar slot, else the selected one.
            int to = previous;
            for (int hotbar = 0; hotbar < HotbarTool.HOTBAR_SLOTS; hotbar++)
                if (inventory.getStack(hotbar).isEmpty()) {
                    to = hotbar;
                    break;
                }
            client.interactionManager.clickSlot(
                    client.player.playerScreenHandler.syncId, slot, to, SlotActionType.SWAP, client.player);
            slot = to;
        }
        face(hit.getPos());
        inventory.selectedSlot = slot;
        placement.expect();
        placementWorld = world;
        placing = true;
        ActionResult result;
        try {
            // interactBlock sends the selected slot first, then the click with its sequence number.
            result = client.interactionManager.interactBlock(client.player, Hand.MAIN_HAND, hit);
        } finally {
            placing = false;
            placement.discardIfUnsent();
            inventory.selectedSlot = previous;
        }
        if (!placement.sent()) throw new IllegalStateException(BuildingRules.notPlaced(step.cell()));
        if (result.shouldSwingHand()) client.player.swingHand(Hand.MAIN_HAND);
        awaiting = true;
        sentAt = now;
    }

    /** A hotbar slot holding the block, else a main inventory slot; -1 when none is held. */
    private int heldSlot(PlayerInventory inventory) {
        int found = -1;
        int held = 0;
        for (int slot = 0; slot < InventoryRoom.MAIN_SLOTS; slot++)
            if (inventory.getStack(slot).isOf(item)) {
                held += inventory.getStack(slot).getCount();
                if (found < 0) found = slot;
            }
        limits.requireSpend(blockId, held, order.size() - index);
        return found;
    }

    private void face(Vec3d target) {
        Vec3d delta = target.subtract(client.player.getEyePos());
        double flat = Math.sqrt(delta.x * delta.x + delta.z * delta.z);
        client.player.setYaw((float) (Math.toDegrees(Math.atan2(delta.z, delta.x)) - 90));
        client.player.setPitch((float) -Math.toDegrees(Math.atan2(delta.y, flat)));
    }

    /** Walks to the nearest standing spot the cell can be placed from; never digs, never scaffolds. */
    private void walk(BuildingRules.Step step, long now) {
        List<BlockPos> spots = spots(step);
        if (spots.isEmpty()) throw new IllegalStateException(BuildingRules.unreachable(step.cell()));
        BaritoneAPI.getSettings().allowBreak.value = false;
        BaritoneAPI.getSettings().allowPlace.value = false;
        Goal goal = new GoalComposite(spots.stream().map(GoalBlock::new).toArray(Goal[]::new));
        baritone().getCustomGoalProcess().setGoalAndPath(goal);
        walking = true;
        walkStarted = now;
    }

    private void stopWalking() {
        baritone().getPathingBehavior().cancelEverything();
        walking = false;
    }

    /**
     * Blocks the player can stand in to place the step: feet and head free of collision and fluid, ground with a full
     * top face below, the click within {@link #SPOT_REACH} of the eyes, no cell this build has still to fill, and far
     * enough from the cell that the hitbox cannot touch it anywhere in the block.
     */
    private List<BlockPos> spots(BuildingRules.Step step) {
        ClientWorld world = client.world;
        Set<BlockPos> remaining = new HashSet<>();
        for (int later = index; later < order.size(); later++)
            remaining.add(pos(order.get(later).cell()));
        BuildingRules.Cell cell = step.cell();
        Vec3d click = hit(step).getPos();
        List<BlockPos> spots = new ArrayList<>();
        for (BlockPos candidate :
                BlockPos.iterate(pos(cell).add(-4, -4, -4), pos(cell).add(4, 4, 4))) {
            BlockPos spot = candidate.toImmutable();
            boolean level = cell.y() == spot.getY() || cell.y() == spot.getY() + 1;
            if (level && Math.max(Math.abs(cell.x() - spot.getX()), Math.abs(cell.z() - spot.getZ())) < 2) continue;
            if (remaining.contains(spot) || remaining.contains(spot.up())) continue;
            if (new Vec3d(spot.getX() + 0.5, spot.getY() + EYE_HEIGHT, spot.getZ() + 0.5).distanceTo(click)
                    > SPOT_REACH) continue;
            if (!world.isChunkLoaded(spot) || !passable(world, spot) || !passable(world, spot.up())) continue;
            BlockPos below = spot.down();
            if (!world.getBlockState(below).isSideSolidFullSquare(world, below, Direction.UP)) continue;
            spots.add(spot);
        }
        Vec3d at = client.player.getPos();
        spots.sort(Comparator.comparingDouble(spot -> spot.getSquaredDistance(at)));
        return spots.size() > MAX_SPOTS ? spots.subList(0, MAX_SPOTS) : spots;
    }

    private static boolean passable(ClientWorld world, BlockPos pos) {
        BlockState state = world.getBlockState(pos);
        return state.getCollisionShape(world, pos).isEmpty()
                && state.getFluidState().isEmpty();
    }

    /** The support's face toward the cell, clicked at its centre. */
    private static BlockHitResult hit(BuildingRules.Step step) {
        BuildingRules.Cell cell = step.cell(), against = step.against();
        int dx = cell.x() - against.x(), dy = cell.y() - against.y(), dz = cell.z() - against.z();
        Direction side = Direction.fromVector(dx, dy, dz);
        if (side == null) throw new IllegalStateException(BuildingRules.supportGone(cell));
        Vec3d at = Vec3d.ofCenter(pos(against)).add(dx * 0.5, dy * 0.5, dz * 0.5);
        return new BlockHitResult(at, side, pos(against), false);
    }

    /**
     * What the plan sees at a cell: null when its chunk is not loaded or it is outside the dimension's build height
     * (as on the bot, whose world has no blocks there); solid for a full collision cube with no fluid
     * and nothing a click would open or use instead of placing (the same ground rule as a placed crafting table).
     */
    private BuildingRules.Found found(BuildingRules.Cell cell) {
        ClientWorld world = client.world;
        BlockPos pos = pos(cell);
        if (!world.isChunkLoaded(pos) || world.isOutOfHeightLimit(pos)) return null;
        BlockState state = world.getBlockState(pos);
        return new BuildingRules.Found(
                Registries.BLOCK.getId(state.getBlock()).toString(), clickable(world, pos, state));
    }

    static boolean clickable(ClientWorld world, BlockPos pos, BlockState state) {
        return state.getFluidState().isEmpty()
                && state.isFullCube(world, pos)
                && !state.hasBlockEntity()
                && state.createScreenHandlerFactory(world, pos) == null
                && !(state.getBlock() instanceof NoteBlock)
                && !(state.getBlock() instanceof RespawnAnchorBlock);
    }

    private boolean isBlockAt(BuildingRules.Cell cell) {
        BlockPos pos = pos(cell);
        return client.world.isChunkLoaded(pos)
                && client.world.getBlockState(pos).isOf(block);
    }

    private boolean pathing() {
        return baritone().getCustomGoalProcess().isActive()
                || baritone().getPathingBehavior().isPathing();
    }

    private static IBaritone baritone() {
        return BaritoneAPI.getProvider().getPrimaryBaritone();
    }

    private static BlockPos pos(BuildingRules.Cell cell) {
        return new BlockPos(cell.x(), cell.y(), cell.z());
    }
}
