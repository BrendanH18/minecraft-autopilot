package dev.minecraftagent;

import java.util.ArrayList;
import java.util.List;
import net.minecraft.client.MinecraftClient;
import net.minecraft.entity.player.PlayerInventory;
import net.minecraft.item.Item;
import net.minecraft.item.ItemStack;
import net.minecraft.registry.Registries;
import net.minecraft.screen.ScreenHandler;
import net.minecraft.screen.slot.Slot;
import net.minecraft.screen.slot.SlotActionType;
import net.minecraft.util.Identifier;

/**
 * One smelt in an opened furnace (FurnaceScreenHandler: slot 0 input, 1 fuel, 2 output, then the player's inventory).
 * It loads exactly the planned input and fuel by explicit slot clicks, keeps the screen open, and quick-moves each
 * output into the inventory as the server reports it. It never takes input back. Client thread only.
 */
final class FabricSmelting {
    private final MinecraftClient client;
    private final SmeltingRecipes.Recipe recipe;
    private final int count;
    private final String fuel;
    private final TaskLimits limits;
    private final Item output;
    private ScreenHandler handler;
    private SmeltingRecipes.At at;
    /** Set once clicks went into the furnace. */
    private SmeltProgress progress;

    private String message;

    /** Fails before anything moves when the held items cannot cover the smelt or its output would not fit. */
    FabricSmelting(MinecraftClient client, SmeltingRecipes.Recipe recipe, int count, String fuel, TaskLimits limits) {
        this.client = client;
        this.fuel = fuel;
        this.limits = limits;
        this.recipe = recipe;
        this.count = count;
        output = Registries.ITEM.get(Identifier.of(recipe.output()));
        SmeltingRecipes.Plan plan = plan();
        if (!plan.ok()) throw new IllegalStateException(plan.message());
        if (!fits(plan)) throw new IllegalStateException(SmeltingRecipes.inventoryFull(0, count, recipe.output()));
    }

    private SmeltingRecipes.Plan plan() {
        var stacks = mainStacks();
        if (fuel == null) return SmeltingRecipes.plan(recipe, count, stacks);
        // The restricted batch uses oak and only the fuel the player approved. Rechecked after walking.
        List<SmeltingRecipes.Stack> allowed = new ArrayList<>();
        int oakNeeded = count;
        for (var stack : stacks) {
            if (stack.name().equals(fuel)) allowed.add(stack);
            else if (stack.name().equals("minecraft:oak_log") && oakNeeded > 0) {
                int take = Math.min(oakNeeded, stack.count());
                allowed.add(new SmeltingRecipes.Stack(stack.name(), take));
                oakNeeded -= take;
            }
        }
        var plan = SmeltingRecipes.plan(recipe, count, allowed);
        if (plan.ok()) limits.requireSmelt(plan, stacks);
        return plan;
    }

    private boolean fits(SmeltingRecipes.Plan plan) {
        return SmeltingRecipes.room(plan, recipe.output(), mainStacks()) >= count;
    }

    /** The hotbar and main inventory's stacks, one entry per occupied slot. */
    private List<SmeltingRecipes.Stack> mainStacks() {
        List<SmeltingRecipes.Stack> stacks = new ArrayList<>();
        PlayerInventory inventory = client.player.getInventory();
        for (int slot = 0; slot < InventoryRoom.MAIN_SLOTS; slot++) {
            ItemStack stack = inventory.getStack(slot);
            if (!stack.isEmpty()) stacks.add(new SmeltingRecipes.Stack(id(stack), stack.getCount()));
        }
        return stacks;
    }

    private static String id(ItemStack stack) {
        return Registries.ITEM.getId(stack.getItem()).toString();
    }

    /** The opened furnace's handler and block position; the next tick loads it. */
    void use(ScreenHandler handler, SmeltingRecipes.At at) {
        this.handler = handler;
        this.at = at;
    }

    /** The running job's message once the furnace is loaded; null before. */
    String message() {
        return message;
    }

    /**
     * What an interrupted smelt had done, from state captured before any cleanup. The count is read again from the
     * inventory only while the acting player is still alive in the same world: a death or a new world replaces it.
     */
    String interrupted(SmeltingRecipes.At placed, boolean samePlayer) {
        if (progress != null && samePlayer && !client.player.isDead()) progress.observe(held(), System.nanoTime());
        return SmeltingRecipes.interrupted(
                placed, progress != null, progress == null ? 0 : progress.taken(), count, recipe.output(), at);
    }

    /** The tail of a failure after the furnace was loaded; empty before. */
    String failureProgress() {
        return progress == null
                ? ""
                : " " + SmeltingRecipes.progress(progress.taken(), count, recipe.output())
                        + SmeltingRecipes.keeps(at, progress.remaining());
    }

