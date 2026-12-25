package dev.minecraftagent;

import baritone.api.BaritoneAPI;
import baritone.api.IBaritone;
import baritone.api.pathing.goals.Goal;
import baritone.api.pathing.goals.GoalBlock;
import baritone.api.pathing.goals.GoalComposite;
import dev.minecraftagent.BuildingRules.Cell;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import net.minecraft.block.Blocks;
import net.minecraft.client.MinecraftClient;
import net.minecraft.entity.EntityPose;
import net.minecraft.entity.ItemEntity;
import net.minecraft.item.Items;
import net.minecraft.registry.tag.ItemTags;
import net.minecraft.util.Hand;
import net.minecraft.util.hit.BlockHitResult;
import net.minecraft.util.hit.HitResult;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Box;
import net.minecraft.util.math.Direction;
import net.minecraft.util.math.Vec3d;
import net.minecraft.world.RaycastContext;

/** Walk without changing terrain, then break just one visible, still-authorized oak log at a time. */
final class TaskHarvest {
    private final MinecraftClient client;
    private final TaskArea area;
    private final List<BlockPos> plot = new ArrayList<>();
    private final Set<BlockPos> skipped = new HashSet<>();
    private final Map<Integer, Integer> existingDrops = new HashMap<>();
    private int loosePickedUp;
    private final Set<BlockPos> failedPickups = new HashSet<>();
    private final int quota;
    private int attempts;
    private int held;
    private BlockPos target;
    private BlockPos walking;
    private boolean breaking;
    private boolean pickup;
    private long pickupStarted;
    private CutWindow cut;
    private long approachStarted;
    private String missedPickup;
    private final Sweep sweep = new Sweep();

    // The per-log limit covers walking and digging. Waiting for momentum to die
    // away still counts against the controller's overall collection deadline.
    static final class CutWindow {
        private long started;
        private long lastTick;
        private boolean waiting;
        private boolean hovering;

        CutWindow(long now) {
            started = now;
        }

        boolean advance(long now) {
            if (waiting) started += now - lastTick;
            lastTick = now;
            waiting = false;
            return now - started <= 12_000_000_000L;
        }

        boolean ready(boolean grounded, double horizontalSquared, double vertical) {
            // Two still samples allow floating or hovering without accepting the apex of a jump.
            boolean slow = horizontalSquared <= 0.02 * 0.02;
            boolean still = !grounded && slow && Math.abs(vertical) <= 0.02;
            waiting = !((grounded && slow) || (still && hovering));
            hovering = still;
            return !waiting;
        }
    }

    /** One sweep for loose drops. It ends when a new cut starts, so the next sweep gets its own time. */
    static final class Sweep {
        private long started;

        void end() {
            started = 0;
        }

        boolean advance(long now) {
            if (started == 0) started = now;
            return now - started <= 15_000_000_000L;
        }

        /** A drop from the last cut can take a moment to appear. */
        boolean settling(long now) {
            return now - started < 800_000_000L;
        }
    }

    TaskHarvest(MinecraftClient client, TaskArea area, int quota) {
        this.client = client;
        this.area = area;
        this.quota = quota;
        Cell min = area.plot().min(), max = area.plot().max();
        for (BlockPos pos : BlockPos.iterate(min.x(), min.y(), min.z(), max.x(), max.y(), max.z()))
            if (area.harvestable(cell(pos))) plot.add(pos.toImmutable());
        rememberLooseLogs();
    }

    private void rememberLooseLogs() {
        for (var entity : client.world.getEntities()) {
            if (entity instanceof ItemEntity item
                    && item.getStack().isOf(Items.OAK_LOG)
                    && area.within(cell(item.getBlockPos())))
                existingDrops.merge(item.getId(), item.getStack().getCount(), Math::max);
        }
    }

    // A pickup packet identifies the collector, even for a partial stack.
    // Retain the entity ID so a remaining stack is never a cleanup target.
    void itemPickup(int item, int count, boolean ours) {
        int remaining = existingDrops.getOrDefault(item, 0);
        if (remaining <= 0 || count <= 0) return;
        int taken = Math.min(remaining, count);
        if (ours) loosePickedUp += taken;
        existingDrops.put(item, remaining - taken);
    }

