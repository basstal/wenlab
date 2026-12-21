# wenlab

wenlab 先判断文档属于哪一类，再按这一类选用中文写作规范，并分别检查格式质量和内容质量。

## 项目特点

- 🧭 **按类型取规范**：文档类别由判定规则确定，适用规范由工具列出。
- 📏 **格式检查不改稿**：格式检查只报告问题，不改写被检查的文档。
- ✋ **改稿等人确认**：内容审阅只列出问题。wenlab 改完文件后，把差异交给人核对，经人确认后才提交。
- 🧩 **Git 仓库可加自有规范**：被检查的 Git 仓库可以自定义只适用于本仓库的写作规范。
- 🔎 **缺口不写成标准**：缺陷能对上现有规范时，wenlab 给出依据；对不上时，wenlab 提出规范建议，不把这次说法写成现行标准。
- 📚 **多篇分开审再汇总**：wenlab 可以按篇分开审阅多篇文档，再把各篇结果汇总成同一批。
- 📊 **一批审阅可回算**：同一批审阅可以统计完成度、人工复核分布和被引用的规范要求，并标明测不到的部分。


## 最小试用

### 运行环境准备

先准备好完整的 wenlab 仓库，再按 [面向公网的依赖安装说明](docs/面向公网的依赖安装说明.md) 把运行环境核对一遍。

### 新建文档

想写一篇新文档时，在 Agent 里选择 [wenlab-docs-write Skill](.agents/skills/wenlab-docs-write/SKILL.md)，
告诉它你要写什么、给谁看、用来干什么、存到哪里。然后按它接下来的提示做就行。

### 审阅文档

想检查已有文档时，先在 Agent 里打开那个项目，再选择
[wenlab-docs-audit Skill](.agents/skills/wenlab-docs-audit/SKILL.md)，告诉它要看哪些文档。
没指定范围时，它会看整个项目。然后按它接下来的提示做就行。审阅时它只读文档，不会改这些文档。

## 文档入口

从检查文档、改稿到确认提交的步骤见 [审阅流程](docs/view/审阅流程.html)。
文章类型的判定方法见 [文章类型判定](docs/文章类型判定.md)。
格式质量门禁的配置、规则和参数见 [格式质量门禁说明](docs/格式质量门禁说明.md)。

## 规范出处

[中文技术文档表达写作规范](docs/rules/l1/中文技术文档表达写作规范.md)
整理自阮一峰《[中文技术文档的写作规范](https://github.com/ruanyf/document-style-guide)》。

[去模板化表达写作规范](docs/rules/l1/去模板化表达写作规范.md)
改编自 [op7418/Humanizer-zh](https://github.com/op7418/Humanizer-zh) 中适用于技术文档的检查项。

[SKILLmd 写作规范](docs/rules/l2/SKILLmd写作规范.md) 参考下列来源：

- [Agent Skills Overview](https://agentskills.io/home)
- [Agent Skills Specification](https://agentskills.io/specification)
- [Cursor Agent skills](https://cursor.com/docs/context/skills)
- [Claude Code Skills](https://code.claude.com/docs/en/skills)

## 许可证

本项目原创代码和文档采用 [LICENSE](LICENSE) 中的 MIT 协议。
第三方工具与材料保留各自的许可证，见 [THIRD-PARTY-NOTICES](THIRD-PARTY-NOTICES)。
