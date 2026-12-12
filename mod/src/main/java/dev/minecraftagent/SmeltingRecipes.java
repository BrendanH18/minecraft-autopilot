package dev.minecraftagent;

import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.stream.Collectors;

/**
 * The bounded smelting allowlist, mirroring {@code src/smelting.js}: outputs and inputs, fuels, limits, the plan, the
 * room rule and every job sentence, plus the slot clicks that load a furnace. Free of Minecraft types so it is
 * unit-testable; {@code SmeltingRecipesTest} compares it with the Node module.
 */
final class SmeltingRecipes {
    /** The most output items one smelt action may request, matching the protocol. */
    static final int MAX_COUNT = 16;
    /** A furnace smelts one item in 200 game ticks. */
    static final int SMELT_TICKS = 200;
    /** How long a smelt waits for the next item before it reports a stalled furnace. */
    static final int STALL_MS = 30_000;
    /** Added to the ordinary action budget for each requested item. */
    static final int BUDGET_MS = 15_000;
    /** The ordinary action budget every other action runs under. */
    static final int ACTION_BUDGET_MS = 180_000;

    /** Furnace screen-handler slots; the player's inventory follows from slot 3. */
    static final int INPUT_SLOT = 0;

    static final int FUEL_SLOT = 1;
    static final int OUTPUT_SLOT = 2;

    /** The eight collectible logs: charcoal's inputs, and a fuel. */
    static final List<String> LOGS = CraftingRecipes.WOODS.stream()
            .map(wood -> CraftingRecipes.id(wood + "_log"))
            .toList();

    /** One allowlisted output and the items a plain furnace smelts into it, in order of preference. */
    record Recipe(String output, List<String> inputs) {}

    /** Interchangeable fuel items and how many game ticks one of them burns. */
    record Fuel(List<String> items, int ticks) {}

    record Stack(String name, int count) {}

    /** A block position, as the sentences print it. */
    record At(int x, int y, int z) {
        @Override
        public String toString() {
            return x + " " + y + " " + z;
        }
    }

    /** An {@code ok} plan names the input and fuel stacks to load; otherwise {@code message} says what is missing. */
    record Plan(boolean ok, Stack input, Stack fuel, String message) {}

    /** One player slot of the furnace screen that holds items: its screen-handler index, item and count. */
    record Source(int slot, String name, int count) {}

    /** Accepted fuels; listed order breaks ties. A furnace burns every plank type but the two Nether ones. */
    static final List<Fuel> FUELS = List.of(
            new Fuel(List.of(CraftingRecipes.id("coal"), CraftingRecipes.id("charcoal")), 1600),
            new Fuel(
                    CraftingRecipes.PLANKS.stream()
                            .filter(name -> !name.contains("crimson") && !name.contains("warped"))
                            .toList(),
                    300),
            new Fuel(LOGS, 300));

    private static final Map<String, Recipe> SMELTS = smelts();

    private SmeltingRecipes() {}

    private static Map<String, Recipe> smelts() {
        Map<String, Recipe> smelts = new LinkedHashMap<>();
        add(smelts, "charcoal", LOGS);
        add(smelts, "stone", ids("cobblestone"));
        add(smelts, "smooth_stone", ids("stone"));
        add(smelts, "glass", ids("sand", "red_sand"));
        add(smelts, "iron_ingot", ids("raw_iron"));
        add(smelts, "cooked_beef", ids("beef"));
        add(smelts, "cooked_porkchop", ids("porkchop"));
        add(smelts, "cooked_chicken", ids("chicken"));
        add(smelts, "cooked_mutton", ids("mutton"));
        add(smelts, "baked_potato", ids("potato"));
        return Collections.unmodifiableMap(smelts);
    }

    private static List<String> ids(String... names) {
        return List.of(names).stream().map(CraftingRecipes::id).toList();
    }

    private static void add(Map<String, Recipe> smelts, String name, List<String> inputs) {
        smelts.put(CraftingRecipes.id(name), new Recipe(CraftingRecipes.id(name), List.copyOf(inputs)));
    }

    /** The recipe for a namespaced or bare output name, or null when it is not on the allowlist. */
    static Recipe get(String name) {
        return SMELTS.get(name.contains(":") ? name : CraftingRecipes.id(name));
    }

    static List<String> outputs() {
        return List.copyOf(SMELTS.keySet());
    }

    /** How many fuel items burning {@code ticks} each smelt {@code count} items in an unlit furnace. */
    static int fuelFor(int count, int ticks) {
        return (count * SMELT_TICKS + ticks - 1) / ticks;
    }

