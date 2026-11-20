# cli

命令行入口：子命令、用法错误和退出码

## 业务

- **退出码**：每种结果对应哪个退出码，以及什么时候 stderr 带 `delegate: ` 开头的说明（BR-1）。

## 术语

- **子命令**：`delegate` 后面的第一个词，比如 `init`、`check`、`run`。
- **worker**：`delegate run` 启动的无头 `claude -p` 进程。
