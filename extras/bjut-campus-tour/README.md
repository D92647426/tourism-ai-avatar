# 北工大本部校园导览内容包

给现有旅游数字人补一套可用的北工大样例：不重新做地图，不修改手机端，不抢占定位或 RAG 接口。讲稿是原创短讲，事实和点位以学校官网为准。

| 站点 | 到站后讲什么 | 选点理由 |
| --- | --- | --- |
| 西门 | 建校时间、校训和四站主题 | 有明确入口，便于交代游览主线 |
| 逸夫图书馆 | 2019 年新馆、共享学习空间、通天书墙 | 体现教学日常，馆方有可核实资料 |
| 月亮湖 | 看对岸和倒影，留一个现场观察任务 | 把「听介绍」变成一次现场观察 |
| 奥林匹克体育馆 | 2008 年羽毛球和艺术体操、现在的双奥馆 | 连接校园和北京奥运记忆；展馆不单拆成定位点 |

出处见 [学校总平面图](https://yanzhao.bjut.edu.cn/info/1021/1178.htm) 和 [点位数据](stops.json)。四站为推荐讲解顺序，不保证门禁、实时开放或步行路线。地图标签用于人工定位，**不把平面图读数冒充 WGS84**：若接自动围栏，在每站的观察位置实地采点，再填经纬度、定位精度和触发半径。人工选站不受影响。

## Windows：生成并播放

在 PowerShell 中进入本目录。项目现有的 Python 3.13 可用于生成演示页。先检查 Windows PowerShell 5.1 能否列出已安装的普通话语音，再合成四份 WAV：

```powershell
powershell.exe -NoProfile -File .\render_voice.ps1 -ListVoices
powershell.exe -NoProfile -File .\render_voice.ps1
py -3.13 .\tour.py web
Start-Process .\web\index.html
```

如未列出语音，需要先安装 Windows 的简体中文「语音」功能，并确认 `-ListVoices` 有返回。某些只出现在朗读人中的声线不会列入 `System.Speech`。不使用第三方注册表修改；若机器只能使用 OneCore 语音，可以改用下面的 Piper。若组织策略阻止运行 PowerShell 脚本，也可直接用 Piper。脚本无联网请求，WAV 与浏览页均为本地文件。生成后的 `web/` 目录可整体复制到断网电脑试听（不要单拷 HTML）。

## 备用：CPU 本地合成

[Piper](https://github.com/OHF-Voice/piper1-gpl) 和模型只在初次准备时需要联网。模型与配置需成对位于本地，不提交进仓库。命令中的 huayan 是实测示例模型；[模型卡](https://huggingface.co/rhasspy/piper-voices/blob/main/zh/zh_CN/huayan/medium/MODEL_CARD) 未明确训练集许可，公开发布时请另外核实模型与音频的授权。

```powershell
py -3.13 -m pip install piper-tts==1.9.0
py -3.13 -m piper.download_voices zh_CN-huayan-medium --download-dir voices

# 以下两条可脱机运行。
py -3.13 .\tour.py piper --model .\voices\zh_CN-huayan-medium.onnx
py -3.13 .\tour.py web
```

## 和原项目的对接

```powershell
py -3.13 .\tour.py check
py -3.13 .\tour.py export-mobile --output .\web\mobile-examples.json
```

- `stops.json` 是讲稿、稳定点位 ID、观察位置和引用的唯一来源。
- 导出 JSON 内的 `points` 对应现有契约 MOB-01 的响应体；`narrations[point_id]` 对应 MOB-03。它们是联调样例，不是新接口。
- 手机 App 拿到 `audio_url: null` 使用设备端 TTS。PC 离线 WAV 仅用于本地演示；原媒体接口约定的是 MP3，不将 WAV 冒充已发布媒体。
- 资料链接不会被自动访问，点击链接才会联网。项目不读取游客定位，也不保存旅客数据。

从仓库根目录运行 `python -m unittest discover -s tests -v`，覆盖点位数据、接口契约和本地浏览页的生成。
