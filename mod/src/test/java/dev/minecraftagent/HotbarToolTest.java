package dev.minecraftagent;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.Test;

class HotbarToolTest {
    private static boolean[] slots(int... set) {
        boolean[] result = new boolean[HotbarTool.INVENTORY_SLOTS];
        for (int slot : set) result[slot] = true;
        return result;
    }

    @Test
    void aHotbarToolNeedsNoSwap() {
        assertNull(HotbarTool.swap(slots(4, 20), slots(0), 0));
    }

    @Test
    void noToolNeedsNoSwap() {
        assertNull(HotbarTool.swap(slots(), slots(0, 1), 0));
    }

    @Test
    void aMainInventoryToolMovesToTheFirstEmptyHotbarSlot() {
        assertEquals(new HotbarTool.Swap(9, 3), HotbarTool.swap(slots(9, 30), slots(3, 5, 12), 0));
    }

    @Test
    void aFullHotbarSwapsWithTheSelectedSlot() {
        assertEquals(new HotbarTool.Swap(27, 6), HotbarTool.swap(slots(27), slots(10, 11), 6));
    }
}
