# Implementation Plan: 项目级 L3 与 .wenlab 初始化

**Branch**: `001-project-l3-init` | **Date**: 2026-12-14 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `/specs/001-project-l3-init/spec.md`

补充约束（本次 `$speckit-plan`）：`init` 的源模板直接使用 wenlab 仓库内 `.wenlab/` 下对应文件；
把现有 `templates/init/` 中的字段注释写回 `.wenlab/` 对应文件后，删除独立的 `templates/init/`。
后续若再增加初始化产物，同样以 `.wenlab/<文件名>` 为唯一模板源；本仓库若缺少该文件，
`init` 必须报错并要求先在 `.wenlab/` 对应位置提供模板。问题条目格式仍用 `templates/template.md`。

## Summary

在目标仓库的 `.wenlab/l3.yaml` 中登记一篇规范和一组路径模式。
写作、内容审阅与缺陷诊断共用项目 L3 解析，为每篇当前或计划新增的 Markdown 文件报告命中状态及规范来源。

首次接入以文档 Skill 为主路径：会读取 `.wenlab` 项目配置的 Skill（write / audit / diagnose）
在缺产物时直接执行 `init`（无需事先确认），失败则停止依赖该配置的步骤；本职输出不必罗列 init 结果。
`init` 命令仍可直接运行，供验收与回归。面向使用者的入口（至少 `README.md` 与
`docs/格式质量门禁说明.md`）不再介绍手动 init；`AGENTS.md` 与验证说明可保留命令位置。

将支持 YAML 的现有配置切换至 YAML，并让原有审计设置、格式化行为与审阅包入口保持一致。

仓库布局上：`src/init.mjs` 从 wenlab 仓库的 `.wenlab/` 读取初始化源文件并复制到目标仓库；
`.wenlab/l3.yaml`、`.wenlab/docs-audit.yaml`、`.wenlab/dictionary.txt` 兼作本仓库运行配置与对外模板。
`templates/template.md` 继续作为内容质量问题条目格式；`.agents/skills/*/templates/` 与
`.specify/templates/` 仍各自留在原处。

## Technical Context

**Language/Version**: Node.js 22.18 及以上，ES 模块，Git 工作树；保留现有跨平台路径处理，重点验证 Windows 路径和目录联接。

**Primary Dependencies**: 将锁文件已有的 `yaml@2.9.1` 声明为直接运行时依赖。初始化入口只用 Node.js 内置模块和 Git；模板为仓库内 `.wenlab/` 静态文件，无额外依赖。

**Storage**: UTF-8 YAML、项目内 Markdown 规范、纯文本词典；初始化源与本仓库运行配置合一，位于 `.wenlab/`。
共享问题条目格式仍在 `templates/template.md`。现有 JSON 报告和工具间数据沿用原有契约。

**Testing**: 复用 Node.js 测试入口和仓库临时夹具。验证项目配置、初始化（含 `.wenlab/` 模板源存在性校验）、
真实工具、审阅包及完整回归。

**Target Platform**: Windows / 跨平台 CLI；以本机 Windows 路径与目录联接为优先验证面。

**Project Type**: 库 / CLI（Markdown 审计工具 + Agent Skills）。

**Performance Goals**: 保留现有文件枚举逻辑。单文档查询无需扫描整个仓库。批量读取配置和命中规范时，每个目标仓库各读取一次。模板读取为按需逐文件复制，无额外扫描。

**Constraints**: Skill 流程内调用同一 `src/init.mjs`；不覆盖已有文件；规范路径不得越界；使用者文档不教手动 init；
初始化源禁止再使用 `templates/init/` 或 `src/templates/`；源文件缺失时硬失败并指出 `.wenlab/` 路径。

**Scale/Scope**: 每个 Git 仓库一篇项目规范，按文件匹配。初始化产物固定为 `.wenlab/` 下少量文件；
新增产物时同步要求本仓库 `.wenlab/` 先具备同名模板。

## Constitution Check

规划前与设计后均依据 [AGENTS.md](../../AGENTS.md) 核对。
[仓库宪章](../../.specify/memory/constitution.md) 仍为模板，实际适用的工程约束来自仓库指令。

- 修改范围限于配置迁移、项目 L3、初始化、模板源改为 `.wenlab/`、注释写回与 `templates/init/` 移除、
  Skill 流程接入、面向使用者文档边界，以及相应测试和说明。
  YAML 解析使用现有锁定版本，依赖声明和校验按批准的 Nexus npm 源执行。
- 沿用格式门禁的规则语义和报告结构。L3 内容检查由文档 Skill 执行；缺产物时由 Skill 调用 init。
- 配置及上下文变更用项目配置测试核对，依赖变更用依赖检查与真实工具测试核对。
  编排变更执行整套 `npm test`。临时脚本与测试报告落在 `.tmp/`。
