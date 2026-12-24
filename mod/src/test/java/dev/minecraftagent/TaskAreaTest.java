package dev.minecraftagent;

import static org.junit.jupiter.api.Assertions.*;

import com.google.gson.JsonArray;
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
          {"home":{"x":0,"y":64,"z":0},"radius":12,"batches":["build:minecraft:cobblestone:1","collect:minecraft:oak_log:8"],
           "plot":{"min":{"x":2,"y":64,"z":0},"max":{"x":8,"y":67,"z":7}},
           "protect":[{"min":{"x":2,"y":63,"z":0},"max":{"x":2,"y":68,"z":7}}],
           "storage":{"x":4,"y":64,"z":-2},"build":[{"x":5,"y":64,"z":-3}]}
          """);
    }

    @Test
    void previewBindsEveryUsedTargetAndProtectionToTheForm() {
        JsonObject draft = json("""
            {"radius":"12","plotStart":"8,64,7","plotEnd":"2,67,0","protectStart":"2,63,7","protectEnd":"2,68,0",
             "storage":"4,64,-2","station":"5,64,1","at":"5,64,-3"}
            """);
        JsonObject area = settings();
        area.remove("build");
        TaskArea.requireDraft(area, draft);
        JsonObject bad = draft.deepCopy();
        bad.addProperty("storage", "+4,64,-2");
        assertThrows(IllegalArgumentException.class, () -> TaskArea.requireDraft(area, bad));
        bad.addProperty("storage", "4294967300,64,-2");
        assertThrows(IllegalArgumentException.class, () -> TaskArea.requireDraft(area, bad));
        area.add("station", json("""
           {"x":5,"y":64,"z":1}
           """));
        TaskArea.requireDraft(area, draft);
        for (String name :
                List.of("plotStart", "plotEnd", "protectStart", "protectEnd", "storage", "station", "radius")) {
            JsonObject changed = draft.deepCopy();
            changed.addProperty(name, name.equals("radius") ? "14" : "0,64,1");
            assertThrows(IllegalArgumentException.class, () -> TaskArea.requireDraft(area, changed));
        }
        area.getAsJsonArray("protect").remove(0);
        assertThrows(IllegalArgumentException.class, () -> TaskArea.requireDraft(area, draft));
        // A matching corner alone cannot authorize an arbitrary list of walls.
        assertThrows(IllegalArgumentException.class, () -> TaskArea.requireDraft(settings(), draft));
    }

    @Test
    void acceptsTheEntireShedButNotAChangeToOneApprovedCell() {
        JsonObject draft = json("{\"at\":\"5,64,-3\"}");
        JsonObject area = json("{\"radius\":24,\"protect\":[]}");
        JsonArray cells = new JsonArray();
        for (int y = 64; y <= 66; y++) {
            for (int z = -3; z <= 0; z++) {
                for (int x = 5; x <= 8; x++) {
                    if (y < 66 && ((z == -3 && x == 6) || (x == 6 || x == 7) && (z == -2 || z == -1))) continue;
                    JsonObject cell = new JsonObject();
                    cell.addProperty("x", x);
                    cell.addProperty("y", y);
                    cell.addProperty("z", z);
                    cells.add(cell);
                }
            }
        }
        assertEquals(38, cells.size());
        area.add("build", cells);
        TaskArea.requireDraft(area, draft);
        draft.addProperty("radius", "+24");
        assertThrows(IllegalArgumentException.class, () -> TaskArea.requireDraft(area, draft));
        draft.addProperty("radius", "9".repeat(40));
        var error = assertThrows(IllegalArgumentException.class, () -> TaskArea.requireDraft(area, draft));
        assertEquals("The preview does not match the marked work area.", error.getMessage());
        draft.addProperty("radius", "00024");
        TaskArea.requireDraft(area, draft);
        draft.addProperty("radius", "24");
        cells.get(37).getAsJsonObject().addProperty("x", 9);
        assertThrows(IllegalArgumentException.class, () -> TaskArea.requireDraft(area, draft));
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
    void aLargeWalkingRadiusDoesNotExtendInteractionRange() {
        JsonObject area = settings();
        area.addProperty("radius", 32);
        area.add("station", json("{\"x\":0,\"y\":64,\"z\":13}"));
        assertThrows(IllegalArgumentException.class, () -> TaskArea.parse(area, json(Z), HOME));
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
        assertThrows(
                IllegalArgumentException.class,
                () -> area.requireAction("collect", json("{\"block\":\"oak_log\",\"count\":9}"), null));
        JsonObject collect = json("{\"block\":\"oak_log\",\"count\":8}");
        area.requireAction("collect", collect, null);
        assertThrows(IllegalArgumentException.class, () -> area.requireAction("collect", collect, null));
    }
}
