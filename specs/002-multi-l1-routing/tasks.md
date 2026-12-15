---
description: 多篇 L1 规范路由的实施任务清单。
---

# Tasks: 多篇 L1 规范路由

**Input**: Design documents from `/specs/002-multi-l1-routing/`

**Prerequisites**: [plan.md](plan.md)、[spec.md](spec.md)、[research.md](research.md)、
[data-model.md](data-model.md)、[contracts/multi-l1-context.md](contracts/multi-l1-context.md)、
[quickstart.md](quickstart.md)

**Organization**: 按用户故事分组；路径相对于仓库根目录。临时夹具与报告放在 `.tmp/`。
契约破坏性变更：`Specifications.L1` 必须改为有序数组。无新 npm 依赖。

## Format: `[ID] [P?] [Story] Description`

- **[P]**: 可并行（不同文件、不依赖未完成任务）
- **[Story]**: `[US1]`–`[US4]`；Setup / Foundational / Polish 无 Story 标签

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: 确认交付边界与验证入口，无新依赖可装。

- [X] T001 核对 [plan.md](plan.md) 与 [contracts/multi-l1-context.md](contracts/multi-l1-context.md) 的改动文件清单，确认不新增 npm 依赖；用 `node ./src/environment/check-dependencies.mjs` 确认环境可用

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: 路由解析与上下文多 L1 契约；完成前不得开始用户故事增量。

**⚠️ CRITICAL**: No user story work can begin until this phase is complete

- [X] T002 在 `tests/test-project-config.mjs` 写入多 L1 契约回归（`Specifications.L1` 必须为数组；无 `-ArticleType` 时 `L1=[]` 且 `L2=null`；非法单元格与缺失文件须非零退出）；先确认旧代码无法满足新断言
- [X] T003 实现 `src/context/article-type-routes.mjs`：解析 `docs/文章类型路由.md` 的 `# L1`/`# L2` 表；L1 单元格遵守 FR-001（`无`→`[]`；单链接→单元素列表；多链接须换行且顺序保留；拒绝逗号/顿号串联、无序列表符号、「无」与链接混写）；相对链接相对 `docs/` 解析为绝对路径；导出按文章类型查找（匹配整行或顿号别名，规则写进模块注释并被测试固定）
- [X] T004 扩展 `src/context/get-audit-context.mjs`：增加可选 `-ArticleType`；`Specifications.L1` 改为有序字符串数组、`Specifications.L2` 为字符串或 `null`；有类型则调用 T003 解析并校验文件可读；无类型则 `L1=[]`、`L2=null`，禁止再硬编码单篇《通用写作规范》；解析失败非零退出且不回退
- [X] T005 重跑 `node ./tests/test-project-config.mjs`，使 T002 断言通过；修正 T003/T004 直至绿灯

**Checkpoint**: Foundation ready — 可开始用户故事

---

## Phase 3: User Story 1 - 按类型组合加载多篇 L1 (Priority: P1) 🎯 MVP

**Goal**: 各文章类型按路由加载零到多篇 L1 与至多一篇 L2；README 等含「当前有效」，剪藏等不含。

**Independent Test**: 对含当前有效与不含当前有效的两类文档各跑一次带 `-ArticleType` 的上下文解析，核对 `L1` 成员与顺序与路由一致且互不串用。

### Implementation for User Story 1

- [X] T006 [US1] 新建 `docs/rules/l1/当前有效文档写作规范.md`：篇首写明职责边界（当前有效 / 去元叙述 / 事实源不重复 / 不写史公约数）；正文可先放骨架，完整条文在 US2 补齐；须可被路由链接且文件可读
- [X] T007 [US1] 更新 `docs/文章类型路由.md` 的 L1 列：凡需 L1 的行符合 FR-001；README.md、AGENTS.md、SKILL.md（含 Agent Skill）、规范·标准 为两行链接（先 `rules/l1/通用写作规范.md`、后 `rules/l1/当前有效文档写作规范.md`）；剪藏等不引用当前有效；原为「无」的保持「无」；同步修正文中仍写「单篇 L1」的说明
- [X] T008 [US1] 用 `node ./src/context/get-audit-context.mjs -DocumentPath … -ArticleType …` 核对 README 类 `L1.length===2` 且顺序正确、剪藏类不含当前有效、L1 为「无」的类型得到 `[]`（对齐 [quickstart.md](quickstart.md)）
- [X] T009 [P] [US1] 更新 `.agents/skills/wenlab-docs-write/SKILL.md`：判定类型后须带 `-ArticleType`（或等价导出）取得 `Specifications.L1`/`L2`；按序完整阅读多篇 L1 再读 L2；结果中可列出路径；禁止假设 L1 恒为单篇通用
- [X] T010 [P] [US1] 更新 `.agents/skills/wenlab-docs-audit/SKILL.md`，采用与 T009 相同的多 L1 加载与失败停步约定
- [X] T011 [P] [US1] 更新 `.agents/skills/wenlab-docs-diagnose/SKILL.md`，采用与 T009 相同的多 L1 加载与失败停步约定
- [X] T012 [US1] 对改动的 `docs/文章类型路由.md` 与 `docs/rules/l1/当前有效文档写作规范.md` 跑 `node ./src/local-gate.mjs -Path <文件>`，退出码 0

