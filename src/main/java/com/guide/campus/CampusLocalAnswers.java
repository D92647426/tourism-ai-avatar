package com.guide.campus;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** REQ-054/055: deterministic catalog-backed answers, including offline campus disambiguation. */
final class CampusLocalAnswers {
    private static final String CURRENT_DECLARATION = "(?s)(?:^|.*[，,。！？!?\\n])\\s*我";
    private static final String PRESENT_ARRIVAL = "(?:已经|现在)?(?:在|到了|到达|进入|进了)\\s*";
    private static final String OUTSIDE_PLACE = "\\s*的?\\s*(?:外|门口|门外|附近|周边|旁边)";
    private static final String INTERCAMPUS_LOAN = "library-intercampus-loan";
    private static final String LIBRARY_ENTRY_SOURCE = "https://lib.bjut.edu.cn/info/1147/1005.htm";
    private static final Pattern TONGZHOU_TEACHING_CODE = Pattern.compile("通(?:汲学楼|[一二三四0-9]+教)");
    private static final Pattern ORIGIN_DECLARATION = Pattern.compile("^我" + PRESENT_ARRIVAL);
    private final CampusCatalog catalog;
    private final ObjectMapper mapper = new ObjectMapper();
    CampusLocalAnswers(CampusCatalog catalog) { this.catalog = catalog; }

