# 燕小北 Android 客户端

客户端对应 [议题 #78](https://github.com/D92647426/tourism-ai-avatar/issues/78)，使用 Android WebView、设备语音和已有的 RuiC-2D 人物。运行资源全部打包在 APK。FastAPI 服务端沿用主线的 [OpenAPI 0.2.0](../contracts/mobile-v1.openapi.yaml)。

## 启动与演示

1. 安装 GitHub Android 构建产物内的 `app-debug.apk`。包名为 `com.guide.campus`，支持 Android 7.0 及以上，定位与语音还取决于设备已安装的系统能力。
2. 不配置服务也可以点 **到点讲解**，选择学生、教师、工作人员或访客。再从 **地图测试** 模拟第四教学楼、月亮湖、礼堂或逸夫图书馆，到点后返回对话。试听讲解、切换角色或查看地点详情。逸夫图书馆只显示文字。
3. 真机接入时让电脑和手机连同一局域网，在 App 顶部 **问答设置** 填服务端地址，例如 `192.168.1.100:8000`。模拟器连宿主机可用 `10.0.2.2:8000`。配置为空或连不上时，提问草稿保留。
4. 服务发布点位后，打开 **到点讲解** 即可手动选点播报。自动到点还需点 **获取位置** 并授权。关闭功能、切后台或启用虚拟定位会暂停位置请求。

主线已实现手机端点位、讲解、问答和语音接口。连接测试的 `/healthz` 只验证网络，不代表已通过 RAG 或真机验收。使用 [Prism 示例](../docs/api_reference.md#模拟联调) 可先测试点位、讲解和问答响应。浏览器可直接预览内置界面，在仓库根目录执行 `python -m http.server 18096 --bind 127.0.0.1 --directory android/campus-web` 后打开 [校园页面](http://127.0.0.1:18096/campus.html)。

## 对接约定

- 自动到点遵循 MOB-02。设备报告的 WGS84 精度超过 50 米时暂停自动匹配。连续两次有效样本命中同一地点时确认进入，连续两次返回范围外时确认离开。低精度或失败保留上次已确认地点。模拟位置保留在客户端。
- MOB-03 播放发布讲解的字幕和设备 TTS。客户端支持 `study`、`dining`、`thinking`、`happy`、`hungry`、`confused`，其他值使用默认口型。讲解仍使用设备 TTS，MOB-06 讲解 WAV 待接入。MOB-07 录音转写与 MOB-08 答复 WAV 见下文。四种角色的校园演示文案由本地资料给出，服务发布讲解使用服务端返回的文案。
- MOB-04 发送问题文本和可选的已发布点位 ID，分别显示证据回答、超出范围和资料不足。用户结束等待后丢弃迟到结果。问答接口和密钥由服务端负责。
- 本部地图圆心为 OSM 参考点，模拟半径 35 米。真机演示点位和通行条件需实地核验。系统语音、定位权限、网络连通和在线自动入场需真机合练。[实地核验 #59](https://github.com/D92647426/tourism-ai-avatar/issues/59)

## 开发验证

- 安装 Android SDK 34、JDK 17 和 Gradle 8.4。运行 `gradle -p android :app:testDebugUnitTest :app:assembleDebug`，输出为应用模块的调试 APK。GitHub 也会运行同样的构建和资源检查。[构建流程](../.github/workflows/campus-android.yml#L19)
- 运行 `node --test android/tests/*.test.js` 验证契约、问答来源、模拟和实地匹配的边界。[客户端测试](tests/mobile-v1.test.js#L20) [局域网桥测试](app/src/test/java/com/guide/lingshan/CampusLanSessionTest.kt#L13)
- 点位图、角色资产及授权记录见 [素材说明](campus-web/media/campus/SOURCES.md#L1)。

## 安卓语音联调补充

- **录音转写**：用 Android WebView 麦克风录一小段，25 秒自动结束。授权只对本 APK 内置页面开放。停止后通过原有局域网桥，将录音以 `multipart/form-data` 的 `file` 字段发送到 `POST /api/v1/mobile/speech/transcriptions`；转写先填到输入框，确认后再发送。Android 此处录音限 512 KiB。未连接服务仍可用系统识别或打字。
- **问答与播报**：复用 MOB-04 的问题、当前已发布点位和引用卡。只有有出处的答复可点击 **云端播报**，向 `POST /api/v1/mobile/speech/synthesize` 传 `text` 并播放 WAV。保留原 **回听**（设备语音），静音或进入安静区时不自动播放。合上页面会停止录音、等待和播报。语音接口见[首版接口与联调协作](../docs/api_reference.md)。
- **本机企鹅**：经 App 中的模型入口选择用户自己保留的原始 GLB（约 137 MiB）。原件和纹理不改、不内置、不上传。内存不足的设备继续使用 32 MiB 限制；检测到至少 5 GiB 总 RAM、且不处于低内存状态时最多允许 160 MiB 和 550 万三角面。是否流畅取决于真机 GPU / WebView；失败可保留燕小北或已有形象。原 GLB 没有口型骨骼或动画。
- 先在电脑启动包含语音接口的 FastAPI，让手机和电脑处于同一 Wi‑Fi，然后在 App **问答设置**填电脑局域网地址。模型和离线到点讲解不需要云 API，录音转写及云端问答/播报需要服务端正确配置。
