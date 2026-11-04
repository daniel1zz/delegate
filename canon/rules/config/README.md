# config

项目配置：模板、生成、校验、git 忽略

## 术语

- **项目配置**：`<项目根>/.claude/delegate.local.json`，含 provider 的地址、key 和模型；只在本机，不进 git。
- **模板**：`$HOME/.claude/delegate.template.json`，用户填一次，`delegate init` 复制进各个项目。
- **profile**：配置里的一组 provider 设置（地址、key、模型），派活时按名字选一个。
