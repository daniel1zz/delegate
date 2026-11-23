---
id: C-34
title: "BR-11 and BR-5 examples for the behaviour their reviews found (findings
  #1, #2)"
status: open
rules: []
owner_gate: "none: 只补例子，行为早已实现并测试"
advances: "none: 补规则例子"
---

## 为什么

合入后的规则复核开了两条意见：#1（C-24 改 BR-11，stdout 在 BR-21 条件下多两个字段）和 #2（C-27 改 BR-5，`delegate ps` 不做 git 检查），两次都按措辞修改合入，复核认为是行为变化。行为早已实现，C-33 已让对应测试的标题写上 BR-11、BR-5。

## 要改什么

BR-11、BR-5 各补一条例子，写明复核指出的行为，和已有测试（`src/dispatch/report.test.ts` 的 BR-21、BR-11 测试，`src/dispatch/ps.test.ts` 的 BR-25、BR-5 测试）对应。不改代码。

## 教训

无
