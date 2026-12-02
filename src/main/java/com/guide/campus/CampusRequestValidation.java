package com.guide.campus;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;
import java.util.Arrays;

/** REQ-055/056: finite client context boundary. Client location is declared, never proof of arrival. */
final class CampusRequestValidation {
    private final CampusCatalog catalog;
    private final ObjectMapper mapper = new ObjectMapper();
    CampusRequestValidation(CampusCatalog catalog) { this.catalog = catalog; }

    static String identifier(ObjectNode input, String field) {
        if (input == null || !input.path(field).isTextual()
                || !input.path(field).asText().matches("[A-Za-z0-9_-]{1,100}")) throw invalid(field);
        return input.path(field).asText();
    }

    /** Reject requests made from an older published catalog before checking its place references. */
    void requireCurrentCatalog(ObjectNode input) {
        if (input == null || !input.has("catalogRevision")) return;
        JsonNode revision = input.path("catalogRevision");
        if (!revision.isTextual() || !revision.asText().matches("[A-Za-z0-9_-]{43}")) throw invalid("catalogRevision");
        if (!catalog.revision().equals(revision.asText())) throw CampusAssistantService.conflict("CATALOG_CHANGED");
    }

    ObjectNode chat(ObjectNode input) {
        if (input == null || input.toString().length() > 16000) throw invalid("request");
        ObjectNode safe = mapper.createObjectNode();
        safe.put("requestId", identifier(input, "requestId"));
        safe.put("conversationId", identifier(input, "conversationId"));
        if (input.has("catalogRevision")) safe.set("catalogRevision", input.path("catalogRevision"));
        JsonNode revision = input.path("contextRevision");
        if (!revision.isIntegralNumber() || !revision.canConvertToLong() || revision.asLong() < 0) throw invalid("contextRevision");
        safe.set("contextRevision", revision);
        JsonNode message = input.path("message");
        if (!message.isTextual() || message.asText().trim().isEmpty() || message.asText().length() > 2000) throw invalid("message");
        safe.put("message", message.asText().trim());
        for (String field : Arrays.asList("campusId", "placeId", "audience", "origin")) {
            if (!input.hasNonNull(field)) continue;
            if (!input.path(field).isTextual()) throw invalid(field);
            safe.set(field, input.path(field));
        }
        if (safe.has("audience") && !Arrays.asList("student", "staff", "visitor", "alumni").contains(safe.path("audience").asText())) throw invalid("audience");
        if (safe.has("origin") && !Arrays.asList("user", "choice", "proactive_accept").contains(safe.path("origin").asText())) throw invalid("origin");
        if (input.hasNonNull("context")) {
            if (!input.path("context").isObject() || input.path("context").toString().length() > 4000) throw invalid("context");
            safe.set("context", boundedContext((ObjectNode) input.path("context")));
        }
        return safe;
    }

    /** Validate current IDs for new requests after the idempotent replay check. */
    void requireKnownReferences(ObjectNode input) {
        if (input.has("campusId") && catalog.campus(input.path("campusId").asText()) == null) throw invalid("campusId");
        if (input.has("placeId")) {
            ObjectNode place = catalog.place(input.path("placeId").asText());
            if (place == null) throw invalid("placeId");
            if (input.has("campusId") && !place.path("campusId").equals(input.path("campusId"))) throw invalid("placeId/campusId");
        }
        JsonNode positionPlace = input.path("context").path("position").path("placeId");
        if (positionPlace.isTextual() && catalog.place(positionPlace.asText()) == null) throw invalid("position.placeId");
    }

    /** REQ-067. Drop retired IDs on copies of an existing session's context. */
    void refreshReferences(ObjectNode context) {
        JsonNode campusId = context.path("campusId");
        if (context.hasNonNull("campusId") && catalog.campus(campusId.asText()) == null) {
            context.putNull("campusId").putNull("placeId");
            context.remove(Arrays.asList("taskId", "routePending", "intent"));
        }
        if (context.hasNonNull("placeId") && !belongsToCampus(context.path("placeId"), context.path("campusId"))) {
            context.putNull("placeId");
            context.remove("routePending");
        }
        if (context.hasNonNull("taskId") && catalog.task(context.path("taskId").asText()) == null) {
            context.remove("taskId");
        }
        JsonNode position = context.path("position");
        if (position.hasNonNull("placeId") && catalog.place(position.path("placeId").asText()) == null) {
            ((ObjectNode) position).remove("placeId");
            if (!hasRouteOrigin(position)) context.putNull("position");
        }
    }

    private boolean belongsToCampus(JsonNode placeId, JsonNode campusId) {
        ObjectNode place = catalog.place(placeId.asText());
        return place != null && (!campusId.isTextual() || campusId.equals(place.path("campusId")));
    }

