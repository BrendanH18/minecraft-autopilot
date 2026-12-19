package dev.minecraftagent;

import com.google.gson.JsonObject;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import net.minecraft.client.gui.DrawContext;
import net.minecraft.client.gui.screen.Screen;
import net.minecraft.client.gui.widget.ButtonWidget;
import net.minecraft.client.gui.widget.ClickableWidget;
import net.minecraft.client.gui.widget.TextFieldWidget;
import net.minecraft.text.OrderedText;
import net.minecraft.text.Text;
import net.minecraft.util.hit.BlockHitResult;
import net.minecraft.util.hit.HitResult;
import org.lwjgl.glfw.GLFW;

/** A draft stays local to this player and world. Only the preview button sends it to the attached helper. */
final class TaskScreen extends Screen {
    private static final String[] KEYS = {
        "storage", "station", "plotStart", "plotEnd", "protectStart", "protectEnd", "at", "radius"
    };
    private static final String[] LABELS = {
        "Chest / barrel",
        "Table / furnace",
        "Plot corner 1",
        "Plot corner 2",
        "Protect from",
        "Protect to",
        "Shed corner",
        "Radius (6 to 64)"
    };
    private static final String[] NAMES = {"Logs", "Tools", "Charcoal", "Shed", "Guard"};
    private static final String[] GOALS = {
        "Gather and store 8 oak logs",
        "Replenish my stone tools",
        "Make 16 charcoal",
        "Build a small storage shed",
        "Guard for 30 minutes"
    };
    private final AgentController controller;
    private final TaskInbox inbox;
    private final Map<String, TextFieldWidget> fields = new LinkedHashMap<>();
    private final List<OrderedText> rows = new ArrayList<>();
    private String home;
    private String selected = "";
    private int left, top, span, seq, scroll;
    private ButtonWidget preview;
    private boolean starting;

    TaskScreen(AgentController controller) {
        super(Text.literal("Autopilot"));
        this.controller = controller;
        inbox = controller.inbox;
    }

    private ButtonWidget button(int x, int y, int width, String name, Runnable action) {
        return addDrawableChild(ButtonWidget.builder(Text.literal(name), b -> action.run())
                .dimensions(x, y, width, 18)
                .build());
    }

    private void field(String id, String label, int x, int y, int width, boolean mark) {
        TextFieldWidget input =
                new TextFieldWidget(textRenderer, x, y, width - (mark ? 21 : 0), 16, Text.literal(label));
        input.setMaxLength(id.equals("goal") ? 240 : 40);
        JsonObject draft = inbox.draft();
        input.setText(
                draft.has(id)
                        ? draft.get(id).getAsString()
                        : switch (id) {
                            case "radius" -> "24";
                            case "goal" -> GOALS[0];
                            default -> "";
                        });
        fields.put(id, addDrawableChild(input));
        if (mark) button(x + width - 18, y - 1, 18, "+", () -> input.setText(selected)).active = !selected.isEmpty();
    }

    private JsonObject draft() {
        JsonObject request = new JsonObject();
        fields.forEach((key, field) -> request.addProperty(key, field.getText().trim()));
        return request;
    }

    @Override
    protected void init() {
        rememberDraft();
        clearChildren();
        fields.clear();
        preview = null;
        rows.clear();
        seq = inbox.sequence();
        scroll = 0;
        span = Math.min(348, width - 18);
        left = (width - span) / 2;
        top = (height - 228) / 2;
        if (client.player == null) return;
        home = controller.taskHome(false);
        if (client.crosshairTarget instanceof BlockHitResult hit && hit.getType() == HitResult.Type.BLOCK) {
            var p = hit.getBlockPos();
            selected = p.getX() + "," + p.getY() + "," + p.getZ();
        }
        if (inbox.phase() == TaskInbox.Phase.EDIT) {
            field("goal", "What should I do?", left, top + 21, span, false);
            int tab = (span + 3) / NAMES.length;
            for (int i = 0; i < NAMES.length; i++) {
                String goal = GOALS[i];
                button(
                        left + i * tab,
                        top + 41,
                        tab - 3,
                        NAMES[i],
                        () -> fields.get("goal").setText(goal));
            }
            int half = (span + 8) / 2;
            for (int i = 0; i < KEYS.length; i++)
                field(KEYS[i], LABELS[i], left + (i % 2) * half, top + 73 + (i / 2) * 30, half - 8, i != 7);
            button(left, top + 183, 102, "Set home here", () -> home = controller.taskHome(true));
            preview = button(left, top + 206, span - 94, "Preview   [Enter]", this::preview);
            preview.active = inbox.connected();
            setInitialFocus(fields.get("goal"));
        } else {
            rows.addAll(textRenderer.wrapLines(Text.literal(inbox.status()), span - 12));
            rows.add(OrderedText.EMPTY);
            for (String line : inbox.lines()) rows.addAll(textRenderer.wrapLines(Text.literal(line), span - 12));
            button(left, top + 206, 84, "Edit", inbox::edit);
            if (inbox.phase() == TaskInbox.Phase.READY)
                button(left + 87, top + 206, span - 181, "Start   [Ctrl+Enter]", this::start);
        }
        button(left + span - 91, top + 206, 91, "Close", this::close);
    }

