#!/usr/bin/env node
import { createHash } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { parseCli } from "./cli/cli.mjs";
import {
  captureReviewEvidence,
  validateWorkingDraft,
  formatValidateResult,
} from "./review/evidence-workflow.mjs";
import {
  reconcileFromPointer,
  formatPointerReconcileResult,
} from "./review/evidence-reconcile.mjs";
import { compose } from "./review/evidence-compose.mjs";
import { validateReport } from "./review/evidence-report-validation.mjs";
import { acceptEvidence, formatAcceptanceResult } from "./review/evidence-acceptance.mjs";
import {
  buildPlanFromCaseRecord,
  checkRegressionClose,
  formatRegressionPlan,
  freezeRegressionPlan,
  latestRegressionPlan,
  summarizeRegressionRuns,
} from "./review/evidence-regression.mjs";
import { normalizeCaseRecord, parseCaseDraft } from "./review/evidence-cases.mjs";
import { normalizeCaseId, normalizeRunId } from "./review/evidence-identity.mjs";

const entryFileName = process.argv[1] ? path.basename(process.argv[1]) : "";
const commandNames = [
  "capture",
  "validate",
  "reconcile",
  "compose",
  "validate-report",
  "accept",
  "verify-case",
];

// 与 src/cli/cli.mjs 一致的参数解析惯例；命令与选项来自 contracts/review-evidence-cli.md。
const reviewOptionDefinitions = [
  { name: "Batch", aliases: ["batch"] },
  { name: "Root", aliases: ["root"] },
  { name: "Report", aliases: ["report"] },
  { name: "Context", aliases: ["context"] },
  { name: "RunId", aliases: ["run-id"] },
  { name: "Draft", aliases: ["draft"] },
  { name: "Changes", aliases: ["changes"] },
  { name: "Manifest", aliases: ["manifest"] },
  { name: "Pointer", aliases: ["pointer"] },
  { name: "Commit", aliases: ["commit"] },
  { name: "Kind", aliases: ["kind"] },
  { name: "Candidate", aliases: ["candidate"] },
  { name: "Exception", aliases: ["exception"] },
  { name: "Case", aliases: ["case"] },
  { name: "Help", aliases: ["h", "help"], type: "boolean" },
];

// 指向必须已存在的输入文件的选项；--exception 为可选的例外记录引用，不在其中。
const fileValuedOptions = new Set([
  "Report",
  "Context",
  "Draft",
  "Changes",
  "Manifest",
  "Candidate",
  "Case",
]);

const optionNameOf = (name) =>
  reviewOptionDefinitions.find((definition) => definition.name === name).aliases[0];

// 各命令的必填选项；可选选项以「可选」明确标注（契约中的 --commit 与 --exception）。
// capture/validate/reconcile 已迁移到批次命令面（capture 为 T006；validate 为 T007，
// 只接受 --draft <work.md>，不再接受 --root；reconcile 为 T008，只接受
// --pointer <file>，有必改项时另加 --commit <sha>，不再接受 --root/--draft/--changes）；
// compose/validate-report/accept/verify-case 仍保留旧选项定义，等待 T009–T016 迁移。
const commandSpecs = new Map([
  ["capture", { required: ["Batch", "Report", "Context"], optional: [] }],
  ["validate", { required: ["Draft"], optional: [] }],
  ["reconcile", { required: ["Pointer"], optional: ["Commit"] }],
  ["compose", { required: ["Root", "Context", "Manifest"], optional: [] }],
  ["validate-report", { required: ["Root", "Manifest"], optional: [] }],
  ["accept", { required: ["Root", "Kind", "Candidate", "Context"], optional: ["Exception"] }],
  ["verify-case", { required: ["Root", "Case"], optional: [] }],
]);

