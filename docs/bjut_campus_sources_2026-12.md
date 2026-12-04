# 北工大跨校区与通州资料核对

2026 年 12 月 5 日复核。此次补录通州五处教学楼和一处服务台，更新汲学馆、耕园馆、实体一卡通咨询，并增加本部与通州的取还书和图书馆功能办理。每条地点记录保留来源和核验日期，新地点入口坐标为空。[校园资料目录](../src/main/resources/campus/catalog.json#L583)

| 可用于回答的事实 | 使用范围与来源 |
|---|---|
| 教务系统的通1教、通2教、通3教、通4教和通汲学楼属于通州校区 | 旧通知用来核对楼名和简称。课程、实际教室及入口以当次安排为准。汲学楼属于教学楼条目，其中的汲学馆和服务台分别维护。[教务处教学楼通知](https://undergrad.bjut.edu.cn/info/1218/2659.htm) [教务系统楼号说明](https://undergrad.bjut.edu.cn/info/1213/2747.htm) [现行汲学楼项目](https://www.bjut.edu.cn/info/1119/9405.htm) |
| 汲学馆日常每日 8:00–22:30，人工服务至 21:00。耕园馆日常每日 8:00–21:00 | 保留馆级时段、具体窗口时段和临时公告三种证据。报刊阅览、借还、证件管理各有服务安排。[服务时间](https://lib.bjut.edu.cn/tsggk/fwsj.htm) [服务一览](https://lib.bjut.edu.cn/info/1226/1022.htm) |
| 预约互借可去本部逸夫图书馆二层总服务台，或通州汲学馆服务台取书 | 按预约到馆通知，携本人校园一卡通。两地支持归还，耕园馆的普通借还与预约取书分别核对。[两校区互借](https://lib.bjut.edu.cn/fw/jyfw/bb_tzxqhj.htm) |
| 一卡通图书馆功能开通与挂失可在本部二层总服务台、通州汲学馆服务台咨询办理 | 本部业务表列工作日 8:00–11:30、13:30–17:00。通州列每日 8:00–11:30、13:30–16:30。馆方总表和服务一览的上午时段有差异，产品引用总表并提供电话复核。[服务时间](https://lib.bjut.edu.cn/tsggk/fwsj.htm) [证件管理](https://lib.bjut.edu.cn/fw/jyfw/zjgl.htm) |
| 网信中心两校区信息化服务大厅提供业务办理和师生咨询 | 周报涉及换卡，通州实体卡窗口、材料、时段继续核对，当前提供咨询电话。[网信中心周报](https://xxh.bjut.edu.cn/info/1048/2464.htm) [一卡通窗口公告](https://xxh.bjut.edu.cn/info/1047/2422.htm) |
| 访客无相关证件时先向馆方申请，获批后凭身份证核验登记。校友使用校友证明和身份证核验登记 | 图书馆准入、校门准入和借阅权限分别确认。学校有面向已毕业离校毕业生的小程序说明，适用校区与当次开放时段由学校确认。[图书馆入馆须知](https://lib.bjut.edu.cn/info/1147/1005.htm) [校友入校说明](https://job.bjut.edu.cn/info/1048/4104.htm) |

## 待核验项目

- 学校简介和地图列通州参考校址为潞苑南大街 89 号，2026 年本科招生章程列 1145 号。目录已知地点继续保留地址来源，新地点提示以当次通知为准。校门、楼宇入口及可通行路线由 #59 核验。[学校简介](https://www.bjut.edu.cn/xxgk/xxjj1.htm) [学校地图](https://www.bjut.edu.cn/xxgk/xydt1.htm) [2026 年招生章程](https://admissions.bjut.edu.cn/info/1014/1865.htm) [#59](https://github.com/D92647426/tourism-ai-avatar/issues/59)
- 通州学生食堂、体育馆分别沿用采购与迎新来源。自助打印和生活超市已查到 2026 年项目资料，设备楼层、营业时间及一般访客使用条件等待现场或有效公告。2025 年超市招租仅留作历史资料。[食堂中标](https://www.bjut.edu.cn/info/1119/3961.htm) [体育馆迎新](https://cmt.bjut.edu.cn/info/1101/1934.htm) [自助打印中标](https://www.bjut.edu.cn/info/1119/9388.htm) [学生超市招租](https://www.bjut.edu.cn/info/1119/9306.htm)
- 管庄已有教师公寓等物业用途证据。琉璃井有既往供暖改造记录，惠新东街已核对校址。三处可供访客使用的校门、教学餐饮运动和办事点资料仍待确认。[管庄物业公告](https://www.bjut.edu.cn/info/1119/9189.htm) [琉璃井改造工作要点](https://xxgk.bjut.edu.cn/info/1012/1663.htm) [学校简介](https://www.bjut.edu.cn/xxgk/xxjj1.htm)

更新部署时，打包目录随 JAR 更新。使用已发布自定义目录的部署，先导出当前资料，再把新增地点和事项按编号合入草稿、核验来源和关联后发布。[打包资料](../src/main/resources/campus/catalog.json#L1) [目录读取](../src/main/java/com/guide/campus/CampusCatalog.java#L34)

## 课堂复现

1. 在校园页问“本部的书能跨校区借吗”，选择“在通州校区取还书”。查看汲学馆服务台、到馆通知与携卡要求，继续询问路线时以独立的位置快照作为起点。
2. 新对话输入“通２教205在哪”。燕小北展示通州第二教学楼以及教务系统来源，实际楼内教室按当次安排核对。
3. 新对话输入“我是访客，通州耕园馆开放到几点”。显示耕园馆日常时段、馆方申请与单独的入校核验提示。

[实际业务回归](../src/test/java/com/guide/campus/CampusAssistantTest.java#L102) [部署验收](../scripts/smoke_teacher_project.py#L273) [选校区截图](screenshots/issue-60-campus-choice.png) [通州办理页截图](screenshots/issue-60-tongzhou-pickup.png)
