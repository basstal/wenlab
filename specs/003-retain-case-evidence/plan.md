# Implementation Plan: 规范迭代案例与证据留存

**Branch**: `003-retain-case-evidence` | **Date**: 2026-12-17 | **Spec**: [spec.md](spec.md)

**Input**: [功能规格](spec.md)。人工只填写审阅工作稿。对账技能用只含工作稿路径的 JSON 指针接手，并在该路径所在目录完成后续留痕、提交记录和正式产物。

## Summary

审阅技能把一次审阅的原始报告和工作稿写进同一个批次目录，再交出一份只含工作稿路径的 JSON 指针。人工在工作稿里填写复核。对账技能读取指针，先验证工作稿。验证失败，或有必改项却做不出一次包含这些目标文档的单父提交时，工作稿回到人工。提交一旦成功，或没有必改项且目标文档没有新差异，技能在同一目录连续写下留痕、对账证据和正式产物。正式产物校验失败时保留已形成的提交，该轮不记为对账完成，也不把工作稿打回。

## Technical Context

- **语言与平台**　现有 Node.js ESM，沿用 `package.json` 的 Node.js ≥22.18.0。覆盖 Windows 及仓库现有的跨平台入口。
- **依赖**　Node.js 标准库、本机 Git、现有 `src/core/git-worktree.mjs`。无新增依赖。
- **存储**　批次目录由工作稿路径的父目录决定。该目录内存放原始报告、工作稿、工具上下文、留痕、对账证据、正式产物和案例草稿。目标文档正文不另存，用 commit SHA 向目标仓库的 git 回溯。测试批次放在 `.tmp/`。
- **测试**　契约测试覆盖指针只有 `draft` 字段、产物不写出批次目录、有必改项的单父提交、无必改项且无新差异、验证失败或提交失败时不写完成记录，以及正式产物校验失败仍保留 SHA。修改审计入口时运行 `npm test`。
- **范围**　一次对账只读指针指向的那一份 `work.md`，并只对一次 `git diff <parent> <sha> --name-only` 做路径判断。行号不参与通过判断。

## Constitution Check

`.specify/memory/constitution.md` 仍是未填充模板。规划前与 Phase 1 设计后都以仓库 `AGENTS.md` 和功能规格为约束。设计不新增依赖，批次目录可由调用方放在 `.tmp/` 或项目选择的长期位置，不把接收、例外批准和补核留在命令面。门禁通过，无须复杂度豁免。

## Project Structure

### Documentation (this feature)

```text
specs/003-retain-case-evidence/
├── spec.md
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── review-markdown.md
│   └── review-evidence-cli.md
└── tasks.md             # 由 speckit-tasks 维护，本命令不重写
```

### Source Code (repository root)

```text
.agents/skills/wenlab-docs-audit/SKILL.md      # 写入批次目录并交出指针，然后把工作稿交给人工
.agents/skills/wenlab-docs-reconcile/SKILL.md  # 计划新增：读指针，验证、提交、记录 SHA、生成正式产物
templates/template.md                          # 问题条目格式
src/review-evidence.mjs                        # 批次目录内的确定性命令
src/review/                                    # 解析、校验、留痕、正式产物、案例与回归
src/context/get-audit-context.mjs              # 文档范围、文章类型和适用规范
src/core/git-worktree.mjs                      # 工作树与路径约束
tests/test-review-evidence.mjs                 # 指针与批次目录契约
tests/test-review-acceptance.mjs               # 改为验证失败和合格提交失败，不再覆盖例外放行
tests/test-review-regression.mjs               # 关闭条件绑定批次目录内的对账 SHA
```

**Structure Decision**　一个批次目录对应一次审阅交接，文件固定为 `original.md`、`work.md`、`context.json`、`trace.md`、`reconcile.json`、`report.md`、`review-summary.md` 和 `cases/`。指针文件可以放在目录外，内容只有工作稿的绝对路径。确定性命令不负责改写目标文档；对账技能在验证通过后形成提交，再调用命令把 SHA 和正式产物写入批次目录。

## Implementation Sequence

1. 把采集和校验改为以批次目录为边界。`capture` 写入 `original.md`、`work.md` 和 `context.json`。审阅技能另写只含 `draft` 的指针。
2. `reconcile` 只接受该指针。有必改项时，命令接收技能已经形成的 `--commit`，核对单父提交和目标文档路径后，把 `reconcile.json` 与 `trace.md` 写入工作稿所在目录。无必改项时不接受新的 `--commit`。
3. 从命令入口去掉 `accept`、例外批准、逾期和补核。验证失败或合格提交失败时，不写 `reconcile.json`。
4. `compose` 与 `validate-report` 只把 `report.md` 和 `review-summary.md` 写进同一批次目录。校验失败保留已记录的 SHA，不把工作稿打回。
5. 用[快速验证指南](quickstart.md)跑通指针、有差异、无差异和正式产物失败四条路径。
