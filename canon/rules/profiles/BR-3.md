---
id: BR-3
title: 配置文件的位置：主 checkout 下的 .claude/delegate.local.json
status: active
business: 配置的位置和生成
---

## 规则

`delegate` 读写的项目配置是 `<项目根>/.claude/delegate.local.json`。项目根这样取：给了 `--project <目录>` 就是这个目录本身；否则从起点目录出发，起点是环境变量 `CLAUDE_PROJECT_DIR`（非空时），否则是当前目录，起点在 git 仓库里时项目根是这个仓库的主 checkout，不在 git 仓库里时就是起点本身。取主 checkout 是因为配置被 git 忽略，linked worktree 里没有它；在 linked worktree 里启动的 Claude Code 会话，`CLAUDE_PROJECT_DIR` 指向的就是那个 worktree。`--project` 给的目录不存在时退出码 4。

## 例子

- 在主 checkout 的子目录 `src/` 里运行 `delegate check` → 读主 checkout 根目录下的配置
- 在该仓库的 linked worktree 里运行 `delegate check` → 读主 checkout 的配置，而不是 worktree 里的
- `--project /a` 且 `CLAUDE_PROJECT_DIR=/b` → 读 `/a/.claude/delegate.local.json`
- `CLAUDE_PROJECT_DIR` 是该仓库的一个 linked worktree，当前目录在别处 → 读主 checkout 的配置
- `CLAUDE_PROJECT_DIR` 是一个不在 git 仓库里的目录 `/c` → 读 `/c/.claude/delegate.local.json`
- 不在 git 仓库里、没有 `--project` 和 `CLAUDE_PROJECT_DIR` → 读当前目录下的 `.claude/delegate.local.json`
- `--project /不存在` → 退出码 4
