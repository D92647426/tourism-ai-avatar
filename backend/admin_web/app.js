"use strict";

const apiRoot = "/api/v1";
const pointPath = "/admin/points";
const documentPath = "/admin/knowledge/documents";
const providerPath = "/admin/providers";
const synthesisPath = "/mobile/speech/synthesize";
const maxAudioBytes = 10 * 1024 * 1024;
const maxRecordingMs = 29_000;

const views = {
  experience: ["导览体验", "在浏览器测试点位触发、讲解播报和景区问答。"],
  points: ["点位与讲解", "维护 WGS84 围栏、讲解稿和游客可见状态。"],
  knowledge: ["知识库", "维护景区问答使用的资料、来源与检索索引。"],
  providers: ["服务诊断", "配置并测试问答、向量、语音识别和语音合成。"],
};

const providerLabels = {
  chat: "问答生成",
  embedding: "知识向量化",
  asr: "语音识别",
  tts: "语音合成",
};

const matchLabels = {
  matched: ["已命中围栏", "success"],
  outside: ["未命中围栏", "neutral"],
  inaccurate: ["定位精度不足", "warning"],
};

const answerLabels = {
  answered: ["已回答", "success"],
  out_of_scope: ["超出导览范围", "warning"],
  no_answer: ["资料不足", "warning"],
};

const byId = (id) => document.getElementById(id);
const inputText = (id) => byId(id).value.trim();
const inputNumber = (id) => byId(id).valueAsNumber;
const resourcePath = (base, id) => `${base}/${encodeURIComponent(id)}`;
const viewButtons = [...document.querySelectorAll("[data-view]")];
const audioPlayers = [...document.querySelectorAll("audio")];
const pending = new Map();
const providerRows = new Map();

let session = null;
let points = [];
let point = null;
let documents = [];
let knowledgeDocument = null;
let matchedPointId = null;
let narration = null;
let answer = null;
let manualQuestionPoint = false;
let audioInput = null;
let recording = null;
let providerRefresh = null;
let editingProvider = null;

function notice(id, message = "", tone = "neutral") {
  const node = byId(id);
  node.textContent = message;
  node.dataset.tone = tone;
}

function badge(node, label, tone) {
  node.textContent = label;
  node.dataset.tone = tone;
}

function createNode(tag, value, className) {
  const node = document.createElement(tag);
  if (value !== undefined) node.textContent = value;
  if (className) node.className = className;
  return node;
}

async function request(path, options = {}) {
  const { method = "GET", json, formData, admin = false, responseType = "json" } = options;
  const activeSession = session;
  const headers = new Headers();
  if (admin && activeSession) headers.set("Authorization", `Bearer ${activeSession.token}`);
  if (json !== undefined) headers.set("Content-Type", "application/json");

  let response;
  try {
    response = await fetch(`${apiRoot}${path}`, {
      method,
      headers,
      signal: activeSession?.controller.signal,
      body: json !== undefined ? JSON.stringify(json) : formData,
      cache: "no-store",
    });
  } catch (error) {
    if (error.name === "AbortError") throw error;
    throw new Error("无法连接服务端。请检查连接后重试。");
  }

  if (response.status === 401 && admin && activeSession && activeSession === session) {
    endSession("登录已过期，请重新登录。");
    throw new Error("登录已过期，请重新登录。");
  }
  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    const message = typeof payload?.message === "string" ? payload.message : `请求失败（HTTP ${response.status}）。`;
    throw new Error(typeof payload?.code === "string" ? `${message}\n${payload.code}` : message);
  }
  if (response.status === 204) return null;
  if (responseType === "audio") {
    const blob = await response.blob();
    if (!blob.size || !/^audio\/(?:wav|x-wav|wave)(?:;|$)/i.test(blob.type)) {
      throw new Error("服务端未返回可播放的 WAV 音频，请重试。");
    }
    return blob;
  }
  return response.json();
}

function syncControls() {
  const pointBusy = pending.has("point-detail") || pending.has("points");
  const documentBusy = pending.has("document-detail") || pending.has("documents") || pending.has("reindex");
  const voiceBusy = pending.has("voice");
  const questionBusy = pending.has("question");
  byId("point-fields").disabled = pointBusy;
  byId("narration-fields").disabled = pointBusy;
  byId("new-point").disabled = pointBusy;
  byId("point-list").querySelectorAll("button").forEach((button) => { button.disabled = pointBusy; });
  byId("document-fields").disabled = documentBusy;
  byId("new-document").disabled = documentBusy;
  byId("document-list").querySelectorAll("button").forEach((button) => { button.disabled = documentBusy; });
  byId("refresh-points").disabled = pointBusy;
  byId("refresh-documents").disabled = documentBusy;
  byId("reindex").disabled = documentBusy;
  byId("refresh-providers").disabled = pending.has("providers");
  byId("match-fields").disabled = pending.has("match") || pending.has("narration-audio");
  byId("play-narration").disabled = !narration || pending.has("narration-audio");
  byId("record").disabled = voiceBusy || questionBusy || Boolean(recording?.waiting || recording?.stopping);
  byId("audio-file").disabled = voiceBusy || questionBusy || Boolean(recording);
  byId("transcribe").disabled = voiceBusy || questionBusy || Boolean(recording) || !audioInput;
  byId("question-fields").disabled = voiceBusy || questionBusy || pending.has("answer-audio");
  byId("play-answer").disabled = !answer?.reply || pending.has("answer-audio");
  for (const [capability, row] of providerRows) {
    row.button.disabled = !row.configured || pending.has(`provider-${capability}`);
    row.edit.disabled = !row.info || pending.has("providers");
  }
  const configBusy = pending.has("provider-config");
  byId("provider-config-fields").disabled = configBusy;
  byId("provider-config-cancel").disabled = configBusy;
  byId("provider-config-save").disabled = configBusy;
}

