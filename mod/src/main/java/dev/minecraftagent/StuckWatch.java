package dev.minecraftagent;

/**
 * Terrain stuck detection during navigation, independent of game APIs. The bot applies the same policy and words its
 * messages the same way ({@code src/stuck-watch.js}); {@code test/stuck-watch.test.js} checks that the two agree.
 *
 * <p>A trip makes progress when the player gets {@link #PROGRESS_BLOCKS} from where it last made progress. After
 * {@link #STALL_NANOS} without progress while Baritone is working (breaking a block counts as working), or when
 * Baritone gives up before the trip has made any progress, the player gets one escape attempt of at most
 * {@link #ESCAPE_NANOS}: face the target and hold jump (in water that swims up), stepping forward only in water or onto
 * safe footing. Progress during the escape resumes the trip; none fails it with "Stuck at X Y Z.". In water, rising
 * alone is not progress during an escape: Baritone may plan no better from the surface of a well than from its bottom,
 * so the escape swims on until the player leaves the water or crosses 2 blocks of it.
 */
final class StuckWatch {
    enum Verdict {
        /** Keep navigating. */
        MOVING,
        /** Stop navigating and start the escape. */
        ESCAPE,
        /** Keep escaping. */
        ESCAPING,
        /** The escape made progress; navigate again. */
        FREE,
        /** Fail the trip. */
        STUCK,
        /** Baritone gave up after the trip made progress: report Baritone's own failure. */
        UNREACHABLE
    }

    static final long STALL_NANOS = 10_000_000_000L;
    static final long ESCAPE_NANOS = 5_000_000_000L;
    static final double PROGRESS_BLOCKS = 2;

    private double anchorX;
    private double anchorY;
    private double anchorZ;
    private long since;
    private boolean moved;
    private boolean escaping;
    private long escapeStarted;

    StuckWatch(long now, double x, double y, double z) {
        anchor(now, x, y, z);
        moved = false;
    }

    boolean escaping() {
        return escaping;
    }

    /** {@code busy}: Baritone is not walking right now (breaking a block, stopped, paused), so the stall clock rests. */
    Verdict sample(long now, double x, double y, double z, boolean busy) {
        return sample(now, x, y, z, busy, false);
    }

    /**
     * {@code inWater}: during an escape, swimming up is not yet free; the player must leave the water or swim 2 blocks
     * across it.
     */
    Verdict sample(long now, double x, double y, double z, boolean busy, boolean inWater) {
        double across = Math.hypot(x - anchorX, z - anchorZ);
        boolean free = !escaping || !inWater || across >= PROGRESS_BLOCKS;
        if (free && distance(x, y, z) >= PROGRESS_BLOCKS) {
            boolean escaped = escaping;
            anchor(now, x, y, z);
            return escaped ? Verdict.FREE : Verdict.MOVING;
        }
        if (escaping) return now - escapeStarted >= ESCAPE_NANOS ? Verdict.STUCK : Verdict.ESCAPING;
        if (busy) {
            since = now;
            return Verdict.MOVING;
        }
        if (now - since < STALL_NANOS) return Verdict.MOVING;
        startEscape(now, x, y, z);
        return Verdict.ESCAPE;
    }

    /** Baritone stopped short of the target. Before any progress that is the escape; after progress, not stuck. */
    Verdict gaveUp(long now, double x, double y, double z) {
        if (escaping) return sample(now, x, y, z, false);
        if (moved || distance(x, y, z) >= PROGRESS_BLOCKS) return Verdict.UNREACHABLE;
        startEscape(now, x, y, z);
        return Verdict.ESCAPE;
    }

    /** Escape progress counts from where the escape starts, so a jump near the old anchor can't free a trapped player. */
    private void startEscape(long now, double x, double y, double z) {
        escaping = true;
        escapeStarted = now;
        anchorX = x;
        anchorY = y;
        anchorZ = z;
    }

    /**
     * Whether stepping forward during an escape is safe: into a wall or step (a block with collision), or onto open air
     * with solid footing below. Never toward a drop, a liquid, or a block whose hazards can't be judged.
     */
    static boolean safeStep(boolean aheadSolid, boolean aheadAir, boolean belowSolid) {
        return aheadSolid || (aheadAir && belowSolid);
    }

    static String stuck(double x, double y, double z) {
        return "Stuck at " + block(x, y, z) + ".";
    }

    static String escapingMessage(double x, double y, double z) {
        return "Stuck at " + block(x, y, z) + "; trying to get free.";
    }

    static String returnStuck(double x, double y, double z) {
        return "Could not return to the starting point; stuck at " + block(x, y, z) + ".";
    }

    private static String block(double x, double y, double z) {
        return (long) Math.floor(x) + " " + (long) Math.floor(y) + " " + (long) Math.floor(z);
    }

    private void anchor(long now, double x, double y, double z) {
        anchorX = x;
        anchorY = y;
        anchorZ = z;
        since = now;
        moved = true;
        escaping = false;
    }

    private double distance(double x, double y, double z) {
        double dx = x - anchorX;
        double dy = y - anchorY;
        double dz = z - anchorZ;
        return Math.sqrt(dx * dx + dy * dy + dz * dz);
    }
}
