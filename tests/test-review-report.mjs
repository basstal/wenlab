// Task T007（specs/003-retain-case-evidence）：正式报告契约测试。
//
// 本文件为「正式审阅产物」契约（contracts/review-markdown.md、FR-032、FR-033、SC-013、SC-014）
// 的确定性测试，供 compose / validate-report 实现（T015、T016）遵循。
//
// 依赖实现（T015、T016 尚未实现，本文件当前处于 TDD 红灯状态）：
//   - src/review/evidence-compose.mjs  导出  compose({ root, contextFile, manifestFile })
//   - src/review/evidence-report-validation.mjs 导出 validateReport({ root, manifestFile })
//
// 退出码沿用 contracts/review-evidence-cli.md 语义：
//   0  = 该命令已完成相应检查
//   1  = 待补字段、实质处置缺口、未达成验收条件或候选版本已经变化
//   2  = 输入、配置、快照或执行错误（含标识/编号冲突致无法解析）
//
// 以下为单向契约（实现方必须匹配，否则视为违约）：
//
// ## compose 输入（manifest JSON，根对象）
//   runId: string                                 审阅轮次
//   mode:  "content" | "format-only"              仅格式质量时只生成综述
//   scope: [{ document, version }]                声明应审范围
//   results: [{
//     segmentId: string,                          内部来源标识（分篇）
//     document: string,                           必须已声明于 scope
//     status: "reviewed",
//     items: [{
//       itemId: string,                           稳定 ID（见 data-model：runId+itemId）
//       localNumber: string,                      显示编号（可重编号）
//       title: string,
//       document: string, location: string,      位置
//       basis: string, evidence: string,         判定依据、判定证据
//       suggestion: string,                       修订建议
//       modelSource: string,                      模型来源
//       manualReview: string,                     确认缺陷｜确认误报｜证据不足｜范围外
//       manualNote: string                        人工说明（保留原项可空）
//     }]
//   }]
//   formatGateProducts: [{ id, kind, path, version }]  仅格式质量综述引用的同轮门禁产物
//   artifacts: {}                                  compose 写回：{ report, summary, mapping }
//                                                   每项 { path, digest }（sha256 十六进制）
// ## compose 输出
//   写入 <root>/<runId>/report.md、review-summary.md、mapping.json（format-only 无 report.md），
//   并把实际文件摘要写回 manifest（校验后改写由此可检出）。返回
//   { code, reportPath, summaryPath, mappingPath, diagnostics }（format-only 时 reportPath 为 null）。
//   输入冲突（同片段重复编号、覆盖冲突、未声明文档）返回 code 2 且不下发候选产物。
// ## validate-report
//   只读校验 manifest.artifacts 指向的实际文件：章节、逐项字段、编号、覆盖、占位、
//   同轮正式引用与编排链接，并核对记录摘要与当前文件摘要。返回
//   { code, diagnostics }，diagnostics 为字符串数组，每条必须可定位到文件
//   （并在适用时给出条目、字段或产物）。
//
// 编号规则：正式报告统一连续编号 C1..Cn（跨片段局部编号碰撞由 compose 统一）；
// 同片段内重复 localNumber 为输入冲突。覆盖规则：scope 中无对应 result 的文档在
// 报告中标记「未完成」；scope 中已有 result 的文档标记「已审」。空结果
// （已审但零确认问题）必须记为「已审」且结论为「通过」，与「未完成」严格区分。
//
// 占位与链接规则：正式产物的必填人工字段不得残留 /*…*/；原文证据或引述中的普通
// /*…*/ 原样保留且不作为待填字段。综述只引用本轮正式产物；对 round 输出目录
// （<root>/<runId>/）内或 artifacts/gate 产物中声明的链接核验目标存在性。
// 正式产物不得包含编排说明与父子 Agent 报告链接（关键词见 ORCHESTRATION_MARKERS）。
//
// 运行：node ./tests/test-review-report.mjs（compose/validate-report 未实现时应以非零
// 退出码失败，由实现任务 T015/T016 转绿）。

import fs from "node:fs/promises";
import path from "node:path";