    private boolean newDrop(ItemEntity item) {
        return !existingDrops.containsKey(item.getId())
                && item.getStack().isOf(Items.OAK_LOG)
                && area.within(cell(item.getBlockPos()));
    }

    // Walking can pick up old drops even if we never target them. Only confirm
    // a harvest if its gain still suffices after excluding those possible pickups.
    boolean confirmed(int surplus) {
        if (attempts < quota) return false;
        surplus -= loosePickedUp;
        for (var entry : existingDrops.entrySet()) {
            var entity = client.world.getEntityById(entry.getKey());
            int left = entity instanceof ItemEntity item && item.getStack().isOf(Items.OAK_LOG)
                    ? item.getStack().getCount()
                    : 0;
            surplus -= Math.max(0, entry.getValue() - left);
        }
        return surplus >= 0;
    }

    static Cell cell(BlockPos p) {
        return new Cell(p.getX(), p.getY(), p.getZ());
    }

    private static IBaritone pathfinder() {
        return BaritoneAPI.getProvider().getPrimaryBaritone();
    }

    private void stop() {
        pathfinder().getPathingBehavior().cancelEverything();
        pathfinder().getInputOverrideHandler().clearAllKeys();
        client.interactionManager.cancelBlockBreaking();
        walking = null;
        breaking = false;
    }

    private boolean eligible(BlockPos p) {
        return client.world.isChunkLoaded(p)
                && client.world.getBlockState(p).isOf(Blocks.OAK_LOG)
                && !client.player.getBlockPos().down().equals(p);
    }

    private BlockHitResult visible(BlockPos p, Vec3d eye) {
        Vec3d end = Vec3d.ofCenter(p);
        if (eye.distanceTo(end) > 4.25) return null;
        BlockHitResult hit = client.world.raycast(new RaycastContext(
                eye, end, RaycastContext.ShapeType.OUTLINE, RaycastContext.FluidHandling.NONE, client.player));
        return hit.getType() == HitResult.Type.BLOCK && hit.getBlockPos().equals(p) ? hit : null;
    }

    private BlockPos choose() {
        // A nearer lower log can be completely hidden behind the one above it.
        // Prefer any log we can actually see, and reconsider old paths when a break opens a new face.
        Vec3d player = client.player.getEyePos();
        BlockPos nearest = null;
        double best = Double.POSITIVE_INFINITY;
        for (BlockPos p : plot) {
            if (skipped.contains(p) || !eligible(p)) continue;
            double distance = p.getSquaredDistance(player) + (visible(p, player) == null ? 10_000 : 0);
            if (distance >= best) continue;
            nearest = p;
            best = distance;
        }
        return nearest;
    }

    // After the lower trunk is gone, leaves can hide the last log from every
    // side. Stand in the cleared column. Five blocks above the feet is still
    // within eye reach, and visible() checks the actual ray before every cut.
    private BlockPos below(BlockPos log) {
        for (int depth = 1; depth <= 5; depth++) {
            BlockPos feet = log.down(depth);
            if (!client.world.getBlockState(feet).isAir()) break;
            if (depth < 2) continue;
            BlockPos floor = feet.down();
            if (client.world.getBlockState(floor).isSideSolidFullSquare(client.world, floor, Direction.UP)) return feet;
        }
        return null;
    }

    // Offer the sides separately. A cheaper path to a leaf beside the log
    // must not displace the clear view from below. Never aim for its top.
    private void approach(long now, BlockPos column) {
        approachStarted = now;
        if (column != null) {
            walking = column;
            pathfinder().getCustomGoalProcess().setGoalAndPath(new GoalBlock(column));
            return;
        }
        walking = target;
        List<Goal> sides = new ArrayList<>();
        float eyeHeight = client.player.getEyeHeight(EntityPose.STANDING);
        for (Direction direction : Direction.Type.HORIZONTAL) {
            BlockPos side = target.offset(direction);
            if (!area.within(cell(side))) continue;
            // For a stump, stand on the lip only if it exposes the log.
            // A cap can hide it from above while a lower side stays open.
            if (canStand(side.up())
                    && visible(target, Vec3d.ofBottomCenter(side.up()).add(0, eyeHeight, 0)) != null) {
                sides.add(new GoalBlock(side.up()));
            } else {
                sides.add(new GoalBlock(side));
                sides.add(new GoalBlock(side.down()));
            }
        }
        pathfinder().getCustomGoalProcess().setGoalAndPath(new GoalComposite(sides.toArray(Goal[]::new)));
    }

