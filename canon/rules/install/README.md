# install

安装：把 delegate 程序、skill 和 hook 放进用户的 ~/.claude

## 业务

- **获取和安装**：用户取得 delegate 命令，并把它和 skill 放进安装目录。

## 术语

- **安装目录**：`$HOME/.claude/skills/delegate/`，里面有 `SKILL.md` 和 `bin/delegate`。
- **delegate 的 hook 条目**：`$HOME/.claude/settings.json` 的 `hooks` 里，`command` 含 `.claude/skills/delegate/bin/delegate` 的条目（包括 bash 版的 `delegate-hook`）。
