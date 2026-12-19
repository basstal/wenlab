# 内容质量报告：AGENTS.md

> 审阅范围：AGENTS.md（提交 21e4adc）。审阅完成，存在已确认问题。模型来源可核验。

## 问题清单

C1. 验证章节包含过多低频、按子系统分支的测试步骤。
   - 位置：
     [AGENTS.md:84-140](file:///D:/Documents/GitRepositories/wenlab/AGENTS.md)
   - 判定依据：
     docs/rules/l2/AGENTSmd写作规范.md R9
     「应当：只把项目最底层、最高频的约束写进 `AGENTS.md`。不要写那些低频或步骤较多的流程。」
   - 判定证据：
     第 84–140 行按子系统分支列出审计配置、初始化、词典、依赖、审阅包等专用触发条件与测试步骤。
   - 修订建议：把这些子系统级测试映射集中到专项验证指南，在 `AGENTS.md` 保留高频验证入口并链接至该指南。
   - 审阅条目标识：ACCEPT-RUN-01/C1
   - 模型来源：runtime-model-a（运行记录 run-verify-01）
   - 人工复核：确认缺陷
   - 人工说明：
