package dev.minecraftagent;

/**
 * What a loaded furnace's smelt does next, decided from plain numbers so it tests without the game. {@code taken} is how
 * many outputs the main inventory gained since the furnace was loaded, never more than were requested.
 */
final class SmeltProgress {
    enum Next {
        /** Nothing to take yet. */
        WAIT,
        /** The output slot holds items and the inventory has room: quick-move them. */
        TAKE,
        /** The output slot holds items the inventory has no room for. */
        FULL,
        /** No new output reached the inventory within the stall limit, whether or not some is waiting. */
        STALLED,
        /** Every requested item is in the inventory. */
        DONE
    }

    private final int count;
    private final int baseline;
    private final long stallNanos;
    private int taken;
    private long lastGain;

    /** {@code baseline} is the output held once the furnace is loaded, so fuel of the output's type is not counted. */
    SmeltProgress(int count, int baseline, long now) {
        this(count, baseline, now, SmeltingRecipes.STALL_MS * 1_000_000L);
    }

    SmeltProgress(int count, int baseline, long now, long stallNanos) {
        this.count = count;
        this.baseline = baseline;
        this.stallNanos = stallNanos;
        lastGain = now;
    }

    /** Records how much of the output the main inventory holds now; true when more has arrived. */
    boolean observe(int held, long now) {
        int current = Math.clamp(held - baseline, 0, count);
        boolean gained = current > taken;
        if (gained) lastGain = now;
        taken = current;
        return gained;
    }

    int taken() {
        return taken;
    }

    int remaining() {
        return count - taken;
    }

    /** {@code room} is how many more output items the main inventory can take; it matters only with output waiting. */
    Next next(boolean outputWaiting, int room, long now) {
        if (taken >= count) return Next.DONE;
        if (outputWaiting && room <= 0) return Next.FULL;
        // Also bounds a take the server never confirms.
        if (now - lastGain > stallNanos) return Next.STALLED;
        return outputWaiting ? Next.TAKE : Next.WAIT;
    }
}
