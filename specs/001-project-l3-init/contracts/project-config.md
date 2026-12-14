# 配置与命令契约

## 项目 L3 配置

文件名为 `.wenlab/l3.yaml`。初始模板包含一个空映射 `{}` 和带说明的注释示例。
启用时用下面的字段替换空映射，并填入当前项目的实际路径。

```yaml
specification: docs/writing-rules.md
include:
  - 'docs/blog/**/*.md'
  - 'README.md'
```

- 两个字段均以目标 Git 工作树根目录为基准。接受 `.md` 和 `.markdown` 文档。
  `README.md` 只命中根目录文件，`docs/blog/**/*.md` 命中该目录及其下级目录中的相应 Markdown 文件。
  `docs/reference/README.md` 对上述两个模式均不命中。
- 路径分隔符统一为 `/`。匹配保持现有文档门禁的大小写不敏感约定。
  `*` 匹配单个路径段内的字符，`**` 只作为完整路径段，可跨零个或多个目录。
  隐藏路径段用显式的点号前缀匹配。glob 字符串建议一律加引号。
- 报告含绝对路径、父目录跳转、空路径段或未支持的 glob 写法的配置项。
  模式只对完整文件路径匹配。目录排除的任意路径段匹配和子树扩展语义不适用于 L3。
- 对配置和规范文件核对符号链接或目录联接解析后的仓库边界。规范路径还需通过词法校验，并验证实际可读。
  文件缺失或越界时，只把命中文档的 L3 判定标为错误。

## 项目审计配置

项目格式门禁仅读取仓库根目录的 `.wenlab/docs-audit.yaml`。
未配置时继续使用现有默认。旧 JSON 文件在 `init` 后保持原样，原设置需手动填入 YAML 才会生效。

| 字段                          | 填写格式与默认                                                 |
| ----------------------------- | -------------------------------------------------------------- |
| `exclude`                     | 项目相对路径模式字符串数组。默认空数组。沿用现有目录排除语义。 |
| `rumdl.disable`               | `MD` 加三位数字的规则名数组。默认空数组。                      |
| `lychee.exclude`              | 正则表达式字符串数组。默认空数组。                             |
| `vale.disable`                | 已存在的 `Wenlab.` 规则名数组。默认空数组。                    |
| `fileNames.enabled`           | 布尔值，默认 `true`。                                          |
| `lineWrap.enabled`            | 布尔值，默认 `true`。                                          |
| `lineWrap.maxWidth`           | 正整数，默认 `100`。                                           |
| `archiveLinks.enabled`        | 布尔值，默认 `true`。                                          |
| `archiveLinks.directoryNames` | 单级目录名的非空字符串数组。省略时不指定归档目录。             |

YAML 使用 UTF-8、单文档映射和普通标量或列表。
重复键、未知键、标签、别名、多个文档及无效类型作为配置错误处理。
仓库自有的文件读取区分缺失文件、无效配置和读取失败。

## 初始化源模板路径

wenlab 工具仓库内，初始化源模板与本仓库运行配置为同一组文件：

```text
<wenlab>/.wenlab/l3.yaml
<wenlab>/.wenlab/docs-audit.yaml
<wenlab>/.wenlab/dictionary.txt
```

`src/init.mjs` 必须从 `<wenlab>/.wenlab/` 读取上述源文件，禁止从 `templates/init/` 或 `src/templates/` 读取。
复制前必须确认每个源路径存在且为普通可读文件；缺失时退出码非零，输出须标明
「初始化未完成」、缺失的 `.wenlab/<文件名>` 路径，并要求先在本仓库对应位置提供模板。
后续新增 init 产物时，同样以 `<wenlab>/.wenlab/<文件名>` 为唯一源，遵守同一缺失报错规则。

非 init 产物：文档 Skill 引用问题条目格式时使用 `<wenlab>/templates/template.md`。
`.agents/skills/*/templates/` 与 `.specify/templates/` 不属于本契约的 init 源清单。

