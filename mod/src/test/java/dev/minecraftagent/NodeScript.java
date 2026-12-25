package dev.minecraftagent;

import static org.junit.jupiter.api.Assertions.assertEquals;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.io.IOException;
import java.nio.charset.StandardCharsets;

/** Runs a Node module script from {@code mod/} and parses the JSON object it prints. */
final class NodeScript {
    private NodeScript() {}

    static JsonObject run(String script) throws IOException, InterruptedException {
        Process node = new ProcessBuilder("node", "--input-type=module", "--eval", script)
                .redirectErrorStream(true)
                .start();
        String output;
        try (var stdout = node.getInputStream()) {
            output = new String(stdout.readAllBytes(), StandardCharsets.UTF_8);
        }
        assertEquals(0, node.waitFor(), output);
        return JsonParser.parseString(output).getAsJsonObject();
    }
}
