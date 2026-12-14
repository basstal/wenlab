---
description: 项目级 L3 与 .wenlab 初始化的实施任务清单（含仓库级模板迁至 templates/）。
---

# Tasks: 项目级 L3 与 .wenlab 初始化

**Input**: Design documents from `/specs/001-project-l3-init/`

**Prerequisites**: [plan.md](plan.md)、[spec.md](spec.md)、[research.md](research.md)、
[data-model.md](data-model.md)、[contracts/project-config.md](contracts/project-config.md)、
[quickstart.md](quickstart.md)

**Organization**: 按用户故事分组；路径均相对于仓库根目录。临时夹具、脚本和报告放在 `.tmp/`。
新增回归先确认旧代码无法满足新断言，实施后再跑同一回归。
仓库级模板最终落点为 `templates/`（由 `template/` 改名，并并入原 `src/templates/`）；
`.agents/skills/*/templates/` 与 `.specify/templates/` 不迁移。

## Format: `[ID] [P?] [Story] Description`

- **[P]**: 可并行（不同文件、不依赖未完成任务）
- **[Story]**: `[US1]` / `[US2]` 对应用户故事；Setup / Foundational / Polish 无 Story 标签

## Phase 1: Setup (Shared Infrastructure)

**Purpose**: 声明运行时依赖，使后续 YAML 读取可落地。

- [X] T001 Create project structure / declare locked `yaml@2.9.1` as direct runtime dependency in `package.json` and `package-lock.json`; keep Nexus npm-group; verify with `src/environment/check-dependencies.mjs`

---

## Phase 2: Foundational (Blocking Prerequisites)

**Purpose**: YAML 读取、Git 工作树定位与配置迁移；完成前不得开始用户故事增量。

**⚠️ CRITICAL**: No user story work can begin until this phase is complete

- [X] T002 Write YAML audit-config regressions in `tests/test-project-config.mjs` (defaults, illegal YAML, ignore legacy JSON alone, prefer YAML when both exist); migrate fixtures to YAML; confirm new asserts fail on old readers first
- [X] T003 Implement strict UTF-8 single-document YAML reader in `src/core/read-yaml-config.mjs` (missing vs unreadable vs illegal; reject duplicate keys/tags/aliases/multi-doc)
- [X] T004 Extract Git worktree root and path helpers into `src/core/git-worktree.mjs` for audit, context, and init reuse
- [X] T005 Switch project audit config to `.wenlab/docs-audit.yaml` in `src/core/docs-audit.mjs`; stop reading legacy JSON; re-run `tests/test-project-config.mjs`
- [X] T006 [P] Migrate `.wenlab/.prettierrc.json` and `.wenlab/cspell.json` to YAML; update `src/core/docs-audit.mjs`, `src/review/review-artifacts.mjs`, `tests/test-real-tools.mjs`
- [X] T007 [P] Migrate `.wenlab/beyond-compare.json` to `.wenlab/beyond-compare.yaml`; read `executable` from YAML in `src/review/review-artifacts.mjs`; update `tests/test-review-artifacts.mjs`
- [X] T008 [P] Switch `knip.json` to `knip.yaml` and point `package.json` Knip/`format`/`format:check` scripts; run `npm run knip`
- [X] T009 Verify migrated configs per [research.md](research.md) via `src/environment/check-dependencies.mjs`, `tests/test-real-tools.mjs`, `tests/test-review-artifacts.mjs`, `tests/test-project-dictionary.mjs`

**Checkpoint**: Foundation ready - user story implementation can begin

---

## Phase 3: User Story 1 - 按项目自身的 L3 规范处理文档 (Priority: P1) 🎯 MVP

**Goal**: 写作、内容审阅和缺陷诊断按目标文档所属 Git 仓库逐篇应用项目 L3。

**Independent Test**: 在两个 Git 仓库登记相同路径模式和不同术语要求；验证命中、未命中、跨仓库调用、待新建文件与错误反馈（可手写配置，不必依赖 Skill 内 init）。

### Tests for User Story 1

- [X] T010 [US1] Write project L3 context contract regressions in `tests/test-project-config.mjs` (dual-repo isolation, nested worktree, planned new file, multi-glob single match, not-configured/unmatched, illegal pattern, missing/out-of-bound spec); fail first on old code

### Implementation for User Story 1

