package dev.minecraftagent;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import java.util.List;
import java.util.UUID;
import java.util.function.LongSupplier;
import java.util.function.Supplier;

/** Owned by the client thread. Only local UI events can create or start a task. The helper can supply a preview
 * but cannot turn it into a start request. Tickets never survive a change of world, player or control. */
final class TaskInbox {
    enum Phase {
        EDIT,
        PREVIEW,
        READY,
        QUEUED,
        RUNNING,
        REPORT
    }

    private final LongSupplier time;
    private final Supplier<String> takeBackKey;
    private String ticket;
    private Phase phase = Phase.EDIT;
    private JsonObject draft = new JsonObject();
    private JsonObject approved;
    private TaskLimits limits = TaskLimits.NONE;
    private long deadline;
    private long lastPoll = Long.MIN_VALUE;
    private String status = "Choose a task or enter your own.";
    private List<String> lines = List.of();
    private int sequence;
    private String progress = "";

    TaskInbox(LongSupplier time, Supplier<String> takeBackKey) {
        this.time = time;
        this.takeBackKey = takeBackKey;
    }

    boolean connected() {
        return lastPoll != Long.MIN_VALUE && time.getAsLong() - lastPoll < 4_000_000_000L;
    }

    String status() {
        return status;
    }

    List<String> lines() {
        return lines;
    }

    String progress() {
        return progress;
    }

    Phase phase() {
        return phase;
    }

    int sequence() {
        return sequence;
    }

    JsonObject draft() {
        return draft.deepCopy();
    }

    boolean pending() {
        return phase == Phase.PREVIEW || phase == Phase.READY || phase == Phase.QUEUED;
    }

    void remember(JsonObject request) {
        if (phase != Phase.EDIT) throw new IllegalStateException("Edit the task before changing the draft.");
        draft = request.deepCopy();
    }

    private void change(Phase phase, String message) {
        this.phase = phase;
        if (phase == Phase.EDIT || phase == Phase.REPORT) limits = TaskLimits.NONE;
        status = message;
        sequence++;
    }

    void edit() {
        ticket = null;
        approved = null;
        progress = "";
        lines = List.of();
        change(Phase.EDIT, "Choose a task or enter your own.");
    }

    void reset() {
        draft = new JsonObject();
        edit();
    }

    void preview(JsonObject request) {
        if (phase != Phase.EDIT) throw new IllegalStateException("A task is already pending.");
        remember(request);
        ticket = UUID.randomUUID().toString();
        deadline = time.getAsLong() + 12_000_000_000L;
        change(Phase.PREVIEW, "Preparing the plan...");
    }

    void tick() {
        if (pending() && time.getAsLong() - deadline >= 0)
            cancel("Request expired. Check the helper and preview again.");
    }

    TaskLimits limits() {
        return phase == Phase.RUNNING ? limits : TaskLimits.NONE;
    }

    boolean runExpired() {
        return limits().minutes() > 0 && time.getAsLong() - deadline >= 0;
    }

    boolean start() {
        tick();
        if (phase != Phase.READY) return false;
        deadline = time.getAsLong() + 8_000_000_000L;
        change(Phase.QUEUED, "Starting task. Press " + takeBackKey.get() + " to cancel.");
        return true;
    }

    /** Called immediately before acquiring a lease, with the same area the player previewed. */
    void requireApproval(String id, JsonObject area) {
        tick();
        if (id == null && !pending()) return;
        if (phase != Phase.QUEUED || !ticket.equals(id) || !approved.equals(area))
            throw new IllegalStateException("This request has expired or the work area changed. Preview again.");
    }

    void acquired(String id) {
        if (id == null) {
            if (phase == Phase.REPORT) edit();
            return;
        }
        progress = "Starting task";
        deadline = time.getAsLong() + limits.minutes() * 60_000_000_000L;
        change(Phase.RUNNING, progress);
    }

    void cancel(String message) {
        if (!pending() && phase != Phase.RUNNING) return;
        ticket = null;
        approved = null;
        lines = phase == Phase.RUNNING ? List.of("Check inventory and the last action before retrying.") : List.of();
        progress = "";
        change(Phase.REPORT, message);
    }

    void released(String message) {
        if (phase != Phase.RUNNING) return;
        // The helper sends the independently verified report after the lease is released.
        lines = List.of(progress, "Check the result before repeating a task.");
        progress = "";
        approved = null;
        change(Phase.REPORT, message);
    }

    private static String text(JsonElement field, String key, int limit) {
        if (field == null
                || !field.isJsonPrimitive()
                || !field.getAsJsonPrimitive().isString())
            throw new IllegalArgumentException("Missing task " + key + ".");
        String value = field.getAsString();
        if (value.length() > limit) throw new IllegalArgumentException("Task text too long.");
        return value.replaceAll("[\\p{Cntrl}\u00a7]", " ");
    }

    private static List<String> readLines(JsonObject body) {
        JsonArray rows = body.getAsJsonArray("lines");
        if (rows == null || rows.size() > 32) throw new IllegalArgumentException("Invalid task details.");
        var result = new java.util.ArrayList<String>();
        for (JsonElement row : rows) result.add(text(row, "line", 200));
        return List.copyOf(result);
    }

    JsonObject handle(JsonObject body) {
        tick();
        String action = text(body.get("action"), "action", 24);
        JsonObject reply = new JsonObject();
        reply.addProperty("ok", true);
        if (action.equals("poll")) {
            lastPoll = time.getAsLong();
            if (phase == Phase.PREVIEW || phase == Phase.QUEUED) {
                reply.addProperty("request", phase == Phase.PREVIEW ? "preview" : "run");
                reply.addProperty("ticket", ticket);
                reply.add("draft", draft.deepCopy());
            }
            return reply;
        }
        if (ticket == null || !ticket.equals(text(body.get("ticket"), "ticket", 40)))
            throw new IllegalStateException("Expired task ticket.");
        switch (action) {
            case "preview" -> {
                if (phase != Phase.PREVIEW) throw new IllegalStateException("Preview no longer requested.");
                JsonObject area = body.getAsJsonObject("area");
                if (area == null) throw new IllegalArgumentException("Missing work area.");
                TaskArea.requireDraft(area, draft);
                limits = TaskLimits.fromPreview(draft, body);
                lines = readLines(body);
                approved = area.deepCopy();
                deadline = time.getAsLong() + 90_000_000_000L;
                change(Phase.READY, "Review the plan. Start gives control to the agent.");
            }
            case "progress" -> {
                if (phase != Phase.RUNNING) throw new IllegalStateException("Task no longer running.");
                progress = text(body.get("status"), "status", 180);
            }
            case "report" -> {
                if (phase != Phase.REPORT && phase != Phase.PREVIEW && phase != Phase.QUEUED)
                    throw new IllegalStateException("No task report expected.");
                String message = text(body.get("status"), "status", 180);
                lines = readLines(body);
                ticket = null;
                approved = null;
                change(Phase.REPORT, message);
            }
            default -> throw new IllegalArgumentException("Unknown task operation.");
        }
        return reply;
    }
}
