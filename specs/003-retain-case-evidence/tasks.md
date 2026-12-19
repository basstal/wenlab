---

description: "Task list for 规范迭代案例与证据留存"
---

# Tasks: 规范迭代案例与证据留存

**Input**: Design documents from `/specs/003-retain-case-evidence/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/, quickstart.md

**Tests**: plan.md 与 quickstart.md 要求更新现有契约测试，因此下列故事阶段包含对应测试任务。

**Organization**: 按用户故事分组。现有实现仍使用 `draft` 绝对路径、`compose` 和 `report.md`，这些任务把它们改到固定指针、输出目录和三份审阅文件。

## Format: `[ID] [P?] [Story] Description`

- **[P]**: 可并行（不同文件，且不依赖未完成任务）
- **[Story]**: 用户故事标签，仅故事阶段使用
- 描述中写明文件路径

## Path Conventions

- 单项目：仓库根目录的 `src/`、`tests/`、`.agents/skills/`、`.wenlab/`、`docs/`

## Phase 1: Setup

**Purpose**: 把命令面收成当前契约，不新增依赖

- [X] T001 在 `src/review-evidence.mjs` 的帮助文本中只列出 `prepare`、`capture`、`validate`、`reconcile`、`validate-report`、`verify-case`，并写明退出码 0、1、2 与 `specs/003-retain-case-evidence/contracts/review-evidence-cli.md` 一致；删除 `accept` 与 `compose`

---

## Phase 2: Foundational

**Purpose**: 所有故事共用的指针、输出目录边界和初始化忽略规则

**⚠️ CRITICAL**: 完成本阶段之前，不开始任何用户故事

- [X] T002 在 `src/review/evidence-batch.mjs` 实现 `.wenlab/review-pointer.json` 的读写。JSON 只含 `output`。值是相对该 git 仓库根的路径，使用 `/`，不以 `/` 开头，不含 `..`。绝对路径、空值、跳出仓库、目录不存在或其他字段时失败，且不改写目标文档、不写输出目录
- [X] T003 [P] 在 `src/review/evidence-store.mjs` 固定输出目录内的路径 `audit-input.md`、`batch/original.md`、`batch/work.md`、`batch/context.json`、`batch/trace.md`、`batch/reconcile.json` 和 `batch/cases/`，并拒绝把这些文件写到该输出目录之外。不再登记 `report.md` 与 `review-summary.md`
- [X] T004 [P] 在 `src/init.mjs` 保证目标仓库 `.wenlab/.gitignore` 含 `review-pointer.json`。已有该忽略文件时只补这一行，不删除其他规则

**Checkpoint**: 指针和输出目录边界可被后续命令调用

---

## Phase 3: User Story 1 - 从真实修改和审阅反馈留存证据 (Priority: P1) 🎯 MVP

**Goal**: 审阅技能在 git 仓库内交出「审阅报告汇总」、内容质量原始快照和工作稿。对账技能只在 `batch/` 追加对账留存。

**Independent Test**: 按 `specs/003-retain-case-evidence/quickstart.md` 第 2 至 4 节，确认相对路径指针、三份审阅文件、有必改项的单父提交、无必改项且无新差异，以及非 git 目标退出码 2 且不创建目录。

### Tests for User Story 1

- [X] T005 [P] [US1] 在 `tests/test-review-evidence.mjs` 先写会失败的契约测试，覆盖 `output` 只有仓库相对路径、绝对路径或多字段被拒绝、非 git 目标退出码 2 且不回落当前工作目录、`audit-input.md` 标题为「审阅报告汇总」并链接 `batch/work.md`、`batch/original.md` 与 `batch/work.md` 只含内容质量问题
- [X] T006 [P] [US1] 在 `tests/test-review-acceptance.mjs` 删除例外、逾期和补核用例，改为验证失败或合格提交失败时不创建 `batch/reconcile.json`，且对账不改写 `audit-input.md` 与 `batch/original.md`

### Implementation for User Story 1

- [X] T007 [US1] 在 `src/review-evidence.mjs` 与 `src/review/evidence-workflow.mjs` 实现 `prepare`：只从被审文档所在 git 仓库定位，创建 `.tmp/wenlab-docs-audit/output-<yyyyMMddTHHmmss>/` 和 `batch/`，覆盖写入指针。定位失败时直接拒绝，不使用 `process.cwd()` 顶替，也不创建目录
- [X] T008 [US1] 在 `src/review-evidence.mjs` 与 `src/review/evidence-workflow.mjs` 把 `capture` 改为读取指针，在 `batch/` 写入 `original.md`、`work.md` 和含复核 commit SHA 的 `context.json`。两份 Markdown 只含内容质量问题，不含文章分类和过程汇报。问题稿不同时拒绝覆盖 `original.md`
- [X] T009 [US1] 在 `src/review-evidence.mjs` 与 `src/review/evidence-markdown.mjs` 把 `validate` 改为只读指针下的 `batch/work.md`。人工复核只接受「确认缺陷、确认误报、证据不足、范围外」。占位未填时不写 `reconcile.json`
- [X] T010 [US1] 在 `src/review/evidence-reconcile.mjs` 实现 `reconcile`：读取固定指针。有必改项时 `--commit` 必须是单父提交，且必改文档出现在相对父提交的 `git diff <parent> <sha> --name-only` 中。无必改项时不得带 `--commit`，并确认相对 `context.json` 的复核 SHA 没有新差异。通过后只写 `batch/trace.md`、`batch/reconcile.json` 和 `batch/cases/`。行号不参与通过判断
- [X] T011 [US1] 从 `src/review-evidence.mjs` 与 `src/review/evidence-acceptance.mjs` 删除 `accept`、`compose`、例外批准、逾期和补核的命令分发
- [X] T012 [US1] 在 `src/review/evidence-report-validation.mjs` 把 `validate-report` 改为只校验 `batch/` 的对账留存是否绑定工作稿版本和 SHA，并确认 `audit-input.md` 与 `batch/original.md` 仍是审阅技能写出的字节。失败时保留 `reconcile.json`，该轮不记为对账完成。删除对 `src/review/evidence-compose.mjs` 生成 `report.md` 与 `review-summary.md` 的调用
- [X] T013 [P] [US1] 更新 `.agents/skills/wenlab-docs-audit/SKILL.md`：目标不是 git 仓库时，格式质量、内容质量和证据命令都不开始。下一步只说明打开 `batch/work.md` 并填写「人工复核」和必要的「人工说明」，不要求人工审阅格式质量，也不要求人工指定指针
- [X] T014 [P] [US1] 更新 `.agents/skills/wenlab-docs-reconcile/SKILL.md`：自行读取 `.wenlab/review-pointer.json`，验证工作稿，按必改项提交后调用 `reconcile`，再调用 `validate-report`。不生成过程汇报，不改写 `audit-input.md` 与 `batch/original.md`

**Checkpoint**: 用户故事 1 可按 quickstart 第 2 至 4 节独立验证

---

## Phase 4: User Story 2 - 从同一份证据确定应修订的位置 (Priority: P2)

**Goal**: 归因只使用批次内已留存的证据，并让 wenlab 规范文档命中项目 L3

**Independent Test**: 用 `batch/work.md`、`batch/trace.md`、`batch/reconcile.json` 和 `batch/cases/` 还原一条归因。`docs/rules/` 下一篇规范与 `docs/规范候选条文审查要点.md` 命中该 L3，其他 Markdown 不命中。

### Tests for User Story 2

- [X] T015 [P] [US2] 在 `tests/test-review-attribution.mjs` 断言归因不调用 `src/review/evidence-acceptance.mjs`，并且只从 `batch/work.md`、`batch/trace.md`、`batch/reconcile.json` 与 `batch/cases/` 读取

### Implementation for User Story 2

- [X] T016 [US2] 在 `src/review/evidence-attribution.mjs` 与 `src/review/evidence-cases.mjs` 去掉对 `src/review/evidence-acceptance.mjs` 的调用，只从批次目录生成或查找归因
- [X] T017 [P] [US2] 在 `.wenlab/l3.yaml` 将 `specification` 设为 `docs/规范候选条文审查要点.md`，`include` 设为 `docs/rules/**/*.md` 与 `docs/规范候选条文审查要点.md`，并替换虚构示例。在 `docs/文章类型路由.md` 把「wenlab 仓库中的规范、标准文档」示例的 L3 从「无」改为这篇审查要点

**Checkpoint**: 用户故事 1 与 2 都可独立验证

---

## Phase 5: User Story 3 - 回放历史案例并验收修订 (Priority: P3)

**Goal**: 回归关闭只认对账留下的 commit SHA

**Independent Test**: 案例草稿只填写「回归结果」。覆盖的 SHA 与 `batch/reconcile.json` 不一致时不能关闭。

### Tests for User Story 3

- [X] T018 [P] [US3] 在 `tests/test-review-regression.mjs` 断言关闭所覆盖的 SHA 必须等于 `batch/reconcile.json` 的 SHA，并且不再读取例外或补核

### Implementation for User Story 3

- [X] T019 [US3] 在 `src/review/evidence-regression.mjs` 删除「实际接收版本」和例外补核。关闭条件只比较案例草稿与 `batch/reconcile.json` 的 commit SHA

**Checkpoint**: 三个用户故事都可独立验证

---

## Phase 6: Polish & Cross-Cutting Concerns

**Purpose**: 让仓库说明和快速验证与新命令一致

- [X] T020 [P] 更新 `docs/专项验证指南.md` 中仍写着 `accept`、`compose` 或接收的审阅证据命令，使它们指向 `prepare`、`capture`、`validate`、`reconcile`、`validate-report`
- [X] T021 按 `specs/003-retain-case-evidence/quickstart.md` 第 2 至 6 节运行验收，并在仓库根目录执行 `npm test`

---

## Dependencies & Execution Order

### Phase Dependencies

- Setup 无前置
- Foundational 依赖 Setup，并阻塞全部用户故事
- 用户故事都依赖 Foundational。故事之间可按 P1 → P2 → P3 顺序做，也可以分人并行
- Polish 依赖要交付的用户故事。只做 MVP 时，完成用户故事 1 后即可执行 quickstart 第 2 至 4 节

### User Story Dependencies

- 用户故事 1 不依赖故事 2、3
- 用户故事 2 只消费故事 1 留下的批次文件，测试夹具可自备
- 用户故事 3 只消费 `batch/reconcile.json`，不调用接收逻辑

### Within Each User Story

- 先写该故事的测试并确认失败，再改实现
- `prepare` 先于 `capture`，`capture` 先于 `validate` 与 `reconcile`
- 两份技能在 T012 之后编写

### Parallel Opportunities

- T003 与 T004 可并行
- T005 与 T006 可并行，并应在 T007 之前写成失败测试
- T013 与 T014 可在 T012 之后并行
- T015 与 T017 可并行
- T018 可与故事 2 的测试并行
- T020 可与已完成故事的收尾并行

---

## Parallel Example: User Story 1

```bash
# 先同时写两个会失败的契约测试：
# tests/test-review-evidence.mjs
# tests/test-review-acceptance.mjs

