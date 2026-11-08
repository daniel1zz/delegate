---
id: BR-4
title: delegate check 校验每个 profile 并列出它们和描述，不打印 key
status: active
---

## 规则

配置是一个 JSON 对象，字段如下：

| 字段 | 必填 | 要求 |
|---|---|---|
| `profiles` | 是 | 对象，至少一个 profile，键是 profile 名 |
| `default` | 否 | 必须是 `profiles` 里的一个名字 |
| `permission_mode` | 否 | 字符串 |
| `route_agent_tool` | 否 | 布尔值 |
| `profiles.<名>.subscription` | 否 | 布尔值；`true` 表示用负责人自己的订阅（D-2、BR-20） |
| `profiles.<名>.description` | 否 | 非空、不含换行的字符串，写这个 profile 适合什么任务 |
| `profiles.<名>.base_url`、`.api_key` | 第三方 profile 必填；subscription profile 不许写 | 非空字符串 |
| `profiles.<名>.model` | 第三方 profile 必填；subscription profile 选填 | 非空字符串 |
| `profiles.<名>.auth_header` | 否；subscription profile 不许写 | `"bearer"` 或 `"x-api-key"` |
| `profiles.<名>.models` | 否 | 对象，`opus`、`sonnet`、`haiku`、`subagent` 的值是非空字符串 |
| `profiles.<名>.effort` | 否；订阅和第三方 profile 都可以写 | `low`、`medium`、`high`、`xhigh`、`max` 之一 |
| `profiles.<名>.timeout_ms` | 否 | 正整数 |
| `profiles.<名>.permission_mode` | 否 | 字符串 |
| `profiles.<名>.env` | 否 | 对象，值是字符串或数字 |
| `profiles.<名>.extra_args` | 否 | 字符串数组 |

`delegate check` 校验整份配置。「第三方 profile」指没有 `subscription: true` 的 profile。全部合格时，stdout 每个 profile 一行：第三方 profile 是 `<标记><名>\tmodel=<model>\tbase_url=<base_url>`，subscription profile 是 `<标记><名>\tmodel=<model，没写时是 default>\tsubscription`；写了 `effort` 时紧跟在 `model=…` 后面加 `\teffort=<level>`；有 `description` 时行尾再加 `\tdescription=<description>`。默认 profile 的标记是 `* `，其余是两个空格，按名字排序；stderr 一行 `config ok: <配置路径>`；退出码 0。有问题时，stderr 每个问题一行（写出 profile 名和字段名），一次列出全部问题，退出码 3。配置文件不存在、不是合法 JSON 或不是对象时退出码 3。任何情况下 stdout 和 stderr 都不出现 `api_key` 的值。

## 例子

- 两个合格的 profile `cheap`、`strong`，`default: "cheap"` → stdout 两行，`cheap` 那行以 `* ` 开头，退出码 0，输出里没有 key
- `cheap` 缺 `api_key`、`strong` 的 `auth_header` 是 `"weird"` → stderr 两行分别指出，退出码 3
- `default: "nope"` → stderr 指出 `default`，退出码 3
- `profiles: {}` → 退出码 3
- `timeout_ms: 0` → 退出码 3；`timeout_ms: 1` → 合格
- `route_agent_tool: "false"`（字符串）→ 退出码 3
- profile `sub` 是 `{"subscription": true, "description": "hard design work"}` → 那行是 `  sub\tmodel=default\tsubscription\tdescription=hard design work`，退出码 0
- subscription profile 写了 `base_url` 或 `api_key` → stderr 指出那个字段，退出码 3
- `subscription: "yes"`、`description: ""` 或 description 含换行 → 退出码 3
- 第三方 profile 缺 `model` → 退出码 3；subscription profile 缺 `model` → 合格
- `effort: "low"` → 合格，那行是 `* cheap\tmodel=small-model\teffort=low\tbase_url=…`；`effort: "lo"` → stderr 指出 `effort`，退出码 3；订阅 profile 写 `effort: "max"` → 合格
- 文件内容是 `{oops` → 退出码 3