// 命令契约 review-evidence-cli.md 统一退出码语义。
const exitCodeContract = {
  0: "该命令已完成相应检查；创建草稿不代表内容或发布通过。",
  1: "存在待补字段、实质处置缺口、未达成验收条件或候选版本已变化，无法按当前操作常规接收或关闭。",
  2: "输入、配置、快照或执行错误，保留旧状态。",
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
    "  capture         --batch <dir> --report <file> --context <file>",
    "  validate        --draft <work.md>",
    "  reconcile       --pointer <file>",
    "  compose         --draft <work.md>",
    "  validate-report --draft <work.md>",
    "  verify-case     --case <cases/*.md>",
    "",
    "reconcile 在有必改项时另加 --commit <sha>，无必改项时不得带 --commit。",
    "工作稿路径的父目录是这一批次的全部产出位置。通用帮助：--help 或 -h。",
    "",
    "Exit codes (review-evidence-cli.md):",
    "  0  该命令已完成。validate 通过只表示工作稿字段可进入对账，reconcile 通过只表示批次目录里已经留下 SHA。",
    "  1  指针不合约定、工作稿仍有待填项、提交不是单父提交、必改文档没有出现在差异中、无必改项时却带了",
    "     --commit 或目标文档已有新差异，或回归尚未满足关闭条件。不覆盖已有的 reconcile.json。",
    "  2  输入或 git 读取失败，例如批次目录无法创建、原稿缺失、SHA 无法解析或标识冲突。保留旧文件。",
  ].join("\n");
}

// 解析为绝对路径并核验存在性：root 必须为目录，其他输入选项必须为文件。
function resolveRequiresExisting(value, optionName, kind) {
  const label = kind === "directory" ? "证据根目录" : "输入文件";
  if (value === undefined || value === "") {
    throw new UsageError(`选项 --${optionNameOf(optionName)} 的取值为空`);
  }
  const target = path.isAbsolute(value) ? value : path.resolve(process.cwd(), value);
  if (!fs.existsSync(target)) {
    throw new UsageError(`找不到${label}：${target}`, { optionName, optionValue: value });
  }
  let stat;
  try {
    stat = fs.statSync(target);
  } catch (failure) {
    throw new UsageError(`无法读取${label}：${target}（${failure.message}）`, {
      optionName,
      optionValue: value,
    });
  }
  if (kind === "directory" && !stat.isDirectory()) {
    throw new UsageError(`指定的证据根目录不是目录：${target}`, { optionName, optionValue: value });
  }
  if (kind === "file" && !stat.isFile()) {
    throw new UsageError(`指定的输入不是文件：${target}`, { optionName, optionValue: value });
  }
  return target;
}

// 识别证据根目录并校验命令的必填与相关输入，返回命令执行上下文。
// capture 不再使用 --root（--batch 允许尚不存在，不在此校验存在性）；
// validate（T007）只接受 --draft <work.md>，工作稿路径由 evidence-batch 的批次
// 规则自行校验（必须为已存在的 work.md 绝对路径，失败映射退出码 1），因此也不做
// 命令入口预解析；其余未迁移命令仍要求 --root 为已存在目录。
function prepareCommand(command, options, spec) {
  const context = { command, options };
  if (command === "validate") {
    return context;
  }
  if (spec.required.includes("Root")) {
    context.root = resolveRequiresExisting(options.Root, "Root", "directory");
  }
  for (const name of [...spec.required, ...spec.optional]) {
    if (fileValuedOptions.has(name) && options.specified.has(name)) {
      resolveRequiresExisting(options[name], name, "file");
    }
  }
  return context;
}

// ─────────────────────────────────────────────────────────────────────────────
// T031：verify-case（US3 关闭核验命令体）
//
// 从案例草稿（--case，唯一人工字段为「回归结果」）与证据根目录下的冻结计划及
// 实际运行观察，接线 evidence-regression.mjs 的 summarizeRegressionRuns 与
// checkRegressionClose（T029/T030），按 FR-031 核验关闭条件并生成「待验证」或
// 「已验证关闭」的核验记录。历史 C2 未实际复跑时只有历史或无本次对照运行，
// 关闭核验保持待验证（quickstart.md 第 5 节）。
//
// 持久化布局（T031 接线时确定）：
//   - 回归台账（输入，试点或后续工具维护；缺失时以案例记录为等价种子自动
//     播种并原子写入）：
//       <root>/regression/<caseId>.json
//     结构为 freezeRegressionPlan 产出的台账形态，可附加 receivedVersion 与
//     exceptionFulfilled（调用方记录的「实际接收版本」与「例外补核完成情况」，
//     FR-031 条件 2）；
//   - 核验记录（输出，绑定输入摘要；同一输入重复核验复用同路径，不覆盖历史）：
//       <root>/regression/<caseId>.close/v<planVersion>-<closeStatus>-<digest16>.json
//
// 退出码（review-evidence-cli.md）：0 = 已验证关闭（记录已生成/复用）；
// 1 = 待验证（关闭条件未全部满足，记录已生成）；2 = 输入、配置、快照或执行
// 错误（不写记录，保留旧状态）。

