package com.guide.campus;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/** REQ-054/055: deterministic catalog-backed answers, including offline campus disambiguation. */
final class CampusLocalAnswers {
    private static final String CURRENT_DECLARATION = "(?s)(?:^|.*[，,。！？!?\\n])\\s*我";
    private static final String OUTSIDE_PLACE = "\\s*的?\\s*(?:外|门口|门外|附近|周边|旁边)";
    private final CampusCatalog catalog;
    private final ObjectMapper mapper = new ObjectMapper();
    CampusLocalAnswers(CampusCatalog catalog) { this.catalog = catalog; }

    ObjectNode answer(ObjectNode request, ObjectNode context) {
        String message = request.path("message").asText();
        for (JsonNode campus : catalog.snapshot().path("campuses")) {
            for (String name : searchTerms(campus)) {
                if (message.contains(name)) {
                    if (!campus.path("id").equals(context.path("campusId"))) context.putNull("placeId");
                    context.put("campusId", campus.path("id").asText());
                }
            }
        }
        if (context.hasNonNull("campusId") && context.has("pendingMessage")) {
            message = context.path("pendingMessage").asText() + "；" + message;
            context.remove("pendingMessage");
        }
        String taskId = matchedTask(message);
        if (!taskId.isEmpty()) {
            if (!taskId.equals(context.path("taskId").asText())) context.putNull("placeId");
            context.put("taskId", taskId);
        }
        if (message.contains("访客") || message.contains("校外")) context.put("audience", "visitor");
        else if (message.contains("校友")) context.put("audience", "alumni");
        else if (message.contains("我是老师") || message.contains("教职工")) context.put("audience", "staff");
        else if (message.contains("我是学生")) context.put("audience", "student");
        ObjectNode turn = base();
        if (context.path("campusId").asText("").isEmpty()) {
            context.put("pendingMessage", message);
            reply(turn, "你在哪个校区？确认校区后，我会继续帮你办理刚才的事项。");
            ArrayNode choices = (ArrayNode) turn.path("choices");
            for (JsonNode campus : catalog.snapshot().path("campuses")) {
                choice(choices, campus.path("name").asText(), "我在" + campus.path("name").asText(), choices.size() < 4 ? "ask" : "followup");
            }
            choice(choices, "自定义", "", "custom");
            return turn;
        }
        ObjectNode mentioned = mentionedPlace(message, context.path("campusId").asText());
        boolean arrival = confirmedArrival(request.path("message").asText(), mentioned);
        boolean departure = confirmedDeparture(request.path("message").asText(), mentioned, context);
        if (departure) context.putNull("position");
        if (arrival && mentioned != null) {
            context.putObject("position").put("placeId", mentioned.path("id").asText())
                    .put("timestamp", System.currentTimeMillis()).put("source", "confirmed");
        }
        if ((!taskId.isEmpty() || mentioned != null) && !arrival && !departure) context.remove("routePending");
        if (message.contains("实景") || message.contains("照片") || message.contains("外观")) {
            ObjectNode currentPlace = catalog.place(context.path("placeId").asText());
            ObjectNode requestedPlace = mentioned == null ? currentPlace : mentioned;
            ObjectNode preview = photoPlace(requestedPlace);
            ObjectNode currentPhoto = photoPlace(currentPlace);
            if (preview != null) {
                if (currentPlace == null || (!requestedPlace.path("id").equals(currentPlace.path("id"))
                        && !requestedPlace.path("id").equals(currentPhoto.path("id")))) {
                    context.remove("taskId");
                    context.put("placeId", requestedPlace.path("id").asText());
                }
                ((ObjectNode) turn.path("sceneAction")).put("type", "SHOW_PLACE").put("title", "地点预览");
                ((ArrayNode) turn.path("sceneAction").path("placeIds")).add(preview.path("id").asText());
                reply(turn, preview.path("assetIds").isEmpty() ? "这个地点尚无核验实景照片，可以先查看地点资料。"
                        : "这里展示" + preview.path("name").asText() + "的外观实景，仅作地点预览，室内分区与入口仍需核实。");
                reference(turn, preview.path("name").asText(), preview.path("sourceUrl").asText());
                finishChoices(turn);
                return turn;
            }
        }
        if (message.contains("健身房")) {
            context.remove("taskId");
            context.putNull("placeId");
            context.remove("routePending");
            reply(turn, "健身房具体位置和入口待核验，可查看学校体育设施介绍并咨询。");
            finishChoices(turn);
            return turn;
        }
        boolean specificDiningPlace = mentioned != null && "dining".equals(mentioned.path("category").asText());
        boolean asksForDiningRecommendation = message.matches(".*(吃什么|吃点什么|吃啥|推荐|有哪些|有什么).*");
        if ((!specificDiningPlace || asksForDiningRecommendation)
                && message.matches(".*(吃什么|吃饭|午饭|晚饭|早饭|食堂|餐饮).*")) {
            return dining(context, turn);
        }
        if (message.contains("带我过去") || message.contains("怎么走") || message.contains("导航")) {
            if (!taskId.isEmpty()) serviceTask(context, base());
            else if (mentioned != null && !arrival && !departure) {
                context.put("placeId", mentioned.path("id").asText());
                context.remove("taskId");
            }
            context.put("routePending", true);
        }
        if (context.path("routePending").asBoolean()) {
            String target = context.path("placeId").asText("");
            ObjectNode destination = catalog.place(target);
            if (destination != null) {
                JsonNode position = context.path("position");
                if (!CampusRequestValidation.hasRouteOrigin(position)) {
                    reply(turn, "目的地仍是" + destination.path("name").asText() + "。请告诉我当前起点，可以说“我在四教”。");
                } else {
                    String origin;
                    if (position.hasNonNull("placeId")) origin = catalog.place(position.path("placeId").asText()).path("name").asText();
                    else origin = String.format(Locale.ROOT, "%s（WGS84 %.6f, %.6f）",
                            context.path("simulated").asBoolean() ? "虚拟位置" : "当前位置",
                            position.path("latitude").asDouble(), position.path("longitude").asDouble());
                    reply(turn, "从" + origin
                            + "前往" + destination.path("name").asText() + "。目的地地址为" + destination.path("address").asText()
                            + "。当前预览包含地点和地址，入口坐标与步行路线待核验。");
                    ((ObjectNode) turn.path("sceneAction")).put("type", "SHOW_ROUTE");
                    ((ArrayNode) turn.path("sceneAction").path("placeIds")).add(target);
                    context.remove("routePending");
                }
                finishChoices(turn);
                return turn;
            }
        }
        if (mentioned != null && !arrival && !departure && taskId.isEmpty()) {
            context.put("placeId", mentioned.path("id").asText());
            context.remove("taskId");
            reply(turn, mentioned.path("summary").asText() + " " + mentioned.path("address").asText());
            ((ObjectNode) turn.path("sceneAction")).put("type", "SHOW_PLACE");
            ((ArrayNode) turn.path("sceneAction").path("placeIds")).add(mentioned.path("id").asText());
            reference(turn, mentioned.path("name").asText(), mentioned.path("sourceUrl").asText());
            if ("library".equals(mentioned.path("category").asText())) {
                reply(turn, turn.path("reply").asText() + " 你想安静学习、小组研讨、找书借还，还是用公共电脑查资料？");
                libraryChoices((ArrayNode) turn.path("choices"));
            }
            finishChoices(turn);
            return turn;
        }
        return serviceTask(context, turn);
    }