    /**
     * Null while the smelt continues, otherwise the outcome. {@code closedByServer} is the server closing the furnace
     * screen (the furnace was broken or went out of reach). Throws for unexpected screen states.
     */
    FabricStorage.Result tick(long now, boolean closedByServer) {
        boolean open = !closedByServer && client.player.currentScreenHandler == handler;
        if (progress == null) {
            if (!open) return new FabricStorage.Result(false, SmeltingRecipes.closed(at, 0, count, recipe.output()));
            return load(now);
        }
        observe(now);
        if (!open) return fail(SmeltingRecipes.closed(at, progress.taken(), count, recipe.output()));
        ItemStack waiting = handler.getSlot(SmeltingRecipes.OUTPUT_SLOT).getStack();
        int room = waiting.isEmpty()
                ? 0
                : InventoryRoom.capacity(
                        FabricCrafting.mainSlots(client.player.getInventory(), waiting), waiting.getMaxCount());
        switch (progress.next(!waiting.isEmpty(), room, now)) {
            case DONE:
                return finish();
            case FULL:
                return fail(SmeltingRecipes.inventoryFull(progress.taken(), count, recipe.output()));
            case STALLED:
                return fail(SmeltingRecipes.stalled(at, progress.taken(), count, recipe.output()));
            case TAKE:
                if (!waiting.isOf(output))
                    throw new IllegalStateException("The furnace produced " + id(waiting) + ", not " + recipe.output()
                            + "; take control to empty it.");
                requireEmptyCursor();
                // Only as many inputs as were requested went in, so the whole output stack belongs to this smelt.
                click(SmeltingRecipes.OUTPUT_SLOT, 0, SlotActionType.QUICK_MOVE);
                observe(now);
                return null;
            case WAIT:
                return null;
        }
        return null;
    }

    /** Reads the furnace's three slots, then inserts the planned input and fuel; nothing is inserted into a used one. */
    private FabricStorage.Result load(long now) {
        requireEmptyCursor();
        List<SmeltingRecipes.Stack> inside = new ArrayList<>();
        for (int slot = SmeltingRecipes.INPUT_SLOT; slot <= SmeltingRecipes.OUTPUT_SLOT; slot++) {
            ItemStack stack = handler.getSlot(slot).getStack();
            if (!stack.isEmpty()) inside.add(new SmeltingRecipes.Stack(id(stack), stack.getCount()));
        }
        if (!inside.isEmpty()) return new FabricStorage.Result(false, SmeltingRecipes.inUse(at, inside));
        // Planned again from what is held now: the walk to the furnace can have picked items up.
        SmeltingRecipes.Plan plan = plan();
        if (!plan.ok()) return new FabricStorage.Result(false, plan.message());
        if (!fits(plan))
            return new FabricStorage.Result(false, SmeltingRecipes.inventoryFull(0, count, recipe.output()));
        List<SmeltingRecipes.Source> sources = new ArrayList<>();
        for (int index = 0; index < handler.slots.size(); index++) {
            Slot slot = handler.slots.get(index);
            if (slot.inventory != client.player.getInventory() || slot.getIndex() >= InventoryRoom.MAIN_SLOTS) continue;
            ItemStack stack = slot.getStack();
            if (!stack.isEmpty()) sources.add(new SmeltingRecipes.Source(index, id(stack), stack.getCount()));
        }
        List<List<CraftingRecipes.Click>> batches = SmeltingRecipes.loading(plan, sources);
        if (batches == null)
            throw new IllegalStateException("The furnace screen does not show the planned input and fuel.");
        // Fuel of the output's own type (charcoal burned to make charcoal) leaves the inventory here and is not output.
        int fuelOfOutput =
                plan.fuel().name().equals(recipe.output()) ? plan.fuel().count() : 0;
        progress = new SmeltProgress(count, held() - fuelOfOutput, now);
        message = SmeltingRecipes.started(count, recipe.output(), at);
        for (List<CraftingRecipes.Click> batch : batches) {
            // One client-thread batch per stack, so the cursor is empty again before any takeover can run.
            for (CraftingRecipes.Click click : batch) click(click.slot(), click.button(), SlotActionType.PICKUP);
            if (!handler.getCursorStack().isEmpty())
                throw new IllegalStateException(
                        "Loading the furnace left items on the cursor; closing it returns them to the inventory.");
        }
        return null;
    }

    private void observe(long now) {
        if (progress.observe(held(), now)) message = SmeltingRecipes.progress(progress.taken(), count, recipe.output());
    }

    /** Takes back fuel that never burned, then reports the smelt; the caller closes the screen. */
    private FabricStorage.Result finish() {
        boolean fuelLeft = false;
        if (!handler.getSlot(SmeltingRecipes.FUEL_SLOT).getStack().isEmpty()) {
            if (handler.getCursorStack().isEmpty()) click(SmeltingRecipes.FUEL_SLOT, 0, SlotActionType.QUICK_MOVE);
            fuelLeft = !handler.getSlot(SmeltingRecipes.FUEL_SLOT).getStack().isEmpty();
        }
        return new FabricStorage.Result(true, SmeltingRecipes.done(count, recipe.output(), at, fuelLeft));
    }

    private FabricStorage.Result fail(String reason) {
        return new FabricStorage.Result(false, reason + SmeltingRecipes.keeps(at, progress.remaining()));
    }

    private void requireEmptyCursor() {
        if (!handler.getCursorStack().isEmpty())
            throw new IllegalStateException("The furnace cursor is occupied; take control to clear it.");
    }

    /** How many of the output the hotbar and main inventory hold. */
    private int held() {
        int total = 0;
        for (int index = 0; index < InventoryRoom.MAIN_SLOTS; index++) {
            ItemStack stack = client.player.getInventory().getStack(index);
            if (stack.isOf(output)) total += stack.getCount();
        }
        return total;
    }

    private void click(int slot, int button, SlotActionType action) {
        client.interactionManager.clickSlot(handler.syncId, slot, button, action, client.player);
    }
}