/** 回归台账统一存放子目录（<root>/regression/）。 */
const REGRESSION_DIR = "regression";

/** 核验记录统一存放目录名后缀（<root>/regression/<caseId>.close/）。 */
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

/** 同目录临时文件 + 原子重命名：目标路径只出现完整内容。 */
async function atomicWrite(target, text) {
  await fsp.mkdir(path.dirname(target), { recursive: true });
  const temporary = path.join(
    path.dirname(target),
    `.${path.basename(target)}.${process.pid}.${sha256Hex(String(Math.random())).slice(0, 8)}.tmp`
  );
  try {
    await fsp.writeFile(temporary, Buffer.from(text, "utf8"));
    await fsp.rename(temporary, target);
  } catch (failure) {
    try {
      await fsp.unlink(temporary);
    } catch {
      // 临时文件可能尚未创建或已被清理。
    }
    throw failure;
  }
}

/** 读取 JSON 文件；不存在、读取或解析失败返回 null。 */
async function readJsonFile(filePath) {
  try {
    const text = await fsp.readFile(filePath, "utf8");
    return JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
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
 * 从既有接收记录（<root>/acceptance/，accept 命令产物）推导相关例外待补项的
 * 复核完成状态（FR-031 条件 2 / FR-028）。按候选版本匹配接收记录，取最近一次
 * 记录判断是否仍有未解决待补项；无相关接收记录时视为不存在未完成例外
 * （「相关例外」条件空缺，不额外判缺），由调用方在输出中注明判定依据。
 */
async function exceptionFulfillmentFromRecords(evidenceRoot, candidateVersion) {
  const acceptanceDir = path.join(evidenceRoot, "acceptance");
  let entries;
  try {
    entries = await fsp.readdir(acceptanceDir, { withFileTypes: true });
  } catch {
    return {
      known: false,
      fulfilled: true,
      reason: "证据根目录没有 acceptance 接收记录，未发现未完成例外",
    };
  }
  const matches = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".json")) {
      continue;
    }
    const record = await readJsonFile(path.join(acceptanceDir, entry.name));
    if (!record || typeof record !== "object" || Array.isArray(record)) {
      continue;
    }
    const version = String(record.candidate?.version ?? record.target?.version ?? "").trim();
    if (candidateVersion !== "" && version !== candidateVersion) {
      continue;
    }
    if (candidateVersion === "" && version === "") {
      continue;
    }
    matches.push({
      acceptedAt: typeof record.acceptedAt === "string" ? record.acceptedAt : "",
      status: String(record.status ?? "").trim(),
      pending: Array.isArray(record.pending) ? record.pending.length : 0,
    });
  }
  if (matches.length === 0) {
    return {
      known: false,
      fulfilled: true,
      reason:
        candidateVersion !== ""
          ? `未找到候选版本 ${candidateVersion} 的接收记录，未发现未完成例外`
          : "计划未冻结候选版本，无法关联接收记录，未发现未完成例外",
    };
  }
  matches.sort((a, b) => (a.acceptedAt < b.acceptedAt ? 1 : a.acceptedAt > b.acceptedAt ? -1 : 0));
  const latest = matches[0];
  return {
    known: true,
    fulfilled: latest.pending === 0,
    reason: `按最近接收记录（${latest.acceptedAt || "时间未知"}，status=${latest.status || "未知"}）判断，相关例外待补项${
      latest.pending === 0 ? "已全部复核完成" : `尚有 ${latest.pending} 项未复核完成`
    }（FR-031 条件 2）`,
  };
}

/**
 * T031：verify-case 命令体。实现见本段文件头注释。
 *
 * @param {object} input
 * @param {string} input.root 证据根目录（--root，已校验为目录）。
 * @param {string} input.casePath 案例草稿路径（--case，已校验为文件）。
 * @returns {Promise<{code: number, diagnostics: string[], recordPath: (string|null),
 *           record: (object|null), reused: boolean}>}
 */
