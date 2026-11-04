# CLAUDE.md

delegate：让 Claude Code 的子任务走第三方 provider 的 `claude -p` worker。先读 `canon/product.md`，承诺 P1 到 P6 是这里所有东西存在的理由。

`canon brief` 输出的工作说明是通用流程的唯一来源，这里只写本仓库另外的约定。

- 运行时是 Bun，不用 Node；构建：`bun run build` 生成单文件 `dist/delegate`。
- `canon/` 下的文档用中文；代码、注释和测试名用英文。
- 测试不碰真实的 `~/.claude`、不发真实的模型请求：用临时目录当 HOME 和项目，用本地 mock provider 记录请求。
- 反直觉的代码加一行 `// reason:` 注释，写明依据的规则或决策编号。
- 退出码：0 成功 · 1 被拒绝（嵌套派活、配置没被 git 忽略）· 2 用法错误 · 3 配置或 profile 缺失、不完整 · 4 环境错误 · 5 冲突（已存在）· 其余是 worker 自己的退出码。
