package dev.minecraftagent;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;
import java.util.stream.Stream;

/**
 * The bounded building rules, mirroring {@code src/building.js}: the allowlist, the limits, the plan that checks a build
 * before anything moves and orders its cells, and every job sentence. Free of Minecraft types so it is unit-testable;
 * {@code BuildingRulesTest} compares it with the Node module.
 */
final class BuildingRules {
    /** The most cells one build may fill. */
    static final int MAX_CELLS = 64;
    /** Every cell must be within this many blocks of the player when the build starts. */
    static final int RANGE = 16;
    /** Added to the ordinary action budget for each cell. */
    static final int BUDGET_MS = 2_000;
    /** How long a placement waits for the server to show the block before the cell counts as not placed. */
    static final int CONFIRM_MS = 2_000;

    /** Full, solid blocks that stay where they are placed; see {@code BUILD_BLOCKS}. */
    static final List<String> BLOCKS = Stream.of(
                    Stream.of(
                                    "cobblestone",
                                    "cobbled_deepslate",
                                    "stone",
                                    "smooth_stone",
                                    "stone_bricks",
                                    "dirt",
                                    "glass")
                            .map(CraftingRecipes::id),
                    CraftingRecipes.PLANKS.stream(),
                    SmeltingRecipes.LOGS.stream())
            .flatMap(stream -> stream)
            .toList();
    /** Blocks a build may fill; anything else, water included, makes the cell occupied. */
    static final List<String> EMPTY = List.of("minecraft:air", "minecraft:cave_air", "minecraft:void_air");
    /** The six neighbours in the order a placement prefers to click: below, the four sides, then above. */
    static final List<int[]> SUPPORT_ORDER = List.of(
            new int[] {0, -1, 0},
            new int[] {1, 0, 0},
            new int[] {-1, 0, 0},
            new int[] {0, 0, 1},
            new int[] {0, 0, -1},
            new int[] {0, 1, 0});

    private static final Set<String> BUILDABLE = Set.copyOf(BLOCKS);

    /** A block position, as the sentences print it. */
    record Cell(int x, int y, int z) {
        Cell offset(int[] by) {
            return new Cell(x + by[0], y + by[1], z + by[2]);
        }

        @Override
        public String toString() {
            return x + " " + y + " " + z;
        }
    }

    /** One planned placement: the cell, and the solid block or earlier cell it is placed against. */
    record Step(Cell cell, Cell against) {}

    /** What the world holds at a cell; {@code solid} means a full block a placement may click. */
    record Found(String name, boolean solid) {}

    record Stack(String name, int count) {}

    /** An {@code ok} plan lists every cell once in placement order; otherwise {@code message} names the first problem. */
    record Plan(boolean ok, List<Step> order, String message) {
        static Plan failed(String message) {
            return new Plan(false, List.of(), message);
        }
    }

    /** The client world; null for a position whose chunk is not loaded. */
    @FunctionalInterface
    interface World {
        Found at(Cell cell);
    }

    private BuildingRules() {}

    /** Whether {@code name} (namespaced or not) is a buildable block. */
    static boolean isBuildable(String name) {
        return BUILDABLE.contains(name.contains(":") ? name : CraftingRecipes.id(name));
    }

    /** The action budget in nanoseconds: the ordinary 180 s plus 2 s for each cell. */
    static long budgetNanos(int cells) {
        return (SmeltingRecipes.ACTION_BUDGET_MS + (long) BUDGET_MS * cells) * 1_000_000L;
    }

    static int heldCount(List<Stack> inventory, String block) {
        return inventory.stream()
                .filter(stack -> stack.name().equals(block))
                .mapToInt(Stack::count)
                .sum();
    }

    /** Whether a block cell intersects the player's 0.6 by 1.8 hitbox standing at the feet position {@code x y z}. */
    static boolean overlapsPlayer(Cell cell, double x, double y, double z) {
        double half = 0.3, tall = 1.8;
        return cell.x() < x + half
                && cell.x() + 1 > x - half
                && cell.z() < z + half
                && cell.z() + 1 > z - half
                && cell.y() < y + tall
                && cell.y() + 1 > y;
    }

    /**
     * {@code Math.hypot} as V8 computes it (scaled by the largest value, with Kahan summation), so a cell exactly at the
     * range limit is judged as the Node backends judge it.
     */
    static double hypot(double... values) {
        double max = 0;
        boolean nan = false;
        for (double value : values) {
            double abs = Math.abs(value);
            if (Double.isInfinite(abs)) return Double.POSITIVE_INFINITY;
            if (Double.isNaN(abs)) nan = true;
            else if (abs > max) max = abs;
        }
        if (nan) return Double.NaN;
        if (max == 0) return 0;
        double sum = 0, compensation = 0;
        for (double value : values) {
            double n = Math.abs(value) / max;
            double summand = n * n - compensation;
            double preliminary = sum + summand;
            compensation = (preliminary - sum) - summand;
            sum = preliminary;
        }
        return Math.sqrt(sum) * max;
    }