    /** REQ-055: commit only the validated final resource intent. Utility scenes preserve ongoing business. */
    void reconcile(ObjectNode turn, ObjectNode context, JsonNode localAction) {
        JsonNode action = turn.path("sceneAction");
        String type = action.path("type").asText();
        if ("KEEP_SCENE".equals(type) || "RETURN_STAGE".equals(type) || "SHOW_WEATHER".equals(type)) return;
        JsonNode places = action.path("placeIds");
        if ("SHOW_MAP".equals(type) && places.isEmpty()) return;
        boolean sameResource = places.equals(localAction.path("placeIds"))
                && action.path("taskId").equals(localAction.path("taskId"));
        boolean sameTarget = places.size() == 1 && places.path(0).asText().equals(context.path("placeId").asText());
        ObjectNode currentPhoto = photoPlace(catalog.place(context.path("placeId").asText()));
        boolean sameBusinessPhoto = "SHOW_PLACE".equals(type) && places.size() == 1 && currentPhoto != null
                && places.path(0).equals(currentPhoto.path("id"));
        if (action.hasNonNull("taskId")) context.put("taskId", action.path("taskId").asText());
        else if ("SHOW_DINING".equals(type) || (!sameBusinessPhoto && !sameTarget)) context.remove("taskId");
        if (action.hasNonNull("taskId") || !sameBusinessPhoto) {
            if (places.size() == 1) context.put("placeId", places.path(0).asText());
            else context.putNull("placeId");
        }
        if ("SHOW_DINING".equals(type)) context.put("intent", "dining");
        else context.remove("intent");
        if (!sameResource) context.remove("routePending");
        if (!"deepseek".equals(turn.path("mode").asText()) || sameResource) return;
        ObjectNode choicesTurn = base();
        if ("SHOW_DINING".equals(type)) {
            for (JsonNode id : places) {
                ObjectNode place = catalog.place(id.asText());
                ArrayNode choices = (ArrayNode) choicesTurn.path("choices");
                if (choices.size() < 4) choice(choices, place.path("name").asText(), "看看" + place.path("name").asText(), "ask");
            }
        } else {
            if (action.hasNonNull("taskId")) {
                ObjectNode choiceContext = context.deepCopy();
                serviceTask(choiceContext, choicesTurn);
                turn.set("choices", choicesTurn.path("choices"));
                return;
            }
            if (places.size() == 1 && "library".equals(catalog.place(places.path(0).asText()).path("category").asText())) {
                libraryChoices((ArrayNode) choicesTurn.path("choices"));
            }
        }
        finishChoices(choicesTurn);
        turn.set("choices", choicesTurn.path("choices"));
    }

