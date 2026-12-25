package dev.minecraftagent;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.Test;

class ReflexStatusTest {
    private final ReflexStatus reflex = new ReflexStatus();

    @Test
    void aMealGivesTheJobItsMessageBack() {
        String message = reflex.cover("Started goto", "Paused to eat.");
        assertEquals("Paused to eat.", message);
        assertEquals("Started goto", reflex.uncover(message));
        // Whatever the job wrote in the meantime is newer than the covered message.
        assertEquals("Inventory: 3/8", reflex.uncover("Inventory: 3/8"));
    }

    @Test
    void aMealDuringAnEscapeGivesBackTheMessageFromBeforeBoth() {
        String escaping = reflex.cover("Started home", "Stuck at 1 64 2; trying to get free.");
        assertEquals("Started home", reflex.uncover(reflex.cover(escaping, "Paused to eat.")));
        // A later meal covers the current message, not one from the last pause.
        String retreating = reflex.cover(ReflexStatus.RETREATING, "Paused to eat.");
        assertEquals(ReflexStatus.RETREATING, reflex.uncover(retreating));
    }

    @Test
    void eatingEndsAsReadyOrBackInTheRetreatItInterrupted() {
        reflex.eating();
        assertEquals("Eating", reflex.survival());
        reflex.settle(false);
        assertEquals("Ready", reflex.survival());
        reflex.report(ReflexStatus.RETREATING);
        reflex.eating();
        reflex.settle(true);
        assertEquals(ReflexStatus.RETREATING, reflex.survival());
        reflex.settle(false);
        assertEquals("Ready", reflex.survival(), "a cancelled retreat");
    }

    @Test
    void aReleaseReasonOutlivesTheMealItEndedButNotTheNextSession() {
        reflex.eating();
        reflex.report("Control returned to the player with F8.");
        reflex.settle(false);
        assertEquals("Control returned to the player with F8.", reflex.survival());
        reflex.sessionStarted();
        assertEquals("Ready", reflex.survival());
    }
}
