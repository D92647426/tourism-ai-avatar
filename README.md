# 数字人旅游助手

游客到达景点附近时，手机 App 根据服务端的范围匹配结果播放预写讲解。游客也可以向数字人提问。服务端检索景区知识库，有依据时给出带来源的回答，遇到无关问题时拒答。PC 管理端维护点位、讲解稿和知识库。

当前仓库提供服务端启动骨架、`GET /healthz` 和首版联调草案。燕小北 Android 客户端独立维护，支持校园离线导览和手机端接口联调。

## 组员入口

| 要做的事 | 去哪里 |
| --- | --- |
| 看分工、开发顺序和验收 | [首版项目规划](docs/project-plan.md) |
| 查接口、认领匹配、提需求、跟问题 | [首版接口与联调协作](docs/api_reference.md) |
| 导入机器可读规范或启动接口模拟 | [手机端 OpenAPI](contracts/mobile-v1.openapi.yaml) |
| 运行或构建燕小北 Android 客户端 | [手机客户端](android/README.md#启动与演示) |
| 从 `main` 开始提交和评审 | [协作约定](CONTRIBUTING.md) |

## Windows 本机启动

安装并启动 Docker Desktop，在仓库根目录的 PowerShell 执行。

```powershell
docker compose up -d --build --wait
Invoke-RestMethod 'http://127.0.0.1:8000/healthz'
```

健康检查返回 `{"status":"ok"}`。首次构建会拉取 Python 基础镜像并安装依赖。运行中的接口可在 [本机 Swagger UI](http://127.0.0.1:8000/docs) 查看。手机业务接口示例在 [模拟联调](docs/api_reference.md#模拟联调)。

## 手机连电脑

电脑和手机先连到同一可信局域网。下面的命令将服务发布到电脑的局域网接口。[Docker 端口发布说明](https://docs.docker.com/engine/network/port-publishing/)

```powershell
$env:API_BIND_HOST = '0.0.0.0'
docker compose up -d --build --wait
ipconfig
```

在 `ipconfig` 中找到当前联网网卡的 IPv4，在 App 配置中填 `http://电脑IPv4:8000`。用手机浏览器打开这套地址的 `/healthz` 验证连通。比如电脑地址为 `192.168.1.20` 时，测试地址为 `http://192.168.1.20:8000/healthz`。如果电脑能访问但手机连不上，检查 Windows 防火墙是否允许私有网络入站访问该端口，以及 Wi-Fi 是否开启设备隔离。端口冲突时，设置 `$env:API_PORT = '18000'` 并在 App 同步修改端口。

如果手机浏览器可以访问，App 仍连接失败，请核对测试包的 HTTP 配置和局域网访问权限。[Android 网络安全配置](https://developer.android.com/privacy-and-security/security-config#CleartextTrafficPermitted) · [iOS 局域网权限说明](https://developer.apple.com/documentation/technotes/tn3179-understanding-local-network-privacy)

结束联调用 `docker compose down`。在新终端启动时默认仅发布到 `127.0.0.1`。

## 直接运行和检查

安装 Python 3.13 后，可以在同一目录执行以下命令。最后一行启动本机服务。

```powershell
py -3.13 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements-dev.txt
.\.venv\Scripts\python.exe -m unittest discover -s tests -v
.\.venv\Scripts\python.exe -m openapi_spec_validator contracts/mobile-v1.openapi.yaml
.\.venv\Scripts\python.exe -m uvicorn backend.main:app --reload
```

原校园助手和 Java/Android 原型可从 [旧版主线快照](https://github.com/D92647426/tourism-ai-avatar/tree/9a3ff16aeb8ad7551ec463aca02f93c57bce2784) 查阅。