async function perform(key, statusId, progress, operation) {
  if (!session || pending.has(key)) return;
  const activeSession = session;
  const operationId = Symbol();
  const current = () => activeSession === session && pending.get(key) === operationId;
  pending.set(key, operationId);
  notice(statusId, progress);
  syncControls();
  try {
    await operation(current);
    return current();
  } catch (error) {
    if (current()) notice(statusId, error.message, "error");
  } finally {
    if (current()) {
      pending.delete(key);
      syncControls();
    }
  }
}

function showView(name, focus = true) {
  for (const button of viewButtons) {
    const active = button.dataset.view === name;
    byId(button.getAttribute("aria-controls")).hidden = !active;
    if (active) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
  if (name !== "experience" && recording) {
    if (recording.waiting) closeRecording();
    else stopRecording();
  }
  for (const player of audioPlayers) {
    if (player.closest("section[id^='view-']")?.hidden && !player.paused) player.pause();
  }
  const [title, description] = views[name];
  byId("page-title").textContent = title;
  byId("page-description").textContent = description;
  if (focus) byId("page-title").focus();
}

function beginSession(login, username) {
  session = { token: login.access_token, controller: new AbortController() };
  byId("login-password").value = "";
  byId("account-name").textContent = username;
  byId("login-view").hidden = true;
  byId("app-view").hidden = false;
  byId("skip-link").href = "#page-title";
  showView("experience");
  refreshPoints();
  refreshDocuments();
  refreshProviders();
}

function endSession(message = "") {
  const previousSession = session;
  session = null;
  previousSession?.controller.abort();
  pending.clear();
  providerRefresh = null;
  closeRecording();
  if (byId("provider-config-dialog").open) byId("provider-config-dialog").close();
  byId("provider-config-key").value = "";
  editingProvider = null;
  if (byId("delete-dialog").open) byId("delete-dialog").close("cancel");
  byId("delete-description").textContent = "";
  byId("app-view").hidden = true;
  byId("login-view").hidden = false;
  byId("skip-link").href = "#login-heading";
  byId("account-name").textContent = "";
  byId("login-password").value = "";
  byId("logout").disabled = false;
  byId("match-form").reset();
  byId("question-form").reset();
  byId("audio-file").value = "";
  setAudioInput(null);
  manualQuestionPoint = false;
  clearMatch();
  clearAnswer();
  points = [];
  documents = [];
  setPoint(null);
  setDocument(null);
  renderPointChoices();
  renderProviderStatus([], null);
  for (const node of byId("app-view").querySelectorAll(".notice")) node.textContent = "";
  notice("login-notice", message);
  byId("login-username").focus();
  syncControls();
}

byId("login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const fields = byId("login-fields");
  if (fields.disabled || session) return;
  const username = inputText("login-username");
  const password = byId("login-password").value;
  fields.disabled = true;
  notice("login-notice", "正在登录…");
  try {
    const login = await request("/admin/auth/login", { method: "POST", json: { username, password } });
    if (typeof login.access_token !== "string" || !login.access_token) throw new Error("服务端未返回登录令牌。");
    notice("login-notice");
    beginSession(login, username);
  } catch (error) {
    notice("login-notice", error.message, "error");
  } finally {
    fields.disabled = false;
  }
});

byId("logout").addEventListener("click", async () => {
  const activeSession = session;
  if (!activeSession || byId("logout").disabled) return;
  byId("logout").disabled = true;
  let message = "已退出登录。";
  try {
    await request("/admin/auth/session", { method: "DELETE", admin: true });
  } catch {
    message = "已退出当前页面。无法确认服务端会话已注销。";
  }
  if (activeSession === session) endSession(message);
});

for (const button of viewButtons) button.addEventListener("click", () => showView(button.dataset.view));

function fillSelect(id, placeholder, records, identify) {
  const select = byId(id);
  const selected = select.value;
  select.replaceChildren(new Option(placeholder, ""));
  for (const record of records) select.add(new Option(identify(record), record.id));
  if (records.some((record) => record.id === selected)) select.value = selected;
}

function renderPointChoices() {
  fillSelect("match-point", "手动输入坐标", points, (item) => item.published ? item.name : `${item.name}（草稿）`);
  fillSelect("question-point", "不关联点位", points.filter((item) => item.published), (item) => item.name);
  const selected = [...byId("document-points").querySelectorAll(":checked")].map((input) => input.value);
  renderLinkedPoints(selected);
}

