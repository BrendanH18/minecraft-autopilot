package dev.minecraftagent;

import static org.junit.jupiter.api.Assertions.*;

import com.google.gson.Gson;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonNull;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.Test;

class BuildingRulesTest {
    private static final String COBBLE = "minecraft:cobblestone";
    private static final Gson GSON = new Gson();

    private static BuildingRules.Cell cell(int x, int y, int z) {
        return new BuildingRules.Cell(x, y, z);
    }

    private static BuildingRules.Stack stack(String name, int count) {
        return new BuildingRules.Stack(name, count);
    }

    @Test
    void allowsOnlyFullBlocksThatStayPut() {
        assertTrue(BuildingRules.isBuildable("cobblestone"));
        assertTrue(BuildingRules.isBuildable("minecraft:oak_log"));
        assertTrue(BuildingRules.isBuildable("warped_planks"));
        for (String name : List.of("sand", "gravel", "chest", "furnace", "minecraft:red_sand"))
            assertFalse(BuildingRules.isBuildable(name), name);
        assertEquals(Set.copyOf(BuildingRules.BLOCKS).size(), BuildingRules.BLOCKS.size());
        assertEquals(204_000_000_000L, BuildingRules.budgetNanos(12));
    }

    @Test
    void allowlistLimitsAndSupportOrderMatchNode() throws IOException, InterruptedException {
        JsonObject node = runNode("""
                import {
                  BUILD_BLOCKS, BUILDABLE_BLOCKS, BUILD_BUDGET_MS, BUILD_CONFIRM_MS, BUILD_RANGE, EMPTY_BLOCKS,
                  MAX_BUILD_CELLS, SUPPORT_ORDER,
                } from '../src/building.js';
                process.stdout.write(JSON.stringify({
                  BUILD_BLOCKS, BUILDABLE_BLOCKS, BUILD_BUDGET_MS, BUILD_CONFIRM_MS, BUILD_RANGE, EMPTY_BLOCKS,
                  MAX_BUILD_CELLS, SUPPORT_ORDER,
                }));
                """);
        assertEquals(node.get("BUILD_BLOCKS"), GSON.toJsonTree(BuildingRules.BLOCKS), "allowlist, in order");
        assertEquals(
                String.join(", ", GSON.fromJson(node.get("BUILDABLE_BLOCKS"), String[].class)),
                BuildingRules.buildable());
        assertEquals(node.get("EMPTY_BLOCKS"), GSON.toJsonTree(BuildingRules.EMPTY), "empty blocks");
        assertEquals(node.get("SUPPORT_ORDER"), GSON.toJsonTree(BuildingRules.SUPPORT_ORDER), "support order");
        assertEquals(node.get("MAX_BUILD_CELLS").getAsInt(), BuildingRules.MAX_CELLS);
        assertEquals(node.get("BUILD_RANGE").getAsInt(), BuildingRules.RANGE);
        assertEquals(node.get("BUILD_BUDGET_MS").getAsInt(), BuildingRules.BUDGET_MS);
        assertEquals(node.get("BUILD_CONFIRM_MS").getAsInt(), BuildingRules.CONFIRM_MS);
    }

