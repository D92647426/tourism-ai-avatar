package com.guide.campus;

import com.fasterxml.jackson.databind.node.ObjectNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.CacheControl;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;
import javax.servlet.http.HttpSession;
import java.util.function.Supplier;

/** REQ-055: same-origin campus API. Existing SecurityConfig protects every POST with CSRF. */
@RestController
@RequestMapping("/api/campus")
public class CampusAssistantController {
    private final Supplier<CampusCatalog> catalogs;
    private final CampusAssistantService service;

    @Autowired
    public CampusAssistantController(CampusCatalogStore store, CampusAssistantService service) {
        this(store::current, service);
    }

    public CampusAssistantController(CampusCatalog catalog, CampusAssistantService service) {
        this(() -> catalog, service);
    }

    private CampusAssistantController(Supplier<CampusCatalog> catalogs, CampusAssistantService service) {
        this.catalogs = catalogs;
        this.service = service;
    }

    @GetMapping("/catalog")
    public ResponseEntity<ObjectNode> catalog() {
        CampusCatalog current = catalogs.get();
        return ResponseEntity.ok().cacheControl(CacheControl.noStore())
                .header("X-Campus-Catalog-Revision", current.revision()).body(current.snapshot());
    }

    @GetMapping("/context")
    public ObjectNode context(HttpSession session) { return service.current(session); }

    @PostMapping("/chat")
    public ObjectNode chat(@RequestBody ObjectNode request, HttpSession session) { return service.chat(session, request); }

    @PostMapping("/new")
    public ObjectNode start(HttpSession session) { return service.start(session); }

    @PostMapping("/cancel")
    public ObjectNode cancel(@RequestBody ObjectNode request, HttpSession session) { return service.cancel(session, request); }

    @ExceptionHandler(ResponseStatusException.class)
    public ResponseEntity<ObjectNode> invalid(ResponseStatusException error) {
        ObjectNode body = new ObjectMapper().createObjectNode();
        body.put("code", error.getReason());
        body.put("message", "CATALOG_CHANGED".equals(error.getReason()) ? "校园资料已更新，请刷新后继续。"
                : error.getStatus().value() == 409 ? "本轮已取消、会话已变化或请求仍在处理中，请同步当前对话状态。" : "请求字段无效，请检查输入。");
        return ResponseEntity.status(error.getStatus()).body(body);
    }
}
