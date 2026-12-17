# 审阅证据命令契约

人工阅读和编辑批次目录里的 Markdown。技能之间只用一份 JSON 指针交接。目标文档的前后正文由 commit SHA 向目标仓库的 git 回溯。

## 批次目录

工作稿路径的父目录是这一批次的全部产出位置。文件名固定如下。

| 文件 | 写入方 | 内容 |
| --- | --- | --- |
| `original.md` | `capture` | 人工编辑前的原始语义报告字节 |
| `work.md` | `capture`，人工随后填写 | 审阅工作稿 |
| `context.json` | `capture` | 复核时的 commit SHA、范围、适用规范和模型来源。这不是交接指针 |
| `trace.md` | `reconcile` | 无待填字段的留痕 |
| `reconcile.json` | `reconcile` | 对账证据，含 commit SHA。验证失败或提交不合格时不创建 |
| `report.md` | `compose` | 内容质量报告。仅格式质量时可以不生成 |
| `review-summary.md` | `compose` | 审阅综述 |
| `cases/` | `reconcile` 与 `verify-case` | 案例草稿与回归结果 |

## 交接指针

```json
{ "draft": "D:/abs/path/to/batch/work.md" }
```

- 唯一允许的字段是 `draft`。
- 值必须是已存在的 `work.md` 绝对路径。
- 缺少 `draft`、路径不存在、文件名不是 `work.md`，或出现任何其他字段时，命令退出码为 1，不改写目标文档，也不写批次目录。
- 指针文件可以位于批次目录之外。

## 命令

| 命令 | 主要参数 | 行为 |
| --- | --- | --- |
| `capture` | `--batch <dir>`, `--report <file>`, `--context <file>` | 在批次目录写入 `original.md`、`work.md` 和 `context.json`。记录目标仓库当前的复核 SHA。相同原稿可重用，原稿不同时拒绝覆盖。目标仓库不是 git 仓库时拒绝 |
| `validate` | `--draft <work.md>` | 只读检查这份工作稿的条目、占位和来源。不读文档差异，不写正式产物，也不写 `reconcile.json` |
| `reconcile` | `--pointer <file>`，有必改项时另加 `--commit <sha>` | 读取指针中的 `draft`。工作稿必须已验证通过，且同目录已有 `original.md`。有必改项时，`--commit` 必须是目标仓库中的单父提交，各必改项的目标文档出现在相对父提交的路径差异中；命令不负责创建该提交。无必改项时不得带 `--commit`，并确认这些目标文档相对 `context.json` 里的复核 SHA 没有新差异、工作区也没有这些文档的未提交修改。通过后只在批次目录写入 `trace.md`、`reconcile.json` 和候选案例 |
| `compose` | `--draft <work.md>` | 只读取同目录里已有的 `reconcile.json`。生成 `report.md` 与 `review-summary.md`。文件只写在批次目录 |
| `validate-report` | `--draft <work.md>` | 只读校验同目录的正式产物。失败时该轮不记为对账完成，已有 `reconcile.json` 保留，工作稿不打回 |
| `verify-case` | `--case <cases/*.md>` | 用冻结计划和人工「回归结果」核对关闭条件。关闭所覆盖的提交必须等于同批次 `reconcile.json` 的 SHA |

`--commit` 是对账技能形成提交之后传给命令的参数，不是指针字段。行号不参与上述判断。命令只提交调用方点名的检查；对账技能负责在验证通过后修改目标文档并执行 git 提交，且只把必改项指向的目标文档纳入该提交。

- **退出码 0**　该命令已完成。`validate` 通过只表示工作稿字段可进入对账。`reconcile` 通过只表示批次目录里已经留下 SHA。
- **退出码 1**　指针不合约定、工作稿仍有待填项、提交不是单父提交、必改文档没有出现在差异中、无必改项时却带了 `--commit` 或目标文档已有新差异，或回归尚未满足关闭条件。不覆盖已有的 `reconcile.json`。
- **退出码 2**　输入或 git 读取失败，例如批次目录无法创建、原稿缺失、SHA 无法解析或标识冲突。保留旧文件。
- 同一工作稿摘要和同一 SHA 重复执行时重用已有 `reconcile.json`。
- 命令面不提供 `accept`，也不读取例外批准、责任人或期限。
- 对账技能在 `reconcile` 成功之后调用 `compose` 和 `validate-report`。仅格式质量时，`compose` 只写综述，`validate-report` 只检查综述及其门禁产物引用。