**Checkpoint**: User Story 1 可独立验证（上下文 + 路由 + Skill 加载约定）

---

## Phase 4: User Story 2 - 跨类型共享约束只维护在 L1 (Priority: P1)

**Goal**: FR-015 共享约束只在《当前有效文档写作规范》完整出现；四篇 L2 无同义完整重写；norm-doc 禁止跨 L2 复制。

**Independent Test**: 抽查至少 3 条曾跨多篇 L2 的约束，确认仅在一篇 L1 有完整表述，相关 L2 只留类型增量。

### Implementation for User Story 2

- [X] T013 [US2] 将 FR-015 (1)(2)(3)(4) 完整写入 `docs/rules/l1/当前有效文档写作规范.md`（事实源不重复；删结构已表达的归属说明；删文档元叙述；当前有效/不写史公约数）；不得先写入 `docs/rules/l1/通用写作规范.md` 再删除
- [X] T014 [P] [US2] 从 `docs/rules/l2/READMEmd写作规范.md` 删除已升入当前有效 L1 的同义完整重写，仅保留 README 类型增量（如选型试用等）
- [X] T015 [P] [US2] 从 `docs/rules/l2/AGENTSmd写作规范.md` 删除已升入 L1 的同义完整重写，仅保留 AGENTS 类型增量
- [X] T016 [P] [US2] 从 `docs/rules/l2/SKILLmd写作规范.md` 删除已升入 L1 的同义完整重写，仅保留 SKILL 类型增量
- [X] T017 [P] [US2] 从 `docs/rules/l2/当前状态文档写作规范.md` 删除已升入 L1 的同义完整重写，仅保留当前状态类型增量
- [X] T018 [US2] 更新 `.agents/skills/wenlab-norm-doc/SKILL.md`：跨 ≥2 个具有 L2 的类型且可一句话说清的约束必须写入匹配的 L1，禁止在相关 L2 完整重写；单类型增量仍写 L2
- [X] T019 [US2] 对 T013–T017 涉及的 Markdown 逐文件跑 `node ./src/local-gate.mjs -Path <文件>`；人工抽查 SC-002（至少 3 条无 L2 完整重写）

**Checkpoint**: User Story 2 可独立验证（条文只在一处 L1）

---

## Phase 5: User Story 3 - 辨认并选用正确的 L1 篇 (Priority: P2)

**Goal**: 维护者能凭职责说明与路由判断条文进哪篇 L1；norm-doc 按类型共通特性选篇或新建。

**Independent Test**: 用预置 5 条样例约束做归属选择，正确率至少 4/5（SC-003）。

### Implementation for User Story 3

- [X] T020 [P] [US3] 核对并补强 `docs/rules/l1/通用写作规范.md` 与 `docs/rules/l1/当前有效文档写作规范.md` 篇首职责边界，使「当前有效面」与基座面可区分
- [X] T021 [P] [US3] 更新 `AGENTS.md` 仓库地图：列出两篇 L1 及 `docs/文章类型路由.md` 为多 L1 权威入口；验证节如需则注明改上下文后跑 `tests/test-project-config.mjs`
- [X] T022 [US3] 更新 `.agents/skills/wenlab-norm-doc/SKILL.md`：升层时依据升入前共享该约束的文章类型共通特性选择既有 L1 或新建 L1 并改路由；禁止未对照共通特性随意塞篇；禁止假设凡共享都进《通用写作规范》
- [X] T023 [US3] 在 `specs/002-multi-l1-routing/` 下新增验收用预置样例（建议 `checklists/l1-placement-samples.md`）：5 条样例约束 + 标准归属答案，供 SC-003 使用
- [X] T024 [US3] 按 T023 样例做一次归属演练，记录是否达到 ≥4/5；不足则改职责说明或样例后重试

**Checkpoint**: User Story 3 可独立验证（选篇可判定）

---

## Phase 6: User Story 4 - 多篇 L1 冲突时可见且可裁定 (Priority: P2)

**Goal**: 冲突时列来源、停写停判；裁定后当次可继续，须改规范/路由后冲突才关闭。

