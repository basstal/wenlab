# wenlab

wenlab 是一套中文文档写作规范，以及配套的格式质量和内容质量检查工具。

- **按类型写作**：作者和 Agent 按文档类型起草和修订文档。
- **审阅文档质量**：检查格式质量和内容质量。

## 文档入口

写作时先看 [文章类型路由](docs/文章类型路由.md)，再按路由阅读 [docs/rules/](docs/rules/) 中的规范正文。
格式质量门禁的配置、规则和参数见 [格式质量门禁说明](docs/格式质量门禁说明.md)。

## 最小试用

### 运行环境准备

wenlab-docs-audit 与 wenlab-docs-write Skill 需要完整的 wenlab 仓库；文件格式检查还需要相应运行环境。

使用前，请准备完整仓库，并按 [面向公网的依赖安装说明](docs/面向公网的依赖安装说明.md) 核对运行环境。

### 新建文档

在 Agent 宿主中选择 [wenlab-docs-write Skill](.agents/skills/wenlab-docs-write/SKILL.md)，
并输入主题、目标读者、用途和目标位置，例如“为当前项目新建面向维护者的部署说明，写入 docs/部署说明.md”。
Agent 会从上下文判定文档类型，加载适用的写作规范，完成编写与自检。

### 审阅文档

在 Agent 宿主中打开待审阅的项目，选择
[wenlab-docs-audit Skill](.agents/skills/wenlab-docs-audit/SKILL.md)，并输入“审阅当前项目内的文档”。
也可以把范围换成具体文件或目录，例如“审阅 docs/ 下的文档”。

Agent 做这次试用时只阅读文档，不会修改这些文档。审阅结束后，Agent 会在回复里说明格式质量和内容质量是否通过。
需要逐条写明问题时，Agent 会一并写上修订建议。格式上的具体改法记在 `diagnosis.md` 里。

## 工具链说明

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
- `docs-audit.yaml`：按项目调整检查规则和范围。
  - `exclude`：排除目录名、相对路径或通配符模式，支持 `*` 和 `**`。只在配置列出条目时生效，不内置默认排除项。
  - `rumdl.disable`、`vale.disable`：关闭指定规则。
  - `lychee.exclude`：排除不检查的链接。
  - `fileNames.enabled`：开关文件名检查。
  - `lineWrap.enabled`、`lineWrap.maxWidth`：开关段落行拆行检查并设置最大宽度，默认 100。
  - `archiveLinks.enabled`、`archiveLinks.directoryNames`：开关归档链接检查，并指定归档目录名。
    未配置 `directoryNames` 时不识别任何归档目录，也不扫描归档链接。
- `l3.yaml`：登记项目级 L3 规范指针。命中 `include` 的文档应用该规范，未命中或未配置时沿用原有
  L1/L2 路由，合用规则见[文章类型路由](docs/文章类型路由.md#项目-l3-与当次约束的合用)。

首次接入时，在 Agent 宿主中选择 [wenlab-docs-write Skill](.agents/skills/wenlab-docs-write/SKILL.md)、
[wenlab-docs-audit Skill](.agents/skills/wenlab-docs-audit/SKILL.md) 或
[wenlab-docs-diagnose Skill](.agents/skills/wenlab-docs-diagnose/SKILL.md) 处理文档任务，
这些 Skill 都会读取 `.wenlab` 配置，在缺少 `l3.yaml`、`docs-audit.yaml` 或 `dictionary.txt` 时直接执行初始化，
无需使用者事先确认。

各检查工具的基础配置放在本仓库 [.wenlab/](.wenlab/)。

配置格式、规则说明和完整参数见 [格式质量门禁说明](docs/格式质量门禁说明.md)。

## 许可证

本项目原创代码和文档采用 [LICENSE](LICENSE) 中的 MIT 协议。
第三方工具与材料保留各自的许可证，见 [THIRD-PARTY-NOTICES](THIRD-PARTY-NOTICES)。
