package dev.minecraftagent;

import static org.junit.jupiter.api.Assertions.*;

import com.google.gson.Gson;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.Test;

class SmeltingRecipesTest {
    private static final String COBBLE = "minecraft:cobblestone";
    private static final String COAL = "minecraft:coal";
    private static final String CHARCOAL = "minecraft:charcoal";
    private static final String OAK_LOG = "minecraft:oak_log";
    private static final String BIRCH_LOG = "minecraft:birch_log";
    private static final String OAK_PLANKS = "minecraft:oak_planks";
    private static final SmeltingRecipes.At AT = new SmeltingRecipes.At(10, 64, -3);
    private static final Gson GSON = new Gson();

    private static SmeltingRecipes.Stack stack(String name, int count) {
        return new SmeltingRecipes.Stack(name, count);
    }

    private static CraftingRecipes.Click click(int slot, int button) {
        return new CraftingRecipes.Click(slot, button);
    }

    @Test
    void allowsOnlySupportedOutputs() {
        assertEquals(
                List.of(
                        "minecraft:charcoal",
                        "minecraft:stone",
                        "minecraft:smooth_stone",
                        "minecraft:glass",
                        "minecraft:iron_ingot",
                        "minecraft:cooked_beef",
                        "minecraft:cooked_porkchop",
                        "minecraft:cooked_chicken",
                        "minecraft:cooked_mutton",
                        "minecraft:baked_potato"),
                SmeltingRecipes.outputs());
        assertSame(SmeltingRecipes.get("stone"), SmeltingRecipes.get("minecraft:stone"));
        assertNull(SmeltingRecipes.get("minecraft:gold_ingot"));
        assertNull(SmeltingRecipes.get("cobblestone"), "an input is not an output");
        assertEquals(8, SmeltingRecipes.get("charcoal").inputs().size());
        assertEquals(
                List.of("minecraft:sand", "minecraft:red_sand"),
                SmeltingRecipes.get("glass").inputs());
    }

    @Test
    void allowlistFuelsAndLimitsMatchNode() throws IOException, InterruptedException {
        JsonObject node = runNode("""
                import {
                  FUELS, LOGS, MAX_SMELT_COUNT, SMELTS, SMELT_BUDGET_MS, SMELT_STALL_MS, SMELT_TICKS, fuelFor,
                } from '../src/smelting.js';
                const fuelCounts = FUELS.map(({ ticks }) =>
                  Array.from({ length: MAX_SMELT_COUNT }, (_, index) => fuelFor(index + 1, ticks)));
                process.stdout.write(JSON.stringify({
                  outputs: Object.keys(SMELTS), SMELTS, FUELS, LOGS, MAX_SMELT_COUNT, SMELT_TICKS, SMELT_STALL_MS,
                  SMELT_BUDGET_MS, fuelCounts,
                }));
                """);
        assertEquals(node.get("outputs"), GSON.toJsonTree(SmeltingRecipes.outputs()), "outputs, in order");
        JsonObject smelts = node.getAsJsonObject("SMELTS");
        for (String output : SmeltingRecipes.outputs())
            assertEquals(smelts.get(output), GSON.toJsonTree(SmeltingRecipes.get(output)), output);
        assertEquals(node.get("FUELS"), GSON.toJsonTree(SmeltingRecipes.FUELS), "fuels and burn ticks, in order");
        assertEquals(node.get("LOGS"), GSON.toJsonTree(SmeltingRecipes.LOGS), "logs");
        assertEquals(node.get("MAX_SMELT_COUNT").getAsInt(), SmeltingRecipes.MAX_COUNT, "smelt action count limit");
        assertEquals(node.get("SMELT_TICKS").getAsInt(), SmeltingRecipes.SMELT_TICKS, "ticks per item");
        assertEquals(node.get("SMELT_STALL_MS").getAsInt(), SmeltingRecipes.STALL_MS, "stall limit");
        assertEquals(node.get("SMELT_BUDGET_MS").getAsInt(), SmeltingRecipes.BUDGET_MS, "budget per item");
        JsonArray fuelCounts = node.getAsJsonArray("fuelCounts");
        for (int fuel = 0; fuel < SmeltingRecipes.FUELS.size(); fuel++)
            for (int count = 1; count <= SmeltingRecipes.MAX_COUNT; count++)
                assertEquals(
                        fuelCounts.get(fuel).getAsJsonArray().get(count - 1).getAsInt(),
                        SmeltingRecipes.fuelFor(
                                count, SmeltingRecipes.FUELS.get(fuel).ticks()),
                        "fuel " + fuel + " for " + count);
    }