    static void face(MinecraftClient client, Vec3d hit) {
        Vec3d delta = hit.subtract(client.player.getEyePos());
        client.player.setYaw((float) (Math.toDegrees(Math.atan2(delta.z, delta.x)) - 90));
        client.player.setPitch((float) -Math.toDegrees(Math.atan2(delta.y, Math.hypot(delta.x, delta.z))));
    }

    private void selectAxe() {
        var inventory = client.player.getInventory();
        if (inventory.getMainHandStack().isIn(ItemTags.AXES)) return;
        int empty = -1;
        for (int i = 0; i < 9; i++) {
            var stack = inventory.getStack(i);
            if (stack.isIn(ItemTags.AXES)) {
                inventory.selectedSlot = i;
                return;
            }
            if (stack.isEmpty()) empty = i;
        }
        if (empty >= 0) inventory.selectedSlot = empty;
        else throw new IllegalStateException("Keep an axe or an empty slot on the hotbar for gathering.");
    }

    void resume() {
        walking = null;
        breaking = false;
        if (cut != null) cut.hovering = false;
    }

    private boolean canStand(BlockPos feet) {
        BlockPos floor = feet.down();
        return area.within(cell(feet))
                && client.world.getBlockState(feet).isAir()
                && client.world.getBlockState(feet.up()).isAir()
                && client.world.getBlockState(floor).isSideSolidFullSquare(client.world, floor, Direction.UP);
    }

    private BlockPos pickupCell(ItemEntity item) {
        BlockPos at = item.getBlockPos();
        // A drop can fit under a cap that the player cannot walk under.
        // Move alongside it, including on the downhill side of a ledge.
        if (!client.world.getBlockState(at.up()).isAir()) {
            for (Direction direction : Direction.Type.HORIZONTAL) {
                BlockPos side = at.offset(direction);
                if (canStand(side)) return side;
                if (canStand(side.down())) return side.down();
            }
        }
        // A drop can rest on the edge of a block with its centre over
        // empty space. Aim for the support under the item's footprint.
        if (!client.world.getBlockState(at.down()).isAir()) return at;
        Box box = item.getBoundingBox();
        for (BlockPos feet : BlockPos.iterate(
                BlockPos.ofFloored(box.minX, at.getY(), box.minZ), BlockPos.ofFloored(box.maxX, at.getY(), box.maxZ))) {
            if (canStand(feet)) return feet.toImmutable();
        }
        return at;
    }

    // Never mine a replacement to compensate for a lost drop. The quota caps block changes too.
    private void pickUp(long now, int have) {
        if (have > held || now - pickupStarted > 5_000_000_000L) {
            if (have <= held) {
                if (!client.world.isChunkLoaded(target)) missedPickup = "The last missed log went out of view.";
                else if (client.world.getBlockState(target).isOf(Blocks.OAK_LOG))
                    missedPickup = "A log was still standing after a cut attempt.";
                else missedPickup = "A cut left no confirmed pickup. Check for loose logs.";
            }
            stop();
            skipped.clear();
            pickup = false;
            target = null;
            return;
        }
        var drops = client.world.getEntitiesByClass(ItemEntity.class, new Box(target).expand(3, 8, 3), this::newDrop);
        BlockPos next = drops.stream()
                .min(Comparator.comparingDouble(item -> item.getPos().squaredDistanceTo(Vec3d.ofCenter(target))))
                .map(this::pickupCell)
                .orElse(null);
        if (next != null
                && !next.equals(walking)
                && client.world.getBlockState(next).isAir()) {
            walking = next;
            pathfinder().getCustomGoalProcess().setGoalAndPath(new GoalBlock(next));
        }
    }

