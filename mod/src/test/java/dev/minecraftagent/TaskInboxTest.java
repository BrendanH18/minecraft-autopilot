package dev.minecraftagent;

import static org.junit.jupiter.api.Assertions.*;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import java.util.concurrent.atomic.AtomicLong;
import org.junit.jupiter.api.Test;

class TaskInboxTest {
    private final AtomicLong clock = new AtomicLong();
    private String takeBackKey = "F8";
    private final TaskInbox inbox = new TaskInbox(clock::get, () -> takeBackKey);
    private final JsonObject area = new JsonObject();

    TaskInboxTest() {
        area.addProperty("radius", 24);
        area.add("protect", new JsonArray());
    }

    private static JsonObject message(String action) {
        JsonObject json = new JsonObject();
        json.addProperty("action", action);
        return json;
    }

    private String preview() {
        inbox.preview(message("draft"));
        String ticket = inbox.handle(message("poll")).get("ticket").getAsString();
        JsonObject reply = message("preview");
        reply.addProperty("ticket", ticket);
        reply.add("area", area);
        reply.add("lines", new JsonArray());
        inbox.handle(reply);
        return ticket;
    }

    @Test
    void changedPermissionNeverEnablesStart() {
        inbox.preview(message("draft"));
        JsonObject reply = message("preview");
        reply.addProperty("ticket", inbox.handle(message("poll")).get("ticket").getAsString());
        area.addProperty("radius", 30);
        reply.add("area", area);
        reply.add("lines", new JsonArray());
        assertThrows(IllegalArgumentException.class, () -> inbox.handle(reply));
        assertFalse(inbox.start());
    }

    @Test
    void onlyLocalStartApprovesOneRequestAndOneArea() {
        String ticket = preview();
        assertThrows(IllegalStateException.class, () -> inbox.requireApproval(ticket, area));
        assertThrows(IllegalStateException.class, () -> inbox.requireApproval(null, null));
        assertFalse(inbox.handle(message("poll")).has("request"));
        assertTrue(inbox.start());
        assertFalse(inbox.start());
        assertThrows(IllegalStateException.class, () -> inbox.requireApproval(ticket, new JsonObject()));
        inbox.requireApproval(ticket, area);
        inbox.acquired(ticket);
        assertThrows(IllegalStateException.class, () -> inbox.requireApproval(ticket, area));
        inbox.released("released");
        assertThrows(IllegalStateException.class, () -> inbox.requireApproval(ticket, area));
    }

    @Test
    void theQueuedPromptNamesTheBoundTakeoverKey() {
        preview();
        assertTrue(inbox.start());
        assertEquals("Starting task. Press F8 to cancel.", inbox.status());
        inbox.edit();
        takeBackKey = "Mouse 4";
        preview();
        assertTrue(inbox.start());
        assertEquals("Starting task. Press Mouse 4 to cancel.", inbox.status());
    }

    @Test
    void stopEditWorldChangeAndExpiryInvalidateEvenALateTakeover() {
        for (int i = 0; i < 4; i++) {
            inbox.edit();
            String ticket = preview();
            assertTrue(inbox.start());
            switch (i) {
                case 0 -> inbox.cancel("takeover");
                case 1 -> inbox.reset();
                case 2 -> inbox.edit();
                default -> clock.addAndGet(8_000_000_000L);
            }
            assertThrows(IllegalStateException.class, () -> inbox.requireApproval(ticket, area));
            assertFalse(inbox.handle(message("poll")).has("request"));
        }
    }

    @Test
    void stalePreviewCannotReplaceALaterDraft() {
        inbox.preview(message("first"));
        JsonObject late = message("preview");
        late.addProperty("ticket", inbox.handle(message("poll")).get("ticket").getAsString());
        inbox.edit();
        inbox.preview(message("second"));
        assertThrows(IllegalStateException.class, () -> inbox.handle(late));
        assertEquals("second", inbox.draft().get("action").getAsString());
        clock.addAndGet(12_000_000_000L);
        inbox.tick();
        assertFalse(inbox.start());
        assertFalse(inbox.connected());
    }

    @Test
    void aRestoredDraftCannotReuseAnApprovalOrChangeAfterPreview() {
        String first = preview();
        JsonObject form = inbox.draft();
        assertThrows(IllegalStateException.class, () -> inbox.remember(new JsonObject()));
        inbox.reset();
        inbox.remember(form);
        assertEquals(TaskInbox.Phase.EDIT, inbox.phase());
        assertFalse(inbox.handle(message("poll")).has("draft"));
        assertFalse(inbox.start());
        inbox.preview(form);
        String second = inbox.handle(message("poll")).get("ticket").getAsString();
        assertNotEquals(first, second);
        JsonObject reply = message("preview");
        reply.addProperty("ticket", first);
        reply.add("area", area);
        reply.add("lines", new JsonArray());
        assertThrows(IllegalStateException.class, () -> inbox.handle(reply));
        assertFalse(inbox.start());
        reply.addProperty("ticket", second);
        inbox.handle(reply);
        assertTrue(inbox.start());
        assertThrows(IllegalStateException.class, () -> inbox.requireApproval(first, area));
        inbox.requireApproval(second, area);
    }

    @Test
    void onlyAMatchingPreviewEnablesStartAndItsClockBeginsAtTakeover() {
        JsonObject draft = new JsonObject();
        draft.addProperty("minutes", "2");
        draft.addProperty("keep", "oak_log:4");
        inbox.preview(draft);
        JsonObject reply = message("preview");
        String ticket = inbox.handle(message("poll")).get("ticket").getAsString();
        reply.addProperty("ticket", ticket);
        reply.add("area", area);
        reply.add("lines", new JsonArray());
        assertThrows(IllegalArgumentException.class, () -> inbox.handle(reply));
        assertFalse(inbox.start());
        reply.addProperty("minutes", 2);
        var reserve = new JsonObject();
        reply.add("reserve", reserve);
        assertThrows(IllegalArgumentException.class, () -> inbox.handle(reply));
        assertFalse(inbox.start());
        reserve.addProperty("minecraft:oak_log", 4);
        inbox.handle(reply);
        clock.addAndGet(80_000_000_000L);
        assertTrue(inbox.start());
        clock.addAndGet(7_000_000_000L);
        inbox.requireApproval(ticket, area);
        inbox.acquired(ticket);
        reserve.addProperty("minecraft:oak_log", 1);
        assertEquals(4, inbox.limits().reserve().get("minecraft:oak_log"));
        clock.addAndGet(119_999_999_999L);
        assertFalse(inbox.runExpired());
        clock.incrementAndGet();
        assertTrue(inbox.runExpired());
        inbox.cancel("Task timed out.");
        assertFalse(inbox.runExpired());
        assertEquals(TaskLimits.NONE, inbox.limits());
        reply.addProperty("action", "report");
        reply.addProperty("status", "Verified");
        assertThrows(IllegalStateException.class, () -> inbox.handle(reply));
        assertEquals("Task timed out.", inbox.status());
    }
}