    private boolean editing() {
        return seq == inbox.sequence() && inbox.phase() == TaskInbox.Phase.EDIT;
    }

    private void rememberDraft() {
        // A reset for a different identity must discard the previous screen's fields.
        if (!fields.isEmpty() && editing()) inbox.remember(draft());
    }

    private void preview() {
        if (editing() && preview != null && preview.active) inbox.preview(draft());
    }

    private void start() {
        if (!inbox.start()) return;
        starting = true;
        close();
    }

    @Override
    public void tick() {
        if (client.player == null || client.world == null || controller.hasControl()) {
            close();
            return;
        }
        if (inbox.sequence() != seq) init();
        if (preview != null) preview.active = inbox.connected();
    }

    @Override
    public void removed() {
        rememberDraft();
        if (!starting && inbox.pending()) inbox.edit();
    }

    @Override
    public boolean shouldPause() {
        return false;
    }

    @Override
    public boolean keyPressed(int key, int code, int mods) {
        if (key == GLFW.GLFW_KEY_ENTER || key == GLFW.GLFW_KEY_KP_ENTER) {
            if (editing() && getFocused() instanceof TextFieldWidget) {
                preview();
                return true;
            }
            if (hasControlDown() && seq == inbox.sequence() && inbox.phase() == TaskInbox.Phase.READY) {
                start();
                return true;
            }
        }
        if (key == GLFW.GLFW_KEY_TAB && !fields.isEmpty()) {
            // Preserve the field-to-field order, then visit the enabled controls.
            var widgets = new ArrayList<ClickableWidget>(fields.values());
            for (var child : children()) {
                if (child instanceof ButtonWidget button && button.active && button.visible) widgets.add(button);
            }
            int i = Math.floorMod(widgets.indexOf(getFocused()) + (hasShiftDown() ? -1 : 1), widgets.size());
            setFocused(widgets.get(i));
            return true;
        }
        if (fields.isEmpty() && (key == GLFW.GLFW_KEY_DOWN || key == GLFW.GLFW_KEY_UP)) {
            scroll(key == GLFW.GLFW_KEY_DOWN ? 1 : -1);
            return true;
        }
        return super.keyPressed(key, code, mods);
    }

    private void scroll(int delta) {
        scroll = Math.clamp(scroll + delta, 0, Math.max(0, rows.size() - 16));
    }

    @Override
    public boolean mouseScrolled(double mouseX, double mouseY, double horizontal, double vertical) {
        if (fields.isEmpty()) {
            scroll((int) -Math.signum(vertical));
            return true;
        }
        return super.mouseScrolled(mouseX, mouseY, horizontal, vertical);
    }

    private void label(DrawContext c, String text, int x, int y, int color) {
        c.drawTextWithShadow(
                textRenderer, textRenderer.trimToWidth(text, Math.max(0, span - x)), left + x, top + y, color);
    }

    @Override
    public void render(DrawContext c, int x, int y, float delta) {
        c.fill(left - 7, top - 3, left + span + 7, top + 229, 0xe3122029);
        c.fill(left - 7, top - 3, left + span + 7, top - 1, 0xff73d8b8);
        super.render(c, x, y, delta);
        label(c, "AUTOPILOT", 0, 5, 0xff8ee7c9);
        if (inbox.phase() == TaskInbox.Phase.EDIT) {
            label(
                    c,
                    inbox.connected() ? "Helper connected" : "Start mc-agent play",
                    span - 121,
                    5,
                    inbox.connected() ? 0xff90f8b0 : 0xffffcd80);
            int half = (span + 8) / 2;
            for (int i = 0; i < KEYS.length; i++) label(c, LABELS[i], (i % 2) * half, 62 + (i / 2) * 30, 0xffc6d7e3);
            label(c, home, 109, 182, 0xffe6f9ff);
            label(
                    c,
                    selected.isEmpty() ? "Enter x,y,z or aim at a block" : "+ marks " + selected,
                    109,
                    194,
                    0xffb7c9db);
        } else {
            label(
                    c,
                    switch (inbox.phase()) {
                        case READY -> "Plan";
                        case REPORT -> "Result";
                        default -> "Preview";
                    },
                    span - 58,
                    5,
                    0xffc6d7e3);
            for (int i = 0; i < 16 && scroll + i < rows.size(); i++)
                c.drawTextWithShadow(
                        textRenderer,
                        rows.get(scroll + i),
                        left + 2,
                        top + 24 + i * 10,
                        i == 0 && scroll == 0 ? 0xff95e9ca : 0xfff2f6fa);
            if (rows.size() > 16)
                label(
                        c,
                        "Scroll for details   " + (scroll + 1) + "–" + (scroll + 16) + " / " + rows.size(),
                        0,
                        189,
                        0xffc6d7e3);
        }
    }
}
