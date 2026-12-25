package dev.minecraftagent;

import dev.minecraftagent.BuildingRules.Cell;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/** The nearest three blocks of each kind, whatever order a scan visits them in. */
final class NearestBlocks {
    static final int PER_KIND = 3;

    record Found(String name, Cell cell, double distance) {}

    private final Map<String, List<Found>> kinds = new HashMap<>();

    void add(String name, int x, int y, int z, double distance) {
        List<Found> kept = kinds.computeIfAbsent(name, key -> new ArrayList<>(PER_KIND + 1));
        if (kept.size() == PER_KIND && distance >= kept.getLast().distance()) return;
        int index = kept.size();
        while (index > 0 && kept.get(index - 1).distance() > distance) index--;
        kept.add(index, new Found(name, new Cell(x, y, z), distance));
        if (kept.size() > PER_KIND) kept.removeLast();
    }

    /** All kinds together, nearest first. */
    List<Found> sorted() {
        return kinds.values().stream()
                .flatMap(List::stream)
                .sorted(Comparator.comparingDouble(Found::distance))
                .toList();
    }
}
