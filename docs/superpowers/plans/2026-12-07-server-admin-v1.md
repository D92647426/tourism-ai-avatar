# 数字人旅游助手完整交付方案

已确认方案 · 服务端与 PC 管理端 · 2026-12-07

## 交付目标

交付一套可在电脑上通过 Docker Compose 运行的服务端和 PC 管理网页。填好云 API 配置后，管理员可以发布点位和讲解、维护知识库，并在 PC 浏览器直接体验语音问答和定点讲解。手机 App 作为外部接口调用方，通过 OpenAPI 获取相同能力。

| 使用场景 | 实际行为 |
| --- | --- |
| 定点讲解 | 管理员录入并发布讲解稿。客户端提交位置，服务端匹配已发布围栏，再提供讲解正文和语音地址。访问语音地址时按当前讲解稿现场合成。 |
| 语音提问 | 游客说话 → 服务端语音转文字（ASR）→ RAG 检索和回答 → 服务端文字转语音（TTS）。客户端可以显示转写、回答和资料来源，并播放语音。 |
| 文字提问 | 直接把输入交给同一套 RAG 问答，也可以朗读回答。 |
| PC 管理 | 管理员登录后配置点位、范围、讲解稿、动作提示、知识条目和资料来源。体验页支持录音或选择音频文件、模拟到点、发问和播放。 |

讲解内容以预写文字存储。语音识别负责把游客录音转成问题，语音合成负责朗读讲解和回答，两项能力均由服务端调用云 API 提供。

## 云端模型与连接方式

默认接入阿里云百炼北京地域，用下面四个模型跑通中文演示。每项能力单独配置 Base URL、API Key 和模型，可以共用凭据，也可以连接不同供应商。换接供应商时核对对应接口协议和模型权限。

