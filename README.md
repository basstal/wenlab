# wenlab

中文文档既要格式规范，也要内容准确、表达清楚。wenlab 把写作规范和检查工具放在一起，帮助作者和 Agent 审阅格式质量、内容质量和编辑质量。

格式质量由格式质量门禁检查，覆盖文件名、排版、结构、拼写、格式、术语、链接与段落行拆行。

内容质量与编辑质量由人或 Agent 先按 [文章类型路由](docs/文章类型路由.md) 确定文章类型，再选用对应规范和审阅重点。

审阅检查只读，不修改原文；只有用户明确要求修订后，才会修改文档。

格式质量门禁入口、编排、审阅包和测试均由 Node.js `.mjs` 脚本实现。

## Agent 入口

wenlab-docs-audit Skill 需要完整的 wenlab 仓库及相应运行环境。

仅通过 Skill 目录或安装器获取 `.agents/skills/wenlab-docs-audit/`，不能获得完整审阅能力；写作规范、项目配置和格式质量门禁脚本位于仓库其他目录中。

使用前，请准备完整仓库，并按 [面向公网的依赖安装说明](docs/面向公网的依赖安装说明.md) 核对运行环境。

只审阅内容质量或编辑质量时，不运行格式质量门禁，但仍需完整仓库、Node.js 和上下文脚本。

Skill 已包含适用场景、上下文获取、格式质量检查，以及按文章类型选择规范的内容质量与编辑质量审校流程。使用时需指定待审阅的文件、目录或 Git 项目。

- 写作依据：先按 [文章类型路由](docs/文章类型路由.md) 的分类表为每篇文档确定文章类型和适用规范；表中未列出的类型使用通用写作规范。
- 命令与配置：[格式质量门禁说明](docs/格式质量门禁说明.md) 和 [面向公网的依赖安装说明](docs/面向公网的依赖安装说明.md)。
- 发布包：[GitHub Releases](https://github.com/basstal/wenlab/releases) 提供项目源码与 Windows 原生工具包，
  发布说明包含解压和运行步骤。

## 工具链

需要 Node.js 22.18.0+、Git，以及以下固定版本的工具：

| 工具        | 版本   | 用途               |
| ----------- | ------ | ------------------ |
| AutoCorrect | 2.16.3 | 中英文排版         |
| rumdl       | 0.3.0  | Markdown 结构      |
| CSpell      | 10.3.6 | 英文拼写           |
| Prettier    | 3.9.9  | 格式检查与修复预览 |
| Vale        | 3.24.0 | 写作规则与术语     |
| lychee      | 0.24.2 | 链接与锚点         |

可选用 Beyond Compare 查看原文与格式修复预览的差异。

## 可调配置

在被检查项目的 `.wenlab/` 下配置：

- `dictionary.txt`：添加项目专有名词，供拼写检查使用。
- `docs-audit.json`：按项目调整检查规则和范围。
  - `exclude`：排除目录名、相对路径或通配符模式，支持 `*` 和 `**`。只在配置列出条目时生效，不内置默认排除项。
  - `rumdl.disable`、`vale.disable`：关闭指定规则。
  - `lychee.exclude`：排除不检查的链接。
  - `fileNames.enabled`：开关文件名检查。
  - `lineWrap.enabled`、`lineWrap.maxWidth`：开关段落行拆行检查并设置最大宽度，默认 100。
  - `archiveLinks.enabled`、`archiveLinks.directoryNames`：开关归档链接检查，并指定归档目录名。
    未配置 `directoryNames` 时不识别任何归档目录，也不扫描归档链接。

命令参数可调整范围（`-Path`）、报告位置（`-ReportDirectory`）、超时（`-TimeoutSeconds`），或附加词典（`-Dictionary`）。
加 `-Profiler` 可查看耗时。

各检查工具的基础配置放在本仓库 [.wenlab/](.wenlab/)。配置格式、规则说明和完整参数见 [格式质量门禁说明](docs/格式质量门禁说明.md)。

## 许可证

本项目原创代码和文档采用 [MIT 协议](LICENSE)。第三方工具与材料保留各自的许可证，见 [第三方许可说明](THIRD-PARTY-NOTICES)。