# T012 完成后同时改两份技能：
# .agents/skills/wenlab-docs-audit/SKILL.md
# .agents/skills/wenlab-docs-reconcile/SKILL.md
```

---

## Implementation Strategy

### MVP First (User Story 1 Only)

1. 完成 Phase 1 与 Phase 2
2. 完成用户故事 1
3. 用 quickstart 第 2 至 4 节停下来验收
4. 再做用户故事 2 和 3

### Incremental Delivery

1. Setup 与 Foundational 完成后，指针和输出目录边界可用
2. 用户故事 1 交付审阅交接与对账留存
3. 用户故事 2 交付归因和本仓库 L3
4. 用户故事 3 交付回归关闭
5. Phase 6 跑完整 quickstart 与 `npm test`

### Parallel Team Strategy

1. 一起完成 Phase 1 与 Phase 2
2. 之后可以分工：一人做故事 1 的命令，一人准备故事 2 的 L3 与归因测试，一人准备故事 3 的回归测试
3. 故事 1 的命令落地前，不合并依赖真实指针行为的技能修改

---

## Notes

- `[P]` 表示不同文件且不依赖未完成任务
- 用户故事阶段的任务带 `[US1]`、`[US2]` 或 `[US3]`
- 人工复核只接受「确认缺陷、确认误报、证据不足、范围外」
- 稳定条目 ID 不由行号或显示编号推导
- 行号不参与对账是否通过
- 有必改项时，`--commit` 是对账技能形成提交后传给命令的参数，不是指针字段
- 不要把产物写到指针所记输出目录之外

---

## Phase 7: Convergence

- [X] T022 在本仓库 `.wenlab/.gitignore` 写入 `review-pointer.json`，使该指针按计划被忽略；已有忽略文件时只补这一行。不要改写 git 历史，也不要取消已跟踪副本的跟踪 per FR-027 (missing)
- [X] T023 删除已无命令和测试引用的 `src/review/evidence-compose.mjs`，使仓库不再保留生成 `report.md` 与 `review-summary.md` 的实现 per plan: structure decision (contradicts)
- [X] T024 删除未被仓库引用的 `tools/fix-prettier.mjs` per plan: source scope (unrequested)

---

## Phase 8: Convergence

- [X] T025 停止跟踪 `.wenlab/review-pointer.json` 并保留工作区文件，使 `.wenlab/.gitignore` 的忽略规则生效。不要提交，不要改写历史 per FR-027 (partial)


