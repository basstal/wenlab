// src/review/evidence-workflow.mjs — T006/T007（003-retain-case-evidence，Phase 3 / US1）
// 采集与只读工作稿校验。
//
// 本模块把 evidence-markdown、evidence-provenance、evidence-store 批次原语与
// git-worktree 接入两条命令工作流：
//
//   1. captureReviewEvidence —— 采集（T006 批次版）：在通过目标仓库 git 校验后，
//      只在 --batch 批次目录写入 original.md（原始语义报告逐字节保留）、work.md
//      （省略标题旧严重度、保留原编号与四个问题字段、分配稳定条目 ID、附加工具
//      与人工占位字段）和 context.json（保留原上下文并含可验证的 repoRoot 与
//      复核 reviewCommit SHA）。相同原稿可复用；原稿不同时拒绝覆盖（保留旧文件）。
//      目标仓库不是 git 仓库或复核 SHA 无法解析时返回退出码 2 且不创建批次目录。
//   2. validateWorkingDraft —— 只读工作稿校验（T007 批次版）：只依据 --draft
//      <work.md> 与其所在批次目录工作。--draft 必须是指向已存在 work.md 的绝对
//      路径，父目录即批次目录（evidence-batch 的批次规则，失败退出码 1）；从批次
//      目录读取 original.md 与 context.json（缺失等结构错误退出码 2），由二者重放
//      期望工作稿作登记与生成字段基线，定位占位未填、人工复核取值无效、改写说明
//      未填、生成字段改写、编号冲突、复制冲突 ID 与未经处置的整项删除。不改写
//      任何文件，不写正式产物，绝不创建或改写 reconcile.json。
//
// 命令入口的注册（capture/validate 挂到 src/review-evidence.mjs）属于命令入口，
// 不在本模块实现；本模块只提供入口可调用的确定性工作流函数与退出码判定。
//
// 契约依据（specs/003-retain-case-evidence/）：
//   - contracts/review-evidence-cli.md：capture 参数为 --batch <dir> --report <file>
//     --context <file>，在批次目录写入 original.md、work.md 和 context.json；记录
//     目标仓库当前的复核 SHA；相同原稿可重用，原稿不同时拒绝覆盖；目标仓库不是
//     git 仓库时拒绝；validate 只读检查，不写正式产物。退出码 0/1/2 语义沿用同一契约。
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
import { resolveBatchDirFromDraft } from "./evidence-batch.mjs";
import {
  BATCH_CONTEXT_NAME,
  BATCH_ORIGINAL_NAME,
  BATCH_WORK_NAME,
  EvidenceStoreError,
  createBatchStore,
  readBatchFile,
  toByteView,
  versionOf,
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
 * 优先级（与 data-model.md「问题项」一致，itemId 可为工具分配的稳定 ID 或导入的
 * 原条目标识）：
 *   1. context.items[i] 显式提供的 itemId / modelSource 优先；
 *   2. 单一条目且 context.fixture.demoItemId 存在时，沿用导入的原条目标识；
 *   3. 否则由条目原始内容摘要派生稳定 ID（不由显示编号推导），同内容用 index 消歧。
 *
 * 模型来源文本按证明强度构造（contracts/review-markdown.md「模型来源」）：
 *   派发记录 → 「派发记录 <model>，实际运行待核验」；已核验运行 → 「实际运行
 *   <model>（已核验）」；其余保留空值并记入来源缺口。
 */
function assignItemMetadata(contextData, scanned, text) {
  const contextItems = Array.isArray(contextData?.items) ? contextData.items : [];
  const single = scanned.items.length === 1;
  const demoItemId =
    typeof contextData?.fixture?.demoItemId === "string"
      ? contextData.fixture.demoItemId.trim()
      : "";
  const dispatchModel =
    typeof contextData?.models?.dispatch?.model === "string"
      ? contextData.models.dispatch.model.trim()
      : "";
  const runtimeModel =
    typeof contextData?.models?.runtime?.model === "string"
      ? contextData.models.runtime.model.trim()
      : "";
  const runtimeVerified = contextData?.models?.runtime?.verified === true;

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

    let modelSource =
      typeof ctx.modelSource === "string" && ctx.modelSource.trim() !== ""
        ? ctx.modelSource.trim()
        : "";
    let source = null;
    let model = null;
    let verified = false;
    if (modelSource === "") {
      if (dispatchModel) {
        modelSource = `派发记录 ${dispatchModel}，实际运行待核验`;
        model = dispatchModel;
        source = MODEL_SOURCE_KINDS.dispatchRecord;
      } else if (runtimeModel && runtimeVerified) {
        modelSource = `实际运行 ${runtimeModel}（已核验）`;
        model = runtimeModel;
        source = MODEL_SOURCE_KINDS.runtimeRecord;
        verified = true;
      } else if (runtimeModel) {
        modelSource = `实际运行 ${runtimeModel}（未核验）`;
        model = runtimeModel;
        source = MODEL_SOURCE_KINDS.runtimeRecord;
      }
    } else {
      const parsed = parseModelSourceText(modelSource);
      model = parsed.model;
      source = parsed.source === MODEL_SOURCE_KINDS.unknown ? null : parsed.source;
      verified = parsed.verification === "verified";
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
// 目标仓库与复核 SHA（采集侧，T006）
// ─────────────────────────────────────────────────────────────────────────────

/** 返回第一个非空字符串；全部为空或非字符串时返回空串。 */
function firstNonEmptyString(...values) {
  for (const value of values) {
    if (typeof value === "string" && value.trim() !== "") {
      return value.trim();
    }
  }
  return "";
}

/** 从来源上下文提取调用方显式指定的目标仓库路径（未指定时返回空串）。 */
function explicitRepoPathFromContext(contextData) {
  const target =
    contextData !== null && typeof contextData === "object" && !Array.isArray(contextData)
      ? contextData.target
      : null;
  return firstNonEmptyString(
    contextData?.repoRoot,
    contextData?.projectRoot,
    target?.repoRoot,
    target?.path,
    target?.projectRoot
  );
}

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

/** 从指定目录沿祖先链向上探测最近的 git 工作树根；找不到返回 null。 */
async function probeWorktreeRoot(startDirectory) {
  let current = path.resolve(String(startDirectory ?? process.cwd()));
  while (true) {
    const located = await locateWorktreeRoot(current);
    if (located.inGit && located.root) {
      return located.root;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
}

/**
 * 解析目标仓库与复核 commit SHA（T006）。
 *
 * 目标仓库定位优先级（contracts/review-evidence-cli.md 与任务约束）：
 *   1. --context JSON 中的 repoRoot / projectRoot / target.repoRoot /
 *      target.path 显式指定；该目录不是 git 仓库时直接拒绝（不回落）；
 *   2. 无显式指定时从 --batch 所在位置沿祖先向上探测；
 *   3. 仍未定位且未显式指定非 git 路径时结合 process.cwd()。
 * 定位到的工作树根必须能通过 `git rev-parse --show-toplevel` 验证为 git 仓库。
 *
 * 复核 SHA：context 提供 target.auditedVersion.commit / reviewCommit 时须能在
 * 目标 git 仓库中以 `git rev-parse --verify <sha>^{commit}` 解析为完整 commit
 * SHA；未提供时解析 HEAD 的完整 commit SHA。
 */
async function resolveReviewTarget(contextData, batchDir) {
  const explicit = explicitRepoPathFromContext(contextData);
  let repoRoot = "";
  let repoSource = "";
  if (explicit !== "") {
    const located = await locateWorktreeRoot(explicit);
    if (!located.inGit || !located.root) {
      return { ok: false, message: `--context 指定的目标路径不是 git 仓库：${explicit}` };
    }
    repoRoot = located.root;
    repoSource = "--context";
  } else {
    const probed = await probeWorktreeRoot(batchDir);
    if (probed) {
      repoRoot = probed;
      repoSource = `--batch 所在位置（${path.resolve(batchDir)}）`;
    } else {
      const cwdLocated = await locateWorktreeRoot(process.cwd());
      if (cwdLocated.inGit && cwdLocated.root) {
        repoRoot = cwdLocated.root;
        repoSource = "当前工作目录";
      }
    }
    if (repoRoot === "") {
      return {
        ok: false,
        message: "目标仓库不是 git 仓库：批次目录所在位置与当前工作目录都不在任何 git 仓库内",
      };
    }
  }

  const target =
    contextData !== null && typeof contextData === "object" && !Array.isArray(contextData)
      ? contextData.target
      : null;
  const given = firstNonEmptyString(target?.auditedVersion?.commit, contextData?.reviewCommit);
  const args =
    given === ""
      ? ["-C", repoRoot, "rev-parse", "HEAD"]
      : ["-C", repoRoot, "rev-parse", "--verify", `${given}^{commit}`];
  const result = await runGit({ args });
  if (result.exitCode !== 0) {
    const detail = String(result.stderr ?? "").trim();
    return {
      ok: false,
      message:
        given === ""
          ? `无法解析目标仓库 HEAD 的完整 commit SHA：${detail}`
          : `复核 SHA 无法在目标 git 仓库中解析：${given}${detail !== "" ? `（${detail}）` : ""}`,
    };
  }
  const sha = String(result.stdout ?? "")
    .trim()
    .split(/\r?\n/)[0];
  if (!/^[0-9a-fA-F]{40}$/.test(sha)) {
    return { ok: false, message: `git rev-parse 返回了无法识别的 commit SHA：${sha}` };
  }
  return { ok: true, repoRoot, repoSource, reviewCommit: sha.toLowerCase() };
}

// ─────────────────────────────────────────────────────────────────────────────
// 采集工作流（T006：批次目录版）
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 采集：在通过 git 校验后，只在 --batch 批次目录写入三个固定产物
 *   original.md（原始语义报告逐字节保留，含历史标题严重度如 P1）、work.md
 *   （按 review-markdown 契约生成的工作稿：省略标题旧严重度、保留原编号与
 *   四个问题字段、分配稳定 itemId、附加工具与人工占位字段）、context.json
 *   （保留原上下文信息并含可验证的 repoRoot 与复核 reviewCommit SHA）。
 *
 * 目标仓库不是 git 仓库、或复核 SHA 无法在目标 git 仓库中解析时，返回
 * exitCode 2 且不创建或污染批次目录。相同原稿重复执行可复用；原稿不同时
 * 拒绝覆盖已有 original.md（exitCode 2）并保留旧文件。产物只写批次目录，
 * 名称白名单与路径边界由 evidence-store 的批次原语强制。
 *
 * @param {object} input
 * @param {string} input.batch 批次目录（--batch；允许尚不存在，git 校验通过后按需创建）。
 * @param {string} [input.report] 原始报告文件路径（与 reportText 二选一）。
 * @param {string} [input.reportText] 直接提供的原始报告文本（与 report 二选一）。
 * @param {string|object} [input.context] 来源上下文文件路径或已解析对象。
 * @returns {Promise<object>} 采集结果 { exitCode, conflict?, reused?, message?,
 *           batchDir?, repoRoot?, reviewCommit?, originalDigest?, draftDigest?,
 *           itemCount?, originalPath?, workPath?, contextPath?, keptDigest? }。
 *           exitCode 0 = 采集完成（新建或复用）；2 = 目标仓库非 git / 复核
 *           SHA 无法解析 / 原稿不同拒绝覆盖（保留旧文件）。
 */
export async function captureReviewEvidence({ batch, report, reportText, context } = {}) {
  const batchDir = path.resolve(String(batch ?? ""));
  if (String(batch ?? "").trim() === "") {
    throw new WorkflowError("采集需要 --batch（批次目录）", {
      code: "EVIDENCE_WORKFLOW_INPUT",
    });
  }
  let batchStat = null;
  try {
    batchStat = await fs.stat(batchDir);
  } catch {
    // --batch 允许尚不存在：git 校验通过后再按需创建。
  }
  if (batchStat && !batchStat.isDirectory()) {
    throw new WorkflowError(`指定的批次目录不是目录：${batchDir}`, {
      code: "EVIDENCE_WORKFLOW_INPUT",
      target: batchDir,
    });
  }

  let rawBytes;
  let text;
  if (reportText !== undefined && reportText !== null) {
    rawBytes = toByteView(reportText);
    text = String(reportText);
  } else {
    if (typeof report !== "string" || report.trim() === "") {
      throw new WorkflowError("采集需要 report（原始报告路径）或 reportText（原始文本）", {
        code: "EVIDENCE_WORKFLOW_INPUT",
      });
    }
    let loaded;
    try {
      loaded = await fs.readFile(path.resolve(report));
    } catch (failure) {
      throw new WorkflowError(`无法读取原报告：${report}（${failure.message}）`, {
        code: "EVIDENCE_WORKFLOW_READ",
        target: report,
      });
    }
    rawBytes = loaded;
    text = loaded.toString("utf8").replace(/^\uFEFF/, "");
  }
  const originalDigest = versionOf(rawBytes);

  let contextData = context;
  if (typeof context === "string") {
    const parsedContext = await readJsonFile(path.resolve(context));
    if (parsedContext === null) {
      throw new WorkflowError(`无法读取来源上下文：${context}`, {
        code: "EVIDENCE_WORKFLOW_CONTEXT",
        target: context,
      });
    }
    contextData = parsedContext;
  }
  if (contextData === null || typeof contextData !== "object" || Array.isArray(contextData)) {
    throw new WorkflowError("来源上下文必须是对象（文件路径或已解析对象）", {
      code: "EVIDENCE_WORKFLOW_CONTEXT",
    });
  }

  // 目标仓库与复核 SHA 校验先于任何批次目录写入：失败时退出码 2 且不创建批次目录。
  const reviewTarget = await resolveReviewTarget(contextData, batchDir);
  if (!reviewTarget.ok) {
    return {
      exitCode: 2,
      conflict: false,
      reused: false,
      message: reviewTarget.message,
      batchDir,
    };
  }

  const scanned = scanReviewMarkdown(text);
  const itemMeta = assignItemMetadata(contextData, scanned, text);
  const draft = buildWorkingDraft(text, {
    items: itemMeta.map((meta) => ({ itemId: meta.itemId, modelSource: meta.modelSource })),
    runId: "run",
  });
  const draftDigest = versionOf(draft.lf);

  const store = await createBatchStore(batchDir);
  let originalResult;
  try {
    originalResult = await store.writeFile({ fileName: BATCH_ORIGINAL_NAME, data: rawBytes });
  } catch (failure) {
    if (failure instanceof EvidenceStoreError && failure.code === "EVIDENCE_ORIGINAL_CONFLICT") {
      const kept = await readBatchFile({ batchDir, fileName: BATCH_ORIGINAL_NAME });
      const keptDigest = kept ? versionOf(kept) : "";
      return {
        exitCode: 2,
        conflict: true,
        reused: true,
        batchDir,
        originalDigest,
        keptDigest,
        message: `同一批次目录已保存不同原稿，拒绝覆盖已保存版本（已保存 ${keptDigest}，本次 ${originalDigest}）`,
      };
    }
    throw failure;
  }

  const workResult = await store.writeFile({ fileName: BATCH_WORK_NAME, data: draft.lf });
  const outputContext = {
    ...contextData,
    repoRoot: reviewTarget.repoRoot,
    reviewCommit: reviewTarget.reviewCommit,
  };
  await store.writeFile({
    fileName: BATCH_CONTEXT_NAME,
    data: `${JSON.stringify(outputContext, null, 2)}\n`,
  });

  return {
    exitCode: 0,
    conflict: false,
    reused: originalResult.reused === true,
    batchDir,
    repoRoot: reviewTarget.repoRoot,
    reviewCommit: reviewTarget.reviewCommit,
    originalDigest,
    draftDigest,
    itemCount: itemMeta.length,
    originalPath: store.resolveBatchPath(BATCH_ORIGINAL_NAME),
    workPath: workResult.path,
    contextPath: store.resolveBatchPath(BATCH_CONTEXT_NAME),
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
 * 只读校验工作稿：只依据 `--draft <work.md>` 与其所在批次目录，定位字段缺失、
 * 占位未填、生成字段改写、编号冲突、复制 ID 与来源版本不符。
 *
 * 输入约定（contracts/review-evidence-cli.md 与 evidence-batch）：
 *   - `--draft` 必须是已存在的 work.md 绝对路径，父目录即批次目录；文件名不是
 *     work.md、路径不存在或相对路径 → 退出码 1；
 *   - 批次目录必须已有 original.md 与 context.json（data-model「批次目录」固定
 *     包含）；原稿缺失等结构错误 → 退出码 2。
 *
 * 阻塞问题（issue，任一存在 → 退出码 1）：
 *   PLACEHOLDER_UNFILLED / INVALID_REVIEW_ENUM / EXPLANATION_REQUIRED /
 *   MISSING_ITEM_ID / UNKNOWN_ITEM_ID / GENERATED_FIELD_CHANGED /
 *   SOURCE_VERSION_MISMATCH / DUPLICATE_FIELD / DUPLICATE_ITEM_ID /
 *   MISSING_FIELD / NUMBER_CONFLICT / ITEM_REMOVED_PENDING_REVIEW。
 *
 * 非阻塞缺口（gap，只展示不计退出码）：模型来源未核验/未知（PROVENANCE_GAPS）。
 * 未核验的来源只在诊断中显示，不并入已核验模型。
 *
 * 严格只读：不读目标仓库 git 差异、不写正式产物，也绝不创建或改写 reconcile.json。
 *
 * @param {object} input
 * @param {string} input.draft 工作稿文件路径（--draft <work.md>）。
 * @returns {Promise<object>} { exitCode, issues, gaps, summary }；exitCode 0 = 通过，
 *           1 = 存在阻塞问题，2 = 输入或批次结构错误（保留旧状态）。
 */
export async function validateWorkingDraft({ draft } = {}) {
  const failureResult = (exitCode, reason, extra = {}) => ({
    exitCode,
    issues: [],
    gaps: [],
    summary: { reason },
    digest: null,
    newlineStyle: null,
    ...extra,
  });

  if (typeof draft !== "string" || draft.trim() === "") {
    return failureResult(2, "缺少工作稿路径（--draft）");
  }

  // 批次目录规则：--draft 必须是指向已存在 work.md 的绝对路径，父目录即批次目录。
  const batch = await resolveBatchDirFromDraft(draft);
  if (!batch.ok) {
    return failureResult(batch.exitCode ?? 1, batch.reason, {
      batchCode: batch.code,
    });
  }
  const batchDir = path.resolve(batch.batchDir);
  const draftPath = path.resolve(batch.draftPath);

  // 批次结构：同目录必须已有 original.md 与 context.json；缺失属结构错误（退出码 2）。
  let originalBytes;
  try {
    originalBytes = await readBatchFile({ batchDir, fileName: BATCH_ORIGINAL_NAME });
  } catch (failure) {
    return failureResult(
      2,
      `无法读取批次原始稿 original.md：${batchDir}（${failure instanceof Error ? failure.message : String(failure)}）`
    );
  }
  if (originalBytes === null) {
    return failureResult(2, `批次目录缺少 original.md：${batchDir}`);
  }
  const contextData = await readJsonFile(path.join(batchDir, BATCH_CONTEXT_NAME));
  if (contextData === null || typeof contextData !== "object" || Array.isArray(contextData)) {
    return failureResult(2, `批次目录缺少或无法解析 context.json：${batchDir}`);
  }
  const originalText = originalBytes.toString("utf8").replace(/^\uFEFF/, "");

  // 由 original.md 与 context.json 重放期望工作稿：登记 ID 与生成字段的比对基线。
  let expected;
  try {
    expected = deriveExpectedDraft(contextData, originalText);
  } catch (failure) {
    return failureResult(
      2,
      `无法依据 original.md 与 context.json 生成期望工作稿：${failure instanceof Error ? failure.message : String(failure)}`
    );
  }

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
    if (modelSource !== "") {
      const parsed = parseModelSourceText(modelSource);
      if (parsed.verification === "unverified") {
        gaps.push({
          code: PROVENANCE_GAPS.unverified,
          ref: draftItem.ref,
          line,
          detail: "模型来源未核验（派发记录或模型自述仅作为证据保留，不计入已确认模型统计）",
        });
      } else if (parsed.verification === "unknown") {
        gaps.push({
          code: PROVENANCE_GAPS.unknown,
          ref: draftItem.ref,
          line,
          detail: "模型来源无法核实或缺少运行证据",
        });
      }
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