    @Test
    void everySentenceMatchesNode() throws IOException, InterruptedException {
        JsonObject node = runNode("""
                import { buildMessages as m } from '../src/building.js';
                const at = { x: 10, y: -60, z: -3 };
                const cells = (n) => Array.from({ length: n }, (_, i) => ({ x: i - 2, y: 64 + i, z: -i }));
                const out = {
                  notBuildable: [m.notBuildable('minecraft:sand'), m.notBuildable('gravel')],
                  missing: [m.missing(16, 'minecraft:cobblestone', 3), m.missing(1, 'minecraft:oak_log', 0)],
                  tooFar: m.tooFar(at), unloaded: m.unloaded(at), occupied: m.occupied(at, 'minecraft:water'),
                  unsupported: m.unsupported(at), started: m.started(16, 'minecraft:glass'),
                  progress: m.progress(3, 16, 'minecraft:dirt'), done: m.done(64, 'minecraft:stone_bricks'),
                  unreachable: m.unreachable(at), filled: m.filled(at, 'minecraft:short_grass'),
                  supportGone: m.supportGone(at), notPlaced: m.notPlaced(at), ranOut: m.ranOut('minecraft:oak_planks'),
                  inspected: [m.inspected(1), m.inspected(64)],
                  interrupted: [0, 1, 4, 5, 9, 63].map((n) =>
                    m.interrupted({ placed: 64 - n, count: 64, block: 'minecraft:cobblestone', remaining: cells(n) })),
                };
                process.stdout.write(JSON.stringify(out));
                """);
        BuildingRules.Cell at = cell(10, -60, -3);
        assertEquals(
                node.get("notBuildable"),
                GSON.toJsonTree(
                        List.of(BuildingRules.notBuildable("minecraft:sand"), BuildingRules.notBuildable("gravel"))));
        assertEquals(
                node.get("missing"),
                GSON.toJsonTree(List.of(
                        BuildingRules.missing(16, COBBLE, 3), BuildingRules.missing(1, "minecraft:oak_log", 0))));
        assertEquals(node.get("tooFar").getAsString(), BuildingRules.tooFar(at));
        assertEquals(node.get("unloaded").getAsString(), BuildingRules.unloaded(at));
        assertEquals(node.get("occupied").getAsString(), BuildingRules.occupied(at, "minecraft:water"));
        assertEquals(node.get("unsupported").getAsString(), BuildingRules.unsupported(at));
        assertEquals(node.get("started").getAsString(), BuildingRules.started(16, "minecraft:glass"));
        assertEquals(node.get("progress").getAsString(), BuildingRules.progress(3, 16, "minecraft:dirt"));
        assertEquals(node.get("done").getAsString(), BuildingRules.done(64, "minecraft:stone_bricks"));
        assertEquals(node.get("unreachable").getAsString(), BuildingRules.unreachable(at));
        assertEquals(node.get("filled").getAsString(), BuildingRules.filled(at, "minecraft:short_grass"));
        assertEquals(node.get("supportGone").getAsString(), BuildingRules.supportGone(at));
        assertEquals(node.get("notPlaced").getAsString(), BuildingRules.notPlaced(at));
        assertEquals(node.get("ranOut").getAsString(), BuildingRules.ranOut("minecraft:oak_planks"));
        assertEquals(
                node.get("inspected"),
                GSON.toJsonTree(List.of(BuildingRules.inspected(1), BuildingRules.inspected(64))));
        JsonArray interrupted = node.getAsJsonArray("interrupted");
        int[] sizes = {0, 1, 4, 5, 9, 63};
        for (int i = 0; i < sizes.length; i++) {
            List<BuildingRules.Cell> remaining = new ArrayList<>();
            for (int n = 0; n < sizes[i]; n++) remaining.add(cell(n - 2, 64 + n, -n));
            assertEquals(
                    interrupted.get(i).getAsString(),
                    BuildingRules.interrupted(64 - sizes[i], 64, COBBLE, remaining),
                    sizes[i] + " left");
        }
    }

    /**
     * One plan probe: a flat world (stone below {@code ground}, air from it up), unloaded from {@code unloadedFromX}
     * eastward when set, with overrides by "x,y,z" (null for an unloaded position).
     */
    private record Probe(
            String name,
            String block,
            List<BuildingRules.Cell> cells,
            List<BuildingRules.Stack> inventory,
            double[] position,
            int ground,
            Integer unloadedFromX,
            JsonObject overrides) {}

