# AGENTS.md

## 仓库地图

- `docs/` — 写作规范与审计工具说明，也是格式质量门禁的默认检查范围
  - `docs/rules/` — 审阅与修订遵循的写作规范
    - [`docs/rules/通用写作规范.md`](docs/rules/通用写作规范.md) — 修改或审阅任何文档前先读
    - [`docs/rules/当前状态文档写作规范.md`](docs/rules/当前状态文档写作规范.md) — 当前有效的事实、方案和约束类文档在通用写作规范之上另外遵循
    - [`docs/rules/剪藏-译文-学习笔记写作规范.md`](docs/rules/剪藏-译文-学习笔记写作规范.md) — 剪藏、译文与学习笔记的来源归属、快照时效与原文保留要求
    - [`docs/rules/游戏攻略-游戏内容实录写作规范.md`](docs/rules/游戏攻略-游戏内容实录写作规范.md) — 游戏攻略与实录的版本适用、剧透标注、
      可执行步骤与观察记录要求
    - [`docs/rules/技术踩坑-实践记录写作规范.md`](docs/rules/技术踩坑-实践记录写作规范.md) — 技术踩坑、排查、运维实践、说明与留档的写法；不含 SOP
    - [`docs/rules/AGENTSmd写作规范.md`](docs/rules/AGENTSmd写作规范.md) — 修改本文件的依据
    - [`docs/rules/SKILLmd写作规范.md`](docs/rules/SKILLmd写作规范.md) — 编写与修订 SKILL.md 的依据
    - [`docs/rules/READMEmd写作规范.md`](docs/rules/READMEmd写作规范.md) — 编写与修订 README.md 的依据
    - [`docs/rules/当前状态文档语义审校清单.md`](docs/rules/当前状态文档语义审校清单.md) — 格式质量门禁无法机械检查、需在语义审校中逐条核对的写作规则
  - [`docs/文章类型路由.md`](docs/文章类型路由.md) — 按文章类型确定审阅重点和适用规范，以其中的分类表为准
  - [`docs/格式质量门禁说明.md`](docs/格式质量门禁说明.md) — 格式质量门禁的参数、检查内容、退出码与报告结构
  - [`docs/面向公网的依赖安装说明.md`](docs/面向公网的依赖安装说明.md) — 安装 npm 依赖、核对本机预置工具的版本
  - `docs/archive/` — 已归档的历史文档，不代表当前规范，由 `.wenlab/docs-audit.json` 排除在格式质量门禁之外
- `.wenlab/` — 各检查工具与审阅包的基础配置，审阅任何项目时都从这里读取；同时也是 wenlab 仓库自身的项目级审计配置。其他项目的配置放在各自根目录的 `.wenlab/` 下
  - `.wenlab/dictionary.txt` — CSpell 词典，审阅任何项目时都作为兜底词典加载
  - `.wenlab/docs-audit.json` — 项目级审计配置，字段见 [`docs/格式质量门禁说明.md`](docs/格式质量门禁说明.md#项目级配置)
- `.agents/skills/` — 存放供 Agent 宿主加载的 Agent Skills，本仓库不提供安装步骤
  - `.agents/skills/wenlab-docs-audit/SKILL.md` — 对文件、目录或 Git 项目做格式、内容、编辑质量审阅
- `src/` — Markdown 审计工具：格式质量门禁入口与各功能模块
  - `src/local-gate.mjs`、`remote-gate.mjs` — 本地格式质量门禁与远程格式质量门禁的入口
  - `src/cli/` — 命令行参数解析与门禁调用
  - `src/core/` — 审计编排、运行时与诊断解析（含段落行机械拆行检查 `line-wrap.mjs`），编排入口为 `docs-audit.mjs`
  - `src/formatting/` — Prettier 检查、修复预览、共用配置与斜体插件
  - `src/review/` — 诊断报告、审阅包与 Beyond Compare 比对
  - `src/environment/check-dependencies.mjs` — 检测 Node.js、Git、npm 依赖和本机原生工具
  - `src/context/get-audit-context.mjs` — 为 Skill 获取审计范围、文档清单和写作规范路径
- `tests/` — 编排契约、真实工具、审阅包、词典与项目配置测试
- `bin/` — 本机原生检查工具，优先于 PATH 查找
- `package.json`、`package-lock.json` — npm 依赖声明与锁文件，在仓库根目录安装依赖
- `.tmp/` — 临时文件、一次性脚本，以及格式质量门禁与测试的报告输出（`.tmp/docs-audit/`）

## 验证

修改文档后：

```text
# 修改 docs/ 下的文档后、提交前
node ./src/local-gate.mjs
# 默认范围只有 docs/；检查其他目录或单个文件时用 -Path
node ./src/local-gate.mjs -Path AGENTS.md
node ./src/local-gate.mjs -Path .
```

退出码 0 才算通过；1 表示文档质量问题，2 表示缺工具、版本不符，或配置、执行、报告故障（含格式修复预览不稳定），3 表示只有需要人工复核的外部链接结果（仅 RemoteGate）。
格式质量门禁通过不代表语义审校完成，仍需按写作规范通读；内容质量与编辑质量的审校可使用 `.agents/skills/wenlab-docs-audit/` Skill。
`remote-gate.mjs` 会访问文档中的外部网址，只在发布前、定期 CI 或用户要求时运行。

修改审计脚本后：

```text
# 模拟 CLI 响应，覆盖编排与故障分支
node ./tests/test-docs-audit.mjs
# 真实工具与本机回环 HTTP 服务
node ./tests/test-real-tools.mjs
# 任意范围的审阅包、重复运行与过期预览拒绝
node ./tests/test-review-artifacts.mjs
# wenlab 兜底词典、项目词典缺失警告、-Dictionary 附加与缺失报错
node ./tests/test-project-dictionary.mjs
# 项目级 .wenlab/docs-audit.json 的规则覆盖、目录和文件排除、链接排除、文件名检查、归档链接检查与无效配置报错，以及 Skill 上下文脚本 get-audit-context.mjs 的文档清单
node ./tests/test-project-config.mjs
```

按修改范围选择回归测试：

- 修改 `docs-audit.mjs` 或格式质量门禁入口：运行全部五个测试。
- 修改 `.wenlab/docs-audit.json` 或 `src/context/get-audit-context.mjs`：至少运行 `test-project-config.mjs`。
- 修改 `.wenlab/dictionary.txt`：至少运行 `test-project-dictionary.mjs`。
- 修改 `package.json`、`package-lock.json` 或 `check-dependencies.mjs`：先运行 `check-dependencies.mjs`，
  再运行 `test-real-tools.mjs`。
- 只修改 `review-artifacts.mjs` 或 `open-comparison.mjs`：至少运行 `test-review-artifacts.mjs`。
- 修改 `src/` 下的其他 `.mjs` 脚本或 `.wenlab/` 下的其他工具配置：
  至少运行 `test-real-tools.mjs` 和 `test-review-artifacts.mjs`。

修复审计脚本的缺陷时，先在 `tests/` 中找到或补充能复现问题的场景并确认它失败；修复后重新运行同一测试，再运行上述回归测试。

## 规则与约束

- 一次性脚本与临时文件输出到 `.tmp/` 下，不要写到 `src/`、`tests/` 或其他目录。
- 修改审计脚本时，只改与当前任务直接相关的代码，不顺带重构、改名或引入新依赖。
