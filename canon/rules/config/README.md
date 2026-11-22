# config

项目配置：模板、生成、校验、git 忽略

## 业务

- **配置校验**：项目配置里每个字段的要求，以及 `delegate check` 怎样校验、怎样列出 profile（BR-4）。
- **配置不进 git**：配置文件没被 git 忽略或已被跟踪时哪些命令拒绝运行（BR-5，P3）。

## 术语

- **项目配置**：`<项目根>/.claude/delegate.local.json`，含 provider 的地址、key 和模型；只在本机，不进 git。
- **模板**：`$HOME/.claude/delegate.template.json`，用户填一次，`delegate init` 复制进各个项目。
- **profile**：配置里的一组 provider 设置（地址、key、模型），派活时按名字选一个。
