# AGENTS.md

## 仓库地图

- `docs/` — 写作规范与审计工具说明，也是格式质量门禁的默认检查范围
  - `docs/rules/` — 只收录 L1、L2 写作规范。选用哪些规范以确定性工具读取的[文章类型路由](docs/文章类型路由.csv)为准
  - [`docs/文章类型判定.md`](docs/文章类型判定.md) — 说明如何判定文章类型；固定文件名由工具判定，fallback 后按语义判定表阅读正文
  - [`docs/文章类型语义判定.csv`](docs/文章类型语义判定.csv) — 文档类型、固定文件名与语义判定说明；独立于路由表
  - [`docs/文章类型路由.csv`](docs/文章类型路由.csv) — 按文章类型给出应启用的规范相对路径；多篇 L1 分列；本身不是审阅规范
  - [`docs/规范候选条文审查要点.md`](docs/规范候选条文审查要点.md) — 审查拟新增或拟修订规范条文的层级、去重与可判定性
  - [`docs/格式质量门禁说明.md`](docs/格式质量门禁说明.md) — 格式质量门禁的参数、检查内容、退出码与报告结构
  - [`docs/面向公网的依赖安装说明.md`](docs/面向公网的依赖安装说明.md) — 安装 npm 依赖、核对本机预置工具的版本
  - [`docs/专项验证指南.md`](docs/专项验证指南.md) — 按子系统变更触发的验证命令
  - `docs/archive/` — 已归档的历史文档，不代表当前规范，由 `.wenlab/docs-audit.yaml` 排除在格式质量门禁之外
- `.wenlab/` — 各检查工具与审阅包的基础配置，审阅任何项目时都从这里读取；同时也是 wenlab 仓库自身的项目级审计配置。其他项目的配置放在各自根目录的 `.wenlab/` 下
  - `.wenlab/dictionary.txt` — CSpell 词典，审阅任何项目时都作为兜底词典加载
  - `.wenlab/docs-audit.yaml` — 项目级审计配置，字段见 [`docs/格式质量门禁说明.md`](docs/格式质量门禁说明.md#项目级配置)
  - `.wenlab/l3.yaml` — 登记本仓库的项目 L3 规范来源。
    与 L1、L2 及当次任务约束的并行与冲突处理见
    [wenlab-docs-audit](.agents/skills/wenlab-docs-audit/SKILL.md)、
    [wenlab-docs-write](.agents/skills/wenlab-docs-write/SKILL.md) 与
    [wenlab-docs-diagnose](.agents/skills/wenlab-docs-diagnose/SKILL.md)
- `.agents/skills/` — 存放供 Agent 宿主加载的 Agent Skills，本仓库不提供安装步骤
  - `.agents/skills/wenlab-docs-audit/SKILL.md` — 对文件、目录或 Git 项目做格式质量与内容质量审阅
  - `.agents/skills/wenlab-docs-split-audit/SKILL.md` — 对 Markdown 文档按篇拆分、由子代理分别审阅后再汇总的审阅流程
  - `.agents/skills/wenlab-docs-diagnose/SKILL.md` — 针对缺陷描述核对文档并查找适用条文；未覆盖时提出规范建议
  - `.agents/skills/wenlab-docs-write/SKILL.md` — 新建或修订文档时从上下文判定类型，按路由加载规范并辅助写作与自检
  - `.agents/skills/wenlab-norm-doc/SKILL.md` — 新建、修订或审阅单篇规范文档
  - `.agents/skills/wenlab-docs-reconcile/SKILL.md` — 按工作稿修订目标文档并冻结差异供人工核对
  - `.agents/skills/wenlab-docs-finalize/SKILL.md` — 用户确认修订后留存手动修改、提交并对账
  - `.agents/skills/wenlab-review-metrics/SKILL.md` — 汇总一次审阅批次的有效指标，并列出无法测量的部分
- `GOAL.md` — 当前仓库目标清单
- `src/` — Markdown 审计工具：格式质量门禁入口与各功能模块
  - `src/local-gate.mjs`、`src/remote-gate.mjs` — 本地格式质量门禁与远程格式质量门禁的入口
  - `src/init.mjs` — 在目标仓库初始化 `.wenlab/` 模板；已有目标文件逐字节保留
  - `src/review-evidence.mjs` — 审阅证据命令入口
  - `src/review-revision.mjs` — 修订基线、用户手动差异与提交核对命令
  - `src/review-metrics.mjs` — 按审阅批次统计完成度、人工复核分布和条文引用
  - `src/cli/` — 命令行参数解析与门禁调用
  - `src/core/` — 审计编排、运行时与诊断解析，编排入口为 `docs-audit.mjs`
  - `src/formatting/` — Prettier 检查、修复预览、共用配置与斜体插件
  - `src/review/` — 诊断报告、审阅包、Beyond Compare 比对与审阅证据命令
  - `src/environment/check-dependencies.mjs` — 检测 Node.js、Git、npm 依赖和本机原生工具
  - `src/context/` — 为 Skill 提供审计上下文，判定固定文件名类型，并从路由 CSV 与项目 L3 配置列出规范相对路径。
    `count-route-rules.mjs` 按路由结果文件的条文编号计数，任一文章类型合计超过固定阈值时阻断审阅
- `tests/` — 全套回归测试，测试文件以 `package.json` 的 `test` 脚本为准
- `bin/` — 本机原生检查工具，优先于 PATH 查找
- `package.json`、`package-lock.json` — npm 依赖声明与锁文件，在仓库根目录安装依赖
- `.tmp/` — 临时文件、一次性脚本，以及格式质量门禁与测试的报告输出

## 验证

命令都在仓库根目录执行。本仓库无独立构建命令；测试与验证见下列入口。

### 修改文档后

```text
# 修改 docs/ 下的文档后、提交前
node ./src/local-gate.mjs
# 默认范围只有 docs/；检查其他目录或单个文件时用 -Path
node ./src/local-gate.mjs -Path AGENTS.md
node ./src/local-gate.mjs -Path .
```

退出码含义见 [`docs/格式质量门禁说明.md`](docs/格式质量门禁说明.md)。
格式质量门禁通过不代表语义审校完成，仍需按写作规范通读；内容质量的审校可使用 `.agents/skills/wenlab-docs-audit/` Skill。

### 修改审计编排或门禁入口后

修改 `docs-audit.mjs` 或格式质量门禁入口时，运行全套回归。
`npm test` 运行全套回归，测试文件以 `package.json` 的 `test` 脚本为准。

```text
npm test
```

按子系统变更触发的验证命令见 [`docs/专项验证指南.md`](docs/专项验证指南.md)。

## 规则与约束

文中规范用词参考 RFC 2119《Key words for use in RFCs to Indicate Requirement Levels》
的语义分级（[原文](https://www.rfc-editor.org/rfc/rfc2119)）。各关键词的约束边界如下：

| 规范用词 | 语义定义                                        |
| -------- | ----------------------------------------------- |
| **必须** | 强制要求（对应 MUST）                           |
| **禁止** | 强制禁止（对应 MUST NOT）                       |
| **应当** | 默认执行，存在合理例外时可以偏离（对应 SHOULD） |
| **可以** | 可选行为（对应 MAY）                            |

- **必须**：一次性脚本与临时文件输出到 `.tmp/` 下，不要写到 `src/`、`tests/` 或其他目录。
- **必须**：项目内任意文档都不引用 specs 和 .specify 目录下的文档内容，这两个目录下文档属于开发中的过程文档，非真实的规格标准。
- **应当**：修改审计脚本时，只改与当前任务直接相关的代码，不顺带重构、改名或引入新依赖。
