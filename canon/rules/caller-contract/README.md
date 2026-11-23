# caller-contract

调用方约定：调用 delegate 的主 agent 和脚本能依赖的东西：每种结果对应的退出码、参数写错时怎样报错。支撑域：本身不产生差异，但所有领域的结果都要按它交回给调用方。

依赖：无（其它领域按这里的退出码表退出）。

## 业务

- **退出码**：每种结果对应哪个退出码，以及什么时候 stderr 带 `delegate: ` 开头的说明（BR-1）。

## 术语

- **子命令**：`delegate` 后面的第一个词，比如 `init`、`check`、`run`。
- **worker**：`delegate run` 启动的无头 `claude -p` 进程。
