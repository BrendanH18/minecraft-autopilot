package dev.minecraftagent;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.Test;

class TaskHarvestTest {
    @Test
    void aLongApproachLeavesTimeToSettleButDoesNotResetTheWalkBudget() {
        var cut = new TaskHarvest.CutWindow(0);
        assertTrue(cut.advance(11_900_000_000L));
        assertFalse(cut.ready(true, 0.04, 0));
        assertTrue(cut.advance(12_500_000_000L));
        assertTrue(cut.ready(true, 0, -0.08));
        assertFalse(cut.advance(12_610_000_000L));
    }

    @Test
    void floatingOrHoveringHasToLastLongerThanTheTopOfAJump() {
        var cut = new TaskHarvest.CutWindow(0);
        assertTrue(cut.advance(0));
        assertFalse(cut.ready(false, 0, 0));
        assertTrue(cut.advance(50_000_000L));
        assertFalse(cut.ready(false, 0, -0.08));
        assertTrue(cut.advance(100_000_000L));
        assertFalse(cut.ready(false, 0, 0.005));
        assertTrue(cut.advance(150_000_000L));
        assertTrue(cut.ready(false, 0, -0.005));
    }
}
