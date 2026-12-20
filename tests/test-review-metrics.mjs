import fs from "node:fs/promises";
import path from "node:path";
import {
  collectWorkMetrics,
  compareCitations,
  parseAuditCompleteness,
} from "../src/review/batch-metrics.mjs";
import { assert, assertEqual, repoRoot, run } from "./test-support.mjs";

const auditText = `# 审阅报告汇总

- 审阅范围与项目根目录均为 \`D:/repo\`。清单按 Git 规则及项目排除设置收集，共 3 篇 Markdown。
- 格式质量未通过。LocalGate 已检查全部输入，退出码为 1。
- 内容质量未完成。语义审阅清单中 \`docs/b.md\` 缺少判定前提。

## 执行记录

- 文档数量：3
- 门禁退出码：1
- 复核 SHA：\`abc123\`
- 模型来源：Grok 4.7

### 未完成审校

- \`docs/b.md\`：缺少判定前提。

### 已移出语义审阅

- \`GOAL.md\` 是目标清单。
`;

const workText = `C1. 括号补充说明
   - 位置：
     [docs/a.md:3](file:///D:/repo/docs/a.md#3)
   - 判定依据：
     docs/rules/l1/通用写作规范.md R12
     「禁止用括号插入补充文字。」
     docs/rules/l1/通用写作规范.md R12
     「禁止用括号插入补充文字。」
   - 判定证据：
     第 3 行使用了括号。
   - 修订建议：删除括号。
   - 人工复核：确认缺陷
   - 人工说明：

C2. 误报条目
   - 位置：
     [docs/a.md:8](file:///D:/repo/docs/a.md#8)
   - 判定依据：
     docs/规范候选条文审查要点.md R19
     「不得超过 60 条。」
     templates/template.md 无编号
     「判定证据写事实。」
   - 判定证据：
     计数已由工具完成。
   - 修订建议：不修订。
   - 人工复核：确认误报
   - 人工说明：

C3. 范围外条目
   - 位置：
     [docs/c.md:1](file:///D:/repo/docs/c.md#1)
   - 判定依据：
     docs/rules/l1/通用写作规范.md R1
     「保留语义完整性。」
   - 判定证据：
     该文件不在范围。
   - 修订建议：不修订。
   - 人工复核：范围外
   - 人工说明：
`;

const completeness = parseAuditCompleteness(auditText);
assertEqual(completeness.collectedDocuments, 3, "document count");
assertEqual(completeness.gateExitCode, 1, "gate exit code");
assertEqual(completeness.reviewCommit, "abc123", "review commit");
assertEqual(completeness.formatQuality, "格式质量未通过", "format quality");
assertEqual(completeness.contentQuality, "内容质量未完成", "content quality");
assertEqual(completeness.incompleteSemanticReview[0].document, "docs/b.md", "incomplete document");
assertEqual(completeness.excludedFromSemanticReview[0].document, "GOAL.md", "excluded document");
console.log("PASS: audit completeness fields are parsed from audit-input");

const work = collectWorkMetrics(workText);
assertEqual(work.itemCount, 3, "item count");
assertEqual(work.counts["确认缺陷"], 1, "confirmed defects");
assertEqual(work.counts["确认误报"], 1, "false positives");
assertEqual(work.counts["范围外"], 1, "out of scope");
assertEqual(work.judgedCount, 2, "judged count");
assertEqual(work.precisionAmongJudged, 0.5, "precision");
assertEqual(work.citations.length, 4, "duplicate citation in one item counts once");
assertEqual(work.citations[0].source, "docs/rules/l1/通用写作规范.md", "citations sort by file");
assertEqual(work.citations[0].rule, "R1", "citations then sort by rule number");
assertEqual(work.citations[1].rule, "R12", "R12 follows R1");
assertEqual(work.citations[2].source, "docs/规范候选条文审查要点.md", "next spec file");
assertEqual(work.citations[3].rule, "无编号", "unnumbered rule sorts last in its file");
console.log("PASS: review distribution and citation order");

assert(
  compareCitations({ source: "docs/a.md", rule: "R2" }, { source: "docs/a.md", rule: "R10" }) < 0,
  "R2 must sort before R10"
);
console.log("PASS: rule numbers sort numerically");

const previousBatch = path.join(repoRoot, ".wenlab/wenlab-docs-audit/output-20261220T011018");
try {
  await fs.access(path.join(previousBatch, "audit-input.md"));
  const cli = await run(process.execPath, [
    path.join(repoRoot, "src/review-metrics.mjs"),
    "-Batch",
    previousBatch,
    "-ProjectRoot",
    repoRoot,
  ]);
  assertEqual(cli.code, 0, `previous batch metrics exit code, stderr=${cli.stderr}`);
  const payload = JSON.parse(cli.stdout);
  assertEqual(payload.reviewDistribution.itemCount, 33, "previous batch item count");
  assertEqual(
    payload.reviewDistribution.counts["确认缺陷"],
    17,
    "previous batch confirmed defects"
  );
  assertEqual(
    payload.citations[0].source <= payload.citations.at(-1).source,
    true,
    "citation file order"
  );
  console.log("PASS: previous review batch metrics match the filled working draft");
} catch (error) {
  if (error && error.code === "ENOENT") {
    console.log("SKIP: previous review batch is not present");
  } else {
    throw error;
  }
}