- [X] T011 [US1] Read and validate `.wenlab/l3.yaml` in `src/context/project-l3.mjs` (`specification` string = 一篇项目内 Markdown 规范的仓库相对路径; `include` string array = 至少一项; missing/`{}` = not-configured; reject unknown keys/bad types/absolute paths/`..`/empty segments/unsupported globs)
- [X] T012 [US1] Resolve per-document match results in `src/context/project-l3.mjs` with cached Git root/config; case-insensitive `*` and full-segment `**`; realpath boundary checks; return fields per [data-model.md](data-model.md) (`Path`, `DocumentPath`, `ProjectRoot`, `ConfigPath`, `Status` ∈ not-configured|unmatched|matched|error, `SpecificationPath`, `Diagnostic`)
- [X] T013 [US1] Keep `-Path` and add mutually exclusive `-DocumentPath` in `src/context/get-audit-context.mjs`; emit `ProjectL3` array; remove fixed `Specifications.L3Project`; re-run `tests/test-project-config.mjs`
- [X] T014 [US1] Document project L3 + task-constraint co-use rules in `docs/文章类型路由.md` (unconfigured/unmatched keep prior routing; conflicts list both sources for user decision)
- [X] T015 [P] [US1] Wire single-document L3 query into `.agents/skills/wenlab-docs-write/SKILL.md` (query before draft; read matched spec; pause on L3 error)
- [X] T016 [P] [US1] Wire per-document L3 status into `.agents/skills/wenlab-docs-audit/SKILL.md` (read matched specs; mark errors incomplete; continue other docs)
- [X] T017 [P] [US1] Wire target-file L3 lookup into `.agents/skills/wenlab-docs-diagnose/SKILL.md` (keep spec provenance; mark incomplete when required spec unreadable)
- [X] T018 [US1] Exercise `src/context/get-audit-context.mjs` and three docs Skills per [quickstart.md](quickstart.md) L3 section; confirm SC-001 and SC-004

**Checkpoint**: User Story 1 independently functional

---

## Phase 4: User Story 2 - 在仓库中初始化 .wenlab (Priority: P2)

**Goal**: 提供 `init` 产物与模板；会读取 `.wenlab` 的文档 Skill 在缺产物时直接执行 init（无需确认、本职输出不列 init 结果、失败则停依赖步骤）；CLI 仍可直接跑 init 供验收回归。仓库级模板最终位于 `templates/init/`。

**Independent Test**: 在无 `.wenlab/` 的 Git 仓库上启动会读取项目配置的文档 Skill，确认先完成 init 再继续本职；另用直接运行 `src/init.mjs` 核对位置、说明、幂等保留与失败退出；核对源模板来自 `templates/init/`。

### Tests for User Story 2

- [X] T019 [US2] Write init command regressions in `tests/test-init.mjs` (root/subdir, fresh repo, legacy JSON, custom existing files, fill-missing, re-run hash-stable, junction, no-git, path conflict, partial failure retry, output/exit codes); fail first on old code

### Implementation for User Story 2

- [X] T020 [P] [US2] Provide commented L3 template (empty `{}` + field notes for path base, include array, hit/miss examples, how to verify via docs context); initially under `src/templates/init/l3.yaml`, final path after Polish is `templates/init/l3.yaml`
- [X] T021 [P] [US2] Provide neutral docs-audit and dictionary templates with per-field audit comments and one-word-per-line dictionary notes; initially under `src/templates/init/`, final path after Polish is `templates/init/docs-audit.yaml` and `templates/init/dictionary.txt`
- [X] T022 [US2] Implement `src/init.mjs` (locate worktree root; exclusive create/copy missing products; byte-preserve existing/legacy JSON; list created/preserved/failed; non-zero on incomplete)
- [X] T023 [US2] Register `tests/test-init.mjs` in `package.json` and `tools/test-coverage.mjs`; list `src/init.mjs` in `knip.yaml`; re-run init tests and `npm run knip`
- [X] T024 [US2] Accept CLI init + format switch per [quickstart.md](quickstart.md); run `src/init.mjs` and `src/local-gate.mjs`; confirm template usability, re-run hash stability, YAML-only audit effect
- [X] T029 [P] [US2] Update `.agents/skills/wenlab-docs-write/SKILL.md` so missing required `.wenlab` init products trigger direct `node <wenlab>/src/init.mjs` without prior consent; on failure stop config-dependent steps and report path/reason; do not require listing init created/preserved files in skill output
- [X] T030 [P] [US2] Update `.agents/skills/wenlab-docs-audit/SKILL.md` with the same init-before-work contract as T029 (direct init, fail-hard for dependent steps, no mandatory init result listing)
- [X] T031 [P] [US2] Update `.agents/skills/wenlab-docs-diagnose/SKILL.md` with the same init-before-work contract as T029
- [X] T032 [US2] Validate Skill-led first-access path in [quickstart.md](quickstart.md) (no `.wenlab/` → Skill runs init then continues; no-git/path-conflict → Skill stops dependent steps); confirm SC-002 skill path

**Checkpoint**: User Stories 1 and 2 independently functional for init CLI and Skill-led access (template final path finalized in Polish)

---

## Phase 5: Polish & Cross-Cutting Concerns

**Purpose**: 文档边界（FR-010）、仓库级模板迁至 `templates/`、联合验收。

### 使用者文档边界

