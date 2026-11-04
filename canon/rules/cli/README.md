# cli

命令行入口：子命令、用法错误和退出码

## 术语

- **子命令**：`delegate` 后面的第一个词，比如 `init`、`check`、`run`。
- **worker**：`delegate run` 启动的无头 `claude -p` 进程。
