package dev.minecraftagent;

import static org.junit.jupiter.api.Assertions.*;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import org.junit.jupiter.api.Test;

class InventoryRoomTest {
    private static final InventoryRoom.Slot OTHER = new InventoryRoom.Slot(false, 64, 64);

    private static List<InventoryRoom.Slot> full() {
        return new ArrayList<>(Collections.nCopies(InventoryRoom.MAIN_SLOTS, OTHER));
    }

    @Test
    void failureMessageMatchesTheSharedPatternAndNeverGoesNegative() {
        assertEquals("Inventory full; collected 3 of 8 oak_log.", InventoryRoom.fullMessage(3, 8, "oak_log"));
        assertEquals("Inventory full; collected 0 of 8 oak_log.", InventoryRoom.fullMessage(-2, 8, "oak_log"));
    }

    @Test
    void capacityCountsEmptySlotsAndMatchingSpaceOnly() {
        List<InventoryRoom.Slot> slots = full();
        assertEquals(0, InventoryRoom.capacity(slots, 64));
        slots.set(3, new InventoryRoom.Slot(true, 61, 64));
        assertEquals(3, InventoryRoom.capacity(slots, 64));
        slots.set(5, new InventoryRoom.Slot(false, 1, 64));
        assertEquals(3, InventoryRoom.capacity(slots, 64), "different stack components cannot accept the output");
        slots.set(4, InventoryRoom.Slot.EMPTY);
        assertEquals(3 + 64, InventoryRoom.capacity(slots, 64));
        assertEquals(1, InventoryRoom.capacity(slots, 1), "only the empty slot fits an unstackable item");
        slots.set(4, new InventoryRoom.Slot(false, 0, 64));
        assertEquals(3 + 64, InventoryRoom.capacity(slots, 64), "a zero-count stack is empty");
        slots = full();
        slots.set(0, new InventoryRoom.Slot(true, 16, 16));
        assertEquals(0, InventoryRoom.capacity(slots, 16), "the item's own stack size bounds a partial stack");
        slots.set(0, new InventoryRoom.Slot(true, 15, 16));
        assertEquals(1, InventoryRoom.capacity(slots, 16));
        assertEquals(0, InventoryRoom.capacity(List.of(), 64));
        List<InventoryRoom.Slot> longer = new ArrayList<>(full());
        longer.add(InventoryRoom.Slot.EMPTY);
        assertEquals(0, InventoryRoom.capacity(longer, 64), "offhand and armour slots never count");
    }
}
