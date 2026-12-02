# 校园资料维护

启动 JAR 后打开 [燕小北首页](http://localhost:8080/) 或 [校园资料管理](http://localhost:8080/admin.html)。管理员沿用服务端 ADMIN 账号。本机首次初始化时在启动环境设置 `APP_ADMIN_USERNAME` 和 `APP_ADMIN_PASSWORD`，已有管理员继续使用原账号。[管理员配置](config_reference.md#L40)

## 编辑与发布

1. 在后台选择校区、地点、事项或素材。左侧可按名称、别名或编号筛选，右侧编辑当前条目。新建或移出条目先留在草稿里。
2. 更新校区归属、核验日期和来源。事项的办理方式采用 JSON 数组，可维护人群、步骤、服务地点、补充来源和待核验字段。地点和素材用编号关联，调整素材关联时同步更新地点的素材编号。素材记录指向站内资源，新增图像文件随项目资源发布。
3. 点击“发布目录”。服务器校验整库及跨记录引用，通过后写入运行目录。访问者刷新即可使用新资料。已经打开的页面若发出了旧目录请求，会提示刷新并保留输入。
4. 用“导出草稿”保存可继续编辑的 JSON。另一份草稿发布后，旧版本会提示冲突。导出自己的草稿，加载已发布的版本，再把需要的修改合并到当前草稿。

事项人群支持 `student`、`staff`、`visitor` 和 `alumni`。地图范围使用 WGS84，填写 `bbox` 时按西、南、东、北顺序，边界点使用经纬度对。素材类型为 `photo`、`floorplan` 或 `character`，路径须对应项目内已有文件。[发布校验](../src/main/java/com/guide/campus/CampusCatalog.java#L104)

[后台入口](../src/main/resources/static/admin.html#L13)、[发布实现](../src/main/resources/static/js/campus-admin.js#L129)

## 导入与历史景区

“导入 JSON”先装入草稿，核对条目后再发布。校园 JSON 包含 `version`、`campuses`、`places`、`tasks` 和 `assets`。表单编辑保留未改的扩展字段。老师版景区 JSON 使用数组，校园后台会提示旧格式。景区内容由 [景区后台](http://localhost:8080/scenic-admin.html) 及 `data.knowledge-file` 维护。[校园目录样例](../src/main/resources/campus/catalog.json#L1)

[历史景区示例](http://localhost:8080/scenic) 继续提供原 Live2D 体验。使用旧 Android 壳复测老师版时，将服务器地址填写为包含 `/index.html` 的完整 URL。[页面路由](../src/main/java/com/guide/controller/PageEntryController.java#L9)

## 文件与恢复

默认发布文件为应用工作目录的 `data/campus-catalog.json`。重启优先读取该文件。文件缺失时使用打包目录。文件损坏时显示回退状态，原文件留在磁盘。导出一份可用目录或导入修正稿后，可通过后台重新发布。目录及发布请求上限为 2 MiB，运行文件由 Git 忽略。

[发布与回退](../src/main/java/com/guide/campus/CampusCatalogStore.java#L44)、[接口验收](../src/test/java/com/guide/security/SecurityIntegrationTest.java#L136)