    private void libraryChoices(ArrayNode choices) {
        choice(choices, "安静学习", "想在图书馆安静学习", "ask");
        choice(choices, "小组研讨", "想预约小组研讨", "ask");
        choice(choices, "找书借还", "想找书借还", "ask");
        choice(choices, "公共电脑", "想用公共电脑查资料", "ask");
    }

    /** REQ-055: use the existing verified library exterior for its areas without their own photos. */
    private ObjectNode photoPlace(ObjectNode place) {
        if (place != null && "library-area".equals(place.path("category").asText())
                && place.path("assetIds").isEmpty() && place.path("id").asText().startsWith("pingleyuan-library-")) {
            return catalog.place("pingleyuan-library");
        }
        return place;
    }

    private ObjectNode serviceTask(ObjectNode context, ObjectNode turn) {
        JsonNode task = catalog.task(context.path("taskId").asText());
        if (task != null) {
            reply(turn, "该事项在当前校区或人群下的具体办理规则尚未核实，请先向对应服务部门确认。");
            context.putNull("placeId");
            for (JsonNode variant : task.path("variants")) {
                if (!variant.path("campusId").equals(context.path("campusId"))) continue;
                boolean eligible = false;
                for (JsonNode audience : variant.path("audiences")) {
                    if (audience.asText().equals(context.path("audience").asText("student"))) eligible = true;
                }
                if (!eligible) continue;
                StringBuilder text = new StringBuilder();
                for (JsonNode step : variant.path("steps")) text.append(step.asText()).append("\n");
                reply(turn, text.toString().trim());
                ObjectNode action = (ObjectNode) turn.path("sceneAction");
                action.put("type", "SHOW_SERVICE_TASK").put("taskId", task.path("id").asText());
                String placeId = variant.path("placeId").asText("");
                if (!placeId.isEmpty()) {
                    context.put("placeId", placeId);
                    ((ArrayNode) action.path("placeIds")).add(placeId);
                }
                reference(turn, task.path("name").asText(), variant.path("sourceUrl").asText());
                for (JsonNode source : variant.path("sourceRefs")) {
                    reference(turn, source.path("title").asText(), source.path("url").asText());
                }
                if ("sports-sign-in".equals(task.path("id").asText())) {
                    ArrayNode choices = (ArrayNode) turn.path("choices");
                    choice(choices, "体测", "我想确认体测事项", "ask");
                    choice(choices, "课程考勤", "我想确认体育课签到", "ask");
                    choice(choices, "校园跑", "我想确认校园跑", "ask");
                }
                break;
            }
        }
        finishChoices(turn);
        return turn;
    }

    private ObjectNode dining(ObjectNode context, ObjectNode turn) {
        context.remove("taskId");
        context.putNull("placeId");
        context.put("intent", "dining");
        ObjectNode action = (ObjectNode) turn.path("sceneAction");
        action.put("type", "SHOW_DINING").put("title", "校内餐饮目录");
        ArrayNode choices = (ArrayNode) turn.path("choices");
        StringBuilder names = new StringBuilder();
        for (ObjectNode place : catalog.searchPlaces("", context.path("campusId").asText())) {
            if (!"dining".equals(place.path("category").asText())) continue;
            ((ArrayNode) action.path("placeIds")).add(place.path("id").asText());
            if (names.length() > 0) names.append("、");
            names.append(place.path("name").asText());
            reference(turn, place.path("name").asText(), place.path("sourceUrl").asText());
            if (choices.size() < 4) choice(choices, place.path("name").asText(), "看看" + place.path("name").asText(), "ask");
        }
        reply(turn, names.length() == 0 ? "这个校区的餐饮地点尚未核实，可以先查看校区资料。"
                : "可以先看看" + names + "。营业时段、价格和当前供应待核实。评分资料待补充。");
        finishChoices(turn);
        return turn;
    }