function renderRecordList(id, items, selectedId, title, summary, select, emptyText) {
  const list = byId(id);
  const entries = items.map((item) => {
    const entry = createNode("li");
    const button = createNode("button", undefined, "record-item");
    button.type = "button";
    if (item.id === selectedId) button.setAttribute("aria-current", "true");
    button.append(createNode("strong", title(item)), createNode("span", summary(item), "record-detail"));
    button.addEventListener("click", () => select(item.id));
    entry.append(button);
    return entry;
  });
  list.replaceChildren(...(entries.length ? entries : [createNode("li", emptyText, "record-empty")]));
}

function renderPoints() {
  renderRecordList("point-list", points, point?.id, (item) => item.name, (item) => {
    const status = item.published ? "已发布" : "草稿";
    return `${status} · ${item.radius_m} 米 · 优先级 ${item.priority}`;
  }, selectPoint, "暂无点位。");
}

async function refreshPoints() {
  await perform("points", "points-notice", "正在读取点位…", async (current) => {
    notice("experience-points-notice", "正在读取点位…");
    try {
      const response = await request(pointPath, { admin: true });
      if (!current()) return;
      points = response.items;
      renderPoints();
      renderPointChoices();
      notice("points-notice");
      notice("experience-points-notice");
    } catch (error) {
      if (current()) notice("experience-points-notice", "点位列表读取失败。可手动输入坐标，或前往「点位与讲解」刷新。", "error");
      throw error;
    }
  });
}

function setPoint(record, { updateNarration = true } = {}) {
  point = record;
  byId("point-heading").textContent = record ? "编辑点位" : "新建点位";
  byId("point-name").value = record?.name ?? "";
  byId("point-latitude").value = record?.latitude ?? "";
  byId("point-longitude").value = record?.longitude ?? "";
  byId("point-radius").value = record?.radius_m ?? 30;
  byId("point-priority").value = record?.priority ?? 0;
  byId("save-point").textContent = record ? "保存点位" : "保存草稿";
  byId("narration-editor").hidden = !record;
  if (updateNarration) {
    byId("narration-title").value = record?.narration?.title ?? "";
    byId("narration-text").value = record?.narration?.text ?? "";
    byId("narration-motion").value = record?.narration?.motion ?? "";
    clearAudio(byId("preview-audio"));
    notice("narration-notice");
  }
  renderPublication();
  renderPoints();
  syncControls();
}

function renderPublication() {
  const publication = byId("point-publication");
  const toggle = byId("toggle-publication");
  const note = byId("point-publish-note");
  publication.hidden = !point;
  toggle.hidden = !point;
  toggle.disabled = Boolean(point && !point.published && !point.narration?.text);
  if (!point) {
    note.textContent = "先保存为草稿，再填写讲解稿并发布。";
  } else if (point.published) {
    badge(publication, "已发布", "success");
    toggle.textContent = "下架点位";
    note.textContent = "游客可在点位列表查看并通过围栏触发此讲解。";
  } else {
    badge(publication, "草稿", "neutral");
    toggle.textContent = "发布点位";
    note.textContent = point.narration?.text ? "发布后游客可查看并触发讲解。" : "保存讲解稿后即可发布。";
  }
}

async function selectPoint(id) {
  const loaded = await perform("point-detail", "point-detail-notice", "正在读取点位…", async (current) => {
    const record = await request(resourcePath(pointPath, id), { admin: true });
    if (!current()) return;
    setPoint(record);
    notice("point-detail-notice");
  });
  if (loaded && !byId("view-points").hidden) byId("point-name").focus();
}

function replaceRecord(items, record) {
  return items.some((item) => item.id === record.id)
    ? items.map((item) => item.id === record.id ? record : item)
    : [...items, record];
}

function savePoint(publicationChange = false) {
  if (!byId("point-form").reportValidity()) return;
  if (inputNumber("point-radius") <= 0) {
    notice("point-detail-notice", "围栏半径必须大于 0 米。", "error");
    byId("point-radius").focus();
    return;
  }
  const editing = point;
  const published = publicationChange ? !editing.published : editing?.published;
  const json = {
    name: inputText("point-name"),
    latitude: inputNumber("point-latitude"),
    longitude: inputNumber("point-longitude"),
    coordinate_system: "WGS84",
    radius_m: inputNumber("point-radius"),
    priority: inputNumber("point-priority"),
  };
  if (editing) {
    json.published = published;
    json.revision = editing.revision;
  }
  perform("point-detail", "point-detail-notice", "正在保存点位…", async (current) => {
    const path = editing ? resourcePath(pointPath, editing.id) : pointPath;
    const record = await request(path, { method: editing ? "PUT" : "POST", json, admin: true });
    if (!current()) return;
    points = replaceRecord(points, record);
    setPoint(record, { updateNarration: !editing });
    renderPointChoices();
    if (matchedPointId === record.id) clearMatch();
    const feedback = publicationChange ? (published ? "点位已发布。" : "点位已下架。") : (editing ? "点位已保存。" : "草稿已保存，可以填写讲解稿。");
    notice("point-detail-notice", feedback, "success");
  });
}

