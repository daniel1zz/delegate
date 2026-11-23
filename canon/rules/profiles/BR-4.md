---
id: BR-4
title: delegate check 校验每个 profile 并列出它们和描述，不打印 key
status: active
business: 配置校验
links:
  BR-3: ea0b9cdfd183a998
  BR-13: ea74339b0258b549
  BR-23: 4bf6cf42eae6b1af
  BR-24: 7628a2b9e74e73cd
  BR-27: 96f26a62d9f798a1
  BR-28: 11aaef9e52fa47bb
  D-4: 3eaf17331acca134
  D-5: aaabcfb49c7a85f3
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
| `profiles.<名>.requires_reason` | 否 | 布尔值；`true` 时这个 profile 必须写 `description`，而且至少有一段能被 BR-23 的 `--why` 引用（切段和对控制字符的要求都按 BR-23，D-4） |
| `profiles.<名>.max_concurrent` | 否 | 正整数，同一项目里这个 profile 同时最多运行几个 worker（BR-24、D-4） |
| `profiles.<名>.permission_mode` | 否 | 字符串 |
| `profiles.<名>.env` | 否 | 对象，值是字符串或数字 |
| `profiles.<名>.extra_args` | 否 | 字符串数组 |
| `lanes` | 否 | 对象，键是线名：只含字母、数字、`-`、`_`（BR-27、D-5） |
| `lanes.<名>.brief` | 是 | 非空字符串，简报包文件的路径，相对路径按项目根（BR-3）解析；`delegate check` 还检查文件是能读的普通文件、不超过 32768 字节、是合法 UTF-8（BR-28）；`delegate run` 和 BR-13 的提醒只检查它是非空字符串，文件本身只由 `delegate run --lane` 检查被选中的那条线（BR-28），所以别的线的简报包坏了不影响不带 `--lane` 或带别的线的派活 |
| `lanes.<名>.profile` | 否 | 必须是 `profiles` 里的一个名字 |
| `lanes.<名>.description` | 否 | 非空、不含换行的字符串，写这条线管哪类任务 |
| `lanes.<名>.resume_below` | 否 | 数字，不小于 0、不大于 1；上下文占用小于它时才续用，0 表示从不自动续用（BR-27），没写时是 0.5 |

`delegate check` 校验整份配置。「第三方 profile」指没有 `subscription: true` 的 profile。全部合格时，stdout 每个 profile 一行：第三方 profile 是 `<标记><名>\tmodel=<model>\tbase_url=<base_url>`，subscription profile 是 `<标记><名>\tmodel=<model，没写时是 default>\tsubscription`；写了 `effort` 时紧跟在 `model=…` 后面加 `\teffort=<level>`；写了 `max_concurrent` 时在 `base_url=…` 或 `subscription` 后面加 `\tmax_concurrent=<n>`，`requires_reason` 是 `true` 时再加 `\trequires_reason`；有 `description` 时行尾再加 `\tdescription=<description>`。默认 profile 的标记是 `* `，其余是两个空格，按名字排序；有 `lanes` 时，profile 之后每条线一行，按名字排序：`lane <名>\tprofile=<profile，没写时是 default>\tresume_below=<数值>\tbrief=<配置里写的路径>`，有 `description` 时行尾再加 `\tdescription=<description>`；stderr 一行 `config ok: <配置路径>`；退出码 0。有问题时，stderr 每个问题一行（写出 profile 名和字段名），一次列出全部问题，退出码 3。只有简报包文件有问题（字段本身都合格）时，第一行是 `lane brief problems in <配置路径>:`，不写 `invalid config`，最后一行写明 `only delegate run --lane <these lanes> is refused; every other dispatch still works`，因为这时按 BR-28 只有那几条线不能派活（D-5）。配置文件不存在、不是合法 JSON 或不是对象时退出码 3。任何情况下 stdout 和 stderr 都不出现 `api_key` 的值。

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
- `sub` 写 `"requires_reason": true, "max_concurrent": 3` 和 description `hard design work` → 那行是 `  sub\tmodel=default\tsubscription\tmax_concurrent=3\trequires_reason\tdescription=hard design work`，退出码 0；`requires_reason: false` → 那行没有 `requires_reason`
- `requires_reason: "yes"` 或 `1` → stderr 指出 `requires_reason`，退出码 3
- `requires_reason: true` 但没写 `description` → stderr 指出 `requires_reason` 和 `description`，退出码 3
- `requires_reason: true`，description 是 `a\tb。`（唯一的一段含制表符）→ stderr 指出 `requires_reason` 和 `description`，退出码 3；`a\tb，hard design` → 合格（`hard design` 能被引用）
- `requires_reason: true`，description 是 `。`或 `, ;`（切不出任何一段）→ stderr 指出 `requires_reason` 和 `description`，退出码 3；同样的 description 但没写 `requires_reason` → 合格
- `max_concurrent` 是 `0`、`-1`、`2.5` 或 `"3"` → stderr 指出 `max_concurrent`，退出码 3；`max_concurrent: 1` → 合格
- `lanes: {"design": {"profile": "cheap", "brief": ".claude/lanes/design.md", "description": "rule text"}}`，文件存在 → profile 之后一行 `lane design\tprofile=cheap\tresume_below=0.5\tbrief=.claude/lanes/design.md\tdescription=rule text`，退出码 0
- 线缺 `brief`、`brief` 指向不存在的文件、文件 32769 字节或不是合法 UTF-8 → `delegate check` 的 stderr 指出线名和 `brief`，退出码 3；文件 32768 字节 → 合格
- 线的 `profile: "nope"` → stderr 指出线名和 `profile`，退出码 3
- 线名 `my lane` → stderr 指出这个线名，退出码 3
- `resume_below` 是 `-0.1`、`1.5` 或 `"0.5"` → 退出码 3；`resume_below: 0` 或 `1` → 合格，那行是 `resume_below=0` 或 `resume_below=1`
- 线 `design` 的简报包文件被删掉：`delegate check` → 退出码 3，stderr 第一行以 `lane brief problems in` 开头，不含 `invalid config`，含 `every other dispatch still works`；`delegate run -p cheap "x"`（不带 `--lane`）→ 照常启动 worker
