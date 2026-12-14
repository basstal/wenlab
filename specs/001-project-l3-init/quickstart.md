# 端到端验证指南

本指南供实现后验收。初始化和 L3 查询入口的约定见 [配置与命令契约](contracts/project-config.md)。

## 准备验证环境

需要 Node.js 22.18 及以上、Git 和已就绪的 wenlab 依赖。
如果尚未安装依赖，从 wenlab 仓库根目录使用批准的 Nexus npm 源安装。

```powershell
npm ci --registry=https://nexus.home.arpa/repository/npm-group/ --ignore-scripts
node ./src/environment/check-dependencies.mjs
```

以下命令从 wenlab 仓库根目录开始。在其 `.tmp/` 中为本次验收创建独立夹具。

```powershell
$wenlabRepo = (Get-Location).Path
$fixtureBase = Join-Path $wenlabRepo ('.tmp/l3-validation-' + (New-Guid).ToString('N'))
$projectA = Join-Path $fixtureBase 'project-a'
$projectB = Join-Path $fixtureBase 'project-b'
foreach ($projectDir in @($projectA, $projectB)) {
  New-Item -ItemType Directory -Path (Join-Path $projectDir 'docs/posts') -Force | Out-Null
  git -C $projectDir init
}
```

## 验证 Skill 主导的首次接入

在尚未创建 `.wenlab/` 的 `project-a` 上，用会读取项目配置的文档 Skill
（write / audit / diagnose 各至少一次）处理一篇计划或已有文档。

- Skill 必须不经事先确认即执行 init，补齐 `.wenlab/l3.yaml`、`docs-audit.yaml`、`dictionary.txt`。
- 初始化成功后继续本职流程；本职输出不必罗列 init 创建/保留项。
- 新建产物内容须与 wenlab 仓库 `.wenlab/` 对应源文件逐字节一致（含注释与活动配置）。
- 在非 Git 目录或文件占用 `.wenlab` 路径的夹具上重复：Skill 须停止依赖该配置的步骤，
  并报告原因与路径。

对 `project-b` 可用直接命令核对 CLI 行为（验收/回归保留路径）：

```powershell
Push-Location (Join-Path $projectB 'docs/posts')
try {
  node (Join-Path $wenlabRepo 'src/init.mjs')
} finally {
  Pop-Location
}
```

直接运行应在工作树根写出产物，并在输出中列出创建项；重复运行应保留已有文件字节不变。

## 验证源模板缺失报错

临时将 wenlab 仓库某一 init 源（例如 `.wenlab/dictionary.txt`）移出或改名为备份，
再对空夹具运行 `src/init.mjs`：

- 退出码非零，输出标明初始化未完成。
- 输出须指出缺失的 `.wenlab/<文件名>`，并要求先在本仓库对应位置提供模板。
- 不得从 `templates/init/` 或其他路径静默回退。
- 测毕后立即恢复源文件。

## 验证 L3 文件匹配和仓库隔离

在两个项目各创建 `docs/writing-rules.md`，分别要求用不同术语。
按 [L3 配置示例](contracts/project-config.md#项目-l3-配置) 编辑两个项目的 `.wenlab/l3.yaml`，
将模式改为两个有重叠的路径模式，例如 `docs/posts/**/*.md` 和 `docs/posts/*.md`。
在每个项目保存 `docs/posts/example.md` 与 `docs/other.md`，用同一文本作为初始内容。

```powershell
$contextTool = Join-Path $wenlabRepo 'src/context/get-audit-context.mjs'
node $contextTool -Path (Join-Path $projectA 'docs')
node $contextTool -DocumentPath (Join-Path $projectB 'docs/posts/new/page.md')
```

- 批量结果中，`example.md` 只匹配一次且采用项目 A 的规范。`other.md` 为 `unmatched`。
- 计划写入但不存在的 `page.md` 匹配项目 B 的规范，即使调用工作目录在 wenlab 或项目 A。
- 用写作、内容审阅和缺陷诊断 Skill 分别处理命中与未命中的文档，检查实际术语选择、规范来源和命中状态。
- 依次用无效 YAML、越界规范路径和缺失文件重复测试。对受影响文档，应呈现 `error` 和具体原因。
  对缺失规范文件的测试，未命中文档仍为 `unmatched`。

## 验证初始化与格式切换

另建一个 Git 夹具，预置 `.wenlab/docs-audit.json` 和一份自定义 `dictionary.txt`。
旧 JSON 先使用一个会排除测试目录的有效配置，再写成无效文本重试。
运行本地门禁，在报告中核对旧 JSON 不影响文件清单或配置解析。

从夹具根目录执行两次初始化，每次通过 `Get-FileHash` 比较已有文件内容。
第一次创建缺失的 YAML，原有 JSON 和词典的哈希不变。第二次应报告保留项，文件哈希均不变。
将同一排除设置手动填入 YAML，检查只有此时才出现预期的范围变化。
同时验证没有 Git 工作树和文件占用 `.wenlab` 目录位置时的退出状态及提示。

## 核对模板源布局

- wenlab 仓库 `.wenlab/` 存在带注释的 `l3.yaml`、`docs-audit.yaml`、`dictionary.txt`。
- 不存在 `templates/init/`，也不存在 `src/templates/`。
- `templates/template.md` 仍存在（问题条目格式，非 init 源）。
- `src/init.mjs` 从 `.wenlab/` 复制产物；改源文件后重新跑 `node ./tests/test-init.mjs`。
- `wenlab-docs-audit` / `wenlab-docs-diagnose` 对问题条目格式的引用指向 `templates/template.md`。

## 核对面向使用者的文档边界

- `README.md` 与 `docs/格式质量门禁说明.md` 不得介绍如何手动运行 `init`。
- 首次接入说明应指向文档 Skill 流程（缺产物时由 Skill 执行初始化）。
- `AGENTS.md` 与本验证指南可以保留 `src/init.mjs` 位置、`.wenlab/` 模板源与回归命令。

## 运行仓库回归

在 wenlab 仓库根目录运行以下命令，并核对审阅包仍能使用新的 Beyond Compare 配置与格式化指纹。

```powershell
node ./tests/test-project-config.mjs
node ./tests/test-real-tools.mjs
node ./tests/test-review-artifacts.mjs
npm test
npm run check
node ./src/local-gate.mjs
```

完成后再核对 [功能规格](spec.md#success-criteria-mandatory) 中的四项成功标准，
包括首次接入时间、重复运行的文件变化数量、错误诊断，以及使用者入口未再介绍手动 init。
