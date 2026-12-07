package dev.minecraftagent;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.Test;

class DropSettleTest {
    private static final double NONE = Double.POSITIVE_INFINITY;

    @Test
    void aNearDropIsWalkedToUntilTheLimit() {
        // Issue #112: the return started on the first tick without a pickaxe and left the second drop on the ground.
        assertEquals(DropSettle.Step.WALK, DropSettle.step(0, false, 1.2));
        assertEquals(DropSettle.Step.WALK, DropSettle.step(1_000_000_000L, false, DropSettle.REACH));
        assertEquals(DropSettle.Step.WALK, DropSettle.step(400_000_000L, true, 2), "another drop is still near");
        assertEquals(DropSettle.Step.DONE, DropSettle.step(DropSettle.LIMIT_NANOS, false, 1.2), "never past ~30 ticks");
    }

    @Test
    void withNoDropInSightItWaitsBrieflyForTheSpawn() {
        assertEquals(DropSettle.Step.WAIT, DropSettle.step(0, false, NONE));
        assertEquals(DropSettle.Step.WAIT, DropSettle.step(DropSettle.SPAWN_NANOS - 1, false, NONE));
        assertEquals(DropSettle.Step.DONE, DropSettle.step(DropSettle.SPAWN_NANOS, false, NONE));
    }

    @Test
    void aPickedUpDropEndsTheWaitAtOnce() {
        assertEquals(DropSettle.Step.DONE, DropSettle.step(50_000_000L, true, NONE));
    }

    @Test
    void aFarDropIsNotWalkedTo() {
        assertEquals(DropSettle.Step.WAIT, DropSettle.step(0, false, DropSettle.REACH + 0.1));
        assertEquals(DropSettle.Step.DONE, DropSettle.step(DropSettle.SPAWN_NANOS, false, 20));
    }
}