    /** REQ-057: explicit current-place statements establish physical evidence without inventing coordinates. */
    private boolean confirmedArrival(String message, ObjectNode place) {
        if (place == null || hypothetical(message)) return false;
        for (String term : searchTerms(place)) {
            String name = java.util.regex.Pattern.quote(term);
            if (message.matches(CURRENT_DECLARATION + "(?:已经|现在)?(?:在|到了|到达|进入|进了)\\s*" + name
                    + "(?!" + OUTSIDE_PLACE + ").*")) return true;
        }
        return false;
    }

    /** REQ-057: outside/departure clears physical evidence only, preserving the topic and route destination. */
    private boolean confirmedDeparture(String message, ObjectNode place, ObjectNode context) {
        if (hypothetical(message)) return false;
        if (place != null) {
            for (String term : searchTerms(place)) {
                String name = java.util.regex.Pattern.quote(term);
                if (message.matches(CURRENT_DECLARATION + "(?:已经|现在)?(?:在|到了|到达)\\s*" + name + OUTSIDE_PLACE + ".*")
                        || message.matches(CURRENT_DECLARATION + "(?:已经|现在)?(?:离开|走出|出了|不在)\\s*" + name + ".*")
                        || message.matches(CURRENT_DECLARATION + "(?:已经|现在)?从\\s*" + name + "(?:里|内)?(?:出来|离开).*")) return true;
            }
        }
        ObjectNode previous = catalog.place(context.path("position").path("placeId").asText());
        return previous != null && ("library".equals(previous.path("category").asText())
                || "library-area".equals(previous.path("category").asText()))
                && message.matches(CURRENT_DECLARATION + "(?:已经|现在)?(?:出馆|离馆)(?:了|啦)?[。！!\\s]*");
    }

    private boolean hypothetical(String message) {
        return message.matches("(?s).*(?:如果|假如|假设|要是|假想|假装).*");
    }

    private String matchedTask(String message) {
        if (message.contains("校园卡") || message.contains("补卡") || message.contains("一卡通")) return "campus-card";
        String best = "";
        int length = 0;
        for (JsonNode task : catalog.snapshot().path("tasks")) {
            for (String term : searchTerms(task)) {
                if (term.length() > length && message.contains(term)) {
                    best = task.path("id").asText();
                    length = term.length();
                }
            }
        }
        return best;
    }

    static void reference(ObjectNode turn, String title, String url) {
        ArrayNode references = (ArrayNode) turn.path("references");
        for (JsonNode existing : references) if (url.equals(existing.path("url").asText())) return;
        references.addObject().put("title", title).put("url", url);
    }

    private void finishChoices(ObjectNode turn) {
        ArrayNode choices = (ArrayNode) turn.path("choices");
        if (choices.isEmpty()) {
            choice(choices, "带我过去", "带我过去", "ask");
            choice(choices, "查看地点实景", "看看这个地点的实景", "ask");
        }
        if (choices.size() == 1) choice(choices, "营业与价格", "餐饮营业时段和价格核实了吗", "ask");
        choice(choices, "继续追问", "还要注意什么", "followup");
        choice(choices, "自定义", "", "custom");
    }

    private ObjectNode mentionedPlace(String message, String campusId) {
        ObjectNode best = null;
        int length = 0;
        for (ObjectNode place : catalog.searchPlaces("", campusId)) {
            for (String term : searchTerms(place)) {
                if (term.length() > length && message.contains(term)) {
                    best = place;
                    length = term.length();
                }
            }
        }
        return best;
    }

    /** REQ-067. Published primary names and aliases both identify a catalog record. */
    private List<String> searchTerms(JsonNode record) {
        List<String> terms = new ArrayList<>();
        terms.add(record.path("name").asText());
        record.path("aliases").forEach(alias -> terms.add(alias.asText()));
        return terms;
    }

    private ObjectNode base() {
        ObjectNode turn = mapper.createObjectNode();
        turn.put("mode", "local");
        reply(turn, "可以告诉我你想去哪里或办理什么事。");
        turn.putArray("choices");
        turn.putArray("references");
        ObjectNode action = turn.putObject("sceneAction");
        action.put("type", "KEEP_SCENE").putNull("taskId").put("title", "校园助手");
        action.putArray("placeIds");
        return turn;
    }

    static void reply(ObjectNode turn, String text) { turn.put("reply", text).put("speech", text); }
    static void choice(ArrayNode choices, String label, String message, String kind) {
        choices.addObject().put("id", "choice-" + choices.size()).put("label", label).put("message", message).put("kind", kind);
    }
}
