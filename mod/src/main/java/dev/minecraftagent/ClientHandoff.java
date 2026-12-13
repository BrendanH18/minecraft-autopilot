package dev.minecraftagent;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import io.netty.buffer.Unpooled;
import java.net.InetSocketAddress;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Comparator;
import java.util.HexFormat;
import java.util.Map;
import net.minecraft.client.MinecraftClient;
import net.minecraft.client.network.ServerAddress;
import net.minecraft.component.ComponentChanges;
import net.minecraft.component.ComponentType;
import net.minecraft.item.ItemStack;
import net.minecraft.network.ClientConnection;
import net.minecraft.network.RegistryByteBuf;
import net.minecraft.registry.Registries;

/** Runs only on the client thread. Keep identity and slot digests in memory and send them only to the local helper. */
final class ClientHandoff {
    private final HandoffTicket ticket = new HandoffTicket(System::nanoTime);
    private ClientConnection previous;

    boolean active() {
        return ticket.active();
    }

    void cancel() {
        ticket.cancel();
        previous = null;
    }

    void tick(MinecraftClient client) {
        if (!active()) return;
        var handler = client.getNetworkHandler();
        boolean disconnected = handler == null && client.player == null && client.world == null;
        ticket.observe(
                previous != null && previous.isOpen(),
                disconnected,
                handler != null && handler.getConnection() != previous);
        if (!active() || ticket.phase() != HandoffTicket.Phase.LEAVING) previous = null;
    }

    JsonObject start(MinecraftClient client, String epoch, boolean begin) {
        if (active()) throw new IllegalStateException("A handoff is already active.");
        JsonObject result = new JsonObject();
        result.addProperty("controlEpoch", epoch);
        result.add("profile", profile(client));
        if (begin) {
            previous = client.getNetworkHandler().getConnection();
            result.addProperty("ticket", ticket.start());
        }
        return result;
    }

    JsonObject request(MinecraftClient client, String id, String operation) {
        ticket.request(id, operation);
        JsonObject result = new JsonObject();
        if (!active()) {
            previous = null;
            result.addProperty("ok", true);
            return result;
        }
        result.addProperty("phase", ticket.phase().name());
        if (ticket.phase() == HandoffTicket.Phase.RETURNING
                && client.player != null
                && client.world != null
                && client.getNetworkHandler() != null
                && client.currentScreen == null) {
            result.add("profile", profile(client));
        }
        return result;
    }

    private static JsonObject profile(MinecraftClient client) {
        var server = client.getCurrentServerEntry();
        var handler = client.getNetworkHandler();
        var player = client.player;
        if (client.getServer() != null
                || server == null
                || handler == null
                || !handler.getConnection().isOpen()
                || client.world == null
                || player == null
                || player.isDead())
            throw new IllegalStateException("Handoff needs a living player on a dedicated Java server.");
        if (player.currentScreenHandler != player.playerScreenHandler
                || !player.currentScreenHandler.getCursorStack().isEmpty())
            throw new IllegalStateException("Close storage and clear the cursor before handoff.");
        for (int i = 0; i <= 4; i++)
            if (!player.playerScreenHandler.getSlot(i).getStack().isEmpty())
                throw new IllegalStateException("Clear the crafting grid before handoff.");
        var address = ServerAddress.parse(server.address);
        if (!(handler.getConnection().getAddress() instanceof InetSocketAddress peer) || peer.isUnresolved())
            throw new IllegalStateException("Cannot verify the current server connection.");
        JsonObject profile = new JsonObject();
        profile.addProperty("host", address.getAddress());
        profile.addProperty("port", address.getPort());
        // Reuse the actual destination of this session, even if the server was reached via SRV.
        JsonObject endpoint = new JsonObject();
        endpoint.addProperty("host", peer.getAddress().getHostAddress());
        endpoint.addProperty("port", peer.getPort());
        profile.add("endpoint", endpoint);
        profile.addProperty("uuid", player.getUuidAsString());
        profile.addProperty("name", player.getName().getString());
        profile.addProperty(
                "dimension", client.world.getRegistryKey().getValue().toString());
        JsonArray inventory = new JsonArray();
        var held = player.getInventory();
        if (held.size() != 41) throw new IllegalStateException("Handoff requires the vanilla inventory layout.");
        for (int slot = 0; slot < held.size(); slot++) {
            var stack = held.getStack(slot);
            if (stack.isEmpty()) continue;
            JsonObject row = new JsonObject();
            row.addProperty("slot", slot);
            row.addProperty("digest", fingerprint(client, stack));
            inventory.add(row);
        }
        profile.add("inventory", inventory);
        return profile;
    }

    // Component changes form a map. The server may send the same stack in a
    // different order after saving the player. Rebuild only the copy we encode.
    private static ItemStack orderedChanges(ItemStack stack) {
        var entries = stack.getComponentChanges().entrySet();
        if (entries.size() < 2) return stack;
        var changes = ComponentChanges.builder();
        entries.stream()
                .map(Map.Entry::getKey)
                .sorted(Comparator.comparingInt(Registries.DATA_COMPONENT_TYPE::getRawId))
                .forEach(type -> copyChange(stack, changes, type));
        return new ItemStack(stack.getRegistryEntry(), stack.getCount(), changes.build());
    }

    private static <T> void copyChange(ItemStack stack, ComponentChanges.Builder changes, ComponentType<T> type) {
        T value = stack.get(type);
        if (value == null) changes.remove(type);
        else changes.add(type, value);
    }

    // Both clients encode the 1.21.1 Slot, including the count, item id and all added or removed components.
    private static String fingerprint(MinecraftClient client, ItemStack stack) {
        var buffer = new RegistryByteBuf(Unpooled.buffer(), client.world.getRegistryManager());
        try {
            ItemStack.PACKET_CODEC.encode(buffer, orderedChanges(stack));
            byte[] bytes = new byte[buffer.readableBytes()];
            buffer.readBytes(bytes);
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        } finally {
            buffer.release();
        }
    }
}
