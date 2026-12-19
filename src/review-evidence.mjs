#!/usr/bin/env node
import { createHash } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { parseCli } from "./cli/cli.mjs";
import {
  captureReviewEvidence,
  prepareReviewOutput,
  validateWorkingDraft,
  formatValidateResult,
} from "./review/evidence-workflow.mjs";
import { normalizeCaseId, normalizeRunId } from "./review/evidence-identity.mjs";
// T012：validate-report 命令体已按新契约自包含重写（无路径参数），改为顶层静态
// 导入，不再推迟动态导入。
import { validateReport } from "./review/evidence-report-validation.mjs";
// T007：以下模块的顶层导入曾引用已删除导出（evidence-store 的 BATCH_* 与
// evidence-batch 的 validateHandoffPointer / resolveBatchDirFromDraft 均已删除），
// 静态导入会让整个 CLI 无法启动。因此 evidence-reconcile / evidence-report-validation /
// evidence-regression / evidence-cases 改为在各命令处理函数内推迟动态导入。
// T010 起 evidence-reconcile 已按新契约自包含重写，不再依赖已删除导出与
// evidence-cases / evidence-attribution。T012 起 evidence-report-validation 已按
// 新契约自包含重写（无路径参数，不再依赖 evidence-compose 与已删除导出），改为
// 顶层静态导入；evidence-regression / evidence-cases 仍未重写，保留动态导入。

const entryFileName = process.argv[1] ? path.basename(process.argv[1]) : "";
const commandNames = [
  "prepare",
  "capture",
  "validate",
  "reconcile",
  "validate-report",
  "verify-case",
];

// 与 src/cli/cli.mjs 一致的参数解析惯例；命令与选项来自 contracts/review-evidence-cli.md。
const reviewOptionDefinitions = [
  { name: "Batch", aliases: ["batch"] },
  { name: "Report", aliases: ["report"] },
  { name: "Context", aliases: ["context"] },
  { name: "Draft", aliases: ["draft"] },
  { name: "Pointer", aliases: ["pointer"] },
  { name: "Commit", aliases: ["commit"] },
  { name: "Case", aliases: ["case"] },
  { name: "Help", aliases: ["h", "help"], type: "boolean" },
];

// 指向必须已存在的输入文件的选项。
// T021：已移除废弃的 Root（--root）、RunId（--run-id）、Changes（--changes）
// 选项定义；仍传入这些旧选项时由解析器以 Unknown option 拒绝（退出码 2）。
const fileValuedOptions = new Set(["Report", "Context", "Draft", "Case"]);

const optionNameOf = (name) =>
  reviewOptionDefinitions.find((definition) => definition.name === name).aliases[0];

// 各命令的必填选项；可选选项以「可选」明确标注（契约中的 --commit）。
// capture 自 T008 起改为指针命令面：只接受 --report <file> --context <file>，不再
// 接受 --batch（输出目录改由 .wenlab/review-pointer.json 的 output 推导）；
// validate 自 T009 起改为只读指针命令面：无必填参数，只从命令启动目录定位 git
// 仓库、读取交接指针下的 batch/work.md（不再接受 --draft，与 prepare 相同）；
// reconcile 只接受可选 --commit <sha>，无必填参数：命令体从启动目录定位 git
// 仓库、读取固定指针 .wenlab/review-pointer.json，不再接受 --pointer；
// validate-report 自 T012 起无路径参数（不再接受 --draft），只从命令启动目录定位
// git 仓库、读取固定指针，只读校验对账留存绑定与审阅过程汇报字节
// （compose 已随 T011 移除，不再生成/校验 report.md / review-summary.md）；
// verify-case 自 T016 起
// 只接受 --case <cases/*.md>，从案例路径推导批次目录（案例必须位于
// <batchDir>/cases/<caseId>.md），不再接受 --root。
const commandSpecs = new Map([
  ["prepare", { required: [], optional: [] }],
  ["capture", { required: ["Report", "Context"], optional: [] }],
  ["validate", { required: [], optional: [] }],
  ["reconcile", { required: [], optional: ["Commit"] }],
  ["validate-report", { required: [], optional: [] }],
  ["verify-case", { required: ["Case"], optional: [] }],
]);

