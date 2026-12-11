package dev.minecraftagent;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;

/** Saves one position per world, player, and dimension, using the existing homes.json format. */
final class SavedHomes {
    private final Path file;
    private IOException loadFailure;
    private JsonObject entries;

    SavedHomes(Path file) {
        this.file = file;
        JsonObject loaded = new JsonObject();
        IOException failure = null;
        try {
            loaded = read(file);
        } catch (IOException exception) {
            failure = exception;
        }
        entries = loaded;
        loadFailure = failure;
    }

    private static JsonObject read(Path file) throws IOException {
        try {
            return JsonParser.parseString(Files.readString(file)).getAsJsonObject();
        } catch (NoSuchFileException ignored) {
            // A new profile does not have saved homes yet.
            return new JsonObject();
        } catch (IOException | RuntimeException exception) {
            throw new IOException("Could not read saved homes at " + file + ".", exception);
        }
    }

    IOException loadFailure() {
        return loadFailure;
    }

    JsonObject get(String identity) {
        var value = entries.get(identity);
        if (value == null || !value.isJsonObject()) return null;
        JsonObject position = value.getAsJsonObject();
        for (String axis : new String[] {"x", "y", "z"}) {
            var coordinate = position.get(axis);
            if (coordinate == null
                    || !coordinate.isJsonPrimitive()
                    || !coordinate.getAsJsonPrimitive().isNumber()) return null;
            try {
                coordinate.getAsBigDecimal().intValueExact();
            } catch (NumberFormatException | ArithmeticException exception) {
                return null;
            }
        }
        return position.deepCopy();
    }

    void save(String identity, JsonObject position) throws IOException {
        // Re-read the file so homes another client saved since this one loaded are kept; an unreadable
        // file is refused rather than overwritten.
        JsonObject next = read(file);
        next.add(identity, position.deepCopy());
        Files.createDirectories(file.getParent());
        Path temporary = Files.createTempFile(file.getParent(), "homes-", ".tmp");
        try {
            Files.writeString(temporary, next.toString());
            Files.move(temporary, file, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
            entries = next;
            loadFailure = null;
        } finally {
            Files.deleteIfExists(temporary);
        }
    }
}
