# Quickstart: C2 审阅证据验收

以下为实现后的验收步骤。当前计划阶段只验证了历史原文与仓库差异。以 Node.js ≥22.18.0 和已有仓库依赖为前提。输出目录由脚本创建在被审仓库的 `.wenlab/wenlab-docs-audit/` 下。

## 1. 准备真实触发案例

取本机历史报告 `.tmp/20261216T124300/06__content__AGENTS.md` 的 C2 和同轮派发回执。核对提交 `43ab04f` 与 `21e4adc` 下的 `AGENTS.md`、新专项验证指南及 L2 条文。保留原报告原文；若本机临时产物已清理，使用从原报告固化的 C2 测试样本，并记录其来源及完整性。派发回执中的 `gpt-6-luna` 应保留为派发证据，不能替代可核验的实际运行记录。

## 2. 生成并校验 Markdown 工作稿

在本仓库先准备只含 C2 问题的原稿 `.tmp/c2-issues.md` 和来源上下文 `.tmp/c2-context.json`。上下文应携带目标版本及范围所需的可验证信息。执行计划中的命令：

```powershell
node ./src/review-evidence.mjs prepare
node ./src/review-evidence.mjs capture --report .tmp/c2-issues.md --context .tmp/c2-context.json
node ./src/review-evidence.mjs validate
```

`.wenlab/review-pointer.json` 只能是 `{ "output": ".wenlab/wenlab-docs-audit/output-<yyyyMMddTHHmmss>" }`。再分别改成绝对路径、多写 `runId`、或让 `output` 含 `..`，确认对账因此不开始。`.wenlab/.gitignore` 应忽略 `review-pointer.json` 与 `wenlab-docs-audit/`。

审阅技能在输出目录根写入「审阅报告汇总」`audit-input.md`，链接 `batch/work.md`。
模型来源按模型自述写入汇总「执行记录」的「模型来源」字段，无法取得全称时写「未知模型」。
所用版本写入同一节的「所用版本」字段，与「模型来源」并列，记录本轮判定所用规范的完整提交 SHA；无法核实时写「版本未核实」。
`batch/original.md` 与 `batch/work.md` 只含内容质量问题。原始快照保持问题稿字节。
工作稿按[契约](contracts/review-markdown.md)保留原 C2 编号及四个问题字段，使用现行标题格式并追加复核字段。
第一次校验应定位 C2 的「人工复核」占位。填写 `确认缺陷`，保留可选说明为空或保留其原占位，再校验一次。
字段校验应通过。此时尚未对账。

验证围栏代码和原判定证据里的普通 `/*…*/` 不触发。覆盖 LF/CRLF、无问题报告、显示编号重排、重复或复制 ID、未经处置的整项删除，以及必填说明未填。对一个不是 git 仓库的目录运行 `prepare`，确认退出码为 2 且没有新的输出目录。

## 3. 用一次提交完成对账

新批次先调用 `wenlab-docs-reconcile` 按工作稿修订和留存基线差异。用户确认修订结果后调用
`wenlab-docs-finalize` 留存手动差异、提交并对账。命令和产物见[修订交接契约](contracts/revision-handoff.md)。

以下使用已有提交验收历史对账命令。

在本仓库中，C2 的落地提交是 `21e4adc`，其父提交是 `43ab04f`。先确认目标文档出现在这一次提交的路径差异里：

```powershell
git diff --name-only 21e4adc^ 21e4adc -- AGENTS.md
node ./src/review-evidence.mjs reconcile --commit 21e4adc
```

`git diff` 的输出应包含 `AGENTS.md`。
指针所记目录下的 `batch/reconcile.json` 应记下 `21e4adc` 和父提交 `43ab04f`，并能回查同目录的 `original.md` 与 `work.md`。
对账不生成 `trace.md`。这些文件不得出现在该输出目录之外。`audit-input.md` 与 `batch/original.md` 的字节保持审阅技能写出的版本。
重复执行时复用已有 `reconcile.json`。不把修订建议和差异正文做对照。

再分别确认下列情况退出码为 1，且不新增 `reconcile.json`：工作稿仍是占位、不带 `--commit`、`--commit` 指向一个不含 `AGENTS.md` 的提交、目标路径有未提交修改。把人工复核改成「确认误报」后不带 `--commit` 再运行；只有目标文档相对 `audit-input.md` 里的复核 SHA 没有新差异时才通过。命令帮助中不再出现 `accept` 或 `compose`。

## 4. 验证汇总、内容质量稿和对账留存

对普通审阅和分篇审阅两种输入分别完成审阅技能的写出，再运行 `validate-report`。两种都同时执行格式质量和内容质量审阅，都有标题为「审阅报告汇总」的 `audit-input.md`，且 `batch/original.md` 与 `batch/work.md` 只含问题，汇总指向 `batch/work.md` 的链接可解析。对账之后不出现 `report.md` 或 `review-summary.md`。再引入坏链接、重复覆盖、未填占位和校验后改写，确认该轮都不记为对账完成，已有的 `reconcile.json` 仍在，汇总和原始快照未被改写。

