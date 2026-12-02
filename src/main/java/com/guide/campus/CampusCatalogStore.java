package com.guide.campus;

import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.nio.file.StandardCopyOption;

/**
 * REQ-067. Owns the active campus directory and its optional disk override.
 * Readers receive an immutable catalog. A replacement is published only after validation and a disk move.
 * See docs/campus_catalog_admin.md for operator steps.
 */
@Service
public final class CampusCatalogStore {
    private static final int MAX_BYTES = 2 * 1024 * 1024;
    private static final Logger LOG = LoggerFactory.getLogger(CampusCatalogStore.class);
    private static final ObjectMapper JSON = new ObjectMapper()
            .enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS)
            .enable(DeserializationFeature.FAIL_ON_READING_DUP_TREE_KEY);
    private final Path file;
    private final Path scenicFile;
    private volatile Published active;

    @Autowired
    public CampusCatalogStore(@Value("${data.campus-catalog-file:data/campus-catalog.json}") String file,
                              @Value("${data.knowledge-file:data/knowledge.json}") String scenicFile) {
        this(Paths.get(file), Paths.get(scenicFile));
    }

    CampusCatalogStore(Path file, Path scenicFile) {
        this.file = file.toAbsolutePath().normalize();
        this.scenicFile = scenicFile.toAbsolutePath().normalize();
        CampusCatalog bundled = new CampusCatalog();
        active = new Published(bundled, "bundled");
        if (Files.notExists(this.file)) return;
        try (InputStream input = Files.newInputStream(this.file)) {
            requireSeparateFile();
            active = new Published(candidate(read(input)), "saved");
        } catch (IOException | IllegalArgumentException invalid) {
            active = new Published(bundled, "fallback");
            LOG.warn("校园目录装载失败，使用打包目录，保留原文件。");
        }
    }

    CampusCatalog current() { return active.catalog; }

    ObjectNode editorSnapshot() {
        Published view = active;
        ObjectNode result = JSON.createObjectNode().put("revision", view.catalog.revision()).put("source", view.source);
        result.set("catalog", view.catalog.snapshot());
        return result;
    }

    /**
     * REQ-067. Validate and publish a complete catalog edited from expectedRevision.
     * Stale editors receive a conflict. Invalid content or write errors leave active unchanged.
     */
    synchronized ObjectNode replace(String expectedRevision, JsonNode document) throws IOException {
        CampusCatalog next = candidate(document);
        if (!active.catalog.revision().equals(expectedRevision)) {
            throw new StaleRevision();
        }
        if (next.revision().equals(active.catalog.revision()) && "saved".equals(active.source)) {
            return editorSnapshot();
        }
        byte[] bytes = next.snapshot().toString().getBytes(StandardCharsets.UTF_8);
        if (bytes.length > MAX_BYTES) throw new IllegalArgumentException("目录最大为 2 MiB。");
        requireSeparateFile();
        Path directory = file.getParent();
        Files.createDirectories(directory);
        Path temporary = Files.createTempFile(directory, ".campus-catalog-", ".tmp");
        try {
            Files.write(temporary, bytes);
            Files.move(temporary, file, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
        } catch (IOException failure) {
            try {
                Files.deleteIfExists(temporary);
            } catch (IOException cleanup) {
                failure.addSuppressed(cleanup);
            }
            throw failure;
        }
        active = new Published(next, "saved");
        return editorSnapshot();
    }

    private void requireSeparateFile() throws IOException {
        if (file.equals(scenicFile) || Files.exists(file) && Files.exists(scenicFile) && Files.isSameFile(file, scenicFile)) {
            throw new IOException("Campus and scenic data must have separate files");
        }
    }

    private static CampusCatalog candidate(JsonNode document) {
        if (document != null && document.isArray()) throw new LegacyScenicData();
        if (!(document instanceof ObjectNode)) throw new IllegalArgumentException("校园目录必须为 JSON 对象。");
        return new CampusCatalog((ObjectNode) document);
    }

    static JsonNode read(InputStream input) throws IOException {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        byte[] buffer = new byte[8192];
        for (int count; (count = input.read(buffer)) != -1; ) {
            if (bytes.size() + count > MAX_BYTES) throw new IllegalArgumentException("目录最大为 2 MiB。");
            bytes.write(buffer, 0, count);
        }
        return JSON.readTree(bytes.toByteArray());
    }

    static final class StaleRevision extends IllegalArgumentException { }

    static final class LegacyScenicData extends IllegalArgumentException { }

    private static final class Published {
        final CampusCatalog catalog;
        final String source;

        Published(CampusCatalog catalog, String source) {
            this.catalog = catalog;
            this.source = source;
        }
    }
}