    private static BuildingRules.World world(Probe probe) {
        return at -> {
            String key = at.x() + "," + at.y() + "," + at.z();
            if (probe.overrides().has(key)) {
                JsonElement found = probe.overrides().get(key);
                if (found.isJsonNull()) return null;
                return new BuildingRules.Found(
                        found.getAsJsonObject().get("name").getAsString(),
                        found.getAsJsonObject().get("solid").getAsBoolean());
            }
            if (probe.unloadedFromX() != null && at.x() >= probe.unloadedFromX()) return null;
            return at.y() < probe.ground()
                    ? new BuildingRules.Found("minecraft:stone", true)
                    : new BuildingRules.Found("minecraft:air", false);
        };
    }

    private static JsonObject block(String name, boolean solid) {
        JsonObject json = new JsonObject();
        json.addProperty("name", name);
        json.addProperty("solid", solid);
        return json;
    }

    private static JsonObject overrides(Object... pairs) {
        JsonObject json = new JsonObject();
        for (int i = 0; i < pairs.length; i += 2)
            json.add((String) pairs[i], pairs[i + 1] == null ? JsonNull.INSTANCE : (JsonElement) pairs[i + 1]);
        return json;
    }

    private static List<BuildingRules.Cell> box(int x0, int y0, int z0, int w, int h, int d, boolean hollow) {
        List<BuildingRules.Cell> cells = new ArrayList<>();
        for (int dy = 0; dy < h; dy++)
            for (int dx = 0; dx < w; dx++)
                for (int dz = 0; dz < d; dz++)
                    if (!hollow || dx == 0 || dz == 0 || dx == w - 1 || dz == d - 1)
                        cells.add(cell(x0 + dx, y0 + dy, z0 + dz));
        return cells;
    }

