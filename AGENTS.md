# AGENTS.md

## 仓库地图

- `docs/` — 写作规范与审计工具说明，也是格式质量门禁的默认检查范围
  - `docs/rules/` — 按层目录存放写作规范，分 `l1/`、`l2/` 两部分。
    每类文档按[文章类型路由](docs/文章类型路由.md)引用零到多篇 L1 及至多一篇 L2；该路由是多 L1 引用与加载顺序的权威入口
    - L1 现有文件（第一期共两篇，按文章类型从[文章类型路由](docs/文章类型路由.md)的 L1 列表选用）：
      - [`docs/rules/l1/通用写作规范.md`](docs/rules/l1/通用写作规范.md) — 跨类型默认基座 L1，基础表达、语义与审校要求
      - [`docs/rules/l1/当前有效文档写作规范.md`](docs/rules/l1/当前有效文档写作规范.md) — 面向当前有效类文档的子集 L1（当前有效/不写史、
        去元叙述、去结构归属说明、事实源不重复）
    - L2 类型规范，只写该类文档额外的约束：
      - [`docs/rules/l2/当前状态文档写作规范.md`](docs/rules/l2/当前状态文档写作规范.md) — 当前有效的事实、方案和约束
      - [`docs/rules/l2/剪藏写作规范.md`](docs/rules/l2/剪藏写作规范.md) — 出处、原文保留与剪藏时点
      - [`docs/rules/l2/学习笔记写作规范.md`](docs/rules/l2/学习笔记写作规范.md) — 依据材料，原记录与整理内容分开
      - [`docs/rules/l2/游戏攻略-游戏内容实录写作规范.md`](docs/rules/l2/游戏攻略-游戏内容实录写作规范.md) — 版本适用、剧透标注、
        可执行步骤与观察记录
      - [`docs/rules/l2/技术踩坑写作规范.md`](docs/rules/l2/技术踩坑写作规范.md) — 单次问题的现象、判断、对策和结果
      - [`docs/rules/l2/运维实践与实践记录写作规范.md`](docs/rules/l2/运维实践与实践记录写作规范.md) — 某次操作的目标、范围和层级边界
      - [`docs/rules/l2/AGENTSmd写作规范.md`](docs/rules/l2/AGENTSmd写作规范.md) — 修改本文件的依据
      - [`docs/rules/l2/SKILLmd写作规范.md`](docs/rules/l2/SKILLmd写作规范.md) — 编写与修订 SKILL.md 的依据
      - [`docs/rules/l2/READMEmd写作规范.md`](docs/rules/l2/READMEmd写作规范.md) — 编写与修订 README.md 的依据
    - L3 不设仓库内规范文件。当次任务给出的术语、业务约束或特殊要求是否作为 L3，由文章类型路由判定
  - [`docs/文章类型路由.md`](docs/文章类型路由.md) — 判定一篇文档适用 L1、L2、L3 中的哪些规范
  - [`docs/格式质量门禁说明.md`](docs/格式质量门禁说明.md) — 格式质量门禁的参数、检查内容、退出码与报告结构
  - [`docs/面向公网的依赖安装说明.md`](docs/面向公网的依赖安装说明.md) — 安装 npm 依赖、核对本机预置工具的版本
  - `docs/archive/` — 已归档的历史文档，不代表当前规范，由 `.wenlab/docs-audit.yaml` 排除在格式质量门禁之外
