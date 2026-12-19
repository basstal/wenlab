# 审阅证据命令契约

人工阅读 `audit-input.md` 后填写 `batch/work.md`。修订技能通过固定交接指针取得工作稿，冻结修订差异并交人工确认。
人工确认后由收尾技能留存手动修改、提交并对账。交接过程见[修订交接契约](revision-handoff.md)。

## 输出目录

`prepare` 在目标仓库创建 `.tmp/wenlab-docs-audit/output-<yyyyMMddTHHmmss>/`。文件名固定如下。

| 路径 | 写入方 | 内容 |
| --- | --- | --- |
| `audit-input.md` | 审阅技能 | 标题为「审阅报告汇总」的过程汇报。链接 `batch/work.md`，不重列问题全文 |
| `batch/original.md` | `capture` | 只含内容质量问题的原始快照。人工修改前的字节保持不变 |
| `batch/work.md` | `capture`，人工随后填写 | 只含内容质量问题的工作稿 |
| `batch/context.json` | `capture` | 复核时的 commit SHA、仓库根、范围、适用规范和模型来源。这不是交接指针 |
| `batch/trace.md` | `reconcile` | 无待填字段的留痕 |
| `batch/reconcile.json` | `reconcile` | 对账证据，含 commit SHA。验证失败或提交不合格时不创建 |
| `batch/cases/` | `reconcile` 与 `verify-case` | 案例草稿与回归结果 |

不生成 `report.md` 或 `review-summary.md`。对账不得改写 `audit-input.md` 和 `batch/original.md`。

## 交接指针

路径固定为被审仓库的 `.wenlab/review-pointer.json`。

```json
{ "output": ".tmp/wenlab-docs-audit/output-20261218T101500" }
```

- 唯一允许的字段是 `output`。
- 值是相对该 git 仓库根的路径，使用 `/`，不以 `/` 开头，不含 `..`。
- 缺少 `output`、值为绝对路径、空值、跳出仓库、目录不存在、目录不符合上述输出形式，或出现任何其他字段时，命令退出码为 1，不改写目标文档，也不写输出目录。
- 初始化保证 `.wenlab/.gitignore` 忽略 `review-pointer.json`。已有该忽略文件时补上这一行，不删除其他规则。

## 命令

| 命令 | 主要参数 | 行为 |
| --- | --- | --- |
| `prepare` | 无路径参数；目标仓库取被审文档所在 git 仓库 | 创建输出目录和 `batch/`，覆盖写入指针。把相对路径交给后续步骤。目标不是 git 仓库时拒绝，不创建目录，不用当前工作目录顶替 |
| `capture` | `--report <file>`, `--context <file>` | 读取指针，在 `batch/` 写入 `original.md`、`work.md` 和 `context.json`。两份 Markdown 只含内容质量问题。记录目标仓库当前的复核 SHA。相同问题稿可重用，问题稿不同时拒绝覆盖。目标不是 git 仓库时拒绝 |
| `validate` | 无；工作稿取指针下的 `batch/work.md` | 只读检查条目、占位和来源。不读文档差异，不写对账留存 |
| `reconcile` | 有必改项时另加 `--commit <sha>` | 读取固定指针。工作稿必须已验证通过，且同目录已有 `original.md`。有必改项时，`--commit` 必须是目标仓库中的单父提交，各必改项的目标文档出现在相对父提交的路径差异中；命令不负责创建该提交。无必改项时不得带 `--commit`，并确认这些目标文档相对 `context.json` 里的复核 SHA 没有新差异、工作区也没有这些文档的未提交修改。通过后只在 `batch/` 写入 `trace.md`、`reconcile.json` 和候选案例 |
| `validate-report` | 无 | 只读校验 `batch/` 里的对账留存是否绑定工作稿版本和 SHA，并确认 `audit-input.md` 与 `original.md` 仍是审阅技能写出的字节。失败时该轮不记为对账完成，已有 `reconcile.json` 保留，工作稿不打回 |
| `verify-case` | `--case <batch/cases/*.md>` | 用冻结计划和人工「回归结果」核对关闭条件。关闭所覆盖的提交必须等于同批 `reconcile.json` 的 SHA |

`--commit` 是对账技能形成提交之后传给命令的参数，不是指针字段。行号不参与上述判断。命令只提交调用方点名的检查；对账技能负责在验证通过后修改目标文档并执行 git 提交，且只把必改项指向的目标文档纳入该提交。

- **退出码 0**　该命令已完成。`validate` 通过只表示工作稿字段可进入对账。`reconcile` 通过只表示 `batch/` 里已经留下 SHA。
- **退出码 1**　指针不合约定、工作稿仍有待填项、提交不是单父提交、必改文档没有出现在差异中、无必改项时却带了 `--commit` 或目标文档已有新差异，或回归尚未满足关闭条件。不覆盖已有的 `reconcile.json`。
- **退出码 2**　输入或 git 读取失败，例如目标不是 git 仓库、输出目录无法创建、原稿缺失、SHA 无法解析或标识冲突。保留旧文件。不回落当前工作目录。
- 同一工作稿摘要和同一 SHA 重复执行时重用已有 `reconcile.json`。
- 命令面不提供 `accept` 和 `compose`，也不读取例外批准、责任人或期限。
- `wenlab-docs-finalize` 在 `reconcile` 成功之后调用 `validate-report`。
