// src/review/evidence-workflow.mjs — T007/T008（003-retain-case-evidence，Phase 3 / US1）
// 采集与只读工作稿校验。
//
// 本模块把 evidence-markdown、evidence-provenance、evidence-store 输出目录原语、
// evidence-batch 指针原语与 git-worktree 接入两条命令工作流：
//
//   1. captureReviewEvidence —— 采集（T008 指针版）：只从命令启动目录用
//      locateWorktreeRoot 定位目标 git 仓库，读取其 .wenlab/review-pointer.json 交接
//      指针；指针合法时只在指针所指输出目录的 batch/ 写入 original.md（与 --report
//      逐字节相同）、work.md（同一批内容质量问题，标题省略旧严重度、保留原编号与
//      四个问题字段、附人工复核与人工说明占位）和 context.json（保留 --context 可
//      核验内容并写入目标仓库当前 HEAD 的复核 commit SHA，不是交接指针）。相同原稿
//      可复用；原稿不同时拒绝覆盖（保留旧文件）。目标不是 git 仓库或 HEAD 无法解析
//      时退出码 2；指针不合约定时退出码 1，不改写指针、不改写目标文档、不创建
//      输出目录。
//   2. validateWorkingDraft —— 只读工作稿校验（T009 指针版）：validate 无路径参数，
//      只从命令启动目录用 locateWorktreeRoot 定位目标 git 仓库，再经 readOutputPointer
//      读取其 .wenlab/review-pointer.json 交接指针，工作稿固定取指针所指输出目录下
//      的 batch/work.md。不是 git 工作树 → 退出码 2（不创建目录、不回落到其他仓库）；
//      指针不合约定 → 退出码 1（不写文件）。从同批次目录只读 original.md 与
//      context.json（缺失等结构错误退出码 2），由二者重放期望工作稿作登记与生成
//      字段基线，定位占位未填、人工复核取值无效、改写说明未填、生成字段改写、
//      编号冲突、复制冲突 ID 与未经处置的整项删除。不改写任何文件，不写正式产物，
//      绝不创建或改写 reconcile.json，不改写 audit-input.md、original.md、work.md。
//
// 命令入口的注册（capture/validate 挂到 src/review-evidence.mjs）属于命令入口，
// 不在本模块实现；本模块只提供入口可调用的确定性工作流函数与退出码判定。
//
// 契约依据（specs/003-retain-case-evidence/）：
//   - contracts/review-evidence-cli.md：capture 参数为 --report <file> --context
//     <file>，从命令启动目录定位 git 仓库并读取 .wenlab/review-pointer.json 交接
//     指针，只在指针所指输出目录的 batch/ 写入 original.md、work.md 和 context.json
//     （含目标仓库当前 HEAD 的复核 commit SHA）；相同原稿可重用，原稿不同时拒绝
//     覆盖；目标不是 git 仓库时退出码 2，指针不合约定时退出码 1；validate 无路径
//     参数，从命令启动目录定位 git 仓库、读取交接指针、只读检查指针下 batch/work.md
//     的条目、占位和来源，不读文档差异、不写对账留存、不创建或改写 reconcile.json。
//     退出码 0/1/2 语义沿用同一契约。
//   - contracts/review-markdown.md「占位与校验规则」：必填人工字段仍为占位/空白/缺失 →
//     该项待填写；保留原项说明可留空；实质改写且说明未填 → 说明必填；无效枚举、重复
//     字段、生成字段被改、已登记 ID 缺失/未知、复制冲突 ID 或来源版本不一致 →
//     确定性校验报告问题并定位；围栏代码与原报告正文/判定证据里的普通 /*…*/ 原样
//     保留，不作为待填字段；位置中的行号变化不报错、不改写。
//   - data-model.md「问题项」「审阅轮次」：稳定 ID 由内容派生、不由显示编号推导；
//     原始快照字节独立保存且不被覆盖；复核 SHA 必须能在目标仓库的 git 中解析。
//   - research.md「来源、版本和接收权限」：原始输出与工作稿分开保存，绑定稳定条目
//     ID、实际输入和内容摘要。
//
// 无新增依赖：仅使用 Node.js 标准库、本机 Git 与本仓库既有模块。

