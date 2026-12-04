# Skill 模板拆分：[SKILL NAME]

**Source**: [SOURCE_PATH]

**Result**: [已分离 / 已拆分 / 无法拆分]

**Skill**: [SKILL_PATH]

**Template**: [TEMPLATE_PATH]

**Output**: [填写后的产出写到哪里]

**Note**: 本报告由 `wenlab-separate-skill-template` 填写。模板文件保持不变。

## 判定 *(mandatory)*

[用一两句说明源文件原先如何把流程、产出和 handoff 混在一起，或为何已经符合三块契约]

## 产出模板 *(mandatory)*

<!--
  ACTION REQUIRED: 列出从正文搬进模板的标题与字段。
  没有搬动时写「无」，并说明已有模板的路径。
-->

- [移入模板的章节或字段]

## Handoffs *(mandatory)*

<!--
  ACTION REQUIRED: 每个下一步一行。
  源文件没有下一步时，用「- 无」替换下面的示例行。
-->

- **[LABEL]** → `[AGENT]`：`[PROMPT]`（send: [true 或省略]；[沿用原文 / 由描述推导]）

## 仍留在流程中 *(mandatory)*

- [仍由 skill 或 command 执行的规则、门槛或校验]

## 未决项

<!--
  没有未决项时保留「无」。
  有推导出的 agent、prompt，或有意保留的占位符时写在这里。
-->

- 无