    /** The action budget in nanoseconds: the ordinary 180 s plus 15 s for each requested item. */
    static long budgetNanos(int count) {
        return (ACTION_BUDGET_MS + (long) BUDGET_MS * count) * 1_000_000L;
    }

    private static Map<String, Integer> totals(List<Stack> inventory) {
        Map<String, Integer> held = new LinkedHashMap<>();
        for (Stack stack : inventory) held.merge(stack.name(), stack.count(), Integer::sum);
        return held;
    }

    /**
     * Plans one smelt of {@code count} outputs from held stacks. The input is the first listed one held in full. The fuel
     * is the held fuel type that covers the whole smelt and wastes the least burn time, never counting the items chosen
     * as input.
     */
    static Plan plan(Recipe recipe, int count, List<Stack> inventory) {
        Map<String, Integer> held = totals(inventory);
        String output = JobMessages.shortId(recipe.output());
        String input = null;
        for (String name : recipe.inputs())
            if (held.getOrDefault(name, 0) >= count) {
                input = name;
                break;
            }
        if (input == null) {
            String best = recipe.inputs().getFirst();
            for (String name : recipe.inputs())
                if (held.getOrDefault(name, 0) > held.getOrDefault(best, 0)) best = name;
            int have = held.getOrDefault(best, 0);
            CraftingRecipes.Ingredient missing = have > 0
                    ? new CraftingRecipes.Ingredient(List.of(best), count - have)
                    : new CraftingRecipes.Ingredient(recipe.inputs(), count);
            String oneType = recipe.inputs().size() > 1 ? " One smelt uses a single input type." : "";
            return new Plan(
                    false,
                    null,
                    null,
                    "Missing input for " + count + " " + output + ": "
                            + CraftingRecipes.describeMissing(List.of(missing)) + "." + oneType);
        }
        Stack fuel = null;
        int leastWaste = 0;
        for (Fuel option : FUELS) {
            int needed = fuelFor(count, option.ticks());
            int waste = needed * option.ticks() - count * SMELT_TICKS;
            String name = null;
            for (String item : option.items())
                if (held.getOrDefault(item, 0) - (item.equals(input) ? count : 0) >= needed) {
                    name = item;
                    break;
                }
            if (name != null && (fuel == null || waste < leastWaste)) {
                fuel = new Stack(name, needed);
                leastWaste = waste;
            }
        }
        if (fuel == null)
            return new Plan(
                    false,
                    null,
                    null,
                    "Missing fuel for " + count + " " + output + ": need " + fuelFor(count, 1600)
                            + " coal or charcoal, or " + fuelFor(count, 300)
                            + " planks or logs of one type beyond the input.");
        return new Plan(true, new Stack(input, count), fuel, null);
    }

    /**
     * Room for the output in the 36 main slots once an {@code ok} plan's input and fuel are in the furnace. {@code
     * inventory} lists the main slots' stacks. A stack frees its slot only when the plan uses every held item of that
     * type, so the answer does not depend on which stacks are taken from. Every smeltable output stacks to 64.
     */
    static int room(Plan plan, String output, List<Stack> inventory) {
        Map<String, Integer> held = totals(inventory);
        Map<String, Integer> used = new LinkedHashMap<>();
        used.merge(plan.input().name(), plan.input().count(), Integer::sum);
        used.merge(plan.fuel().name(), plan.fuel().count(), Integer::sum);
        int occupied = 0;
        int partial = 0;
        for (Stack stack : inventory) {
            if (stack.count() <= 0 || Objects.equals(used.get(stack.name()), held.get(stack.name()))) continue;
            occupied++;
            if (stack.name().equals(output)) partial += Math.max(0, 64 - stack.count());
        }
        // Fuel of the output's own type (charcoal burned to make charcoal) makes that much room wherever it is taken.
        int burned = plan.fuel().name().equals(output) && plan.fuel().count() < held.get(output)
                ? plan.fuel().count()
                : 0;
        return (InventoryRoom.MAIN_SLOTS - occupied) * 64 + partial + burned;
    }