    ObjectNode answer(ObjectNode request, ObjectNode context) {
        String message = request.path("message").asText();
        ObjectNode turn = base();
        rememberAudience(message, context);
        String requestedTask = matchedTask(message);
        boolean selectingLoanCampus = awaitsLoanCampus(context);
        if (INTERCAMPUS_LOAN.equals(requestedTask) || selectingLoanCampus) {
            ObjectNode task = catalog.task(INTERCAMPUS_LOAN);
            if (task != null) {
                ObjectNode destination = loanCampus(task, message, selectingLoanCampus);
                boolean answersChoice = (requestedTask.isEmpty() || "library-borrow".equals(requestedTask))
                        && (destination != null || message.matches("(?s).*(?:取书|还书|借书).*"));
                if (INTERCAMPUS_LOAN.equals(requestedTask)
                        || (selectingLoanCampus && (answersChoice || message.equals("还要注意什么")))) {
                    return intercampusLoan(turn, context, task, destination);
                }
            }
            if (selectingLoanCampus) context.remove("taskId");
        }
        if (requestedTask.isEmpty() && context.path("routePending").asBoolean()) {
            ObjectNode destination = catalog.place(context.path("placeId").asText());
            if (destination != null && confirmIntercampusRouteOrigin(message, context)) {
                return previewRoute(turn, context, destination);
            }
        }
        boolean hasCampusName = false;
        for (JsonNode campus : catalog.snapshot().path("campuses")) {
            for (JsonNode alias : campus.path("aliases")) {
                if (message.contains(alias.asText())) {
                    if (!campus.path("id").equals(context.path("campusId"))) context.putNull("placeId");
                    context.put("campusId", campus.path("id").asText());
                    hasCampusName = true;
                }
            }
        }
        String normalized = normalizeBuildingCode(message);
        if (!hasCampusName && TONGZHOU_TEACHING_CODE.matcher(normalized).find()
                && mentionedPlace(normalized, "tongzhou") != null) {
            selectCampus(context, "tongzhou");
        }
        if (context.hasNonNull("campusId") && context.has("pendingMessage")) {
            message = context.path("pendingMessage").asText() + "；" + message;
            context.remove("pendingMessage");
        }
        String taskId = message.equals(request.path("message").asText()) ? requestedTask : matchedTask(message);
        if (!taskId.isEmpty()) {
            if (!taskId.equals(context.path("taskId").asText())) context.putNull("placeId");
            context.put("taskId", taskId);
        }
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
        ObjectNode mentioned = mentionedPlace(normalizeBuildingCode(message), context.path("campusId").asText());
        boolean arrival = confirmedArrival(normalized, mentioned);
        boolean departure = confirmedDeparture(normalized, mentioned, context);
        if (departure) context.putNull("position");
        if (arrival && mentioned != null) {
            rememberPosition(context, mentioned);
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
        boolean namedStudyLocation = mentioned != null && "library-study".equals(taskId)
                && "library".equals(mentioned.path("category").asText())
                && message.contains(mentioned.path("name").asText());
        if (message.contains("带我过去") || message.contains("怎么走") || message.contains("导航")) {
            if (!taskId.isEmpty() && !namedStudyLocation) serviceTask(context, base());
            else if (mentioned != null && !arrival && !departure) {
                context.put("placeId", mentioned.path("id").asText());
                context.remove("taskId");
            }
            context.put("routePending", true);
        }
        if (context.path("routePending").asBoolean()) {
            ObjectNode destination = catalog.place(context.path("placeId").asText());
            if (destination != null) return previewRoute(turn, context, destination);
        }
        if (mentioned != null && !arrival && !departure && (taskId.isEmpty() || namedStudyLocation)) {
            context.put("placeId", mentioned.path("id").asText());
            context.remove("taskId");
            reply(turn, mentioned.path("summary").asText() + " " + mentioned.path("address").asText());
            ((ObjectNode) turn.path("sceneAction")).put("type", "SHOW_PLACE");
            ((ArrayNode) turn.path("sceneAction").path("placeIds")).add(mentioned.path("id").asText());
            reference(turn, mentioned.path("name").asText(), mentioned.path("sourceUrl").asText());
            if ("library".equals(mentioned.path("category").asText())) {
                addLibraryEntryNotice(turn, mentioned, context);
                reply(turn, turn.path("reply").asText() + " 你想安静学习、小组研讨、找书借还，还是用公共电脑查资料？");
                libraryChoices((ArrayNode) turn.path("choices"));
            }
            finishChoices(turn);
            return turn;
        }
        return serviceTask(context, turn);
    }

    /** REQ-061/068. Present the address of a catalog destination using the independently declared origin. */
    private ObjectNode previewRoute(ObjectNode turn, ObjectNode context, ObjectNode destination) {
        JsonNode position = context.path("position");
        if (!CampusRequestValidation.hasRouteOrigin(position)) {
            reply(turn, "目的地仍是" + destination.path("name").asText() + "。请告诉我你现在所在的校区和楼名，或使用页面定位提供起点。");
        } else {
            String origin;
            if (position.hasNonNull("placeId")) origin = catalog.place(position.path("placeId").asText()).path("name").asText();
            else origin = String.format(Locale.ROOT, "%s（WGS84 %.6f, %.6f）",
                    context.path("simulated").asBoolean() ? "虚拟位置" : "当前位置",
                    position.path("latitude").asDouble(), position.path("longitude").asDouble());
            reply(turn, "从" + origin + "前往" + destination.path("name").asText()
                    + "。目的地地址为" + destination.path("address").asText()
                    + "。当前预览包含地点和地址，入口坐标与步行路线待核验。");
            ((ObjectNode) turn.path("sceneAction")).put("type", "SHOW_ROUTE");
            ((ArrayNode) turn.path("sceneAction").path("placeIds")).add(destination.path("id").asText());
            context.remove("routePending");
        }
        addLibraryEntryNotice(turn, destination, context);
        finishChoices(turn);
        return turn;
    }

    private void selectCampus(ObjectNode context, String campusId) {
        if (!campusId.equals(context.path("campusId").asText())) context.putNull("placeId");
        context.put("campusId", campusId);
    }

    private String normalizeBuildingCode(String message) {
        return java.text.Normalizer.normalize(message, java.text.Normalizer.Form.NFKC);
    }

    private void rememberAudience(String message, ObjectNode context) {
        if (message.contains("访客") || message.contains("游客") || message.contains("校外")) context.put("audience", "visitor");
        else if (message.contains("校友")) context.put("audience", "alumni");
        else if (message.contains("我是老师") || message.contains("教职工")) context.put("audience", "staff");
        else if (message.contains("我是学生")) context.put("audience", "student");
    }

    /**
     * REQ-068. Consume a current-place declaration while a loan route is waiting for its origin.
     * The session retains its pickup desk. Ambiguous landmarks leave the origin unconfirmed.
     * See docs/bjut_campus_sources_2026-12.md.
     */
    private boolean confirmIntercampusRouteOrigin(String message, ObjectNode context) {
        if (!INTERCAMPUS_LOAN.equals(context.path("taskId").asText()) || hypothetical(message)) return false;
        String input = normalizeBuildingCode(message).trim();
        Matcher declaration = ORIGIN_DECLARATION.matcher(input);
        if (!declaration.find()) return false;
        String location = input.substring(declaration.end());
        for (JsonNode campus : catalog.snapshot().path("campuses")) {
            for (JsonNode alias : campus.path("aliases")) {
                String campusName = alias.asText();
                if (!location.startsWith(campusName)) continue;
                String landmark = location.substring(campusName.length()).replaceFirst("^(?:校区)?[\\s，,]*", "");
                confirmUniqueLoanOrigin(landmark, campus.path("id").asText(), context);
                return true;
            }
        }
        confirmUniqueLoanOrigin(location, null, context);
        return true;
    }

    private void confirmUniqueLoanOrigin(String landmark, String campusId, ObjectNode context) {
        if (landmark.isEmpty()) return;
        ObjectNode match = null;
        for (ObjectNode place : catalog.searchPlaces(landmark, campusId)) {
            if (!confirmedArrival("我在" + landmark, place)) continue;
            if (match != null) return;
            match = place;
        }
        if (match != null) rememberPosition(context, match);
    }

    private void rememberPosition(ObjectNode context, ObjectNode place) {
        context.putObject("position").put("placeId", place.path("id").asText())
                .put("timestamp", System.currentTimeMillis()).put("source", "confirmed");
    }

    /**
     * REQ-068. Resolve an explicit pickup or return action against the campuses in the supplied task.
     * Return null for an absent or ambiguous choice. See docs/bjut_campus_sources_2026-12.md.
     */
    private ObjectNode loanCampus(ObjectNode task, String message, boolean awaitingChoice) {
        ObjectNode selected = null;
        for (JsonNode variant : task.path("variants")) {
            ObjectNode campus = catalog.campus(variant.path("campusId").asText());
            if (campus == null || !variant.hasNonNull("placeId")) continue;
            String name = campus.path("name").asText();
            boolean matches = isLoanDestination(message, name, awaitingChoice);
            for (JsonNode alias : campus.path("aliases")) {
                matches |= isLoanDestination(message, alias.asText(), awaitingChoice);
            }
            if (!matches) continue;
            if (selected != null && !campus.path("id").equals(selected.path("id"))) return null;
            selected = campus;
        }
        return selected;
    }

    private boolean isLoanDestination(String message, String name, boolean awaitingChoice) {
        if (awaitingChoice && (message.equals(name) || message.equals("我在" + name))) return true;
        if (message.matches("(?s).*(?:不要|不想|不在|不去|别在|别去).*")) return false;
        return message.matches("(?s).*(?:在|去|到)\\s*" + Pattern.quote(name)
                + "(?:校区)?[\\s，,]*(?:取还书|取书|拿书|还书|归还|借书|还吗|取吗).*");
    }

    private String libraryEntryNotice(String audience) {
        if ("alumni".equals(audience)) return "校友入馆需核验校友证明和身份证并登记。入校条件请另行确认。";
        if ("visitor".equals(audience)) return "无相关证件的访客应提前向图书馆申请，获批后凭身份证核验登记。入校条件请另行确认。";
        return "";
    }

    private void addLibraryEntryNotice(ObjectNode turn, ObjectNode place, ObjectNode context) {
        if (!"library".equals(place.path("category").asText())) return;
        String entry = libraryEntryNotice(context.path("audience").asText());
        if (entry.isEmpty()) return;
        reply(turn, turn.path("reply").asText() + " " + entry);
        reference(turn, "图书馆入馆须知", LIBRARY_ENTRY_SOURCE);
    }

    static boolean awaitsLoanCampus(ObjectNode context) {
        return INTERCAMPUS_LOAN.equals(context.path("taskId").asText()) && !context.hasNonNull("placeId");
    }

    /**
     * REQ-068. Fill the turn from the loan task and the reader's selected campus, when present.
     * Update the topic and destination in the session copy and preserve the physical origin.
     * See docs/bjut_campus_sources_2026-12.md for the supported desks and audience rules.
     */
    private ObjectNode intercampusLoan(ObjectNode turn, ObjectNode context, ObjectNode task, ObjectNode destination) {
        context.put("taskId", INTERCAMPUS_LOAN);
        context.putNull("placeId");
        context.remove("pendingMessage");
        context.remove("routePending");
        String audience = context.path("audience").asText("student");
        boolean reader = "student".equals(audience) || "staff".equals(audience);
        if (reader && destination != null) {
            selectCampus(context, destination.path("id").asText());
            return serviceTask(context, turn);
        }
        ((ObjectNode) turn.path("sceneAction")).put("type", "RETURN_STAGE");
        ArrayNode choices = (ArrayNode) turn.path("choices");
        Set<String> offered = new java.util.HashSet<>();
        for (JsonNode variant : task.path("variants")) {
            String campusId = variant.path("campusId").asText();
            ObjectNode campus = catalog.campus(campusId);
            if (campus == null || !variant.hasNonNull("placeId") || !offered.add(campusId)) continue;
            String campusName = campus.path("name").asText();
            if (reader) choice(choices, "在" + campusName + "取还书", "在" + campusName + "取还书", "ask");
            else choice(choices, campusName + "入馆须知", campusName + "图书馆能参观吗", "ask");
            reference(turn, task.path("name").asText(), variant.path("sourceUrl").asText());
            if (choices.size() == 4) break;
        }
        if (reader) {
            reply(turn, "本部逸夫图书馆与通州汲学馆的图书可以通借通还。你想在哪个校区取还书？我可以帮你找到对应服务台。");
        } else {
            reply(turn, "请先向图书馆确认你的借阅权限。" + libraryEntryNotice(audience));
            reference(turn, "图书馆入馆须知", LIBRARY_ENTRY_SOURCE);
        }
        finishChoices(turn);
        return turn;
    }

    static boolean isAuthoritativeLibraryTurn(ObjectNode context, JsonNode action) {
        String task = action.path("taskId").asText();
        return awaitsLoanCampus(context) || INTERCAMPUS_LOAN.equals(task) || "library-card-function".equals(task)
                || (INTERCAMPUS_LOAN.equals(context.path("taskId").asText()) && "SHOW_ROUTE".equals(action.path("type").asText()));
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
        for (JsonNode alias : place.path("aliases")) {
            String name = java.util.regex.Pattern.quote(alias.asText());
            if (message.matches(CURRENT_DECLARATION + "(?:已经|现在)?(?:在|到了|到达|进入|进了)\\s*" + name
                    + "(?!" + OUTSIDE_PLACE + ").*")) return true;
        }
        return false;
    }

    /** REQ-057: outside/departure clears physical evidence only, preserving the topic and route destination. */
    private boolean confirmedDeparture(String message, ObjectNode place, ObjectNode context) {
        if (hypothetical(message)) return false;
        if (place != null) {
            for (JsonNode alias : place.path("aliases")) {
                String name = java.util.regex.Pattern.quote(alias.asText());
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
        String best = "";
        int length = 0;
        for (JsonNode task : catalog.snapshot().path("tasks")) {
            for (JsonNode alias : task.path("aliases")) {
                if (alias.asText().length() > length && message.contains(alias.asText())) {
                    best = task.path("id").asText();
                    length = alias.asText().length();
                }
            }
        }
        if (INTERCAMPUS_LOAN.equals(best)) return best;
        boolean physicalReplacement = message.contains("实体") && message.matches("(?s).*(?:补办|补卡).*");
        boolean libraryFunction = message.contains("图书馆") && message.matches("(?s).*(?:借阅功能|借阅权限|图书馆的?功能).*")
                && message.matches("(?s).*(?:开通|激活|挂失).*");
        if (!physicalReplacement && ("library-card-function".equals(best)
                || (libraryFunction && catalog.task("library-card-function") != null))) return "library-card-function";
        if (message.contains("校园卡") || message.contains("补卡") || message.contains("一卡通")) return "campus-card";
        boolean crossCampus = message.contains("跨校区") || (message.contains("通州")
                && (message.contains("本部") || message.contains("平乐园")));
        if ((best.isEmpty() || "library-borrow".equals(best)) && crossCampus && message.contains("书")
                && message.matches("(?s).*[借还取].*") && catalog.task(INTERCAMPUS_LOAN) != null) return INTERCAMPUS_LOAN;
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
            for (JsonNode alias : place.path("aliases")) {
                if (alias.asText().length() > length && message.contains(alias.asText())) {
                    best = place;
                    length = alias.asText().length();
                }
            }
        }
        return best;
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