| 能力 | 建议默认模型 | 上游接口 |
| --- | --- | --- |
| 问答生成与范围判断 | `qwen-plus` | OpenAI 兼容 `POST /chat/completions`。[百炼 Chat 接口](https://help.aliyun.com/zh/model-studio/compatibility-of-openai-with-dashscope) |
| 文档及问题向量化 | `text-embedding-v4` | OpenAI 兼容 `POST /embeddings`，默认 1024 维。[百炼向量化 API](https://help.aliyun.com/zh/model-studio/text-embedding-synchronous-api) |
| 短录音转写（ASR） | `qwen3-asr-flash` | 百炼兼容 `POST /chat/completions`，用 `input_audio` 提交音频。[百炼 ASR API](https://help.aliyun.com/zh/model-studio/qwen-asr-api-reference) |
| 文字转语音（TTS） | `qwen-audio-3.1-tts-flash`，默认音色 `longanhuan_v3.1` | 百炼原生 HTTP `POST /services/audio/tts/SpeechSynthesizer`。[百炼语音合成指南](https://help.aliyun.com/zh/model-studio/non-realtime-tts-user-guide) |

服务端使用四组配置。百炼示例中的 `WORKSPACE_ID` 需要替换为每个账号实际使用的工作空间 ID。配置里可直接粘贴供应商提供的 Base URL。Key 和管理员密码通过隐藏提示录入并使用 Windows DPAPI 加密保存，启动时由 Docker Secrets 交给后端。管理界面显示连接状态和失败原因。[模型配置与凭据保存](../../model-configuration.md)

```dotenv
CHAT_BASE_URL=https://WORKSPACE_ID.cn-beijing.maas.aliyuncs.com/compatible-mode/v1
CHAT_MODEL=qwen-plus

EMBEDDING_BASE_URL=https://WORKSPACE_ID.cn-beijing.maas.aliyuncs.com/compatible-mode/v1
EMBEDDING_MODEL=text-embedding-v4

ASR_BASE_URL=https://WORKSPACE_ID.cn-beijing.maas.aliyuncs.com/compatible-mode/v1
ASR_MODEL=qwen3-asr-flash
ASR_PROTOCOL=dashscope_chat

TTS_BASE_URL=https://WORKSPACE_ID.cn-beijing.maas.aliyuncs.com/api/v1
TTS_MODEL=qwen-audio-3.1-tts-flash
TTS_VOICE=longanhuan_v3.1
TTS_PROTOCOL=dashscope_tts
```

问答和向量接入兼容协议。对语音也提供协议选项，覆盖表中两个百炼接口，以及实际支持 `/audio/transcriptions` 或 `/audio/speech` 的兼容网关。服务端读取供应商返回的合成结果，再从项目自己的接口返回 WAV。[OpenAI Audio API](https://platform.openai.com/docs/api-reference/audio)

## 服务端接口

管理端 API 覆盖登录、点位、讲解和知识条目的维护。讲解表单保存标题、正文和动作提示，发布后由对应点位使用。联调以 [接口协作表](../../api_reference.md) 和 [OpenAPI 契约](../../../contracts/mobile-v1.openapi.yaml) 为准。

| 用途 | App 使用的接口 | 输入和输出 |
| --- | --- | --- |
| 连通和列表 | `GET /healthz`、`GET /api/v1/mobile/points` | 返回进程状态或已发布点位列表，支持手动选点 |
| 定位匹配 | `POST /api/v1/mobile/geofences/match` | 接收 WGS84 位置和精度，返回是否命中及点位 ID |
| 预写讲解 | `GET /api/v1/mobile/points/{point_id}/narration` | 返回正文、动作提示和同源 `audio_url` |
| 讲解语音 | `GET /api/v1/mobile/points/{point_id}/narration/audio` | 对已发布讲解按稿合成，返回 `audio/wav` |
| 录音转写 | `POST /api/v1/mobile/speech/transcriptions` | `multipart/form-data` 上传 `file`，返回 `{"text":"…"}` |
| RAG 问答 | `POST /api/v1/mobile/chat` | 接收 `message` 和可选 `point_id`，返回 `status`、`reply`、`sources` |
| 答复播报 | `POST /api/v1/mobile/speech/synthesize` | 接收 `{"text":"…"}`，现场合成并返回 `audio/wav` |

移除旧草案中的预录媒体上传和读取路径，用讲解语音路径作为 `audio_url`。语音识别接收常见的 WAV、M4A 和 WebM 录音，首版按单条最多 30 秒、10 MiB 验收，解码后按接口需要转换。语音 API 对格式、尺寸、静音和供应商错误给出可识别的错误。合成失败时体验页仍展示讲解或回答文字，可重新请求语音。

## RAG 实现

- **知识库入库。** 从管理端保存中文正文、标题、来源和可选关联点位。服务端切分正文，调用向量 API，SQLite 一起保存正文、切片、向量和模型标识。内容和索引在同一事务生效，索引失败时保留上一次成功版本。删除后，新查询即排除对应切片。
- **检索。** 对问题向量化，在本机 SQLite 保存的向量上做余弦相似度排序。当前点位用于优先匹配相关资料，通用资料仍参与搜索。用演示问题校准相似度阈值，再从合格片段中取至多三段。更改向量模型时从原始正文重建索引。
- **回答。** 有已发布点位时，生成模型可用点位名称辅助理解录音。模型按旅游范围和检索证据返回结构化结果，服务端校验答复用语和引用来自检索原文。有证据时回 `answered`，与旅游无关时回 `out_of_scope`，旅游问题资料不足时回 `no_answer`。这三种状态都用 HTTP `200`。供应商或索引不可用时回 HTTP `503`，客户端显示可重试提示。
- **数据边界。** 本地数据库存点位、讲解、知识库和索引。向量服务接收需要向量化的文本，生成服务接收问题与候选资料，语音服务接收录音或待朗读文字。录音用于当次转写，客户端坐标用于当次匹配，业务日志记录请求编号、耗时和错误类别。

## 使用与交付

- 交付物包含 FastAPI 服务、SQLite 持久卷、同源 PC 管理网页、Docker Compose、无凭据的 `.env.example`、启动说明、示例数据和更新后的 OpenAPI。Docker 容器需要能访问所配置的云 API。模型推理和语音处理通过这些 API 完成。
- 首次完成模型和管理员配置后，执行 `powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\start.ps1`，打开 `http://localhost:8000/admin/`。初始化预置两个演示点位、讲解稿和一组带出处的示例资料。浏览器录音在本机地址使用并请求麦克风权限，也可选择本地录音文件。[浏览器录音权限说明](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getUserMedia)
- 管理端提供一次小请求验证各项云配置，显示连接或索引问题。演示数据初始化可重试，避免重复导入和覆盖管理员已编辑的条目。需要外部 App 联调时，使用既有的局域网启动方式。[仓库启动说明](../../../README.md#手机连电脑)
- 按 Superpowers 做测试先行、实现和评审。开发中可独立验证各模块，整套流程通过验收后一并交付。合入 PR 同步提交接口契约、PC 操作说明和脱敏验收记录。[协作约定](../../../CONTRIBUTING.md)

## 一次性交付的验收标准

| 验收项 | 预期结果 |
| --- | --- |
| 发布并播放讲解 | PC 创建或编辑点位，模拟坐标匹配后取得当前讲解文字，浏览器能播放云端合成的语音。改稿后播放新稿，下架后点位退出匹配且旧语音地址返回 `404`。 |
| 录音问答 | 在 PC 说出“从展亭怎么去花园”，经历真实 ASR、向量检索、生成和 TTS。页面显示可核对的转写、回答及资料来源，能播放回答。 |
| 资料边界 | 实测覆盖有资料、旅游问题无资料、非旅游问题三类。缺少依据和拒答的响应没有来源，答复来源能定位到实际入库资料。 |
| 知识库更新 | 管理端改写一条资料后，新请求读取新资料。删除后排除对应引用。向量 API 故障时保留已生效版本。 |
| 失败处理 | 静音或坏录音有可理解提示，供应商失败时返回对应的错误。TTS 失败仍可看文字。四项配置可分别测试，响应和日志不回显凭据。 |
| 启动与持久化 | 在干净环境填写配置后，用同一个启动命令能打开管理端并跑完演示。重建容器后仍能读到发布内容及知识索引。 |
| 接口交接 | 提供更新的 OpenAPI、去敏请求示例及返回值。用 PC 浏览器和请求脚本验收真实服务，自动回归用受控供应商响应验证错误和边界。 |
