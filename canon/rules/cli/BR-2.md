---
id: BR-2
title: 参数写错时退出码 2，stderr 说明哪个参数错了，什么也不做
status: active
business: 退出码
links:
  BR-27: 96f26a62d9f798a1
  D-5: aaabcfb49c7a85f3
---

## 规则

调用 `delegate` 时出现以下任一情况，退出码 2，stderr 一行以 `delegate: ` 开头、写出出错的参数或子命令，不读配置、不写文件、不启动 worker：没有子命令；未知的子命令或选项；需要值的选项没给值；一个子命令不接受的选项（比如 `--force` 不跟 `init`）；位置参数的个数和子命令要求的不一样（`init`、`check` 不接受位置参数，`run` 正好接受一个 prompt，`hook` 正好接受一个事件名 `session-start` 或 `pre-agent`；`as-owner` 要求有 `--` 且它后面至少一个词，没有 `--` 或后面为空也是用法错误）；`run` 的 prompt 是空字符串或只有空白（包括从 stdin 读到的）；`run` 给了 `--new` 却没给 `--lane`，或 `--new` 和 `--resume` 同时给（BR-27、D-5）。`delegate --help` 和 `delegate <子命令> --help` 打印用法并以 0 退出。

## 例子

- `delegate` → 退出码 2，stderr 含 `missing command`
- `delegate nope` → 退出码 2，stderr 含 `nope`
- `delegate toString`（或 `constructor` 等 JS 对象自带的名字）→ 退出码 2，stderr 含这个名字
- `delegate --nope` → 退出码 2，stderr 含 `--nope`
- `delegate check --project`（缺目录）→ 退出码 2，stderr 含 `--project`
- `delegate check --force` → 退出码 2，stderr 含 `--force`
- `delegate check extra` → 退出码 2，stderr 含 `extra`
- `delegate run` → 退出码 2，stderr 含 `run`
- `delegate run a b` → 退出码 2，stderr 含 `quote the prompt`
- `delegate run ""` → 退出码 2，stderr 含 `empty`
- `printf '' | delegate run -` → 退出码 2，stderr 含 `empty`
- `delegate run --profile` → 退出码 2，stderr 含 `--profile`
- `delegate hook` → 退出码 2，stderr 含 `hook`
- `delegate hook nope` → 退出码 2，stderr 含 `nope`
- `delegate as-owner` 或 `delegate as-owner --` → 退出码 2，stderr 含 `as-owner`
- `delegate as-owner echo ok`（没有 `--`）→ 退出码 2，stderr 含 `as-owner`
- `delegate --help` → 退出码 0，stdout 列出 `init`、`check`、`run` 和 `hook`
- `delegate init --help` → 退出码 0，stdout 含 `--force`，不生成任何文件