    @Test
    void plansAndRoomMatchNode() throws IOException, InterruptedException {
        JsonObject node = runNode("""
                import { SMELTS, fuelFor, planSmelt, smeltRoom } from '../src/smelting.js';
                const stack = (name, count) => ({ name, count });
                const coal = 'minecraft:coal';
                const dirt = (slots) => Array.from({ length: slots }, () => stack('minecraft:dirt', 64));
                const probes = [];
                for (const recipe of Object.values(SMELTS)) {
                  const first = recipe.inputs[0];
                  const last = recipe.inputs.at(-1);
                  for (const count of [1, 2, 3, 8, 9, 16]) {
                    const planks = fuelFor(count, 300);
                    const inventories = {
                      empty: [],
                      inputOnly: [stack(first, count)],
                      shortInput: [stack(first, count - 1), stack(coal, 2)],
                      splitInputs: [stack(first, count - 1), stack(last, count - 1), stack(coal, 2)],
                      laterInput: [stack(last, count), stack(first, count - 1), stack(coal, 2)],
                      coal: [stack(first, count), stack(coal, 2)],
                      oneCoal: [stack(first, count), stack(coal, 1)],
                      charcoalThenCoal: [stack(first, count), stack('minecraft:charcoal', 2), stack(coal, 2)],
                      planks: [stack(first, count), stack('minecraft:birch_planks', planks)],
                      planksShort: [stack(first, count), stack('minecraft:birch_planks', planks - 1)],
                      mixedPlanks: [stack(first, count), stack('minecraft:oak_planks', 5), stack('minecraft:warped_planks', 6)],
                      logsThenPlanks: [stack(first, count), stack('minecraft:spruce_log', 11), stack('minecraft:cherry_planks', 11)],
                      everyFuel: [stack(first, count), stack(coal, 2), stack('minecraft:oak_planks', 11), stack('minecraft:oak_log', 30)],
                      splitStacks: [
                        stack(first, Math.ceil(count / 2)), stack(coal, 1), stack(first, Math.floor(count / 2)), stack(coal, 1),
                      ],
                      inputAsFuel: [stack(first, count + planks)],
                      inputAsFuelShort: [stack(first, count + planks - 1)],
                      fullKeepsStacks: [...dirt(34), stack(first, count + 1), stack(coal, 5)],
                      fullFreesBoth: [...dirt(34), stack(first, count), stack(coal, fuelFor(count, 1600))],
                      fullFreesInput: [...dirt(34), stack(first, count), stack(coal, 5)],
                      fullPartialOutput: [...dirt(33), stack(recipe.output, 60), stack(first, count + 1), stack(coal, 5)],
                      fullOutputStack: [...dirt(33), stack(recipe.output, 64), stack(first, count + 1), stack(coal, 5)],
                    };
                    for (const [scenario, inventory] of Object.entries(inventories)) {
                      const plan = planSmelt(recipe, count, inventory);
                      const room = plan.ok ? smeltRoom(plan, recipe.output, inventory) : null;
                      probes.push({ output: recipe.output, count, scenario, inventory, plan, room });
                    }
                  }
                }
                process.stdout.write(JSON.stringify({ probes }));
                """);
        Set<String> outcomes = new HashSet<>();
        Set<Boolean> fits = new HashSet<>();
        for (JsonElement element : node.getAsJsonArray("probes")) {
            JsonObject probe = element.getAsJsonObject();
            String output = probe.get("output").getAsString();
            int count = probe.get("count").getAsInt();
            String name =
                    count + " " + output + " with the " + probe.get("scenario").getAsString() + " inventory";
            List<SmeltingRecipes.Stack> inventory = new ArrayList<>();
            for (JsonElement held : probe.getAsJsonArray("inventory"))
                inventory.add(GSON.fromJson(held, SmeltingRecipes.Stack.class));
            SmeltingRecipes.Plan plan = SmeltingRecipes.plan(SmeltingRecipes.get(output), count, inventory);
            assertEquals(probe.get("plan"), GSON.toJsonTree(plan), name);
            if (plan.ok()) {
                int room = SmeltingRecipes.room(plan, output, inventory);
                assertEquals(probe.get("room").getAsInt(), room, name + ": room");
                fits.add(room >= count);
                outcomes.add(
                        "ok with " + (plan.fuel().name().equals(plan.input().name()) ? "the input's type" : "fuel"));
            } else outcomes.add(plan.message().replaceFirst(" for .*", ""));
        }
        // The probes reach every outcome, so a drift in any of them fails above.
        assertEquals(Set.of("ok with fuel", "ok with the input's type", "Missing input", "Missing fuel"), outcomes);
        assertEquals(Set.of(true, false), fits, "inventories with and without room for the output");
    }

