# 多 L1 上下文与路由契约

## 文章类型路由：L1 列

文件：`docs/文章类型路由.md` 中 `# L1` 表。

| 单元格内容                         | 语义                         |
| ---------------------------------- | ---------------------------- |
| 整格为 `无`                        | L1 路径列表为空              |
| 一个 Markdown 链接                 | 单元素 L1 列表               |
| 多个 Markdown 链接，以换行分隔     | 多元素 L1 列表，上→下为顺序  |

非法（必须拒绝）：逗号/顿号串联链接、Markdown 列表符号起头的项、「无」与链接混写、无法解析为链接的文本、链接目标文件缺失或不可读。

L2 列保持既有约定：`无` 或单个 Markdown 链接。

第一期 FR-014 类型的 L1 单元格示例（示意）：

```markdown
[通用写作规范](rules/l1/通用写作规范.md)
[当前有效文档写作规范](rules/l1/当前有效文档写作规范.md)
```

## 上下文命令

```text
node <wenlab>/src/context/get-audit-context.mjs -DocumentPath <markdown> [-ArticleType <类型名>] [-WenlabRoot <dir>]
node <wenlab>/src/context/get-audit-context.mjs -Path <file-or-dir> [-ArticleType <类型名>] [-WenlabRoot <dir>]
```

- `-ArticleType`：可选。取值须能与路由表「文章类型」列的某一行对应（允许匹配该单元格内顿号分隔的任一别名，或整行原文；实现须在契约测试中固定一种明确匹配规则并文档化）。
- 提供 `-ArticleType` 且解析成功时，JSON 中：

```json
{
  "ArticleTypeGuide": "<absolute>/docs/文章类型路由.md",
  "Specifications": {
    "L1": ["<absolute>/docs/rules/l1/通用写作规范.md", "<absolute>/docs/rules/l1/当前有效文档写作规范.md"],
    "L2": "<absolute>/docs/rules/l2/….md"
  }
}
```

- `L1` **必须**为数组。不得再输出字符串形式的 `Specifications.L1`。
- 无 L2 时 `"L2": null`。
- 未提供 `-ArticleType` 时：`"L1": []`，`"L2": null`；不得再填入硬编码的《通用写作规范》单路径冒充已解析结果。
- L1 列解析失败或规范文件不可读：退出码非零，stderr 含文章类型（若有）与原因；不得输出「成功且 L1 为空」或回退单篇通用。

## Skill 调用约定

写作 / 审阅 / 诊断 Skill 在判定文章类型后，必须再次取得带该类型的 `Specifications`（重跑上下文或调用同一解析导出），并：

1. 按 `L1` 数组顺序完整阅读每篇 L1，再阅读 `L2`（若非 `null`）。
2. 在说明或审阅结果中可列出实际加载的 L1/L2 路径。
3. 发现已加载规范对同一要求冲突时：列出双方来源，停止依赖冲突条款的写改与合规结论，等待用户裁定；裁定后当次可继续，但须改规范或路由后冲突才关闭。

## 规范文档 Skill（wenlab-norm-doc）

- 跨两个及以上「路由中具有 L2 文件」的文章类型、且能一句话说清的约束：写入与类型共通特性匹配的既有 L1，或新建 L1 并更新路由引用；禁止在相关 L2 完整重写。
- 不得再假设「凡跨类型共享一律写入唯一《通用写作规范》」。
