---
title: 产品
---
# 产品

## 目的

`delegate` 让一个 Claude Code 会话把子任务交给另一个 AI provider 去做：主会话照常走订阅，子任务由无头的 `claude -p` worker 执行，worker 的请求发到 profile 指定的来源：第三方 provider（Anthropic 兼容的接口，用配置的 key 和模型），或者负责人自己的订阅。每个 profile 可以写一句描述，主 agent 按描述给每个子任务选 profile，比如复杂任务用订阅模型、写代码用第三方模型。

它也是这些 worker 的调度中枢：控制同时跑几个、超出时排队，列出所有 worker 的状态和用量，某个 profile 出错时按配置的顺序换到下一个，并让主会话和 worker 互发消息。worker 的运行方式通过适配器标准接入，第一版只有 Claude Code 的 `claude -p`（D-3）。

## 使用者

- 在自己电脑上用 Claude Code 的开发者：想让主会话用订阅里的模型，同时把可以并行、可以用便宜模型的工作交给别的 provider。
- 开发者的主 agent：通过 `delegate` 派活、和 worker 互发消息、读回结果。

## 承诺

- P1 worker 只用 profile 明写的来源：第三方 profile 的 worker，每个模型请求都发到配置的地址，带配置的 key 和模型名，不会悄悄用上主会话的订阅或别的登录信息；只有写了 `subscription: true` 的 profile 才用负责人自己的订阅，而且不会被第三方的 key 或地址带偏。
- P2 配置了才生效：项目里没有 `.claude/delegate.local.json` 时，什么都不改变；有配置时，主会话的 Agent 工具被拦下，子任务一律走 `delegate`。
- P3 key 不进 git：配置文件没有被 git 忽略、或者已经被 git 跟踪时，拒绝运行。
- P4 出错就说清楚：配置缺失、写错、找不到 profile 时报错退出，说明哪里错了、怎么改；绝不退回到订阅或 Agent 工具继续跑。
- P5 主会话和 worker 能互发消息：worker 以指定的名字出现在会话列表里，可以按名字收发消息，跑完后能接着同一个会话继续。
- P6 一条命令开启：`delegate init` 用用户级模板给当前项目生成配置，并让 git 忽略它，不改项目自己的文件。

## 不做的事

- 不做协议转换：只支持 Anthropic 兼容的接口；OpenAI 格式的 provider 要用户自己在中间放转换代理。
- 不替主 agent 选 profile：哪个任务给哪个 profile 由主 agent 按描述决定；delegate 只在配置写明的切换顺序里换 profile（D-2、D-3）。
- 不自动给项目开启：只有用户运行 `delegate init`（或让主 agent 运行）的项目才生效。
- 不拦 Workflow 启动的 agent：只管 Agent 工具。
