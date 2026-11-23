---
id: BR-5
title: 配置文件没被 git 忽略或已被 git 跟踪时拒绝运行
status: active
business: 配置不进 git
links:
  BR-6: 4c40e3441d6ca899
  BR-25: 96ef4db9f5c467fc
---

## 规则

项目根在 git 仓库里时，`delegate` 读配置的子命令（`check`、派活）在读配置之前先检查（`init` 生成配置，`delegate ps` 不读配置，都不做这项检查，见 BR-6、BR-25）：配置文件已被 git 跟踪 → 退出码 1，stderr 给出 `git rm --cached` 的命令；没被 git 忽略（`.gitignore`、`.git/info/exclude` 或全局 excludes 都算）→ 退出码 1，stderr 说明要把它加进忽略规则。两种情况都不启动 worker。项目根不在 git 仓库里时不做这项检查。

## 例子

- 配置路径写在 `.gitignore` 里 → 通过
- 配置路径写在 `.git/info/exclude` 里 → 通过
- 没有任何忽略规则覆盖它 → `delegate check` 退出码 1，stderr 含 `.gitignore` 或 `info/exclude`
- 已经 `git add -f` 并提交 → 退出码 1，stderr 含 `git rm --cached`
- 不在 git 仓库里的目录 → 不检查，按 BR-4 校验
- 配置已经 `git add -f` 并提交，运行 `delegate ps` → 不做这项检查，照常列出（BR-25）
