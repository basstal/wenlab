# 拆分示例

示例里的 release-notes skill 是缩写。真实拆分时保留源流程的全部规则，只搬走骨架和路由。

## 拆分前

流程、产出骨架、下一步写在同一份 `SKILL.md`：

```markdown
---
name: release-notes
description: Draft release notes from a diff or merged pull request.
---

# Release notes

Read the diff. Group user-visible changes. Ignore refactors with no user-facing effect.

Reply with:

# Release [VERSION]

## Highlights
- [User-visible change]

## Fixes
- [Bug fixed]

Then ask the changelog skill to add these notes. Prompt: "Add these release notes to the changelog."
```

## 拆分后的 SKILL.md

正文只保留执行流程，并说明何时引用模板、用来产出哪一份文档。Agent 执行时按这些说明引用模板并填写，得到产出文档。正文里的下一步如果是另一个流程的引用或分支，收进 `handoffs`。

```markdown
---
name: release-notes
description: Draft release notes from a diff or merged pull request.
handoffs:
  - label: Update Changelog
    agent: changelog
    prompt: Add these release notes to the changelog.
---

# Release notes

## Outline

1. Read the diff. Group user-visible changes. Ignore refactors with no user-facing effect.
2. Read `templates/release-notes-template.md`. This file is the output contract. Use it to understand the required sections.
3. Write the filled document to the chat reply using the template structure, replacing placeholders with concrete details derived from the user input while preserving section order and headings.
4. Do not modify the template file.

## Validation

- No remaining unexplained bracket placeholders, except slots the source workflow allows to remain; keep the source workflow's wording for them.
- Heading levels match the template.
- Mandatory sections are present.
```

## 拆分后的 templates/release-notes-template.md

```markdown
# Release [VERSION]

**Input**: [DIFF OR PULL REQUEST]

**Note**: This template is filled in by the `release-notes` skill. The skill definition describes the execution workflow.

## Highlights *(mandatory)*

<!--
  ACTION REQUIRED: Replace the sample with user-visible changes.
  Do not keep this sample in the filled notes.
-->

- [User-visible change]

## Fixes *(mandatory)*

- [Bug fixed]
```

## 对应的报告条目

- 产出模板：`Highlights`、`Fixes`，以及标题中的 `[VERSION]`。
- Handoffs：`Update Changelog` → `changelog`，
  prompt 沿用原文 `"Add these release notes to the changelog."`，无 `send`。
- 仍留在流程中：阅读 diff，归并用户可见变更，忽略没有用户影响的重构。
