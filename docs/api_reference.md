# 首版接口与联调协作

契约版本 `0.1.0`，状态为首版草案。手机端字段和示例以 [OpenAPI 契约](../contracts/mobile-v1.openapi.yaml) 为准。后端、手机端和管理端在下表认领负责人，联调通过后补上提交号或测试记录。

## 提供接口

### 服务状态与手机 App

| 编号 | 方法与路径 | 调用与结果 | 状态 |
| --- | --- | --- | --- |
| OPS-01 | `GET /healthz` | 验证电脑或手机能访问服务。返回 `200` 和 `{"status":"ok"}` | 已实现 |
| MOB-01 | `GET /api/v1/mobile/points` | 列出已发布的点位 ID 和名称，供手机手动播放 | 草案 |
| MOB-02 | `POST /api/v1/mobile/geofences/match` | 上报 WGS84 经纬度和精度（米），获得 `matched`、`outside` 或 `inaccurate` | 草案 |
| MOB-03 | `GET /api/v1/mobile/points/{point_id}/narration` | 取得预写标题、讲解稿、音频地址和动作提示。音频与动作字段可以为 `null` | 草案 |
| MOB-04 | `POST /api/v1/mobile/chat` | 提交 `message` 和可选 `point_id`，获得答复、状态和来源 | 草案 |
| MOB-05 | `GET /api/v1/media/{asset_id}` | 播放已发布的预录 MP3，地址由 MOB-03 下发 | 草案，可选 |