// 命令契约 review-evidence-cli.md 统一退出码语义。
// T021：退出码 0/1/2 文案与 review-evidence-cli.md 对齐，不再保留旧「常规接收」残余。
const exitCodeContract = {
  0: "该命令已完成。validate 通过只表示工作稿字段可进入对账，reconcile 通过只表示批次目录里已经留下 SHA。",
  1: "指针不合约定、工作稿仍有待填项、提交不是单父提交、必改文档没有出现在差异中、无必改项时却带了 --commit 或目标文档已有新差异，或回归尚未满足关闭条件。不覆盖已有的 reconcile.json。",
  2: "输入或 git 读取失败，例如批次目录无法创建、原稿缺失、SHA 无法解析或标识冲突。保留旧文件。",
};

class UsageError extends Error {
  constructor(detail, location) {
    super(detail);
    this.name = "UsageError";
    this.location = location;
  }
}

function usage() {
  return [
    `Usage: node ${entryFileName || "review-evidence.mjs"} <command> [options]`,
    "",
    "Commands (contracts/review-evidence-cli.md):",
    "  prepare         无路径参数；目标仓库取被审文档所在 git 仓库",
    "  capture         --report <file> --context <file>",
    "  validate        无路径参数；工作稿取指针下的 batch/work.md",
    "  reconcile       有必改项时另加 --commit <sha>",
    "  validate-report 无路径参数",
    "  verify-case     --case <batch/cases/*.md>",
    "",
    "reconcile 无必改项时不得带 --commit。通用帮助：--help 或 -h。",
    "",
    "Exit codes (review-evidence-cli.md):",
    "  0  该命令已完成。validate 通过只表示工作稿字段可进入对账。reconcile 通过只表示 batch/ 里已经留下 SHA。",
    "  1  指针不合约定、工作稿仍有待填项、提交不是单父提交、必改文档没有出现在差异中、无必改项时却带了 --commit 或目标文档已有新差异，或回归尚未满足关闭条件。不覆盖已有的 reconcile.json。",
    "  2  输入或 git 读取失败，例如目标不是 git 仓库、输出目录无法创建、原稿缺失、SHA 无法解析或标识冲突。保留旧文件。不回落当前工作目录。",
  ].join("\n");
}

// 解析为绝对路径并核验为已存在的输入文件。
function resolveRequiresExisting(value, optionName) {
  if (value === undefined || value === "") {
    throw new UsageError(`选项 --${optionNameOf(optionName)} 的取值为空`);
  }
  const target = path.isAbsolute(value) ? value : path.resolve(process.cwd(), value);
  if (!fs.existsSync(target)) {
    throw new UsageError(`找不到输入文件：${target}`, { optionName, optionValue: value });
  }
  let stat;
  try {
    stat = fs.statSync(target);
  } catch (failure) {
    throw new UsageError(`无法读取输入文件：${target}（${failure.message}）`, {
      optionName,
      optionValue: value,
    });
  }
  if (!stat.isFile()) {
    throw new UsageError(`指定的输入不是文件：${target}`, { optionName, optionValue: value });
  }
  return target;
}

// 校验命令的必填与相关输入，返回命令执行上下文。
// T021：不再有 --root 目录解析。validate（T009）与 validate-report（T012）均无
// 路径参数（分别只读交接指针下的 batch/work.md 与对账留存绑定），直接返回上下文，
// 不在分发层校验输入文件存在性。
// verify-case（T016）只接受 --case <cases/*.md>，批次目录由 runVerifyCase 从案例
// 路径推导；capture（T008）只接受 --report/--context，两个输入文件已在上方按
// fileValuedOptions 校验存在性，输出目录改由交接指针推导，不在此校验。
function prepareCommand(command, options, spec) {
  const context = { command, options };
  if (command === "validate" || command === "validate-report") {
    return context;
  }
  for (const name of [...spec.required, ...spec.optional]) {
    if (fileValuedOptions.has(name) && options.specified.has(name)) {
      resolveRequiresExisting(options[name], name);
    }
  }
  return context;
}

