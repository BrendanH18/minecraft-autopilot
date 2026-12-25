package dev.minecraftagent;

/** What the bridge and HUD say while eating, retreating or escaping, and the job message those cover meanwhile. */
final class ReflexStatus {
    static final String RETREATING = "Low health: retreating home";
    private static final String EATING = "Eating";
    private static final String READY = "Ready";

    private String survival = "Idle";
    private String covered;
    private String cover;

    String survival() {
        return survival;
    }

    void report(String status) {
        survival = status;
    }

    void sessionStarted() {
        survival = READY;
    }

    void eating() {
        survival = EATING;
    }

    /** After a meal or a retreat ends. A release or a failure has already reported its own status, which stays. */
    void settle(boolean retreating) {
        if (survival.equals(EATING) || survival.equals(RETREATING)) survival = retreating ? RETREATING : READY;
    }

    /** A meal can interrupt an escape; the job's own message is then the one beneath both. */
    String cover(String current, String message) {
        if (!current.equals(cover)) covered = current;
        cover = message;
        return message;
    }

    String uncover(String current) {
        return current.equals(cover) ? covered : current;
    }
}
