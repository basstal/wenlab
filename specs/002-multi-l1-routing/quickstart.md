# 端到端验证指南

实现后按本指南验收。契约见 [多 L1 上下文与路由契约](contracts/multi-l1-context.md)，模型见 [数据模型](data-model.md)。

## 准备

需要 Node.js 22.18+、Git，以及已安装的 wenlab 依赖。在仓库根目录：

```powershell
node ./src/environment/check-dependencies.mjs
node ./tests/test-project-config.mjs
```

项目配置测试须覆盖：多 L1 顺序、剪藏不含当前有效、L1 为「无」、非法 L1 单元格失败、带 `-ArticleType` 的解析。

## 核对路由与规范正文

1. 打开 `docs/文章类型路由.md`：README / AGENTS / SKILL / 规范·标准 的 L1 列为两行链接（先通用、后当前有效）；剪藏等仍只有通用或「无」。
2. 确认存在 `docs/rules/l1/当前有效文档写作规范.md`，且含 FR-015 约束面。
3. 在 README / AGENTS / SKILL / 当前状态 四篇 L2 中确认：无 FR-015 同义完整重写；类型增量仍在。

对改动过的规范与路由跑格式门禁：

```powershell
node ./src/local-gate.mjs -Path docs/文章类型路由.md
node ./src/local-gate.mjs -Path docs/rules/l1/当前有效文档写作规范.md
node ./src/local-gate.mjs -Path docs/rules/l2/READMEmd写作规范.md
node ./src/local-gate.mjs -Path docs/rules/l2/AGENTSmd写作规范.md
node ./src/local-gate.mjs -Path docs/rules/l2/SKILLmd写作规范.md
node ./src/local-gate.mjs -Path docs/rules/l2/当前状态文档写作规范.md
node ./src/local-gate.mjs -Path AGENTS.md
```

## 核对上下文多 L1

在仓库根目录（将类型名换成实现所支持的匹配串，须与契约测试一致）：

```powershell
node ./src/context/get-audit-context.mjs -DocumentPath .\README.md -ArticleType "README.md"
node ./src/context/get-audit-context.mjs -DocumentPath .\docs\rules\l2\剪藏写作规范.md -ArticleType "剪藏"
```

期望：

- README 类：`Specifications.L1` 为数组，长度 2，顺序为通用 → 当前有效；`L2` 指向 README 规范。
- 剪藏类：`L1` 仅含通用（或不含当前有效）；不得出现当前有效路径。
- 不传 `-ArticleType`：`L1` 为 `[]`，不得再冒充单篇通用。
- 故意破坏某行 L1 单元格写法后解析：非零退出，且不回退成功。

## 核对 Skill 行为（抽样）

用 `wenlab-docs-write` 或 `wenlab-docs-audit` 对一篇 README 与一篇剪藏意图文档走规范加载说明：

- 输出中可核对应加载的 L1 列表与路由一致。
- 剪藏路径不得被「去元叙述 / 事实源不重复」类当前有效约束误判（SC-005）。

## 成功标准对照

| 标准   | 本指南对应步骤           |
| ------ | ------------------------ |
| SC-001 | 上下文多 L1 核对         |
| SC-002 | 路由与规范正文核对       |
| SC-003 | 实现阶段提供 5 条归属样例（见 spec Assumptions） |
| SC-004 | 冲突样例可在实现后用临时冲突条文手工演练 |
| SC-005 | Skill 抽样 + 剪藏不引用当前有效 |
