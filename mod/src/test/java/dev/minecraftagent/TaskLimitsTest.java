package dev.minecraftagent;

import static org.junit.jupiter.api.Assertions.*;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

class TaskLimitsTest {
    private static final String OAK = "minecraft:oak_log";
    private static final String STONE = "minecraft:cobblestone";
    private static final String PLANKS = "minecraft:oak_planks";
    private static final String COAL = "minecraft:coal";

    private static TaskLimits preview(String minutes, String keep, String json) {
        var draft = new JsonObject();
        draft.addProperty("minutes", minutes);
        draft.addProperty("keep", keep);
        return TaskLimits.fromPreview(draft, JsonParser.parseString(json).getAsJsonObject());
    }

    @Test
    void aHelperMustAcknowledgeEveryExplicitLimit() {
        String both = """
                {"minutes":7,"reserve":{"minecraft:coal":1,"minecraft:oak_log":4}}
                """;
        assertEquals(TaskLimits.NONE, preview("", "", "{}"));
        assertEquals(new TaskLimits(7, Map.of(OAK, 4, COAL, 1)), preview("7", "oak_log:4, minecraft:coal:1", both));
        assertEquals(4, preview("007", "oak_log:00004,coal:01", both).reserve().get(OAK));
        var overflow = assertThrows(
                IllegalArgumentException.class, () -> preview("7", "oak_log:" + "9".repeat(100) + ",coal:1", both));
        assertTrue(overflow.getMessage().contains("Time limit or reserves differ"));
        for (String minutes : List.of("8", "7.0", "+7", "7e0", "0", "121"))
            assertThrows(IllegalArgumentException.class, () -> preview(minutes, "oak_log:4,coal:1", both));
        for (String keep : List.of(
                "",
                "oak_log:4",
                "oak_log:4,coal:1,",
                "coal:1,oak_log:4,coal:1",
                "oak_log:3,coal:1",
                "oak_log:4,coal:-1",
                "oak_log:4,coal:0",
                "oak_log:4,coal:1,bread:1"))
            assertThrows(IllegalArgumentException.class, () -> preview("7", keep, both));
        for (String invalid : List.of(
                "{}",
                "{\"minutes\":7}",
                "{\"minutes\":7,\"reserve\":null}",
                "{\"minutes\":7,\"reserve\":{\"minecraft:coal\":\"1\"}}",
                "{\"minutes\":7,\"reserve\":{\"minecraft:coal\":1.5}}",
                "{\"minutes\":121,\"reserve\":{\"minecraft:coal\":1}}"))
            assertThrows(IllegalArgumentException.class, () -> preview("", "coal:1", invalid));
        assertThrows(IllegalArgumentException.class, () -> preview("1", "", "{}"));
        assertThrows(
                IllegalArgumentException.class,
                () -> preview("", "stick:2305", "{\"minutes\":10,\"reserve\":{\"minecraft:stick\":2305}}"));
        assertThrows(
                IllegalArgumentException.class,
                () -> preview("", "bread:1", "{\"minutes\":10,\"reserve\":{\"minecraft:bread\":1}}"));
    }

    @Test
    void aWalkCannotTurnTheLastReservedStackIntoSpendableMaterial() {
        var limits = new TaskLimits(10, Map.of(OAK, 4, STONE, 2, PLANKS, 2));
        limits.requireSpend(OAK, 12, 8);
        assertThrows(IllegalStateException.class, () -> limits.requireSpend(OAK, 11, 8));
        limits.requireSpend(STONE, 40, 38);
        assertThrows(IllegalStateException.class, () -> limits.requireSpend(STONE, 2, 1));
        var sticks = CraftingRecipes.get("stick");
        limits.checkCraft(sticks, 6, Map.of(PLANKS, 6));
        assertThrows(IllegalStateException.class, () -> limits.checkCraft(sticks, 6, Map.of(PLANKS, 5)));
        var axe = CraftingRecipes.get("stone_axe");
        assertThrows(
                IllegalStateException.class,
                () -> limits.checkCraft(axe, 1, Map.of(STONE, 4, "minecraft:stick", 2, "minecraft:blackstone", 3)));
    }

    @Test
    void aCharcoalBatchAccountsForBothTheInputAndFuelAcrossStacks() {
        var limits = new TaskLimits(10, Map.of(OAK, 4, COAL, 1));
        var logs = new SmeltingRecipes.Stack(OAK, 3);
        var extra = new SmeltingRecipes.Stack(OAK, 4);
        var coal = new SmeltingRecipes.Stack(COAL, 1);
        var oakFuel = new SmeltingRecipes.Plan(true, logs, new SmeltingRecipes.Stack(OAK, 2), null);
        var coalFuel = new SmeltingRecipes.Plan(true, logs, coal, null);
        limits.requireSmelt(oakFuel, List.of(logs, extra, logs));
        assertThrows(IllegalStateException.class, () -> limits.requireSmelt(oakFuel, List.of(logs, extra)));
        limits.requireSmelt(coalFuel, List.of(logs, extra, coal, coal));
        assertThrows(IllegalStateException.class, () -> limits.requireSmelt(coalFuel, List.of(logs, extra, coal)));
        assertThrows(IllegalStateException.class, () -> limits.requireSmelt(coalFuel, List.of(logs, coal, coal)));
    }
}