    @Test
    void messagesMatchNode() throws IOException, InterruptedException {
        JsonObject node = runNode("""
                import { smeltMessages } from '../src/smelting.js';
                const at = { x: 10, y: 64, z: -3 };
                const placed = { x: -7, y: -60, z: 12 };
                const item = 'minecraft:charcoal';
                const log = { name: 'minecraft:oak_log', count: 3 };
                const coal = { name: 'minecraft:coal', count: 1 };
                const cases = {
                  noFurnace: [[item], ['minecraft:iron_ingot']],
                  placed: [[placed]],
                  unreachable: [[at]],
                  gone: [[at]],
                  notOpened: [[at]],
                  inUse: [[at, [log, coal, { name: item, count: 2 }]], [at, [coal]]],
                  started: [[8, item, at]],
                  progress: [[3, 8, item], [0, 1, 'minecraft:stone']],
                  done: [[8, item, at], [8, item, at, true], [1, 'minecraft:glass', placed, false]],
                  inventoryFull: [[0, 8, item], [3, 8, item]],
                  stalled: [[at, 3, 8, item]],
                  closed: [[at, 3, 8, item]],
                  keeps: [[at, 5], [at, 0]],
                  interrupted: [
                    [{ count: 8, item, at }],
                    [{ placed, count: 8, item, at }],
                    [{ loaded: true, taken: 3, count: 8, item, at }],
                    [{ placed, loaded: true, taken: 0, count: 2, item, at: placed }],
                    [{ loaded: true, taken: 8, count: 8, item, at }],
                  ],
                };
                const messages = Object.keys(smeltMessages).map((key) => ({
                  key,
                  calls: (cases[key] ?? []).map((args) => ({ args, text: smeltMessages[key](...args) })),
                }));
                process.stdout.write(JSON.stringify({ messages }));
                """);
        Set<String> keys = new HashSet<>();
        for (JsonElement element : node.getAsJsonArray("messages")) {
            JsonObject message = element.getAsJsonObject();
            String key = message.get("key").getAsString();
            keys.add(key);
            JsonArray calls = message.getAsJsonArray("calls");
            assertFalse(calls.isEmpty(), "src/smelting.js has a sentence this test does not probe: " + key);
            for (JsonElement call : calls) {
                JsonArray args = call.getAsJsonObject().getAsJsonArray("args");
                assertEquals(call.getAsJsonObject().get("text").getAsString(), sentence(key, args), key + " " + args);
            }
        }
        assertEquals(14, keys.size(), "every smeltMessages sentence is mirrored");
    }

