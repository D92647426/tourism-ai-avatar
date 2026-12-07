# 小组协作

以 `main` 为集成分支。每次工作从最新 `main` 创建任务分支，通过 PR 交给至少一位组员评审。先在 Issue 中写明目标、负责人和验收方式。

```bash
git switch main
git pull --ff-only origin main
git switch -c feat/short-task-name
```

## 接口交接

1. 提出需求的组员在 [接口需求](docs/api_reference.md#接口需求) 登记场景、优先级和验收方式。
2. 提供方在 [提供接口](docs/api_reference.md#提供接口) 维护路径、字段、状态和示例。手机 App 契约同步到 [OpenAPI](contracts/mobile-v1.openapi.yaml)。
3. 提供方和调用方认领 [接口匹配](docs/api_reference.md#接口匹配)，记下联调环境和验证结果。
4. 发现不一致时登记到 [问题接口](docs/api_reference.md#问题接口)。PR 写明关联 Issue、修复方式和复测结果。

接口字段变更随实现一起提交契约和示例。发 PR 前执行 [本地检查](README.md#直接运行和检查)，接口改动附请求及实际响应，管理端页面改动附截图。共享日志和示例使用演示数据，模型密钥、访问令牌和实际游客数据留在本机。
