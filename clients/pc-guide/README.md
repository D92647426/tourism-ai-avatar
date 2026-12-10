# 北工大校园导览 · PC 游客端

这一页供访客体验，不需要登录管理后台。流程：选择点位 → 录音或打字 → 检查转写后提问 → 看结果和引用 → 手动播放后端 WAV。没有任何数据库、云模型凭据或其他后台逻辑。与仓库 Android 客户端并行，不改其代码。

## Windows 先看效果

使用 Python 3.11+。双击 `start.cmd` 或在本文件夹用 PowerShell 运行：

```powershell
py -3 serve.py
```

打开 http://127.0.0.1:8765 。选择奥林匹克体育馆，问「这里在北京奥运会举办过什么比赛？」这会用本地固定样例展示结果和引用；录音的识别文字与音频测试提示音都不是云模型生成。切换问「今天股票什么价」或「可以参观后台吗」可看拒答和资料不足；问「模拟网络故障」可验证草稿保留。

导入模型：已提供预构建浏览器组件时可直接点击「导入 GLB」。若从 GitHub 源码克隆，先在本目录运行 `npm ci`、`npm run build`（首次需要联网安装依赖），之后模型和纹理均在浏览器本地加载，无需上传。支持内嵌资源的单文件 GLB，当前选择上限 192 MiB；需要浏览器 WebGL 2。原企鹅约 137 MiB、约 500 万三角面，没有骨骼/动画。录音、查询、播报由展台状态和 `guide:state` 事件标识，当前不做口型。

## 连小组 FastAPI

服务端参考 `codex/server-admin-v1`（`5c95e3e`）的 [API 文档](https://github.com/D92647426/tourism-ai-avatar/blob/5c95e3e3f30a9c88e52780c1ae249486f6ca4907/docs/api_reference.md)。启动队友服务，确认它在本机 8000 端口，已发布点位和知识内容；真实语音与问答由其云 API 配置决定。再运行：

```powershell
py -3 serve.py --backend http://127.0.0.1:8000
```

客户端小服务器仅监听回环地址，只转接白名单游客接口，避免浏览器跨域；不代理管理员接口、不接受远程后端或转向，也不记录、保存录音和问题。真实模式下录音会发送给项目后端，由后端按其配置调用语音识别。访问浏览器麦克风前仍需用户授权。

| 操作 | 接口 | 客户端处理 |
| --- | --- | --- |
| 地点选择 | `GET /api/v1/mobile/points` 以及点位讲解 | API 提供点位 ID；不用把示例 ID 传到真实后端 |
| 转写 | `POST /api/v1/mobile/speech/transcriptions`，multipart 字段 `file` | 兼容 WAV、M4A、WebM；浏览器自动录音最长 28 秒。文字可修改才发问 |
| 问答 | `POST /api/v1/mobile/chat`，`message`、可选 `point_id` | 显示三种状态、资料标题和摘录；报错保留草稿 |
| 答复播报 | `POST /api/v1/mobile/speech/synthesize`，`{"text":"…"}` | 检查响应类型和 WAV 标头，失败不清除文字 |

文件状态：`avatar.mjs` 是 3D 源码，`avatar.bundle.mjs` 是构建输出；企鹅模型 `卡通企鹅3d模型.glb` 通过 Git LFS 提供。从 GitHub 克隆后，可在仓库根目录运行 `git lfs pull` 下载模型，再通过「导入 GLB」选取该文件。生成文件、`node_modules` 和密钥不提交。Three.js 使用 MIT 许可证，见 `THREE-LICENSE.txt`。

测试：仓库根目录运行 `python -m unittest discover -s tests -p test_pc_guide_client.py -v`；本目录运行 `npm test`。
