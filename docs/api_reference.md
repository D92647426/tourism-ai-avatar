# 首版接口与联调协作

契约版本 `0.2.0`。App 路径、字段和示例见 [手机端 OpenAPI](../contracts/mobile-v1.openapi.yaml)。本页用于认领负责方，登记字段匹配、接口需求和实测问题。

## 提供接口

### 健康检查和手机 API

| 编号 | 方法与路径 | 输入与结果 | 状态 |
| --- | --- | --- | --- |
| OPS-01 | `GET /healthz` | 返回 `200` 和 `{"status":"ok"}` | 已实现 |
| MOB-01 | `GET /api/v1/mobile/points` | 列出已发布点位的 ID 和名称，供手动选择 | 已实现 |
| MOB-02 | `POST /api/v1/mobile/geofences/match` | WGS84 经纬度和 `accuracy_m` → `matched`、`outside` 或 `inaccurate` | 已实现 |
| MOB-03 | `GET /api/v1/mobile/points/{point_id}/narration` | 标题、讲解稿、动作及同源 `audio_url` | 已实现 |
| MOB-04 | `POST /api/v1/mobile/chat` | `message` 和可选 `point_id` → `status`、`reply` 和 `sources` | 已实现 |
| MOB-06 | `GET /api/v1/mobile/points/{point_id}/narration/audio` | 读取当前已发布讲解稿，合成并返回 `audio/wav` | 已实现 |
| MOB-07 | `POST /api/v1/mobile/speech/transcriptions` | `multipart/form-data` 的 `file` → `{"text":"…"}` | 已实现 |
| MOB-08 | `POST /api/v1/mobile/speech/synthesize` | 提交 `{"text":"…"}`，合成并返回 `audio/wav` | 已实现 |

