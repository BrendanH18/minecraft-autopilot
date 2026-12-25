package dev.minecraftagent;

import java.util.UUID;
import java.util.function.LongSupplier;
import java.util.function.Supplier;

/** Only accessed on the Minecraft thread. Expiry uses a monotonic clock. */
public final class ControlLease {
    private static final long TIMEOUT_NANOS = 8_000_000_000L;
    private final LongSupplier clock;
    private final Supplier<String> takeBackKey;
    private String owner;
    private long renewedAt;

    ControlLease(LongSupplier clock, Supplier<String> takeBackKey) {
        this.clock = clock;
        this.takeBackKey = takeBackKey;
    }

    public void acquire(String id) {
        validate(id);
        if (owner != null)
            throw new IllegalStateException(
                    "Another agent owns control. Stop it or press " + takeBackKey.get() + " first.");
        owner = id;
        renewedAt = clock.getAsLong();
    }

    /** The action bar's notice once an agent has control. */
    String notice() {
        return "Minecraft Agent has control. Press " + takeBackKey.get() + " to take it back.";
    }

    public void require(String id) {
        if (owner == null || !owner.equals(id) || expired())
            throw new IllegalStateException("Control was released or expired. Explicitly start a new session.");
    }

    public void heartbeat(String id) {
        require(id);
        renewedAt = clock.getAsLong();
    }

    public boolean active() {
        return owner != null;
    }

    public boolean expired() {
        return owner != null && clock.getAsLong() - renewedAt >= TIMEOUT_NANOS;
    }

    public void release() {
        owner = null;
    }

    private static void validate(String id) {
        if (id == null || !UUID.fromString(id).toString().equals(id))
            throw new IllegalArgumentException("leaseId must be a canonical UUID.");
    }
}
