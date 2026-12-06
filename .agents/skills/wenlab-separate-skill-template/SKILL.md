---
name: wenlab-separate-skill-template
description: >-
  将缺少独立输出模板的 skill 或 command 拆成 Spec Kit 样式：正文只保留执行流程，固定产出写入 *-template.md，下一步 handoff 只写在 frontmatter。当用户要求抽出模板、固定 skill 输出格式，或把 skill 与 handoff 输出分开时使用。
---

# 分离 skill 模板与 handoff

将一份把「怎么做」「产出长什么样」「下一步交给谁」写在一起的 skill 或 command，拆成 Spec Kit 的三块固定契约。
开始改写前先读 [examples.md](examples.md)。

## 三块契约

| 块      | 落在哪里               | 固定的是什么                                |
| ------- | ---------------------- | ------------------------------------------- |
| 流程    | skill 或 command 正文  | 步骤、门槛、推断规则、校验                  |
| 产出    | `*-template.md`        | 标题层级、字段、占位符；填写时不得改结构    |
| handoff | frontmatter `handoffs` | 下一步的 label、agent、prompt、是否自动发送 |

填好的模板是交给下一步的文档。`handoffs` 是交给下一步的路由。两者不要写回正文，也不要互相复制。

## 进度

```text
- [ ] 读完源文件，以及它直接链接的一层参考
- [ ] 判定：已分离 / 需要拆分
- [ ] 写出产出模板
- [ ] 改写 skill 或 command
- [ ] 写入 handoffs
- [ ] 检查没有第二份骨架
- [ ] 用本 skill 的报告模板交付结果
```

## 判定

源文件已经同时满足下面三条时，不要改写它。用报告模板说明「已分离」，并指出模板路径与 `handoffs` 位置。

1. 产出骨架在独立的 `*-template.md`，正文里没有再贴一份。
2. 正文要求按该模板填写，并保持章节顺序和标题层级。
3. 下一步路由只出现在 `handoffs`。没有下一步时，frontmatter 里也不存在 `handoffs`。

只满足其中一部分时，补齐缺失的那一块，不新建第二份模板。

## 从正文里分拣

通读源文件后，把每段放进且只放进一块：

- **留在流程**：步骤顺序、工具或脚本、门槛、数量上限、拒绝条件、如何推断缺省值、怎样算填写失败。
- **进入模板**：输出标题树、字段清单、「按下面格式回复」、围栏里的整份 Markdown 骨架、作为产出示例的样例行。
- **进入 handoffs**：点名下一个 skill 或 command、交给下一步的 prompt、做完后自动继续。

产出文档里给人类阅读的章节留在模板。只有「路由到另一个 skill 或 command」才进入 `handoffs`。同一句下一步不要两处都留。

源文件没有下一步时，不要编造 `handoffs`。

## 模板文件

一份产出文档对应一个模板。文件名使用 `<artifact>-template.md`，`<artifact>` 取自源 skill 的产出名称。

目录里有 `SKILL.md` 时，按普通 skill 处理：模板写到该目录的 `templates/<artifact>-template.md`。正文改为直接读取这个文件。

文件已在 `templates/commands/` 下，且仓库存在 `scripts/python/resolve_template.py` 时，按 Spec Kit 命令处理：
模板写到该仓库的 `templates/<artifact>-template.md`，并在 frontmatter 写入：

```yaml
scripts:
  sh: scripts/bash/resolve-template.sh <artifact>-template --json
  ps: scripts/powershell/resolve-template.ps1 <artifact>-template -Json
  py: scripts/python/resolve_template.py <artifact>-template --json
```

流程中运行 `{SCRIPT}`，把 JSON 里的 `TEMPLATE_CONTENT` 当作当前模板。解析失败就停止并报告错误，不要改读单个磁盘文件顶上。
不要把 `.specify` 的 hook 样板抄进原先没有 hook 的文件。

模板内容遵守这些约定：

