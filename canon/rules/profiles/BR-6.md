---
id: BR-6
title: delegate init 用用户级模板生成项目配置，并让 git 忽略它
status: active
business: 配置的位置和生成
---

## 规则

`delegate init [--force] [--project <目录>]` 把用户级模板 `$HOME/.claude/delegate.template.json` 复制成项目配置（位置见 BR-3），文件权限 600。项目在 git 仓库里且配置还没被忽略时，在 `git rev-parse --git-path info/exclude` 给出的文件末尾加一行 `/.claude/delegate.local.json`（已被忽略就不加，不重复加），不改项目的 `.gitignore` 或别的被跟踪的文件。然后按 BR-16 把 hook 登记进项目的 `.claude/settings.local.json`。成功后按 BR-4 校验并输出，退出码随校验结果。

- 模板不存在：写一份带 `FILL_ME` 占位的模板（权限 600），stderr 说明要填哪个文件，退出码 3，不生成项目配置。
- 模板里还有 `FILL_ME`，或模板不符合 BR-4 的字段要求：退出码 3，stderr 列出问题，不生成项目配置。
- 项目配置已存在且没有 `--force`：原文件不变，仍然做忽略和 BR-16 的 hook 登记，最后退出码 5，stderr 说明配置被保留、hook 已登记；有 `--force` 就覆盖。这样已经 init 过的项目再运行一次 `delegate init` 就能补上 hook。

## 例子

- 有填好的模板、新 git 项目 → 生成配置，权限 `-rw-------`，`.git/info/exclude` 多一行，`git status --porcelain` 为空，退出码 0
- 再运行一次 → 退出码 5，配置内容不变，stderr 含 `kept`
- `--force` 再运行 → 覆盖，`.git/info/exclude` 里那一行仍只有一行
- 项目的 `.gitignore` 已经忽略它 → 不改 `.git/info/exclude`
- 没有模板 → 生成带 `FILL_ME` 的模板，退出码 3，项目里没有配置
- 模板没改过就再运行 → 退出码 3
- 模板里的 profile 缺 `model` → 退出码 3，项目里没有配置
- 不在 git 仓库里 → 只生成配置，退出码 0