    /**
     * Checks a build before anything moves and orders its cells so each one is placed against something solid, as
     * {@code planBuild} does: count, range, loaded, empty, then support; among the cells with support the lowest (then
     * smallest x, then z) goes first.
     */
    static Plan plan(String block, List<Cell> cells, List<Stack> inventory, double x, double y, double z, World world) {
        int held = heldCount(inventory, block);
        if (held < cells.size()) return Plan.failed(missing(cells.size(), block, held));
        for (Cell cell : cells)
            if (hypot(cell.x() + 0.5 - x, cell.y() + 0.5 - y, cell.z() + 0.5 - z) > RANGE)
                return Plan.failed(tooFar(cell));
        for (Cell cell : cells) {
            Found found = world.at(cell);
            if (found == null) return Plan.failed(unloaded(cell));
            if (!EMPTY.contains(found.name())) return Plan.failed(occupied(cell, found.name()));
        }
        Map<Cell, Cell> wanted = new LinkedHashMap<>();
        for (Cell cell : cells) wanted.put(cell, cell);
        Set<Cell> placed = new HashSet<>();
        List<Step> order = new ArrayList<>();
        List<Cell> byPosition = wanted.keySet().stream()
                .sorted(Comparator.comparingInt(Cell::y)
                        .thenComparingInt(Cell::x)
                        .thenComparingInt(Cell::z))
                .toList();
        while (order.size() < byPosition.size()) {
            Step next = null;
            for (Cell cell : byPosition) {
                if (placed.contains(cell)) continue;
                Cell against = supportOf(cell, wanted.keySet(), placed, world);
                if (against != null) {
                    next = new Step(cell, against);
                    break;
                }
            }
            if (next == null) {
                Cell stuck = byPosition.stream()
                        .filter(cell -> !placed.contains(cell))
                        .findFirst()
                        .orElseThrow();
                return Plan.failed(unsupported(stuck));
            }
            placed.add(next.cell());
            order.add(next);
        }
        return new Plan(true, List.copyOf(order), null);
    }

    private static Cell supportOf(Cell cell, Set<Cell> wanted, Set<Cell> placed, World world) {
        for (int[] offset : SUPPORT_ORDER) {
            Cell at = cell.offset(offset);
            if (placed.contains(at)) return at;
            if (wanted.contains(at)) continue;
            Found found = world.at(at);
            if (found != null && found.solid()) return at;
        }
        return null;
    }

    private static String shortId(String name) {
        return name.replaceFirst("minecraft:", "");
    }

    static String buildable() {
        return BLOCKS.stream().map(BuildingRules::shortId).collect(Collectors.joining(", "));
    }

    static String notBuildable(String block) {
        return shortId(block) + " is not a supported building block. Buildable: " + buildable() + ".";
    }

    static String missing(int count, String block, int held) {
        return "Building needs " + count + " " + shortId(block) + "; " + held + " held.";
    }

    static String tooFar(Cell cell) {
        return "The cell at " + cell + " is more than " + RANGE + " blocks away.";
    }

    static String unloaded(Cell cell) {
        return "The cell at " + cell + " is not loaded.";
    }

    static String occupied(Cell cell, String name) {
        return "The cell at " + cell + " holds " + shortId(name) + "; a build fills only empty cells.";
    }

    static String unsupported(Cell cell) {
        return "Nothing to place the block at " + cell + " against.";
    }

    static String started(int count, String block) {
        return "Building " + count + " " + shortId(block) + ".";
    }

    static String progress(int placed, int count, String block) {
        return "Placed " + placed + " of " + count + " " + shortId(block) + ".";
    }

    static String done(int count, String block) {
        return "Placed " + count + " " + shortId(block) + ".";
    }

    static String unreachable(Cell cell) {
        return "Could not reach the cell at " + cell + ".";
    }

    static String filled(Cell cell, String name) {
        return "The cell at " + cell + " filled with " + shortId(name) + " during the build.";
    }

    static String supportGone(Cell cell) {
        return "The block to place " + cell + " against is gone.";
    }

    static String notPlaced(Cell cell) {
        return "The block at " + cell + " did not appear.";
    }

    static String ranOut(String block) {
        return "Ran out of " + shortId(block) + ".";
    }

    /** What a build had done when it stopped: appended to a failure reason, or to the reason a job was interrupted. */
    static String interrupted(int placed, int count, String block, List<Cell> remaining) {
        return progress(placed, count, block) + leftOver(remaining);
    }

    private static String leftOver(List<Cell> remaining) {
        if (remaining.isEmpty()) return "";
        String named = remaining.stream().limit(4).map(Cell::toString).collect(Collectors.joining(", "));
        String more = remaining.size() > 4 ? " and " + (remaining.size() - 4) + " more" : "";
        return " " + remaining.size() + " " + (remaining.size() == 1 ? "cell" : "cells") + " left: " + named + more
                + ".";
    }

    /** The completed inspect_blocks message. */
    static String inspected(int count) {
        return "Inspected " + count + (count == 1 ? " cell." : " cells.");
    }
}
