# 数字人旅游助手

服务端处理园区定位匹配、预写讲解、语音识别、带来源的 RAG 问答和语音合成。PC 管理端可以配置点位、发布讲解及维护知识库，并可独立体验完整导览链路。手机 App 通过同一套 API 接入。

## Windows 启动

首次启动先准备四项云服务的 Base URL、模型名和 API Key，以及一个本机管理员密码。按照 [模型配置与凭据保存](docs/model-configuration.md) 完成隐藏录入和非密钥设置。安装并启动 Docker Desktop，在仓库根目录运行。

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\start.ps1
```

打开 [PC 管理端](http://127.0.0.1:8000/admin/)。默认用户名为 `admin`，密码是在隐藏录入时设置的值。没有设置自定义端口时，[健康检查](http://127.0.0.1:8000/healthz) 返回 `{"status":"ok"}`，[Swagger UI](http://127.0.0.1:8000/docs) 可以测试实际 API。

在管理端 **服务诊断** 可以为问答、向量、识别和合成分别填写 Base URL 和 API Key、获取模型并测试。保存后使用新的配置。[在管理端选择模型](docs/model-configuration.md#在管理端选择模型)

在 **导览体验** 选取示例展亭并模拟到点，点击播放讲解。再录入“从展亭怎么去花园？”的语音或文字，查看回答和来源，点击播放回复。浏览器录音需要本机地址上的麦克风权限。

开启 `APP_DEMO_DATA` 的首次启动会创建两个示例点位和演示资料，并在后台初始化索引。在 **服务诊断** 看到“索引可用”后可以尝试示例问答。更换向量模型时，可在 **知识库** 执行重新索引。仓库内的语音校验样本由 eSpeak NG 根据项目自写示例问句合成，用于验证转写连接。

SQLite 保存在 Docker 命名卷，正常停止或重建容器可以保留数据。停止用 `docker compose down`。

## 手机连电脑

电脑和手机连接同一个可信局域网。在项目 `.env` 中设置 `API_BIND_HOST=0.0.0.0`，然后用同一启动命令重新启动。运行 `ipconfig` 找到联网网卡的 IPv4，将 App 的 Base URL 填为 `http://电脑IPv4:8000`。先用手机浏览器打开对应地址的 `/healthz`。如果电脑通而手机不通，检查 Windows 私有网络入站规则及 Wi-Fi 设备隔离。

如果手机浏览器可以访问，App 仍连接失败，请核对测试包的 HTTP 配置和局域网访问权限。[Android 网络安全配置](https://developer.android.com/privacy-and-security/security-config#CleartextTrafficPermitted) · [iOS 局域网权限说明](https://developer.apple.com/documentation/technotes/tn3179-understanding-local-network-privacy)

## 检查和联调

```powershell
py -3.13 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements-dev.txt
.\.venv\Scripts\python.exe -m unittest discover -s tests -v
.\.venv\Scripts\python.exe -m openapi_spec_validator contracts/mobile-v1.openapi.yaml
.\.venv\Scripts\python.exe scripts/smoke_v1.py
```

本机录音测试需要 PATH 中的 FFmpeg，容器包含解码器。最后一条命令使用启动中的服务和示例资料验证定位、实时讲解、录音转写、RAG 和语音合成。默认通过云 TTS 生成普通话试问音频。可用 `--base-url` 修改地址，用 `--recording` 上传自己的路线问句录音。

| 要做的事 | 去哪里 |
| --- | --- |
| 看服务端和管理端的行为、部署和验收约定 | [完整交付方案](docs/superpowers/plans/2026-12-07-server-admin-v1.md) |
| 查接口、认领匹配、提需求、跟问题 | [接口与联调协作](docs/api_reference.md) |
| 导入手机端契约 | [手机端 OpenAPI](contracts/mobile-v1.openapi.yaml) |
| 从 `main` 开始提交和评审 | [协作约定](CONTRIBUTING.md) |

原校园助手和 Java/Android 原型可从 [旧版主线快照](https://github.com/D92647426/tourism-ai-avatar/tree/9a3ff16aeb8ad7551ec463aca02f93c57bce2784) 查阅。