- 以一级标题开始。标题里放占位符，例如 `# Release Notes: [VERSION]`。
- 需要元信息时用粗体标签行，例如 `**Input**: [SOURCE]`、`**Created**: [DATE]`。
- 加一行 Note，写明由哪个 skill 或 command 填写本模板。
- 占位符只用方括号：`[SHORT LABEL]`、`[ALL_CAPS_IDENTIFIER]`、`[e.g., 示例值]`。
- 会影响结果、且源流程允许留白的选择，写成 `[NEEDS CLARIFICATION: 具体问题]`。源流程里已有的数量上限原样保留，不要另外引入上限。
- 填写说明放在 HTML 注释里。注释说明该段是必须替换的样例时，写明填写后不得保留样例。
- 源流程规定不能删除的章节，在标题后加 `*(mandatory)*`。
- 标题层级与源产出骨架一致，不升降级，不新增源产出里没有的章节。
- 模板里不写步骤、命令、hook，也不写 `handoffs` 的 prompt。

默认不给模板加 frontmatter。源模板已有 `description` 等元数据时保留。

## 改写后的正文

保留原有 frontmatter 键，例如 `name`、`description` 和 `disable-model-invocation`。
只增加或收拢 `handoffs`，Spec Kit 命令再按上一节补 `scripts`。不改写 description 的措辞，不翻译源文件语言。

正文保留源流程，并写入下面三步。三步与源文件使用同一种语言。

英文源文件：

```markdown
1. Read `[TEMPLATE_PATH]`. This file is the output contract. Use it to understand the required sections.
2. Write the filled document to `[OUTPUT_PATH]` using the template structure, replacing placeholders with concrete details derived from the user input while preserving section order and headings.
3. Do not modify the template file.
```

中文源文件：

```markdown
1. 读取 `[TEMPLATE_PATH]`。该文件是产出契约，用它确认必需章节。
2. 按模板结构把填好的文档写到 `[OUTPUT_PATH]`：用从用户输入得到的具体内容替换占位符，同时保持章节顺序和标题层级。
3. 不要修改模板文件。
```

`[TEMPLATE_PATH]` 与 `[OUTPUT_PATH]` 写成实际路径。源流程的产出位置是对话回复时，`[OUTPUT_PATH]` 写「对话中的回复」，不要另造文件路径。

校验保留源流程已有的质量规则，并固定加上：

- 不得留下无法解释的方括号占位符。源流程允许暂留的槽位除外，且必须沿用源流程的暂留写法。
- 标题层级与模板一致。
- 带 `*(mandatory)*` 的章节都在。

删除正文中已搬走的骨架、样例产出和下一步路由。流程规则不因「模板里有注释」而删掉。

## handoffs

有下一步时，使用这个结构。多个下一步按源文件中的出现顺序排列。

```yaml
handoffs:
  - label: Build Technical Plan
    agent: speckit.plan
    prompt: Create a plan for the spec. I am building with...
    send: true
```

- `label`：给人看的短标题。源文已有标题时沿用。
- `agent`：源文点名的 skill 或 command 标识。源文只有职责描述时，用该描述生成 kebab-case 标识，并在报告里标明「由描述推导」。
- `prompt`：源文中的原句。源文没有现成 prompt 时，用一句祈使句概括那次交接，并在报告里标明「由描述推导」。源文用省略号把后半句留给用户时，保留省略号。
- `send: true`：仅当源流程会自动继续到该下一步。用户自行决定是否继续时，省略 `send`。

## 交付报告

拆分结束后，读取本 skill 目录下的 [templates/split-report-template.md](templates/split-report-template.md)，
按其中的章节填一份报告，在对话里交给用户。

填写时替换占位符并保持标题层级。不要修改该模板文件，也不要把报告写进被改造的 skill 目录。

## 完成前检查

- 被改造的正文里不再有第二份产出骨架。
- 模板里没有步骤，也没有 handoff prompt。
- `handoffs` 没有复述模板章节。
- 源流程中的门槛、上限和拒绝条件仍在正文里。
- 只改了这次拆分所需要的文件。
