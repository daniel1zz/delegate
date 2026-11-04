---
id: BR-7
title: 在 worker 里再派 worker 被拒绝，退出码 1
status: active
---

## 规则

环境变量 `CLAUDE_DELEGATE_CHILD` 非空时（说明当前进程就在一个 worker 里），`delegate run` 退出码 1，stderr 说明这是 worker、请自己完成任务；不读配置、不启动 worker。`delegate check` 和 `delegate init` 不受影响。

## 例子

- `CLAUDE_DELEGATE_CHILD=1 delegate run "x"`，配置正确 → 退出码 1，stderr 含 `worker`，`claude` 没有被调用
- `CLAUDE_DELEGATE_CHILD=1 delegate run "x"`，项目里没有配置 → 仍是退出码 1（先拒绝，不读配置）
- `CLAUDE_DELEGATE_CHILD=1 delegate check` → 照常校验，退出码 0
- `CLAUDE_DELEGATE_CHILD` 为空字符串 → 照常派活
