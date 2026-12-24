package dev.minecraftagent;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import dev.minecraftagent.BuildingRules.Cell;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;

/** Permissions for one task, parsed before control is acquired. Mirrors src/task-area.js. */
record TaskArea(
        Cell home,
        int radius,
        Box plot,
        List<Box> protect,
        Cell storage,
        Cell station,
        List<Cell> build,
        ArrayDeque<String> batches,
        String fuel) {
    record Box(Cell min, Cell max) {
        boolean contains(Cell p) {
            return min.x() <= p.x()
                    && p.x() <= max.x()
                    && min.y() <= p.y()
                    && p.y() <= max.y()
                    && min.z() <= p.z()
                    && p.z() <= max.z();
        }
    }

    static TaskArea parse(JsonObject json, JsonObject savedHome, Cell player) {
        if (json == null
                || !Set.of("home", "radius", "plot", "protect", "station", "storage", "build", "batches", "fuel")
                        .containsAll(json.keySet()))
            throw new IllegalArgumentException("Unknown or missing task permissions.");
        Cell home = cell(json.get("home"));
        if (savedHome == null || !home.equals(cell(savedHome)))
            throw new IllegalArgumentException("Save home and preview again.");
        int radius = integer(json, "radius", 6, 64);
        Box plot = json.has("plot") ? box(json.get("plot")) : null;
        List<Box> exclusions = new ArrayList<>();
        if (!json.has("protect")
                || !json.get("protect").isJsonArray()
                || json.getAsJsonArray("protect").size() > 8)
            throw new IllegalArgumentException("Expected up to eight protected boxes.");
        for (JsonElement region : json.getAsJsonArray("protect")) exclusions.add(box(region));
        List<Cell> cells = new ArrayList<>();
        if (json.has("build")) {
            if (!json.get("build").isJsonArray()
                    || json.getAsJsonArray("build").isEmpty()
                    || json.getAsJsonArray("build").size() > 64)
                throw new IllegalArgumentException("Expected 1 to 64 build positions.");
            for (JsonElement point : json.getAsJsonArray("build")) cells.add(cell(point));
        }
        if (!json.has("batches")
                || !json.get("batches").isJsonArray()
                || json.getAsJsonArray("batches").size() > 16)
            throw new IllegalArgumentException("Missing or invalid task amounts.");
        ArrayDeque<String> batches = new ArrayDeque<>();
        for (JsonElement element : json.getAsJsonArray("batches")) {
            String value = element.getAsString();
            if (!value.matches("(collect|deposit|withdraw|smelt|craft|build):minecraft:[a-z0-9_]+:[1-9][0-9]?"))
                throw new IllegalArgumentException("Invalid task amount.");
            batches.add(value);
        }
        String fuel = json.has("fuel") ? json.get("fuel").getAsString() : null;
        if (fuel != null
                && !Set.of("minecraft:coal", "minecraft:oak_log", "minecraft:oak_planks")
                        .contains(fuel)) throw new IllegalArgumentException("Invalid task fuel.");
        TaskArea area = new TaskArea(
                home,
                radius,
                plot,
                List.copyOf(exclusions),
                json.has("storage") ? cell(json.get("storage")) : null,
                json.has("station") ? cell(json.get("station")) : null,
                List.copyOf(cells),
                batches,
                fuel);
        if (!area.within(player)) throw new IllegalArgumentException("Move inside the task radius around home.");
        if (plot != null) {
            Cell min = plot.min(), max = plot.max();
            long volume = (max.x() - min.x() + 1L) * (max.z() - min.z() + 1L) * (max.y() - min.y() + 1L);
            if (!area.within(min) || !area.within(max) || volume > 4096)
                throw new IllegalArgumentException("Gathering plot too large or outside the task radius.");
        }
        if (area.storage != null) area.requireEditable(area.storage);
        if (area.station != null) area.requireEditable(area.station);
        for (Cell p : area.build) area.requireEditable(p);
        return area;
    }

    // A helper can leave an unused address out (the form remembers fields between jobs).
    // It must never add a target the player did not mark, or omit a protected box.
    static void requireDraft(JsonObject area, JsonObject draft) {
        String radius = field(draft, "radius");
        if (!radius.matches("0*[0-9]{0,2}")) throw mismatch();
        if (integer(area, "radius", 6, 64) != (radius.isEmpty() ? 24 : Integer.parseInt(radius))) throw mismatch();
        for (String key : List.of("storage", "station")) {
            if (area.has(key) && !cell(area.get(key)).equals(mark(draft, key))) throw mismatch();
        }
        if (area.has("plot") && !box(area.get("plot")).equals(markedBox(draft, "plot"))) throw mismatch();
        boolean exclude = !field(draft, "protectStart").isEmpty()
                || !field(draft, "protectEnd").isEmpty();
        if (!area.has("protect") || !area.get("protect").isJsonArray()) throw mismatch();
        var protect = area.getAsJsonArray("protect");
        if (protect.size() != (exclude ? 1 : 0)
                || exclude && !box(protect.get(0)).equals(markedBox(draft, "protect"))) throw mismatch();
        if (area.has("build")) {
            Cell origin = mark(draft, "at");
            var cells = area.getAsJsonArray("build");
            int i = 0;
            for (int y = 0; y < 3; y++)
                for (int z = 0; z < 4; z++)
                    for (int x = 0; x < 4; x++) {
                        if (y < 2 && (z == 0 && x == 1 || x > 0 && x < 3 && z > 0 && z < 3)) continue;
                        Cell expected = new Cell(origin.x() + x, origin.y() + y, origin.z() + z);
                        if (i >= cells.size() || !cell(cells.get(i++)).equals(expected)) throw mismatch();
                    }
            if (i != cells.size()) throw mismatch();
        }
    }

    private static IllegalArgumentException mismatch() {
        return new IllegalArgumentException("The preview does not match the marked work area.");
    }

    private static String field(JsonObject draft, String key) {
        return draft.has(key) ? draft.get(key).getAsString().trim() : "";
    }

    private static Cell mark(JsonObject draft, String key) {
        String value = field(draft, key);
        if (!value.matches("-?[0-9]+,-?[0-9]+,-?[0-9]+")) throw mismatch();
        String[] p = value.split(",");
        try {
            return new Cell(Integer.parseInt(p[0]), Integer.parseInt(p[1]), Integer.parseInt(p[2]));
        } catch (NumberFormatException invalid) {
            throw mismatch();
        }
    }

    private static Box markedBox(JsonObject draft, String key) {
        Cell a = mark(draft, key + "Start"), b = mark(draft, key + "End");
        return new Box(
                new Cell(Math.min(a.x(), b.x()), Math.min(a.y(), b.y()), Math.min(a.z(), b.z())),
                new Cell(Math.max(a.x(), b.x()), Math.max(a.y(), b.y()), Math.max(a.z(), b.z())));
    }

    boolean within(Cell p) {
        return Math.abs(p.x() - home.x()) < radius && Math.abs(p.z() - home.z()) < radius;
    }

    boolean harvestable(Cell p) {
        return plot != null && plot.contains(p) && !excluded(p);
    }

    private boolean excluded(Cell p) {
        return protect.stream().anyMatch(b -> b.contains(p));
    }

    private void requireEditable(Cell p) {
        if (Math.hypot(Math.hypot(p.x() - home.x(), p.z() - home.z()), p.y() - home.y()) > 12)
            throw new IllegalArgumentException("Keep storage, workstations and the shed within 12 blocks of home.");
        if (!within(p) || excluded(p))
            throw new IllegalArgumentException("Target is protected or outside the task radius.");
    }

    void requireAction(String type, JsonObject action, List<Cell> cells) {
        boolean allowed = switch (type) {
            case "home", "eat", "wait", "inspect_blocks" -> true;
            case "collect" -> plot != null && item(action, "block").equals("oak_log");
            case "build" -> item(action, "block").equals("cobblestone") && build.containsAll(cells);
            case "inspect_storage" ->
                storage != null
                        && action.has("containers")
                        && action.getAsJsonArray("containers").size() == 1
                        && storage.equals(
                                cell(action.getAsJsonArray("containers").get(0)));
            case "withdraw" ->
                storage != null
                        && action.has("count")
                        && Set.of("oak_log", "coal", "cobblestone").contains(item(action, "item"));
            case "deposit" ->
                storage != null && action.has("count") && item(action, "item").equals("oak_log");
            case "craft" ->
                Set.of("stick", "oak_planks").contains(item(action, "item"))
                        || station != null
                                && Set.of("stone_pickaxe", "stone_axe", "stone_shovel")
                                        .contains(item(action, "item"));
            case "smelt" ->
                station != null && fuel != null && item(action, "item").equals("charcoal");
            default -> false;
        };
        if (!allowed) throw new IllegalArgumentException(type + " is outside this task's permissions.");
        if (Set.of("collect", "withdraw", "deposit", "build", "smelt", "craft").contains(type)) {
            String name = item(action, type.equals("collect") || type.equals("build") ? "block" : "item");
            int count = type.equals("build") ? cells.size() : integer(action, "count", 1, 64);
            if (!(type + ":minecraft:" + name + ":" + count).equals(batches.peek()))
                throw new IllegalArgumentException("Action or amount outside task permissions.");
            batches.remove();
        }
    }

    private static String item(JsonObject action, String key) {
        return action.get(key).getAsString().replaceFirst("^minecraft:", "");
    }

    private static int integer(JsonObject json, String key, int min, int max) {
        JsonElement field = json.get(key);
        if (field != null
                && field.isJsonPrimitive()
                && field.getAsJsonPrimitive().isNumber()) {
            double n = field.getAsDouble();
            if (n >= min && n <= max && n == Math.floor(n)) return (int) n;
        }
        throw new IllegalArgumentException("Invalid task coordinate or limit: " + key);
    }

    private static Cell cell(JsonElement element) {
        if (element == null
                || !element.isJsonObject()
                || element.getAsJsonObject().size() != 3)
            throw new IllegalArgumentException("Expected a block position.");
        JsonObject p = element.getAsJsonObject();
        return new Cell(
                integer(p, "x", -29_999_984, 29_999_984),
                integer(p, "y", -64, 320),
                integer(p, "z", -29_999_984, 29_999_984));
    }

    private static Box box(JsonElement element) {
        if (!element.isJsonObject() || element.getAsJsonObject().size() != 2)
            throw new IllegalArgumentException("Expected two block positions.");
        JsonObject b = element.getAsJsonObject();
        Box box = new Box(cell(b.get("min")), cell(b.get("max")));
        if (!box.contains(box.min)) throw new IllegalArgumentException("Invalid block range.");
        return box;
    }
}
