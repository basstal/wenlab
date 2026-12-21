# Implementation Plan: 规范迭代案例与证据留存

**Branch**: `003-retain-case-evidence` | **Date**: 2026-12-18 | **Spec**: [spec.md](spec.md)

**Input**: [功能规格](spec.md)。审阅只在 git 仓库内开始。人工只填写内容质量工作稿。两个技能通过被审项目里唯一的 `.wenlab/review-pointer.json` 交接。

## Summary

确定性脚本先在被审项目创建 `.wenlab/wenlab-docs-audit/output-<yyyyMMddTHHmmss>/`，并把该目录的仓库相对路径写入 `.wenlab/review-pointer.json` 的唯一字段 `output`。审阅技能随后在该目录写出「审阅报告汇总」和只含内容质量问题的原始快照、工作稿。对账技能自行读取这份指针：验证失败或无法形成合格提交时，工作稿回到人工；提交成功或确认无需新提交后，只在 `batch/` 追加对账留存，不改写过程汇报和原始快照。

## Technical Context

- **语言与平台**　现有 Node.js ESM，沿用 `package.json` 的 Node.js ≥22.18.0。覆盖 Windows 及仓库现有的跨平台入口。
- **依赖**　Node.js 标准库、本机 Git、现有 `src/core/git-worktree.mjs`。无新增依赖。
- **存储**　输出目录由脚本在被审项目内创建。根上是 `audit-input.md`。`batch/` 存放内容质量快照、工作稿、上下文和对账留存。指针只放在 `.wenlab/review-pointer.json`。`.wenlab/.gitignore` 忽略该指针和 `wenlab-docs-audit/`。目标文档正文不另存，用 commit SHA 回溯。
- **测试**　契约测试覆盖非 git 拒绝且不回落当前工作目录、指针只有相对路径字段 `output`、三份审阅文件的分工、对账不改写汇总和原始快照，以及有必改项、无必改项、验证失败和留存校验失败。修改审计入口时运行 `npm test`。
- **范围**　一次对账只读指针 `output` 指向的那一个目录下的 `batch/work.md`，并只对一次 `git diff <parent> <sha> --name-only` 做路径判断。行号不参与通过判断。

## Constitution Check

`.specify/memory/constitution.md` 仍是未填充模板。规划前与 Phase 1 设计后都以仓库 `AGENTS.md` 和功能规格为约束。设计不新增依赖，输出目录固定在被审项目的 `.wenlab/wenlab-docs-audit/` 下，不把接收、例外批准和补核留在命令面。门禁通过，无须复杂度豁免。

Phase 1 之后再次核对：契约只使用现有 Node.js 与 Git，指针、输出目录和三份审阅文件都落在规格已定的位置。门禁仍然通过。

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
.agents/skills/wenlab-docs-audit/SKILL.md      # 先确认 git，再使用脚本创建的输出目录写汇总和工作稿
.agents/skills/wenlab-docs-revise/SKILL.md  # 读固定指针，验证工作稿，按必改项修订并冻结差异
.wenlab/l3.yaml                                # 本仓库规范文档的项目 L3，同时作为配置示例
.wenlab/.gitignore                             # 忽略 review-pointer.json 与 wenlab-docs-audit/；初始化为其他项目补上缺失行
docs/文章类型路由.md                            # wenlab 规范、标准示例的 L3 指向审查要点
src/init.mjs                                   # 初始化时保证 .wenlab/.gitignore 忽略指针
src/review-evidence.mjs                        # prepare、capture、validate、reconcile、validate-report
src/review/                                    # 指针、批次、校验、对账证据、案例与回归
src/context/get-audit-context.mjs              # 文档范围、文章类型和适用规范
src/core/git-worktree.mjs                      # 工作树与路径约束
tests/test-review-evidence.mjs                 # 指针、输出目录和文件分工契约
tests/test-review-acceptance.mjs               # 验证失败和合格提交失败，不再覆盖例外放行
tests/test-review-regression.mjs               # 关闭条件绑定 batch/reconcile.json 的 SHA
```

**Structure Decision**　一次审阅对应一个由脚本创建的输出目录。`audit-input.md` 与 `batch/` 并列。
`batch/` 固定含 `original.md`、`work.md`；对账成功后才追加 `reconcile.json`。
不再生成 `report.md`、`review-summary.md` 或 `trace.md`。指针文件固定在被审项目 `.wenlab/review-pointer.json`。
确定性命令不改写目标文档；对账技能在验证通过后形成提交，再调用命令把 SHA 和对账留存写入 `batch/`。

## Implementation Sequence

1. `prepare` 只接受目标 git 仓库。它创建输出目录和 `batch/`，并覆盖写入指针。定位失败时不回落当前工作目录，也不创建目录。
2. 审阅技能把「审阅报告汇总」写入 `audit-input.md`，再调用 `capture` 把只含内容质量问题的原稿写入 `batch/original.md` 和 `batch/work.md`。目标不是 git 仓库时，技能不调用格式质量门禁。
3. `reconcile` 读取仓库内固定指针。有必改项时接收技能已经形成的 `--commit`。通过后只在 `batch/` 写入对账证据。
4. 从命令入口去掉 `accept`、`compose` 以及例外批准、逾期和补核。`validate-report` 只校验对账留存，并确认汇总与原始快照未被对账改写。
5. 初始化在 `.wenlab/.gitignore` 中忽略 `review-pointer.json` 与 `wenlab-docs-audit/`。本仓库 `.wenlab/l3.yaml` 登记审查要点，路由示例改为该 L3。
6. 用[快速验证指南](quickstart.md)跑通指针、有差异、无差异、非 git 拒绝和留存校验失败。