以同一组文档准备两个输入。一组是单次审阅结果，另一组是按文档拆分的结果，各分篇可有相同的本地问题编号。在相同规则下分别定稿。两份内容质量稿的条目字段和统一编号一致。汇总不重列问题全文，也没有父子 Agent 报告链接。移除任一分篇结果，汇总标明覆盖未完成。

## 5. 回归并关闭或继续待验证

从同批次 `original.md`、`work.md`、`reconcile.json` 和提交历史核对旧版、新版，以及删除指南链接的边界变体。先固定模型、候选版本、必验案例和预期，再通过写作或语义审阅的正常入口运行对照。

若只有历史 C2 报告和提交差异、旧模型无法执行或边界案例未跑，预期保持待验证。全部必验对照符合条件且覆盖的提交等于对账留下的 `21e4adc` 时，才能生成已验证关闭。检查同一案例可在复发时追加证据并重新打开。

## 6. 仓库验证

```powershell
node ./tests/test-review-evidence.mjs
npm test
```

第一个命令为计划新增测试；全套测试按仓库现有入口验证原格式门禁和审阅包行为。

## 7. 试点验收结果（T034 记录）

记录时点：2026-12-17；记录任务：T034（specs/003-retain-case-evidence）。本节保留当时的观察。现行对账规则见第 3 节：这一次落地提交的父提交恰好是 `43ab04f`，因此当时写下的区间与「相对父提交」的差异一致。

### 7.1 真实文档修改：可复核

- 来源：2026-12-16 内容质量审计的 C2（AGENTS.md「验证章节包含过多低频、按子系统分支的测试步骤」，见本机原报告 `.tmp/20261216T124300/06__content__AGENTS.md` 第 38–46 行，已逐字固化于 `tests/fixtures/review-evidence/c2-original.md`）。
- 修复提交：`21e4adc`（相对被审版本 `43ab04f`，2026-12-16T21:52:46+08:00）。`AGENTS.md` 验证章节移除按子系统分支的低频测试步骤、改为链接新增的 `docs/专项验证指南.md`（+63 行），并同步更新 L2 `AGENTSmd写作规范.md` 等十三条文件。
- 可复核方式（另一位维护者仅凭留存记录即可执行）：
  - `git show 43ab04f:AGENTS.md` 与 `git show 21e4adc:AGENTS.md` 比对验证章节；
  - `git diff 43ab04f 21e4adc -- AGENTS.md docs/专项验证指南.md docs/rules/l2/AGENTSmd写作规范.md`；
  - 当前工作树 `AGENTS.md` 仍保留高频验证入口并链接 `docs/专项验证指南.md`，未被回退。
- 固化快照：`tests/fixtures/review-evidence/c2-context.json` 的 `target` 与 `applicableRules` 已记录 43ab04f/21e4adc 的逐字核对说明及当时适用依据。
- 结论：该真实文档修改可复核，满足 SC-001 中「真实文档修改」一项，无需向记录者索取原会话。

### 7.2 真实且已确认的误报：缺项（SC-001、SC-003 缺口）

- 未取得「真实且已确认的误报」：2026-12-16 审计在 AGENTS.md 上的 C1、C2 两项均确认为真实缺陷并被 `21e4adc` 修复落实，修复后无回退提交，也没有维护者对任一真实发现作出「确认误报」人工判定的记录。因此本仓历史与试点中没有可复核的真实误报。
- 试点中的「确认误报」均为模拟确认，不冒充真实反馈：
  - `.tmp/t014-validate/j-work.md` 对真实 C2 原文填写「人工复核：确认误报」，但条目标识为契约演示 `AUDIT-DEMO-01/C2`；
  - `.tmp/t025-smoke/draft-1.md` 同样填写「确认误报」，条目标识 `SMOKE-ITEM-01`、模型来源 `runtime-smoke-model`。
- 缺项记录：SC-001 要求试点取得一个「真实且已确认的误报」，本次缺项；SC-003 要求的确认误报对照回归（至少覆盖原案例与一个相邻边界案例）随之缺省。

### 7.3 真实且已确认的漏报：缺项（SC-001、SC-003 缺口）

- 未取得「真实且已确认的漏报」：2026-12-16 审计未检出、后经人工确认的真实问题缺乏记录；修复提交之后没有新增审计轮次可供对照。因此本仓历史与试点中没有可复核的真实漏报。
- 回归演示 `.tmp/verify-demo/` 覆盖的原案例为 C2 确认缺陷。演示运行证据把「回归结果」记为「通过」；历史 C2 因历史模型未复跑，保持待验证，与第 5 节预期一致。
- 缺项记录：SC-001 的「真实且已确认的漏报」本次缺项；SC-003 要求的确认漏报对照回归（含相邻边界案例）未满足。

### 7.4 结论与后续

- 试点验收结论：真实文档修改一项通过且可复核；真实误报、真实漏报两项证据未取得，明确记为 SC-001、SC-003 缺项。
- 未以模拟夹具顶替真实反馈：7.2、7.3 节中的「确认误报」「确认漏报」均为模拟判定并已标注出处，不作为真实反馈计入 SC-001、SC-003 的达成。
- 后续补足路径：在真实审计轮次取得维护者对真实发现的「确认误报」「确认漏报」人工判定后，各完成一轮含相邻边界案例的对照回归，即可闭合 SC-001、SC-003。
