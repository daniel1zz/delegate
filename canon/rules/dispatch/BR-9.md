---
id: BR-9
title: worker 只用配置的 provider：环境变量和 --settings 都指向它，继承的登录信息被清掉
status: active
business: worker 环境
---

## 规则

所选 profile 是第三方 profile（没有 `subscription: true`，subscription profile 见 BR-20）时，`delegate run` 启动 worker，worker 进程的环境变量：

- 先删掉继承的 `ANTHROPIC_API_KEY`、`ANTHROPIC_AUTH_TOKEN`、`CLAUDE_CODE_OAUTH_TOKEN`、`ANTHROPIC_BASE_URL`、`CLAUDE_CODE_USE_BEDROCK`、`CLAUDE_CODE_USE_VERTEX`、`CLAUDE_CODE_USE_FOUNDRY`；
- 再设置下面这组「provider 变量」（`<p>` 是所选 profile）：`ANTHROPIC_BASE_URL` = `<p>.base_url`；`<p>.auth_header` 是 `"x-api-key"` 时 `ANTHROPIC_API_KEY` = `<p>.api_key`，否则（没写或 `"bearer"`）`ANTHROPIC_AUTH_TOKEN` = `<p>.api_key`，两者只设一个；`ANTHROPIC_MODEL` = `<p>.model`；`ANTHROPIC_DEFAULT_OPUS_MODEL`、`ANTHROPIC_DEFAULT_SONNET_MODEL`、`ANTHROPIC_DEFAULT_HAIKU_MODEL`、`CLAUDE_CODE_SUBAGENT_MODEL` 分别取 `<p>.models` 的 `opus`、`sonnet`、`haiku`、`subagent`，没写的取 `<p>.model`；`ANTHROPIC_SMALL_FAST_MODEL` 与 `ANTHROPIC_DEFAULT_HAIKU_MODEL` 相同；写了 `<p>.timeout_ms` 时 `API_TIMEOUT_MS` = 它的十进制字符串；最后 `<p>.env` 的每一项（数字转成十进制字符串），同名时覆盖前面的值；
- 再设置 `CLAUDE_DELEGATE_CHILD=1`、`CLAUDE_DELEGATE_PROFILE=<所选 profile 名>`、`CANON_WORKER_PROFILE=<所选 profile 名>`（canon 在 worker 会话开始时读它，按项目的 `design_profiles` 认出能设计的 worker），以及 `CANON_SUBAGENT`：给了 `-n <名字>` 时就是这个名字，派发方在 worker 启动前就知道它，可以先 `canon work delegate C-n --to <名字>`；没给 `-n` 时是 `delegate-<worker 会话 id 去掉 `-` 后的前 8 个字符>`，恢复同一个 worker 会话时名字不变。用 canon 的项目会按这个名字把 worker 的认领和合入记成派发它的会话的子 agent。`-n` 的名字含字母、数字、`-`、`_` 以外的字符时（canon 不接受这样的名字），`delegate run` 以用法错误退出（退出码 2），提示写出拿到的名字，不启动 worker；
- 再设置 `CLAUDE_DELEGATE_OWNER_ENV`：一个 JSON 对象，记录前面这些步骤设置或删除的每个变量在父进程里的原值，父进程里没有该变量时记为 `null`；记录变量本身不在对象里。`delegate as-owner` 用它把环境恢复成负责人原来的样子（BR-17）。

同一组 provider 变量还写进一个只有当前用户可读写（权限 600）的临时 JSON 文件 `{"env": {...}}`，用 `--settings <文件>` 传给 worker，这样项目自己的 settings 里的 `env` 不能把 worker 指回别的地址。worker 结束后这个文件被删除。key 不出现在 worker 的命令行参数里。

## 例子

- 父进程有 `ANTHROPIC_API_KEY=parent`、`CLAUDE_CODE_OAUTH_TOKEN=parent`、`CLAUDE_CODE_USE_BEDROCK=1`，profile 默认 `auth_header` → worker 环境里 `ANTHROPIC_AUTH_TOKEN` 是配置的 key，没有 `ANTHROPIC_API_KEY`、`CLAUDE_CODE_OAUTH_TOKEN`、`CLAUDE_CODE_USE_BEDROCK`
- `auth_header: "x-api-key"` → worker 环境里 `ANTHROPIC_API_KEY` 是配置的 key，没有 `ANTHROPIC_AUTH_TOKEN`
- `model: "small"`，`models: {haiku: "tiny"}` → `ANTHROPIC_DEFAULT_HAIKU_MODEL` 和 `ANTHROPIC_SMALL_FAST_MODEL` 是 `tiny`，`ANTHROPIC_DEFAULT_OPUS_MODEL`、`ANTHROPIC_DEFAULT_SONNET_MODEL`、`CLAUDE_CODE_SUBAGENT_MODEL` 是 `small`
- `timeout_ms: 600000`，`env: {"X": 2}` → `API_TIMEOUT_MS=600000`，`X=2`
- worker 运行时 `--settings` 指向的文件权限是 `-rw-------`，内容的 `env` 与上面的 provider 变量相同；`delegate` 退出后文件不存在
- worker 的命令行参数里没有 `api_key` 的值
- 父进程有 `ANTHROPIC_API_KEY=parent`、没有 `ANTHROPIC_BASE_URL`，profile 设了 `ANTHROPIC_BASE_URL` → `CLAUDE_DELEGATE_OWNER_ENV` 是 `{"ANTHROPIC_API_KEY":"parent",...,"ANTHROPIC_BASE_URL":null,...}`
- 选了 profile `sub-opus` → worker 环境里 `CLAUDE_DELEGATE_PROFILE=sub-opus`、`CANON_WORKER_PROFILE=sub-opus`
- `-n gate-fix` → worker 环境里 `CANON_SUBAGENT=gate-fix`，主会话事先 `canon work delegate C-1 --to gate-fix` 后 worker 能直接认领
- `-n "gate fix"` → 退出码 2，提示含 `-n "gate fix"`，worker 没有启动
- 没给 `-n`，worker 会话 id 是 `0f3c9a1e-2b4d-…` → worker 环境里 `CANON_SUBAGENT=delegate-0f3c9a1e`；父进程没有 `CANON_SUBAGENT` → `CLAUDE_DELEGATE_OWNER_ENV` 里它是 `null`