    private static List<Probe> probes() {
        List<Probe> probes = new ArrayList<>();
        double[] player = {5.5, 64, -2.5};
        List<BuildingRules.Stack> plenty = List.of(stack("minecraft:dirt", 5), stack(COBBLE, 40), stack(COBBLE, 30));
        JsonObject none = new JsonObject();
        probes.add(new Probe("wall", COBBLE, box(10, 64, -3, 2, 2, 1, false), plenty, player, 64, null, none));
        probes.add(new Probe(
                "wall shuffled",
                COBBLE,
                List.of(cell(11, 65, -3), cell(10, 64, -3), cell(10, 65, -3), cell(11, 64, -3)),
                plenty,
                player,
                64,
                null,
                none));
        probes.add(new Probe("floor", COBBLE, box(3, 64, -5, 3, 1, 3, false), plenty, player, 64, null, none));
        probes.add(new Probe("box", COBBLE, box(2, 64, -6, 4, 3, 4, true), plenty, player, 64, null, none));
        probes.add(new Probe("pillar", COBBLE, box(7, 64, 0, 1, 6, 1, false), plenty, player, 64, null, none));
        // A bridge out from a stone pillar, listed far end first, and one that hangs from a ceiling.
        JsonObject pillar = overrides("10,70,-3", block("minecraft:stone", true));
        probes.add(new Probe(
                "bridge",
                "minecraft:dirt",
                List.of(cell(13, 70, -3), cell(12, 70, -3), cell(11, 70, -3)),
                List.of(stack("minecraft:dirt", 3)),
                new double[] {11.5, 66, -2.5},
                64,
                null,
                pillar));
        probes.add(new Probe(
                "bridge both sides",
                "minecraft:dirt",
                List.of(cell(9, 70, -3), cell(11, 70, -3), cell(12, 70, -2)),
                List.of(stack("minecraft:dirt", 3)),
                new double[] {11.5, 66, -2.5},
                64,
                null,
                pillar));
        JsonObject ceiling = overrides("4,69,0", block("minecraft:oak_planks", true));
        probes.add(new Probe(
                "hanging",
                "minecraft:glass",
                List.of(cell(4, 67, 0), cell(4, 68, 0)),
                List.of(stack("minecraft:glass", 2)),
                player,
                64,
                null,
                ceiling));
        probes.add(new Probe(
                "side support preferred +x",
                COBBLE,
                List.of(cell(4, 70, 0)),
                plenty,
                player,
                64,
                null,
                overrides(
                        "5,70,0",
                        block("minecraft:stone", true),
                        "3,70,0",
                        block("minecraft:stone", true),
                        "4,71,0",
                        block("minecraft:stone", true))));
        probes.add(new Probe(
                "side support -z",
                COBBLE,
                List.of(cell(4, 70, 0)),
                plenty,
                player,
                64,
                null,
                overrides("4,70,-1", block("minecraft:stone", true), "4,71,0", block("minecraft:stone", true))));
        // Failures, in the plan's order of checks.
        probes.add(new Probe(
                "short",
                COBBLE,
                box(10, 64, -3, 2, 2, 1, false),
                List.of(stack(COBBLE, 3), stack("minecraft:stone", 9)),
                player,
                64,
                null,
                none));
        probes.add(new Probe("short before far", COBBLE, List.of(cell(60, 64, 0)), List.of(), player, 64, null, none));
        probes.add(
                new Probe("far", COBBLE, List.of(cell(10, 64, -3), cell(30, 64, 0)), plenty, player, 64, null, none));
        probes.add(new Probe(
                "far before unloaded", COBBLE, List.of(cell(9, 64, 0), cell(40, 64, 0)), plenty, player, 64, 8, none));
        probes.add(
                new Probe("unloaded", COBBLE, List.of(cell(9, 64, 0), cell(12, 64, 0)), plenty, player, 64, 12, none));
        probes.add(new Probe(
                "unloaded override",
                COBBLE,
                List.of(cell(9, 64, 0)),
                plenty,
                player,
                64,
                null,
                overrides("9,64,0", null)));
        probes.add(new Probe(
                "water",
                COBBLE,
                List.of(cell(10, 64, -3), cell(10, 65, -3)),
                plenty,
                player,
                64,
                null,
                overrides("10,65,-3", block("minecraft:water", false))));
        probes.add(new Probe(
                "cave air",
                COBBLE,
                List.of(cell(10, 64, -3)),
                plenty,
                player,
                64,
                null,
                overrides("10,64,-3", block("minecraft:cave_air", false))));
        probes.add(new Probe(
                "void air",
                COBBLE,
                List.of(cell(10, 64, -3)),
                plenty,
                player,
                64,
                null,
                overrides("10,64,-3", block("minecraft:void_air", false))));
        probes.add(new Probe("occupied by stone", COBBLE, List.of(cell(10, 63, -3)), plenty, player, 64, null, none));
        probes.add(new Probe(
                "floating", COBBLE, List.of(cell(10, 70, -3), cell(10, 64, -3)), plenty, player, 64, null, none));
        probes.add(new Probe(
                "grass is not support",
                COBBLE,
                List.of(cell(10, 64, -3)),
                plenty,
                player,
                64,
                null,
                overrides("10,63,-3", block("minecraft:short_grass", false))));
        probes.add(new Probe(
                "unloaded neighbour",
                COBBLE,
                List.of(cell(10, 64, -3)),
                plenty,
                player,
                64,
                null,
                overrides("10,63,-3", null)));
        probes.add(new Probe(
                "island",
                COBBLE,
                List.of(cell(1, 64, 1), cell(1, 70, 1), cell(1, 71, 1)),
                plenty,
                player,
                64,
                null,
                none));
        // The range limit, exactly and just past it, and positions that are not block-aligned.
        probes.add(new Probe(
                "exactly in range",
                COBBLE,
                List.of(cell(16, 64, 0)),
                plenty,
                new double[] {0.5, 64.5, 0.5},
                64,
                null,
                none));
        probes.add(new Probe(
                "just past range",
                COBBLE,
                List.of(cell(16, 64, 0)),
                plenty,
                new double[] {0.4999, 64.5, 0.5},
                64,
                null,
                none));
        long seed = 42;
        for (int i = 0; i < 40; i++) {
            seed = (seed * 6364136223846793005L + 1442695040888963407L);
            double fx = ((seed >>> 11) % 1000) / 1000.0;
            seed = (seed * 6364136223846793005L + 1442695040888963407L);
            double fz = ((seed >>> 11) % 1000) / 1000.0;
            int dx = (int) ((seed >>> 33) % 17) - 8;
            int dz = (dx < 0 ? -1 : 1) * (int) Math.round(Math.sqrt(Math.max(0, 255 - dx * dx)));
            probes.add(new Probe(
                    "range " + i,
                    COBBLE,
                    List.of(cell(dx, 64, dz)),
                    plenty,
                    new double[] {fx, 64 + fx / 3, fz},
                    64,
                    null,
                    none));
        }
        return probes;
    }