import { compose } from "../src/review/evidence-compose.mjs";
import { validateReport } from "../src/review/evidence-report-validation.mjs";
import {
  assert,
  assertEqual,
  cleanupTempProject,
  createTempProject,
  writeFile,
} from "./test-support.mjs";

const REPORT_HEADING = "# 内容质量报告";
const SUMMARY_HEADING = "# 审阅综述";
const ORCHESTRATION_MARKERS = ["父子 Agent 报告", "子 Agent 报告", "父报告", "编排说明"];

async function exists(target) {
  return fs.stat(target).then(
    () => true,
    () => false
  );
}

function fileUrl(target) {
  return `file:///${target.replaceAll("\\", "/")}`;
}

// 输入侧问题项（作为 result.items 的契约形状）。
function itemOf(localNumber, overrides = {}) {
  return {
    itemId: `seg-item-${localNumber}`,
    localNumber,
    title: `问题 ${localNumber} 标题`,
    document: "AGENTS.md",
    location: "84-140",
    basis: "AGENTSmd写作规范.md 高频约束条文",
    evidence: "原文证据：按子系统分支列出专用触发条件与测试步骤。",
    suggestion: "集中到专项验证指南并保留高频验证入口。",
    modelSource: "model-x（已核验）",
    manualReview: "确认缺陷",
    manualNote: "",
    ...overrides,
  };
}

function resultOf(segmentId, document, items) {
  return { segmentId, document, status: "reviewed", items };
}

// 输出侧候选条目（validate-report 读取的正式报告项格式契约）。
function defaultItem(number, overrides = {}) {
  return {
    number,
    title: `问题 ${number} 标题`,
    document: "AGENTS.md",
    location: "84-140",
    basis: "AGENTSmd写作规范.md 高频约束条文",
    evidence: "原文证据：按子系统分支列出专用触发条件与测试步骤。",
    suggestion: "集中到专项验证指南并保留高频验证入口。",
    itemId: `AUDIT-DEMO-01/${number.replace(/\D/g, "")}`,
    modelSource: "model-x（已核验）",
    manualReview: "确认缺陷",
    manualNote: "",
    ...overrides,
  };
}

function itemMarkdown(entry) {
  const lines = [
    `${entry.number}. ${entry.title}`,
    "   - 位置：",
    `     [${entry.document}:${entry.location}](file:///D:/Documents/GitRepositories/wenlab/${entry.document})`,
    "   - 判定依据：",
    `     ${entry.basis}`,
    "   - 判定证据：",
    `     ${entry.evidence}`,
    `   - 修订建议：${entry.suggestion}`,
    `   - 审阅条目标识：${entry.itemId}`,
    `   - 模型来源：${entry.modelSource}`,
    `   - 人工复核：${entry.manualReview}`,
  ];
  if (entry.manualNote !== "") {
    lines.push(`   - 人工说明：${entry.manualNote}`);
  }
  return `${lines.join("\n")}\n`;
}

function reportMarkdown({ runId, coverage, items, conclusion }) {
  return [
    REPORT_HEADING,
    "",
    `审阅轮次：${runId}`,
    "",
    "## 审阅范围",
    ...coverage.map((line) => `- ${line}`),
    "",
    "## 问题",
    ...items.map(itemMarkdown),
    "## 结论",
    `- ${conclusion}`,
    "",
  ].join("\n");
}

function summaryMarkdown({ runId, coverageStatus, links, conclusion, extra }) {
  const lines = [
    SUMMARY_HEADING,
    "",
    `审阅轮次：${runId}`,
    "",
    "## 审阅范围与执行状态",
    ...coverageStatus.map((line) => `- ${line}`),
    "",
    "## 覆盖与链接",
    ...links.map((link) => `- ${link.label}：[${link.label}](${fileUrl(link.path)})`),
    "",
    "## 结论",
    `- ${conclusion}`,
    ...(extra ? extra : []),
  ];
  return `${lines.join("\n")}\n`;
}

async function writeContext(root, name, runId) {
  const contextPath = path.join(root, name);
  await writeFile(
    contextPath,
    JSON.stringify(
      {
        project: "wenlab",
        runId,
        auditDate: "2026-12-16",
        reviewedVersion: "43ab04f",
        models: { dispatch: "gpt-6-luna", runtime: "model-x（已核验）" },
      },
      null,
      2
    )
  );
  return contextPath;
}

