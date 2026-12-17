---
description: "Task list for 规范迭代案例与证据留存"
---

# Tasks: 规范迭代案例与证据留存

**Input**: Design documents from `/specs/003-retain-case-evidence/`

**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/, quickstart.md

**Tests**: plan.md 与 quickstart.md 要求更新现有契约测试，因此下列故事阶段包含对应测试任务。

**Organization**: 按用户故事分组。现有 `src/review/` 实现仍按证据根目录和 `accept` 工作，这些任务把它们改到批次目录和指针交接。

## Format: `[ID] [P?] [Story] Description`

- **[P]**: 可并行（不同文件，且不依赖未完成任务）
- **[Story]**: 用户故事标签，仅故事阶段使用

## Phase 1: Setup

**Purpose**: 把命令面收成当前契约，不新增依赖

- [X] T001 在 `src/review-evidence.mjs` 的帮助文本中只列出 `capture`、`validate`、`reconcile`、`compose`、`validate-report`、`verify-case`，并写明退出码 0、1、2 与 `specs/003-retain-case-evidence/contracts/review-evidence-cli.md` 一致，不再出现 `accept`

---

## Phase 2: Foundational

**Purpose**: 所有故事共用的批次目录和指针规则

**⚠️ CRITICAL**: 完成本阶段之前，不开始任何用户故事

- [X] T002 在 `src/review/evidence-batch.mjs` 实现交接指针校验：JSON 唯一字段为 `draft`，值必须是已存在的 `work.md` 绝对路径，其父目录为批次目录；缺少 `draft`、路径不存在、文件名不是 `work.md` 或出现任何其他字段时返回失败，且不改写目标文档、不写批次目录
- [X] T003 [P] 在 `src/review/evidence-store.mjs` 固定批次文件名 `original.md`、`work.md`、`context.json`、`trace.md`、`reconcile.json`、`report.md`、`review-summary.md` 和 `cases/`，并拒绝把这些产物写到批次目录之外

**Checkpoint**: 指针和批次目录可被后续命令调用

---

## Phase 3: User Story 1 - 从真实修改和审阅反馈留存证据 (Priority: P1) 🎯 MVP

**Goal**: 人工只填写工作稿。对账技能用指针接手，验证通过后形成或确认提交，并把留痕、SHA 和正式产物写进同一批次目录。

**Independent Test**: 用一份只含 `draft` 的指针跑通有必改项的单父提交，以及没有必改项且目标文档没有新差异的路径。验证失败、指针多字段或做不出合格提交时不创建 `reconcile.json`。正式产物校验失败时 `reconcile.json` 仍在，工作稿不打回。

### Tests for User Story 1

- [X] T004 [P] [US1] 在 `tests/test-review-evidence.mjs` 编写批次与指针契约测试，覆盖只含 `draft`、多字段拒绝、`work.md` 以外的文件名拒绝、产物不得写出批次目录，以及 `original.md` 不被工作稿覆盖
- [X] T005 [P] [US1] 在 `tests/test-review-acceptance.mjs` 编写停点测试：工作稿验证失败或有必改项但提交不合格时不创建 `reconcile.json`；正式产物校验失败时保留已有 `reconcile.json` 且不把工作稿打回。删除例外批准、逾期和补核用例

### Implementation for User Story 1

- [X] T006 [US1] 在 `src/review-evidence.mjs` 与 `src/review/evidence-workflow.mjs` 把 `capture` 改为 `--batch <dir> --report <file> --context <file>`，写入 `original.md`、`work.md` 和含复核 commit SHA 的 `context.json`；目标仓库不是 git 仓库时拒绝
- [X] T007 [US1] 在 `src/review-evidence.mjs` 与 `src/review/evidence-markdown.mjs` 把 `validate` 改为只接受 `--draft <work.md>`。人工复核只接受「确认缺陷、确认误报、证据不足、范围外」。占位未填时不写 `reconcile.json`
- [ ] T008 [US1] 在 `src/review/evidence-reconcile.mjs` 实现 `reconcile --pointer <file>`。有必改项时必须另有 `--commit <sha>`，且该提交只有一个父提交，人工复核为「确认缺陷」的条目所指向的目标文档出现在 `git diff <parent> <sha> --name-only` 中。无必改项时不得带 `--commit`，并确认目标文档相对 `context.json` 的复核 SHA 没有新差异、工作区也没有这些文档的未提交修改。行号不参与判断。通过后只在批次目录写入 `trace.md`、`reconcile.json` 和 `cases/`
- [ ] T009 [US1] 从 `src/review/evidence-acceptance.mjs` 和 `src/review-evidence.mjs` 移除 `accept`、例外批准、逾期和补核，使命令分发不再引用这些入口
- [ ] T010 [US1] 在 `src/review/evidence-compose.mjs` 与 `src/review/evidence-report-validation.mjs` 把 `compose` 和 `validate-report` 改为从 `--draft` 找到批次目录，只在该目录写入 `report.md` 与 `review-summary.md`。校验失败时保留 `reconcile.json`，该轮不记为对账完成
- [ ] T011 [P] [US1] 新增 `.agents/skills/wenlab-docs-reconcile/SKILL.md`：读取指针，验证失败或无法形成包含必改文档的合格提交时把工作稿交还人工；提交成功或无需新提交后，连续调用留痕、SHA 记录和正式产物，且只把必改文档纳入 git 提交
- [ ] T012 [P] [US1] 更新 `.agents/skills/wenlab-docs-audit/SKILL.md`：把原始报告和工作稿写入批次目录，写出只含 `draft` 的 JSON 指针，然后把 `work.md` 交给人工，不在该技能内提交或对账

