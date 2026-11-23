# dispatch

派活：用项目配置的 provider 启动无头 claude -p worker，并把结果交回

## 术语

- **派活**：`delegate run` 把一个任务（prompt）交给一个新的或继续的 worker 会话。
- **worker**：`delegate run` 启动的 `claude -p` 进程，它的模型请求发到所选 profile 的 provider。
- **名额**：一个 profile 写了 `max_concurrent` 时，同一项目（BR-3 的项目根）里同时能运行的这个 profile 的 worker 数。什么时候占上、什么时候释放按 BR-24。
- **线**：配置 `lanes` 里的一项，代表一类任务（例如设计、录帧验收）；有自己的简报包，可以指定默认 profile。派活时用 `--lane <名>` 指定。
- **线的上一次运行**：这个项目里带同一个 `--lane` 的 `delegate run` 中开始得最晚的那一次（D-5）。
- **上下文占用**：一个会话最后一条 assistant 消息的输入 token（`input_tokens` + `cache_read_input_tokens` + `cache_creation_input_tokens`）除以它所用模型的上下文窗口。
- **继承的登录信息**：调用 `delegate` 的进程环境里本来就有的 `ANTHROPIC_*` key、token、地址，以及让 Claude Code 改走 Bedrock、Vertex、Foundry 的开关。

## 业务

- **worker 环境**：worker 进程的环境变量：去掉哪些继承的登录信息、设哪些 provider 变量和标记，以及怎样把负责人原来的环境恢复回来。
- **worker 结果**：worker 的 stdout、stderr 和退出码怎样交回给调用者，包括 worker 最后一条消息不是报告时怎样把报告一并交回。
- **派活的门槛**：启动 worker 之前，profile 配置要求的条件：派活理由（`--why`）和同时运行数上限，超出上限时排队等名额。
- **分线**：配置里声明的线（一类任务）怎样派活：同一条线什么时候续用上一个会话、什么时候新开，以及每次都带给 worker 的这条线的简报包（D-5）。
- **worker 总览**：列出这个项目里正在运行和正在排队的 worker，以及它们的 profile、名字、会话 id 和派活理由。