byId("new-point").addEventListener("click", () => {
  setPoint(null);
  notice("point-detail-notice");
  byId("point-name").focus();
});
byId("refresh-points").addEventListener("click", refreshPoints);
byId("point-form").addEventListener("submit", (event) => { event.preventDefault(); savePoint(); });
byId("toggle-publication").addEventListener("click", () => savePoint(true));

byId("narration-form").addEventListener("submit", (event) => {
  event.preventDefault();
  if (!point) return;
  const json = { title: inputText("narration-title"), text: inputText("narration-text"), motion: inputText("narration-motion") || null, revision: point.revision };
  perform("point-detail", "narration-notice", "正在保存讲解稿…", async (current) => {
    const { revision, ...narration } = await request(`${resourcePath(pointPath, point.id)}/narration`, { method: "PUT", json, admin: true });
    if (!current()) return;
    if (matchedPointId === point.id) clearMatch();
    point = { ...point, revision, narration };
    points = replaceRecord(points, point);
    renderPublication();
    notice("narration-notice", "讲解稿已保存。", "success");
  });
});

byId("preview-narration").addEventListener("click", () => {
  const text = inputText("narration-text");
  if (!text) {
    notice("narration-notice", "请先填写讲解正文。", "error");
    byId("narration-text").focus();
    return;
  }
  perform("point-detail", "narration-notice", "正在合成试听音频…", async (current) => {
    await loadAudio("preview-audio", "narration-notice", current, () => synthesize(text));
  });
});

function renderLinkedPoints(ids) {
  const linked = byId("document-points");
  const available = new Map(points.map((item) => [item.id, item.name]));
  for (const id of ids) {
    if (!available.has(id)) available.set(id, id);
  }
  const labels = [...available].map(([id, name]) => {
    const label = createNode("label");
    const input = createNode("input");
    input.type = "checkbox";
    input.value = id;
    input.checked = ids.includes(id);
    label.append(input, createNode("span", name));
    return label;
  });
  linked.replaceChildren(...(labels.length ? labels : [createNode("p", "当前没有可关联的点位。", "input-note")]));
}

function renderDocuments() {
  renderRecordList("document-list", documents, knowledgeDocument?.id, (item) => item.title, (item) => {
    const association = item.point_ids.length ? `${item.point_ids.length} 个关联点位` : "全景区";
    return `修订 ${item.revision} · ${association}`;
  }, selectDocument, "暂无资料。");
}

function refreshDocuments() {
  return perform("documents", "documents-notice", "正在读取资料…", async (current) => {
    const response = await request(documentPath, { admin: true });
    if (!current()) return;
    documents = response.items;
    renderDocuments();
    notice("documents-notice");
  });
}

function setDocument(record) {
  knowledgeDocument = record;
  byId("document-heading").textContent = record ? "编辑资料" : "新建资料";
  byId("document-title").value = record?.title ?? "";
  byId("document-body").value = record?.body ?? "";
  byId("document-url").value = record?.source_url ?? "";
  const revision = byId("document-revision");
  revision.hidden = !record;
  if (record) badge(revision, `修订 ${record.revision}`, "neutral");
  byId("delete-document").hidden = !record;
  renderLinkedPoints(record?.point_ids ?? []);
  renderDocuments();
  syncControls();
}

async function selectDocument(id) {
  const loaded = await perform("document-detail", "document-detail-notice", "正在读取资料…", async (current) => {
    const record = await request(resourcePath(documentPath, id), { admin: true });
    if (!current()) return;
    setDocument(record);
    notice("document-detail-notice");
  });
  if (loaded && !byId("view-knowledge").hidden) byId("document-title").focus();
}

byId("new-document").addEventListener("click", () => {
  setDocument(null);
  notice("document-detail-notice");
  byId("document-title").focus();
});
byId("refresh-documents").addEventListener("click", refreshDocuments);

byId("document-form").addEventListener("submit", (event) => {
  event.preventDefault();
  if (pending.has("reindex")) return;
  const editing = knowledgeDocument;
  const json = {
    title: inputText("document-title"),
    body: inputText("document-body"),
    source_url: inputText("document-url") || null,
    point_ids: [...byId("document-points").querySelectorAll(":checked")].map((input) => input.value),
  };
  if (editing) json.revision = editing.revision;
  perform("document-detail", "document-detail-notice", "正在保存并更新索引…", async (current) => {
    const path = editing ? resourcePath(documentPath, editing.id) : documentPath;
    const record = await request(path, { method: editing ? "PUT" : "POST", json, admin: true });
    if (!current()) return;
    documents = replaceRecord(documents, record);
    setDocument(record);
    notice("document-detail-notice", "资料已保存，索引已更新。", "success");
    refreshProviders(true);
  });
});

