# routing

分流：配置了 delegate 的项目里，拦下 Agent 工具，让子任务走 delegate run

## 业务

- **Agent 工具的拦截**：开着分流时拦下 Agent 工具、什么情况放行（BR-12）。
- **会话开始的提醒**：会话开始时告诉它 Agent 工具是否被拦、有哪些 profile、怎么检查配置（BR-13）。

## 术语

- **hook**：Claude Code 在会话开始（SessionStart）和调用工具之前（PreToolUse）运行的命令；`delegate hook <事件>` 就是这样的命令，由 `delegate init` 登记在项目的 `.claude/settings.local.json` 里（BR-16、D-1），只在开启了 delegate 的项目里运行。
- **拦下**：PreToolUse hook 在 stdout 输出 `permissionDecision: "deny"` 的 JSON，Claude Code 就不执行这次 Agent 调用，并把理由告诉模型。
- **分流开着**：项目有配置文件，且配置里 `route_agent_tool` 不是布尔值 `false`。
