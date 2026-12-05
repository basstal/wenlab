# AGENTS.md

## 仓库地图

- `docs/` — 写作规范与审计工具说明，也是格式质量门禁的默认检查范围
  - `docs/rules/` — 按层目录存放写作规范（`l1/`、`l2/`、`l3/`）。一篇文档加载哪些层，由文章类型路由判定
    - L1 [`docs/rules/l1/通用写作规范.md`](docs/rules/l1/通用写作规范.md) — 每篇文档都适用的通用写作、修订与审校规范；L1 只有这一份
    - L2 类型规范，只写该类文档额外的约束：
      - [`docs/rules/l2/当前状态文档写作规范.md`](docs/rules/l2/当前状态文档写作规范.md) — 当前有效的事实、方案和约束
      - [`docs/rules/l2/剪藏-译文-学习笔记写作规范.md`](docs/rules/l2/剪藏-译文-学习笔记写作规范.md) — 来源归属、原文保留与快照时效
      - [`docs/rules/l2/游戏攻略-游戏内容实录写作规范.md`](docs/rules/l2/游戏攻略-游戏内容实录写作规范.md) — 版本适用、剧透标注、
        可执行步骤与观察记录
      - [`docs/rules/l2/技术踩坑-实践记录写作规范.md`](docs/rules/l2/技术踩坑-实践记录写作规范.md) — 踩坑、排查、运维实践、说明与留档；不含 SOP
      - [`docs/rules/l2/AGENTSmd写作规范.md`](docs/rules/l2/AGENTSmd写作规范.md) — 修改本文件的依据
      - [`docs/rules/l2/SKILLmd写作规范.md`](docs/rules/l2/SKILLmd写作规范.md) — 编写与修订 SKILL.md 的依据
      - [`docs/rules/l2/READMEmd写作规范.md`](docs/rules/l2/READMEmd写作规范.md) — 编写与修订 README.md 的依据
    - L3 [`docs/rules/l3/wenlab项目文档约定.md`](docs/rules/l3/wenlab项目文档约定.md) — 本仓库相对 L1 的额外约定，以及当次任务约束
  - [`docs/文章类型路由.md`](docs/文章类型路由.md) — 判定一篇文档适用 L1、L2、L3 中的哪些规范
  - [`docs/规范维护.md`](docs/规范维护.md) — 增删规范时按失败模式决定条文归属；审阅单篇文档时不使用
  - [`docs/格式质量门禁说明.md`](docs/格式质量门禁说明.md) — 格式质量门禁的参数、检查内容、退出码与报告结构
  - [`docs/面向公网的依赖安装说明.md`](docs/面向公网的依赖安装说明.md) — 安装 npm 依赖、核对本机预置工具的版本
  - `docs/archive/` — 已归档的历史文档，不代表当前规范，由 `.wenlab/docs-audit.json` 排除在格式质量门禁之外