const deleteDialog = byId("delete-dialog");
byId("delete-document").addEventListener("click", () => {
  if (!knowledgeDocument || deleteDialog.open) return;
  byId("delete-description").textContent = `删除「${knowledgeDocument.title}」后，这份资料将从知识库和检索索引移除。`;
  deleteDialog.returnValue = "cancel";
  deleteDialog.showModal();
});
deleteDialog.addEventListener("close", () => {
  const deleting = knowledgeDocument;
  if (deleteDialog.returnValue !== "delete" || !deleting) return;
  deleteDialog.returnValue = "cancel";
  perform("document-detail", "document-detail-notice", "正在删除资料…", async (current) => {
    await request(resourcePath(documentPath, deleting.id), { method: "DELETE", admin: true });
    if (!current()) return;
    documents = documents.filter((item) => item.id !== deleting.id);
    setDocument(null);
    notice("document-detail-notice", "资料及其索引已删除。", "success");
    refreshProviders(true);
  });
});

byId("reindex").addEventListener("click", () => {
  if (pending.has("document-detail")) return;
  perform("reindex", "reindex-notice", "正在重建检索索引…", async (current) => {
    const { indexed } = await request("/admin/knowledge/reindex", { method: "POST", admin: true });
    if (!current()) return;
    notice("reindex-notice", `索引已重建，处理了 ${indexed} 份资料。`, "success");
    refreshProviders(true);
  });
});

function buildProviderRows() {
  for (const [capability, label] of Object.entries(providerLabels)) {
    const row = createNode("section", undefined, "provider-row");
    const details = createNode("div", undefined, "provider-detail");
    const status = createNode("span", "待读取", "badge");
    const model = createNode("p", "", "provider-model");
    const button = createNode("button", "测试连接", "button button-secondary");
    const edit = createNode("button", "配置", "button button-secondary");
    const actions = createNode("div", undefined, "action-row");
    const result = createNode("p", "", "notice");
    result.id = `provider-${capability}-notice`;
    result.setAttribute("role", "status");
    button.type = "button";
    button.disabled = true;
    button.setAttribute("aria-label", `测试${label}连接`);
    edit.type = "button";
    edit.disabled = true;
    edit.setAttribute("aria-label", `配置${label}`);
    edit.addEventListener("click", () => openProviderConfig(capability));
    button.addEventListener("click", () => {
      perform(`provider-${capability}`, result.id, "正在测试连接…", async (current) => {
        const response = await request(`${providerPath}/${capability}/check`, { method: "POST", admin: true });
        if (current()) {
          if (response.ok !== true) throw new Error("连接检查未通过，请检查服务端配置。");
          notice(result.id, "连接检查通过。", "success");
        }
      });
    });
    details.append(createNode("h3", label), status, model);
    actions.append(edit, button);
    row.append(details, actions, result);
    byId("provider-list").append(row);
    providerRows.set(capability, { status, model, button, edit, info: null, configured: false });
  }
}

function renderProviderStatus(providers, index) {
  for (const [capability, row] of providerRows) {
    const info = providers.find((item) => item.name === capability);
    row.info = info ?? null;
    row.configured = Boolean(info?.configured);
    if (info) badge(row.status, info.configured ? "已配置" : "未配置", info.configured ? "success" : "warning");
    else badge(row.status, "待读取", "neutral");
    row.model.textContent = info?.model || "";
    row.model.hidden = !info?.model;
  }
  const indexLabels = { ready: "索引可用", indexing: "正在建立索引", empty: "索引为空", requires_reindex: "索引需要重建" };
  const status = index ? `${indexLabels[index.state] ?? index.state} · ${index.document_count} 份资料` : "正在读取索引状态…";
  byId("knowledge-index").textContent = status;
  byId("provider-index").textContent = status;
  syncControls();
}

async function refreshProviders(afterMutation = false) {
  const active = session;
  if (afterMutation && providerRefresh) await providerRefresh;
  if (!active || active !== session || providerRefresh) return;
  const refresh = perform("providers", "providers-notice", "正在读取服务配置…", async (current) => {
    try {
      const response = await request(providerPath, { admin: true });
      if (!current()) return;
      renderProviderStatus(response.providers, response.index);
      notice("providers-notice");
    } catch (error) {
      if (current()) byId("knowledge-index").textContent = "无法读取索引状态，可在服务诊断中刷新。";
      if (current()) byId("provider-index").textContent = "无法读取索引状态。";
      throw error;
    }
  });
  providerRefresh = refresh;
  await refresh;
  if (providerRefresh === refresh) providerRefresh = null;
}
byId("refresh-providers").addEventListener("click", () => refreshProviders());

function clearProviderCatalog() {
  byId("provider-config-catalog").replaceChildren();
  byId("provider-catalog-field").hidden = true;
}

