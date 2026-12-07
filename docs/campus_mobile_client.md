# 燕小北 Android 客户端

手机 App 内置现有数字人舞台、地图、本部讲解文案和校园资料。到点讲解在前台读取定位，校园问答通过可配置的局域网 JSON 服务。课程演示时可以先用本地导览，再联调问答。

## 演示与定位

1. 打开燕小北，点 **到点讲解**，选择学生、教师、工作人员或访客。
2. 打开 **地图测试**，选平乐园校区及第四教学楼、月亮湖、礼堂或逸夫图书馆。应用虚拟定位后返回对话。到点卡显示地点、身份及学校来源。进入图书馆的示范只显示文字。
3. 试着离开示范点，再移动到另一处。每个新到点分别展示讲解卡。问答输入和上一条回复仍可继续处理。
4. 真机点 **获取位置**，按需要授权。手机在前台提供带精度和时间的坐标。实地核验的讲解范围由地点的 `narrationRegion` 提供，目前发布数据使用标明为模拟的地图参考圈。

模拟圈半径 35 米，中心来自现有 OSM 校园参考点。应用选定地点也可用于测试无坐标的模拟场景。图书馆沿用安静环境。预写讲解基于目录来源，运行时无需大模型。[讲解文案](../src/main/resources/static/media/campus/arrival-narration.json#L1) [到点识别](../src/main/resources/static/js/campus-arrival.js#L28) [地图数据与署名](campus_map_lab.md#L1)

## 服务端接入

在 App 上方 **问答设置** 填写同一网络内的地址，如 `192.168.1.100:8080`，保存后建立独立会话。Android 模拟器连接宿主机可填 `10.0.2.2:8080`。留空时 App 使用打包目录，问答框显示等待连接，并保留当前页面的草稿。

| 请求 | 客户端使用方式 |
|---|---|
| `GET /api/campus/catalog` | 返回 `version/campuses/places/tasks/assets` |
| `GET /api/campus/context` | 建立 Cookie 会话，返回 `conversationId`、`contextRevision` 等字段 |
| `POST /api/campus/chat` | 带请求编号、会话和版本、问题、身份与可用的环境信息，返回 AssistantTurn |
| `POST /api/campus/new`、`POST /api/campus/cancel` | 创建新会话及取消本次等待 |
| `GET /api/auth/csrf` | 返回写请求需要的 `headerName` 与 `token` |
| `GET /api/campus/weather`、`GET /api/digital-human-config` | 提供可用天气和语速设置 |

原 Spring Boot 服务可先用空模型 Key 联调。组员接入 RAG 后按相同响应形状返回回答、可选场景、选项和资料来源。模型 Key 和知识检索留在服务端。App 的 HTTP 通道仅调用上表接口，Cookie 和 CSRF 由该连接单独维护。问答人群沿现有编号，教师和工作人员映射 `staff`。客户端的预写讲解分别保留四种身份。[校园 API](api_reference.md#L252) [Android 通道](../android/app/src/main/java/com/guide/lingshan/CampusLanBridge.kt#L51)

## 构建与验证

使用 Android SDK 34、JDK 17 和 Gradle 8.4。在仓库目录执行 `gradle -p android :app:testDebugUnitTest :app:assembleDebug`。APK 生成在 Android 应用的 `build/outputs/apk/debug`。GitHub Android 工作流运行同一构建并保存调试 APK。[构建流程](../.github/workflows/campus-android.yml#L27) [资源打包](../android/app/build.gradle#L6)

网页回归执行 `node --test tests/frontend/*.test.js`，重点查看定位进出、身份切换、忙时延后、图书馆静音、空服务启动和取消请求。真机复测定位、系统中文 TTS、网络接入及后台暂停。[回归用例](../tests/frontend/campus-arrival-mobile.test.js#L21) [局域网会话测试](../android/app/src/test/java/com/guide/lingshan/CampusLanSessionTest.kt#L22)
