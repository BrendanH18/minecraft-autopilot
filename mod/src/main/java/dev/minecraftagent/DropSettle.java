package dev.minecraftagent;

/**
 * The short wait after the last pickaxe breaks, independent of game APIs. The block that broke it still drops, but a
 * new item can't be picked up for 10 ticks and can land out of reach, so a return that starts at once leaves it behind
 * (#112). Walk to matching drops near the player until none remain, for at most about 30 ticks.
 */
final class DropSettle {
    enum Step {
        WAIT,
        WALK,
        DONE
    }

    /** 30 ticks: the 10-tick pickup delay and a walk of a few blocks. */
    static final long LIMIT_NANOS = 1_500_000_000L;
    /** The drop's spawn can reach the client a few ticks after the inventory shows the pickaxe gone. */
    static final long SPAWN_NANOS = 250_000_000L;
    /** Drops within this many blocks of the player are walked to; a mined block is at most about 4.5 blocks away. */
    static final double REACH = 5;

    private DropSettle() {}

    /**
     * {@code nearestDrop} is the distance to the nearest matching item on the ground, or infinity with none. Done once
     * none is near and the count has risen or the drop had time to appear, and always at the limit.
     */
    static Step step(long elapsedNanos, boolean countRose, double nearestDrop) {
        if (elapsedNanos >= LIMIT_NANOS) return Step.DONE;
        if (nearestDrop <= REACH) return Step.WALK;
        return countRose || elapsedNanos >= SPAWN_NANOS ? Step.DONE : Step.WAIT;
    }
}
