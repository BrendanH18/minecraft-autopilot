package dev.minecraftagent;

import static org.junit.jupiter.api.Assertions.*;

import java.util.List;
import org.junit.jupiter.api.Test;

class NearestBlocksTest {
    private final NearestBlocks nearest = new NearestBlocks();

    private void add(String name, int x) {
        nearest.add(name, x, 64, 0, x * x);
    }

    private List<String> found() {
        return nearest.sorted().stream()
                .map(found -> found.name() + " " + found.cell().x())
                .toList();
    }

    @Test
    void aNearBlockScannedLastReplacesTheFarthestOfItsKind() {
        for (int x : new int[] {-11, -10, -12, 2}) add("oak_log", x);
        assertEquals(List.of("oak_log 2", "oak_log -10", "oak_log -11"), found());
    }

    @Test
    void eachKindKeepsItsOwnThreeAndAllAreListedNearestFirst() {
        for (int x = 9; x > 0; x--) add("dirt", x);
        add("furnace", 12);
        nearest.add("sand", 2, 64, 0, 5);
        assertEquals(List.of("dirt 1", "dirt 2", "sand 2", "dirt 3", "furnace 12"), found());
    }
}