async function writeManifest(root, runId, manifest) {
  const manifestPath = path.join(root, `manifest-${runId}.json`);
  await writeFile(
    manifestPath,
    JSON.stringify(
      {
        runId,
        mode: "content",
        scope: [],
        results: [],
        formatGateProducts: [],
        artifacts: {},
        ...manifest,
      },
      null,
      2
    )
  );
  return manifestPath;
}

// 手工构造一份内容上合法（会被 validate-report 放行）的候选报告 + 综述，
// 作为负面场景的基线：改一处、验一处，保证其余检查都通过。
async function writeCraftedPair(root, runId, options = {}) {
  const {
    document = "AGENTS.md",
    version = "43ab04f",
    items = [defaultItem("C1")],
    coverageExtra = [],
    summaryExtra = [],
  } = options;
  const dir = path.join(root, "candidates", runId);
  const reportPath = path.join(dir, "report.md");
  const summaryPath = path.join(dir, "review-summary.md");
  const itemCount = items.length;
  await writeFile(
    reportPath,
    reportMarkdown({
      runId,
      coverage: [`${document} ${version}：已审`, ...coverageExtra],
      items,
      conclusion:
        itemCount > 0
          ? `未通过：存在 ${itemCount} 项确认问题，编号：${items.map((item) => item.number).join("、")}`
          : "通过：未发现确认问题",
    })
  );
  await writeFile(
    summaryPath,
    summaryMarkdown({
      runId,
      coverageStatus: [`${document} ${version}：已审`],
      links: [{ label: "内容质量报告", path: reportPath }],
      conclusion:
        itemCount > 0 ? "未通过（存在确认问题），详见内容质量报告。" : "通过：未发现确认问题。",
      extra: summaryExtra,
    })
  );
  return { reportPath, summaryPath };
}

async function validateCraftedBaseline(root, runId, document = "AGENTS.md") {
  const manifestPath = await writeManifest(root, runId, {
    mode: "content",
    scope: [{ document, version: "43ab04f" }],
    results: [resultOf("seg-a", document, [itemOf("C1")])],
    artifacts: await readCraftedArtifacts(root, runId),
  });
  const validated = await validateReport({ root, manifestFile: manifestPath });
  assertEqual(validated.code, 0, `基线候选应通过校验：${validated.diagnostics.join("\n")}`);
  return manifestPath;
}

async function readCraftedArtifacts(root, runId) {
  const dir = path.join(root, "candidates", runId);
  return {
    report: { path: path.join(dir, "report.md") },
    summary: { path: path.join(dir, "review-summary.md") },
  };
}

function readNumbers(reportText) {
  return [...reportText.matchAll(/^C(\d+)\. /gm)].map((match) => Number(match[1]));
}

function diagnosticsOf(validated) {
  return validated.diagnostics.join("\n");
}

const { project, id } = await createTempProject("wenlab-review-report");