- `.wenlab/` — 各检查工具与审阅包的基础配置，审阅任何项目时都从这里读取；同时也是 wenlab 仓库自身的项目级审计配置。其他项目的配置放在各自根目录的 `.wenlab/` 下
  - `.wenlab/dictionary.txt` — CSpell 词典，审阅任何项目时都作为兜底词典加载
  - `.wenlab/docs-audit.yaml` — 项目级审计配置，字段见 [`docs/格式质量门禁说明.md`](docs/格式质量门禁说明.md#项目级配置)
  - `.wenlab/l3.yaml` — 项目级 L3 指针，字段示例见 [`.wenlab/l3.yaml`](.wenlab/l3.yaml)，
    合用规则见 [`docs/文章类型路由.md`](docs/文章类型路由.md#项目-l3-与当次约束的合用)
- `.agents/skills/` — 存放供 Agent 宿主加载的 Agent Skills，本仓库不提供安装步骤
  - `.agents/skills/wenlab-docs-audit/SKILL.md` — 对文件、目录或 Git 项目做格式质量与内容质量审阅
  - `.agents/skills/wenlab-docs-diagnose/SKILL.md` — 针对缺陷描述核对文档并查找适用条文；未覆盖时提出规范建议
  - `.agents/skills/wenlab-docs-write/SKILL.md` — 新建或修订文档时从上下文判定类型，按路由加载规范并辅助写作与自检
  - `.agents/skills/wenlab-norm-doc/SKILL.md` — 新建、修订或审阅单篇规范文档
  - `.agents/skills/wenlab-separate-skill-template/SKILL.md` — 把 skill 的固定产出拆到独立模板，
    handoff 只留在 frontmatter
- `GOAL.md` — 当前仓库目标清单
- `src/` — Markdown 审计工具：格式质量门禁入口与各功能模块
  - `src/local-gate.mjs`、`remote-gate.mjs` — 本地格式质量门禁与远程格式质量门禁的入口
  - `src/init.mjs` — 在目标仓库初始化 `.wenlab/` 模板时，从本仓库 `.wenlab/l3.yaml`、
    `.wenlab/docs-audit.yaml` 与 `.wenlab/dictionary.txt` 复制，已有目标文件逐字节保留
  - `src/cli/` — 命令行参数解析与门禁调用
  - `src/core/` — 审计编排、运行时与诊断解析，编排入口为 `docs-audit.mjs`
  - `src/formatting/` — Prettier 检查、修复预览、共用配置与斜体插件
  - `src/review/` — 诊断报告、审阅包与 Beyond Compare 比对
  - `src/environment/check-dependencies.mjs` — 检测 Node.js、Git、npm 依赖和本机原生工具
  - `src/context/get-audit-context.mjs` — 为 Skill 获取审计范围、文档清单、写作规范路径和项目 L3 逐篇结果
  - `src/context/article-type-routes.mjs` — 从[文章类型路由](docs/文章类型路由.md)解析各文章类型的 L1、L2 引用，
    返回零到多篇 L1 的路径与加载顺序
- `tests/` — 编排契约、真实工具、审阅包、词典、项目配置与初始化测试
- `bin/` — 本机原生检查工具，优先于 PATH 查找
- `package.json`、`package-lock.json` — npm 依赖声明与锁文件，在仓库根目录安装依赖
- `.tmp/` — 临时文件、一次性脚本，以及格式质量门禁与测试的报告输出

## 验证

以下每个标题是一个使用场景。命令都在仓库根目录执行。

### 修改文档后

```text
# 修改 docs/ 下的文档后、提交前
node ./src/local-gate.mjs
# 默认范围只有 docs/；检查其他目录或单个文件时用 -Path
node ./src/local-gate.mjs -Path AGENTS.md
node ./src/local-gate.mjs -Path .
```

退出码 0 才算通过；1 表示文档质量问题，2 表示缺工具、版本不符，或配置、执行、报告故障，3 表示只有需要人工复核的外部链接结果。
格式质量门禁通过不代表语义审校完成，仍需按写作规范通读；内容质量的审校可使用 `.agents/skills/wenlab-docs-audit/` Skill。
`remote-gate.mjs` 会访问文档中的外部网址，只在发布前、定期 CI 或用户要求时运行。

### 修改审计编排或门禁入口后

修改 `docs-audit.mjs` 或格式质量门禁入口时，运行全套回归。
`npm test` 依次运行编排契约、真实工具、审阅包、词典、项目配置和初始化六个测试。

```text
npm test
```

### 修改项目审计配置或审计上下文后

修改 `.wenlab/docs-audit.yaml`、`.wenlab/l3.yaml`、
`src/context/get-audit-context.mjs` 或 `src/context/article-type-routes.mjs`（路由解析或上下文多 L1 契约）时运行：

```text
node ./tests/test-project-config.mjs
```

### 修改初始化命令后

修改 `src/init.mjs`、`.wenlab/l3.yaml`、`.wenlab/docs-audit.yaml` 或 `.wenlab/dictionary.txt` 时运行：

```text
node ./tests/test-init.mjs
```

### 修改拼写词典后

修改 `.wenlab/dictionary.txt` 时运行：

```text
node ./tests/test-project-dictionary.mjs
```

### 修改依赖声明或依赖检查后

修改 `package.json`、`package-lock.json` 或 `src/environment/check-dependencies.mjs` 时，先核对依赖，再运行真实工具测试：

```text
node ./src/environment/check-dependencies.mjs
node ./tests/test-real-tools.mjs
```

### 修改审阅包或比对脚本后

只修改 `src/review/review-artifacts.mjs` 或 `src/review/open-comparison.mjs` 时运行：

```text
node ./tests/test-review-artifacts.mjs
```

### 修改其他审计脚本或工具配置后

修改 `src/` 下的其他 `.mjs` 脚本，或 `.wenlab/` 下的其他工具配置时运行：

```text
node ./tests/test-real-tools.mjs
node ./tests/test-review-artifacts.mjs
```

### 修复审计脚本的缺陷后

先在 `tests/` 中找到或补充能复现问题的场景，并确认该测试失败。修复后重新运行同一个测试，再运行全套回归：

```text
npm test
```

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
- **应当**：修改审计脚本时，只改与当前任务直接相关的代码，不顺带重构、改名或引入新依赖。
