# 模型连接与本地凭据

## 在管理端选择模型

在运行后端的电脑上打开本机管理地址，进入 **服务诊断**，找到要调整的一项服务并点 **配置**。问答、向量化、语音识别和语音合成可以各用自己的 Base URL、API Key 和模型。

1. 填写 Base URL 和 API Key。只修改同一地址上的模型时，API Key 可留空沿用。语音服务还可以选择接口协议，合成服务可指定音色。
2. 点 **获取可用模型**，从返回的模型 ID 中选择。兼容网关使用 `/models`，百炼使用自己的模型列表接口。也可以直接输入模型 ID。[OpenAI 模型列表](https://developers.openai.com/api/reference/resources/models/methods/list) · [百炼模型列表](https://help.aliyun.com/zh/model-studio/list-models)
3. 点 **测试连接**。模型 ID 已填写时会实际试跑所选能力；模型 ID 留空时会校验列表接口和凭据。点 **保存** 后，新配置立即用于后续请求。

管理端保存的配置优先生效。输入新的 API Key 时使用本机管理地址或 HTTPS。远端模型的 Base URL 使用 HTTPS，本机和 Docker Desktop 的本机网关可以使用 HTTP。Key 加密存入本地 SQLite，管理界面和查询接口只返回凭据是否已配置。备份已保存的模型配置时，应同时保留数据卷中的 `tourism.sqlite3` 和 `model-profiles.key`。

向量 Base URL 或模型 ID 改变时，在 **知识库** 点 **重新索引**，让资料使用新模型生成的向量参与问答。

## 在阿里云百炼获取连接信息

1. 登录百炼控制台，选择 **华北 2（北京）**。首次使用时开通模型服务。API Key、业务空间、接入域名和模型权限应属于同一地域。[百炼控制台](https://bailian.console.aliyun.com/) · [北京地域接入信息](https://help.aliyun.com/zh/model-studio/beijing-access-information)
2. 打开 **业务空间管理**，找到演示用空间，从 **Workspace ID** 列复制其 ID，或从 **API Host** 列复制空间域名。项目只需要 Workspace ID 或 Base URL。[北京业务空间管理](https://bailian.console.aliyun.com/cn-beijing?tab=globalset) · [Workspace ID 获取说明](https://help.aliyun.com/zh/model-studio/obtain-the-app-id-and-workspace-id)
3. 打开 **API Key**，选择该地域和业务空间并创建 Key。使用自定义模型权限时，给 Key 授权实际要调用的模型。同一业务空间中，一个已获四个模型调用权限的 Key 可以用于全部能力。分别配置时，为每项能力准备对应的 Key。新 Key 的完整值通常只在创建时显示一次，可以立即粘贴进下方的隐藏提示。[百炼 API Key 页面](https://bailian.console.aliyun.com/?apiKey=1) · [API Key 官方说明](https://help.aliyun.com/zh/model-studio/get-api-key)

| 能力 | 默认模型 | Base URL 路径 | 隐藏提示 |
| --- | --- | --- | --- |
| 问答 | `qwen-plus` | `/compatible-mode/v1` | `Chat API key` |
| 向量化 | `text-embedding-v4` | `/compatible-mode/v1` | `Embedding API key` |
| 语音识别 | `qwen3-asr-flash` | `/compatible-mode/v1` | `Speech recognition (ASR) API key` |
| 语音合成 | `qwen-audio-3.1-tts-flash` | `/api/v1` | `Speech synthesis (TTS) API key` |

北京业务空间专属 Base URL 使用 `https://WORKSPACE_ID.cn-beijing.maas.aliyuncs.com` 加表中的路径。使用其他地域或供应商时，填写对应服务的完整 Base URL 和模型名。服务端会追加 API 操作路径。百炼 ASR 和 TTS 的协议默认分别为 `dashscope_chat` 和 `dashscope_tts`，默认音色为 `longanhuan_v3.1`。实际提供 `/audio/transcriptions` 或 `/audio/speech` 的兼容网关可将对应协议设为 `openai_audio` 并调整模型与音色。[百炼 Base URL 总览](https://help.aliyun.com/zh/model-studio/base-url) · [百炼 ASR API](https://help.aliyun.com/zh/model-studio/qwen-asr-api-reference) · [百炼 TTS HTTP API](https://help.aliyun.com/zh/model-studio/qwen-audio-tts-http-api)

## 在 Windows 保存凭据

用日常运行 Docker Desktop 的 Windows 账号，在仓库根目录打开 PowerShell。同一个 Key 用于四项能力时运行以下命令。使用独立 Key 时，省略 `-SharedModelKey`。

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\configure-secrets.ps1 -SharedModelKey
```

在隐藏提示里粘贴用于启动配置的 API Key，再输入自设的管理端登录密码。重新运行脚本可更新启动凭据。单项直接按 Enter 会保留已有值，也可以跳过暂未配置的项。凭据通过隐藏提示或本机管理端输入，避免粘贴到聊天、命令参数、`.env` 或共享日志。

脚本使用 Windows DPAPI 将凭据加密到 `%LOCALAPPDATA%\TourismAiAvatar\secrets.json`，由当前 Windows 用户在这台电脑上解密。启动时，Docker Compose 从一次性的子进程环境接收凭据，应用从容器内 `/run/secrets` 读取。Windows 上的仓库、`.env` 和构建镜像只包含非密钥设置。运行时文件由 Docker 管理，拥有本机 Docker 管理权限的用户能读取这些文件。[Docker Compose Secrets](https://docs.docker.com/reference/compose-file/secrets/)

## 填写非密钥配置并启动

密钥设置脚本会在缺少 `.env` 时从 [配置样例](../.env.example) 复制一份，已有文件会保留。用文本编辑器打开 `.env`，将四个 `WORKSPACE_ID` 占位符替换为业务空间 ID，或逐项填写完整 Base URL。默认登录名为 `admin`，需要修改时填写 `APP_ADMIN_USERNAME`。模型名、协议和音色按连接信息填写。

启动 Docker Desktop 后，在同一账号下运行。

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\start.ps1
```

打开启动脚本显示的管理端地址。默认地址为 `http://127.0.0.1:8000/admin/`。用 `.env` 中的用户名和在隐藏提示里设置的密码登录，在管理端逐项验证连接并体验语音和问答。模型调用会按服务商规则计量。[百炼模型调用计费](https://help.aliyun.com/zh/model-studio/model-pricing)

更新启动配置的密钥后重新运行启动脚本，容器会重建并使用现有的 SQLite 数据卷。通过管理端保存的配置在该数据卷内优先生效。运行 `docker compose down` 可停止服务。需要用同一局域网的手机访问时，按仓库说明设置绑定地址后重新运行启动脚本。[手机连电脑](../README.md#手机连电脑)