function openProviderConfig(capability) {
  const info = providerRows.get(capability)?.info;
  if (!session || !info) return;
  editingProvider = { capability, revision: info.revision };
  byId("provider-config-form").reset();
  clearProviderCatalog();
  notice("provider-config-notice");
  byId("provider-config-heading").textContent = `配置${providerLabels[capability]}`;
  byId("provider-config-url").value = info.base_url || "";
  byId("provider-config-model").value = info.model || "";
  byId("provider-config-key").disabled = !window.isSecureContext;
  byId("provider-config-key-note").textContent = !window.isSecureContext
    ? "请在本机管理地址或 HTTPS 页面输入新的 API Key。"
    : info.has_key ? "地址相同时留空可沿用已保存的 API Key。" : "输入此服务的 API Key。";

  const speech = capability === "asr" || capability === "tts";
  byId("provider-protocol-field").hidden = !speech;
  const protocol = byId("provider-config-protocol");
  if (speech) {
    const native = capability === "asr" ? "dashscope_chat" : "dashscope_tts";
    protocol.replaceChildren(new Option("百炼语音", native), new Option("OpenAI 兼容音频", "openai_audio"));
    protocol.value = info.protocol || native;
  }
  byId("provider-voice-field").hidden = capability !== "tts";
  byId("provider-config-voice").value = info.voice || "";
  byId("provider-config-dialog").showModal();
  byId("provider-config-url").focus();
}

function readProviderDraft() {
  if (!editingProvider || !byId("provider-config-url").reportValidity()) return null;
  const draft = { base_url: inputText("provider-config-url"), model: inputText("provider-config-model") };
  const key = inputText("provider-config-key");
  if (key) draft.api_key = key;
  if (!byId("provider-protocol-field").hidden) draft.protocol = inputText("provider-config-protocol");
  if (!byId("provider-voice-field").hidden) draft.voice = inputText("provider-config-voice");
  return draft;
}

byId("provider-config-models").addEventListener("click", () => {
  const draft = readProviderDraft();
  if (!draft) return;
  const { capability } = editingProvider;
  clearProviderCatalog();
  perform("provider-config", "provider-config-notice", "正在获取可用模型…", async (current) => {
    const { items } = await request(`${providerPath}/${capability}/models`, { method: "POST", json: draft, admin: true });
    if (!current()) return;
    if (!items.length) {
      notice("provider-config-notice", "服务未返回可用模型，可以手动输入模型 ID。", "warning");
      return;
    }
    const select = byId("provider-config-catalog");
    select.replaceChildren(new Option("选择模型", ""), ...items.map((item) => new Option(item.id, item.id)));
    byId("provider-catalog-field").hidden = false;
    notice("provider-config-notice", `已获取 ${items.length} 个模型。`, "success");
    select.focus();
  });
});

byId("provider-config-catalog").addEventListener("change", (event) => {
  if (event.target.value) byId("provider-config-model").value = event.target.value;
  notice("provider-config-notice");
});
for (const id of ["provider-config-url", "provider-config-key", "provider-config-protocol"]) {
  byId(id).addEventListener("input", () => {
    clearProviderCatalog();
    notice("provider-config-notice");
  });
}
for (const id of ["provider-config-model", "provider-config-voice"]) {
  byId(id).addEventListener("input", () => notice("provider-config-notice"));
}

byId("provider-config-check").addEventListener("click", () => {
  const draft = readProviderDraft();
  if (!draft) return;
  const { capability } = editingProvider;
  perform("provider-config", "provider-config-notice", "正在测试连接…", async (current) => {
    const result = await request(`${providerPath}/${capability}/check`, { method: "POST", json: draft, admin: true });
    if (!current()) return;
    notice("provider-config-notice", result.mode === "catalog" ? "地址和凭据验证通过。选定模型后可测试实际调用。" : "连接检查通过。", "success");
  });
});

byId("provider-config-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const draft = readProviderDraft();
  if (!draft) return;
  if (!draft.model) {
    notice("provider-config-notice", "请选择或填写模型 ID。", "error");
    byId("provider-config-model").focus();
    return;
  }
  const { capability, revision } = editingProvider;
  perform("provider-config", "provider-config-notice", "正在保存配置…", async (current) => {
    await request(`${providerPath}/${capability}`, { method: "PUT", json: { ...draft, revision }, admin: true });
    if (!current()) return;
    byId("provider-config-dialog").close();
    notice(`provider-${capability}-notice`, "模型配置已保存。", "success");
    await refreshProviders(true);
  });
});

byId("provider-config-cancel").addEventListener("click", () => byId("provider-config-dialog").close());
byId("provider-config-dialog").addEventListener("cancel", (event) => {
  if (pending.has("provider-config")) event.preventDefault();
});
byId("provider-config-dialog").addEventListener("close", () => {
  editingProvider = null;
  byId("provider-config-form").reset();
  clearProviderCatalog();
});

function clearAudio(player) {
  if (!player.hasAttribute("src")) return;
  const url = player.getAttribute("src");
  player.pause();
  player.removeAttribute("src");
  player.load();
  player.hidden = true;
  URL.revokeObjectURL(url);
}

function synthesize(text) {
  return request(synthesisPath, { method: "POST", json: { text }, responseType: "audio" });
}