- 手机 Base URL 填电脑的实际地址，例如 `http://192.168.1.20:8000`。业务路径已带 `/api/v1`，返回的音频地址相对于同一 Base URL。请求和响应使用 `snake_case`。应用错误结构为 `{"code":"…","message":"…"}`。
- 围栏命中才提供 `point_id`。定位误差大于 50 米回 `inaccurate`。读到已下架或失效点位时回 `404 POINT_NOT_FOUND`。从问答收到此错误后，可以清空当前点位再提交提问。
- `answered` 的文字与引用原文对应，`out_of_scope` 表示非旅游问题，`no_answer` 表示缺乏资料。三类都为 HTTP `200`。问答依赖暂不可用回 `503 CHAT_UNAVAILABLE`。
- ASR 接受不超过 30 秒及 10 MiB 的 WAV、M4A 或 WebM 录音。超限、静音或解码失败返回对应的业务错误。语音服务不可用时，讲解/问答文字仍可展示，语音单独重试。
- 真实接口随服务启动可测。Prism 可按 OpenAPI 切换 JSON 示例。动态语音、SQLite 变更和真实模型效果用后端验收。[运行与验收说明](../README.md#检查和联调)

### PC 管理端

登录获取 `access_token`，其他接口使用 `Authorization: Bearer <token>`。令牌过期或无效回 `401`。用 `GET /docs` 可打开完整的 Swagger 页面。

| 编号 | 方法与路径 | 输入和结果 |
| --- | --- | --- |
| ADM-01 | `POST /api/v1/admin/auth/login` | `username`、`password` 换取令牌与有效期 |
| ADM-02 | `GET` / `POST /api/v1/admin/points` | 列表 / 创建未发布点位，字段包括名称、坐标、半径和优先级 |
| ADM-03 | `GET` / `PUT /api/v1/admin/points/{point_id}` | 读取点位详情 / 携带当前 `revision` 更新位置和 `published` |
| ADM-04 | `PUT /api/v1/admin/points/{point_id}/narration` | 携带点位的 `revision` 更新 `title`、`text` 和可空 `motion` |
| ADM-05 | `GET` / `POST /api/v1/admin/knowledge/documents` | 列表 / 用标题、正文、来源和关联点位新建资料 |
| ADM-06 | `GET` / `PUT` / `DELETE /api/v1/admin/knowledge/documents/{document_id}` | 读取 / 用返回的 `revision` 更新 / 删除知识条目 |
| ADM-08 | `POST /api/v1/admin/knowledge/reindex` | 按当前向量配置重建全部索引，返回 `indexed` |
| ADM-09 | `GET /api/v1/admin/providers`、`POST /api/v1/admin/providers/{capability}/check` | 获取模型设置、`has_key` 和索引状态；支持提交配置草稿试跑模型，模型留空时校验列表接口 |
| ADM-10 | `DELETE /api/v1/admin/auth/session` | 撤销当前令牌，返回 `204` |
| ADM-11 | `PUT /api/v1/admin/providers/{capability}` | 用 `base_url`、`model`、`revision` 及可选的 `api_key`、语音 `protocol` 和 `voice` 保存本机配置，后续请求使用新模型 |
| ADM-12 | `POST /api/v1/admin/providers/{capability}/models` | 用已有配置或草稿查询供应商，返回 `items` 中的模型 `id`；供应商无列表时返回 `MODEL_LIST_UNAVAILABLE` |

保存点位或讲解时返回新的 `revision`。旧版本返回 `409 EDIT_CONFLICT`，编辑器可重新打开对应点位读取新数据。

模型能力取 `chat`、`embedding`、`asr` 或 `tts`。保存模型配置也校验修订号。测试和查询模型时保留原生效配置，填写新 Base URL 时需要该地址的 Key。API Key 只接收写入，提交新 Key 使用本机管理地址或 HTTPS。向量地址或模型变更后可用 ADM-08 重建索引。[模型配置](model-configuration.md#在管理端选择模型)

## 接口匹配

| 场景 | 对应接口 | 双方需要核对 | 调用方 / 服务端负责人 | 状态与联调证据 |
| --- | --- | --- | --- | --- |
| 手机连电脑 | OPS-01 | App 可设置 Base URL，真机访问健康检查 | 待认领 / 待认领 | 待真机 |
| 进点及手动播放 | MOB-01、MOB-02、MOB-03、MOB-06 | 坐标、点位 ID、讲解音频的相对路径 | 待认领 / 待认领 | 待真机 |
| 语音问答 | MOB-07、MOB-04、MOB-08 | 上传格式、转写文本、问答状态和 WAV | 待认领 / 待认领 | PC 已通过真实云验收，待手机联调 |
| PC 发布内容 | ADM-01～ADM-06、ADM-08～ADM-12 | 登录、上下架、知识索引和手动模型配置 | 服务端与 PC 管理端 | 由浏览器和接口测试验收 |
| 新增场景 | 待填写 | 待填写 | 待认领 / 待认领 | 待填写 |

## 接口需求

| 编号 | 提出方 | 场景与验收 | 对应接口 | 负责人和进度 |
| --- | --- | --- | --- | --- |
| REQ-API-01 | 手机端 / 管理端 | 用同一实地点核对 SDK 坐标和围栏匹配 | MOB-02、ADM-02 | 待真机 |
| REQ-API-02 | 手机端 | 核对默认说话动作、讲解字幕与音频联动 | MOB-03、MOB-06 | 待真机 |
| REQ-API-03 | 项目组 | 确认录音上传、转写、问答、返回 WAV 的闭环 | MOB-04、MOB-07、MOB-08 | 服务端已覆盖接口回归 |
| REQ-API-04 | 服务端 / 管理端 | 用实际场地资料替换演示资料并复测 | MOB-02～MOB-04、ADM-02～ADM-06 | 待录入 |
| 待分配 | 待填写 | 场景、预期行为和验收方式 | 待填写 | 待认领 |

## 问题接口

| 问题编号 | 接口和环境 | 复现请求 | 实际与期望 | 跟进人与状态 | 修复与复测 |
| --- | --- | --- | --- | --- | --- |
| 待分配 | 接口号、App 版本、服务端提交、网络环境 | 方法、路径和脱敏请求 | HTTP 状态、业务状态及期望 | 待认领 | Issue、PR 或复测记录 |

接口变更随 PR 更新 OpenAPI、示例和匹配记录。联调完成后注明实测版本和结果。
