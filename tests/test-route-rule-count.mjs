import fs from "node:fs/promises";
import path from "node:path";
import {
  ROUTE_RULE_COUNT_THRESHOLD,
  countNumberedRules,
  countRouteRuleTotals,
} from "../src/context/count-route-rules.mjs";
import {
  assert,
  assertEqual,
  cleanupTempProject,
  createTempProject,
  repoRoot,
  run,
  writeFile,
} from "./test-support.mjs";

assertEqual(ROUTE_RULE_COUNT_THRESHOLD, 60, "The fixed review threshold must stay 60");

assertEqual(
  countNumberedRules(
    [
      "# 核心规范",
      "- `R1` **必须**：第一条。",
      "- `R2` **禁止**：第二条。",
      "| 编号 | 规则 |",
      "| ---- | ---- |",
      "| `R3` | 表格条文 |",
      "```text",
      "- `R9` **必须**：代码块中的编号不计。",
      "```",
      "- `R1` **必须**：重复编号只计一次。",
      "正文提到 `R8` 但不作为条文编号。",
    ].join("\n")
  ),
  3,
  "Numbered list and table rules must be counted once each"
);
console.log("PASS: numbered rules are counted from list items and table rows");

const { project, id } = await createTempProject("wenlab-route-rule-count");
const docs = path.join(project, "docs");
const rules = path.join(docs, "rules");

async function writeWenlabFixture({ skillCount, readmeCount }) {
  await fs.mkdir(path.join(rules, "l1"), { recursive: true });
  await fs.mkdir(path.join(rules, "l2"), { recursive: true });
  const skillRules = Array.from(
    { length: skillCount },
    (_, index) => `- \`R${index + 1}\` **必须**：Skill 条文 ${index + 1}。`
  ).join("\n");
  const readmeRules = Array.from(
    { length: readmeCount },
    (_, index) => `- \`R${index + 1}\` **必须**：README 条文 ${index + 1}。`
  ).join("\n");
  await writeFile(path.join(rules, "l1", "通用写作规范.md"), "- `R1` **必须**：通用一条。\n");
  await writeFile(path.join(rules, "l2", "SKILLmd写作规范.md"), `${skillRules}\n`);
  await writeFile(path.join(rules, "l2", "READMEmd写作规范.md"), `${readmeRules}\n`);
  await writeFile(
    path.join(docs, "文章类型路由.csv"),
    [
      "文档类型,L1_1,L2",
      "SKILL.md、Agent Skill,docs/rules/l1/通用写作规范.md,docs/rules/l2/SKILLmd写作规范.md",
      "README.md,docs/rules/l1/通用写作规范.md,docs/rules/l2/READMEmd写作规范.md",
      "todolist、用户故事、目标清单、需求或问题记录文档,,",
      "",
    ].join("\n")
  );
}

try {
  await writeWenlabFixture({ skillCount: 2, readmeCount: 1 });
  const under = await countRouteRuleTotals({ wenlabRoot: project, threshold: 60 });
  assertEqual(under.Exceeded, false, "Totals within the threshold must not be marked exceeded");
  const skill = under.Types.find((entry) => entry.ArticleType === "SKILL.md、Agent Skill");
  const empty = under.Types.find(
    (entry) => entry.ArticleType === "todolist、用户故事、目标清单、需求或问题记录文档"
  );
  assertEqual(skill.Total, 3, "A type total must sum numbered rules across routed files");
  assertEqual(empty.Total, 0, "A type with no routed specifications must total 0");
  console.log("PASS: type totals sum numbered rules from routing CSV result files");

  await writeWenlabFixture({ skillCount: 60, readmeCount: 1 });
  const over = await countRouteRuleTotals({ wenlabRoot: project, threshold: 60 });
  assertEqual(over.Exceeded, true, "A type total above the threshold must be marked exceeded");
  assertEqual(over.ExceededTypes.length, 1, "Only the overflowing type must be listed");
  assertEqual(
    over.ExceededTypes[0].ArticleType,
    "SKILL.md、Agent Skill",
    "The overflowing article type must be named"
  );
  assertEqual(
    over.ExceededTypes[0].Total,
    61,
    "The overflowing type total must include every routed file"
  );
  console.log("PASS: any article type whose total exceeds the threshold is reported");

  const cliUnder = await run(process.execPath, [
    path.join(repoRoot, "src", "context", "count-route-rules.mjs"),
    "-WenlabRoot",
    project,
    "-Threshold",
    "61",
  ]);
  assertEqual(
    cliUnder.code,
    0,
    `CLI must succeed when totals are within threshold: ${cliUnder.stderr}`
  );

  const cliOver = await run(process.execPath, [
    path.join(repoRoot, "src", "context", "count-route-rules.mjs"),
    "-WenlabRoot",
    project,
  ]);
  assertEqual(cliOver.code, 1, "CLI must exit 1 when any type total exceeds the threshold");
  assert(
    cliOver.stderr.includes("SKILL.md、Agent Skill"),
    "CLI overflow report must name the overflowing article type"
  );
  const cliJson = JSON.parse(cliOver.stdout);
  assertEqual(cliJson.Exceeded, true, "CLI JSON must mark the overflow");
  console.log("PASS: the count CLI exits non-zero and reports overflowing article types");

  await fs.rm(path.join(rules, "l2", "SKILLmd写作规范.md"));
  const missing = await run(process.execPath, [
    path.join(repoRoot, "src", "context", "count-route-rules.mjs"),
    "-WenlabRoot",
    project,
  ]);
  assertEqual(missing.code, 2, "A missing routed specification must fail closed");
  console.log("PASS: a missing routing CSV result file fails closed");
} finally {
  await cleanupTempProject(project, "wenlab-route-rule-count", id);
}

const real = await countRouteRuleTotals({ wenlabRoot: repoRoot });
assert(real.Types.length > 0, "The real routing CSV must produce type totals");
assertEqual(
  real.Exceeded,
  real.Types.some((entry) => entry.Total > ROUTE_RULE_COUNT_THRESHOLD),
  "Exceeded must match whether any real type total is above the threshold"
);
console.log("PASS: the real routing CSV can be counted against the fixed threshold");
console.log("Route rule count tests PASS.");
