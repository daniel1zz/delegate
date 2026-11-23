---
id: BR-1
title: 退出码表：每个结果对应一个固定的退出码
status: active
business: 退出码
links:
  BR-17: 5e97f4f2b1b86e8d
  BR-18: 2f5418025929b0e5
  BR-24: 26680a84c539ccea
  BR-27: 96f26a62d9f798a1
---

## 规则

`delegate` 的每个子命令结束时，退出码只按下表取值；同一种结果在所有子命令里用同一个退出码：

| 退出码 | 含义 |
|---|---|
| 0 | 成功 |
| 1 | 被拒绝：在 worker 里再派 worker、配置文件没被 git 忽略或已被 git 跟踪 |
| 2 | 用法错误（BR-2） |
| 3 | 配置或 profile 不存在、不完整、写错，包括模板还没填 |
| 4 | 环境错误：找不到 `claude` 或 `git` 命令、指定的目录不存在、`as-owner` 读到的负责人环境记录不合法（BR-17）、`as-owner` 要执行的命令无法启动（BR-18）、运行记录建不起来、读不了或写不了（BR-24、BR-27） |
| 5 | 冲突：要生成的文件已经存在 |
| 70 | delegate 自己的 bug：没有预料到的异常，stderr 是 `delegate: internal error:` 和调用栈 |
| 其他 | 派出去的 worker（`claude -p`）或 `as-owner` 执行的命令自己的退出码，原样返回 |

除 0 和「其他」以外的每种结果，stderr 都有一行以 `delegate: ` 开头的说明；「其他」一行的 stderr 由 worker 或命令自己决定。

## 例子

- `delegate check` 在配置正确的项目里 → 退出码 0
- `delegate check` 在没被 git 忽略的配置上 → 退出码 1，stderr 以 `delegate: ` 开头
- `delegate --nope` → 退出码 2
- `delegate check` 在没有配置文件的项目里 → 退出码 3
- `delegate check --project /不存在的目录` → 退出码 4
- 配置已存在时 `delegate init` → 退出码 5
- `delegate run` 派出的 worker 以 7 退出 → 退出码 7
- `delegate as-owner -- sh -c 'exit 7'` → 退出码 7
- `delegate as-owner --` → 退出码 2
- 在 worker 里运行 `delegate run` → 退出码 1