**Checkpoint**: 用户故事 1 可独立验收。不依赖归因或回归关闭

---

## Phase 4: User Story 2 - 从同一份证据确定应修订的位置 (Priority: P2)

**Goal**: 归因继续使用批次目录里的工作稿、留痕和案例，不再读取接收记录。

**Independent Test**: 用批次目录中的案例分别覆盖条文缺口、路由错误、项目范围错误和技能漏查例外，每项落点都能由该目录内的证据支持。

### Tests for User Story 2

- [ ] T013 [P] [US2] 在 `tests/test-review-attribution.mjs` 改为从批次目录的 `cases/` 读取案例，并断言归因不依赖 `src/review/evidence-acceptance.mjs` 的接收或例外记录

### Implementation for User Story 2

- [ ] T014 [US2] 在 `src/review/evidence-attribution.mjs` 与 `src/review/evidence-cases.mjs` 只从批次目录的 `work.md`、`trace.md`、`reconcile.json` 和 `cases/` 生成或查找归因，去掉对 `src/review/evidence-acceptance.mjs` 的调用

**Checkpoint**: 用户故事 1 和 2 都能独立运行

---

## Phase 5: User Story 3 - 回放历史案例并验收修订 (Priority: P3)

**Goal**: 回归关闭只绑定批次目录里 `reconcile.json` 的 commit SHA。

**Independent Test**: 一条确认误报和一条相邻真实违规在相同输入下比较修订前后结果。关闭时覆盖的 SHA 必须等于 `reconcile.json`。SHA 不一致、必验项未跑或结果不稳定时保持待验证。已关闭案例可以追加证据并重新打开。

### Tests for User Story 3

- [ ] T015 [P] [US3] 在 `tests/test-review-regression.mjs` 断言已验证关闭所覆盖的提交等于同批次 `reconcile.json` 的 SHA，并删除例外补核才能关闭的用例

### Implementation for User Story 3

- [ ] T016 [US3] 在 `src/review/evidence-regression.mjs` 只从案例所在批次目录的 `reconcile.json` 读取 SHA。运行覆盖的 SHA 与该值不一致时保持待验证。不再读取例外补核或接收记录

**Checkpoint**: 三个用户故事都可独立验收

---

## Phase 6: Polish & Cross-Cutting Concerns

**Purpose**: 让仓库说明和快速验证与新命令一致

- [ ] T017 [P] 更新 `docs/专项验证指南.md` 中证据脚本一节，改为批次目录命令，并删除「由 `accept` 接收入口核验」以及尚未配置受控接收入口的句子
- [ ] T018 按 `specs/003-retain-case-evidence/quickstart.md` 第 2 至 6 节执行指针、有必改项、无必改项、正式产物失败和 `npm test`

---

## Dependencies & Execution Order

### Phase Dependencies

- Setup 无前置
- Foundational 依赖 Setup，并阻塞全部用户故事
- 用户故事都依赖 Foundational。故事之间可按 P1 → P2 → P3 顺序做，也可以分人并行
- Polish 依赖要交付的用户故事。只做 MVP 时，完成用户故事 1 后即可执行 T018 中属于第 2 至 4 节的步骤

### User Story Dependencies

- 用户故事 1 不依赖故事 2、3
- 用户故事 2 只消费故事 1 留下的批次文件，测试夹具可自备
- 用户故事 3 只消费批次目录中的 `reconcile.json`，不调用接收逻辑

### Parallel Opportunities

- T003 与 T002 不同文件，可并行
- T004 与 T005 可并行，并应在 T006 之前写成失败测试
- T011 与 T012 可在 T010 之后并行
- T013 与 T015 可并行
- T017 可与故事实现并行，只要不改命令语义

---

## Parallel Example: User Story 1

```bash
# 先同时写两个契约测试，确认它们因旧的 --root 与 accept 而失败：
# tests/test-review-evidence.mjs
# tests/test-review-acceptance.mjs

# T010 完成后同时写两份技能：
# .agents/skills/wenlab-docs-reconcile/SKILL.md
# .agents/skills/wenlab-docs-audit/SKILL.md
```

---

## Implementation Strategy

### MVP First

1. 完成 Phase 1 与 Phase 2
2. 完成用户故事 1
3. 用 quickstart 第 2 至 4 节停下来验收
4. 再做用户故事 2 和 3

### Incremental Delivery

每个故事完成后，批次目录里的文件就能单独支撑该故事的验收，不必等后续故事。

---

## Notes

- 人工复核只接受「确认缺陷、确认误报、证据不足、范围外」
- 稳定条目 ID 不由行号或显示编号推导
- 行号不参与对账是否通过
- 有必改项时，`--commit` 是对账技能形成提交后传给命令的参数，不是指针字段