- `.wenlab/` — 各检查工具与审阅包的基础配置，审阅任何项目时都从这里读取；同时也是 wenlab 仓库自身的项目级审计配置。其他项目的配置放在各自根目录的 `.wenlab/` 下
  - `.wenlab/dictionary.txt` — CSpell 词典，审阅任何项目时都作为兜底词典加载
  - `.wenlab/docs-audit.json` — 项目级审计配置，字段见 [`docs/格式质量门禁说明.md`](docs/格式质量门禁说明.md#项目级配置)
- `.agents/skills/` — 存放供 Agent 宿主加载的 Agent Skills，本仓库不提供安装步骤
  - `.agents/skills/wenlab-docs-audit/SKILL.md` — 对文件、目录或 Git 项目做格式、内容、编辑质量审阅
  - `.agents/skills/wenlab-docs-write/SKILL.md` — 新建文档时从上下文判定类型，按路由加载规范并辅助写作与自检
  - `.agents/skills/wenlab-separate-skill-template/SKILL.md` — 把 skill 或 command 的固定产出拆到独立模板，
    handoff 只留在 frontmatter
- `GOAL.md` — 当前仓库目标清单
- `src/` — Markdown 审计工具：格式质量门禁入口与各功能模块
  - `src/local-gate.mjs`、`remote-gate.mjs` — 本地格式质量门禁与远程格式质量门禁的入口
  - `src/cli/` — 命令行参数解析与门禁调用
  - `src/core/` — 审计编排、运行时与诊断解析，编排入口为 `docs-audit.mjs`
  - `src/formatting/` — Prettier 检查、修复预览、共用配置与斜体插件
  - `src/review/` — 诊断报告、审阅包与 Beyond Compare 比对
  - `src/environment/check-dependencies.mjs` — 检测 Node.js、Git、npm 依赖和本机原生工具
  - `src/context/get-audit-context.mjs` — 为 Skill 获取审计范围、文档清单和写作规范路径
- `tests/` — 编排契约、真实工具、审阅包、词典与项目配置测试
- `bin/` — 本机原生检查工具，优先于 PATH 查找
- `package.json`、`package-lock.json` — npm 依赖声明与锁文件，在仓库根目录安装依赖
- `.tmp/` — 临时文件、一次性脚本，以及格式质量门禁与测试的报告输出

## 验证

修改文档后：

```text
# 修改 docs/ 下的文档后、提交前
node ./src/local-gate.mjs
# 默认范围只有 docs/；检查其他目录或单个文件时用 -Path
node ./src/local-gate.mjs -Path AGENTS.md
node ./src/local-gate.mjs -Path .
```

退出码 0 才算通过；1 表示文档质量问题，2 表示缺工具、版本不符，或配置、执行、报告故障，3 表示只有需要人工复核的外部链接结果。
格式质量门禁通过不代表语义审校完成，仍需按写作规范通读；内容质量与编辑质量的审校可使用 `.agents/skills/wenlab-docs-audit/` Skill。
`remote-gate.mjs` 会访问文档中的外部网址，只在发布前、定期 CI 或用户要求时运行。

修改审计脚本后，在仓库根目录运行全套回归；只改某一层时，再运行对应的单个测试：

```text
npm test
node ./tests/test-real-tools.mjs
node ./tests/test-project-config.mjs
```

`npm test` 依次运行编排契约、真实工具、审阅包、词典和项目配置五个测试。
按修改范围选择单个测试：

- 修改 `docs-audit.mjs` 或格式质量门禁入口：运行 `npm test`。
- 修改 `.wenlab/docs-audit.json` 或 `src/context/get-audit-context.mjs`：运行 `test-project-config.mjs`。
- 修改 `.wenlab/dictionary.txt`：运行 `test-project-dictionary.mjs`。
- 修改 `package.json`、`package-lock.json` 或 `check-dependencies.mjs`：先运行 `check-dependencies.mjs`，
  再运行 `test-real-tools.mjs`。
- 只修改 `review-artifacts.mjs` 或 `open-comparison.mjs`：运行 `test-review-artifacts.mjs`。
- 修改 `src/` 下的其他 `.mjs` 脚本或 `.wenlab/` 下的其他工具配置：
  运行 `test-real-tools.mjs` 和 `test-review-artifacts.mjs`。

修复审计脚本的缺陷时，先在 `tests/` 中找到或补充能复现问题的场景并确认它失败；修复后重新运行同一测试，再运行上述回归测试。

## 规则与约束

文中规范用词参考 RFC 2119 语义分级，各关键词的约束边界如下：

| 规范用词 | 语义定义                                        |
| -------- | ----------------------------------------------- |
| **必须** | 强制要求（对应 MUST）                           |
| **禁止** | 强制禁止（对应 MUST NOT）                       |
| **应当** | 默认执行，存在合理例外时可以偏离（对应 SHOULD） |
| **可以** | 可选行为（对应 MAY）                            |

- **必须**：一次性脚本与临时文件输出到 `.tmp/` 下，不要写到 `src/`、`tests/` 或其他目录。
- **必须**：修改写作规范、文章类型路由或规范维护文档时，按 [`docs/规范维护.md`](docs/规范维护.md) 执行。
- **应当**：修改审计脚本时，只改与当前任务直接相关的代码，不顺带重构、改名或引入新依赖。