    /** The mirrored sentence for one {@code smeltMessages} call, from its JSON arguments. */
    private static String sentence(String key, JsonArray args) {
        return switch (key) {
            case "noFurnace" -> SmeltingRecipes.noFurnace(args.get(0).getAsString());
            case "placed" -> SmeltingRecipes.placed(at(args.get(0)));
            case "unreachable" -> SmeltingRecipes.unreachable(at(args.get(0)));
            case "gone" -> SmeltingRecipes.gone(at(args.get(0)));
            case "notOpened" -> SmeltingRecipes.notOpened(at(args.get(0)));
            case "inUse" -> {
                List<SmeltingRecipes.Stack> stacks = new ArrayList<>();
                for (JsonElement stack : args.get(1).getAsJsonArray())
                    stacks.add(GSON.fromJson(stack, SmeltingRecipes.Stack.class));
                yield SmeltingRecipes.inUse(at(args.get(0)), stacks);
            }
            case "started" ->
                SmeltingRecipes.started(args.get(0).getAsInt(), args.get(1).getAsString(), at(args.get(2)));
            case "progress" ->
                SmeltingRecipes.progress(
                        args.get(0).getAsInt(),
                        args.get(1).getAsInt(),
                        args.get(2).getAsString());
            case "done" ->
                SmeltingRecipes.done(
                        args.get(0).getAsInt(),
                        args.get(1).getAsString(),
                        at(args.get(2)),
                        args.size() > 3 && args.get(3).getAsBoolean());
            case "inventoryFull" ->
                SmeltingRecipes.inventoryFull(
                        args.get(0).getAsInt(),
                        args.get(1).getAsInt(),
                        args.get(2).getAsString());
            case "stalled" ->
                SmeltingRecipes.stalled(
                        at(args.get(0)),
                        args.get(1).getAsInt(),
                        args.get(2).getAsInt(),
                        args.get(3).getAsString());
            case "closed" ->
                SmeltingRecipes.closed(
                        at(args.get(0)),
                        args.get(1).getAsInt(),
                        args.get(2).getAsInt(),
                        args.get(3).getAsString());
            case "keeps" -> SmeltingRecipes.keeps(at(args.get(0)), args.get(1).getAsInt());
            case "interrupted" -> {
                JsonObject state = args.get(0).getAsJsonObject();
                yield SmeltingRecipes.interrupted(
                        state.has("placed") ? at(state.get("placed")) : null,
                        state.has("loaded") && state.get("loaded").getAsBoolean(),
                        state.has("taken") ? state.get("taken").getAsInt() : 0,
                        state.get("count").getAsInt(),
                        state.get("item").getAsString(),
                        at(state.get("at")));
            }
            default -> fail("src/smelting.js has a sentence SmeltingRecipes does not mirror: " + key);
        };
    }

