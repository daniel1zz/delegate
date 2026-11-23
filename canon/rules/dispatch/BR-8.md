---
id: BR-8
title: 派活前校验配置并选 profile：--profile，否则 --lane 那条线的 profile，否则 default
status: active
business: 派活的门槛
links:
  BR-27: 96f26a62d9f798a1
  BR-28: 11aaef9e52fa47bb
  D-5: aaabcfb49c7a85f3
---

## 规则

`delegate run` 启动 worker 之前，按 BR-3 找到配置，先做 BR-5 的 git 检查，再按 BR-4 校验整份配置（简报包文件的检查见 BR-28）；任一不通过就按对应规则的退出码结束，不启动 worker。然后选 profile：给了 `--profile <名>` 就用它；没给、但给了 `--lane` 且那条线写了 `profile` 时用线的 profile（BR-27、D-5）；否则用配置的 `default`。`--profile`、线的 `profile`、`default` 都取不到（没给 `--profile`，没给 `--lane` 或那条线没写 `profile`，配置也没有 `default`）→ 退出码 3，stderr 说明要给 `--profile` 或设 `default`；给的名字不在 `profiles` 里 → 退出码 3，stderr 列出已有的 profile 名。

## 例子

- 配置 `default: "cheap"`，不带 `--profile` → 用 `cheap`
- 同一配置，`--profile strong` → 用 `strong`
- 配置没有 `default`，不带 `--profile` → 退出码 3，stderr 含 `--profile` 和 `default`
- 配置没有 `default`，线 `design` 写了 `profile: "sub"`，`--lane design` 不带 `--profile` → 用 `sub`，不以 3 退出；线没写 `profile` 时 → 退出码 3
- 配置 `default: "cheap"`，线 `design` 写了 `profile: "sub"`：`--lane design` → 用 `sub`；`--lane design --profile cheap` → 用 `cheap`
- `--profile nope` → 退出码 3，stderr 含 `cheap` 和 `strong`
- `--profile constructor`（或 `toString`、`__proto__` 等 JS 对象自带的名字）→ 退出码 3，`claude` 没有被调用
- 项目里没有配置 → 退出码 3，`claude` 没有被调用
- 配置没被 git 忽略 → 退出码 1，`claude` 没有被调用
- 另一个没被选中的 profile 缺 `api_key` → 退出码 3（整份配置都要合格）