try {
  // 场景 1：单份已对账结果 → 生成内容质量报告 + 综述，后置校验通过。
  {
    const runId = "r-single";
    const contextPath = await writeContext(project, `context-${runId}.json`, runId);
    const manifestPath = await writeManifest(project, runId, {
      mode: "content",
      scope: [{ document: "AGENTS.md", version: "43ab04f" }],
      results: [resultOf("seg-a", "AGENTS.md", [itemOf("C1")])],
    });
    const composed = await compose({
      root: project,
      contextFile: contextPath,
      manifestFile: manifestPath,
    });
    assertEqual(composed.code, 0, `compose 单份应成功：${composed.diagnostics}`);
    assert(composed.reportPath && (await exists(composed.reportPath)), "单份应生成内容质量报告");
    assert(composed.summaryPath && (await exists(composed.summaryPath)), "单份应生成审阅综述");
    assert(composed.mappingPath && (await exists(composed.mappingPath)), "单份应生成来源映射");

    const reportText = await fs.readFile(composed.reportPath, "utf8");
    assert(reportText.startsWith(REPORT_HEADING), "内容质量报告应以约定标题开始");
    assert(!/－|\bP[01]\b/.test(reportText), "定稿报告应省略历史严重度");
    assert(!reportText.includes("/*"), "定稿报告不应残留必填占位");
    assertEqual(readNumbers(reportText).join(","), "1", "单份报告应只有一条连续编号问题");
    assert(reportText.includes("：已审"), "单份报告应记录已审覆盖");
    assert(!reportText.includes("未完成"), "单份覆盖完整时报告不应标记未完成");
    for (const marker of ORCHESTRATION_MARKERS) {
      assert(!reportText.includes(marker), `单份报告不应包含编排引用：${marker}`);
    }

    const summaryText = await fs.readFile(composed.summaryPath, "utf8");
    assert(summaryText.startsWith(SUMMARY_HEADING), "审阅综述应以约定标题开始");

    const validated = await validateReport({ root: project, manifestFile: manifestPath });
    assertEqual(validated.code, 0, `单份后置校验应通过：${diagnosticsOf(validated)}`);
    console.log("PASS: 单份已对账结果生成正式报告并通过后置校验");
  }

  // 场景 2：多份已对账结果 → 统一连续编号并保留来源映射。
  {
    const runId = "r-multi";
    const contextPath = await writeContext(project, `context-${runId}.json`, runId);
    const manifestPath = await writeManifest(project, runId, {
      mode: "content",
      scope: [
        { document: "AGENTS.md", version: "43ab04f" },
        { document: "docs/文章类型路由.md", version: "main" },
      ],
      results: [
        resultOf("seg-a", "AGENTS.md", [itemOf("C1"), itemOf("C2")]),
        resultOf("seg-b", "docs/文章类型路由.md", [itemOf("C1")]),
      ],
    });
    const composed = await compose({
      root: project,
      contextFile: contextPath,
      manifestFile: manifestPath,
    });
    assertEqual(composed.code, 0, `compose 多份应成功：${composed.diagnostics}`);
    assert(composed.reportPath && (await exists(composed.reportPath)), "多份应生成内容质量报告");

    const reportText = await fs.readFile(composed.reportPath, "utf8");
    assertEqual(readNumbers(reportText).join(","), "1,2,3", "多份结果应统一为连续编号");
    assertEqual(new Set(readNumbers(reportText)).size, 3, "统一编号不得重复");

    const mapping = JSON.parse(await fs.readFile(composed.mappingPath, "utf8"));
    assertEqual(mapping.length, 3, "来源映射应覆盖全部条目");
    const formalNumbers = mapping.map((entry) => entry.formalNumber);
    assertEqual(new Set(formalNumbers).size, 3, "来源映射的正式编号应唯一");
    assertEqual(
      mapping.filter((entry) => entry.segmentId === "seg-a").length,
      2,
      "来源映射应保留 seg-a 的两条原始映射"
    );

    const validated = await validateReport({ root: project, manifestFile: manifestPath });
    assertEqual(validated.code, 0, `多份后置校验应通过：${diagnosticsOf(validated)}`);
    console.log("PASS: 多份结果统一编号、保留来源映射并通过后置校验");
  }

  // 场景 3：仅格式质量 → 只生成综述并引用同轮门禁产物，不生成内容质量报告。
  {
    const runId = "r-format-only";
    const contextPath = await writeContext(project, `context-${runId}.json`, runId);
    const gatePath = path.join(project, "diagnosis.md");
    await writeFile(gatePath, "# 格式门禁诊断\n\n- status: ready\n");
    const manifestPath = await writeManifest(project, runId, {
      mode: "format-only",
      scope: [{ document: "docs/示例.md", version: "main" }],
      results: [],
      formatGateProducts: [
        { id: "diagnosis", kind: "format-gate", path: gatePath, version: "any" },
      ],
    });
    const composed = await compose({
      root: project,
      contextFile: contextPath,
      manifestFile: manifestPath,
    });
    assertEqual(composed.code, 0, `仅格式质量 compose 应成功：${composed.diagnostics}`);
    assertEqual(composed.reportPath, null, "仅格式质量不生成内容质量报告");
    assert(
      !(await exists(path.join(project, runId, "report.md"))),
      "仅格式质量不应创建内容质量报告文件"
    );
    assert(composed.summaryPath && (await exists(composed.summaryPath)), "仅格式质量应生成综述");
    const summaryText = await fs.readFile(composed.summaryPath, "utf8");
    assert(summaryText.includes("diagnosis"), "仅格式质量综述应引用同轮格式门禁产物");

    const validated = await validateReport({ root: project, manifestFile: manifestPath });
    assertEqual(validated.code, 0, `仅格式质量后置校验应通过：${diagnosticsOf(validated)}`);
    console.log("PASS: 仅格式质量只生成综述并校验通过");
  }

  // 场景 4：跨片段局部编号碰撞（两个分篇都从 C1 开始）→ compose 统一编号，不碰撞。
  {
    const runId = "r-collision";
    const contextPath = await writeContext(project, `context-${runId}.json`, runId);
    const manifestPath = await writeManifest(project, runId, {
      mode: "content",
      scope: [
        { document: "AGENTS.md", version: "43ab04f" },
        { document: "docs/文章类型路由.md", version: "main" },
      ],
      results: [
        resultOf("seg-a", "AGENTS.md", [itemOf("C1")]),
        resultOf("seg-b", "docs/文章类型路由.md", [itemOf("C1")]),
      ],
    });
    const composed = await compose({
      root: project,
      contextFile: contextPath,
      manifestFile: manifestPath,
    });
    assertEqual(composed.code, 0, `跨片段碰撞 compose 应成功：${composed.diagnostics}`);
    const reportText = await fs.readFile(composed.reportPath, "utf8");
    assertEqual(readNumbers(reportText).join(","), "1,2", "跨片段相同局部编号应统一为连续编号");

    const mapping = JSON.parse(await fs.readFile(composed.mappingPath, "utf8"));
    const formalOfC1 = mapping
      .filter((entry) => entry.localNumber === "C1")
      .map((entry) => entry.formalNumber);
    assertEqual(new Set(formalOfC1).size, 2, "两份 C1 局部编号应映射到不同正式编号");

    const validated = await validateReport({ root: project, manifestFile: manifestPath });
    assertEqual(validated.code, 0, `跨片段碰撞后置校验应通过：${diagnosticsOf(validated)}`);
    console.log("PASS: 跨片段局部编号碰撞统一为连续编号并未重复");
  }

  // 场景 5：同片段重复编号 → compose 判定输入冲突并阻止常规发布。
  {
    const runId = "r-dup";
    const contextPath = await writeContext(project, `context-${runId}.json`, runId);
    const manifestPath = await writeManifest(project, runId, {
      mode: "content",
      scope: [{ document: "AGENTS.md", version: "43ab04f" }],
      results: [
        resultOf("seg-a", "AGENTS.md", [itemOf("C1"), itemOf("C1", { itemId: "seg-item-C1-2" })]),
      ],
    });
    const composed = await compose({
      root: project,
      contextFile: contextPath,
      manifestFile: manifestPath,
    });
    assertEqual(composed.code, 2, `同片段重复编号应作为输入冲突失败：${composed.diagnostics}`);
    const diagnostics = diagnosticsOf(composed);
    assert(diagnostics.includes("编号重复"), "重复编号诊断应可定位到编号冲突");
    assert(diagnostics.includes("seg-a"), "重复编号诊断应可定位到片段");
    assert(
      !(await exists(path.join(project, runId, "report.md"))),
      "输入编号冲突时不应下发候选报告"
    );
    console.log("PASS: 同片段重复编号作为输入冲突阻止发布");
  }

  // 场景 6a：覆盖缺失（应审文档没有对应结果）→ 标记未完成并阻止常规发布。
  {
    const runId = "r-gap";
    const contextPath = await writeContext(project, `context-${runId}.json`, runId);
    const manifestPath = await writeManifest(project, runId, {
      mode: "content",
      scope: [
        { document: "AGENTS.md", version: "43ab04f" },
        { document: "docs/文章类型路由.md", version: "main" },
      ],
      results: [resultOf("seg-a", "AGENTS.md", [itemOf("C1")])],
    });
    const composed = await compose({
      root: project,
      contextFile: contextPath,
      manifestFile: manifestPath,
    });
    assertEqual(composed.code, 0, `覆盖缺失 compose 仍应生成候选：${composed.diagnostics}`);
    const reportText = await fs.readFile(composed.reportPath, "utf8");
    assert(reportText.includes("未完成"), "覆盖缺失的文档应在报告中标记未完成");
    assert(reportText.includes("docs/文章类型路由.md"), "未完成标记应指到缺失的文档");

    const validated = await validateReport({ root: project, manifestFile: manifestPath });
    assertEqual(validated.code, 1, `覆盖缺失应阻止常规发布：${diagnosticsOf(validated)}`);
    const diagnostics = diagnosticsOf(validated);
    assert(diagnostics.includes("覆盖"), "覆盖缺失诊断应可定位到覆盖问题");
    assert(diagnostics.includes("未完成"), "覆盖缺失诊断应指明未完成状态");
    console.log("PASS: 覆盖缺失标记未完成并阻止常规发布");
  }

  // 场景 6a 附：完全没有收到任何结果（空结果列表）→ 全部应审文档标记未完成。
  {
    const runId = "r-gap-empty";
    const contextPath = await writeContext(project, `context-${runId}.json`, runId);
    const manifestPath = await writeManifest(project, runId, {
      mode: "content",
      scope: [{ document: "AGENTS.md", version: "43ab04f" }],
      results: [],
    });
    const composed = await compose({
      root: project,
      contextFile: contextPath,
      manifestFile: manifestPath,
    });
    assertEqual(composed.code, 0, `空结果列表 compose 仍应生成候选：${composed.diagnostics}`);
    const reportText = await fs.readFile(composed.reportPath, "utf8");
    assert(reportText.includes("未完成"), "空结果列表应使应审文档全部标记未完成");
    const validated = await validateReport({ root: project, manifestFile: manifestPath });
    assertEqual(validated.code, 1, `空结果列表应阻止常规发布：${diagnosticsOf(validated)}`);
    console.log("PASS: 空结果列表的文档全部标记未完成并阻止常规发布");
  }

  // 场景 7：空结果（已审但零确认问题）→ 记为「已审」且结论通过，与未完成区分。
  {
    const runId = "r-empty-result";
    const contextPath = await writeContext(project, `context-${runId}.json`, runId);
    const manifestPath = await writeManifest(project, runId, {
      mode: "content",
      scope: [{ document: "AGENTS.md", version: "43ab04f" }],
      results: [resultOf("seg-a", "AGENTS.md", [])],
    });
    const composed = await compose({
      root: project,
      contextFile: contextPath,
      manifestFile: manifestPath,
    });
    assertEqual(composed.code, 0, `空结果 compose 应成功：${composed.diagnostics}`);
    const reportText = await fs.readFile(composed.reportPath, "utf8");
    assert(reportText.includes("：已审"), "已审且无问题的文档应记录为已审");
    assert(!reportText.includes("未完成"), "已审且无问题不能被标记为未完成");
    assert(reportText.includes("通过"), "零确认问题的结论应为通过");
    assert(!reportText.includes("未通过"), "零确认问题不得给出未通过结论");

    const validated = await validateReport({ root: project, manifestFile: manifestPath });
    assertEqual(validated.code, 0, `空结果后置校验应通过：${diagnosticsOf(validated)}`);
    console.log("PASS: 空结果（已审无问题）与未完成严格区分且校验通过");
  }

  // 场景 8：坏链接（综述引用本轮不存在的产物）→ 后置校验阻止常规发布。
  {
    const runId = "r-bad-link";
    await writeCraftedPair(project, runId);
    const manifestPath = await validateCraftedBaseline(project, runId);

    const missingTarget = path.join(project, runId, "missing-result.md");
    const dir = path.join(project, "candidates", runId);
    await writeFile(
      path.join(dir, "review-summary.md"),
      summaryMarkdown({
        runId,
        coverageStatus: ["AGENTS.md 43ab04f：已审"],
        links: [
          { label: "内容质量报告", path: path.join(dir, "report.md") },
          { label: "本轮结果", path: missingTarget },
        ],
        conclusion: "未通过（存在确认问题），详见内容质量报告。",
      })
    );
    const validated = await validateReport({ root: project, manifestFile: manifestPath });
    assertEqual(validated.code, 1, `坏链接应阻止常规发布：${diagnosticsOf(validated)}`);
    const diagnostics = diagnosticsOf(validated);
    assert(diagnostics.includes("链接"), "坏链接诊断应可定位到链接问题");
    assert(diagnostics.includes("missing-result.md"), "坏链接诊断应指到缺失的链接目标");
    console.log("PASS: 综述中的坏链接被定位并阻止常规发布");
  }

  // 场景 9：未填占位（必填人工字段仍为 /*…*/）→ 后置校验阻止常规发布。
  {
    const runId = "r-placeholder";
    await writeCraftedPair(project, runId);
    let manifestPath = await validateCraftedBaseline(project, runId);

    const dir = path.join(project, "candidates", runId);
    await writeFile(
      path.join(dir, "report.md"),
      reportMarkdown({
        runId,
        coverage: ["AGENTS.md 43ab04f：已审"],
        items: [
          defaultItem("C1", {
            manualReview: "/*确认缺陷｜确认误报｜证据不足｜范围外*/",
          }),
        ],
        conclusion: "未通过：存在 1 项待人工复核的确认问题，编号：C1",
      })
    );
    const validated = await validateReport({ root: project, manifestFile: manifestPath });
    assertEqual(validated.code, 1, `未填占位应阻止常规发布：${diagnosticsOf(validated)}`);
    const diagnostics = diagnosticsOf(validated);
    assert(diagnostics.includes("占位"), "占位诊断应可定位到占位问题");
    assert(diagnostics.includes("人工复核"), "占位诊断应指到对应的必填字段");
    console.log("PASS: 必填人工字段未填占位被定位并阻止常规发布");

    // 防误报：原文证据或引述中的普通 /*…*/ 应为原样保留，不作为待填字段。
    const runIdEvidence = "r-placeholder-evidence";
    await writeCraftedPair(project, runIdEvidence, {
      items: [
        defaultItem("C1", {
          evidence: "原文引述：/*仅当次任务上下文，不属于仓库常用入口*/。",
        }),
      ],
    });
    manifestPath = await validateCraftedBaseline(project, runIdEvidence);
    const validEvidence = await validateReport({ root: project, manifestFile: manifestPath });
    assertEqual(
      validEvidence.code,
      0,
      `原文证据中的普通占位符不应误报：${diagnosticsOf(validEvidence)}`
    );
    console.log("PASS: 原文证据中的普通 /*…*/ 不作为待填字段（无误报）");
  }

  // 场景 10：编排链接（父子 Agent 报告引用 / 分篇产物链接）→ 后置校验阻止常规发布。
  {
    const runId = "r-orchestration";
    await writeCraftedPair(project, runId);
    const manifestPath = await validateCraftedBaseline(project, runId);

    const dir = path.join(project, "candidates", runId);
    const segmentDraft = path.join(project, runId, "segments", "seg-a", "work.md");
    await writeFile(
      path.join(dir, "review-summary.md"),
      summaryMarkdown({
        runId,
        coverageStatus: ["AGENTS.md 43ab04f：已审"],
        links: [{ label: "内容质量报告", path: path.join(dir, "report.md") }],
        conclusion: "未通过（存在确认问题），详见内容质量报告。",
        extra: [
          `- 分篇来源：[seg-a/work.md](${fileUrl(segmentDraft)})（父子 Agent 报告，见编排记录）`,
        ],
      })
    );
    const validated = await validateReport({ root: project, manifestFile: manifestPath });
    assertEqual(validated.code, 1, `编排引用应阻止常规发布：${diagnosticsOf(validated)}`);
    const diagnostics = diagnosticsOf(validated);
    assert(diagnostics.includes("编排"), "编排诊断应可定位到编排引用");
    assert(diagnostics.includes("seg-a") || diagnostics.includes("父子"), "编排诊断应指到编排来源");
    console.log("PASS: 正式产物中的编排链接和父子 Agent 引用被定位并阻止发布");
  }

  // 场景 11：校验后改写 → 绑定文件摘要，改后的候选无法按旧校验通过。
  {
    const runId = "r-rewrite";
    const contextPath = await writeContext(project, `context-${runId}.json`, runId);
    const manifestPath = await writeManifest(project, runId, {
      mode: "content",
      scope: [{ document: "AGENTS.md", version: "43ab04f" }],
      results: [resultOf("seg-a", "AGENTS.md", [itemOf("C1")])],
    });
    const composed = await compose({
      root: project,
      contextFile: contextPath,
      manifestFile: manifestPath,
    });
    assertEqual(composed.code, 0, `compose 应成功：${composed.diagnostics}`);
    let validated = await validateReport({ root: project, manifestFile: manifestPath });
    assertEqual(validated.code, 0, `改写前校验应通过：${diagnosticsOf(validated)}`);

    await fs.appendFile(composed.reportPath, "- 被改写：发布前补写一段说明。\n", "utf8");
    validated = await validateReport({ root: project, manifestFile: manifestPath });
    assertEqual(validated.code, 1, `校验后改写应阻止常规发布：${diagnosticsOf(validated)}`);
    const diagnostics = diagnosticsOf(validated);
    assert(diagnostics.includes("版本已变化"), "改写诊断应指明候选版本已经变化");
    assert(diagnostics.includes(composed.reportPath), "改写诊断应定位到改写的产物文件");
    console.log("PASS: 校验后改写被文件摘要绑定拦截并阻止发布");
  }

  // 场景 6b：覆盖冲突（同一文档被两份结果重复覆盖）→ 定位冲突并阻止常规发布。
  {
    const runId = "r-coverage-conflict";
    await writeCraftedPair(project, runId);
    const artifacts = await readCraftedArtifacts(project, runId);
    const manifestPath = await writeManifest(project, runId, {
      mode: "content",
      scope: [{ document: "AGENTS.md", version: "43ab04f" }],
      results: [
        resultOf("seg-a", "AGENTS.md", [itemOf("C1")]),
        resultOf("seg-b", "AGENTS.md", [itemOf("C1")]),
      ],
      artifacts,
    });
    const validated = await validateReport({ root: project, manifestFile: manifestPath });
    assertEqual(validated.code, 2, `覆盖冲突应作为输入冲突失败：${diagnosticsOf(validated)}`);
    const diagnostics = diagnosticsOf(validated);
    assert(diagnostics.includes("覆盖"), "覆盖冲突诊断应可定位到覆盖问题");
    assert(diagnostics.includes("冲突"), "覆盖冲突诊断应指明冲突");
    assert(diagnostics.includes("AGENTS.md"), "覆盖冲突诊断应指到冲突的文档");
    console.log("PASS: 同一文档被多份结果覆盖被定位并阻止常规发布");
  }

  // 场景 6c：未声明文档（结果覆盖 scope 之外的文档）→ 定位并阻止常规发布。
  {
    const runId = "r-undeclared";
    await writeCraftedPair(project, runId);
    const manifestPath = await writeManifest(project, runId, {
      mode: "content",
      scope: [{ document: "AGENTS.md", version: "43ab04f" }],
      results: [resultOf("seg-a", "OTHER.md", [itemOf("C1")])],
      artifacts: await readCraftedArtifacts(project, runId),
    });
    const validated = await validateReport({ root: project, manifestFile: manifestPath });
    assertEqual(validated.code, 2, `未声明文档应作为输入冲突失败：${diagnosticsOf(validated)}`);
    const diagnostics = diagnosticsOf(validated);
    assert(diagnostics.includes("未声明"), "未声明文档诊断应可识别结果中的未知文档");
    assert(diagnostics.includes("OTHER.md"), "未声明文档诊断应指到该文档");
    console.log("PASS: 结果中出现 scope 之外的未声明文档被定位并阻止常规发布");
  }
} finally {
  await cleanupTempProject(project, "wenlab-review-report", id);
}

console.log("Review report contract tests PASS.");
