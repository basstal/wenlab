# Implementation Plan: 多篇 L1 规范路由

**Branch**: `002-multi-l1-routing` | **Date**: 2026-12-15 | **Spec**: [spec.md](./spec.md)

**Input**: Feature specification from `/specs/002-multi-l1-routing/spec.md`

## Summary

将文章类型路由的 L1 从「每类型单链接」改为「有序多篇列表」，并新增子集 L1《当前有效文档写作规范》，
供 README / AGENTS / SKILL / 规范·标准 与《通用写作规范》一并加载；剪藏等类型不引用该子集。

实现上：解析路由表的模块 + `get-audit-context` 以 `Specifications.L1` 数组（及可选 `L2`）返回结果；
文档 Skill 与 `wenlab-norm-doc` 按多 L1 与升层共通特性规则更新；四篇 L2 删除已升入的完整重写。

## Technical Context

**Language/Version**: Node.js 22.18 及以上，ES 模块；Windows 路径与目录联接优先验证。

**Primary Dependencies**: 无新 npm 依赖。路由解析用 Node 内置 `fs`/`path` 与现有 Markdown 文件；
不引入 HTML/Markdown 重型解析器，以表格行与链接正则/有限状态抽取满足 FR-001。

**Storage**: 仓库内 Markdown（`docs/文章类型路由.md`、`docs/rules/l1/*`、`docs/rules/l2/*`）；
上下文 JSON 输出为进程 stdout 契约。

**Testing**: 扩展 `tests/test-project-config.mjs`（及路由解析夹具）；改规范后跑 `local-gate`；
按 AGENTS：改 `get-audit-context` 时跑项目配置测试。

**Target Platform**: Windows / 跨平台 CLI 与 Agent Skills。

**Project Type**: 库 / CLI（审计上下文）+ 仓库规范文档 + Agent Skills。

**Performance Goals**: 单次解析路由文件一次即可；按类型查询为内存查找，无需扫全库。

**Constraints**: Nexus-Only 安装规则（本特性不装新包）；临时文件进 `.tmp/`；
不顺带重构无关模块；L3 合用框架不变；不引入条文级标签。

**Scale/Scope**: 两篇基线 L1；路由表约二十余行；四个文档 Skill + 一篇规范文档 Skill；
四篇 L2 内容迁移。

## Constitution Check

规划前与设计后均依据 [AGENTS.md](../../AGENTS.md) 核对。
[仓库宪章](../../.specify/memory/constitution.md) 仍为模板，实际工程约束以 AGENTS 与用户规则为准。

- 修改范围限于：路由与 L1/L2 规范、上下文解析与契约、相关 Skill、AGENTS 地图说明、项目配置测试与本特性 specs 文档。
- 不新增未批准依赖；验证命令遵循 AGENTS「修改项目审计配置或审计上下文后」条目。
- 一次性夹具与报告输出到 `.tmp/`。

**Gate 结果**: 通过（无未说明的宪章冲突）。设计后复核：契约将 `L1` 改为数组，属本特性必要破坏性变更，已在 research 与 contracts 标明并要求测试同步。

## Project Structure

### Documentation (this feature)

```text
specs/002-multi-l1-routing/
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   └── multi-l1-context.md
└── tasks.md                 # 由 $speckit-tasks 生成，本命令不创建
```

### Source Code (repository root)

```text
docs/
├── 文章类型路由.md                 # L1 列改为列表；FR-014 类型挂两篇
└── rules/
    ├── l1/
    │   ├── 通用写作规范.md         # 保持基座；不迁入子集条文
    │   └── 当前有效文档写作规范.md # 新建
    └── l2/
        ├── READMEmd写作规范.md     # 删已升 L1 的完整重写
        ├── AGENTSmd写作规范.md
        ├── SKILLmd写作规范.md
        └── 当前状态文档写作规范.md
src/context/
├── article-type-routes.mjs         # 新建：解析 L1/L2 表
├── get-audit-context.mjs           # L1→数组；可选 -ArticleType
└── project-l3.mjs                  # 不改合用语义
.agents/skills/
├── wenlab-docs-write/SKILL.md
├── wenlab-docs-audit/SKILL.md
├── wenlab-docs-diagnose/SKILL.md
└── wenlab-norm-doc/SKILL.md
AGENTS.md                           # 地图与验证说明如需同步
tests/test-project-config.mjs       # 契约回归
```

**Structure Decision**: 在现有 `src/context/` 增加路由解析模块并扩展上下文出口；规范与 Skill 为同特性交付物，不新建应用包。

## Complexity Tracking

> 无宪章违规需开表说明。

## Phase 0 / Phase 1 产出

| 产物 | 路径 | 说明 |
| ---- | ---- | ---- |
| 研究 | [research.md](./research.md) | 上下文形态、解析、迁移、Skill、测试决策 |
| 数据模型 | [data-model.md](./data-model.md) | 路由项、Specifications、引用关系、冲突状态 |
| 契约 | [contracts/multi-l1-context.md](./contracts/multi-l1-context.md) | 路由单元格、CLI、Skill、norm-doc |
| 验证 | [quickstart.md](./quickstart.md) | 测试、门禁、上下文与 Skill 抽样 |

## 实现顺序建议（供 `$speckit-tasks`）

1. 路由解析模块 + 上下文契约（含测试红→绿）
2. 新建《当前有效文档写作规范》并改路由 L1 列
3. 四篇 L2 去重迁移
4. 更新四个 Skill + AGENTS
5. 按 quickstart 做端到端核对与 local-gate
