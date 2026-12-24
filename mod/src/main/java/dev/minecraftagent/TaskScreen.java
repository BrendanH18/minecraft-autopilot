package dev.minecraftagent;

import com.google.gson.JsonObject;
import java.io.IOException;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import net.minecraft.client.MinecraftClient;
import net.minecraft.client.gui.DrawContext;
import net.minecraft.client.gui.screen.Screen;
import net.minecraft.client.gui.tooltip.Tooltip;
import net.minecraft.client.gui.widget.ButtonWidget;
import net.minecraft.client.gui.widget.ClickableWidget;
import net.minecraft.client.gui.widget.TextFieldWidget;
import net.minecraft.text.OrderedText;
import net.minecraft.text.Text;
import net.minecraft.util.hit.BlockHitResult;
import net.minecraft.util.hit.HitResult;
import net.minecraft.util.math.BlockPos;
import org.lwjgl.glfw.GLFW;

/** Only preview sends a draft to the attached helper. All the saved-task dialogs stay in EDIT. */
final class TaskScreen extends Screen {
    private enum Page {
        EDITOR,
        SAVE,
        OPEN,
        REPLACE,
        DELETE,
        MOVE_HOME,
        ERROR
    }

    private static final int PER_PAGE = 6;
    private static final int HOME_WIDTH = 108;
    private static final int CLOSE_WIDTH = 61;
    private static final String CTRL = MinecraftClient.IS_SYSTEM_MAC ? "Cmd" : "Ctrl";
    private static final String[] KEYS = {
        "storage", "station", "plotStart", "plotEnd", "protectStart", "protectEnd", "at", "radius", "keep", "minutes"
    };
    private static final String[] LABELS = {
        "Chest / barrel",
        "Table / furnace",
        "Plot corner 1",
        "Plot corner 2",
        "Protect from",
        "Protect to",
        "Shed corner",
        "Radius (6 to 64)",
        "Keep (e.g. oak_log:4,coal:1)",
        "Minutes (1 to 120, optional)"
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
    private final StringBuilder narration = new StringBuilder();
    private String home = "";
    private String selected = "";
    private int left, top, span, rowHeight, footer, scroll;
    private int seq = -1;
    private ButtonWidget preview;
    private boolean starting;
    private boolean enterDown;

    private Page page = Page.EDITOR;
    private SavedTasks.Library library;
    private List<String> names = List.of();
    private int first;
    private String name = "";
    private String toDelete;
    private BlockPos proposedHome;
    private String heading;
    private String notice;
    private int noticeTicks;
    private int exceededLimit;
    private ClickableWidget focus;

    TaskScreen(AgentController controller) {
        super(Text.literal("Autopilot"));
        this.controller = controller;
        inbox = controller.inbox;
    }

    private ButtonWidget button(int x, int y, int width, String name, Runnable action) {
        return addDrawableChild(ButtonWidget.builder(Text.literal(name), b -> {
                    if (current() && children().contains(b)) action.run();
                })
                .dimensions(left + x, top + y, width, 18)
                .build());
    }

    private void limit(TextFieldWidget input, int max) {
        // Vanilla truncates pasted text before testing the predicate. Reject the whole edit instead of
        // silently turning 1000 minutes into 100 or dropping items from a long reserve list.
        input.setMaxLength(max + 1);
        input.setTextPredicate(value -> {
            exceededLimit = value.length() > max ? max : 0;
            return exceededLimit == 0;
        });
    }

    private void field(JsonObject draft, String id, String label, int x, int y, int width, boolean mark) {
        TextFieldWidget input =
                new TextFieldWidget(textRenderer, left + x, top + y, width - (mark ? 21 : 0), 16, Text.literal(label));
        limit(input, SavedTasks.fieldLimit(id));
        input.setText(
                draft.has(id)
                        ? draft.get(id).getAsString()
                        : switch (id) {
                            case "radius" -> "24";
                            case "goal" -> GOALS[0];
                            default -> "";
                        });
        fields.put(id, addDrawableChild(input));
        if (mark) {
            var copy = button(x + width - 18, y - 1, 18, "+", () -> input.setText(selected));
            copy.active = !selected.isEmpty();
            copy.setTooltip(Tooltip.of(
                    Text.literal(copy.active ? label + " at " + selected : "Aim at a block before opening F7.")));
        }
    }

    private JsonObject draft() {
        JsonObject request = new JsonObject();
        fields.forEach((key, field) -> request.addProperty(key, field.getText().trim()));
        return request;
    }

    @Override
    protected void init() {
        if (seq != inbox.sequence()) {
            // World, player and home changes invalidate both the form and any open confirmation.
            seq = inbox.sequence();
            page = Page.EDITOR;
            name = "";
            library = null;
            names = List.of();
            noticeTicks = 0;
            selected = "";
            if (client.crosshairTarget instanceof BlockHitResult hit && hit.getType() == HitResult.Type.BLOCK) {
                selected = coordinates(hit.getBlockPos());
            }
        } else {
            rememberDraft();
        }
        setFocused(null);
        clearChildren();
        fields.clear();
        preview = null;
        exceededLimit = 0;
        focus = null;
        heading = null;
        narration.setLength(0);
        rows.clear();
        scroll = 0;
        span = Math.min(368, width - 18);
        left = (width - span) / 2;
        rowHeight = Math.clamp((height - 100) / 5, 28, 34);
        footer = 75 + 5 * rowHeight;
        top = (height - footer - 18) / 2;
        if (!current()) return;
        home = controller.taskHome();
        if (!editing()) review();
        else if (page == Page.EDITOR) editor();
        else dialog();
        if (page == Page.EDITOR) button(span - CLOSE_WIDTH, footer, CLOSE_WIDTH, "Close", this::close);
        if (focus != null) setFocused(focus);
    }

    private static String coordinates(BlockPos p) {
        return p.getX() + "," + p.getY() + "," + p.getZ();
    }

    private void editor() {
        JsonObject draft = inbox.draft();
        field(draft, "goal", "What should I do?", 0, 22, span, false);
        int tab = (span + 3) / NAMES.length;
        for (int i = 0; i < NAMES.length; i++) {
            String goal = GOALS[i];
            button(i * tab, 42, tab - 3, NAMES[i], () -> fields.get("goal").setText(goal));
        }
        int half = (span + 8) / 2;
        for (int i = 0; i < KEYS.length; i++)
            field(draft, KEYS[i], LABELS[i], (i % 2) * half, 73 + (i / 2) * rowHeight, half - 8, i < 7);
        fields.get("keep")
                .setTooltip(
                        Tooltip.of(
                                Text.literal(
                                        "Keep this many items in your inventory. Use oak_log, oak_planks, stick, cobblestone or coal.")));
        fields.get("minutes")
                .setTooltip(Tooltip.of(
                        Text.literal("Leave blank for 10 minutes, or the watch duration rounded up plus 2 minutes.")));
        button(span - 159, 0, 78, "Save [" + CTRL + "+S]", () -> openLibrary(Page.SAVE));
        button(span - 78, 0, 78, "Open [" + CTRL + "+O]", () -> openLibrary(Page.OPEN));
        button(0, footer, HOME_WIDTH, "Set home here", this::setHome);
        preview = centerButton("Preview   [Enter]", this::preview);
        updatePreview();
        focus = fields.get("goal");
    }

    private void updatePreview() {
        preview.active = inbox.connected();
        preview.setTooltip(
                preview.active ? null : Tooltip.of(Text.literal("Run mc-agent play in a terminal to preview.")));
    }

    private ButtonWidget centerButton(String label, Runnable action) {
        return button(HOME_WIDTH + 3, footer, span - HOME_WIDTH - CLOSE_WIDTH - 6, label, action);
    }

    private void line(String text) {
        narration.append(' ').append(text);
        rows.addAll(textRenderer.wrapLines(Text.literal(text), span - 12));
    }

    @Override
    public Text getNarratedTitle() {
        if (heading != null) return Text.literal("Autopilot. " + heading + ". " + narration);
        return Text.literal(
                "Autopilot. " + home + ". " + CTRL + "+S to save. " + CTRL + "+O to open. Enter to preview.");
    }

    private void review() {
        heading = switch (inbox.phase()) {
            case READY -> "Plan";
            case REPORT -> "Result";
            default -> "Preview";
        };
        line(inbox.status());
        rows.add(OrderedText.EMPTY);
        for (String line : inbox.lines()) line(line);
        // Edit occupies the old Preview button. A double click can never grant control.
        focus = centerButton("Edit", inbox::edit);
        if (inbox.phase() == TaskInbox.Phase.READY)
            button(0, footer, HOME_WIDTH, "Start [" + CTRL + "+Enter]", this::start);
    }

    private void show(Page next) {
        page = next;
        init();
    }

    private void openLibrary(Page next) {
        try {
            library = controller.taskLibrary();
            names = library.names();
            first = 0;
            show(next);
        } catch (IOException e) {
            error(e.getMessage());
        }
    }

    private void dialog() {
        heading = switch (page) {
            case OPEN -> "Saved tasks   " + names.size() + " / " + SavedTasks.MAX_TASKS;
            case SAVE -> "Save a draft";
            case REPLACE -> "Replace saved task?";
            case DELETE -> "Delete saved task?";
            case MOVE_HOME -> "Move home?";
            case ERROR -> "Action unavailable";
            default -> throw new IllegalStateException();
        };
        if (page == Page.ERROR) {
            line(notice);
            focus = button(0, footer, span, "Back to editor", this::back);
            return;
        }
        line(home);
        switch (page) {
            case OPEN -> browse();
            case SAVE -> {
                line("Only the form is saved. Preview again before starting.");
                rows.add(OrderedText.EMPTY);
                line("Task name (up to " + SavedTasks.MAX_NAME + " characters)");
                var input = new TextFieldWidget(textRenderer, left, top + 82, span, 18, Text.literal("Task name"));
                limit(input, SavedTasks.MAX_NAME);
                input.setText(name);
                input.setChangedListener(value -> name = value);
                focus = addDrawableChild(input);
                button(0, footer, span / 2 - 2, "Save   [Enter]", () -> save(false));
                button(span / 2 + 2, footer, span / 2 - 2, "Cancel", this::back);
            }
            case REPLACE -> {
                line("Replace this saved draft with the current form?");
                confirm(name, "Replace", () -> save(true));
            }
            case DELETE -> {
                line("Delete this saved draft? Your current form will stay open.");
                confirm(toDelete, "Delete", this::delete);
            }
            case MOVE_HOME -> {
                line("Moving home clears the current form. Saved drafts stay at the old home.");
                confirm("New home " + coordinates(proposedHome), "Move home", this::setHome);
            }
            default -> throw new IllegalStateException();
        }
    }

    private void confirm(String detail, String action, Runnable confirm) {
        rows.add(OrderedText.EMPTY);
        line(detail);
        focus = button(0, footer, span / 2 - 2, "Cancel", this::back);
        button(span / 2 + 2, footer, span / 2 - 2, action, confirm);
    }

    private void browse() {
        if (names.isEmpty()) {
            line("No tasks saved at this home. Use Save in the editor.");
            focus = button(0, footer, span, "Back to editor", this::back);
            return;
        }
        line("Load a draft to replace the form. Review it before starting.");
        for (int i = first; i < Math.min(names.size(), first + PER_PAGE); i++) {
            String saved = names.get(i);
            int y = 62 + (i - first) * 22;
            var load = button(0, y, span - 64, "Load   " + saved, () -> load(saved));
            if (i == first) focus = load;
            button(span - 61, y, 61, "Delete", () -> {
                        toDelete = saved;
                        show(Page.DELETE);
                    })
                    .setTooltip(Tooltip.of(Text.literal("Delete " + saved)));
        }
        int third = (span + 3) / 3;
        var previous = button(0, footer, third - 3, "Previous", () -> {
            first -= PER_PAGE;
            show(Page.OPEN);
        });
        previous.active = first > 0;
        var next = button(third, footer, third - 3, "Next", () -> {
            first += PER_PAGE;
            show(Page.OPEN);
        });
        next.active = first + PER_PAGE < names.size();
        button(third * 2, footer, third - 3, "Back", this::back);
    }

    private void back() {
        show(
                switch (page) {
                    case DELETE -> Page.OPEN;
                    case REPLACE -> Page.SAVE;
                    default -> Page.EDITOR;
                });
    }

    private void error(String message) {
        notice = message;
        noticeTicks = 0;
        show(Page.ERROR);
    }

    private void done(String message) {
        show(Page.EDITOR);
        notice = message;
        noticeTicks = 60;
    }

    private void save(boolean replace) {
        name = name.strip();
        if (!replace && names.contains(name)) {
            show(Page.REPLACE);
            return;
        }
        try {
            library.save(name, inbox.draft(), replace);
            done("Draft saved");
        } catch (IOException e) {
            error(e.getMessage());
        }
    }

    private void load(String saved) {
        try {
            // Entering the list already put away the editor widgets. Replace the entire form so even
            // missing optional limits clear the previous values. This neither requests nor approves a preview.
            inbox.remember(library.load(saved));
            name = saved;
            done("Draft loaded");
        } catch (IOException e) {
            error(e.getMessage());
        }
    }

    private void delete() {
        try {
            library.delete(toDelete);
            if (toDelete.equals(name)) name = "";
            names = library.names();
            if (first >= names.size()) first = Math.max(0, first - PER_PAGE);
            show(Page.OPEN);
        } catch (IOException e) {
            error(e.getMessage());
        }
    }

    private void setHome() {
        if (page == Page.MOVE_HOME) {
            if (!proposedHome.equals(client.player.getBlockPos())) {
                error("You moved. Choose Set home here again.");
                return;
            }
        } else if (controller.taskHomeWouldMove()) {
            proposedHome = client.player.getBlockPos();
            show(Page.MOVE_HOME);
            return;
        }
        try {
            controller.saveTaskHome();
            done("Home saved");
        } catch (IOException e) {
            error(e.getMessage());
        }
    }

    private boolean current() {
        return client.currentScreen == this
                && client.player != null
                && client.world != null
                && !client.player.isDead()
                && !controller.hasControl()
                && seq == inbox.sequence();
    }

    private boolean editing() {
        return current() && inbox.phase() == TaskInbox.Phase.EDIT;
    }

    private void rememberDraft() {
        // A reset for a different identity must discard the previous screen's fields.
        if (!fields.isEmpty() && seq == inbox.sequence() && inbox.phase() == TaskInbox.Phase.EDIT)
            inbox.remember(draft());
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
        if (client.player == null || client.world == null || client.player.isDead() || controller.hasControl()) {
            close();
            return;
        }
        if (inbox.sequence() != seq) init();
        if (preview != null && preview.active != inbox.connected()) updatePreview();
        if (noticeTicks > 0) noticeTicks--;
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
    public boolean mouseClicked(double mouseX, double mouseY, int button) {
        boolean handled = super.mouseClicked(mouseX, mouseY, button);
        // ParentElement focuses the clicked button after invoking it, even if that button opened a new page.
        if (getFocused() != null && !children().contains(getFocused())) setFocused(focus);
        return handled;
    }

    @Override
    public boolean keyPressed(int key, int code, int mods) {
        if (!current()) return true;
        if (editing() && page != Page.EDITOR && key == GLFW.GLFW_KEY_ESCAPE) {
            back();
            return true;
        }
        if (editing()
                && page == Page.EDITOR
                && hasControlDown()
                && (key == GLFW.GLFW_KEY_S || key == GLFW.GLFW_KEY_O)) {
            openLibrary(key == GLFW.GLFW_KEY_S ? Page.SAVE : Page.OPEN);
            return true;
        }
        if (key == GLFW.GLFW_KEY_ENTER || key == GLFW.GLFW_KEY_KP_ENTER) {
            // Holding Enter must never cross from Load to Preview or from Preview to Start.
            if (enterDown) return true;
            enterDown = true;
            if (editing() && getFocused() instanceof TextFieldWidget) {
                if (page == Page.SAVE) save(false);
                else if (!hasControlDown()) preview();
                return true;
            }
            if (hasControlDown() && inbox.phase() == TaskInbox.Phase.READY) {
                start();
                return true;
            }
        }
        if (key == GLFW.GLFW_KEY_TAB && editing()) {
            // Preserve field order, then visit the enabled controls, including every saved task and Delete button.
            var widgets = new ArrayList<ClickableWidget>(fields.values());
            for (var child : children()) {
                if (child instanceof ClickableWidget widget
                        && widget.active
                        && widget.visible
                        && !widgets.contains(widget)) widgets.add(widget);
            }
            int from = widgets.indexOf(getFocused());
            if (from == -1 && hasShiftDown()) from = 0;
            int i = Math.floorMod(from + (hasShiftDown() ? -1 : 1), widgets.size());
            setFocused(widgets.get(i));
            return true;
        }
        if (!editing() && (key == GLFW.GLFW_KEY_DOWN || key == GLFW.GLFW_KEY_UP)) {
            scroll(key == GLFW.GLFW_KEY_DOWN ? 1 : -1);
            return true;
        }
        return super.keyPressed(key, code, mods);
    }

    @Override
    public boolean keyReleased(int key, int code, int mods) {
        if (key == GLFW.GLFW_KEY_ENTER || key == GLFW.GLFW_KEY_KP_ENTER) enterDown = false;
        return super.keyReleased(key, code, mods);
    }

    private void scroll(int delta) {
        scroll = Math.clamp(scroll + delta, 0, Math.max(0, rows.size() - 16));
    }

    @Override
    public boolean mouseScrolled(double mouseX, double mouseY, double horizontal, double vertical) {
        if (!editing()) {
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
        c.fill(left - 7, top - 3, left + span + 7, top + footer + 21, 0xe3122029);
        c.fill(left - 7, top - 3, left + span + 7, top - 1, 0xff73d8b8);
        super.render(c, x, y, delta);
        if (!current()) return;
        label(c, "AUTOPILOT", 0, 5, 0xff8ee7c9);
        if (exceededLimit > 0) {
            label(c, "Limit " + exceededLimit + " chars", 59, 5, 0xffffcd80);
        }
        if (editing() && page == Page.EDITOR) {
            String offline = span < 320 ? "No helper" : "Run mc-agent play";
            String status = noticeTicks > 0 ? notice : inbox.connected() ? "Connected" : offline;
            if (exceededLimit == 0)
                label(c, status, 59, 5, noticeTicks > 0 || inbox.connected() ? 0xff90f8b0 : 0xffffcd80);
            int half = (span + 8) / 2;
            for (int i = 0; i < KEYS.length; i++)
                label(c, LABELS[i], (i % 2) * half, 63 + (i / 2) * rowHeight, 0xffc6d7e3);
            label(c, home, 0, footer - 12, 0xffe6f9ff);
            String marker = selected.isEmpty() ? "Enter x,y,z or aim at a block" : "+ " + selected;
            if (textRenderer.getWidth(home) + textRenderer.getWidth(marker) + 6 > span)
                marker = selected.isEmpty() ? "Aim at a block" : "+ copies target";
            label(c, marker, span - textRenderer.getWidth(marker), footer - 12, 0xffb7c9db);
        } else {
            label(c, heading, span - textRenderer.getWidth(heading), 5, 0xffc6d7e3);
            for (int i = 0; i < 16 && scroll + i < rows.size(); i++)
                c.drawTextWithShadow(
                        textRenderer,
                        rows.get(scroll + i),
                        left + 2,
                        top + 24 + i * 10,
                        i == 0 && scroll == 0 ? page == Page.ERROR ? 0xffffcd80 : 0xff95e9ca : 0xfff2f6fa);
            if (rows.size() > 16)
                label(
                        c,
                        "Scroll for details   " + (scroll + 1) + "–" + (scroll + 16) + " / " + rows.size(),
                        0,
                        footer - 17,
                        0xffc6d7e3);
        }
    }
}
