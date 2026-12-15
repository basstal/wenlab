# 研究与设计依据

## 多 L1 在上下文中的返回形态

**Decision**: 将 `Specifications.L1` 从单个路径字符串改为**有序路径数组**。新增可选 `Specifications.L2`（字符串或 `null`）。
另提供按文章类型解析路由的能力：在 `get-audit-context` 上增加可选 `-ArticleType`；
未提供文章类型时，不猜测类型，也不再假装「全仓库共用一篇 L1」。

- `-DocumentPath` + `-ArticleType`：按路由解析该类型的 L1 列表与 L2，写入 `Specifications`。
- 仅 `-Path` / 仅 `-DocumentPath` 且无 `-ArticleType`：`Specifications.L1` 为 `[]`，`L2` 为 `null`，
  并保留 `ArticleTypeGuide`；调用方（Skill）判定类型后再带 `-ArticleType` 重查，或调用同一解析模块的导出函数。
- 解析失败（单元格非法、链接无效、文件不可读）：进程非零退出并报错，与 FR-019 一致；不回退为「通用」或空列表成功。

**Rationale**: 现有 Skill 先取上下文再读路由判类型；类型判定是语义步骤，脚本不应猜。
有序数组直接满足 FR-018；可选 `-ArticleType` 避免目录审阅时用单篇 L1 覆盖异质文件。

**Alternatives considered**:
- 继续硬编码《通用写作规范》：无法表达子集 L1，验收失败。
- 上下文输出整张路由表让 Skill 自己拆单元格：Skill 会重复解析逻辑，易与 FR-001 漂移。
- 脚本按文件名自动判类型：误判成本高，且与「用户可指定类型」冲突。

## 路由表解析方式

**Decision**: 新增 `src/context/article-type-routes.mjs`，只解析 `docs/文章类型路由.md` 中标题为 `# L1` 与 `# L2` 的 Markdown 表格。
L1 单元格规则按 FR-001：整格「无」→ 空数组；否则提取 Markdown 链接目标，多行按出现顺序；
相对链接相对路由文件所在目录（`docs/`）解析为绝对路径。L2 单元格：`无` → `null`，否则单个链接。
拒绝逗号/顿号串联、无序列表符号、「无」与链接混写。

**Rationale**: 路由已是权威声明；集中解析可让上下文、测试与将来工具共用同一套合法性规则。

**Alternatives considered**:
- 把路由改成 YAML/JSON：改动面大，且超出本特性「多篇 L1」必要范围。
- Skill 内手写解析：无法保证 FR-002/019 的硬失败与测试覆盖。

## 规范内容迁移策略

**Decision**:
1. 新建 `docs/rules/l1/当前有效文档写作规范.md`，篇首写明职责边界（当前有效、去元叙述、事实源不重复、不写史公约数）。
2. 将 FR-015 所列三条新约束，以及 README / AGENTS / SKILL / 当前状态 各 L2 中可一句话说清的「当前有效 / 不写史」公约数写入该篇。
3. 从上述四篇 L2 删除同义完整重写，仅保留类型增量。
4. 《通用写作规范》保持基座，不迁入上述子集条文；不为迁入而先写入通用再删除。
5. 路由 L1 列：FR-014 类型改为两行链接（先通用、后当前有效）；其余原引用通用的类型保持单链接（单元素列表）；本为「无」的保持「无」。

**Rationale**: 对齐已澄清的第一期范围，消除四篇 L2 硬重复，且不误伤剪藏等类型。

**Alternatives considered**:
- 只改路由不迁条文：与 FR-013 完成定义冲突。
- 把子集条文放进通用：误伤剪藏，已被否决。

## Skill 与规范文档流程

**Decision**:
- `wenlab-docs-write` / `audit` / `diagnose`：判定文章类型后，必须用带 `-ArticleType` 的上下文（或等价导出函数）取得 `Specifications.L1`/`L2`，按序完整阅读；不得再假设 L1 恒为单篇通用。
- 冲突处理按 FR-009：停写停判 → 用户裁定 → 当次可继续，且须改规范或路由后冲突才关闭。
- `wenlab-norm-doc`：升层规则改为「跨 ≥2 个有 L2 的类型且可一句话说清 → 按类型共通特性写入匹配的既有 L1 或新建 L1」；禁止在相关 L2 完整重写；不再假设升入唯一通用篇。

**Rationale**: FR-007/008/009/018/019 的行为主体是 Skill 与规范维护流程。

**Alternatives considered**: 只改上下文不改 Skill 文案：Agent 仍会按旧步骤只读一篇 L1。

## 测试与验证入口

**Decision**: 扩展 `tests/test-project-config.mjs`（及必要的路由解析单测夹具）：
覆盖多 L1 顺序、剪藏不含子集 L1、「无」、非法单元格失败、文件缺失失败。
修改上下文后按 AGENTS 跑 `node ./tests/test-project-config.mjs`；规范落盘后对改动的 Markdown 跑 `local-gate`。

**Rationale**: 现有项目配置测试已锁定 `Specifications.L1` 为单文件名，必须同步契约。

**Alternatives considered**: 只做手工 quickstart：回归易漏。
