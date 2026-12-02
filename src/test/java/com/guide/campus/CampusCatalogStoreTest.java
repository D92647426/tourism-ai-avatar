package com.guide.campus;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.guide.service.AiCompletionClient;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.mock.web.MockHttpSession;
import org.springframework.web.server.ResponseStatusException;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;

import static org.junit.jupiter.api.Assertions.*;

class CampusCatalogStoreTest {
    @TempDir Path directory;
    private final ObjectMapper mapper = new ObjectMapper();

    @Test void editedDirectoryAndUnknownFieldsSurviveRestart() throws Exception {
        Path file = directory.resolve("campus.json"), scenic = directory.resolve("knowledge.json");
        byte[] oldScenic = "[]".getBytes(StandardCharsets.UTF_8);
        Files.write(scenic, oldScenic);
        CampusCatalogStore store = new CampusCatalogStore(file, scenic);
        CampusCatalog original = store.current();
        ObjectNode edited = original.snapshot();
        edited.putObject("teamNotes").putArray("draftFields").add("开放时段");
        ((ObjectNode) edited.path("places").get(0)).put("teamOwner", "组员维护");

        ObjectNode published = store.replace(original.revision(), edited);
        assertEquals("saved", published.path("source").asText());
        assertNotEquals(original.revision(), store.current().revision());
        assertFalse(original.snapshot().has("teamNotes"));
        edited.remove("teamNotes");
        assertTrue(store.current().snapshot().has("teamNotes"));
        CampusCatalogStore restarted = new CampusCatalogStore(file, scenic);
        assertEquals(published, restarted.editorSnapshot());
        assertArrayEquals(oldScenic, Files.readAllBytes(scenic));
    }

    @Test void staleAndInvalidEditsPreserveThePublishedDirectory() throws Exception {
        Path file = directory.resolve("campus.json");
        CampusCatalogStore store = new CampusCatalogStore(file, directory.resolve("knowledge.json"));
        String first = store.current().revision();
        ObjectNode modified = store.current().snapshot().put("extension", "记录");
        store.replace(first, modified);
        String published = store.current().revision();
        byte[] bytes = Files.readAllBytes(file);

        assertThrows(CampusCatalogStore.StaleRevision.class, () -> store.replace(first, modified.deepCopy().put("extension", "过期版本")));
        assertThrows(CampusCatalogStore.LegacyScenicData.class, () -> store.replace(published, mapper.createArrayNode()));
        ((ObjectNode) modified.path("places").get(0)).put("campusId", "absent-campus");
        assertThrows(IllegalArgumentException.class, () -> store.replace(published, modified));
        assertEquals(published, store.current().revision());
        assertArrayEquals(bytes, Files.readAllBytes(file));
    }

    @Test void corruptDiskCopyKeepsTheOriginalBytesAndUsesThePackagedDirectory() throws Exception {
        Path file = directory.resolve("campus.json");
        byte[] invalid = (new CampusCatalog().snapshot().toString() + "{}").getBytes(StandardCharsets.UTF_8);
        Files.write(file, invalid);
        CampusCatalogStore store = new CampusCatalogStore(file, directory.resolve("knowledge.json"));
        assertEquals("fallback", store.editorSnapshot().path("source").asText());
        assertEquals(new CampusCatalog().snapshot(), store.current().snapshot());
        assertArrayEquals(invalid, Files.readAllBytes(file));
    }

    @Test void diskFailuresAndSharedLegacyFileCannotPublish() throws Exception {
        Path blocked = directory.resolve("blocked");
        Files.write(blocked, "[]".getBytes(StandardCharsets.UTF_8));
        CampusCatalogStore unavailable = new CampusCatalogStore(blocked.resolve("campus.json"), blocked);
        ObjectNode before = unavailable.editorSnapshot();
        JsonNode candidate = before.path("catalog");
        assertThrows(IOException.class, () -> unavailable.replace(before.path("revision").asText(), candidate));
        assertEquals(before, unavailable.editorSnapshot());

        CampusCatalogStore shared = new CampusCatalogStore(blocked, blocked);
        assertThrows(IOException.class, () -> shared.replace(shared.current().revision(), candidate));
        assertEquals("[]", new String(Files.readAllBytes(blocked), StandardCharsets.UTF_8));
    }

    @Test void retiredDestinationsAreDroppedWithoutBreakingAnExistingReplay() throws Exception {
        CampusCatalogStore store = new CampusCatalogStore(directory.resolve("campus.json"), directory.resolve("knowledge.json"));
        ObjectNode edited = store.current().snapshot();
        ArrayNode places = edited.withArray("places");
        ObjectNode extra = ((ObjectNode) places.get(0)).deepCopy();
        extra.put("id", "test-retired-lab").put("name", "临时验收楼").put("category", "teaching");
        extra.putArray("aliases");
        extra.putArray("assetIds");
        places.add(extra);
        store.replace(store.current().revision(), edited);

        CampusAssistantService service = new CampusAssistantService(store,
                new AiCompletionClient("", "http://127.0.0.1", "test"), new CampusWeatherService());
        MockHttpSession session = new MockHttpSession();
        ObjectNode request = service.current(session).put("requestId", "before-retirement").put("message", "平乐园临时验收楼在哪");
        ObjectNode turn = service.chat(session, request);
        assertEquals("test-retired-lab", turn.path("context").path("placeId").asText());

        places.remove(places.size() - 1);
        store.replace(store.current().revision(), edited);
        assertEquals(turn, service.chat(session, request));
        ObjectNode current = service.current(session);
        assertTrue(current.path("placeId").isNull());
        assertEquals("pingleyuan", current.path("campusId").asText());
        ObjectNode stale = current.deepCopy().put("catalogRevision", request.path("catalogRevision").asText())
                .put("requestId", "after-retirement").put("message", "带我过去");
        assertEquals("CATALOG_CHANGED", assertThrows(ResponseStatusException.class, () -> service.chat(session, stale)).getReason());
    }

    @Test void unsupportedAudienceMalformedMapAndMissingMediaDoNotReplaceThePublishedFile() throws Exception {
        Path file = directory.resolve("campus.json");
        CampusCatalogStore store = new CampusCatalogStore(file, directory.resolve("scenic.json"));
        ObjectNode original = store.current().snapshot();
        String revision = store.current().revision();
        store.replace(revision, original);
        byte[] published = Files.readAllBytes(file);

        ObjectNode invalidAudience = original.deepCopy();
        ((ObjectNode) invalidAudience.path("tasks").get(0).path("variants").get(0)).putArray("audiences").add("学生");
        ObjectNode invalidBounds = original.deepCopy();
        ((ObjectNode) invalidBounds.path("campuses").get(0).path("mapPreview")).putArray("bbox").add(116);
        ObjectNode invalidPoint = original.deepCopy();
        ((ObjectNode) invalidPoint.path("places").get(0)).put("coordinateStatus", "verified").putObject("coordinates");
        ObjectNode missingAsset = original.deepCopy();
        ((ObjectNode) missingAsset.path("assets").get(0)).put("path", "/media/campus/missing-test-asset.jpg");
        ObjectNode invalidKind = original.deepCopy();
        ((ObjectNode) invalidKind.path("assets").get(0)).put("kind", "other-kind");
        for (ObjectNode invalid : java.util.Arrays.asList(invalidAudience, invalidBounds, invalidPoint, missingAsset, invalidKind)) {
            assertThrows(IllegalArgumentException.class, () -> store.replace(revision, invalid));
            assertEquals(revision, store.current().revision());
            assertArrayEquals(published, Files.readAllBytes(file));
        }
    }
}
