package dev.minecraftagent;

import java.util.UUID;
import java.util.function.LongSupplier;

/** The ticket coordinates two manual joins. It cannot open a connection or take control. */
final class HandoffTicket {
    enum Phase {
        LEAVING,
        OFFLINE,
        BOT,
        RETURNING
    }

    private final LongSupplier time;
    private String id;
    private long heartbeat;
    private Phase phase;

    HandoffTicket(LongSupplier time) {
        this.time = time;
    }

    boolean active() {
        return id != null;
    }

    Phase phase() {
        return phase;
    }

    String start() {
        if (active()) throw new IllegalStateException("A handoff is already active.");
        id = UUID.randomUUID().toString();
        phase = Phase.LEAVING;
        heartbeat = time.getAsLong();
        return id;
    }

    // The old world can disappear several ticks before the socket closes.
    void observe(boolean originalOpen, boolean disconnected, boolean changedConnection) {
        if (!active()) return;
        if (time.getAsLong() - heartbeat >= 8_000_000_000L) {
            cancel();
        } else if (phase == Phase.LEAVING) {
            if (changedConnection) cancel();
            else if (!originalOpen && disconnected) phase = Phase.OFFLINE;
        } else if (phase != Phase.RETURNING && !disconnected) {
            cancel();
        }
    }

    void request(String ticket, String operation) {
        if (id == null || !id.equals(ticket))
            throw new IllegalStateException("Handoff stopped, expired or interrupted by an early join.");
        switch (operation) {
            case "poll" -> {}
            case "bot" -> {
                if (phase != Phase.OFFLINE) throw new IllegalStateException("Wait for the client to leave.");
                phase = Phase.BOT;
            }
            case "return" -> {
                if (phase != Phase.BOT) throw new IllegalStateException("The bot has not taken its turn.");
                phase = Phase.RETURNING;
            }
            case "finish" -> cancel();
            default -> throw new IllegalArgumentException("Unknown handoff operation.");
        }
        heartbeat = time.getAsLong();
    }

    void cancel() {
        id = null;
        phase = null;
    }
}
