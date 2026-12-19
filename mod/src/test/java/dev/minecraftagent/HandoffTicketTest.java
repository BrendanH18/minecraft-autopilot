package dev.minecraftagent;

import static org.junit.jupiter.api.Assertions.*;

import java.util.concurrent.atomic.AtomicLong;
import org.junit.jupiter.api.Test;

class HandoffTicketTest {
    private final AtomicLong now = new AtomicLong();
    private final HandoffTicket handoff = new HandoffTicket(now::get);

    @Test
    void requiresAnEmptyClientAndAClosedSocketBeforeAllowingOneBot() {
        String token = handoff.start();
        assertThrows(IllegalStateException.class, handoff::start);
        handoff.observe(true, true, false);
        assertThrows(IllegalStateException.class, () -> handoff.request(token, "bot"));
        handoff.observe(false, false, false);
        assertThrows(IllegalStateException.class, () -> handoff.request(token, "bot"));
        handoff.observe(false, true, false);
        assertThrows(IllegalStateException.class, () -> handoff.request("other", "bot"));
        assertThrows(IllegalStateException.class, () -> handoff.request(token, "return"));
        handoff.request(token, "bot");
        assertThrows(IllegalStateException.class, () -> handoff.request(token, "bot"));
        handoff.request(token, "return");
        handoff.observe(false, false, true);
        assertEquals(HandoffTicket.Phase.RETURNING, handoff.phase());
        handoff.request(token, "finish");
        assertFalse(handoff.active());
        assertThrows(IllegalStateException.class, () -> handoff.request(token, "poll"));
    }

    @Test
    void cancelledExpiredOrInterruptedTicketsCannotResume() {
        for (int i = 0; i < 5; i++) {
            String token = handoff.start();
            switch (i) {
                case 0 -> handoff.cancel();
                case 1 -> handoff.observe(false, false, true);
                case 2 -> {
                    now.addAndGet(8_000_000_000L);
                    handoff.observe(false, true, false);
                }
                default -> {
                    handoff.observe(false, true, false);
                    if (i == 4) handoff.request(token, "bot");
                    handoff.observe(false, false, true);
                }
            }
            assertFalse(handoff.active());
            assertThrows(IllegalStateException.class, () -> handoff.request(token, "poll"));
        }
    }
}