    private static SmeltingRecipes.At at(JsonElement position) {
        return GSON.fromJson(position, SmeltingRecipes.At.class);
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

    @Test
    void planTakesTheFirstInputHeldInFullAndTheLeastWastefulFuel() {
        SmeltingRecipes.Recipe stone = SmeltingRecipes.get("stone");
        // Eight items use exactly one coal; six planks would waste 200 ticks.
        SmeltingRecipes.Plan plan =
                SmeltingRecipes.plan(stone, 8, List.of(stack(COBBLE, 8), stack(OAK_PLANKS, 64), stack(COAL, 1)));
        assertTrue(plan.ok());
        assertEquals(stack(COBBLE, 8), plan.input());
        assertEquals(stack(COAL, 1), plan.fuel());
        // Three items use exactly two planks; a coal would waste most of its burn time.
        assertEquals(
                stack(OAK_PLANKS, 2),
                SmeltingRecipes.plan(stone, 3, List.of(stack(COBBLE, 3), stack(COAL, 1), stack(OAK_PLANKS, 2)))
                        .fuel());
        // Equal waste: coal is listed before charcoal, and planks before logs.
        assertEquals(
                COAL,
                SmeltingRecipes.plan(stone, 8, List.of(stack(COBBLE, 8), stack(CHARCOAL, 1), stack(COAL, 1)))
                        .fuel()
                        .name());
        assertEquals(
                OAK_PLANKS,
                SmeltingRecipes.plan(stone, 3, List.of(stack(COBBLE, 3), stack(OAK_LOG, 2), stack(OAK_PLANKS, 2)))
                        .fuel()
                        .name());
    }

    @Test
    void logsCanBeBothInputAndFuelButTheInputItemsAreNeverBurned() {
        SmeltingRecipes.Recipe charcoal = SmeltingRecipes.get("charcoal");
        // Four charcoal need four logs and three more as fuel.
        SmeltingRecipes.Plan plan = SmeltingRecipes.plan(charcoal, 4, List.of(stack(OAK_LOG, 7)));
        assertEquals(stack(OAK_LOG, 4), plan.input());
        assertEquals(stack(OAK_LOG, 3), plan.fuel());
        SmeltingRecipes.Plan shortOfFuel = SmeltingRecipes.plan(charcoal, 4, List.of(stack(OAK_LOG, 6)));
        assertFalse(shortOfFuel.ok());
        assertEquals(
                "Missing fuel for 4 charcoal: need 1 coal or charcoal, or 3 planks or logs of one type beyond the input.",
                shortOfFuel.message());
        // Another log type is fuel in full.
        assertEquals(
                stack(BIRCH_LOG, 3),
                SmeltingRecipes.plan(charcoal, 4, List.of(stack(OAK_LOG, 4), stack(BIRCH_LOG, 3)))
                        .fuel());
    }

    @Test
    void missingInputNamesTheShortfall() {
        assertEquals(
                "Missing input for 8 stone: 3 more cobblestone.",
                SmeltingRecipes.plan(SmeltingRecipes.get("stone"), 8, List.of(stack(COBBLE, 5), stack(COAL, 1)))
                        .message());
        assertEquals(
                "Missing input for 2 glass: 2 more of sand/red_sand. One smelt uses a single input type.",
                SmeltingRecipes.plan(SmeltingRecipes.get("glass"), 2, List.of(stack(COAL, 1)))
                        .message());
        // Three of one log and two of another do not add up: one smelt uses one input type.
        assertEquals(
                "Missing input for 4 charcoal: 1 more birch_log. One smelt uses a single input type.",
                SmeltingRecipes.plan(
                                SmeltingRecipes.get("charcoal"),
                                4,
                                List.of(stack(OAK_LOG, 2), stack(BIRCH_LOG, 3), stack(COAL, 1)))
                        .message());
    }

    @Test
    void roomCountsOnlySlotsThePlanEmpties() {
        SmeltingRecipes.Recipe stone = SmeltingRecipes.get("stone");
        List<SmeltingRecipes.Stack> full = new ArrayList<>();
        for (int slot = 0; slot < 34; slot++) full.add(stack("minecraft:dirt", 64));
        full.add(stack(COBBLE, 8));
        full.add(stack(COAL, 5));
        SmeltingRecipes.Plan plan = SmeltingRecipes.plan(stone, 8, full);
        assertEquals(64, SmeltingRecipes.room(plan, stone.output(), full), "the cobblestone's slot empties");
        full.set(34, stack(COBBLE, 9));
        assertEquals(0, SmeltingRecipes.room(SmeltingRecipes.plan(stone, 8, full), stone.output(), full));
        full.set(0, stack("minecraft:stone", 60));
        assertEquals(4, SmeltingRecipes.room(SmeltingRecipes.plan(stone, 8, full), stone.output(), full));
        // Charcoal burned to make charcoal leaves that much room in its own stack.
        SmeltingRecipes.Recipe charcoal = SmeltingRecipes.get("charcoal");
        full.set(0, stack("minecraft:dirt", 64));
        full.set(34, stack("minecraft:charcoal", 57));
        full.set(35, stack("minecraft:oak_log", 64));
        SmeltingRecipes.Plan own = SmeltingRecipes.plan(charcoal, 8, full);
        assertEquals(stack("minecraft:charcoal", 1), own.fuel());
        assertEquals(8, SmeltingRecipes.room(own, charcoal.output(), full));
    }

    @Test
    void loadingMovesAWholeStackWithOneLeftClick() {
        SmeltingRecipes.Plan plan = new SmeltingRecipes.Plan(true, stack(COBBLE, 8), stack(COAL, 1), null);
        // Furnace screen: the player's slots follow the furnace's three.
        List<SmeltingRecipes.Source> sources =
                List.of(new SmeltingRecipes.Source(3, COBBLE, 8), new SmeltingRecipes.Source(30, COAL, 1));
        assertEquals(
                List.of(List.of(click(3, 0), click(0, 0)), List.of(click(30, 0), click(1, 0))),
                SmeltingRecipes.loading(plan, sources));
    }

    @Test
    void loadingPlacesExactCountsFromLargerStacksAndPutsTheRestBack() {
        SmeltingRecipes.Plan plan = new SmeltingRecipes.Plan(true, stack(COBBLE, 3), stack(COAL, 1), null);
        List<SmeltingRecipes.Source> sources =
                List.of(new SmeltingRecipes.Source(5, COAL, 64), new SmeltingRecipes.Source(9, COBBLE, 10));
        assertEquals(
                List.of(
                        List.of(click(9, 0), click(0, 1), click(0, 1), click(0, 1), click(9, 0)),
                        List.of(click(5, 0), click(1, 1), click(5, 0))),
                SmeltingRecipes.loading(plan, sources),
                "input first, then fuel; every batch ends by emptying the cursor");
    }

    @Test
    void loadingSpreadsAcrossStacksAndKeepsInputAndFuelLogsApart() {
        // Four logs to smelt and three to burn, from stacks of 2, 3 and 4.
        SmeltingRecipes.Plan plan = new SmeltingRecipes.Plan(true, stack(OAK_LOG, 4), stack(OAK_LOG, 3), null);
        List<SmeltingRecipes.Source> sources = List.of(
                new SmeltingRecipes.Source(3, OAK_LOG, 2),
                new SmeltingRecipes.Source(4, OAK_LOG, 3),
                new SmeltingRecipes.Source(38, OAK_LOG, 4));
        assertEquals(
                List.of(
                        List.of(click(3, 0), click(0, 0)),
                        List.of(click(4, 0), click(0, 1), click(0, 1), click(4, 0)),
                        List.of(click(4, 0), click(1, 0)),
                        List.of(click(38, 0), click(1, 1), click(1, 1), click(38, 0))),
                SmeltingRecipes.loading(plan, sources));
    }

    @Test
    void loadingReportsWhenTheSlotsCannotCoverThePlan() {
        SmeltingRecipes.Plan plan = new SmeltingRecipes.Plan(true, stack(OAK_LOG, 4), stack(OAK_LOG, 3), null);
        assertNull(SmeltingRecipes.loading(plan, List.of(new SmeltingRecipes.Source(3, OAK_LOG, 6))));
        assertNull(SmeltingRecipes.loading(plan, List.of(new SmeltingRecipes.Source(3, COBBLE, 64))));
        assertNotNull(SmeltingRecipes.loading(plan, List.of(new SmeltingRecipes.Source(3, OAK_LOG, 7))));
    }

    @Test
    void jobMessagesMatchTheSharedWording() {
        assertEquals(
                "Smelting charcoal needs a furnace; none is within 16 blocks and none is held.",
                SmeltingRecipes.noFurnace(CHARCOAL));
        assertEquals(
                "The furnace at 10 64 -3 is in use (3 oak_log, 1 coal). Empty it first.",
                SmeltingRecipes.inUse(AT, List.of(stack(OAK_LOG, 3), stack(COAL, 1))));
        assertEquals(
                "Placed a furnace at 10 64 -3. Smelted 8 charcoal in the furnace at 10 64 -3.",
                SmeltingRecipes.placed(AT) + SmeltingRecipes.done(8, CHARCOAL, AT, false));
        assertEquals(
                "Inventory full; smelted 3 of 8 charcoal. The furnace at 10 64 -3 still holds the other 5, smelted or"
                        + " not, and any unburned fuel.",
                SmeltingRecipes.inventoryFull(3, 8, CHARCOAL) + SmeltingRecipes.keeps(AT, 5));
        assertEquals(
                "Smelted 3 of 8 charcoal. The furnace at 10 64 -3 still holds the other 5, smelted or not, and any"
                        + " unburned fuel.",
                SmeltingRecipes.interrupted(null, true, 3, 8, CHARCOAL, AT));
        assertEquals("Placed a furnace at 10 64 -3.", SmeltingRecipes.interrupted(AT, false, 0, 8, CHARCOAL, null));
        assertEquals("", SmeltingRecipes.interrupted(null, false, 0, 8, CHARCOAL, null));
    }

    @Test
    void theBudgetIsTheOrdinaryOnePlusFifteenSecondsAnItem() {
        assertEquals(195_000_000_000L, SmeltingRecipes.budgetNanos(1));
        assertEquals(420_000_000_000L, SmeltingRecipes.budgetNanos(SmeltingRecipes.MAX_COUNT));
    }
}