async function loadAudio(playerId, statusId, current, source) {
  const player = byId(playerId);
  clearAudio(player);
  const audio = await source();
  if (!current()) return;
  player.src = URL.createObjectURL(audio);
  player.hidden = false;
  notice(statusId);
  if (player.closest("section[id^='view-']")?.hidden) return;
  try {
    await player.play();
  } catch (error) {
    if (!current()) return;
    if (error.name === "NotAllowedError") notice(statusId, "音频已就绪，可使用播放器播放。");
    else notice(statusId, "音频播放失败，可重试生成。", "error");
  }
}

for (const player of audioPlayers) {
  player.addEventListener("play", () => {
    for (const other of audioPlayers) {
      if (player !== other && !other.paused) other.pause();
    }
  });
}

function clearMatch() {
  matchedPointId = null;
  narration = null;
  if (!manualQuestionPoint) byId("question-point").value = "";
  byId("match-result").hidden = true;
  byId("narration-result").hidden = true;
  for (const id of ["match-status", "match-detail", "result-narration-title", "result-narration-text", "result-narration-motion"]) {
    byId(id).textContent = "";
  }
  clearAudio(byId("narration-audio"));
  notice("match-notice");
  notice("narration-audio-notice");
}

byId("match-point").addEventListener("change", () => {
  clearMatch();
  const chosen = points.find((item) => item.id === byId("match-point").value);
  if (!chosen) return;
  byId("match-latitude").value = chosen.latitude;
  byId("match-longitude").value = chosen.longitude;
});
for (const id of ["match-latitude", "match-longitude", "match-accuracy"]) {
  byId(id).addEventListener("input", () => {
    clearMatch();
    if (id !== "match-accuracy") byId("match-point").value = "";
  });
}

byId("match-form").addEventListener("submit", (event) => {
  event.preventDefault();
  if (pending.has("match") || pending.has("narration-audio")) return;
  const json = {
    latitude: inputNumber("match-latitude"),
    longitude: inputNumber("match-longitude"),
    coordinate_system: "WGS84",
    accuracy_m: inputNumber("match-accuracy"),
  };
  clearMatch();
  perform("match", "match-notice", "正在匹配位置…", async (current) => {
    const result = await request("/mobile/geofences/match", { method: "POST", json });
    if (!current()) return;
    badge(byId("match-status"), ...(matchLabels[result.status] ?? [result.status, "neutral"]));
    byId("match-result").hidden = false;
    const detail = byId("match-detail");
    if (result.status !== "matched") {
      detail.textContent = result.status === "inaccurate" ? "请减小模拟的定位误差后重试。" : "当前位置没有触发已发布的讲解。";
      notice("match-notice");
      return;
    }
    matchedPointId = result.point_id;
    const matched = points.find((item) => item.id === matchedPointId);
    detail.textContent = `命中点位 ${matched?.name ?? matchedPointId}`;
    if (!manualQuestionPoint) byId("question-point").value = matchedPointId;
    notice("match-notice", "正在读取讲解…");
    const record = await request(`${resourcePath("/mobile/points", matchedPointId)}/narration`);
    if (!current() || matchedPointId !== result.point_id) return;
    narration = record;
    byId("result-narration-title").textContent = record.title;
    byId("result-narration-text").textContent = record.text;
    byId("result-narration-motion").textContent = record.motion ? `动作提示 · ${record.motion}` : "";
    byId("narration-result").hidden = false;
    byId("play-narration").hidden = !record.audio_url;
    notice("match-notice");
  });
});

byId("play-narration").addEventListener("click", () => {
  const record = narration;
  if (!record?.audio_url) return;
  perform("narration-audio", "narration-audio-notice", "正在合成讲解语音…", async (current) => {
    const url = new URL(record.audio_url, location.origin);
    if (url.origin !== location.origin || !url.pathname.startsWith(`${apiRoot}/mobile/`)) {
      throw new Error("讲解音频地址不可用。");
    }
    await loadAudio("narration-audio", "narration-audio-notice", () => current() && narration === record, () => {
      return request(`${url.pathname.slice(apiRoot.length)}${url.search}`, { responseType: "audio" });
    });
  });
});

function setAudioInput(file) {
  audioInput = file;
  byId("audio-file-info").hidden = !file;
  byId("audio-file-info").textContent = file ? file.name : "";
  syncControls();
}

byId("audio-file").addEventListener("change", () => {
  const file = byId("audio-file").files[0];
  if (!file) return;
  byId("audio-file").value = "";
  if (file.size === 0 || file.size > maxAudioBytes || !/\.(wav|m4a|webm)$/i.test(file.name)) {
    notice("voice-notice", "请选择有效的 WAV、M4A 或 WebM 文件，大小不超过 10 MiB。", "error");
    return;
  }
  setAudioInput(file);
  notice("voice-notice", "音频已选择，可以转写。");
});

function closeRecording() {
  const previous = recording;
  recording = null;
  if (previous) {
    clearTimeout(previous.timer);
    if (previous.recorder && previous.recorder.state !== "inactive") previous.recorder.stop();
    previous.stream?.getTracks().forEach((track) => track.stop());
  }
  byId("record-label").textContent = "开始录音";
  syncControls();
}

function stopRecording() {
  if (!recording?.recorder || recording.recorder.state !== "recording") return;
  recording.stopping = true;
  clearTimeout(recording.timer);
  recording.recorder.stop();
  syncControls();
}

