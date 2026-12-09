# 燕小北 Android 客户端

客户端对应 [议题 #78](https://github.com/D92647426/tourism-ai-avatar/issues/78)，使用 Android WebView、设备语音和已有的 RuiC-2D 人物。运行资源全部打包在 APK。FastAPI 服务端沿用主线的 [OpenAPI 0.2.0](../contracts/mobile-v1.openapi.yaml)。

## 启动与演示

1. 安装 GitHub Android 构建产物内的 `app-debug.apk`。包名为 `com.guide.campus`，支持 Android 7.0 及以上，定位与语音还取决于设备已安装的系统能力。
2. 离线时也可以通过[应用内虚拟定位](#应用内虚拟定位)演示四个本部点位。
3. 真机接入时让电脑和手机连同一局域网，在 App 顶部 **问答设置** 填服务端地址，例如 `192.168.1.100:8000`。模拟器连宿主机可用 `10.0.2.2:8000`。配置为空或连不上时，提问草稿保留。
4. 服务发布点位后，打开 **到点讲解** 即可手动选点播报。自动到点还需点 **获取位置** 并授权。关闭功能、切后台或启用虚拟定位会暂停位置请求。

主线已实现手机端点位、讲解、问答和语音接口。连接测试的 `/healthz` 只验证网络，不代表已通过 RAG 或真机验收。使用 [Prism 示例](../docs/api_reference.md#模拟联调) 可先测试点位、讲解和问答响应。浏览器可直接预览内置界面，在仓库根目录执行 `python -m http.server 18096 --bind 127.0.0.1 --directory android/campus-web` 后打开 [校园页面](http://127.0.0.1:18096/campus.html)。

## 应用内虚拟定位

1. 快速连点左上角 **燕小北** 三次打开测试工具。选择演示身份后点 **地图测试**。
2. 在地图上点 **月亮湖** 标记，选择 **用作虚拟位置**。也可以从「模拟地点」下拉框选择。点 **应用虚拟定位**，再点 **返回对话**。模拟到点会独立触发，显示字幕并尝试设备语音。
3. 点 **模拟离场** 收起本次讲解和地点详情，再点 **换位置** 选逸夫图书馆，应用后返回对话。图书馆保留字幕并静音。第四教学楼和礼堂也有随包讲解。
4. 点 **退出模拟** 恢复设备定位模式，清除演示位置、问答回复及来源，保留输入草稿。此前主动请求过设备定位时会重新获取，首次获取可以点 **获取位置**。

模拟点位编号、坐标和时钟只在 App 内使用。连接校园服务时，模拟中的问答只提交问题文本。退出后按真实定位和已发布点位重新建立上下文。[客户端入口](campus-web/js/campus-app.js#L210) · [设备与模拟定位](campus-web/js/campus-environment.js#L158)

## 对接约定

- 自动到点遵循 MOB-02。设备报告的 WGS84 精度超过 50 米时暂停自动匹配。连续两次有效样本命中同一地点时确认进入，连续两次返回范围外时确认离开。低精度或失败保留上次已确认地点。模拟位置保留在客户端。
- MOB-03 显示已发布讲解的字幕；MOB-06 获取并播放服务器 WAV，失败时保留文字供重试，离线导览仍用设备 TTS。客户端支持 `study`、`dining`、`thinking`、`happy`、`hungry`、`confused`，其他值使用默认口型。当前基础版未接入 MOB-07～MOB-08。四种角色的校园演示文案由本地资料给出，服务发布讲解使用服务端返回的文案。
- MOB-04 发送问题文本和可选的已发布点位 ID，分别显示证据回答、超出范围和资料不足。用户结束等待后丢弃迟到结果。问答接口和密钥由服务端负责。
- 本部地图圆心为 OSM 参考点，模拟半径 35 米。真机演示点位和通行条件需实地核验。系统语音、定位权限、网络连通和在线自动入场需真机合练。[实地核验 #59](https://github.com/D92647426/tourism-ai-avatar/issues/59)

## 开发验证

- 安装 Android SDK 34、JDK 17 和 Gradle 8.4。运行 `gradle -p android :app:testDebugUnitTest :app:assembleDebug`，输出为应用模块的调试 APK。GitHub 也会运行同样的构建和资源检查。[构建流程](../.github/workflows/campus-android.yml#L19)
- 运行 `node --test android/tests/*.test.js` 验证契约、问答来源、模拟和实地匹配的边界。[客户端测试](tests/mobile-v1.test.js#L20) [虚拟定位回归](tests/virtual-location.test.js#L49) [局域网桥测试](app/src/test/java/com/guide/lingshan/CampusLanSessionTest.kt#L13)
- 点位图、角色资产及授权记录见 [素材说明](campus-web/media/campus/SOURCES.md#L1)。
