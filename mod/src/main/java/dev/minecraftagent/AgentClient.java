package dev.minecraftagent;

import net.fabricmc.api.ClientModInitializer;
import net.fabricmc.fabric.api.client.event.lifecycle.v1.ClientLifecycleEvents;
import net.fabricmc.fabric.api.client.event.lifecycle.v1.ClientTickEvents;
import net.fabricmc.fabric.api.client.keybinding.v1.KeyBindingHelper;
import net.fabricmc.fabric.api.client.rendering.v1.HudRenderCallback;
import net.fabricmc.fabric.api.client.screen.v1.ScreenEvents;
import net.fabricmc.fabric.api.client.screen.v1.ScreenKeyboardEvents;
import net.fabricmc.fabric.api.client.screen.v1.ScreenMouseEvents;
import net.fabricmc.fabric.api.event.player.UseBlockCallback;
import net.fabricmc.fabric.api.event.player.UseEntityCallback;
import net.minecraft.client.MinecraftClient;
import net.minecraft.client.option.KeyBinding;
import net.minecraft.client.util.InputUtil;
import net.minecraft.text.Text;
import net.minecraft.util.ActionResult;
import org.lwjgl.glfw.GLFW;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

public final class AgentClient implements ClientModInitializer {
    public static final Logger LOGGER = LoggerFactory.getLogger("minecraft-agent");
    private static final String TAKEN_BACK = "Control returned to the player with the takeover binding.";
    private static AgentController controller;
    private static KeyBinding takeBack;
    private static KeyBinding tasks;
    // The press that just returned control. An open screen must not also get it: a rebound button would click a slot.
    private static int takenBackKey = GLFW.GLFW_KEY_UNKNOWN;
    private static int takenBackButton = -1;
    private BridgeServer bridge;

    /** The key or button the player bound to taking control back, F8 unless rebound. */
    static String takeBackName() {
        return takeBack.getBoundKeyLocalizedText().getString();
    }

    private static String takenBack() {
        return takeBack.isDefault() ? "Control returned to the player with F8." : TAKEN_BACK;
    }

    public static boolean taskActive() {
        return controller != null && controller.taskActive();
    }

    public static void itemPickup(int item, int collector, int count) {
        if (controller != null) controller.itemPickup(item, collector, count);
    }

    /**
     * Opening any screen clears every binding's pending presses (KeyBinding.unpressAll), and the agent opens and
     * closes container screens between stacks, so a takeover press must not wait for the end of the tick.
     */
    public static void takeBackKey(long window, int key, int scancode, int action) {
        if (action == GLFW.GLFW_PRESS && pressedInGame(window) && takeBack.matchesKey(key, scancode)) {
            controller.release(takenBack());
            takenBackKey = key;
        }
    }

    public static void takeBackButton(long window, int button, int action) {
        if (action == GLFW.GLFW_PRESS && pressedInGame(window) && takeBack.matchesMouse(button)) {
            controller.release(takenBack());
            takenBackButton = button;
        }
    }

    private static boolean pressedInGame(long window) {
        return controller != null
                && takeBack != null
                && controller.canTakeBack()
                && window == MinecraftClient.getInstance().getWindow().getHandle();
    }

    @Override
    public void onInitializeClient() {
        MinecraftClient client = MinecraftClient.getInstance();
        controller = new AgentController(client);
        tasks = KeyBindingHelper.registerKeyBinding(new KeyBinding(
                "key.minecraft_agent.tasks", InputUtil.Type.KEYSYM, GLFW.GLFW_KEY_F7, "category.minecraft_agent"));
        HudRenderCallback.EVENT.register((draw, tick) -> {
            if (client.player == null || client.options.hudHidden) return;
            String status = controller.taskStatus();
            if (status.isEmpty()) return;
            String info = "Autopilot   HP " + (int) Math.ceil(client.player.getHealth()) + "   Food "
                    + client.player.getHungerManager().getFoodLevel() + "   "
                    + takeBackName() + " to stop";
            int width = Math.min(315, draw.getScaledWindowWidth() - 18);
            draw.fill(6, 6, width + 12, 34, 0xb5121e29);
            draw.fill(6, 6, 8, 34, 0xff73d8b8);
            draw.drawTextWithShadow(
                    client.textRenderer, client.textRenderer.trimToWidth(info, width - 4), 11, 11, 0xff9cf6db);
            draw.drawTextWithShadow(
                    client.textRenderer, client.textRenderer.trimToWidth(status, width - 4), 11, 22, 0xffffffff);
        });
        takeBack = KeyBindingHelper.registerKeyBinding(new KeyBinding(
                "key.minecraft_agent.take_back", InputUtil.Type.KEYSYM, GLFW.GLFW_KEY_F8, "category.minecraft_agent"));
        UseBlockCallback.EVENT.register((player, world, hand, hit) -> {
            if (!world.isClient()) return ActionResult.PASS;
            return controller.playerStorageInteraction() ? ActionResult.PASS : ActionResult.FAIL;
        });
        UseEntityCallback.EVENT.register((player, world, hand, entity, hit) -> {
            if (!world.isClient()) return ActionResult.PASS;
            return controller.playerStorageInteraction() ? ActionResult.PASS : ActionResult.FAIL;
        });
        ScreenEvents.AFTER_INIT.register((game, screen, width, height) -> {
            // Release when the player's menu opens, not on the next tick: by then a container screen the agent's
            // pending opening receives can already have replaced it, and the player's Escape would be lost.
            controller.playerScreenOpened(screen);
            // Handled screens consume ordinary keybinding presses, including while the agent opens storage.
            ScreenKeyboardEvents.allowKeyPress(screen).register((current, key, scan, modifiers) -> {
                if (key == takenBackKey) return false;
                if (!controller.canTakeBack() || !takeBack.matchesKey(key, scan)) return true;
                controller.release(TAKEN_BACK);
                return false;
            });
            ScreenMouseEvents.allowMouseClick(screen).register((current, x, y, button) -> {
                if (button == takenBackButton) return false;
                if (!controller.canTakeBack() || !takeBack.matchesMouse(button)) return true;
                controller.release(TAKEN_BACK);
                return false;
            });
        });
        ClientTickEvents.END_CLIENT_TICK.register(game -> {
            takenBackKey = GLFW.GLFW_KEY_UNKNOWN;
            takenBackButton = -1;
            while (takeBack.wasPressed()) {
                controller.release(takenBack());
                if (game.player != null)
                    game.player.sendMessage(Text.literal("Minecraft Agent: you have control."), true);
            }
            controller.tick();
            while (tasks.wasPressed()) {
                if (game.player != null
                        && game.world != null
                        && game.currentScreen == null
                        && !controller.canTakeBack()) game.setScreen(new TaskScreen(controller));
            }
        });
        ClientLifecycleEvents.CLIENT_STARTED.register(game -> {
            AgentController.prepareBaritoneDrops();
            try {
                bridge = new BridgeServer(game, controller);
                LOGGER.info("Local agent bridge ready.");
            } catch (Exception exception) {
                LOGGER.error("Could not start the agent bridge", exception);
            }
        });
        ClientLifecycleEvents.CLIENT_STOPPING.register(game -> {
            controller.release("Minecraft is closing.");
            if (bridge != null) bridge.close();
        });
    }
}
