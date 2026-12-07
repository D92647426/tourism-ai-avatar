# 项目开发约定

当前主线交付数字人旅游助手的服务端、PC 管理端和手机端接口契约。手机 App 由组员独立维护。

- 开始改动前先读 [首版规划](docs/project-plan.md) 与 [接口协作](docs/api_reference.md)，根据对应的需求或问题编号确认范围。
- 服务端入口在 [backend/main.py](backend/main.py)。手机端 API 的字段和示例位于 [OpenAPI 契约](contracts/mobile-v1.openapi.yaml)。
- API 变更随实现同步更新契约、协作表和对应检查。交付时注明修改位置、验证命令、结果和仍待联调的事项。
- 按 [README](README.md) 验证本地运行和局域网连通，按 [协作约定](CONTRIBUTING.md) 管理需求、联调问题和 PR。
- 示例使用演示数据。密钥、记录实际游客位置的日志、运行数据库和本机虚拟环境留在本地。
