package dev.minecraftagent;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.Test;

class StuckWatchTest {
    private static final long SECOND = 1_000_000_000L;

    @Test
    void aStallOfTenSecondsStartsOneEscapeOfAtMostFive() {
        StuckWatch watch = new StuckWatch(0, 0.5, -60, 0.5);
        assertEquals(StuckWatch.Verdict.MOVING, watch.sample(9 * SECOND, 1.4, -60, 0.5, false), "under 2 blocks");
        assertEquals(StuckWatch.Verdict.ESCAPE, watch.sample(10 * SECOND, 1.4, -60, 0.5, false));
        assertTrue(watch.escaping());
        assertEquals(StuckWatch.Verdict.ESCAPING, watch.sample(14 * SECOND, 1.4, -59.5, 0.5, false));
        // Busy doesn't extend an escape that is under way.
        assertEquals(StuckWatch.Verdict.ESCAPING, watch.sample(14 * SECOND + 1, 1.4, -59.5, 0.5, true));
        assertEquals(StuckWatch.Verdict.STUCK, watch.sample(15 * SECOND, 1.4, -60, 0.5, false));
    }

    @Test
    void escapeProgressCountsFromWhereTheEscapeStarted() {
        StuckWatch watch = new StuckWatch(0, 0.5, -60, 0.5);
        assertEquals(StuckWatch.Verdict.ESCAPE, watch.sample(StuckWatch.STALL_NANOS, 2.4, -60, 0.5, false));
        // A jump in place 1.9 blocks from the old anchor is not progress.
        assertEquals(
                StuckWatch.Verdict.ESCAPING, watch.sample(StuckWatch.STALL_NANOS + SECOND / 2, 2.4, -58.9, 0.5, false));
        assertEquals(StuckWatch.Verdict.FREE, watch.sample(StuckWatch.STALL_NANOS + SECOND, 4.5, -60, 0.5, false));
    }

    @Test
    void progressDuringTheEscapeFreesTheTripAndRestartsTheStallClock() {
        StuckWatch watch = new StuckWatch(0, 0.5, -63, 0.5);
        assertEquals(StuckWatch.Verdict.ESCAPE, watch.sample(StuckWatch.STALL_NANOS, 0.5, -63, 0.5, false));
        // Swimming up the well and stepping onto the rim.
        assertEquals(StuckWatch.Verdict.FREE, watch.sample(12 * SECOND, 1.2, -60.5, 0.5, false));
        assertFalse(watch.escaping());
        assertEquals(StuckWatch.Verdict.MOVING, watch.sample(21 * SECOND, 1.2, -60.5, 0.5, false));
        assertEquals(StuckWatch.Verdict.ESCAPE, watch.sample(22 * SECOND, 1.2, -60.5, 0.5, false), "a new stall");
    }

    @Test
    void inWaterTheEscapeEndsOnlyOnceThePlayerLeavesItOrSwimsAcross() {
        StuckWatch well = new StuckWatch(0, 0.5, -63, 0.5);
        assertEquals(StuckWatch.Verdict.ESCAPE, well.gaveUp(3 * SECOND, 0.5, -63, 0.5));
        assertEquals(StuckWatch.Verdict.ESCAPING, well.sample(4 * SECOND, 0.6, -60.7, 0.5, false, true), "surfaced");
        assertEquals(StuckWatch.Verdict.FREE, well.sample(5 * SECOND, 1.3, -60, 0.5, false, false), "on the rim");

        StuckWatch lake = new StuckWatch(0, 0.5, -62, 0.5);
        assertEquals(StuckWatch.Verdict.ESCAPE, lake.sample(StuckWatch.STALL_NANOS, 0.5, -62, 0.5, false));
        assertEquals(StuckWatch.Verdict.FREE, lake.sample(12 * SECOND, 2.6, -61.5, 0.5, false, true), "swam across");

        StuckWatch sinking = new StuckWatch(0, 0.5, -60, 0.5);
        assertEquals(StuckWatch.Verdict.MOVING, sinking.sample(SECOND, 0.5, -63, 0.5, false, true), "not escaping");
    }

    @Test
    void walkingAndBreakingBlocksAreNotStalls() {
        StuckWatch watch = new StuckWatch(0, 0, -60, 0);
        for (int step = 1; step <= 20; step++)
            assertEquals(StuckWatch.Verdict.MOVING, watch.sample(step * 2 * SECOND, step * 2, -60, 0, false));
        // A collection return breaking slow blocks under mining fatigue stays put for long stretches.
        for (int tick = 0; tick <= 30; tick++)
            assertEquals(StuckWatch.Verdict.MOVING, watch.sample((40 + tick) * SECOND, 40, -60, 0, true));
        assertEquals(StuckWatch.Verdict.MOVING, watch.sample(79 * SECOND, 40, -60, 0, false));
        assertEquals(StuckWatch.Verdict.ESCAPE, watch.sample(80 * SECOND, 40, -60, 0, false));
    }

    @Test
    void givingUpBeforeAnyProgressIsTheEscapeAndAfterProgressIsUnreachable() {
        StuckWatch sealed = new StuckWatch(0, 0.5, -60, 0.5);
        assertEquals(StuckWatch.Verdict.ESCAPE, sealed.gaveUp(3 * SECOND, 1.2, -60, 0.5));
        assertEquals(StuckWatch.Verdict.ESCAPING, sealed.sample(4 * SECOND, 0.5, -59, 0.5, false));
        assertEquals(StuckWatch.Verdict.STUCK, sealed.sample(8 * SECOND, 0.5, -60, 0.5, false));

        StuckWatch walked = new StuckWatch(0, 0.5, -60, 0.5);
        assertEquals(StuckWatch.Verdict.MOVING, walked.sample(SECOND, 6.5, -60, 0.5, false));
        assertEquals(StuckWatch.Verdict.UNREACHABLE, walked.gaveUp(2 * SECOND, 6.5, -60, 0.5));

        StuckWatch unsampled = new StuckWatch(0, 0.5, -60, 0.5);
        assertEquals(StuckWatch.Verdict.UNREACHABLE, unsampled.gaveUp(SECOND, 3.5, -60, 0.5));
    }

    @Test
    void escapesStepForwardOnlyIntoWallsOrOntoFooting() {
        assertTrue(StuckWatch.safeStep(true, false, false), "a wall or a step up");
        assertTrue(StuckWatch.safeStep(false, true, true), "flat ground");
        assertFalse(StuckWatch.safeStep(false, true, false), "a drop");
        assertFalse(StuckWatch.safeStep(false, false, true), "water, lava, fire or plants");
    }

    @Test
    void messagesNameTheBlockAsTheBotDoes() {
        assertEquals("Stuck at 160 -60 -1.", StuckWatch.stuck(160.7, -59.99, -0.3));
        assertEquals("Stuck at 160 -63 0; trying to get free.", StuckWatch.escapingMessage(160.5, -63, 0.5));
        assertEquals(
                "Could not return to the starting point; stuck at -5 70 2.", StuckWatch.returnStuck(-4.5, 70.2, 2.9));
    }
}