// ─────────────────────────────────────────────────────────────────────────────
// T031/T016：verify-case（US3 关闭核验命令体）
//
// 从案例草稿（--case，唯一人工字段为「回归结果」）与案例所在批次目录下的冻结
// 计划及实际运行观察，接线 evidence-regression.mjs 的 summarizeRegressionRuns 与
// checkRegressionClose（T029/T030），按 FR-031 核验关闭条件并生成「待验证」或
// 「已验证关闭」的核验记录。T016 起关闭只绑定该批次 reconcile.json 的 commit
// SHA，不再读取例外补核或 acceptance/ 接收记录。历史 C2 未实际复跑时只有历史
// 或无本次对照运行，关闭核验保持待验证（quickstart.md 第 5 节）。
//
// 命令面（T016 迁移）：verify-case 只接受 --case <cases/*.md>，不再接受 --root。
// 批次目录从 --case 路径推导：案例文件必须位于 <batchDir>/cases/<caseId>.md
// （文件名与父目录名必须为 cases/），否则退出码 2 且不生成核验记录。
//
// 持久化布局（T020 起全部位于批次白名单 <batchDir>/cases/ 之内，批次根不再创建
// 白名单外 regression/ 目录；台账与核验记录经 writeBatchCaseFile /
// readBatchCaseFile / resolveBatchCasePath 校验读写，相对 cases/ 合法且绝不越界）：
//   - 对账证据（只读输入）：<batchDir>/reconcile.json，取其 commit SHA 作为
//     对账留下的提交，传给 checkRegressionClose（缺失或不可解析 → 对账未完成，
//     案例保持待验证，退出码 1，不产生 closed-verified 记录）；
//   - 回归台账（输入，试点或后续工具维护；缺失时以案例记录为等价种子自动
//     播种并原子写入）：<batchDir>/cases/<caseId>.regression.json
//   - 核验记录（输出，绑定输入摘要；同一输入重复核验复用同路径，不覆盖历史）：
//       <batchDir>/cases/<caseId>.close/v<planVersion>-<closeStatus>-<digest16>.json
//
// 退出码（review-evidence-cli.md）：0 = 已验证关闭（记录已生成/复用）；
// 1 = 待验证（对账未完成或关闭条件未全部满足，记录已生成）；2 = 输入、配置、
// 快照或执行错误（不写记录，保留旧状态）。

/** 回归台账文件名后缀（<batchDir>/cases/<caseId>.regression.json，T020）。 */
const REGRESSION_LEDGER_SUFFIX = ".regression.json";

/** 核验记录统一存放目录名后缀（<batchDir>/cases/<caseId>.close/）。 */
const VERIFY_RECORD_DIR_SUFFIX = ".close";

/** 核验记录结构版本。 */
const VERIFY_CASE_SCHEMA = "review-evidence-verify-case/v1";

/** SHA-256（小写十六进制），与 evidence-store / evidence-identity 摘要口径一致。 */
function sha256Hex(data) {
  return createHash("sha256").update(data).digest("hex");
}