**Independent Test**: 构造冲突样例走写作或审阅流程，确认裁定前无依赖冲突条款的写改/完整合规结论。

### Implementation for User Story 4

- [X] T025 [P] [US4] 在 `.agents/skills/wenlab-docs-write/SKILL.md` 写入 FR-009 行为：冲突列来源；裁定前停止依赖冲突条款的写改与合规判定；裁定后当次可继续；未改规范/路由不得宣称冲突已关闭；不得把裁定自动写成持久规则
- [X] T026 [P] [US4] 在 `.agents/skills/wenlab-docs-audit/SKILL.md` 写入与 T025 相同的冲突停步与关闭条件
- [X] T027 [P] [US4] 在 `.agents/skills/wenlab-docs-diagnose/SKILL.md` 写入与 T025 相同的冲突停步与关闭条件（诊断涉及规范判定时）
- [X] T028 [US4] 按 [quickstart.md](quickstart.md) 用临时冲突条文（可放 `.tmp/`）手工演练一次：确认输出列来源且裁定前无完整合规结论（SC-004）

**Checkpoint**: User Story 4 可独立验证

---

## Phase 7: Polish & Cross-Cutting Concerns

**Purpose**: 端到端验收与说明收口

- [X] T029 按 [quickstart.md](quickstart.md) 完整跑通：`tests/test-project-config.mjs`、上下文多 L1 命令、相关 `local-gate`、Skill 加载说明抽查（SC-001/SC-005）
- [X] T030 [P] 检查 `docs/格式质量门禁说明.md` 等是否仍写死「单篇 L1」上下文字段；若有则改为数组语义（仅改与本特性冲突的表述）
- [X] T031 确认 `docs/文章类型路由.md` 示例表与 L1/L2 主表不矛盾；`knip`/无关重构不做

---

## Dependencies & Execution Order

### Phase Dependencies

- **Phase 1 Setup**: 无依赖
- **Phase 2 Foundational**: 依赖 Setup；**阻塞**全部用户故事
- **Phase 3 US1**: 依赖 Foundational（MVP）
- **Phase 4 US2**: 依赖 US1 中 T006/T007（当前有效文件与路由已存在）
- **Phase 5 US3**: 依赖 US2 条文落盘（职责边界才稳定）
- **Phase 6 US4**: 依赖 US1 Skill 多 L1 加载约定（T009–T011）；可与 US3 并行
- **Phase 7 Polish**: 依赖计划交付的用户故事完成

### User Story Dependencies

- **US1**: Foundational 之后即可；MVP
- **US2**: 依赖 US1 的当前有效文件与路由挂接
- **US3**: 依赖 US2 的完整条文与去重
- **US4**: 依赖 US1 的 Skill 多 L1 流程；与 US3 无硬依赖

### Parallel Opportunities

- T009/T010/T011 可并行（三份 Skill）
- T014/T015/T016/T017 可并行（四篇 L2）
- T020/T021 可并行
- T025/T026/T027 可并行
- US4 可在 US1 Skill 完成后与 US3 并行

### Parallel Example: User Story 2

```text
T014 清理 docs/rules/l2/READMEmd写作规范.md
T015 清理 docs/rules/l2/AGENTSmd写作规范.md
T016 清理 docs/rules/l2/SKILLmd写作规范.md
T017 清理 docs/rules/l2/当前状态文档写作规范.md
```

---

## Implementation Strategy

### MVP First (User Story 1 Only)

1. 完成 Phase 1–2  
2. 完成 Phase 3 US1（解析 + 路由多 L1 + Skill 加载）  
3. **STOP**：用上下文命令验证 README vs 剪藏  

### Incremental Delivery

1. US1 → 可按类型加载多 L1  
2. US2 → 共享条文单点维护  
3. US3 → 选篇可判定  
4. US4 → 冲突可裁定  
5. Polish → quickstart 全绿  

### Suggested MVP Scope

仅 **User Story 1**（含 Foundational）：路由多 L1 可解析、FR-014 类型挂两篇、Skill 按数组加载。

---

## Notes

- 全部任务均为 `- [ ]` + `Txxx` + 可选 `[P]`/`[USn]` + 含路径的描述  
- 规范修订遵循 wenlab-norm-doc；写回后跑 local-gate  
- 不要把 FR-015 条文写入《通用写作规范》  
- 冲突裁定落实改文件前，不得宣称仓库级冲突已关闭  

## Phase 8: Convergence

- [X] T032 修正 `docs/文章类型路由.md` 第 69 行「均可在下方 L1 表核对引用」的错误方位指代（L1 表位于该段上方第 44–67 行，下方为 L2 表），使其与第 71 行「上表」一致并通过 `node ./src/local-gate.mjs -Path docs/文章类型路由.md` per FR-010 (partial)

