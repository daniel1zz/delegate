# dispatch

派活：用项目配置的 provider 启动无头 claude -p worker，并把结果交回

## 术语

- **派活**：`delegate run` 把一个任务（prompt）交给一个新的或继续的 worker 会话。
- **worker**：`delegate run` 启动的 `claude -p` 进程，它的模型请求发到所选 profile 的 provider。
- **继承的登录信息**：调用 `delegate` 的进程环境里本来就有的 `ANTHROPIC_*` key、token、地址，以及让 Claude Code 改走 Bedrock、Vertex、Foundry 的开关。

## 业务

- **worker 环境**：worker 进程的环境变量：去掉哪些继承的登录信息、设哪些 provider 变量和标记，以及怎样把负责人原来的环境恢复回来。
- **worker 结果**：worker 的 stdout、stderr 和退出码怎样交回给调用者，包括 worker 最后一条消息不是报告时怎样把报告一并交回。
