package dev.minecraftagent;

import static org.junit.jupiter.api.Assertions.*;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.io.IOException;
import java.nio.channels.FileChannel;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.nio.file.attribute.PosixFileAttributeView;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.List;
import java.util.Set;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class SavedTasksTest {
    private static final String PLAYER = "server.example:25565|player-one|minecraft:overworld";

    @TempDir
    Path directory;

    private Path file() {
        return directory.resolve("tasks.json");
    }

    private static JsonObject home() {
        return JsonParser.parseString("{\"x\":7,\"y\":65,\"z\":-5}").getAsJsonObject();
    }

    private static JsonObject draft(String goal) {
        JsonObject draft = new JsonObject();
        draft.addProperty("goal", goal);
        draft.addProperty("storage", "9,65,-3");
        draft.addProperty("station", "");
        draft.addProperty("plotStart", "1,65,1");
        draft.addProperty("plotEnd", "3,67,3");
        draft.addProperty("protectStart", "");
        draft.addProperty("protectEnd", "");
        draft.addProperty("at", "4,65,2");
        draft.addProperty("radius", "24");
        return draft;
    }

    private SavedTasks.Library open() throws IOException {
        return new SavedTasks(file()).open(PLAYER, false, home(), () -> true);
    }

    @Test
    void restartRestoresOnlyEditorFieldsAndKeepsThemLocalUntilPreview() throws IOException {
        var first = open();
        assertTrue(first.names().isEmpty());
        assertFalse(Files.exists(file()));
        var original = draft("Make 16 charcoal");
        original.addProperty("minutes", "120");
        original.addProperty("keep", "oak_log:8, coal:1");
        var saved = original.deepCopy();
        first.save("Charcoal", original, false);
        original.addProperty("goal", "Edited");
        assertEquals(saved, first.load("Charcoal"));

        String text = Files.readString(file());
        if (Files.getFileStore(file()).supportsFileAttributeView(PosixFileAttributeView.class))
            assertEquals(PosixFilePermissions.fromString("rw-------"), Files.getPosixFilePermissions(file()));
        assertFalse(text.contains("server.example"));
        assertFalse(text.contains("player-one"));
        var root = JsonParser.parseString(text).getAsJsonObject();
        assertEquals(Set.of("version", "homes"), root.keySet());
        assertEquals(1, root.get("version").getAsInt());
        var entries = root.getAsJsonObject("homes")
                .entrySet()
                .iterator()
                .next()
                .getValue()
                .getAsJsonObject();
        assertEquals(Set.of("Charcoal"), entries.keySet());
        assertEquals(saved, entries.get("Charcoal"));

        var restarted = open();
        assertEquals(List.of("Charcoal"), restarted.names());
        var loaded = restarted.load("Charcoal");
        var inbox = new TaskInbox(() -> 0, () -> "F8");
        inbox.remember(loaded);
        loaded.addProperty("goal", "Edited");
        assertEquals(saved, restarted.load("Charcoal"));
        assertEquals(TaskInbox.Phase.EDIT, inbox.phase());
        assertFalse(inbox.start());
        var poll = new JsonObject();
        poll.addProperty("action", "poll");
        assertEquals(Set.of("ok"), inbox.handle(poll).keySet());
        inbox.preview(inbox.draft());
        var preview = inbox.handle(poll);
        assertEquals("preview", preview.get("request").getAsString());
        assertEquals(saved, preview.get("draft"));
        assertFalse(inbox.start());
    }

    @Test
    void scopesByServerOrSavePlayerDimensionAndEveryHomeCoordinate() throws IOException {
        var first = open();
        first.save("Oak", draft("Original"), false);
        var store = new SavedTasks(file());
        String path = PLAYER.replace("server.example:25565", "/saves/World|One");
        var local = store.open(path, true, home(), () -> true);
        local.save("Oak", draft(""), false);
        assertEquals(draft(""), store.open(path, true, home(), () -> true).load("Oak"));
        for (String id : List.of(
                PLAYER.replace("25565", "25566"),
                path,
                PLAYER.replace("player-one", "player-two"),
                PLAYER.replace("overworld", "the_nether"))) {
            var other = store.open(id, false, home(), () -> true);
            assertTrue(other.names().isEmpty());
            assertThrows(IOException.class, () -> other.load("Oak"));
            other.save("Oak", draft("Elsewhere"), false);
        }
        for (String axis : List.of("x", "y", "z")) {
            var moved = home();
            moved.addProperty(axis, 8);
            var other = store.open(PLAYER, false, moved, () -> true);
            assertTrue(other.names().isEmpty());
            assertThrows(IOException.class, () -> other.delete("Oak"));
            other.save("Oak", draft("New home"), false);
        }
        assertEquals(draft("Original"), open().load("Oak"));
    }

    @Test
    void noUnknownWorldNoMissingHomeAndNoStaleDialogActions() throws IOException {
        var store = new SavedTasks(file());
        for (String id :
                List.of("unknown|player|world", "   |player|world", "|player|world", "server||world", "server|player|"))
            assertThrows(IOException.class, () -> store.open(id, false, home(), () -> true));
        assertThrows(IOException.class, () -> store.open(PLAYER, false, null, () -> true));
        assertThrows(IOException.class, () -> store.open(PLAYER, false, home(), () -> false));
        assertFalse(Files.exists(file()));
        var current = new AtomicBoolean(true);
        var stale = store.open(PLAYER, false, home(), current::get);
        stale.save("Saved", draft("Original"), false);
        String before = Files.readString(file());
        current.set(false);
        assertThrows(IOException.class, stale::names);
        assertThrows(IOException.class, () -> stale.load("Saved"));
        assertThrows(IOException.class, () -> stale.save("Saved", draft("Edited"), true));
        assertThrows(IOException.class, () -> stale.save("New", draft("Edited"), false));
        assertThrows(IOException.class, () -> stale.delete("Saved"));
        assertEquals(before, Files.readString(file()));
    }

    @Test
    void replacesOnlyOnConfirmationAndNeverDeletesAnotherClientsEdits() throws IOException {
        var first = open();
        var second = open();
        first.save("Oak", draft("First"), false);
        assertThrows(IOException.class, () -> first.save("Oak", draft("Oops"), false));
        assertThrows(IOException.class, () -> first.save("Gone", draft("Oops"), true));
        assertThrows(IOException.class, () -> second.save("Oak", draft("Oops"), false));
        second.save("Birch", draft("Second"), false);
        assertEquals(List.of("Birch", "Oak"), second.names());
        first.save("Oak", draft("Updated"), true);
        assertThrows(IOException.class, () -> second.load("Oak"));
        assertThrows(IOException.class, () -> second.save("Oak", draft("Old"), true));
        assertThrows(IOException.class, () -> second.delete("Oak"));
        second.delete("Birch");
        assertEquals(draft("Updated"), open().load("Oak"));
        first.delete("Oak");
        assertTrue(open().names().isEmpty());
        assertThrows(IOException.class, () -> first.delete("Oak"));
        assertFalse(Files.readString(file()).contains("Updated"));
    }

    @Test
    void fullLibraryStillAllowsReplacementAndDeletion() throws IOException {
        var library = open();
        for (int i = 0; i < SavedTasks.MAX_TASKS; i++) library.save("Task " + i, draft("Original"), false);
        assertThrows(IOException.class, () -> library.save("Extra", draft("Extra"), false));
        library.save("Task 0", draft("Replacement"), true);
        assertEquals(draft("Replacement"), open().load("Task 0"));
        library.delete("Task 1");
        library.save("A".repeat(SavedTasks.MAX_NAME), draft("A".repeat(240)), false);
        assertEquals(SavedTasks.MAX_TASKS, open().names().size());
    }

    @Test
    void rejectsHiddenStateInvalidTypesUnsafeTextAndOversizedFields() throws IOException {
        var library = open();
        for (String name : List.of("", " ", " padded ", "A".repeat(33), "A\nB", "a\u00a7b", "a\u202eb", "\ud800"))
            assertThrows(IOException.class, () -> library.save(name, draft("Valid"), false));
        for (String key : List.of("approved", "ticket", "leaseId", "controlEpoch", "result", "area", "unknown")) {
            var draft = draft("Valid");
            draft.addProperty(key, "");
            assertThrows(IOException.class, () -> library.save("Name", draft, false));
        }
        for (String key : List.of("goal", "storage", "keep", "minutes")) {
            var draft = draft("Valid");
            draft.addProperty(key, "x".repeat(SavedTasks.fieldLimit(key) + 1));
            assertThrows(IOException.class, () -> library.save("Name", draft, false));
            draft.addProperty(key, 5);
            assertThrows(IOException.class, () -> library.save("Name", draft, false));
            draft.add(key, new JsonObject());
            assertThrows(IOException.class, () -> library.save("Name", draft, false));
        }
        var missing = draft("Valid");
        missing.remove("protectStart");
        assertThrows(IOException.class, () -> library.save("Name", missing, false));
        assertThrows(IOException.class, () -> library.save("Name", draft("a\rb"), false));
        assertFalse(Files.exists(file()));
    }

    @Test
    void corruptOrNewerFilesAreNeverPartiallyLoadedOrOverwritten() throws IOException {
        var library = open();
        library.save("One", draft("Original"), false);
        String valid = Files.readString(file());
        for (String bad : List.of(
                "{broken",
                "{}",
                valid + "{}",
                valid.replace("\"version\":1", "\"version\":2"),
                valid.replace("\"version\":1", "\"version\":\"1\""),
                valid.replace("\"version\":1", "\"version\":1,\"version\":1"),
                valid.replace("\"goal\":", "\"ticket\":\"no\",\"goal\":"),
                valid.replace("\"goal\":", "\"goal\":\"Edited\",\"goal\":"),
                valid.replace("\"Original\"", "false"),
                valid.replace("Original", "x".repeat(241)),
                valid.replace("\"One\"", "\" \""),
                valid + " ".repeat(SavedTasks.MAX_BYTES))) {
            Files.writeString(file(), bad);
            assertThrows(IOException.class, this::open);
            assertThrows(IOException.class, () -> library.load("One"));
            assertThrows(IOException.class, () -> library.save("Two", draft("Edited"), false));
            assertThrows(IOException.class, () -> library.delete("One"));
            assertEquals(bad, Files.readString(file()));
        }
        byte[] invalidUtf8 = {(byte) 0xff};
        Files.write(file(), invalidUtf8);
        assertThrows(IOException.class, () -> library.save("Two", draft("Edited"), false));
        assertArrayEquals(invalidUtf8, Files.readAllBytes(file()));
        Files.writeString(file(), valid);
        assertEquals(draft("Original"), library.load("One"));
    }

    @Test
    void busyOrFailedWritesPublishNothingAndLeaveNoTemporaryFiles() throws IOException {
        var library = open();
        library.save("First", draft("Original"), false);
        try (var channel = FileChannel.open(directory.resolve("tasks.json.lock"), StandardOpenOption.WRITE);
                var lock = channel.lock()) {
            assertThrows(IOException.class, () -> library.save("Second", draft("New"), false));
            assertTrue(lock.isValid());
        }
        assertEquals(List.of("First"), open().names());
        Files.delete(file());
        Files.createDirectory(file());
        assertThrows(IOException.class, () -> library.save("Second", draft("New"), false));
        assertEquals(List.of("First"), library.names());
        try (var files = Files.list(directory)) {
            assertFalse(files.anyMatch(path -> path.getFileName().toString().endsWith(".tmp")));
        }
    }
}
