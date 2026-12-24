package dev.minecraftagent;

import com.google.gson.JsonObject;
import com.google.gson.stream.JsonReader;
import com.google.gson.stream.JsonToken;
import java.io.IOException;
import java.io.StringReader;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.channels.OverlappingFileLockException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.nio.file.attribute.BasicFileAttributes;
import java.nio.file.attribute.PosixFilePermissions;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import java.util.List;
import java.util.Objects;
import java.util.Set;
import java.util.function.BooleanSupplier;
import java.util.regex.Pattern;

/** Local F7 form fields. No task tickets, permissions or results belong in this file. */
final class SavedTasks {
    static final int MAX_NAME = 32;
    static final int MAX_TASKS = 12;
    static final int MAX_BYTES = 512 * 1024;
    private static final int MAX_HOMES = 128;
    private static final Set<String> REQUIRED =
            Set.of("goal", "storage", "station", "plotStart", "plotEnd", "protectStart", "protectEnd", "at", "radius");
    private static final Pattern UNSAFE = Pattern.compile("[\\p{Cc}\\p{Cf}\\p{Cs}\\p{Zl}\\p{Zp}\u00a7]");
    private static final Pattern HOME_KEY = Pattern.compile("[0-9a-f]{64}");
    private static final String CHANGED = "Saved chores changed. Reopen the list.";
    private static final String BUSY = "Another client is saving. Try again.";
    private final Path file;

    SavedTasks(Path file) {
        this.file = file;
    }

    static int fieldLimit(String key) {
        return switch (key) {
            case "goal" -> 240;
            case "keep" -> 160;
            case "minutes" -> 3;
            default -> REQUIRED.contains(key) ? 40 : 0;
        };
    }

    private static void checkName(String name) throws IOException {
        if (name == null
                || name.isBlank()
                || !name.equals(name.strip())
                || name.length() > MAX_NAME
                || UNSAFE.matcher(name).find()) throw new IOException("Enter a name of 1 to 32 characters.");
    }

    private static void checkDraft(JsonObject draft) throws IOException {
        if (draft == null || !draft.keySet().containsAll(REQUIRED)) throw new IOException("Missing chore fields.");
        for (var entry : draft.entrySet()) {
            int limit = fieldLimit(entry.getKey());
            var value = entry.getValue();
            if (limit == 0
                    || !value.isJsonPrimitive()
                    || !value.getAsJsonPrimitive().isString()
                    || value.getAsString().length() > limit
                    || UNSAFE.matcher(value.getAsString()).find())
                throw new IOException("Invalid or oversized chore field.");
        }
    }

    /** Use the same identity as homes.json, without copying the server address, save path or player UUID here. */
    Library open(String identity, boolean singleplayer, JsonObject home, BooleanSupplier current) throws IOException {
        int dimension = identity.lastIndexOf('|');
        int player = identity.lastIndexOf('|', dimension - 1);
        String world = player > 0 ? identity.substring(0, player) : "";
        if (world.isBlank() || world.equals("unknown") || dimension == player + 1 || dimension == identity.length() - 1)
            throw new IOException("Join a known world or server first.");
        // SavedHomes.get has validated all three integer coordinates. Only the original block can reopen these chores.
        if (home == null) throw new IOException("Set home first to use saved chores.");
        String scope = (singleplayer ? "save|" : "server|") + identity + "|"
                + home.get("x").getAsInt() + "," + home.get("y").getAsInt() + ","
                + home.get("z").getAsInt();
        try {
            byte[] key = MessageDigest.getInstance("SHA-256").digest(scope.getBytes(StandardCharsets.UTF_8));
            return new Library(HexFormat.of().formatHex(key), current);
        } catch (NoSuchAlgorithmException impossible) {
            throw new IOException("Saved chores unavailable.", impossible);
        }
    }

    /** Bound to one editor and home. Only opening the dialog and explicit player actions touch disk. */
    final class Library {
        private final String key;
        private final BooleanSupplier current;
        private JsonObject listed;

        private Library(String key, BooleanSupplier current) throws IOException {
            this.key = key;
            this.current = current;
            requireCurrent();
            listed = tasks(read());
        }

        private void requireCurrent() throws IOException {
            if (!current.getAsBoolean()) throw new IOException("Player, world or home changed. Reopen F7.");
        }

        private JsonObject tasks(JsonObject homes) {
            return homes.has(key) ? homes.getAsJsonObject(key) : new JsonObject();
        }

        List<String> names() throws IOException {
            requireCurrent();
            return listed.keySet().stream().sorted().toList();
        }

        private void requireUnchanged(JsonObject latest, String name) throws IOException {
            if (!Objects.equals(listed.get(name), latest.get(name))) throw new IOException(CHANGED);
        }

        JsonObject load(String name) throws IOException {
            requireCurrent();
            checkName(name);
            if (!listed.has(name)) throw new IOException(CHANGED);
            requireUnchanged(tasks(read()), name);
            return listed.getAsJsonObject(name).deepCopy();
        }

        void save(String name, JsonObject draft, boolean replace) throws IOException {
            checkDraft(draft);
            change(name, draft, replace);
        }