- App 的 Base URL 形如 `http://192.168.1.20:8000`，按演示电脑的实际地址填写。业务路径自带 `/api/v1`。JSON 字段使用 `snake_case`，应用错误统一为 `{"code":"…","message":"…"}`。健康检查实现见 [服务端入口](../backend/main.py#L6-L9)。
- MOB-02 中 `matched` 带有 `point_id`。`outside` 和 `inaccurate` 的 `point_id` 都是 `null`，App 可分别处理离开范围和定位漂移。50 米阈值、重叠点位优先级与停留去重见 [首版规划](project-plan.md#游客走进讲解范围)。
- MOB-03 的 `audio_url` 相对 App 的 Base URL。为空或播放失败时走本机 TTS。`motion` 为空或手机资源未识别时播放默认说话动作。
- MOB-04 的 `answered`、`out_of_scope`、`no_answer` 都是 HTTP `200`。`answered` 带来源，另外两种的 `sources` 是空数组。如果 App 传入已下架的 `point_id` 收到 `404 POINT_NOT_FOUND`，可清空点位后重试提问。`422 INVALID_REQUEST` 提示修正输入，`503 CHAT_UNAVAILABLE` 提示稍后重试。

### PC 管理端

以下路径是管理端与服务端的首版对接草案。管理员登录后使用 Bearer Token 调用管理接口，登录失败或令牌失效返回 `401`。新增返回 `201`，查询与更新返回 `200`，删除成功返回 `204`。

| 编号 | 方法与路径 | 首版输入和结果 | 状态 |
| --- | --- | --- | --- |
| ADM-01 | `POST /api/v1/admin/auth/login` | `username`、`password` 换取 `access_token` 和 `expires_in_s` | 草案 |
| ADM-02 | `GET` / `POST /api/v1/admin/points` | 列表 / 创建点位，含 `name`、`latitude`、`longitude`、`coordinate_system`、`radius_m`、`priority`。新点位默认未发布 | 草案 |
| ADM-03 | `GET` / `PUT /api/v1/admin/points/{point_id}` | 读取包含讲解的点位详情 / 更新位置和 `published`。发布前校验讲解正文 | 草案 |
| ADM-04 | `PUT /api/v1/admin/points/{point_id}/narration` | 更新 `title`、`text`、可空 `motion`、可空 `audio_asset_id`，返回保存后的讲解 | 草案 |
| ADM-05 | `GET` / `POST /api/v1/admin/knowledge/documents` | 列出资料 / 用 `title`、`body`、可选 `source_url` 和 `point_ids` 创建并索引资料 | 草案 |
| ADM-06 | `GET` / `PUT` / `DELETE /api/v1/admin/knowledge/documents/{document_id}` | 读取正文 / 替换正文与索引 / 删除正文和对应索引 | 草案 |
| ADM-07 | `POST /api/v1/admin/media` | `multipart/form-data` 上传 `file`，返回预录 MP3 的 `asset_id` | 草案，可选 |

## 接口匹配

| 场景 | 对应接口 | 双方要核对 | 调用方 / 服务端负责人 | 状态与联调证据 |
| --- | --- | --- | --- | --- |
| 手机连电脑 | OPS-01 | App 可配置 Base URL，真机可访问 `/healthz` | 手机端 / 服务端 | 客户端已接入，待真机 |
| 进点、离开、手动播放 | MOB-01 ～ MOB-03 | 点位 ID、坐标与精度、播放去重、权限拒绝后的手动入口 | 手机端 / 服务端 | 客户端通过契约测试，待服务端业务接口 |
| 数字人播报 | MOB-03、MOB-05 | `text`、`audio_url`、`motion` 与手机素材、TTS 的映射 | 手机端 / 服务端 | 首版走设备 TTS，预录 MP3 待接入 |
| 问答、拒答、资料不足 | MOB-04 | `message`、可选 `point_id`、三种 `status`、来源列表、网络错误提示 | 手机端 / 服务端 | 客户端通过 OpenAPI 示例联调，待真实 RAG |
| PC 发布内容 | ADM-01 ～ ADM-07 | 核对点位、讲解、知识条目的保存与生效，以及可选的音频上传 | 待认领 / 待认领 | 待确认 |
| 新增场景 | 待填写 | 待填写 | 待认领 / 待认领 | 待填写 |

## 接口需求

| 需求编号 | 提出方 | 场景和验收 | 关联接口 | 优先级 | 负责人和进度 |
| --- | --- | --- | --- | --- | --- |
| REQ-API-01 | 手机端 / 管理端 | 用同一实地点位核对两端坐标，确认 SDK、转换位置和真机进入范围的结果 | MOB-02、ADM-02 | 首版 | 待认领 |
| REQ-API-02 | 手机端 | 确认第一批动作名称和默认动作，拿示例讲解验证字幕、语音和动作同步 | MOB-03 | 首版 | 待认领 |
| REQ-API-03 | 手机端 | 确认设备语音转写和 TTS 能力，记录是否需要新增服务端语音接口 | MOB-03、MOB-04 | 待评估 | 待认领 |
| REQ-API-04 | 服务端 / 管理端 | 选定演示场地，准备两个点位、两份讲解和一批带来源的问答资料 | MOB-02 ～ MOB-04、ADM-02 ～ ADM-06 | 首版 | 待认领 |
| 待分配 | 待填写 | 写明使用场景、期望字段或行为、怎样验收 | 待填写 | 待评估 | 待认领 |

## 问题接口

| 问题编号 | 接口和环境 | 复现请求 | 实际结果、期望结果 | 跟进人和状态 | 修复与复测 |
| --- | --- | --- | --- | --- | --- |
| 待分配 | 接口编号、App 版本、服务端提交和网络环境 | 方法、路径、去除凭据及真实定位的请求 | HTTP 状态、业务状态、预期行为 | 待认领 | Issue、PR 或复测记录 |

当前表格预留给实际联调问题。发生不一致时关联对应需求或 GitHub Issue。接口变更在同一个 PR 更新 OpenAPI、请求示例及受影响的匹配行，手机端复测后可以把状态标为 `已联调`。

| 客户端验证记录 | 位置 |
| --- | --- |
| 位置授权、演示点位、安装和服务联调 | [燕小北 Android 客户端](../android/README.md#启动与演示) |
| 原生桥请求范围及 WGS84 进入/离开检查 | [Android 通道](../android/app/src/main/java/com/guide/lingshan/CampusLanBridge.kt#L85) · [客户端定位](../android/campus-web/js/campus-server-guide.js#L5) |

## 模拟联调

在装有 Node.js 的电脑上，从仓库根目录启动 Prism。默认监听本机，供同网手机连接时可以在命令末尾追加 `-h 0.0.0.0`，并将 App 的端口设为 `4010`。[Prism 模拟文档](https://github.com/stoplightio/prism/blob/main/docs/guides/01-mocking.md)

```powershell
npx --yes @stoplight/prism-cli@5.14.2 mock contracts/mobile-v1.openapi.yaml
```

在另一个 PowerShell 终端请求示例。可把 `example=no_answer` 换成 `example=answered` 或 `example=out_of_scope`。

```powershell
$body = @{ message = '花园开放到几点？'; point_id = 'demo-pavilion' } | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri 'http://127.0.0.1:4010/api/v1/mobile/chat' `
  -ContentType 'application/json; charset=utf-8' -Body $body `
  -Headers @{ Prefer = 'example=no_answer' }
```

MOB-02 可用同一请求体加 `Prefer: example=matched`、`example=outside` 或 `example=inaccurate`。Prism 选择固定响应示例，定位计算、音频文件与 RAG 结果由真实服务完成后做验收。
