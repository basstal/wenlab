---
name: wenlab-docs-finalize
description: >-
  在用户确认按审阅工作稿完成的修订结果后，隔离并留存用户手动修改，关联工作稿条目，
  提交确认后的目标文档，保存提交 SHA 并完成对账。仅在用户已确认全部修订结果时使用。
---

# wenlab 确认修订并对账

<!-- cspell:ignore pathspecs -->

在被审仓库中操作。`<wenlab>` 是本 Skill 真实目录向上找到的 wenlab 仓库根，
以 `docs/文章类型路由.md` 定位。若 Skill 目录是符号链接或联接点，先解析真实位置。
基线、工作稿和对账产物通过固定交接指针定位。
流程详见[修订交接契约](../../../specs/003-retain-case-evidence/contracts/revision-handoff.md)。

## 1. 留存用户确认后的手动改动

确认用户已核对所有修订，仍有异议的文字已经直接改在目标文档中。核对尚未结束时，停在人工核对环节。
如果上次已形成提交并完成手动改动留存，先用步骤 2 的 `verify` 核对原 SHA，通过后从 `reconcile` 继续。
从被审仓库根目录运行：

```text
node "<wenlab>/src/review-revision.mjs" compare
```

比较命令生成从修订基线到当前文档的独立差异 `manual-edits.diff`，列出手动改动涉及的文档、
最终提交应包含的文档和必改项。基线缺失或批次不匹配时，先定位原因。

读取手动差异、基线、`revision-items.md` 和工作稿。
按文件和差异块，把用户改动关联到工作稿条目的 C 编号与稳定标识。
同一差异块涉及多条时，说明各条对应的改动。有明确证据属于额外修改的，记录为无对应条目；
无法区分几个可能的条目时，用具体文件、原文片段和候选条目请用户确认。把关联写入同批次
`manual-edits.md`，每条注明文件、差异块位置、条目和用户实际改动。没有手动改动时写明结果。
以手动差异为范围，避免把此前按工作稿做的修订再写一遍。

## 2. 提交并核对确认版本

有待提交文档时，只以 `compare` 返回的 `documents` 为提交范围。
如果返回的 `missingRequired` 非空，说明有必改项的目标文档在人工确认后已无差异。
交付已保存的手动修改与对应条目，请用户确认该项处置，再以新批次修订或对账。
提交前重跑 `compare`，确认它能复用已保存的手动差异。
用 `git --literal-pathspecs commit --only -m "<提交说明>" -- <目标文档路径>` 生成单父提交。
每条路径单独传给 Git，从而保留工作区已有的其他暂存内容。提交后取完整 SHA，并运行：

```text
node "<wenlab>/src/review-revision.mjs" verify "<完整 SHA>"
```

校验通过后再进行对账。
校验发现提交与已确认版本不同，或提交无法形成时，报告原因，交由用户处理。

```text
node "<wenlab>/src/review-evidence.mjs" reconcile --commit "<完整 SHA>"
```

没有必改项时，直接运行 `node "<wenlab>/src/review-evidence.mjs" reconcile`。
对账成功后运行后置校验：

```text
node "<wenlab>/src/review-evidence.mjs" validate-report
```

按[审阅证据命令契约](../../../specs/003-retain-case-evidence/contracts/review-evidence-cli.md)处理失败。
后置校验失败时，保留已形成的提交和对账证据，说明本轮对账未完成。

## 3. 汇报

报告提交 SHA 或无必改项，以及对账是否完成。
简述用户手动修改了什么、对应哪些工作稿条目，并链接 `manual-edits.md` 及独立差异。
没有手动改动时直接说明。若用户还需处理失败或待确认的条目，给出对应文件和具体动作。