- 一次性脚本与夹具输出到 `.tmp/`；不顺带重构无关模块。模板源改挂 `.wenlab/` 属于本功能交付边界内的布局修正，
  不扩展新业务能力。

**Gate 结果**: 通过（无未说明的宪章冲突）。

## Project Structure

### Documentation (this feature)

```text
specs/001-project-l3-init/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   └── project-config.md
└── tasks.md
```

- [研究与格式清单](research.md) 记录选型、Skill-init 接入、文档边界与 `.wenlab/` 模板源决策。
- [数据模型](data-model.md) 定义 L3 指针、匹配结果、审计配置、模板源与初始化状态。
- [对外契约](contracts/project-config.md) 定义配置、命令、模板路径、Skill 调用约定与错误。
- [验证指南](quickstart.md) 给出 Skill 主导接入、直接 init 回归、模板源与文档边界核对。

### Source Code (repository root)

```text
src/                         # 仅可执行源码与模块
├── init.mjs                 # 从 ../.wenlab/ 复制产物；源缺失则报错
├── context/
├── core/
├── review/
└── …
.wenlab/                     # 本仓库运行配置 = init 源模板
├── l3.yaml                  # 含字段注释；活动配置可为 {}
├── docs-audit.yaml          # 含字段注释 + 本仓库活动配置
├── dictionary.txt           # 含用法注释 + 本仓库词条
└── …                        # 其他工具配置，不作为 init 产物
templates/
└── template.md              # 内容质量问题条目格式（非 init 产物）
.agents/skills/
├── wenlab-docs-write/
├── wenlab-docs-audit/       # 引用 templates/template.md
├── wenlab-docs-diagnose/    # 引用 templates/template.md；本 skill 的 templates/ 仍留 skill 内
└── …/*/templates/           # Skill 固定产出模板，不并入 .wenlab/
.specify/templates/          # Spec Kit 基础设施，不并入 .wenlab/
docs/
README.md
AGENTS.md
tests/
├── test-init.mjs
├── test-project-config.mjs
└── …
```

**Structure Decision**: 单仓 CLI/库布局。可执行代码留在 `src/`。
初始化源与本仓库 `.wenlab/` 运行配置合一，避免维护第二套平行模板。
`templates/template.md` 仅服务文档 Skill 的问题条目格式，不属于 init 产物清单。
Skill 与 Spec Kit 自有模板目录不迁移。

| 路径                                                 | 计划变更                                                                 |
| ---------------------------------------------------- | ------------------------------------------------------------------------ |
| `.wenlab/{l3.yaml,docs-audit.yaml,dictionary.txt}`   | 写回 `templates/init/` 中的注释；继续作为本仓库配置与 init 唯一源。      |
| `templates/init/`                                    | 注释写回后删除；禁止再作为 init 源。                                     |
| `src/init.mjs`                                       | 模板目录改为 `../.wenlab`；复制前校验源文件存在，缺失则硬失败并指出路径。 |
| `templates/template.md`                              | 保留；仅问题条目格式，不参与 init。                                      |
| `.agents/skills/wenlab-docs-{write,audit,diagnose}/` | 缺产物时直接执行 init；失败则停依赖步骤。                                |
| `README.md`、`docs/格式质量门禁说明.md`              | 移除手动 init 介绍；接入说明指向 Skill 流程。                            |
| `AGENTS.md`、`specs/.../quickstart.md`               | 可保留 init 命令；模板源改为 `.wenlab/`。                                |
| `tests/`                                             | 初始化回归含源缺失用例；项目配置、真实工具与完整 `npm test`。            |

## Delivery sequence

1. 切换 YAML 配置加载与工具引用，确认已迁移文件与原有设置等价。
2. 实现逐篇 L3 路由及待新建文档入口，接入写作、内容审阅和缺陷诊断。
3. 提供初始化入口；将 `templates/init/` 注释写回 `.wenlab/`；`init.mjs` 改为从 `.wenlab/` 复制，
   源缺失时报错；删除 `templates/init/`。
4. 将 init 执行纳入 write / audit / diagnose 流程（缺产物直接跑、失败硬停、不列本职结果）。
5. 更新面向使用者文档（去手动 init）与 AGENTS/验证说明；按 [验证指南](quickstart.md) 回归。

## Complexity Tracking

设计符合当前适用的仓库规则。YAML 解析是本功能新增的直接依赖用途，复用已锁定的同一版本。
Skill 调用现有 `init.mjs`，不另建第二套写入逻辑。模板源改挂 `.wenlab/` 不增加运行时依赖，
只调整路径解析、源存在性校验与文档引用；接受「本仓库活动配置会随 init 复制到目标仓库」的取舍。
