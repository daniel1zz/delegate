---
id: C-35
title: Publish @danielzz/delegate to npm
status: done
rules:
  - BR-14
  - BR-29
  - BR-30
owner_gate: 发布 @danielzz/delegate@0.1.0 到 npm
advances: "none: 只增加分发方式，不改变 P1 到 P6"
passes:
  BR-14: bd8d44fffff2b361 test
  BR-29: 0f36602d199ecc74 test
  BR-30: 9c02f36357526fae test
---

## 为什么

负责人要把 delegate 发布成公开 npm 包，并选择名称 `@danielzz/delegate`、首版 `0.1.0`。当前包仍标为 private、没有版本和命令入口；现有构建产物是构建机器专用的编译二进制，不能作为跨平台的唯一 npm 产物。

## 要改什么

按 D-7 保留现有本地编译命令，新增 npm 的 Bun JavaScript 单文件构建和 `prepack`，设置包名、版本、公开访问、`bin` 和发布文件白名单，并写英文安装说明。BR-29 规定 npm 包入口和脱离 npm 文件后的行为；BR-14 增加 JavaScript 单文件的复制安装。按负责人随后确定的首版范围和 D-8，新增 BR-30 的 `delegate provider set`，让首次配置需要手动编辑的 JSON 文件数从 1 降为 0。测试从真实 CLI、`npm pack` 和临时全局安装入口验证，不访问真实 HOME 或模型服务。

## 方案依据

复用 BR-14 的复制和原子替换行为，新选择的是 npm 产物形式。D-7 对比了跨平台 Bun 单文件、分平台编译二进制和直接发布 TypeScript 源码；D-8 对比了专用 provider 命令、通用 JSON 路径命令和只写项目配置。最坏故障是使用者从 npx 安装后缓存被清理，已安装命令随之失效；因此验收必须删除整个临时 npm prefix 后再运行安装目录的命令。官方 Bun 文档和本机构建实验分别证明编译产物的平台限制及 JavaScript 单文件可执行；若其他平台不能用同一 JavaScript 文件执行，或删除 npm 文件后命令失败，这个方案就被证伪。

D-7、D-8 保持 proposed：订阅 worker 两次以 unrecognized_model 失败，负责人随后明确选择不用付费独立评审，因此 canon-design 的独立挑战未执行，不能用主会话自评冒充。

## 陷阱和假设

`dist/delegate` 被 git 忽略，必须由 `prepack` 重建；不能把本机 `bun run build` 的编译二进制直接上传。发布和安装验收使用 Bun 1.4.4、npm 11.9.0；其他操作系统只验证产物不含平台专用二进制，不在本机实际执行。

## 验收

`ACCEPT · SELF-VERIFIED`（负责人选择不做独立评审，执行和判定都在主会话）。快速验收覆盖 BR-14（P1）、BR-29（P0）、BR-30（P0），三项 H1/H2/H3 均通过；friction 5、error recovery 4、rule fidelity 5。

- BR-29：`npm pack`、临时全局安装、删除 prefix 后 `--help` 退出 0；tarball 内容另有 `src/install/npm-package.test.ts` 固定。
- BR-30：从真实打包命令配置 provider，重复执行内容一致，`--api-key` 退出 2 且文件不变，随后 `init/check` 退出 0、git 状态干净；伪终端里输入的假 key 不出现在终端记录，文件里的值与输入一致。证据：`/tmp/c35-uat2-evidence.PhKmte`、`/tmp/c35-tty5-evidence.JIPY37`。
- BR-14：同一旅程里的复制安装和重复安装通过，编译版、源码版及软链接由 `src/install/install.test.ts` 回归。

首次验收脚本漏设 HOME，误写真实模板和安装副本；发现后立即从原项目配置恢复 main 的 base_url/api_key/model，并用 main 重新构建安装。修正后导出临时 HOME 重跑才得到以上结果。未覆盖其他操作系统、真实 provider 模型请求、真人易用性测试及写入中途强制终止。

## 教训

订阅 worker 继承的模型别名可能让 Claude Code 报 unrecognized_model → 待负责人确认是否增加环境清理和回归测试；本变更不改 dispatch。项目的 issue 命令因没有 GitHub remote 无法记录这个问题。

手工验收脚本漏设 HOME 会写真实用户配置 → 待负责人确认是否把真实入口验收固化成默认隔离 HOME 的脚本；本次只恢复现场并用临时 HOME 重跑，未新增固化机制。
