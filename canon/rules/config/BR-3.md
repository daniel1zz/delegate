---
id: BR-3
title: 配置文件的位置：主 checkout 下的 .claude/delegate.local.json
status: active
---

## 规则

`delegate` 读写的项目配置是 `<项目根>/.claude/delegate.local.json`。项目根按顺序取第一个有的：`--project <目录>`；环境变量 `CLAUDE_PROJECT_DIR`；当前目录所在 git 仓库的主 checkout（在 linked worktree 里运行时也取主 checkout，因为配置被 git 忽略，worktree 里没有它）；当前目录。`--project` 给的目录不存在时退出码 4。

## 例子

- 在主 checkout 的子目录 `src/` 里运行 `delegate check` → 读主 checkout 根目录下的配置
- 在该仓库的 linked worktree 里运行 `delegate check` → 读主 checkout 的配置，而不是 worktree 里的
- `--project /a` 且 `CLAUDE_PROJECT_DIR=/b` → 读 `/a/.claude/delegate.local.json`
- 不在 git 仓库里、没有 `--project` 和 `CLAUDE_PROJECT_DIR` → 读当前目录下的 `.claude/delegate.local.json`
- `--project /不存在` → 退出码 4
