---
id: C-32
title: "delegate check: a lane's broken brief says only that lane is refused,
  not that the whole config is invalid"
status: done
rules: []
owner_gate: "none: 只改 delegate check 的报错文字，行为不变"
advances: "none: 报错写清楚"
passes:
  BR-4: df3b2a5366e66ebc test
---

## 为什么

主神空间的会话 2026-11-23 报告：先把 `lanes` 写进配置、简报包文件还没合进 main 时，以为 delegate 把整个配置判为无效、所有派活都会失败。实际复现（本机安装的 delegate）：不带 `--lane` 的 `delegate run` 照常启动（退出码 0），`--lane design` 退出码 3，只有 `delegate check` 退出码 3，第一行是 `invalid config`，读起来像整份配置不能用。

## 要改什么

BR-4：只有简报包文件有问题时，`delegate check` 的第一行改为 `lane brief problems in <路径>:`，最后一行写明只有这些线的 `--lane` 派活被拒绝，其他派活照常。退出码仍是 3。代码 `src/profiles/check.ts`，测试 `src/dispatch/lanes.test.ts`。

## 教训

无