        void delete(String name) throws IOException {
            change(name, null, true);
        }

        private void change(String name, JsonObject draft, boolean replace) throws IOException {
            requireCurrent();
            checkName(name);
            if (replace && !listed.has(name)) throw new IOException(CHANGED);
            if (!replace && listed.has(name)) throw new IOException("Name in use. Confirm replacement.");
            // The lock file stays in place across atomic replacements. Never wait for another client on the game
            // thread.
            try (var channel = lockChannel();
                    var lock = channel.tryLock()) {
                if (lock == null) throw new IOException(BUSY);
                JsonObject homes = read();
                JsonObject latest = tasks(homes);
                requireUnchanged(latest, name);
                if (draft == null) latest.remove(name);
                else {
                    if (!replace && latest.size() >= MAX_TASKS)
                        throw new IOException("12 saved chores. Delete one first.");
                    latest.add(name, draft.deepCopy());
                }
                if (latest.isEmpty()) homes.remove(key);
                else homes.add(key, latest);
                requireCurrent();
                write(homes);
                listed = latest;
            } catch (OverlappingFileLockException exception) {
                throw new IOException(BUSY, exception);
            }
        }
    }

    private FileChannel lockChannel() throws IOException {
        try {
            Files.createDirectories(file.getParent());
            return FileChannel.open(
                    file.resolveSibling(file.getFileName() + ".lock"),
                    StandardOpenOption.CREATE,
                    StandardOpenOption.WRITE,
                    LinkOption.NOFOLLOW_LINKS);
        } catch (IOException | RuntimeException exception) {
            throw new IOException("Could not open saved chores for writing.", exception);
        }
    }

    private JsonObject read() throws IOException {
        try {
            var attributes = Files.readAttributes(file, BasicFileAttributes.class, LinkOption.NOFOLLOW_LINKS);
            if (!attributes.isRegularFile() || attributes.size() > MAX_BYTES) throw new IOException();
            try (var stream = Files.newInputStream(file, LinkOption.NOFOLLOW_LINKS)) {
                byte[] bytes = stream.readNBytes(MAX_BYTES + 1);
                if (bytes.length > MAX_BYTES) throw new IOException();
                var text = StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(bytes));
                var reader = new JsonReader(new StringReader(text.toString()));
                JsonObject root = readObject(reader, 0);
                if (reader.peek() != JsonToken.END_DOCUMENT || !root.keySet().equals(Set.of("version", "homes")))
                    throw new IOException();
                return root.getAsJsonObject("homes");
            }
        } catch (NoSuchFileException ignored) {
            return new JsonObject();
        } catch (IOException | RuntimeException exception) {
            throw new IOException("Cannot read tasks.json. File left intact.", exception);
        }
    }

    /** Read the four fixed object levels directly. A generic JSON tree would silently replace duplicate members. */
    private static JsonObject readObject(JsonReader reader, int level) throws IOException {
        JsonObject result = new JsonObject();
        reader.beginObject();
        while (reader.hasNext()) {
            String key = reader.nextName();
            if (result.has(key)) throw new IOException();
            switch (level) {
                case 0 -> {
                    if (key.equals("homes")) result.add(key, readObject(reader, 1));
                    else if (key.equals("version")
                            && reader.peek() == JsonToken.NUMBER
                            && reader.nextString().equals("1")) result.addProperty(key, 1);
                    else throw new IOException();
                }
                case 1 -> {
                    if (result.size() >= MAX_HOMES || !HOME_KEY.matcher(key).matches()) throw new IOException();
                    result.add(key, readObject(reader, 2));
                }
                case 2 -> {
                    checkName(key);
                    if (result.size() >= MAX_TASKS) throw new IOException();
                    result.add(key, readObject(reader, 3));
                }
                case 3 -> {
                    if (fieldLimit(key) == 0 || reader.peek() != JsonToken.STRING) throw new IOException();
                    result.addProperty(key, reader.nextString());
                }
                default -> throw new IOException();
            }
        }
        reader.endObject();
        if (level == 3) checkDraft(result);
        return result;
    }

    private void write(JsonObject homes) throws IOException {
        JsonObject root = new JsonObject();
        root.addProperty("version", 1);
        root.add("homes", homes);
        byte[] bytes = root.toString().getBytes(StandardCharsets.UTF_8);
        if (homes.size() > MAX_HOMES || bytes.length > MAX_BYTES) throw new IOException("Saved chores file is full.");
        try {
            Path temporary = Files.createTempFile(file.getParent(), "tasks-", ".tmp");
            try {
                try {
                    Files.setPosixFilePermissions(temporary, PosixFilePermissions.fromString("rw-------"));
                } catch (UnsupportedOperationException ignored) {
                    // Windows uses the profile directory's ACL.
                }
                Files.write(temporary, bytes);
                Files.move(temporary, file, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
            } finally {
                Files.deleteIfExists(temporary);
            }
        } catch (IOException | RuntimeException exception) {
            throw new IOException("Could not write tasks.json. Try again.", exception);
        }
    }
}