    // After the last cut, collect any drops that bounced into a space cleared later. Never break an extra log.
    private boolean gatherRemaining(long now) {
        if (!sweep.advance(now)) return false;
        if (walking != null
                && now - approachStarted > 2_000_000_000L
                && !pathfinder().getCustomGoalProcess().isActive()
                && !pathfinder().getPathingBehavior().isPathing()) {
            failedPickups.add(walking);
            stop();
        }
        var min = area.plot().min();
        var max = area.plot().max();
        var drops = client.world.getEntitiesByClass(
                ItemEntity.class,
                new Box(min.x() - 2, min.y() - 6, min.z() - 2, max.x() + 3, max.y() + 3, max.z() + 3),
                this::newDrop);
        var next = drops.stream()
                .sorted(Comparator.comparingDouble(d -> d.squaredDistanceTo(client.player)))
                .map(this::pickupCell)
                .filter(cell -> !failedPickups.contains(cell))
                .findFirst()
                .orElse(null);
        if (next == null) return sweep.settling(now);
        if (!next.equals(walking)) {
            walking = next;
            approachStarted = now;
            pathfinder().getCustomGoalProcess().setGoalAndPath(new GoalBlock(next));
        }
        return true;
    }

    String exhaustionMessage() {
        if (attempts < quota) return "No more reachable oak logs in the selected plot.";
        return "Used all " + quota + " approved cut attempts. "
                + (missedPickup == null ? "Check the plot and inventory." : missedPickup);
    }

    /** False when the plot or edit budget is exhausted. Inventory decides success. */
    boolean tick(long now, int have) {
        if (pickup) {
            pickUp(now, have);
            return true;
        }
        if (target == null) {
            if (attempts >= quota) return gatherRemaining(now);
            target = choose();
            if (target == null) return attempts > 0 && gatherRemaining(now);
            // A pickup walk can expose the log we were standing on.
            if (walking != null) stop();
            sweep.end();
            cut = new CutWindow(now);
        }
        if (!eligible(target)) {
            if (breaking) {
                pickup = true;
                pickupStarted = now;
                attempts++;
            } else target = null;
            stop();
            return true;
        }
        if (!cut.advance(now)) {
            skipped.add(target);
            stop();
            target = null;
            return true;
        }
        BlockHitResult hit = visible(target, client.player.getEyePos());
        if (hit == null) {
            cut.hovering = false;
            if (breaking) stop();
            if (walking == null) {
                approach(now, below(target));
            } else if (now - approachStarted > 2_000_000_000L
                    && !pathfinder().getCustomGoalProcess().isActive()
                    && !pathfinder().getPathingBehavior().isPathing()) {
                // The log can cap the only entrance to a hole. Try the lip
                // once, still under the original twelve-second deadline.
                if (!walking.equals(target) && !client.player.getBlockPos().equals(walking)) {
                    approach(now, null);
                    return true;
                }
                skipped.add(target);
                target = null;
                stop();
            }
            return true;
        }
        if (!breaking) {
            stop();
            // Cancelling a path releases the keys but does not cancel momentum.
            // We can still land on the target. Recheck eligibility and the ray each tick.
            var velocity = client.player.getVelocity();
            if (!cut.ready(client.player.isOnGround(), velocity.horizontalLengthSquared(), velocity.y)) return true;
            selectAxe();
            if (attempts == 0) rememberLooseLogs();
            held = have;
        }
        face(client, hit.getPos());
        client.interactionManager.updateBlockBreakingProgress(target, hit.getSide());
        client.player.swingHand(Hand.MAIN_HAND);
        if (!client.world.getBlockState(target).isOf(Blocks.OAK_LOG)) {
            attempts++;
            pickup = true;
            pickupStarted = now;
            stop();
        } else {
            // During the cooldown after a break the interaction manager can
            // accept this tick without starting a dig. If the target becomes
            // our footing in that interval, it has not cost a cut or a pickup.
            breaking = client.interactionManager.isBreakingBlock();
        }
        return true;
    }
}