import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { readOutputPointer, writeOutputPointer } from "./evidence-batch.mjs";
import {
  EvidenceStoreError,
  OUTPUT_BATCH_DIR,
  OUTPUT_CONTEXT_NAME,
  OUTPUT_ORIGINAL_NAME,
  OUTPUT_WORK_NAME,
  readOutputFile,
  versionOf,
  writeOutputFile,
} from "./evidence-store.mjs";
import { locateWorktreeRoot } from "../core/git-worktree.mjs";
import {
  CANONICAL_FIELDS,
  TOOL_FIELDS,
  buildWorkingDraft,
  canonicalFieldsOf,
  draftIssues,
  duplicateItemIdIssues,
  fieldValue,
  scanReviewMarkdown,
  stripSeverityTitle,
} from "./evidence-markdown.mjs";
import { normalizeItemId, stableItemId } from "./evidence-identity.mjs";
import {
  MODEL_SOURCE_KINDS,
  PROVENANCE_GAPS,
  UNKNOWN_MODEL_LABEL,
  formatModelSourceLabel,
  normalizeModelSourceLabel,
  parseModelSourceText,
  verifyModelSource,
} from "./evidence-provenance.mjs";

/** 工作稿统一文件名（快速验证指南与合作命令的固定产物名）。 */
export const WORK_FILE_NAME = "work.md";

/**
 * 旧证据根目录下的采集记录文件名（capture.json）与来源上下文副本名（context.json）。
 * validate 自 T007 起改为只依据 --draft 与批次目录工作（original.md/context.json 在批次
 * 目录内），不再读取 capture.json；这两个常量仍被 evidence-reconcile.mjs 的旧命令面
 * 引用，T008 迁移指针命令面时再移除。
 */
export const CAPTURE_RECORD_NAME = "capture.json";

export const CONTEXT_SNAPSHOT_NAME = "context.json";

/** 本模块的输入或工作流结构错误。 */
export class WorkflowError extends Error {
  constructor(message, options = {}) {
    super(message, { cause: options.cause });
    this.name = "WorkflowError";
    this.code = options.code ?? "EVIDENCE_WORKFLOW";
    this.target = options.target;
  }
}