- [X] T025 [P] Align YAML paths / L3 routing / verify commands in `README.md`, `AGENTS.md`, and `docs/格式质量门禁说明.md` (historical pass; template paths superseded by T035–T038)
- [X] T033 [P] Remove manual `init` how-to from `README.md`; point first-access guidance to docs Skill flow per FR-010
- [X] T034 [P] Remove manual `init` how-to from user-facing sections of `docs/格式质量门禁说明.md`; keep `AGENTS.md` / verify docs free to mention `src/init.mjs` for maintainers
- [X] T026 [P] Update executable CSpell path examples in `docs/todo/支持中文专有名词词典调研.md`; keep historical observations intact

### 仓库级模板迁至 `templates/`

- [X] T035 Rename root `template/` directory to `templates/` so `template/template.md` becomes `templates/template.md`; do not move `.agents/skills/*/templates/` or `.specify/templates/`
- [X] T036 Move `src/templates/init/` contents to `templates/init/` (`l3.yaml`, `docs-audit.yaml`, `dictionary.txt`) and remove empty `src/templates/`; confirm `src/` contains no template assets
- [X] T037 Point `src/init.mjs` templateDirectory to `path.join(here, "..", "templates", "init")` per [contracts/project-config.md](contracts/project-config.md); re-run `tests/test-init.mjs`
- [X] T038 [P] Update template path references in `AGENTS.md` from `src/templates/init/` to `templates/init/` (map, init description, verification command)
- [X] T039 [P] Update problem-entry template links from `template/template.md` to `templates/template.md` in `.agents/skills/wenlab-docs-audit/SKILL.md`, `.agents/skills/wenlab-docs-diagnose/SKILL.md`, and `.agents/skills/wenlab-docs-diagnose/templates/diagnosis-report-template.md`
- [X] T040 Verify template layout checklist in [quickstart.md](quickstart.md): `templates/init/` present, no `src/templates/`, no singular root `template/`; run `node ./tests/test-init.mjs`

### 联合验收

- [X] T027 Run joint acceptance per [quickstart.md](quickstart.md): `npm test`, `npm run check`; confirm SC-001–SC-004 including user-facing docs no longer teach manual init and templates live under `templates/`; verify review-artifact fingerprints via `src/review/review-artifacts.mjs`
- [X] T028 Run `src/local-gate.mjs` on modified `docs/`, `README.md`, `AGENTS.md`, and updated docs Skills; skim for stale `src/templates/` or `template/template.md` paths while keeping explicit migration notes/regressions

---

## Dependencies & Execution Order

### Phase Dependencies

- **Setup (Phase 1)**: 无依赖 — 已完成
- **Foundational (Phase 2)**: 依赖 Setup；阻塞全部用户故事 — 已完成
- **User Story 1 (Phase 3)**: 依赖 Foundational — 已完成
- **User Story 2 (Phase 4)**: 依赖 Foundational；Skill 内 init（T029–T032）依赖 T022 — 已完成
- **Polish (Phase 5)**: 依赖计划交付的用户故事；文档边界 T033/T034 已完成；**剩余** T035–T040 再 T027→T028

### User Story Dependencies

- **US1 (P1)**: 不依赖 US2；手写配置即可验收 — 已完成
- **US2 (P2)**: CLI init 与 Skill 接入已完成；最终模板路径依赖 Polish 的 T035–T037

### Within remaining Polish work

1. 顺序：T035 → T036 → T037（目录改名、迁入、改 `init.mjs`）
2. 并行：T038、T039（不同文件引用）
3. 然后 T040
4. 依次 T027 → T028

### Parallel Opportunities

- T038 / T039（AGENTS 与 Skill 引用，不同文件）
- 历史已完成批次：T006–T008；T015–T017；T020–T021；T029–T031；T033–T034

---

## Parallel Example: Template move references

```text
Task: Update AGENTS.md template paths to templates/init/ (T038)
Task: Update audit/diagnose Skill links to templates/template.md (T039)
```

---

## Implementation Strategy

### MVP First (User Story 1 Only)

1. Phase 1–2 已完成
2. Phase 3 / US1 已完成 → 可用手写 `.wenlab/l3.yaml` 演示逐篇 L3

### Incremental Delivery (remaining)

1. 完成 T035–T037：根目录 `templates/` + init 读取路径
2. 完成 T038–T040：引用与 quickstart 核对
3. T027–T028 联合回归与门禁通读

### Suggested next tasks

从 T035 开始（改名），再 T036、T037，然后并行 T038/T039，最后 T040 → T027 → T028。

---

## Notes

- 规格未单独要求 TDD；本清单保留已有回归任务，不为 Skill 流程新增自动化 harness。
- `[P]` 仅用于文件不冲突且无未完成依赖的任务。
- 每个用户故事应可独立验证；联合验收与模板最终落点放在 Polish。
- 不要迁移 `.agents/skills/*/templates/` 或 `.specify/templates/`。
