# wenlab

wenlab 是一套中文文档写作规范，以及配套的格式质量和内容质量检查工具。

- **按类型写作**：作者和 Agent 按文档类型起草和修订文档。
- **审阅文档质量**：检查格式质量和内容质量。

## 文档入口

写作时先看 [文章类型路由](docs/文章类型路由.md)，再按路由阅读 [docs/rules/](docs/rules/) 中的规范正文。
格式质量门禁的配置、规则和参数见 [格式质量门禁说明](docs/格式质量门禁说明.md)。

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

## 可调配置

在被检查项目的 `.wenlab/` 下放置：

- `dictionary.txt`：项目词典
- `docs-audit.yaml`：检查规则与排除范围
- `l3.yaml`：项目自己的写作约束指针

首次接入时，在 Agent 宿主中选择 [wenlab-docs-write Skill](.agents/skills/wenlab-docs-write/SKILL.md)、
[wenlab-docs-audit Skill](.agents/skills/wenlab-docs-audit/SKILL.md) 或
[wenlab-docs-diagnose Skill](.agents/skills/wenlab-docs-diagnose/SKILL.md) 处理文档任务，
这些 Skill 都会读取 `.wenlab` 配置，在缺少上述文件时直接执行初始化，无需使用者事先确认。

各检查工具的基础配置放在本仓库 [.wenlab/](.wenlab/)。
完整配置项与参数见 [格式质量门禁说明](docs/格式质量门禁说明.md)；项目自己的写作约束指针见 [.wenlab/l3.yaml](.wenlab/l3.yaml)。

## 许可证

本项目原创代码和文档采用 [LICENSE](LICENSE) 中的 MIT 协议。
第三方工具与材料保留各自的许可证，见 [THIRD-PARTY-NOTICES](THIRD-PARTY-NOTICES)。