/** 把输入规范化为 LF 行数组（与 evidence-markdown 扫描口径一致）。 */
function normalizeLines(text) {
  return String(text ?? "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .split("\n");
}

/** 取条目的原始行内容（去掉尾部空行），供稳定 ID 由内容派生。 */
function rawItemContent(text, item) {
  const lines = normalizeLines(text);
  let end = item.endLine;
  while (end > item.startLine && lines[end].trim() === "") {
    end -= 1;
  }
  return lines.slice(item.startLine, end + 1).join("\n");
}

/** 读取 JSON 文件；不存在或解析失败返回 null。 */
async function readJsonFile(filePath) {
  try {
    const text = await fs.readFile(filePath, "utf8");
    return JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 条目元数据与模型来源推导（采集侧）
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 从提供的上下文与扫描结果分配每个条目的稳定 ID、模型来源与来源核验记录。
 *
 * 条目标识优先级（与 data-model.md「问题项」一致，itemId 可为工具分配的稳定 ID
 * 或导入的原条目标识）：
 *   1. context.items[i] 显式提供的 itemId 优先；
 *   2. 单一条目且 context.fixture.demoItemId 存在时，沿用导入的原条目标识；
 *   3. 否则由条目原始内容摘要派生稳定 ID（不由显示编号推导），同内容用 index 消歧。
 *
 * 模型来源不沿用派发记录。条目上已写的模型来源先收成全称；收不成时用运行模型全称。
 * 上下文给出思考强度且全称后还没有思考强度时，写在全称之后。仍然没有全称则写「未知模型」。
 *
 * 模型来源字段只写运行模型全称；上下文给出思考强度时，在全称后加中文逗号和思考强度。
 * 无法取得运行模型全称时写「未知模型」。不写未审阅、未核验或「实际运行」。
 */
function assignItemMetadata(contextData, scanned, text) {
  const contextItems = Array.isArray(contextData?.items) ? contextData.items : [];
  const single = scanned.items.length === 1;
  const demoItemId =
    typeof contextData?.fixture?.demoItemId === "string"
      ? contextData.fixture.demoItemId.trim()
      : "";
  const runtimeModel =
    typeof contextData?.models?.runtime?.model === "string"
      ? contextData.models.runtime.model.trim()
      : "";
  const runtimeVerified = contextData?.models?.runtime?.verified === true;
  const runtimeThinking =
    typeof contextData?.models?.runtime?.thinking === "string"
      ? contextData.models.runtime.thinking.trim()
      : "";

  return scanned.items.map((item, index) => {
    const originalRef = item.ref;
    const draftRef = stripSeverityTitle(item.ref);
    const ctx = contextItems[index] ?? {};
    const ctxItemId =
      typeof ctx.itemId === "string" && ctx.itemId.trim() !== "" ? ctx.itemId.trim() : "";
    const itemId = normalizeItemId(
      ctxItemId ||
        (single && demoItemId ? demoItemId : stableItemId(rawItemContent(text, item), { index }))
    );

    const itemThinking =
      typeof ctx.thinking === "string" && ctx.thinking.trim() !== ""
        ? ctx.thinking.trim()
        : runtimeThinking;
    const explicitSource =
      typeof ctx.modelSource === "string" && ctx.modelSource.trim() !== ""
        ? ctx.modelSource.trim()
        : "";
    let modelSource = "";
    let source = null;
    let model = null;
    let verified = false;
    const normalizedExplicit =
      explicitSource === "" ? "" : normalizeModelSourceLabel(explicitSource);
    if (normalizedExplicit !== "" && normalizedExplicit !== UNKNOWN_MODEL_LABEL) {
      modelSource = normalizedExplicit;
      if (itemThinking !== "" && !modelSource.includes("，")) {
        modelSource = formatModelSourceLabel(modelSource, itemThinking);
      }
      const parsed = parseModelSourceText(explicitSource);
      model = parsed.model;
      source = parsed.source === MODEL_SOURCE_KINDS.unknown ? null : parsed.source;
      verified = parsed.verification === "verified";
    } else if (runtimeModel) {
      modelSource = formatModelSourceLabel(runtimeModel, itemThinking);
      model = runtimeModel;
      source = MODEL_SOURCE_KINDS.runtimeRecord;
      verified = runtimeVerified;
    } else {
      modelSource = UNKNOWN_MODEL_LABEL;
    }
    const provenance = verifyModelSource({
      model,
      source,
      verified,
      note: source === null ? "缺少可核验的模型来源" : undefined,
    });

    return {
      draftRef,
      originalRef,
      number: item.number,
      itemId,
      modelSource,
      canonicalFields: canonicalFieldsOf(item),
      provenance: {
        model: provenance.model,
        source: provenance.source,
        verification: provenance.verification,
        problems: provenance.problems,
      },
    };
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// 目标仓库与复核 SHA（采集侧，T008）
// ─────────────────────────────────────────────────────────────────────────────

/** 运行短生命周期 Git 命令；只返回输出，不抛错。 */
function runGit({ args = [], cwd } = {}) {
  return new Promise((resolve) => {
    let settled = false;
    let stdout = "";
    let stderr = "";
    const child = spawn("git", args, {
      cwd,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr?.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", () => {
      if (!settled) {
        settled = true;
        resolve({ exitCode: 1, stdout: "", stderr: "" });
      }
    });
    child.on("close", (code) => {
      if (!settled) {
        settled = true;
        resolve({ exitCode: code ?? 1, stdout, stderr });
      }
    });
  });
}

/**
 * 解析目标仓库当前 HEAD 的完整复核 commit SHA（T008）。
 *
 * 契约（contracts/review-evidence-cli.md）：batch/context.json 记录「复核时的 commit
 * SHA」，即目标仓库当前 HEAD；不是交接指针字段，也不取自 --context 的历史提交。
 * 无法解析时返回 { ok: false }，由调用方映射退出码 2（SHA 无法解析，保留旧文件）。
 */
async function resolveCurrentHead(repoRoot) {
  const result = await runGit({ args: ["-C", repoRoot, "rev-parse", "HEAD"] });
  if (result.exitCode !== 0) {
    const detail = String(result.stderr ?? "").trim();
    return {
      ok: false,
      message: `无法解析目标仓库 HEAD 的完整 commit SHA：${detail}`,
    };
  }
  const sha = String(result.stdout ?? "")
    .trim()
    .split(/\r?\n/)[0];
  if (!/^[0-9a-fA-F]{40}$/.test(sha)) {
    return { ok: false, message: `git rev-parse 返回了无法识别的 commit SHA：${sha}` };
  }
  return { ok: true, reviewCommit: sha.toLowerCase() };
}

// ─────────────────────────────────────────────────────────────────────────────
// 审阅输出准备（T007：prepare）
//
// prepare 没有路径参数：命令启动时所在目录（process.cwd()）就是被审位置。只经
// locateWorktreeRoot 从该目录定位 git 工作树根，不做祖先探测、不沿用 capture 的
// --context/batch 探测链路，也绝不回落到脚本所在仓库或当前工作目录顶替。
//
// 定位失败（该目录不属于任何 git 工作树）→ 退出码 2，不创建
// .tmp/wenlab-docs-audit/，不写 .wenlab/review-pointer.json。
//
// 定位成功 → 在该仓库根创建 .tmp/wenlab-docs-audit/output-<yyyyMMddTHHmmss>/
// 及其中的 batch/（先创建输出目录），再调用 evidence-batch 的 writeOutputPointer
// 覆盖写入 .wenlab/review-pointer.json（JSON 只有 output，值为相对仓库根、使用 /、
// 不以 / 开头、不含 .. 的路径）。

/** 输出目录时间戳（本地时间 yyyyMMddTHhmmss，契约固定形式）。 */
function outputDirectoryTimestamp(date = new Date()) {
  const pad = (value) => String(value).padStart(2, "0");
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    "T",
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
  ].join("");
}

/**
 * prepare：创建审阅输出目录与 batch/ 并覆盖写入交接指针。
 *
 * @param {object} [input]
 * @param {string} [input.startDirectory] 被审位置（默认命令启动时所在目录）。
 * @returns {Promise<object>} { exitCode, message?, repoRoot?, outputDir?,
 *   batchDir?, outputValue?, pointerPath? }；exitCode 0 = 成功，2 = 目标不是
 *   git 工作树或目录/指针写入失败（不创建任何目录，不改写指针）。
 */
export async function prepareReviewOutput({ startDirectory = process.cwd() } = {}) {
  const start = path.resolve(String(startDirectory ?? process.cwd()));
  const located = await locateWorktreeRoot(start);
  if (!located.inGit || !located.root) {
    return {
      exitCode: 2,
      message: `目标不是 git 工作树：${start}（prepare 只从被审文档所在目录定位，不回落到当前工作目录或脚本所在仓库）`,
    };
  }
  const repoRoot = located.root;
  const stamp = outputDirectoryTimestamp();
  const outputValue = `.tmp/wenlab-docs-audit/output-${stamp}`;
  const outputDir = path.join(repoRoot, ".tmp", "wenlab-docs-audit", `output-${stamp}`);

  // 先创建输出目录（含 batch/），再写指针；指针写入前目录必须已经存在。
  try {
    await fs.mkdir(path.join(outputDir, "batch"), { recursive: true });
  } catch (failure) {
    return {
      exitCode: 2,
      message: `无法创建审阅输出目录：${outputDir}（${failure instanceof Error ? failure.message : String(failure)}）`,
    };
  }

  const written = await writeOutputPointer(repoRoot, outputValue);
  if (!written.ok) {
    return {
      exitCode: 2,
      message: `交接指针写入失败：${written.reason ?? ""}`.trim(),
    };
  }

  return {
    exitCode: 0,
    repoRoot,
    outputDir,
    batchDir: path.join(outputDir, "batch"),
    outputValue,
    pointerPath: written.pointerPath,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 采集工作流（T008：指针版）
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 采集：从命令启动目录定位目标 git 仓库并读取其交接指针
 * `.wenlab/review-pointer.json`，指针合法时只在指针所指输出目录的 batch/ 写入
 * 三个固定产物：
 *   original.md（与 --report 文件逐字节相同，含历史标题严重度如 P1）、
 *   work.md（按 review-markdown 契约生成的同一批内容质量问题工作稿：省略标题
 *   旧严重度、保留原编号与四个问题字段、分配稳定 itemId、附加工具与人工占位
 *   字段，原文证据中的 P0/P1 原样保留）、
 *   context.json（保留 --context 可核验内容并写入目标仓库当前 HEAD 的复核
 *   commit SHA；不是交接指针）。
 *
 * 退出码（contracts/review-evidence-cli.md）：
 *   0 = 完成（新建或复用相同原稿）；
 *   1 = 指针不合约定（缺失、绝对路径、额外字段、含 ..、目录不存在或形式不符），
 *       不改写指针、不改写目标文档、不创建输出目录；
 *   2 = 目标不是 git 仓库、无法读取原报告/上下文、上下文不是对象、HEAD SHA 无法
 *       解析，或原稿字节不同拒绝覆盖 batch/original.md（保留旧字节）。
 *
 * 产物只写指针所指输出目录，名称白名单与路径边界由 evidence-store 的输出目录
 * 原语强制。不创建、不改写 .wenlab/review-pointer.json；不改写调用方已写好的
 * audit-input.md；不生成 report.md 或 review-summary.md。
 *
 * @param {object} input
 * @param {string} input.report 原始报告文件路径（--report，CLI 已校验存在）。
 * @param {string|object} [input.context] 来源上下文文件路径或已解析对象（--context）。
 * @param {string} [input.startDirectory] 命令启动目录（默认 process.cwd()）。
 * @returns {Promise<object>} 采集结果 { exitCode, conflict?, reused?, message?,
 *           repoRoot?, outputDir?, batchDir?, reviewCommit?, originalDigest?,
 *           draftDigest?, itemCount?, originalPath?, workPath?, contextPath?,
 *           keptDigest? }。
 */
export async function captureReviewEvidence({ report, context, startDirectory = process.cwd() } = {}) {
  const failure = (exitCode, message, extra = {}) => ({
    exitCode,
    conflict: false,
    reused: false,
    message,
    ...extra,
  });

  // 1) 目标仓库：只从命令启动目录用 locateWorktreeRoot 定位 git 工作树根，不做
  //    祖先探测、不回落到当前工作目录或脚本所在仓库。不是 git 工作树时退出码 2，
  //    不创建任何目录。
  const start = path.resolve(String(startDirectory ?? process.cwd()));
  const located = await locateWorktreeRoot(start);
  if (!located.inGit || !located.root) {
    return failure(
      2,
      `目标不是 git 工作树：${start}（capture 只从命令启动目录定位 git 仓库，不回落到当前工作目录或脚本所在仓库）`
    );
  }
  const repoRoot = located.root;

  // 2) 交接指针：读取并校验该仓库的 .wenlab/review-pointer.json（evidence-batch 的
  //    readOutputPointer，严格只读）。指针缺失、绝对路径、额外字段、含 ..、目录
  //    不存在或形式不符 → 退出码 1；不改写指针、不改写目标文档、不创建输出目录。
  const pointer = await readOutputPointer(repoRoot);
  if (!pointer.ok) {
    return failure(pointer.exitCode, pointer.reason, { repoRoot });
  }
  const outputDir = pointer.outputDir;
  const batchDir = path.join(outputDir, "batch");

  // 3) 原始报告字节与来源上下文（--report / --context 为 CLI 已校验存在的输入文件）。
  if (typeof report !== "string" || report.trim() === "") {
    return failure(2, "采集需要 report（原始报告路径）");
  }
  let rawBytes;
  try {
    rawBytes = await fs.readFile(path.resolve(report));
  } catch (readFailure) {
    return failure(
      2,
      `无法读取原报告：${report}（${readFailure instanceof Error ? readFailure.message : String(readFailure)}）`
    );
  }
  const originalDigest = versionOf(rawBytes);
  const text = rawBytes.toString("utf8").replace(/^\uFEFF/, "");

  let contextData = context;
  if (typeof context === "string") {
    const parsedContext = await readJsonFile(path.resolve(context));
    if (parsedContext === null) {
      return failure(2, `无法读取来源上下文：${context}（缺失、不可解析或不是对象）`);
    }
    contextData = parsedContext;
  }
  if (contextData === null || typeof contextData !== "object" || Array.isArray(contextData)) {
    return failure(2, "来源上下文必须是对象（文件路径或已解析对象）");
  }

  // 4) 目标仓库当前 HEAD 的复核 commit SHA：无法解析 → 退出码 2，保留旧文件。
  const head = await resolveCurrentHead(repoRoot);
  if (!head.ok) {
    return failure(2, head.message, { repoRoot, batchDir });
  }
  const reviewCommit = head.reviewCommit;

  // 5) 生成工作稿：同一批内容质量问题，标题省略旧严重度、保留原编号与四个问题
  //    字段、附人工复核与人工说明占位；原文证据中的 P0/P1 原样保留。
  const scanned = scanReviewMarkdown(text);
  const itemMeta = assignItemMetadata(contextData, scanned, text);
  const draft = buildWorkingDraft(text, {
    items: itemMeta.map((meta) => ({ itemId: meta.itemId, modelSource: meta.modelSource })),
    runId: "run",
  });
  const draftDigest = versionOf(draft.lf);

  // 6) 只在指针所指输出目录的 batch/ 写入三个固定产物。batch/original.md 有防覆盖
  //    保护：相同字节直接复用；已存在不同字节时拒绝覆盖（EVIDENCE_ORIGINAL_CONFLICT），
  //    保留旧字节且不再写 work.md / context.json。
  let originalResult;
  try {
    originalResult = await writeOutputFile({
      outputDir,
      name: OUTPUT_ORIGINAL_NAME,
      data: rawBytes,
    });
  } catch (writeFailure) {
    if (writeFailure instanceof EvidenceStoreError && writeFailure.code === "EVIDENCE_ORIGINAL_CONFLICT") {
      const kept = await readOutputFile({ outputDir, name: OUTPUT_ORIGINAL_NAME });
      const keptDigest = kept ? versionOf(kept) : "";
      return {
        exitCode: 2,
        conflict: true,
        reused: true,
        batchDir,
        repoRoot,
        outputDir,
        originalDigest,
        keptDigest,
        message: `同一批次目录已保存不同原稿，拒绝覆盖已保存版本（已保存 ${keptDigest}，本次 ${originalDigest}）`,
      };
    }
    throw writeFailure;
  }

  const workResult = await writeOutputFile({
    outputDir,
    name: OUTPUT_WORK_NAME,
    data: draft.lf,
  });
  const contextResult = await writeOutputFile({
    outputDir,
    name: OUTPUT_CONTEXT_NAME,
    data: `${JSON.stringify({ ...contextData, repoRoot, reviewCommit }, null, 2)}\n`,
  });

  return {
    exitCode: 0,
    conflict: false,
    reused: originalResult.reused === true,
    batchDir,
    repoRoot,
    outputDir,
    reviewCommit,
    originalDigest,
    draftDigest,
    itemCount: itemMeta.length,
    originalPath: originalResult.path,
    workPath: workResult.path,
    contextPath: contextResult.path,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 只读工作稿校验工作流
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 依据批次目录重放采集时分配的条目元数据与期望工作稿（与 captureReviewEvidence
 * 同源、同算法），供「登记 ID」「生成字段改写」的比对基线使用。只读计算，不落盘。
 */
function deriveExpectedDraft(contextData, originalText) {
  const scanned = scanReviewMarkdown(originalText);
  const itemMeta = assignItemMetadata(contextData, scanned, originalText);
  const expected = buildWorkingDraft(originalText, {
    items: itemMeta.map((meta) => ({ itemId: meta.itemId, modelSource: meta.modelSource })),
    runId: "run",
  });
  return {
    lf: expected.lf,
    itemIds: new Set(itemMeta.map((meta) => meta.itemId)),
    itemCount: itemMeta.length,
  };
}

/**
 * 只读校验工作稿：无路径参数，只从命令启动目录定位目标 git 仓库并读取其交接
 * 指针 `.wenlab/review-pointer.json`，工作稿固定取指针所指输出目录下的
 * `batch/work.md`；同批次目录必须已有 original.md 与 context.json，用于重放期望
 * 工作稿作登记 ID 与生成字段基线。校验定位字段缺失、占位未填、生成字段改写、
 * 编号冲突、复制 ID 与来源版本不符。
 *
 * 契约（contracts/review-evidence-cli.md 与 review-markdown.md）：
 *   - 不是 git 工作树 → 退出码 2，不创建目录、不回落到其他仓库；
 *   - 指针不合约定 → 退出码 1，不写任何文件；
 *   - 批次结构错误（original.md / context.json 缺失或不可解析）→ 退出码 2；
 *   - 工作稿仍是斜杠星占位、空白或缺失 → 该项待填写（退出码 1）；人工复核只接受
 *     确认缺陷、确认误报、证据不足、范围外；四个原字段没有实质改写时人工说明可
 *     留空，实质改写了结论、依据、证据或建议却没填说明 → 退出码 1。
 *
 * 严格只读：不读目标仓库 git 差异、不写对账留存，也绝不创建或改写 reconcile.json，
 * 不改写 audit-input.md、original.md、work.md。
 *
 * @param {object} [input]
 * @param {string} [input.startDirectory] 命令启动目录（默认 process.cwd()）。
 * @param {string} [input.draft] 兼容调用面：非空时跳过仓库定位与指针读取，把该
 *        work.md 绝对路径的父目录当作批次目录（尚未重写的 evidence-reconcile 仍以
 *        { draft } 调用本函数；T009 命令面不再传该参数）。
 * @returns {Promise<object>} { exitCode, issues, gaps, summary, digest, newlineStyle }；
 *           exitCode 0 = 通过，1 = 存在阻塞问题，2 = 输入或批次结构错误（保留旧状态）。
 */
export async function validateWorkingDraft({ draft, startDirectory = process.cwd() } = {}) {
  const failureResult = (exitCode, reason, extra = {}) => ({
    exitCode,
    issues: [],
    gaps: [],
    summary: { reason },
    digest: null,
    newlineStyle: null,
    ...extra,
  });

  // 1) 目标仓库与工作稿路径：优先兼容调用面给出的 --draft 绝对路径（父目录即批次
  //    目录）；否则从命令启动目录定位 git 工作树根，读取交接指针并取指针下
  //    batch/work.md。不是 git 工作树 → 退出码 2；指针不合约定 → 退出码 1。
  let batchDir = "";
  let draftPath = "";
  if (typeof draft === "string" && draft.trim() !== "") {
    draftPath = path.resolve(draft);
    batchDir = path.dirname(draftPath);
  } else {
    const start = path.resolve(String(startDirectory ?? process.cwd()));
    const located = await locateWorktreeRoot(start);
    if (!located.inGit || !located.root) {
      return failureResult(
        2,
        `目标不是 git 工作树：${start}（validate 只从命令启动目录定位 git 仓库，不回落到其他仓库）`
      );
    }
    const repoRoot = located.root;
    const pointer = await readOutputPointer(repoRoot);
    if (!pointer.ok) {
      return failureResult(pointer.exitCode, pointer.reason, { repoRoot });
    }
    batchDir = path.join(pointer.outputDir, OUTPUT_BATCH_DIR);
    draftPath = path.join(batchDir, WORK_FILE_NAME);
  }
  const outputDir = path.dirname(batchDir);

  // 2) 批次结构：同目录必须已有 original.md 与 context.json；缺失属结构错误（退出码 2）。
  let originalBytes;
  try {
    originalBytes = await readOutputFile({ outputDir, name: OUTPUT_ORIGINAL_NAME });
  } catch (failure) {
    return failureResult(
      2,
      `无法读取批次原始稿 original.md：${batchDir}（${failure instanceof Error ? failure.message : String(failure)}）`
    );
  }
  if (originalBytes === null) {
    return failureResult(2, `批次目录缺少 original.md：${batchDir}`);
  }
  let contextBytes;
  try {
    contextBytes = await readOutputFile({ outputDir, name: OUTPUT_CONTEXT_NAME });
  } catch (failure) {
    return failureResult(
      2,
      `无法读取批次上下文 context.json：${batchDir}（${failure instanceof Error ? failure.message : String(failure)}）`
    );
  }
  if (contextBytes === null) {
    return failureResult(2, `批次目录缺少 context.json：${batchDir}`);
  }
  let contextData;
  try {
    contextData = JSON.parse(contextBytes.toString("utf8").replace(/^\uFEFF/, ""));
  } catch {
    contextData = null;
  }
  if (contextData === null || typeof contextData !== "object" || Array.isArray(contextData)) {
    return failureResult(2, `批次目录缺少或无法解析 context.json：${batchDir}`);
  }
  const originalText = originalBytes.toString("utf8").replace(/^\uFEFF/, "");

  // 3) 由 original.md 与 context.json 重放期望工作稿：登记 ID 与生成字段的比对基线。
  let expected;
  try {
    expected = deriveExpectedDraft(contextData, originalText);
  } catch (failure) {
    return failureResult(
      2,
      `无法依据 original.md 与 context.json 生成期望工作稿：${failure instanceof Error ? failure.message : String(failure)}`
    );
  }

  // 4) 工作稿 batch/work.md：缺失或读取失败属输入错误（退出码 2，保留旧状态）。
  let rawBytes;
  try {
    rawBytes = await fs.readFile(draftPath);
  } catch (failure) {
    return failureResult(
      2,
      `无法读取工作稿：${draftPath}（${failure instanceof Error ? failure.message : String(failure)}）`
    );
  }
  const draftText = rawBytes.toString("utf8").replace(/^\uFEFF/, "");
  const digest = versionOf(rawBytes);
  let scanned;
  try {
    scanned = scanReviewMarkdown(draftText);
  } catch (failure) {
    return { ...failureResult(2, `工作稿解析失败：${failure.message}`), digest };
  }

  const issues = [];
  const gaps = [];
  const numberRefs = new Map();

  for (let index = 0; index < scanned.items.length; index += 1) {
    const draftItem = scanned.items[index];
    const line = draftItem.startLine + 1;

    // 编号冲突：多个条目共享同一显示编号。
    if (draftItem.number) {
      const refs = numberRefs.get(draftItem.number) ?? [];
      refs.push(draftItem.ref);
      numberRefs.set(draftItem.number, refs);
    }

    // 字段缺失：四个原问题字段与两个工具字段缺一即报（人工字段由占位规则覆盖）。
    for (const label of [...CANONICAL_FIELDS, ...TOOL_FIELDS]) {
      if (fieldValue(draftItem, label) === "") {
        issues.push({
          code: "MISSING_FIELD",
          ref: draftItem.ref,
          field: label,
          line,
          detail: `字段缺失：${label}`,
        });
      }
    }

    // 非阻塞来源缺口：未核验/未知的来源保留为证据但不阻止常规校验通过，
    // 也不把未核验来源计为已核验模型。
    const modelSource = fieldValue(draftItem, "模型来源");
    if (modelSource !== "" && modelSource !== UNKNOWN_MODEL_LABEL) {
      const parsed = parseModelSourceText(modelSource);
      const legacyStatus = /未审阅|未核验|待核验|已核验|实际运行|派发记录|模型自述/.test(modelSource);
      if (parsed.verification === "unverified" && legacyStatus) {
        gaps.push({
          code: PROVENANCE_GAPS.unverified,
          ref: draftItem.ref,
          line,
          detail: "模型来源仍带有核验状态或运行定语，字段只应保留模型全称与思考强度",
        });
      } else if (parsed.verification === "unknown") {
        gaps.push({
          code: PROVENANCE_GAPS.unknown,
          ref: draftItem.ref,
          line,
          detail: "模型来源无法取得运行模型全称",
        });
      }
    } else if (modelSource === UNKNOWN_MODEL_LABEL) {
      gaps.push({
        code: PROVENANCE_GAPS.unknown,
        ref: draftItem.ref,
        line,
        detail: "模型来源为未知模型",
      });
    }
  }

  // 编号冲突汇总：被多个条目复用的显示编号逐号报告一次。
  for (const [number, refs] of numberRefs) {
    if (refs.length > 1) {
      issues.push({
        code: "NUMBER_CONFLICT",
        ref: refs[0],
        field: "编号",
        line: null,
        detail: `编号冲突：${number} 同时用于 ${refs.length} 个条目（${refs.join("、")}）`,
      });
    }
  }

  // 人工字段、登记 ID、生成字段改写、改写说明、整项删除与围栏/正文 /*…*/ 保真的
  // 定向校验（基线为批次目录重放的期望工作稿；围栏与正文里的普通 /*…*/ 不作为借项）。
  const contractCheck = draftIssues({
    draftText,
    expectedText: expected.lf,
    registeredItemIds: expected.itemIds,
  });
  issues.push(...contractCheck.issues);

  // 复制冲突 ID：跨条目复用同一「审阅条目标识」。
  issues.push(...duplicateItemIdIssues({ draftItems: scanned.items }));

  const issueByCode = {};
  for (const issue of issues) {
    issueByCode[issue.code] = (issueByCode[issue.code] ?? 0) + 1;
  }
  const gapByCode = {};
  for (const gap of gaps) {
    gapByCode[gap.code] = (gapByCode[gap.code] ?? 0) + 1;
  }

  return {
    exitCode: issues.length > 0 ? 1 : 0,
    issues,
    gaps,
    digest,
    newlineStyle: scanned.newlineStyle,
    summary: {
      digest,
      newlineStyle: scanned.newlineStyle,
      batchDir,
      draftPath,
      originalDigest: versionOf(originalBytes),
      expectedDigest: versionOf(expected.lf),
      expectedItemCount: expected.itemCount,
      itemCount: scanned.items.length,
      issueCount: issues.length,
      issueByCode,
      gapCount: gaps.length,
      gapByCode,
    },
  };
}

/**
 * 把校验结果格式化为可定位的诊断文本（供命令入口输出）。
 * 包含摘要、逐条诊断与退出码结论，不写任何文件。
 */
export function formatValidateResult(result) {
  const lines = [];
  if (result.summary?.reason) {
    lines.push(`validate: ${result.summary.reason}`);
    lines.push(
      result.exitCode === 1
        ? "result: FAIL（1），工作稿或批次目录不符合约定，未写入任何产物"
        : "result: ERROR（2）"
    );
    return lines.join("\n");
  }
  lines.push(
    `validate: ${result.summary.itemCount} items、${result.issues.length} issues、${result.gaps.length} gaps（newline ${result.summary.newlineStyle}）`
  );
  lines.push(
    `  digest: ${result.digest}；批次：${result.summary.batchDir}（期望基线 ${result.summary.expectedItemCount} 项，original ${result.summary.originalDigest}）`
  );
  for (const issue of result.issues) {
    const where = issue.line ? `（第 ${issue.line} 行）` : "";
    lines.push(
      `  [${issue.ref}] 字段 ${issue.field ?? "—"}${where}：${issue.detail}（${issue.code}）`
    );
  }
  for (const gap of result.gaps) {
    lines.push(`  note [${gap.ref}]：${gap.detail}（${gap.code}）`);
  }
  lines.push(
    result.exitCode === 0
      ? "result: PASS（0），只读校验通过，可保存工作稿（不写 reconcile.json）"
      : `result: FAIL（${result.exitCode}），存在待补字段或处置缺口，未写 reconcile.json`
  );
  return lines.join("\n");
}