    private static JsonObject probeJson(Probe probe) {
        JsonObject json = new JsonObject();
        json.addProperty("name", probe.name());
        json.addProperty("block", probe.block());
        json.add("cells", GSON.toJsonTree(probe.cells()));
        json.add("inventory", GSON.toJsonTree(probe.inventory()));
        JsonObject position = new JsonObject();
        position.addProperty("x", probe.position()[0]);
        position.addProperty("y", probe.position()[1]);
        position.addProperty("z", probe.position()[2]);
        json.add("position", position);
        json.addProperty("ground", probe.ground());
        json.add(
                "unloadedFromX",
                probe.unloadedFromX() == null ? JsonNull.INSTANCE : GSON.toJsonTree(probe.unloadedFromX()));
        json.add("overrides", probe.overrides());
        return json;
    }

    private static JsonObject planJson(BuildingRules.Plan plan) {
        JsonObject json = new JsonObject();
        json.addProperty("ok", plan.ok());
        if (plan.ok()) {
            JsonArray order = new JsonArray();
            for (BuildingRules.Step step : plan.order()) {
                JsonObject entry = GSON.toJsonTree(step.cell()).getAsJsonObject();
                entry.add("against", GSON.toJsonTree(step.against()));
                order.add(entry);
            }
            json.add("order", order);
        } else json.addProperty("message", plan.message());
        return json;
    }

    @Test
    void plansMatchNodeOnFixtureWorlds() throws IOException, InterruptedException {
        List<Probe> probes = probes();
        JsonArray input = new JsonArray();
        for (Probe probe : probes) input.add(probeJson(probe));
        JsonObject node = runNode("""
                import { planBuild } from '../src/building.js';
                const probes = %s;
                const blockAt = (probe) => ({ x, y, z }) => {
                  const key = `${x},${y},${z}`;
                  if (key in probe.overrides) return probe.overrides[key];
                  if (probe.unloadedFromX !== null && x >= probe.unloadedFromX) return null;
                  return y < probe.ground ? { name: 'minecraft:stone', solid: true } : { name: 'minecraft:air', solid: false };
                };
                const plans = probes.map((probe) => planBuild(probe, blockAt(probe)));
                process.stdout.write(JSON.stringify({ plans }));
                """.formatted(input));
        JsonArray plans = node.getAsJsonArray("plans");
        Set<String> outcomes = new HashSet<>();
        for (int i = 0; i < probes.size(); i++) {
            Probe probe = probes.get(i);
            BuildingRules.Plan plan = BuildingRules.plan(
                    probe.block(),
                    probe.cells(),
                    probe.inventory(),
                    probe.position()[0],
                    probe.position()[1],
                    probe.position()[2],
                    world(probe));
            assertEquals(plans.get(i), planJson(plan), probe.name());
            outcomes.add(plan.ok() ? "ok" : plan.message().replaceAll("-?\\d+", "#"));
        }
        // Every check is reached by some probe, and range probes land on both sides of the limit.
        assertTrue(outcomes.size() >= 6, outcomes.toString());
        long far = probes.stream()
                .filter(probe -> probe.name().startsWith("range "))
                .filter(probe -> !BuildingRules.plan(
                                probe.block(),
                                probe.cells(),
                                probe.inventory(),
                                probe.position()[0],
                                probe.position()[1],
                                probe.position()[2],
                                world(probe))
                        .ok())
                .count();
        assertTrue(far > 0 && far < 40, "range probes on both sides: " + far);
    }