byId("record").addEventListener("click", async () => {
  if (recording) {
    stopRecording();
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
    notice("voice-notice", "当前页面无法访问麦克风。请通过 localhost 或 HTTPS 打开，或选择音频文件。", "error");
    return;
  }
  const mimeType = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"].find((type) => MediaRecorder.isTypeSupported(type));
  if (!mimeType) {
    notice("voice-notice", "当前浏览器无法录制 WebM 或 M4A，请选择音频文件。", "error");
    return;
  }
  const active = { waiting: true };
  recording = active;
  notice("voice-notice", "正在请求麦克风权限…");
  syncControls();
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (recording !== active) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    active.stream = stream;
    active.recorder = new MediaRecorder(stream, { mimeType });
    const chunks = [];
    active.recorder.addEventListener("dataavailable", (event) => {
      if (event.data.size) chunks.push(event.data);
    });
    active.recorder.addEventListener("stop", () => {
      if (recording !== active) return;
      const format = active.recorder.mimeType.startsWith("audio/mp4") ? "m4a" : "webm";
      const file = new File(chunks, `麦克风录音.${format}`, { type: active.recorder.mimeType });
      closeRecording();
      if (!file.size || file.size > maxAudioBytes) {
        notice("voice-notice", "录音为空或超过 10 MiB，请重新录制。", "error");
        return;
      }
      setAudioInput(file);
      notice("voice-notice", "录音已就绪，可以转写。", "success");
    });
    active.recorder.addEventListener("error", () => {
      if (recording !== active) return;
      closeRecording();
      notice("voice-notice", "录音失败，请重试或选择音频文件。", "error");
    });
    active.recorder.start();
    active.waiting = false;
    active.timer = setTimeout(stopRecording, maxRecordingMs);
    byId("record-label").textContent = "停止录音";
    notice("voice-notice", "正在录音，到达时间上限将自动停止。");
    syncControls();
  } catch (error) {
    if (recording !== active) return;
    closeRecording();
    const denied = ["NotAllowedError", "SecurityError"].includes(error.name);
    const message = denied ? "麦克风权限未获授权。可在浏览器站点设置中允许麦克风，或选择音频文件。" : "无法打开麦克风，请检查设备或选择音频文件。";
    notice("voice-notice", message, "error");
  }
});

byId("transcribe").addEventListener("click", () => {
  if (!audioInput || recording || pending.has("question")) return;
  const formData = new FormData();
  formData.set("file", audioInput);
  perform("voice", "voice-notice", "正在转写录音…", async (current) => {
    const response = await request("/mobile/speech/transcriptions", { method: "POST", formData });
    if (!current()) return;
    if (!response.text?.trim()) throw new Error("未识别到语音，请重新录制或输入文字。");
    byId("question-text").value = response.text;
    notice("voice-notice", "转写完成。可编辑问题内容后再提交。", "success");
  });
});

byId("question-point").addEventListener("change", () => { manualQuestionPoint = true; });

function clearAnswer() {
  answer = null;
  byId("answer-result").hidden = true;
  byId("answer-status").textContent = "";
  byId("answer-text").textContent = "";
  renderSources([]);
  clearAudio(byId("answer-audio"));
  notice("answer-audio-notice");
}

function renderSources(sources) {
  const entries = sources.map((source) => {
    const entry = createNode("li");
    const title = createNode("button", source.title, "source-link");
    title.type = "button";
    title.addEventListener("click", () => {
      showView("knowledge");
      if (!pending.has("document-detail")) selectDocument(source.document_id);
    });
    entry.append(title, createNode("p", source.excerpt));
    return entry;
  });
  byId("source-list").replaceChildren(...entries);
  byId("answer-sources").hidden = !entries.length;
}

byId("question-form").addEventListener("submit", (event) => {
  event.preventDefault();
  if (pending.has("question") || pending.has("voice") || pending.has("answer-audio")) return;
  const message = inputText("question-text");
  if (!message) {
    notice("question-notice", "请输入问题内容。", "error");
    byId("question-text").focus();
    return;
  }
  const pointId = byId("question-point").value;
  const json = pointId ? { message, point_id: pointId } : { message };
  clearAnswer();
  perform("question", "question-notice", "正在检索资料并回答…", async (current) => {
    const response = await request("/mobile/chat", { method: "POST", json });
    if (!current()) return;
    answer = response;
    badge(byId("answer-status"), ...(answerLabels[answer.status] ?? [answer.status, "neutral"]));
    byId("answer-text").textContent = answer.reply;
    renderSources(answer.sources);
    byId("answer-result").hidden = false;
    byId("play-answer").hidden = !answer.reply;
    notice("question-notice");
  });
});

byId("play-answer").addEventListener("click", () => {
  if (!answer?.reply) return;
  perform("answer-audio", "answer-audio-notice", "正在合成答复语音…", async (current) => {
    await loadAudio("answer-audio", "answer-audio-notice", current, () => synthesize(answer.reply));
  });
});

buildProviderRows();
syncControls();
