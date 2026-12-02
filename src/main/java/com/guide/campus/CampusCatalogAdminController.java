package com.guide.campus;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.JsonNodeFactory;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import javax.servlet.http.HttpServletRequest;
import java.io.IOException;

/** REQ-067. ADMIN and write CSRF are enforced by SecurityConfig. See docs/api_reference.md. */
@RestController
@RequestMapping("/api/admin/campus/catalog")
public final class CampusCatalogAdminController {
    private final CampusCatalogStore store;

    public CampusCatalogAdminController(CampusCatalogStore store) { this.store = store; }

    @GetMapping
    public ObjectNode catalog() { return store.editorSnapshot(); }

    /** Read and validate one bounded JSON submission before touching the active directory. */
    @PutMapping(consumes = "application/json")
    public ResponseEntity<ObjectNode> replace(HttpServletRequest request) {
        try {
            JsonNode body = CampusCatalogStore.read(request.getInputStream());
            if (body == null || !body.isObject() || !body.path("revision").isTextual()) {
                return error(HttpStatus.BAD_REQUEST, "INVALID_CAMPUS_CATALOG", "请先加载校园目录再发布。");
            }
            return ResponseEntity.ok(store.replace(body.path("revision").asText(), body.path("catalog")));
        } catch (CampusCatalogStore.LegacyScenicData legacy) {
            return error(HttpStatus.BAD_REQUEST, "LEGACY_SCENIC_CATALOG", "检测到旧景区资料数组，请从景区入口维护。");
        } catch (CampusCatalogStore.StaleRevision conflict) {
            return error(HttpStatus.CONFLICT, "CAMPUS_CATALOG_CONFLICT", "已有更新发布。请导出草稿，再加载当前目录。");
        } catch (JsonProcessingException invalid) {
            return error(HttpStatus.BAD_REQUEST, "INVALID_CAMPUS_CATALOG", "请检查 JSON 格式。");
        } catch (IllegalArgumentException invalid) {
            return error(HttpStatus.BAD_REQUEST, "INVALID_CAMPUS_CATALOG", invalid.getMessage());
        } catch (IOException failure) {
            return error(HttpStatus.INTERNAL_SERVER_ERROR, "CAMPUS_CATALOG_SAVE_FAILED", "目录写入失败。请检查服务目录的写入权限后重试。");
        }
    }

    private ResponseEntity<ObjectNode> error(HttpStatus status, String code, String message) {
        return ResponseEntity.status(status).body(JsonNodeFactory.instance.objectNode()
                .put("code", code).put("message", message));
    }
}
