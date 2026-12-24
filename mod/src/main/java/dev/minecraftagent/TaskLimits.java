package dev.minecraftagent;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import java.util.HashMap;
import java.util.Map;
import java.util.regex.Pattern;

/** Player-entered F7 limits. The helper plans around them and the game checks them again at the point of use. */
record TaskLimits(int minutes, Map<String, Integer> reserve) {
    static final TaskLimits NONE = new TaskLimits(0, Map.of());
    private static final Pattern ENTRY =
            Pattern.compile("(?:minecraft:)?(oak_log|oak_planks|stick|cobblestone|coal):0*([0-9]{1,4})");

    static TaskLimits fromPreview(JsonObject draft, JsonObject preview) {
        String time = draft.has("minutes") ? draft.get("minutes").getAsString() : "";
        String keep = draft.has("keep") ? draft.get("keep").getAsString() : "";
        // Older helpers don't know about either field. Never approve a limit they ignored.
        if (!preview.has("minutes") && !preview.has("reserve") && time.isEmpty() && keep.isEmpty()) return NONE;
        if (!preview.has("reserve") || !preview.get("reserve").isJsonObject()) throw mismatch();
        int minutes = positive(preview.get("minutes"), 120);
        if (!time.isEmpty() && (!time.matches("[0-9]{1,3}") || minutes != Integer.parseInt(time))) throw mismatch();
        JsonObject planned = preview.getAsJsonObject("reserve");
        Map<String, Integer> reserve = new HashMap<>();
        if (!keep.isEmpty()) {
            for (String entry : keep.split(",", -1)) {
                var match = ENTRY.matcher(entry.trim());
                if (!match.matches()) throw mismatch();
                String name = "minecraft:" + match.group(1);
                int amount = positive(planned.get(name), 36 * 64);
                if (amount != Integer.parseInt(match.group(2)) || reserve.put(name, amount) != null) throw mismatch();
            }
        }
        if (planned.size() != reserve.size()) throw mismatch();
        return new TaskLimits(minutes, Map.copyOf(reserve));
    }

    private static int positive(JsonElement field, int max) {
        if (field == null
                || !field.isJsonPrimitive()
                || !field.getAsJsonPrimitive().isNumber()) throw mismatch();
        double value = field.getAsDouble();
        if (value >= 1 && value <= max && value == Math.floor(value)) return (int) value;
        throw mismatch();
    }

    private static IllegalArgumentException mismatch() {
        return new IllegalArgumentException(
                "Time limit or reserves differ. Check the helper version and preview again.");
    }

    void requireSpend(String name, int held, int amount) {
        Integer keep = reserve.get(name);
        if (keep != null && held - amount < keep)
            throw new IllegalStateException(
                    "Need to keep " + keep + " " + JobMessages.shortId(name) + " in inventory.");
    }

    CraftingRecipes.Plan checkCraft(CraftingRecipes.Recipe recipe, int count, Map<String, Integer> held) {
        var plan = CraftingRecipes.plan(recipe, CraftingRecipes.craftsFor(recipe, count), held);
        plan.consume().forEach((name, amount) -> requireSpend(name, held.get(name), amount));
        return plan;
    }

    void requireSmelt(SmeltingRecipes.Plan plan, Iterable<SmeltingRecipes.Stack> stacks) {
        for (String name : reserve.keySet()) {
            int amount = plan.input().name().equals(name) ? plan.input().count() : 0;
            if (plan.fuel().name().equals(name)) amount += plan.fuel().count();
            if (amount == 0) continue;
            int held = 0;
            for (var stack : stacks) if (name.equals(stack.name())) held += stack.count();
            requireSpend(name, held, amount);
        }
    }
}
