package dev.minecraftagent;

import static org.junit.jupiter.api.Assertions.*;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import dev.minecraftagent.BuildingRules.Cell;
import java.util.List;
import org.junit.jupiter.api.Test;

class TaskAreaTest {
    private static JsonObject json(String text) {
        return JsonParser.parseString(text).getAsJsonObject();
    }

    private static final String Z = "{\"x\":0,\"y\":64,\"z\":0}";
    private static final Cell HOME = new Cell(0, 64, 0);

    private static JsonObject settings() {
        return json("""
          {"home":{"x":0,"y":64,"z":0},"radius":12,
           "plot":{"min":{"x":2,"y":64,"z":0},"max":{"x":8,"y":67,"z":7}},
           "protect":[{"min":{"x":2,"y":63,"z":0},"max":{"x":2,"y":68,"z":7}}],
           "storage":{"x":4,"y":64,"z":-2},"build":[{"x":5,"y":64,"z":-3}]}
          """);
    }

    @Test
    void checksInclusiveCornersAndRejectsEditsOnTheBoundary() {
        TaskArea area = TaskArea.parse(settings(), json(Z), HOME);
        assertFalse(area.harvestable(new Cell(2, 64, 0)));
        assertTrue(area.harvestable(new Cell(3, 64, 0)));
        assertTrue(area.harvestable(new Cell(8, 67, 7)));
        assertFalse(area.harvestable(new Cell(8, 68, 7)));
        assertFalse(area.within(new Cell(-12, 64, 0)));
        assertThrows(IllegalArgumentException.class, () -> TaskArea.parse(settings(), json(Z), new Cell(0, 20, 12)));
        for (String invalid :
                List.of("{\"x\":0.1,\"y\":64,\"z\":0}", "{\"x\":2,\"y\":64,\"z\":3}", "{\"x\":12,\"y\":64,\"z\":3}")) {
            JsonObject settings = settings();
            settings.add("storage", json(invalid));
            assertThrows(IllegalArgumentException.class, () -> TaskArea.parse(settings, json(Z), HOME));
        }
    }

    @Test
    void rejectsStaleHomeLargePlotAndUnscopedActions() {
        JsonObject settings = settings();
        assertThrows(
                IllegalArgumentException.class,
                () -> TaskArea.parse(settings, settings.getAsJsonObject("storage"), HOME));
        settings.getAsJsonObject("plot").getAsJsonObject("max").addProperty("y", 300);
        assertThrows(IllegalArgumentException.class, () -> TaskArea.parse(settings, json(Z), HOME));
        TaskArea area = TaskArea.parse(settings(), json(Z), HOME);
        for (String type : List.of("set_home", "goto", "inspect_storage", "smelt", "withdraw"))
            assertThrows(IllegalArgumentException.class, () -> area.requireAction(type, new JsonObject(), null));
        JsonObject block = json("{\"block\":\"minecraft:cobblestone\"}");
        area.requireAction("build", block, List.of(new Cell(5, 64, -3)));
        assertThrows(IllegalArgumentException.class, () -> area.requireAction("build", block, List.of(HOME)));
        assertThrows(IllegalArgumentException.class, () -> area.requireAction("collect", block, null));
        area.requireAction("collect", json("{\"block\":\"oak_log\"}"), null);
    }
}