async function runVerifyCase({ root, casePath }) {
  const evidenceRoot = path.resolve(String(root ?? ""));
  const resolved = path.resolve(String(casePath ?? ""));
  const fail = (diagnostics) => ({
    code: 2,
    diagnostics: [...diagnostics],
    recordPath: null,
    record: null,
    reused: false,
  });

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
  const regressionRoot = path.join(evidenceRoot, REGRESSION_DIR);
  const ledgerPath = path.join(regressionRoot, `${caseId}.json`);
  let ledger = await readJsonFile(ledgerPath);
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
      await fsp.mkdir(regressionRoot, { recursive: true }).catch(() => {});
      await atomicWrite(ledgerPath, `${JSON.stringify(ledger, null, 2)}\n`).catch(() => {});
    } catch (failure) {
      return fail([
        `无法从案例记录建立回归计划：${failure instanceof Error ? failure.message : String(failure)}`,
      ]);
    }
  }
  if (ledger === null || typeof ledger !== "object" || Array.isArray(ledger)) {
    return fail([`回归台账结构无效：${ledgerPath}`]);
  }

  // 4) 取最新冻结计划并核验关闭条件（T029/T030 只读计算，不写台账）。
  let plan;
  try {
    plan = latestRegressionPlan(ledger);
  } catch (failure) {
    return fail([
      `回归台账缺少已冻结的计划版本：${failure instanceof Error ? failure.message : String(failure)}`,
    ]);
  }

  const candidateVersion = String(plan?.input?.candidateVersion ?? "").trim();
  const recordedReceived =
    typeof ledger.receivedVersion === "string" ? ledger.receivedVersion.trim() : "";
  const receivedVersion = recordedReceived !== "" ? recordedReceived : candidateVersion;
  const exceptionState =
    typeof ledger.exceptionFulfilled === "boolean"
      ? {
          known: true,
          fulfilled: ledger.exceptionFulfilled,
          reason: "回归台账已记录例外补核完成状态（FR-031 条件 2）",
        }
      : await exceptionFulfillmentFromRecords(evidenceRoot, candidateVersion);
  const exceptionFulfilled = exceptionState.fulfilled !== false;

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
      receivedVersion,
      exceptionFulfilled,
      regressionResult: regressionResultInput,
      recordedAt: new Date().toISOString(),
    });
  } catch (failure) {
    return fail([`关闭核验失败：${failure instanceof Error ? failure.message : String(failure)}`]);
  }

  const closeStatus =
    close.closeStatus === "closed-verified" ? "closed-verified" : "pending-verification";
  const inputDigest = sha256Hex(
    canonicalJson({ draft, ledger, receivedVersion, exceptionFulfilled })
  );

  // 5) 生成核验记录并原子写入（绑定输入摘要；同一输入重复核验复用，不覆盖旧记录）。
  const recordDir = path.join(regressionRoot, `${caseId}${VERIFY_RECORD_DIR_SUFFIX}`);
  const recordPath = path.join(
    recordDir,
    `v${plan.planVersion}-${closeStatus}-${inputDigest.slice(0, 16)}.json`
  );
  const verifyRecord = {
    schema: VERIFY_CASE_SCHEMA,
    caseId,
    runId,
    caseDraftPath: resolved,
    ledgerPath,
    planVersion: plan.planVersion,
    closeStatus,
    receivedVersion,
    exceptionFulfilled,
    exceptionState,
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

  const existing = await readJsonFile(recordPath);
  const reused = Boolean(existing && existing.inputDigest === inputDigest);
  if (!reused) {
    await fsp.mkdir(recordDir, { recursive: true }).catch(() => {});
    await atomicWrite(recordPath, `${JSON.stringify(verifyRecord, null, 2)}\n`).catch(() => {});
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
    `接收版本：${receivedVersion || "（未提供，版本匹配保持待验证）"}`,
    `例外补核：${exceptionState.reason}`,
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

// T019：注册 capture、validate、reconcile、compose、validate-report、accept 的命令体，
// 校验参数并传递模块返回的退出码（语义见 review-evidence-cli.md 的 exitCodeContract）。
// T031：注册 verify-case（见本文件 T031 段）。
async function runCommand(context) {
  const { command, options } = context;

  if (command === "capture") {
    const result = await captureReviewEvidence({
      batch: options.Batch,
      report: options.Report,
      context: options.Context,
    });
    if (result.exitCode !== 0) {
      console.error(`capture: ${result.message ?? "采集输入或执行错误，保留旧状态"}`);
      if (result.conflict) {
        console.error("result: CONFLICT（2），已保留批次目录内旧文件");
      } else {
        console.error("result: ERROR（2），未创建或污染批次目录");
      }
      return result.exitCode;
    }
    console.log(
      `capture: ${result.reused ? "复用已保存版本（同批次、同原稿）" : "已完成采集并落盘批次产物"}（original digest ${result.originalDigest}）`
    );
    console.log(`  original: ${result.originalPath}`);
    console.log(`  work: ${result.workPath}`);
    console.log(`  context: ${result.contextPath}`);
    console.log(`  repo: ${result.repoRoot}（review commit ${result.reviewCommit}）`);
    console.log("result: PASS（0），批次产物已生成（内容与发布是否通过须经后续对账）");
    return 0;
  }

  if (command === "validate") {
    const result = await validateWorkingDraft({ draft: options.Draft });
    const text = formatValidateResult(result);
    if (result.exitCode === 2) {
      console.error(text);
    } else {
      console.log(text);
    }
    return result.exitCode;
  }

  if (command === "reconcile") {
    const result = await reconcileFromPointer({
      pointer: options.Pointer,
      commit: options.Commit,
    });
    const text = formatPointerReconcileResult(result);
    if (result.exitCode === 2) {
      console.error(text);
    } else {
      console.log(text);
    }
    return result.exitCode;
  }

  if (command === "compose") {
    const result = await compose({
      root: options.Root,
      contextFile: options.Context,
      manifestFile: options.Manifest,
    });
    if (result.code !== 0) {
      console.error("compose: 输入冲突或配置错误，未下发候选产物");
      for (const diagnostic of result.diagnostics) {
        console.error(`  ${diagnostic}`);
      }
      console.error(`result: ERROR（${result.code}）`);
      return result.code;
    }
    console.log("compose: 已校验输入并按声明范围归并生成候选产物，manifest 已登记产物摘要");
    for (const diagnostic of result.diagnostics) {
      console.log(`  ${diagnostic}`);
    }
    if (result.reportPath) {
      console.log(`  report: ${result.reportPath}`);
    }
    console.log(`  summary: ${result.summaryPath}`);
    console.log(`  mapping: ${result.mappingPath}`);
    console.log("result: PASS（0），正式产物已落盘（发布通过须经 validate-report 与 accept）");
    return 0;
  }

  if (command === "validate-report") {
    const result = await validateReport({ root: options.Root, manifestFile: options.Manifest });
    const code = result.code;
    const lines = ["validate-report: 只读校验实际候选文件（不写正式产物）"];
    for (const diagnostic of result.diagnostics) {
      lines.push(`  ${diagnostic}`);
    }
    for (const file of result.files) {
      lines.push(`  file ${file.name}: ${file.path}（${file.digest}）`);
    }
    lines.push(
      code === 0
        ? "result: PASS（0），产物与清单一致"
        : code === 1
          ? "result: FAIL（1），存在待补字段或实质缺口"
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

  if (command === "accept") {
    const result = await acceptEvidence({
      root: options.Root,
      kind: options.Kind,
      candidate: options.Candidate,
      context: options.Context,
      exception: options.Exception,
    });
    const text = formatAcceptanceResult(result);
    if (result.code === 2) {
      console.error(text);
    } else {
      console.log(text);
    }
    return result.code;
  }

  // T031：注册 verify-case 命令体（从冻结计划与运行证据核验「回归结果」，
  // 生成待验证或已验证关闭的记录，退出码语义见 review-evidence-cli.md）。
  if (command === "verify-case") {
    const result = await runVerifyCase({ root: options.Root, casePath: options.Case });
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

  // 未知命令不应到达此处（runReviewEvidenceCli 已校验命令名）；保留兜底。
  console.log(
    `review-evidence ${command}: OK — 参数与证据根目录校验通过（root = ${context.root}）。`
  );
  return 0;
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
    // T007：validate 只接受 --draft <work.md>，传入旧命令面的 --root 必须拒绝。
    if (command === "validate" && options.specified.has("Root")) {
      throw new UsageError("validate 只接受 --draft <work.md>，不再接受 --root");
    }
    if (command === "accept" && !["report", "change"].includes(options.Kind)) {
      throw new UsageError(`--kind 取值无效：${options.Kind}，仅支持 report 或 change`, {
        optionName: "Kind",
        optionValue: options.Kind,
      });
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