    void mergeContext(ObjectNode request, ObjectNode context) {
        if (request.hasNonNull("campusId") && !request.path("campusId").equals(context.path("campusId"))) {
            context.putNull("placeId");
            context.remove("routePending");
        }
        for (String field : Arrays.asList("campusId", "placeId", "audience")) {
            if (request.hasNonNull(field)) context.set(field, request.path(field));
        }
        if (context.hasNonNull("placeId") && context.hasNonNull("campusId")
                && !catalog.place(context.path("placeId").asText()).path("campusId").equals(context.path("campusId"))) {
            throw invalid("placeId/campusId");
        }
        JsonNode supplied = request.path("context");
        // Leaving a demo is an environment boundary. An absent/denied new GPS fix must not
        // inherit the old demo point; fresh fields below are merged only after this reset.
        if (context.path("simulated").asBoolean() && supplied.has("simulated") && !supplied.path("simulated").asBoolean()) {
            context.remove(Arrays.asList("position", "hour", "weather", "time"));
        }
        for (String field : Arrays.asList("position", "simulated", "hour", "weather", "time")) {
            if (supplied.has(field)) context.set(field, supplied.path(field).deepCopy());
        }
    }

    private ObjectNode boundedContext(ObjectNode input) {
        ObjectNode safe = mapper.createObjectNode();
        if (input.has("simulated")) {
            if (!input.path("simulated").isBoolean()) throw invalid("simulated");
            safe.set("simulated", input.path("simulated"));
        }
        if (input.has("hour")) {
            if (!input.path("hour").isIntegralNumber() || input.path("hour").asInt() < 0 || input.path("hour").asInt() > 23) throw invalid("hour");
            safe.set("hour", input.path("hour"));
        }
        if (input.has("time")) {
            if (!input.path("time").isTextual() || input.path("time").asText().length() > 40) throw invalid("time");
            safe.set("time", input.path("time"));
        }
        if (input.has("position")) {
            if (input.path("position").isNull()) safe.putNull("position");
            else safe.set("position", position(input.path("position"), safe.path("simulated").asBoolean()));
        }
        if (safe.path("simulated").asBoolean() && input.path("weather").isObject()) {
            ObjectNode weather = mapper.createObjectNode().put("status", "simulated").put("label", "模拟天气");
            if (input.path("weather").path("temperatureC").isNumber()) weather.set("temperatureC", input.path("weather").path("temperatureC"));
            if (input.path("weather").path("weatherCode").isIntegralNumber()) weather.set("weatherCode", input.path("weather").path("weatherCode"));
            safe.set("weather", weather);
        }
        return safe;
    }

    private ObjectNode position(JsonNode value, boolean simulated) {
        if (!value.isObject()) throw invalid("position");
        String source = value.path("source").asText();
        if (!Arrays.asList("gps", "geolocation", "confirmed", "simulated", "demo").contains(source)) throw invalid("position.source");
        if (("simulated".equals(source) || "demo".equals(source)) && !simulated) throw invalid("position.source");
        JsonNode timestamp = value.path("timestamp");
        if (!timestamp.isIntegralNumber() || !timestamp.canConvertToLong() || timestamp.asLong() <= 0) throw invalid("position.timestamp");
        ObjectNode result = mapper.createObjectNode().put("source", source);
        result.set("timestamp", timestamp);
        if (value.hasNonNull("placeId")) {
            if (!value.path("placeId").isTextual()) throw invalid("position.placeId");
            result.set("placeId", value.path("placeId"));
        }
        if (value.hasNonNull("latitude") || value.hasNonNull("longitude")) {
            for (String axis : Arrays.asList("latitude", "longitude")) {
                JsonNode number = value.path(axis);
                if (!number.isNumber() || !Double.isFinite(number.asDouble())
                        || Math.abs(number.asDouble()) > (axis.equals("latitude") ? 90 : 180)) throw invalid("position." + axis);
                result.set(axis, number);
            }
            if (!value.path("accuracy").isNumber() || !Double.isFinite(value.path("accuracy").asDouble())
                    || value.path("accuracy").asDouble() < 0) throw invalid("position.accuracy");
            result.set("accuracy", value.path("accuracy"));
        }
        if (!result.has("placeId") && !result.has("latitude")) throw invalid("position");
        return result;
    }

    /**
     * REQ-061: an already bounded position can preview from a catalog place or a WGS84 point.
     * Place IDs are catalog-checked by position(); coordinates are also checked here independently.
     * See docs/api_reference.md for the address-preview contract.
     */
    static boolean hasRouteOrigin(JsonNode position) {
        if (position == null || !position.isObject()) return false;
        if (position.path("placeId").isTextual() && !position.path("placeId").asText().trim().isEmpty()) return true;
        JsonNode latitude = position.path("latitude"), longitude = position.path("longitude");
        return latitude.isNumber() && longitude.isNumber()
                && Double.isFinite(latitude.asDouble()) && Math.abs(latitude.asDouble()) <= 90
                && Double.isFinite(longitude.asDouble()) && Math.abs(longitude.asDouble()) <= 180;
    }

    static ResponseStatusException invalid(String field) {
        return new ResponseStatusException(HttpStatus.BAD_REQUEST, "INVALID_" + field);
    }
}
