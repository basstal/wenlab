# AGENTS.md

本仓库保存中文写作规范，以及检查 Markdown 文档质量的只读审计工具。多数任务是撰写、修订或审阅文档；其余是维护 `tools/docs-audit/` 中的审计脚本。

## 仓库地图

- `docs/` — 写作规范与审计工具说明，也是 Gate 的默认检查范围
  - [`docs/通用写作规范.md`](docs/通用写作规范.md) — 修改或审阅任何文档前先读
  - [`docs/当前状态文档写作规范.md`](docs/当前状态文档写作规范.md) — 文档描述当前有效的事实、方案或约束时另外遵循
  - [`docs/agent写作备忘.md`](docs/agent写作备忘.md) — 按文章类型确定审阅重点
  - [`docs/AGENTS.md 编写规范.md`](<docs/AGENTS.md 编写规范.md>) — 修改本文件的依据
  - [`docs/Markdown 审计入口.md`](<docs/Markdown 审计入口.md>) — Gate 的参数、检查内容、退出码与报告结构
  - [`docs/Nexus 依赖与安装说明.md`](<docs/Nexus 依赖与安装说明.md>) — 工具固定版本、Nexus 来源与安装步骤
- `.wenlab/` — 各检查工具与审阅包的基础配置，审计任何项目时都从这里读取；同时也是 wenlab 仓库自身的项目级审计配置。其他项目的配置放在各自根目录的 `.wenlab/` 下
  - `.wenlab/dictionary.txt` — CSpell 词典，审计任何项目时都作为兜底词典加载
- `.agents/skills/` — Agent Skills；以目录联接注册到 Cursor（`~/.cursor/skills/`）、Codex（`~/.codex/skills/`）和 `D:\Documents\CodexDesktop-Custom\codex-custom-home\skills\` 的全局 skills，修改此处即全局生效
  - `.agents/skills/wenlab-docs-audit/SKILL.md` — 对目录或 Git 项目做格式、内容、编辑质量审计
- `tools/docs-audit/` — Markdown 审计工具：Gate 入口、编排脚本与测试
  - `tools/docs-audit/G1.ps1`、`G2.ps1`、`G3.ps1` — 三级 Gate 入口
  - `tools/docs-audit/DocsAudit.psm1` — 编排逻辑：查找工具、核对固定版本、运行检查、汇总结果
  - `tools/docs-audit/ReviewArtifacts.ps1` — 生成诊断报告与审阅包
  - `tools/docs-audit/Open-Comparison.ps1` — 打开 Beyond Compare 比对审阅包
- `.tmp/` — 临时文件、一次性脚本，以及 Gate 与测试的报告输出（`.tmp/docs-audit/`）

## 验证

修改文档后：

```powershell
# 修改 docs/ 下的文档后
pwsh -NoProfile -File ./tools/docs-audit/G1.ps1
# 提交前
pwsh -NoProfile -File ./tools/docs-audit/G2.ps1
# 默认范围只有 docs/；检查其他目录或单个文件时用 -Path
pwsh -NoProfile -File ./tools/docs-audit/G2.ps1 -Path AGENTS.md
pwsh -NoProfile -File ./tools/docs-audit/G2.ps1 -Path .
```

退出码 0 才算通过；1 表示文档质量问题，2 表示缺工具、版本不符或配置故障。Gate 通过不代表语义审校完成，仍需按写作规范通读；内容质量与编辑质量的审校可使用 `.agents/skills/wenlab-docs-audit/` skill。G3 会访问文档中的外部网址，只在发布前或用户要求时运行。

修改审计脚本后：

```powershell
# 模拟 CLI 响应，覆盖编排与故障分支
pwsh -NoProfile -File ./tools/docs-audit/tests/Test-DocsAudit.ps1
# 真实工具与本机回环 HTTP 服务
pwsh -NoProfile -File ./tools/docs-audit/tests/Test-RealTools.ps1
# 任意范围的审阅包、重复运行与过期预览拒绝
pwsh -NoProfile -File ./tools/docs-audit/tests/Test-ReviewArtifacts.ps1
# wenlab 兜底词典、项目词典缺失警告、-Dictionary 附加与缺失报错
pwsh -NoProfile -File ./tools/docs-audit/tests/Test-ProjectDictionary.ps1
# 项目级 .wenlab/docs-audit.json 的规则覆盖、链接排除与无效配置报错
pwsh -NoProfile -File ./tools/docs-audit/tests/Test-ProjectConfig.ps1
```

修改 `DocsAudit.psm1` 或 Gate 入口后运行全部五个测试；只修改 `ReviewArtifacts.ps1` 或 `Open-Comparison.ps1` 时，至少运行 `Test-ReviewArtifacts.ps1`；修改 `tools/docs-audit/` 下的 `.mjs` 脚本或 `.wenlab/` 下的工具配置时，至少运行 `Test-RealTools.ps1` 和 `Test-ReviewArtifacts.ps1`。

修复审计脚本的缺陷时，先在 `tests/` 中找到或补充能复现问题的场景并确认它失败；修复后重新运行同一测试，再运行上述回归测试。

## 规则

- 需要修改文档 frontmatter 中的“读者”“用途”“内容核心范围”“不涉及的范围”时，先只改 frontmatter 并说明变更，经用户确认后再修改正文；现有背景不足以确定这四项时，先询问用户，不凭空补写。
- Gate 返回退出码 2 并提示缺工具或版本不符时，报告工具名、所需版本和错误信息后停止；不要从 Nexus 以外的来源安装，也不要修改固定版本号来绕过（版本号写在 `package.json`、`DocsAudit.psm1`、`ReviewArtifacts.ps1` 和 `tests/Test-RealTools.ps1` 中）。安装步骤见 [`docs/Nexus 依赖与安装说明.md`](<docs/Nexus 依赖与安装说明.md>)。
- 一次性脚本与临时文件输出到 `.tmp/` 下，不要写到 `tools/docs-audit/` 或其他目录。

## 修改范围

- 修改审计脚本时，只改与当前任务直接相关的代码，不顺带重构、改名或引入新依赖；修订文档时，按 [`docs/通用写作规范.md`](docs/通用写作规范.md) 根据语义影响范围决定修改粒度，允许重写段落或章节，不为缩小 Diff 保留不合理的结构。
