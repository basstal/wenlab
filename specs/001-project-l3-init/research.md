# 研究与设计依据

## 配置格式迁移

**Decision**: 将 wenlab 自有配置和外部工具能等价读取的配置迁移到 YAML。
迁移后的配置只读取 YAML。工具接口要求其他格式，或 YAML 无法表达当前使用的工具原生配置时，保留相应格式。

| 现有文件或接口                                      | 迁移决定与本机核对结果                                                                                                                |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `.wenlab/docs-audit.json`                           | 改用 `docs-audit.yaml`。该配置由 wenlab 读取，沿用字段、默认值及校验。                                                                |
| `.wenlab/beyond-compare.json`                       | 改用 `beyond-compare.yaml`。由 wenlab 读取 `executable`，审阅包生成的 JSON 接口沿用原契约。                                           |
| `.wenlab/.prettierrc.json`                          | 改用 `.prettierrc.yaml`。Prettier 3.9.9 已用实际 YAML 验证，更新 npm 命令、审计与预览指纹入口。                                       |
| `.wenlab/cspell.json`                               | 改用 `cspell.yaml`。CSpell 10.3.6 已用实际 YAML 验证。运行时词典覆盖配置也用 YAML。                                                   |
| `knip.json`                                         | 改用 `knip.yaml`。Knip 6.4.1 可用 `--config knip.yaml` 解析并执行当前配置，默认发现列表没有 YAML。                                    |
| `.wenlab/.autocorrectrc` 和 Vale 样式               | 已采用 YAML，保留工具约定的文件名及位置。                                                                                             |
| `rumdl.toml`                                        | 保留。rumdl 0.3.0 的兼容 YAML 无法等价承载现用全局设置，包括 `enable`、`cache`、`flavor`。                                            |
| `.vale.ini`                                         | 保留。Vale 3.24.0 使用 INI 语法，实际 YAML 测试无法加载 Markdown 语法分组。                                                           |
| `lychee.toml`                                       | 保留。lychee 0.24.2 显式传入 YAML 时按 TOML 解析并报错。                                                                              |
| npm、ESLint、Spec Kit、词表与忽略文件               | 保留各自规定的格式。包含 `package.json`、`package-lock.json`、`eslint.config.mjs`、Spec Kit JSON、`dictionary.txt` 和各工具忽略文件。 |
| `summary.json`、`comparison.json`、工具间请求与报告 | 保留。它们是工具输出或进程间数据契约。                                                                                                |

**Rationale**: 以实际消费者和当前使用的配置项为依据，避免因更换格式导致工具悄悄采用默认值。
同时替换源码调用点、真实工具测试、格式化指纹和当前说明中的路径。

**Alternatives considered**: 将外部工具统一改为由 wenlab 生成原生格式，会增加转换层并重复维护工具语义。
读取两套项目配置会与已确认的 YAML 单格式约定冲突。

## YAML 解析与模板

**Decision**: 将当前锁文件中已解析到 Nexus npm-group 的 `yaml@2.9.1` 声明为直接运行时依赖。
配置使用单文档映射、明确字段校验和受限解析。通过文档解析错误、重复键、未知标签和别名用例验证失败反馈。

**Rationale**: 本机已验证该版本的文档解析接口和错误行为，可保持已锁定制品。
在读取阶段区分真正缺失和无法访问，避免将配置错误当作未配置。
初始化通过 `.wenlab/` 内带注释的源文件说明字段；本仓库活动配置与对外模板合一维护。

**Alternatives considered**: 手写解析器难以覆盖 YAML 类型和语法边界。
直接依赖其他包安装时碰巧带入的解析器会使运行环境依赖间接依赖布局。

## 项目定位、逐篇命中与 Skill 接入

**Decision**: 复用 Git 根定位和 Node.js 路径匹配。新增单文档查询入口，并在审阅上下文输出逐文件判定。
按完整的项目相对路径应用显式校验的 glob 子集。

**Rationale**: 现有审阅枚举要求目标已存在，且会应用审计排除规则。
写作需要在落盘前解析计划路径，也需要避免由格式审计配置左右项目 L3 的读取。
现有排除匹配会尝试路径段与祖先目录。L3 只需要路径匹配原语。
本机验证 `docs/**/*.md` 能覆盖直接子文件与更深文件，
并验证原生匹配函数对部分无效模式不会抛错，故需独立校验模式语法。

