# Skill 模板拆分：[SKILL NAME]

<!--
  Skill 填写被拆分的源 SKILL 文件。
  格式为该 `SKILL.md` 的路径，不要写 skill 名称。
  已分离与已拆分都填这一条路径。
-->

**Skill**: [SKILL_PATH]

**Result**: [已分离 / 已拆分]

**Template**: [TEMPLATE_PATH]

**Handoffs 位置**: [写有 handoffs 的文件及其 frontmatter；没有下一步时写「无」]

**Output**: [填写后的产出写到哪里]

**Note**: 本报告由 `wenlab-separate-skill-template` 填写。模板文件保持不变。

## 判定 *(mandatory)*

[用一两句说明源 SKILL 文件原先如何把流程、产出和 handoff 混在一起，或为何已经符合三块契约]

## 产出模板 *(mandatory)*

<!--
  ACTION REQUIRED: 列出从正文搬进模板的标题与字段。
  没有搬动时写「无」，并说明已有模板的路径。
-->

- [移入模板的章节或字段]

## Handoffs *(mandatory)*

<!--
  ACTION REQUIRED: 每个下一步一行。
  源 SKILL 文件没有下一步时，用「- 无」替换下面的示例行。
  下面一行是填完后的样例，填写后不得保留样例。
  该样例的 prompt 保留省略号，并不完整，不能当作已核对的原文。
  源流程会自动继续时，在行末写 send: true。用户自行决定是否继续时，不要写 send。
  来源只写「沿用原文」或「由描述推导」。
-->

- **Build Technical Plan** → `speckit.plan`：`Create a plan for the spec. I am building with...`；
  send: true；沿用原文

## 仍留在流程中 *(mandatory)*

- [仍由 skill 执行的规则、门槛或校验]

## 未决项

<!--
  没有未决项时保留「无」。
  有推导出的 agent、prompt，或有意保留的占位符时写在这里。
-->

- 无
