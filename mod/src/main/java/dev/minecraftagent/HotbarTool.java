package dev.minecraftagent;

/**
 * Baritone mines only with hotbar tools, so a pickaxe in the main inventory would leave cobblestone to break by hand
 * and drop nothing. This picks the swap that moves one into the hotbar.
 */
final class HotbarTool {
    static final int HOTBAR_SLOTS = 9;
    static final int INVENTORY_SLOTS = 36;

    /** A screen-handler SWAP of inventory slot {@code from} (9-35) with hotbar slot {@code to} (0-8). */
    record Swap(int from, int to) {}

    private HotbarTool() {}

    /**
     * The swap to make, or {@code null} when a tool is already in the hotbar or none is held. Prefers an empty hotbar
     * slot; otherwise the selected slot, whose item goes back to the tool's old slot.
     */
    static Swap swap(boolean[] tool, boolean[] empty, int selected) {
        for (int slot = 0; slot < HOTBAR_SLOTS; slot++) if (tool[slot]) return null;
        int from = -1;
        for (int slot = HOTBAR_SLOTS; slot < INVENTORY_SLOTS && from < 0; slot++) if (tool[slot]) from = slot;
        if (from < 0) return null;
        for (int slot = 0; slot < HOTBAR_SLOTS; slot++) if (empty[slot]) return new Swap(from, slot);
        return new Swap(from, selected);
    }
}