**Alternatives considered**: 将一个 L3 文件挂在整个范围上下文上无法表达未命中和嵌套仓库。
从 wenlab 安装位置加载 L3 会把工具仓库约定带入其他项目。

## 初始化源模板：使用本仓库 `.wenlab/`

**Decision**: `src/init.mjs` 从 wenlab 工具仓库根目录的 `.wenlab/` 读取固定产物清单
（`l3.yaml`、`docs-audit.yaml`、`dictionary.txt`），独占复制到目标仓库同名路径。
将现有 `templates/init/` 中的字段与用法注释写回本仓库 `.wenlab/` 对应文件后，删除 `templates/init/`。
复制前必须确认每个源文件在 `.wenlab/` 中以普通文件存在且可读；任一缺失或不可读时，
初始化失败，明确报告缺失路径，并要求先在本仓库 `.wenlab/` 对应位置提供模板。
后续若增加初始化产物，同样以 `.wenlab/<文件名>` 为唯一源，遵守同一缺失报错规则。
本仓库 `.wenlab/` 中未列入产物清单的其他工具配置（如 Prettier、Vale、rumdl）不随 init 复制。

直接运行 `init` 时以报告列出已创建、已保留和失败项。目标侧已有文件逐字节保留。

**Rationale**: 单一事实来源，避免「中性模板目录」与「本仓库真实配置」双轨漂移；
注释写回后，维护者只改 `.wenlab/` 即可同时更新本仓行为与对外模板。
源缺失硬失败防止 silent 空产物或回退到已删除的 `templates/init/`。

**Alternatives considered**:
- 继续使用 `templates/init/` 中性模板：与本次明确要求冲突，且已观察到注释与活动配置分裂。
- 复制整个 `.wenlab/` 目录树：会带入 Beyond Compare 可执行路径等本机专用配置，超出 init 产物清单。
- 源缺失时静默跳过该项：目标仓库会缺文件，Skill 与门禁行为不一致。

**取舍说明**: 目标仓库将获得与 wenlab 本仓库当前活动内容一致的审计排除、词典词条等。
这是刻意选择；若需更「空」的默认值，应先改本仓库 `.wenlab/` 中对应文件，再发布/运行 init。

## 仓库级其他模板

**Decision**: 内容质量问题条目格式继续放在 `templates/template.md`，不迁入 `.wenlab/`，也不参与 init。
`.agents/skills/*/templates/` 与 `.specify/templates/` 仍留在各自目录。

**Rationale**: 问题条目格式是 Skill 报告模板，不是目标仓库 `.wenlab/` 运行配置；
Skill / Spec Kit 模板有各自解析约定，强行并入 `.wenlab/` 会破坏相对路径与工具链。

**Alternatives considered**:
- 把 `templates/template.md` 也放进 `.wenlab/`：混淆「目标项目配置」与「工具报告格式」。
- 恢复 `src/templates/`：与「src 只保留源码」冲突。

## Skill 内执行 init 与文档边界

**Decision**: 所有会读取目标仓库 `.wenlab` 项目配置的文档 Skill（至少 write / audit / diagnose）
在发现所需初始化产物缺失时，直接调用同一 `src/init.mjs`（或等价入口），无需事先征得用户同意。
Skill 本职输出不必罗列 init 创建/保留项。init 失败（含源模板缺失）则停止依赖该配置的本职步骤，
报告原因与路径，禁止静默降级。
面向使用者的入口（至少 `README.md` 与 `docs/格式质量门禁说明.md`）禁止介绍手动运行 init；
`AGENTS.md`、验证指南与测试可保留命令位置与回归方式。

**Rationale**: 澄清会话已确认接入主路径落在日常 Skill 流程，避免 README 教人手动跑命令导致与 Skill 行为分叉。
复用同一 init 入口保证产物清单、保留语义与失败码一致。CLI 仍列出创建/保留项，便于验收夹具与 `test-init`。

**Alternatives considered**:
- 仅 write/audit 跑 init、diagnose 不跑：判定类 Skill 读 L3 时缺配置行为不一致。
- 缺配置时静默按未配置继续：掩盖接入失败，与 FR-009 冲突。
- 所有文档一律不出现 init 命令：会削弱 AGENTS/回归可操作性。
- Skill 内另写一套补齐逻辑：与 CLI 语义易漂移。