    /**
     * The clicks that put exactly the plan's input into the input slot and then exactly its fuel into the fuel slot, as
     * one batch per source stack. Each batch picks its stack up, places what is wanted (the whole stack with one left
     * click, or single items with right clicks) and puts any remainder back, so the cursor is empty after every batch.
     * Quick-move cannot do this: a log is both smeltable and a fuel. {@code sources} lists the player's slots in the
     * furnace screen; returns null when they cannot cover the plan.
     */
    static List<List<CraftingRecipes.Click>> loading(Plan plan, List<Source> sources) {
        Map<Integer, Integer> left = new LinkedHashMap<>();
        for (Source source : sources) left.put(source.slot(), source.count());
        List<List<CraftingRecipes.Click>> batches = new ArrayList<>();
        int[] destinations = {INPUT_SLOT, FUEL_SLOT};
        Stack[] wanted = {plan.input(), plan.fuel()};
        for (int index = 0; index < wanted.length; index++) {
            int needed = wanted[index].count();
            for (Source source : sources) {
                int available = left.get(source.slot());
                if (needed == 0 || available <= 0 || !source.name().equals(wanted[index].name())) continue;
                int take = Math.min(needed, available);
                List<CraftingRecipes.Click> batch = new ArrayList<>();
                batch.add(new CraftingRecipes.Click(source.slot(), 0));
                if (take == available) batch.add(new CraftingRecipes.Click(destinations[index], 0));
                else {
                    for (int placed = 0; placed < take; placed++)
                        batch.add(new CraftingRecipes.Click(destinations[index], 1));
                    batch.add(new CraftingRecipes.Click(source.slot(), 0));
                }
                batches.add(batch);
                left.put(source.slot(), available - take);
                needed -= take;
            }
            if (needed > 0) return null;
        }
        return batches;
    }

    // The job sentences, worded as src/smelting.js words them (smeltMessages).

    static String noFurnace(String item) {
        return "Smelting " + JobMessages.shortId(item) + " needs a furnace; none is within 16 blocks and none is held.";
    }

    /** A prefix for every later message of the job, like craft's placed-table prefix. */
    static String placed(At at) {
        return "Placed a furnace at " + at + ". ";
    }

    static String unreachable(At at) {
        return "Could not reach the furnace at " + at + ".";
    }

    static String gone(At at) {
        return "The furnace at " + at + " is gone.";
    }

    static String notOpened(At at) {
        return "The furnace at " + at + " did not open.";
    }

    /** {@code stacks} lists what the input, fuel, and output slots hold, in that order. */
    static String inUse(At at, List<Stack> stacks) {
        return "The furnace at " + at + " is in use ("
                + stacks.stream()
                        .map(stack -> stack.count() + " " + JobMessages.shortId(stack.name()))
                        .collect(Collectors.joining(", "))
                + "). Empty it first.";
    }

    static String started(int count, String item, At at) {
        return "Smelting " + count + " " + JobMessages.shortId(item) + " in the furnace at " + at + ".";
    }

    static String progress(int taken, int count, String item) {
        return "Smelted " + taken + " of " + count + " " + JobMessages.shortId(item) + ".";
    }

    /** {@code fuelLeft} when unburned fuel could not be taken back. */
    static String done(int count, String item, At at, boolean fuelLeft) {
        return "Smelted " + count + " " + JobMessages.shortId(item) + " in the furnace at " + at + "."
                + (fuelLeft ? " Unburned fuel stays in the furnace." : "");
    }

    static String inventoryFull(int taken, int count, String item) {
        return "Inventory full; smelted " + taken + " of " + count + " " + JobMessages.shortId(item) + ".";
    }

    static String stalled(At at, int taken, int count, String item) {
        return "The furnace at " + at + " stopped smelting; smelted " + taken + " of " + count + " "
                + JobMessages.shortId(item) + ".";
    }

    static String closed(At at, int taken, int count, String item) {
        return "The furnace at " + at + " closed unexpectedly; smelted " + taken + " of " + count + " "
                + JobMessages.shortId(item) + ".";
    }

    /** Appended whenever a smelt ends after loading the furnace without taking everything out. */
    static String keeps(At at, int remaining) {
        return remaining > 0
                ? " The furnace at " + at + " still holds the other " + remaining
                        + ", smelted or not, and any unburned fuel."
                : " The furnace at " + at + " may still hold unburned fuel.";
    }

    /**
     * What a cancelled, stopped, expired, or timed-out smelt had done: appended to the reason the job ended. {@code
     * placed} is the position of a furnace this job placed (or null), and {@code loaded} whether items went into the
     * furnace at {@code at}.
     */
    static String interrupted(At placed, boolean loaded, int taken, int count, String item, At at) {
        return ((placed == null ? "" : placed(placed))
                        + (loaded ? progress(taken, count, item) + keeps(at, count - taken) : ""))
                .trim();
    }
}
