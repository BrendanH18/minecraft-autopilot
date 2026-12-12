package dev.minecraftagent;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.Test;

class SmeltProgressTest {
    private static final long SECOND = 1_000_000_000L;

    @Test
    void countsOnlyOutputGainedSinceTheFurnaceWasLoaded() {
        // Five charcoal were already held when the furnace was loaded.
        SmeltProgress progress = new SmeltProgress(4, 5, 0);
        assertFalse(progress.observe(5, SECOND));
        assertEquals(0, progress.taken());
        assertEquals(4, progress.remaining());
        assertTrue(progress.observe(6, 2 * SECOND));
        assertFalse(progress.observe(6, 3 * SECOND), "the same count is no new gain");
        assertTrue(progress.observe(8, 4 * SECOND));
        assertEquals(3, progress.taken());
        assertEquals(1, progress.remaining());
    }

    @Test
    void neverReportsMoreThanRequestedOrLessThanNone() {
        SmeltProgress progress = new SmeltProgress(2, 3, 0);
        // Returned fuel of the output's type must not count past the request.
        assertTrue(progress.observe(9, SECOND));
        assertEquals(2, progress.taken());
        assertEquals(0, progress.remaining());
        // The player used some of the item meanwhile.
        progress.observe(1, 2 * SECOND);
        assertEquals(0, progress.taken());
    }

    @Test
    void followsAServerCorrectionDownAgain() {
        SmeltProgress progress = new SmeltProgress(3, 0, 0);
        assertTrue(progress.observe(2, SECOND));
        assertFalse(progress.observe(1, 2 * SECOND), "the server took a predicted item back");
        assertEquals(1, progress.taken());
        assertTrue(progress.observe(2, 3 * SECOND));
    }

    @Test
    void takesWaitingOutputWhileThereIsRoomAndFailsWhenThereIsNone() {
        SmeltProgress progress = new SmeltProgress(3, 0, 0);
        assertEquals(SmeltProgress.Next.WAIT, progress.next(false, 0, SECOND));
        assertEquals(SmeltProgress.Next.TAKE, progress.next(true, 64, SECOND));
        assertEquals(
                SmeltProgress.Next.TAKE, progress.next(true, 1, SECOND), "a partial take; the rest then has no room");
        assertEquals(SmeltProgress.Next.FULL, progress.next(true, 0, SECOND));
    }

    @Test
    void isDoneOnceEveryRequestedItemIsHeld() {
        SmeltProgress progress = new SmeltProgress(2, 0, 0);
        progress.observe(1, SECOND);
        assertEquals(SmeltProgress.Next.WAIT, progress.next(false, 0, SECOND));
        progress.observe(2, 2 * SECOND);
        assertEquals(SmeltProgress.Next.DONE, progress.next(false, 0, 2 * SECOND));
        assertEquals(SmeltProgress.Next.DONE, progress.next(true, 0, 99 * SECOND), "done wins over anything else");
    }

    @Test
    void stallsThirtySecondsAfterTheLastGain() {
        SmeltProgress progress = new SmeltProgress(3, 0, 10 * SECOND);
        assertEquals(SmeltProgress.Next.WAIT, progress.next(false, 0, 40 * SECOND), "exactly 30 s is not yet a stall");
        assertEquals(SmeltProgress.Next.STALLED, progress.next(false, 0, 40 * SECOND + 1));
        // A gain restarts the wait.
        progress.observe(1, 39 * SECOND);
        assertEquals(SmeltProgress.Next.WAIT, progress.next(false, 0, 69 * SECOND));
        assertEquals(SmeltProgress.Next.STALLED, progress.next(false, 0, 69 * SECOND + 1));
        // Output that stays in the furnace although there is room is a stall too, not an endless retry.
        assertEquals(SmeltProgress.Next.STALLED, progress.next(true, 64, 70 * SECOND));
        assertEquals(SmeltProgress.Next.FULL, progress.next(true, 0, 70 * SECOND), "no room is reported as such");
    }

    @Test
    void theStallLimitIsTheSharedOne() {
        assertEquals(30_000, SmeltingRecipes.STALL_MS);
        SmeltProgress progress = new SmeltProgress(1, 0, 0, 5 * SECOND);
        assertEquals(SmeltProgress.Next.WAIT, progress.next(false, 0, 5 * SECOND));
        assertEquals(SmeltProgress.Next.STALLED, progress.next(false, 0, 5 * SECOND + 1));
    }
}