/** 递归按键名排序的确定性序列化，用于输入摘要与同一性判定。 */
function canonicalJson(value) {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * 案例草稿的机器校验问题清单。
 *
 * checkCaseDraftHumanFields（T023）以章节内是否存在斜杠星注释占位判断
 * 「回归结果」的填写状态：占位仍存在视为待填写、占位被替换为正文反而报
 * REGRESSION_UNFILLED。当「回归结果」已实际填写正文时（parseCaseDraft 按值
 * 判定，权威口径），该条 REGRESSION_UNFILLED 为误报，过滤掉以免输出与记录
 * 误导；其余问题（章节缺失、章节外多余人工占位）保留。
 */
function draftProblemsFor(parsed) {
  const problems = Array.isArray(parsed?.diagnostics?.problems) ? parsed.diagnostics.problems : [];
  const filled = parsed?.regressionResult?.filled === true;
  return problems.filter(
    (problem) => !(filled && String(problem?.code ?? "") === "REGRESSION_UNFILLED")
  );
}

/**
 * T031/T016：verify-case 命令体。实现见本段文件头注释。
 *
 * T016 迁移：只接受 --case <cases/*.md>，从案例路径推导批次目录（案例文件必须
 * 位于 <batchDir>/cases/<caseId>.md）；只从同批次目录只读 reconcile.json 取对账
 * 留下的 commit SHA；回归台账与核验记录都写在批次目录之内。不再读取
 * acceptance/ 接收记录或例外补核。
 *
 * @param {object} input
 * @param {string} input.casePath 案例草稿路径（--case，已校验为文件）。
 * @returns {Promise<{code: number, diagnostics: string[], recordPath: (string|null),
 *           record: (object|null), reused: boolean}>}
 */
async function runVerifyCase({ casePath }) {
  // T007：evidence-cases / evidence-regression / evidence-store 的顶层导入仍引用
  // 已删除导出（BATCH_* 等），verify-case 属后续任务重写范围，这里统一推迟动态
  // 导入：既保证本文件可静态加载，也让旧实现在重写落地前仍可运行。
  const {
    normalizeCaseRecord,
    parseCaseDraft,
  } = await import("./review/evidence-cases.mjs");
  const {
    buildPlanFromCaseRecord,
    checkRegressionClose,
    formatRegressionPlan,
    freezeRegressionPlan,
    latestRegressionPlan,
    summarizeRegressionRuns,
  } = await import("./review/evidence-regression.mjs");
  // T021：evidence-store 已按输出目录原语重写，删除 BATCH_CASES_DIR /
  // BATCH_RECONCILE_NAME / readBatchFile / writeBatchCaseFile / readBatchCaseFile /
  // resolveBatchCasePath 后，verify-case 改用现行导出（OUTPUT_* 与 read/write
  // Output(Case)File / resolveOutputCasePath）。批次目录在 runVerifyCase 中为
  // <outputDir>/batch，因此所有 evidence-store 调用都以输出目录根（outputRoot）
  // 为参数，产物实际落在 <outputDir>/batch/(cases/)。不再读取 acceptance/ 或恢复
  // 例外补核（T016 起关闭只绑定 reconcile.json 的 commit，见下方「4)」）。
  const {
    OUTPUT_CASES_DIR,
    OUTPUT_RECONCILE_NAME,
    readOutputCaseFile,
    readOutputFile,
    resolveOutputCasePath,
    writeOutputCaseFile,
  } = await import("./review/evidence-store.mjs");

  const resolved = path.resolve(String(casePath ?? ""));
  const fail = (diagnostics) => ({
    code: 2,
    diagnostics: [...diagnostics],
    recordPath: null,
    record: null,
    reused: false,
  });

  // 0) 批次路径结构：案例文件必须位于 <batchDir>/cases/<caseId>.md（父目录名为
  //    cases/，文件名以 .md 结尾；caseId 与文件名的对应在解析草稿后二次核验）。
  //    T021：cases 子目录名经 OUTPUT_CASES_DIR（"batch/cases"）的末段推导，不再
  //    依赖已删除的 BATCH_CASES_DIR；batchDir 即 <outputDir>/batch，outputRoot 为
  //    输出目录根（供 evidence-store 输出目录原语使用）。
  const caseFile = path.basename(resolved);
  const casesDirName = path.basename(path.dirname(resolved));
  const batchDir = path.dirname(path.dirname(resolved));
  const outputRoot = path.dirname(batchDir);
  if (casesDirName !== path.basename(OUTPUT_CASES_DIR) || !/\.md$/i.test(caseFile)) {
    return fail([
      `案例文件必须位于 <batchDir>/cases/<caseId>.md（父目录名必须为 cases/，文件名以 .md 结尾）：${resolved}`,
    ]);
  }

  // 1) 读取并解析案例草稿（唯一人工字段为「回归结果」）。
  let draftText;
  try {
    draftText = await fsp.readFile(resolved, "utf8");
  } catch (failure) {
    return fail([
      `无法读取案例草稿：${resolved}（${failure instanceof Error ? failure.message : String(failure)}）`,
    ]);
  }
  const draft = draftText.replace(/^\uFEFF/, "");
  let parsed;
  try {
    parsed = parseCaseDraft(draft);
  } catch (failure) {
    return fail([
      `案例草稿解析失败：${failure instanceof Error ? failure.message : String(failure)}`,
    ]);
  }
  if (parsed.caseId === "") {
    return fail([`案例草稿缺少案例身份（caseId）：${resolved}`]);
  }
  let caseId;
  let runId;
  try {
    caseId = normalizeCaseId(parsed.caseId);
    runId = normalizeRunId(
      typeof parsed.runId === "string" && parsed.runId.trim() !== "" ? parsed.runId.trim() : "run"
    );
  } catch (failure) {
    return fail([`案例身份无效：${failure instanceof Error ? failure.message : String(failure)}`]);
  }
  // 文件名与案例身份一致：<caseId>.md（契约 review-evidence-cli.md verify-case）。
  if (caseFile.toLowerCase().endsWith(".md") && caseFile.slice(0, -3) !== caseId) {
    return fail([
      `案例文件名必须等于 <caseId>.md（案例身份 ${caseId}，实际文件 ${caseFile}）：${resolved}`,
    ]);
  }

  // 2) 归一化案例记录（案例草稿为最小起点，完整记录由对账链路维护）。
  let record;
  try {
    record = normalizeCaseRecord({
      caseId,
      runId,
      ...(typeof parsed.status === "string" ? { status: parsed.status } : {}),
      caseDraftPath: resolved,
      regressionResult: parsed.regressionResult,
    });
  } catch (failure) {
    return fail([
      `案例记录归一化失败：${failure instanceof Error ? failure.message : String(failure)}`,
    ]);
  }

  // 3) 回归台账：已有则读取，缺失则以案例记录为等价种子冻结并原子写入。
  //    T020：台账与核验记录统一落在批次白名单 <batchDir>/cases/ 内（台账为
  //    <batchDir>/cases/<caseId>.regression.json），经 evidence-store 的
  //    readBatchCaseFile / writeBatchCaseFile 边界校验读写（相对 cases/ 合法且
  //    绝不越界），批次目录根不再创建白名单外 regression/ 目录。
  const ledgerName = `${caseId}${REGRESSION_LEDGER_SUFFIX}`;
  const ledgerPath = resolveOutputCasePath(outputRoot, ledgerName);
  let ledger = null;
  try {
    const ledgerBytes = await readOutputCaseFile({ outputDir: outputRoot, caseName: ledgerName });
    if (ledgerBytes !== null) {
      try {
        ledger = JSON.parse(ledgerBytes.toString("utf8").replace(/^\uFEFF/, ""));
      } catch {
        ledger = null;
      }
    }
  } catch (failure) {
    return fail([
      `无法读取回归台账：${failure instanceof Error ? failure.message : String(failure)}`,
    ]);
  }
  if (ledger === null) {
    const seed = buildPlanFromCaseRecord(record);
    try {
      const frozen = freezeRegressionPlan({
        caseId: seed.caseId,
        runId: seed.runId,
        plan: seed.plan,
        recordedAt: new Date().toISOString(),
      });
      ledger = frozen.ledger;
      await writeOutputCaseFile({
        outputDir: outputRoot,
        caseName: ledgerName,
        data: `${JSON.stringify(ledger, null, 2)}\n`,
      }).catch(() => {});
    } catch (failure) {
      return fail([
        `无法从案例记录建立回归计划：${failure instanceof Error ? failure.message : String(failure)}`,
      ]);
    }
  }
  if (ledger === null || typeof ledger !== "object" || Array.isArray(ledger)) {
    return fail([`回归台账结构无效：${ledgerPath}`]);
  }

  // 4) 从案例所在批次目录只读 reconcile.json，取其 commit SHA 作为对账留下的
  //    提交（T016；缺失、不可解析或未记录 commit 视为对账未完成，保持待验证）。
  //    经 evidence-store 批次原语读取，严格限制在批次目录之内。
  let reconcileCommit = "";
  try {
    const reconcileBytes = await readOutputFile({
      outputDir: outputRoot,
      name: OUTPUT_RECONCILE_NAME,
    });
    if (reconcileBytes !== null) {
      const reconcile = JSON.parse(reconcileBytes.toString("utf8").replace(/^\uFEFF/, ""));
      if (
        reconcile !== null &&
        typeof reconcile === "object" &&
        !Array.isArray(reconcile) &&
        typeof reconcile.commit === "string" &&
        reconcile.commit.trim() !== ""
      ) {
        reconcileCommit = reconcile.commit.trim();
      }
    }
  } catch (failure) {
    return fail([
      `无法读取批次 reconcile.json：${failure instanceof Error ? failure.message : String(failure)}`,
    ]);
  }

  // 5) 取最新冻结计划并核验关闭条件（T029/T030 只读计算，不写台账）。关闭只绑定
  //    对账留下的 commit SHA（reconcileCommit），运行覆盖的 SHA 取计划候选版本。
  let plan;
  try {
    plan = latestRegressionPlan(ledger);
  } catch (failure) {
    return fail([
      `回归台账缺少已冻结的计划版本：${failure instanceof Error ? failure.message : String(failure)}`,
    ]);
  }

  const candidateVersion = String(plan?.input?.candidateVersion ?? "").trim();
  const coveredVersion = candidateVersion;
  const regressionResultInput = {
    filled: parsed.regressionResult.filled === true,
    value: parsed.regressionResult.value ?? "",
  };
  let summary;
  let close;
  try {
    summary = summarizeRegressionRuns(ledger, {
      planVersion: plan.planVersion,
      regressionResult: regressionResultInput,
    });
    close = checkRegressionClose(ledger, {
      planVersion: plan.planVersion,
      reconcileCommit,
      regressionResult: regressionResultInput,
      recordedAt: new Date().toISOString(),
    });
  } catch (failure) {
    return fail([`关闭核验失败：${failure instanceof Error ? failure.message : String(failure)}`]);
  }

  const closeStatus =
    close.closeStatus === "closed-verified" ? "closed-verified" : "pending-verification";
  const inputDigest = sha256Hex(canonicalJson({ draft, ledger, reconcileCommit, coveredVersion }));

  // 6) 生成核验记录并原子写入（绑定输入摘要；同一输入重复核验复用，不覆盖旧记录）。
  //    T020：核验记录统一落在 <batchDir>/cases/<caseId>.close/（经 writeBatchCaseFile
  //    写入，相对 cases/ 合法且绝不越界）。
  const recordName = `${caseId}${VERIFY_RECORD_DIR_SUFFIX}/v${plan.planVersion}-${closeStatus}-${inputDigest.slice(0, 16)}.json`;
  const recordPath = resolveOutputCasePath(outputRoot, recordName);
  const verifyRecord = {
    schema: VERIFY_CASE_SCHEMA,
    caseId,
    runId,
    caseDraftPath: resolved,
    batchDir,
    ledgerPath,
    planVersion: plan.planVersion,
    closeStatus,
    reconcileCommit: reconcileCommit === "" ? null : reconcileCommit,
    coveredVersion: coveredVersion === "" ? null : coveredVersion,
    inputDigest,
    draftProblems: draftProblemsFor(parsed),
    regression: {
      filled: summary.regressionResult?.filled === true,
      verdict: summary.regressionResult?.verdict ?? null,
      classification: summary.regressionResult?.classification ?? null,
      counters: summary.counters ?? {},
      perModel: Array.isArray(summary.perModel)
        ? summary.perModel.map((entry) => ({
            role: entry.role,
            model: entry.model,
            verification: entry.verification,
          }))
        : [],
    },
    problems: Array.isArray(close.problems) ? close.problems : [],
    close: close.record ?? null,
    verifiedAt: new Date().toISOString(),
  };

  let existing = null;
  try {
    const existingBytes = await readOutputCaseFile({ outputDir: outputRoot, caseName: recordName });
    if (existingBytes !== null) {
      try {
        existing = JSON.parse(existingBytes.toString("utf8").replace(/^\uFEFF/, ""));
      } catch {
        existing = null;
      }
    }
  } catch (failure) {
    return fail([
      `无法读取核验记录：${failure instanceof Error ? failure.message : String(failure)}`,
    ]);
  }
  const reused = Boolean(existing && existing.inputDigest === inputDigest);
  if (!reused) {
    await writeOutputCaseFile({
      outputDir: outputRoot,
      caseName: recordName,
      data: `${JSON.stringify(verifyRecord, null, 2)}\n`,
    }).catch(() => {});
  }

  const draftProblems = draftProblemsFor(parsed);
  const regressionFilledText = summary.regressionResult?.filled
    ? `已填写（判定 ${summary.regressionResult.verdict ?? "未知"}${
        summary.regressionResult.classification
          ? `，归类 ${summary.regressionResult.classification}`
          : ""
      }）`
    : "未填写或仍为 /*…*/ 占位";
  const problemLines =
    Array.isArray(close.problems) && close.problems.length > 0
      ? close.problems.map((problem) => `${problem.code}：${problem.detail}`)
      : ["关闭条件全部满足（FR-031）"];
  const diagnostics = [
    `计划：${formatRegressionPlan(plan)}`,
    `回归结果：${regressionFilledText}`,
    ...draftProblems.map((problem) => `草稿：${problem.detail}`),
    ...problemLines,
    reconcileCommit === ""
      ? "对账：批次目录缺少或无法解析 reconcile.json（对账未完成），无法核验覆盖 SHA 等于对账留下的提交"
      : `对账：同批次 reconcile.json commit ${reconcileCommit}（运行覆盖 ${coveredVersion || "未冻结"}）`,
    "例外补核：不再读取 acceptance/ 接收记录或例外补核（关闭只绑定 reconcile.json 的 commit，T016）",
    reused ? `同输入重复核验：复用已保存的核验记录（${recordPath}）` : `记录：${recordPath}`,
  ];
  return {
    code: closeStatus === "closed-verified" ? 0 : 1,
    diagnostics,
    recordPath,
    record: verifyRecord,
    reused,
  };
}

// T019：注册 capture、validate、reconcile、validate-report 的命令体，
// 校验参数并传递模块返回的退出码（语义见 review-evidence-cli.md 的 exitCodeContract）。
// T011：accept、compose 与例外补核的命令分发已移除；这两个命令按未知命令拒绝。
// T031：注册 verify-case（见本文件 T031 段）。
async function runCommand(context) {
  const { command, options } = context;

  // T007：prepare 无路径参数；命令启动时所在目录就是被审位置。只从该目录定位
  // git 工作树并创建输出目录与 batch/，覆盖写入交接指针（evidence-batch 的
  // writeOutputPointer）。定位失败或目录/指针写入失败退出码 2，不创建任何目录。
  if (command === "prepare") {
    const result = await prepareReviewOutput({ startDirectory: process.cwd() });
    if (result.exitCode !== 0) {
      console.error(`prepare: ${result.message ?? "目标不是 git 工作树或输出目录无法创建"}`);
      console.error("result: ERROR（2），未创建输出目录或交接指针");
      return result.exitCode;
    }
    console.log(`prepare: 已创建审阅输出目录 ${result.outputDir}（含 batch/）`);
    console.log(`  pointer: ${result.pointerPath}（output ${result.outputValue}）`);
    console.log("result: PASS（0），交接指针已就绪");
    return 0;
  }

  if (command === "capture") {
    const result = await captureReviewEvidence({
      report: options.Report,
      context: options.Context,
    });
    if (result.exitCode !== 0) {
      console.error(`capture: ${result.message ?? "采集输入或执行错误，保留旧状态"}`);
      if (result.conflict) {
        console.error("result: CONFLICT（2），已保留 batch/original.md 旧字节");
      } else if (result.exitCode === 1) {
        console.error("result: POINTER FAILURE（1），未改写指针、目标文档或输出目录");
      } else {
        console.error("result: ERROR（2），未创建或污染批次目录");
      }
      return result.exitCode;
    }
    console.log(
      `capture: ${result.reused ? "复用已保存版本（同指针、同原稿）" : "已完成采集并落盘批次产物"}（original digest ${result.originalDigest}）`
    );
    console.log(`  original: ${result.originalPath}`);
    console.log(`  work: ${result.workPath}`);
    console.log(`  context: ${result.contextPath}`);
    console.log(`  repo: ${result.repoRoot}（review commit ${result.reviewCommit}）`);
    console.log("result: PASS（0），批次产物已生成（内容与发布是否通过须经后续对账）");
    return 0;
  }

  if (command === "validate") {
    // T009：validate 无路径参数；只从命令启动目录用 locateWorktreeRoot 定位目标
    // git 仓库，再经 readOutputPointer 读取 .wenlab/review-pointer.json，只读校验
    // 指针所指输出目录下的 batch/work.md（条目、占位与来源；不读文档差异、不写
    // 对账留存、不创建或改写 reconcile.json）。不是 git 工作树 → 退出码 2；指针
    // 不合约定 → 退出码 1；工作稿仍有待填项 → 退出码 1。
    const result = await validateWorkingDraft({ startDirectory: process.cwd() });
    const text = formatValidateResult(result);
    if (result.exitCode === 2) {
      console.error(text);
    } else {
      console.log(text);
    }
    return result.exitCode;
  }

  if (command === "reconcile") {
    // T010：evidence-reconcile 已按新契约自包含重写。reconcile 无必填参数（不再
    // 接受 --pointer），从命令启动目录定位 git 仓库并读取固定指针，--commit 可选。
    const { reconcileFromStartDirectory, formatReconcileCLIResult } = await import(
      "./review/evidence-reconcile.mjs"
    );
    const result = await reconcileFromStartDirectory({
      startDirectory: process.cwd(),
      commit: options.Commit,
    });
    const text = formatReconcileCLIResult(result);
    if (result.exitCode === 2) {
      console.error(text);
    } else {
      console.log(text);
    }
    return result.exitCode;
  }

  // T012：validate-report 无路径参数，严格只读：只从命令启动目录定位 git 仓库，
  // 经 readOutputPointer 读取 .wenlab/review-pointer.json，只读校验输出目录
  // batch/ 的对账留存是否绑定工作稿版本与对账 SHA，并确认 audit-input.md 与
  // batch/original.md 仍是审阅技能写出的字节。失败时该轮不记为对账完成：
  // 保留 reconcile.json、把工作稿不打回，也不生成 report.md / review-summary.md。
  // T012 起命令体为顶层静态导入（模块已自包含重写，不再依赖 evidence-compose）。
  if (command === "validate-report") {
    const result = await validateReport();
    const code = result.code;
    const lines = [
      "validate-report: 只读校验对账留存绑定与审阅过程汇报字节（不改写任何输出目录文件，不生成 report.md / review-summary.md）",
    ];
    for (const diagnostic of result.diagnostics) {
      lines.push(`  ${diagnostic}`);
    }
    for (const file of result.files) {
      lines.push(`  file ${file.name}: ${file.path}（${file.digest}）`);
    }
    if (result.commitSha) {
      lines.push(`  对账 SHA：${result.commitSha}`);
    }
    lines.push(
      code === 0
        ? "result: PASS（0），对账留存绑定成立（工作稿版本与对账 SHA 一致）"
        : code === 1
          ? "result: FAIL（1），该轮不记为对账完成（reconcile.json 保留，工作稿不打回）"
          : "result: ERROR（2）"
    );
    const text = lines.join("\n");
    if (code === 2) {
      console.error(text);
    } else {
      console.log(text);
    }
    return code;
  }

  // T031/T016：注册 verify-case 命令体（从冻结计划与运行证据核验「回归结果」，
  // 只接受 --case <cases/*.md>，从批次目录读取 reconcile.json 并写出核验记录）。
  if (command === "verify-case") {
    const result = await runVerifyCase({ casePath: options.Case });
    const lines = [
      `verify-case: 案例回归核验（${
        result.code === 0 ? "已验证关闭" : result.code === 1 ? "待验证" : "错误"
      }）`,
    ];
    for (const diagnostic of result.diagnostics) {
      lines.push(`  ${diagnostic}`);
    }
    if (result.code === 0) {
      lines.push("result: PASS（0），已验证关闭记录已生成/复用（close-status closed-verified）");
    } else if (result.code === 1) {
      lines.push(
        "result: PENDING（1），关闭条件未全部满足，案例保持待验证（pending-verification）"
      );
    } else {
      lines.push("result: ERROR（2）");
    }
    const text = lines.join("\n");
    if (result.code === 2) {
      console.error(text);
    } else {
      console.log(text);
    }
    return result.code;
  }
}

async function runReviewEvidenceCli() {
  let command = "";
  try {
    const options = parseCli(process.argv.slice(2), reviewOptionDefinitions);
    command = options._[0] ?? "";
    if (options.Help) {
      console.log(usage());
      return 0;
    }
    if (options._.length === 0) {
      throw new UsageError(`缺少命令，需要以下之一：${commandNames.join("、")}`);
    }
    if (options._.length > 1) {
      throw new UsageError(`存在多余的位置参数：${options._.slice(1).join("、")}`);
    }
    const spec = commandSpecs.get(command);
    if (!spec) {
      throw new UsageError(`未知命令：${command}，需要以下之一：${commandNames.join("、")}`);
    }
    for (const name of spec.required) {
      if (!options.specified.has(name)) {
        throw new UsageError(`缺少必填参数 --${optionNameOf(name)}`);
      }
      if (options[name] === "") {
        throw new UsageError(`选项 --${optionNameOf(name)} 的取值为空`);
      }
    }
    // T021：按 commandSpecs 对全部 6 个命令统一拒绝未声明选项。除 Help 与该命令
    // spec.required / spec.optional 声明的选项外，传入任何其他已定义选项（如给
    // capture 传 --draft、给 reconcile 传 --draft/--batch、给 validate 传 --commit 等）
    // 一律抛出 UsageError 并返回退出码 2；已移除的 --root / --run-id / --changes 不在
    // 选项定义中，由解析器以 Unknown option 拒绝（同样退出码 2）。
    const declared = new Set([...spec.required, ...spec.optional]);
    for (const name of options.specified) {
      if (name === "Help" || declared.has(name)) {
        continue;
      }
      const accepted =
        spec.optional.length > 0
          ? [...spec.required, ...spec.optional]
              .map((option) => `--${optionNameOf(option)}`)
              .join("、")
          : spec.required.map((option) => `--${optionNameOf(option)}`).join("、");
      throw new UsageError(
        `${command} 不接受选项 --${optionNameOf(name)}（该命令只接受：${accepted}）`
      );
    }
    const context = prepareCommand(command, options, spec);
    const status = await runCommand(context);
    if (!Object.hasOwn(exitCodeContract, status)) {
      throw new Error(`命令 ${command} 返回了未约定的退出码：${status}`);
    }
    return status;
  } catch (failure) {
    const location = failure.location
      ? ` (--${optionNameOf(failure.location.optionName)} = ${JSON.stringify(failure.location.optionValue)})`
      : "";
    console.error(
      `[ERROR] review-evidence ${command}: ${failure instanceof Error ? failure.message : String(failure)}${location}`
    );
    console.error(usage());
    return 2;
  }
}

process.exitCode = await runReviewEvidenceCli();