源文件须含足以指导填写的注释（由原 `templates/init/` 注释写回），并允许携带本仓库当前活动配置内容；
目标仓库新建文件时获得与源文件逐字节一致的副本。

## 初始化命令

```text
node <wenlab>/src/init.mjs
```

从目标 Git 工作树的任意目录运行，使用 Git 返回的工作树根目录。
创建缺失的 `.wenlab/l3.yaml`、`.wenlab/docs-audit.yaml` 与 `.wenlab/dictionary.txt`。
源内容来自上一节的 `<wenlab>/.wenlab/`。
内置注释解释字段、取值与示例，并说明如何验证配置是否生效。

已存在的目标文件保持原样。旧 JSON 也保留原样，存在旧 JSON 时仍补齐缺失的 YAML 模板。
成功退出码为 0，输出创建项和保留项。目标位置冲突、Git 工作树无法定位、源模板缺失或写入失败时退出码非零，
并报告失败路径、原因和已完成项目。退出后可重跑补齐缺项（源模板须先补齐）。

**文档边界**: 面向使用者的入口（至少 `README.md` 与 `docs/格式质量门禁说明.md`）
禁止介绍如何手动运行本命令。`AGENTS.md`、本契约、验证指南与测试可以保留命令位置与回归方式。

## 文档 Skill 内调用 init

适用范围：会读取目标仓库 `.wenlab` 项目配置的文档 Skill，至少包括
`wenlab-docs-write`、`wenlab-docs-audit`、`wenlab-docs-diagnose`。

| 约定     | 要求                                                                 |
| -------- | -------------------------------------------------------------------- |
| 触发条件 | 目标仓库缺少该 Skill 本职流程所需的初始化产物。                     |
| 调用方式 | 在目标仓库工作树内执行同一 `src/init.mjs`（工作目录可为仓库内任意目录）。 |
| 用户确认 | 无需事先征得同意。                                                   |
| 成功后续 | 继续本职流程。本职输出不必罗列 init 创建或保留了哪些文件。           |
| 失败后续 | 停止依赖该配置的本职步骤；报告失败原因与涉及路径（含源模板缺失）；标明初始化未完成。 |
| 禁止     | 静默按「已配置」或「已降级为未配置」继续依赖该配置的步骤。           |

直接运行初始化命令时，仍按上一节列出创建与保留项（供验收与回归）。

## 审计上下文命令

```text
node <wenlab>/src/context/get-audit-context.mjs -Path <现有文件或目录>
node <wenlab>/src/context/get-audit-context.mjs -DocumentPath <现有或计划新建的 Markdown 文件>
```

两个路径选项互斥。`-Path` 保留现有文件枚举与排除语义。
`-DocumentPath` 解析单文件路径；目标尚未创建时，从最近存在的父目录定位 Git 根。
当文件来自嵌套 Git 工作树时，以该文档的实际工作树为准。
`-WenlabRoot` 指定文章类型路由和基础规范的来源，项目 L3 配置始终来自目标文档所属的 Git 仓库。

保留原有 `MarkdownFiles`、`ArticleTypeGuide` 与 L1 来源字段。
逐篇结果载于 `ProjectL3` 数组，字段见 [数据模型](../data-model.md)。
每项附 `DocumentPath` 绝对路径，用于把逐篇结果和审阅清单关联。
原固定路径字段 `Specifications.L3Project` 随消费者一起移除。
成功生成上下文时使用原有 JSON 输出，项目级配置错误通过逐篇 `error` 表达。
上下文本身无法生成时保留命令失败语义。

文档 Skill 对 `matched` 文档读取规范正文并记录来源。
`error` 时报告阻塞原因，暂停依赖该规范的写作或判定，并将对应审阅标记为未完成。
可独立完成的其他文档仍可继续。规则冲突时列出双方位置供用户裁定。
在调用上下文入口之前，Skill 须按上一节完成所需产物的 init（若缺失）。