    @Test
    void overlapsPlayerMatchesNode() throws IOException, InterruptedException {
        double[][] positions = {{0.5, 64, 0.5}, {0.9, 64, 0.5}, {0.3, 64, 0.7}, {0.5, 63.2, 0.5}, {-0.31, 64.5, 0.0}};
        JsonArray cases = new JsonArray();
        List<Boolean> java = new ArrayList<>();
        for (double[] position : positions)
            for (int dx = -1; dx <= 1; dx++)
                for (int dy = -1; dy <= 2; dy++)
                    for (int dz = -1; dz <= 1; dz++) {
                        JsonObject entry = new JsonObject();
                        entry.add("cell", GSON.toJsonTree(cell(dx, 64 + dy, dz)));
                        JsonObject at = new JsonObject();
                        at.addProperty("x", position[0]);
                        at.addProperty("y", position[1]);
                        at.addProperty("z", position[2]);
                        entry.add("position", at);
                        cases.add(entry);
                        java.add(BuildingRules.overlapsPlayer(
                                cell(dx, 64 + dy, dz), position[0], position[1], position[2]));
                    }
        JsonObject node = runNode("""
                import { overlapsPlayer } from '../src/building.js';
                const cases = %s;
                process.stdout.write(JSON.stringify({ overlaps: cases.map(({ cell, position }) => overlapsPlayer(cell, position)) }));
                """.formatted(cases));
        assertEquals(node.get("overlaps"), GSON.toJsonTree(java));
        assertTrue(java.contains(true) && java.contains(false));
    }

    @Test
    void hypotMatchesV8OnTheRangeBoundary() {
        assertEquals(16.0, BuildingRules.hypot(16, 0, 0));
        assertEquals(5.0, BuildingRules.hypot(3, 4, 0));
        assertEquals(0.0, BuildingRules.hypot(0, 0, 0));
        assertTrue(Double.isNaN(BuildingRules.hypot(Double.NaN, 1, 1)));
        assertEquals(Double.POSITIVE_INFINITY, BuildingRules.hypot(Double.NaN, Double.NEGATIVE_INFINITY, 1));
    }

    @Test
    void planPlacesEachCellAgainstSomethingAlreadyThere() {
        BuildingRules.World flat = at -> at.y() < 64
                ? new BuildingRules.Found("minecraft:stone", true)
                : new BuildingRules.Found("minecraft:air", false);
        BuildingRules.Plan plan = BuildingRules.plan(
                COBBLE, box(0, 64, 3, 3, 3, 1, false), List.of(stack(COBBLE, 9)), 1.5, 64, 0.5, flat);
        assertTrue(plan.ok());
        Set<BuildingRules.Cell> there = new HashSet<>();
        for (BuildingRules.Step step : plan.order()) {
            assertTrue(step.against().y() < 64 || there.contains(step.against()), step.toString());
            there.add(step.cell());
        }
        assertEquals(cell(0, 63, 3), plan.order().getFirst().against());
        assertEquals(
                "Building needs 9 cobblestone; 8 held.",
                BuildingRules.plan(COBBLE, box(0, 64, 3, 3, 3, 1, false), List.of(stack(COBBLE, 8)), 0, 64, 0, flat)
                        .message());
    }

    private static JsonObject runNode(String script) throws IOException, InterruptedException {
        Process node = new ProcessBuilder("node", "--input-type=module", "--eval", script)
                .redirectErrorStream(true)
                .start();
        String output;
        try (var stdout = node.getInputStream()) {
            output = new String(stdout.readAllBytes(), StandardCharsets.UTF_8);
        }
        assertEquals(0, node.waitFor(), output);
        return JsonParser.parseString(output).getAsJsonObject();
    }
}
