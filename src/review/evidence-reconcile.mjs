// src/review/evidence-reconcile.mjs — T013（003-retain-case-evidence）逐项对账与留痕。
//
// 本模块实现 reconcile 工作流：逐项比较原稿、前一工作稿与当前输入（候选工作稿，
// 即“当前提交”的审阅视图），结合调用方提供的既有变更材料（--changes）计算正文
// 修复证据、可复用缺陷与案例归因，生成：
//   - 留痕（trace）：无人工待填字段，绑定轮次与各版本摘要，同一输入不重复写事件；
//   - 待处理清单（todos）：缺项、证据不足、暂缓、重复追溯待核对、整项移除、疑似
//     漏报等仅记录、不阻塞 reconcile 本身；
//   - 候选案例草稿（case draft）：确认误报、确认漏报、可复用缺陷须关联或建立案例，
//     其余判定记录无需新建案例的理由；案例草稿唯一人工占位为「## 回归结果」。
//
// 命令体契约（contracts/review-evidence-cli.md）：
//   reconcile --root <dir> --draft <file> [--changes <file>]
//   从原稿、当前输入及前一工作稿版本生成留痕、待处理清单和候选案例草稿。变更引用
//   来自既有材料。解析失败或证据缺失时仍可列出待办，不覆盖原稿或前一版已核验结果。
//   每次落盘绑定实际输入摘要；同一轮次、同一输入及同一证据重复提交时重用结果。
//
// 数据模型（data-model.md「留痕」「问题项」）：
//   记录原稿、前一工作稿、候选工作稿及上下文摘要；同一输入不重复写事件；无人工
//   字段；缺项指回工作稿；正文修复状态需证据；稳定 ID 由内容或原条目标识认定，
//   匹配不确定保留待核对。
//
// 自动产物契约（contracts/review-markdown.md「自动产物及案例字段」）：
//   留痕由原始快照、前一工作稿及实际输入计算，记录各版本、条目 ID、原始和改写
//   内容、人工复核及理由，关联可核验的文档变更和模型运行；无占位字段。案例草稿
//   唯一人工占位放在「## 回归结果」下。
//
// T014 范围（本文件内已实现）：
//   接入实际 Git 差异、文档版本及修订关联：collectGitVerification 在既有变更
//   材料之外解析 base/candidate 版本对象、读取对应文档内容并比较真实差异，
//   识别绕过技能直接修改与对账后再次编辑（unprocessedChanges），并核验材料中
//   声称的变更是否真实存在。computeBodyFix / computeReusable 据此把「正文已修
//   复」仅判给有实际差异证据的文档，缺乏足够修复证据时保持待核对。识别实质
//   改写（isSubstantiveRewrite）与拆合对应关系（detectItemSplitMerge）。
//   正文修复只影响 bodyFix 状态，不改变旧版已确认的误报或缺陷判定（disposition
//   由人工复核派生，事件追加不改历史）。保留 T013 生成的 trace 结构不变，
//   T014 只增加可核验字段。
//
// T025 范围（本文件内，依赖 T023 案例模型与 T024 归因）：
//   接入案例检索、重复合并及新证据追加（FR-004/FR-012，data-model「案例」）：
//   - 案例检索：materializeCaseDrafts 在既有变更材料（changes.cases）之外，经
//     evidence-cases 的集案例注册表（collectCasesUnderRoot）与 findCases 按
//     条目标识/轮次/引用/文档检索既有案例，命中即关联并复用，不重复建立案例；
//   - 重复合并：对检索命中并判定为同一案例的条目标记 mergedIntoExisting，合并
//     进既有案例（保留原 caseId 与已填「回归结果」），而不是新建案例草稿；
//   - 新证据追加：appendCaseEvidence 读取既有案例草稿（保留唯一人工字段），
//     把本轮对账证据作为事件追加、重建影响范围并重新渲染写回，历史证据保留；
//   - 归因：attributeCase（T024）从变更的规范/技能/路由文档推导修订落点与影响
//     范围，记入新建案例草稿与留痕；判别输入不足时标记缺项并保持开放，不自动
//     写规范。案例注册表不可用或追加失败时回退为仅关联，绝不阻塞对账。
//
// 无新增依赖：仅使用 Node.js 标准库与本仓库既有模块（evidence-cases 与
// evidence-attribution 为仓库内既有模块，单向解耦，不构成循环依赖）。

import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { validateHandoffPointer } from "./evidence-batch.mjs";
import {
  BATCH_CONTEXT_NAME,
  BATCH_ORIGINAL_NAME,
  BATCH_RECONCILE_NAME,
  BATCH_TRACE_NAME,
  ensureBatchCaseDir,
  readBatchCaseFile,
  readBatchFile,
  versionOf,
  writeBatchCaseFile,
  writeBatchFile,
} from "./evidence-store.mjs";
import {
  CANONICAL_FIELDS,
  classifyItemAction,
  fieldValue,
  isUnfilledPlaceholder,
  isValidReviewValue,
  noteSignalsAction,
  scanReviewMarkdown,
  stripSeverityTitle,
} from "./evidence-markdown.mjs";
import { parseModelSourceText } from "./evidence-provenance.mjs";
import { buildItemMapping, normalizeCaseId } from "./evidence-identity.mjs";
import { locateWorktreeRoot } from "../core/git-worktree.mjs";
import {
  WORK_FILE_NAME,
  CAPTURE_RECORD_NAME,
  CONTEXT_SNAPSHOT_NAME,
  validateWorkingDraft,
} from "./evidence-workflow.mjs";
import {
  collectCasesUnderRoot,
  findCases,
  mergeDraftIntoRecord,
  normalizeCaseRecord,
  parseCaseDraft,
  renderCaseDraft,
} from "./evidence-cases.mjs";
import { attributeCase } from "./evidence-attribution.mjs";

/** 统一留痕文件名（reconcile 在轮次目录内固定产物名）。 */
export const RECONCILE_RECORD_NAME = "reconcile.json";

/** 留痕记录结构版本。 */
export const RECONCILE_SCHEMA = "review-evidence-reconcile/v1";

/** 候选案例草稿的存放子目录（轮次目录内）。 */
export const CASE_DRAFT_DIR = "cases";

/** 正文修复状态：是否已由既有变更材料提供充分修复证据。 */
export const BODY_FIX_STATUS = Object.freeze({
  fixedWithEvidence: "fixed-with-evidence",
  notFixed: "not-fixed",
  unverified: "unverified",
});

/** 条目对账处置状态。 */
export const DISPOSITIONS = Object.freeze({
  pendingReview: "pending-review",
  invalidReview: "invalid-review",
  insufficientEvidence: "insufficient-evidence",
  outOfScope: "out-of-scope",
  confirmedFalsePositive: "confirmed-false-positive",
  confirmedDefect: "confirmed-defect",
  confirmedDefectDeferred: "confirmed-defect-deferred",
  confirmedDefectDuplicate: "confirmed-defect-duplicate",
  confirmedMiss: "confirmed-miss",
});

/** 案例归因要求。 */
export const CASE_REQUIREMENTS = Object.freeze({
  createOrAssociate: "create-or-associate-case",
  traceExisting: "trace-to-existing-record",
  noNewCase: "no-new-case",
  none: "none",
});

/** 待处理清单的稳定条目种类（todos 全部为派生待办，非人工字段）。 */
export const TODO_KINDS = Object.freeze({
  reviewUnfilled: "review-unfilled",
  invalidReview: "invalid-review",
  insufficientEvidence: "insufficient-evidence",
  deferred: "deferred",
  duplicateTracingPending: "duplicate-tracing-pending",
  removedPending: "removed-pending",
  possibleMiss: "possible-miss",
  /** 实质改写未填人工说明（T014，FR-019）。 */
  explanationRequired: "explanation-required",
  /** 实际 Git 差异中的未登记或对账后新增变更，须补齐处置（T014，FR-013/FR-027）。 */
  unprocessedChange: "unprocessed-change",
});

/** 规范/技能/模板类路径（可复用缺陷判定依据）。 */
const RULE_PATH_RE =
  /^(docs\/rules\/|\.agents\/skills\/|templates\/|docs\/文章类型路由\.md|docs\/规范候选条文审查要点\.md)/i;

/** 本模块的输入或工作流结构错误。 */
export class ReconcileError extends Error {
  constructor(message, options = {}) {
    super(message, { cause: options.cause });
    this.name = "ReconcileError";
    this.code = options.code ?? "EVIDENCE_RECONCILE";
    this.target = options.target;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 通用基元
// ─────────────────────────────────────────────────────────────────────────────

/** 把 runId 规整为可安全用于文件名的形态。 */
function sanitizeRunToken(runId) {
  const cleaned = String(runId ?? "run").replace(/[^A-Za-z0-9._-]+/g, "-") || "run";
  return cleaned;
}

/** 从对象中按候选键名取值（兼容大小写混用）。 */
function pick(obj, keys) {
  if (obj === null || typeof obj !== "object") {
    return undefined;
  }
  for (const key of keys) {
    if (obj[key] !== undefined && obj[key] !== null) {
      return obj[key];
    }
  }
  return undefined;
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

/**
 * 区分批次目录内已有的 reconcile.json 是「不存在」「存在但损坏」还是「可解析」。
 * 返回 { status: "missing" } | { status: "corrupted" } | { status: "ok", record }。
 * 对账证据创建后不可改写（data-model「对账证据」：创建后 SHA 不改写；重跑使用新的
 * 批次目录），因此必须能区分「没有对账证据」与「有但损坏」，避免把损坏文件当
 * 不存在而直接覆盖。
 */
async function readExistingReconcileState(batchDir) {
  const filePath = path.join(batchDir, BATCH_RECONCILE_NAME);
  let raw;
  try {
    raw = await fs.readFile(filePath, "utf8");
  } catch {
    return { status: "missing" };
  }
  try {
    return { status: "ok", record: JSON.parse(raw.replace(/^\uFEFF/, "")) };
  } catch {
    return { status: "corrupted" };
  }
}

/** 同目录临时文件 + 原子重命名，避免并发写入互相覆盖或出现半成品。 */
async function atomicWriteText(target, text) {
  await fs.mkdir(path.dirname(target), { recursive: true });
  const temporary = path.join(
    path.dirname(target),
    `.${path.basename(target)}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
  );
  try {
    await fs.writeFile(temporary, Buffer.from(text, "utf8"));
    await fs.rename(temporary, target);
  } catch (failure) {
    try {
      await fs.unlink(temporary);
    } catch {
      // 临时文件可能尚未创建或已被清理。
    }
    throw failure;
  }
}

/** 逐字保存并返回内容摘要的文本写入（供案例草稿使用）。 */
async function atomicWriteTextVerified(target, text) {
  await atomicWriteText(target, text);
  const bytes = await fs.readFile(target);
  const digest = versionOf(bytes);
  if (digest !== versionOf(text)) {
    throw new ReconcileError(`案例草稿写盘后摘要不符：${target}`, {
      code: "EVIDENCE_RECONCILE_WRITE",
      target,
    });
  }
  return digest;
}

/** 文档引用归一化（仅用于展示与同文档判定）。 */
function normalizeDocumentRef(value) {
  return String(value ?? "")
    .trim()
    .replace(/^\.\//, "")
    .replace(/\\/g, "/")
    .replace(/\/+$/, "");
}

/** 判断两个文档引用是否指向同一文档（支持全路径或同 basename）。 */
function sameDocument(a, b) {
  const left = normalizeDocumentRef(a).toLowerCase();
  const right = normalizeDocumentRef(b).toLowerCase();
  if (left === "" || right === "") {
    return false;
  }
  if (left === right) {
    return true;
  }
  const leftBase = left.split("/").pop();
  const rightBase = right.split("/").pop();
  return leftBase !== "" && leftBase === rightBase;
}

// ─────────────────────────────────────────────────────────────────────────────
// 既有变更材料（ChangesDocument）归一化
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 归一化既有变更材料。本函数只做结构归一化；实际 Git 差异与版本核验由
 * collectGitVerification（T014）在归一化后的材料之上执行，输出字段保持兼容。
 *
 * 接受两种大小写字段形态（RunId/runId、Differences/differences 等）。字段说明：
 *   - runId            ：审阅轮次标识（缺失时回退到注册表探测）。
 *   - document         ：被审文档路径。
 *   - baseVersion / candidateVersion：被审版本与当前版本的引用（对象或字符串）。
 *   - differences      ：既有材料中的差异清单 [{document, action, evidence}]。
 *   - oldSource / newSource：被审文档新旧文本（可选，供摘要核对）。
 *   - cases            ：既有案例清单 [{caseId, items[]}]（可选，供归并关联）。
 *   - reusable         ：显式标记该次变更为可复用缺陷（可选）。
 */
export function normalizeChangesDocument(data) {
  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    throw new ReconcileError("既有变更材料必须是对象", {
      code: "EVIDENCE_RECONCILE_CHANGES",
    });
  }
  const differences = Array.isArray(pick(data, ["Differences", "differences"]))
    ? pick(data, ["Differences", "differences"]).map((entry, index) => {
        if (entry === null || typeof entry !== "object") {
          throw new ReconcileError(`Differences[${index}] 必须是对象`, {
            code: "EVIDENCE_RECONCILE_CHANGES",
          });
        }
        return {
          document: String(pick(entry, ["Document", "document"]) ?? "").trim(),
          action: String(pick(entry, ["Action", "action"]) ?? "").trim(),
          evidence: String(pick(entry, ["Evidence", "evidence"]) ?? "").trim(),
        };
      })
    : [];
  const cases = Array.isArray(pick(data, ["Cases", "cases"]))
    ? pick(data, ["Cases", "cases"]).map((entry, index) => {
        if (entry === null || typeof entry !== "object") {
          throw new ReconcileError(`Cases[${index}] 必须是对象`, {
            code: "EVIDENCE_RECONCILE_CHANGES",
          });
        }
        return {
          caseId: String(pick(entry, ["CaseId", "caseId", "id"]) ?? "").trim(),
          items: Array.isArray(entry.items) ? entry.items.map((value) => String(value)) : [],
        };
      })
    : [];
  const versionRef = (value) => {
    if (value === undefined || value === null) {
      return null;
    }
    if (typeof value === "string") {
      return value.trim() || null;
    }
    if (typeof value === "object") {
      const commit = pick(value, ["Commit", "commit", "sha", "sha256", "hash"]);
      const tag = pick(value, ["Tag", "tag", "version"]);
      const date = pick(value, ["Date", "date", "timestamp"]);
      return (
        [commit, tag, date].find((part) => typeof part === "string" && part.trim() !== "") ?? null
      );
    }
    return String(value).trim() || null;
  };
  return {
    runId: String(pick(data, ["RunId", "runId"]) ?? "").trim(),
    document: String(pick(data, ["Document", "document"]) ?? "").trim(),
    baseVersion: versionRef(pick(data, ["BaseVersion", "baseVersion"])),
    candidateVersion: versionRef(pick(data, ["CandidateVersion", "candidateVersion"])),
    differences,
    oldSource:
      typeof pick(data, ["OldSource", "oldSource"]) === "string"
        ? pick(data, ["OldSource", "oldSource"])
        : null,
    newSource:
      typeof pick(data, ["NewSource", "newSource"]) === "string"
        ? pick(data, ["NewSource", "newSource"])
        : null,
    cases,
    reusable: pick(data, ["Reusable", "reusable"]) === true,
    raw: data,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 实际 Git 差异、文档版本与修订关联核验（T014）
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 运行一次 Git 命令（无 shell，Node 内置，不新增依赖）。
 * 返回 { exitCode, stdout, stderr, timedOut }；spawn 失败按 exitCode 2 记录，
 * 超时按退出码 1 记录，调用方只读消费，不抛错。
 */
async function runGit(args, { cwd, timeoutSeconds = 30 } = {}) {
  return await new Promise((resolve) => {
    let settled = false;
    let stdout = "";
    let stderr = "";
    const child = spawn("git", args, {
      cwd,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    const timer = setTimeout(
      () => {
        if (process.platform === "win32") {
          const killer = spawn("taskkill", ["/PID", String(child.pid ?? -1), "/T", "/F"], {
            stdio: "ignore",
            windowsHide: true,
          });
          killer.unref();
        } else {
          try {
            child.kill("SIGKILL");
          } catch {
            // 进程可能已退出。
          }
        }
      },
      Math.max(1, Math.trunc(timeoutSeconds)) * 1000
    );
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr?.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve({ exitCode: 2, stdout, stderr: String(error?.message ?? error), timedOut: false });
    });
    child.on("close", (code) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve({ exitCode: code ?? 1, stdout, stderr, timedOut: false });
    });
  });
}

/** 取版本引用中的可解析 Git 修订标识（无则返回 null）。 */
function gitRefOf(versionRef) {
  const text = typeof versionRef === "string" ? versionRef.trim() : "";
  return text === "" ? null : text;
}

/** 解析 Git 修订为完整 SHA；不可解析返回 null（不抛错）。 */
async function resolveGitRevision(ref, { cwd }) {
  if (!ref) {
    return null;
  }
  const { exitCode, stdout } = await runGit(["rev-parse", "--verify", `${ref}^{commit}`], { cwd });
  if (exitCode !== 0) {
    return null;
  }
  const sha = String(stdout ?? "")
    .trim()
    .split(/\r?\n/)[0];
  return /^[0-9a-f]{40}$/i.test(sha) ? sha.toLowerCase() : null;
}

/** 读取某修订下的文档内容；该修订下不存在时返回 { exists: false, text: null }。 */
async function showDocumentAt(rev, documentPath, { cwd }) {
  const { exitCode, stdout } = await runGit(["show", `${rev}:${documentPath}`], { cwd });
  if (exitCode !== 0) {
    return { exists: false, text: null };
  }
  return { exists: true, text: stdout };
}

/** 定位含输入目录的 Git 工作树；root 优先，其次当前工作目录（只读探测）。 */
async function locateGitScope(scopeCandidates) {
  for (const dir of scopeCandidates ?? []) {
    if (typeof dir !== "string" || dir === "") {
      continue;
    }
    try {
      const located = await locateWorktreeRoot(dir);
      if (located.inGit && located.root) {
        return located;
      }
    } catch {
      // 继续尝试下一个候选。
    }
  }
  return { inGit: false, root: null, git: "git" };
}

/** 归一化用于内容比较的文本（换行统一、去首尾空白）。 */
export function normalizeComparable(text) {
  return String(text ?? "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .trim();
}

/**
 * 判断两版内容是否实质不同。任一侧不可读（exists 为 null）时返回 null 表示
 * 无法判定；一侧存在一侧不存在视为变化；都存在时按归一化文本比较。
 */
function changedText(oldText, newText, oldExists, newExists) {
  if (oldExists === null || newExists === null) {
    return null;
  }
  if (oldExists !== newExists) {
    return true;
  }
  if (!oldExists) {
    return false;
  }
  return normalizeComparable(oldText) !== normalizeComparable(newText);
}

/**
 * T014：基于实际 Git 差异、文档版本与修订关联核验既有变更材料。
 *
 * 只读取不修改：解析 base/candidate 版本对象、读取对应文档内容、比较真实差异，
 * 并把未登记真实变更与材料声称不一致项列入 unprocessedChanges（绕过技能直接
 * 修改、对账后再次编辑、声称变更但实际未变）。版本不可解析或 Git 不可用时
 * 返回空核验记录，调用方回退到既有材料判定，绝不因核验失败阻塞对账。
 *
 * @param {object} input
 * @param {string[]} [input.scopeCandidates] 用于定位 Git 工作树的目录候选。
 * @param {object|null} input.changesData 归一化后的既有变更材料。
 * @param {string|null} input.document 被审文档引用。
 * @returns {Promise<object>} 核验记录（全部为只读加法字段，见返回对象）。
 */
export async function collectGitVerification({ scopeCandidates, changesData, document } = {}) {
  const empty = {
    gitAvailable: false,
    worktreeRoot: null,
    baseSha: null,
    candidateSha: null,
    versionsResolved: false,
    audited: null,
    differences: [],
    unprocessedChanges: [],
  };
  // 兼容原始（大写键）与已归一化输入；无法归一化时按原样回退，不抛错。
  let normalized = changesData ?? null;
  if (normalized !== null) {
    try {
      normalized = normalizeChangesDocument(normalized);
    } catch {
      normalized = changesData;
    }
  }
  const located = await locateGitScope(scopeCandidates);
  if (!located.inGit || !located.root) {
    return empty;
  }
  const cwd = located.root;
  const baseRef = gitRefOf(normalized?.baseVersion);
  const candidateRef = gitRefOf(normalized?.candidateVersion);
  const baseSha = baseRef ? await resolveGitRevision(baseRef, { cwd }) : null;
  const candidateSha = candidateRef ? await resolveGitRevision(candidateRef, { cwd }) : null;
  const versionsResolved =
    (baseRef === null || baseSha !== null) && (candidateRef === null || candidateSha !== null);

  // 逐条核验材料差异：仅在 base/candidate 两侧版本对象都可得时比较真实内容。
  const differences = [];
  for (const difference of normalized?.differences ?? []) {
    const doc = normalizeDocumentRef(difference.document);
    if (doc === "") {
      differences.push({
        document: doc,
        action: String(difference.action ?? ""),
        accessible: false,
        oldAvailable: false,
        newAvailable: false,
        changed: null,
        verified: null,
      });
      continue;
    }
    const oldAt = baseSha
      ? await showDocumentAt(baseSha, doc, { cwd })
      : { exists: null, text: null };
    const newAt = candidateSha
      ? await showDocumentAt(candidateSha, doc, { cwd })
      : { exists: null, text: null };
    const accessible = oldAt.exists !== null && newAt.exists !== null;
    const changed = accessible
      ? changedText(oldAt.text, newAt.text, oldAt.exists, newAt.exists)
      : null;
    differences.push({
      document: doc,
      action: String(difference.action ?? ""),
      accessible,
      oldAvailable: oldAt.exists === true,
      newAvailable: newAt.exists === true,
      changed,
      // 材料声称该文档有变更：真实内容确实变化才视为被 Git 核验。
      verified: accessible ? changed === true : null,
    });
  }

  const materialDocs = new Set(
    differences.map((entry) => entry.document).filter((doc) => doc !== "")
  );
  const unprocessedChanges = [];

  const auditedDoc = normalizeDocumentRef(document ?? "");
  let audited = null;
  if (auditedDoc !== "") {
    if (baseSha && candidateSha) {
      const oldAt = await showDocumentAt(baseSha, auditedDoc, { cwd });
      const newAt = await showDocumentAt(candidateSha, auditedDoc, { cwd });
      const changed = changedText(oldAt.text, newAt.text, oldAt.exists, newAt.exists);
      const covered =
        changed === true &&
        [...materialDocs].some((doc) => doc !== "" && sameDocument(doc, auditedDoc));
      audited = {
        document: auditedDoc,
        oldAvailable: oldAt.exists === true,
        newAvailable: newAt.exists === true,
        changed,
        materialCovered: covered,
      };
      if (changed === true && !covered) {
        unprocessedChanges.push({
          kind: "unregistered-edit",
          document: auditedDoc,
          reason: `实际 Git 差异显示 ${auditedDoc} 在 ${baseRef ?? "?"}→${candidateRef ?? "?"} 已变化，但既有变更材料未覆盖该项 → 可能绕过技能直接修改或变更未登记，须补齐处置`,
        });
      }
      if (
        typeof normalized?.newSource === "string" &&
        newAt.exists === true &&
        changedText(newAt.text, normalized.newSource, true, true)
      ) {
        unprocessedChanges.push({
          kind: "post-reconcile-edit",
          document: auditedDoc,
          reason: `候选文本与 Git 版本 ${candidateRef ?? "?"} 不一致 → 对账后再次编辑，新增差异须重新核对`,
        });
      }
    } else if (typeof normalized?.newSource === "string" && baseSha && !candidateSha) {
      const oldAt = await showDocumentAt(baseSha, auditedDoc, { cwd });
      if (oldAt.exists === true && changedText(oldAt.text, normalized.newSource, true, true)) {
        unprocessedChanges.push({
          kind: "post-reconcile-edit",
          document: auditedDoc,
          reason: `候选文本与基线 Git 版本 ${baseRef ?? "?"} 不一致 → 存在额外编辑，新增差异须重新核对`,
        });
      }
    }
  }

  // 材料声称有变更但实际 Git 差异未显示该文档变化 → 修复证据不足，须标记。
  for (const diff of differences) {
    if (diff.document !== "" && diff.accessible && diff.changed === false) {
      unprocessedChanges.push({
        kind: "claim-mismatch",
        document: diff.document,
        reason: `既有变更材料声称 ${diff.document} 有 ${diff.action || "变更"}，但实际 Git 差异显示该文档在 ${baseRef ?? "?"}→${candidateRef ?? "?"} 未变化，正文修复证据不足`,
      });
    }
  }

  return {
    ...empty,
    gitAvailable: true,
    worktreeRoot: located.root,
    baseSha,
    candidateSha,
    versionsResolved,
    audited,
    differences,
    unprocessedChanges,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 条目基元
// ─────────────────────────────────────────────────────────────────────────────

/** 从条目的「位置」字段提取被审文档引用（如 `[AGENTS.md:84-140](…)` → AGENTS.md）。 */
export function itemDocumentRef(item) {
  const location = fieldValue(item, "位置");
  for (const line of String(location).split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "") {
      continue;
    }
    const match = trimmed.match(/\[([^\]:\s]+)/);
    if (match) {
      return match[1].trim();
    }
  }
  return null;
}

/** 把采集记录中的条目槽重建为可用于比较的对象（canonicalFields 为拼接串）。 */
function rebuildOriginalItems(record) {
  if (!record || !Array.isArray(record.items)) {
    return [];
  }
  return record.items.map((entry) => {
    const canonical =
      entry && entry.canonicalFields && typeof entry.canonicalFields === "object"
        ? entry.canonicalFields
        : {};
    const fields = {};
    for (const label of CANONICAL_FIELDS) {
      const value = typeof canonical[label] === "string" ? canonical[label] : "";
      if (value !== "") {
        fields[label] = [value];
      }
    }
    return {
      ref: typeof entry?.ref === "string" ? entry.ref : "",
      originalRef: typeof entry?.originalRef === "string" ? entry.originalRef : (entry?.ref ?? ""),
      number: entry?.number ?? null,
      itemId: typeof entry?.itemId === "string" ? entry.itemId : "",
      modelSource: typeof entry?.modelSource === "string" ? entry.modelSource : "",
      fields,
      provenance: entry?.provenance ?? null,
    };
  });
}

/** 按条目标识与引用建立只读查找表（同键取首个，保持确定性）。 */
function buildLookup(items) {
  const byItemId = new Map();
  const byRef = new Map();
  for (const item of items) {
    const itemId = typeof item?.itemId === "string" ? item.itemId : "";
    if (itemId !== "" && !byItemId.has(itemId)) {
      byItemId.set(itemId, item);
    }
    if (typeof item?.ref === "string" && item.ref !== "" && !byRef.has(item.ref)) {
      byRef.set(item.ref, item);
    }
  }
  return { byItemId, byRef };
}

/** 把候选条目对齐到基线（优先 itemId，其次 ref）。 */
function matchBaseline(lookup, candidate) {
  if (!lookup) {
    return null;
  }
  const itemId = fieldValue(candidate, "审阅条目标识").trim();
  if (itemId !== "" && lookup.byItemId.has(itemId)) {
    return lookup.byItemId.get(itemId);
  }
  return lookup.byRef.get(candidate.ref) ?? null;
}

/** 从人工说明文本提取已有案例/记录引用；无法解析返回 null。 */
export function extractTracedRecordRef(noteValue) {
  const text = String(noteValue ?? "");
  const labeled = text.match(
    /(?:案例|记录|case|Case|record)[：:\s]+([A-Za-z0-9][A-Za-z0-9._/-]{3,})/
  );
  if (labeled) {
    return labeled[1];
  }
  const bare = text.match(/\b(?:CASE-[A-Za-z0-9._/-]+|[A-Z][A-Za-z0-9._/-]{5,})\b/);
  return bare ? bare[1] : null;
}

// ─────────────────────────────────────────────────────────────────────────────
// 正文修复、实质改写与拆合识别（T014 接入实际 Git 差异核验）
// ─────────────────────────────────────────────────────────────────────────────

/** 从既有变更材料中收集规范/技能/模板类文档路径。 */
function ruleDocumentPaths(changesData) {
  if (!changesData) {
    return [];
  }
  const out = [];
  for (const difference of changesData.differences) {
    const doc = normalizeDocumentRef(difference.document);
    if (doc !== "" && RULE_PATH_RE.test(doc)) {
      out.push(doc);
    }
  }
  return [...new Set(out)];
}

/** 判定依据文本是否提及某个规范文档（按全路径或 basename 匹配）。 */
function basisMentions(basisText, doc) {
  const normalized = normalizeDocumentRef(doc);
  if (normalized === "") {
    return false;
  }
  const text = String(basisText ?? "").toLowerCase();
  const base = normalized.split("/").pop()?.replace(/\.md$/i, "") ?? "";
  if (base !== "" && text.includes(base.toLowerCase())) {
    return true;
  }
  return text.includes(normalized.toLowerCase());
}

/**
 * 计算条目的正文修复状态。
 *
 * T014 优先使用实际 Git 差异核验（collectGitVerification 的 result）：
 *   - 被审文档在 base→candidate 真实变化 → fixed-with-evidence；
 *   - 材料声称变更但实际 Git 差异显示未变化 → not-fixed（修复证据不足）；
 *   - 材料动作与实际差异不一致、或版本无法解析 → unverified（保持待核对）。
 * Git 不可用或无版本对象时回退到既有变更材料（保留 T013 行为）。
 *
 * 该状态只影响 bodyFix，不改变由人工复核派生的旧版误报/缺陷判定
 * （disposition.status 由 disposeItem 从人工字段派生，正文修复只是平行证据）。
 */
function computeBodyFix(item, changesData, document, verification) {
  const itemDoc = itemDocumentRef(item) ?? document;
  const git =
    verification && verification.gitAvailable && verification.versionsResolved
      ? verification
      : null;

  if (git) {
    const audited = git.audited;
    if (audited && audited.document !== "" && sameDocument(audited.document, itemDoc)) {
      if (audited.changed === true) {
        return {
          status: BODY_FIX_STATUS.fixedWithEvidence,
          evidence: `实际 Git 差异核验：${audited.document} 在 ${git.baseSha ?? "?"}→${git.candidateSha ?? "?"} 已变化（修复证据来自版本对象）`,
        };
      }
      if (audited.changed === false) {
        return {
          status: BODY_FIX_STATUS.notFixed,
          evidence: `实际 Git 差异核验：${audited.document} 在 ${git.baseSha ?? "?"}→${git.candidateSha ?? "?"} 未变化，正文修复证据不足`,
        };
      }
    }
    const hit = (git.differences ?? []).find(
      (entry) => entry.document !== "" && sameDocument(entry.document, itemDoc)
    );
    if (hit && hit.accessible && hit.changed === true && hit.verified === true) {
      return {
        status: BODY_FIX_STATUS.fixedWithEvidence,
        evidence: `既有变更材料 ${hit.action || "变更"} ${hit.document} 已由实际 Git 差异核验（${git.baseSha ?? "?"}→${git.candidateSha ?? "?"}）`,
      };
    }
    if (hit && hit.accessible && hit.changed === false) {
      return {
        status: BODY_FIX_STATUS.notFixed,
        evidence: `既有变更材料声称 ${hit.document} 有 ${hit.action || "变更"}，但实际 Git 差异显示未变化，正文修复证据不足`,
      };
    }
    if (hit && hit.accessible && hit.verified === false) {
      return {
        status: BODY_FIX_STATUS.unverified,
        evidence: `既有变更材料动作（${hit.action || "未知"}）与 ${hit.document} 的实际 Git 差异不一致，无法判定为修复`,
      };
    }
  }

  // Git 不可用或无版本对象时的回退：仅依据既有变更材料（T013 行为）。
  if (!changesData) {
    return {
      status: BODY_FIX_STATUS.unverified,
      evidence: "缺少既有变更材料（--changes）与可核验的 Git 版本，正文修复状态需证据",
    };
  }
  const differences = changesData.differences ?? [];
  const hit = differences.find(
    (difference) => difference.document !== "" && sameDocument(difference.document, itemDoc)
  );
  if (!hit) {
    return {
      status: BODY_FIX_STATUS.notFixed,
      evidence: "既有变更材料未覆盖该文档，正文修复尚无充分证据",
    };
  }
  const action = String(hit.action ?? "").toLowerCase();
  if (
    action === "removed" ||
    action === "updated" ||
    action === "modified" ||
    action === "changed"
  ) {
    return {
      status: BODY_FIX_STATUS.fixedWithEvidence,
      evidence: `既有变更材料：${hit.action} ${hit.document}（${hit.evidence || "变更材料未附证据说明"}）`,
    };
  }
  if (action === "added") {
    return {
      status: BODY_FIX_STATUS.unverified,
      evidence: `既有变更材料仅新增 ${hit.document}，无法判定该文档内既有缺陷已修复`,
    };
  }
  return {
    status: BODY_FIX_STATUS.unverified,
    evidence: `既有变更材料动作（${hit.action || "未知"}）无法判定为修复`,
  };
}

/**
 * 判断条目是否为影响判定的实质改写（T014，FR-019 / 边界场景）。
 * 仅当条目标题（忽略历史严重度）或判定依据/判定证据/修订建议发生实质变化时
 * 视为实质改写；仅「位置」字段调整或纯空白/标点改写不属于实质改写（行号与
 * 措辞变化可沿用已确认条目标识，不强制要求人工说明）。
 */
export function isSubstantiveRewrite(originalItem, candidateItem) {
  if (!originalItem || !candidateItem) {
    return false;
  }
  for (const label of ["判定依据", "判定证据", "修订建议"]) {
    if (
      normalizeComparable(fieldValue(originalItem, label)) !==
      normalizeComparable(fieldValue(candidateItem, label))
    ) {
      return true;
    }
  }
  const originalTitle = normalizeComparable(stripSeverityTitle(String(originalItem?.ref ?? "")));
  const candidateTitle = normalizeComparable(stripSeverityTitle(String(candidateItem?.ref ?? "")));
  return originalTitle !== candidateTitle;
}

/** 条目拆合映射用内容：标题（忽略严重度）与三个判定字段的归一化拼接。 */
function mappingContentOf(item) {
  return [
    normalizeComparable(stripSeverityTitle(String(item?.ref ?? ""))),
    normalizeComparable(fieldValue(item, "判定依据")),
    normalizeComparable(fieldValue(item, "判定证据")),
    normalizeComparable(fieldValue(item, "修订建议")),
  ].join("\u0000");
}

/**
 * T014：识别原稿与候选条目之间的拆合对应关系（FR-014/FR-018）。
 *
 * 用 buildItemMapping 按归一化语义内容做确定性映射；返回与候选条目顺序一一
 * 对应的关系标注（exact / split / merge / duplicates / unmatched / null）。
 * 拆合关系保留在留痕中；人工复核未落实的项按既有规则保持待确认。
 *
 * @param {object} input
 * @param {Array<object>} [input.originalItems] 原稿条目。
 * @param {Array<object>} [input.candidateItems] 候选条目。
 * @returns {{summary: object, relations: Array<string|null>}}
 */
export function detectItemSplitMerge({ originalItems = [], candidateItems = [] } = {}) {
  const relations = new Array(candidateItems.length).fill(null);
  const summary = {
    sourceCount: originalItems.length,
    candidateCount: candidateItems.length,
    exactCount: 0,
    splitCount: 0,
    mergeCount: 0,
    duplicatesCount: 0,
    unmatchedSourceCount: originalItems.length,
    unmatchedCandidateCount: candidateItems.length,
    pendingReviewCount: candidateItems.length,
    conflictCount: 0,
  };
  if (originalItems.length === 0) {
    return { summary, relations };
  }
  const mapping = buildItemMapping({
    sources: originalItems.map((item, index) => ({
      id: String(index),
      content: mappingContentOf(item),
    })),
    candidates: candidateItems.map((item, index) => ({
      id: String(index),
      content: mappingContentOf(item),
    })),
  });
  for (const group of mapping.exact) {
    relations[Number(group.candidate.id)] = "exact";
  }
  for (const group of mapping.split) {
    for (const candidate of group.candidates) {
      relations[Number(candidate.id)] = "split";
    }
  }
  for (const group of mapping.merge) {
    relations[Number(group.candidate.id)] = "merge";
  }
  for (const group of mapping.duplicates) {
    for (const candidate of group.candidates) {
      relations[Number(candidate.id)] = "duplicates";
    }
  }
  for (const item of mapping.unmatchedCandidates) {
    relations[Number(item.id)] = "unmatched";
  }
  return {
    summary: {
      sourceCount: mapping.summary.sourceCount,
      candidateCount: mapping.summary.candidateCount,
      exactCount: mapping.summary.exactCount,
      splitCount: mapping.summary.splitCount,
      mergeCount: mapping.summary.mergeCount,
      duplicatesCount: mapping.summary.duplicatesCount,
      unmatchedSourceCount: mapping.summary.unmatchedSourceCount,
      unmatchedCandidateCount: mapping.summary.unmatchedCandidateCount,
      pendingReviewCount: mapping.summary.pendingReviewCount,
      conflictCount: mapping.summary.conflictCount,
    },
    relations,
  };
}

/**
 * 计算条目的可复用缺陷信号。判定依据引用规范/技能文档且其本次已变更，或条目
 * 所在文档本省为规范/技能文件且已变更，或变更材料显式标记可复用 → 可复用缺陷。
 * Git 可核验时，材料声称变更但实际未变化的条文不参与可复用判定。
 */
function computeReusable(item, changesData, ruleDocs, verification) {
  if (!changesData || ruleDocs.length === 0) {
    return { reusable: false, reason: "既有变更材料不含规范/技能条文的变更" };
  }
  if (changesData.reusable) {
    return { reusable: true, reason: "既有变更材料显式标记该缺陷为可复用" };
  }
  // 规则文档的真实变更须经 Git 核验（若可核验）；材料声称变更但实际未变 →
  // 该条文不成立，不能据此判可复用。
  const ruleChangeUsable = (doc) => {
    if (!verification || !verification.gitAvailable || !verification.versionsResolved) {
      return true; // Git 不可核验时回退到材料声明。
    }
    const diff = (verification.differences ?? []).find(
      (entry) => entry.document !== "" && sameDocument(entry.document, doc)
    );
    if (!diff || !diff.accessible) {
      return true;
    }
    return diff.changed !== false;
  };
  const basis = fieldValue(item, "判定依据");
  for (const doc of ruleDocs) {
    if (ruleChangeUsable(doc) && basisMentions(basis, doc)) {
      return {
        reusable: true,
        reason: `判定依据引用 ${doc}，且实际变更已核验 → 缺陷可复用`,
      };
    }
    const itemDoc = itemDocumentRef(item);
    if (ruleChangeUsable(doc) && itemDoc !== null && sameDocument(itemDoc, doc)) {
      return {
        reusable: true,
        reason: `条目所在文档 ${itemDoc} 为规范/技能文件且本次已变更 → 缺陷可复用`,
      };
    }
  }
  return { reusable: false, reason: "无规范/技能条文变更与之关联" };
}

// ─────────────────────────────────────────────────────────────────────────────
// 条目处置
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 计算单条目处置（确定性，全部结论由人工字段与可核验材料派生，不凭空断言）。
 *
 * 规则（对应 T013 范围与 contracts/review-markdown.md）：
 *   - 人工复核未填/无效 → 待处理（指回工作稿补齐）；
 *   - 证据不足 → 待处理，不产生确认、不建立案例；
 *   - 范围外 → 无需新建案例（记录理由）；
 *   - 确认误报 → 须关联或建立案例；
 *   - 确认缺陷且说明表示暂缓 → 待处理（暂缓仍是待处理项）；
 *   - 确认缺陷且说明表示重复 → 追溯已有记录（找不到引用则保留待核对）；
 *   - 确认缺陷且为补充条目、说明表示漏报 → 确认漏报 → 须关联或建立案例；
 *   - 确认缺陷且可复用（规范/技能条文已变更）→ 可复用缺陷 → 须关联或建立案例；
 *   - 其余确认缺陷 → 无需新建案例（记录理由），正文修复状态保留为证据。
 *
 * @param {object} input
 * @param {object} input.item 候选条目。
 * @param {object|null} input.original 对齐的原稿条目。
 * @param {object|null} input.prior 对齐的前一工作稿条目。
 * @param {boolean} input.originalAvailable 原稿基线是否可得。
 * @param {object|null} input.changesData 既有变更材料。
 * @param {string|null} input.document 被审文档。
 * @param {string[]} input.ruleDocs 变更材料中的规范/技能路径。
 * @param {object|null} input.verification collectGitVerification 的核验记录（T014）。
 * @param {object|null} input.splitMerge 该条目在拆合映射中的关系标注（T014）。
 * @returns {object} 处置结果（详见 disposeItem 调用方结构）。
 */
function disposeItem({
  item,
  original,
  prior,
  originalAvailable,
  changesData,
  document,
  ruleDocs,
  verification,
  splitMerge,
}) {
  const itemId = fieldValue(item, "审阅条目标识").trim();
  const reviewRaw = fieldValue(item, "人工复核");
  const noteRaw = fieldValue(item, "人工说明");
  const noteSignal = noteSignalsAction(noteRaw);
  const action = classifyItemAction({ originalItem: original, draftItem: item });
  const supplement = originalAvailable && original === null && action === "supplement";
  // T014：实质改写识别（影响判定依据/证据/建议或题名的改写；位置与排版变化不计）。
  const substantiveRewrite =
    action === "rewrite" && original !== null && isSubstantiveRewrite(original, item);
  const parsedModel = parseModelSourceText(fieldValue(item, "模型来源"));

  const base = {
    ref: item.ref,
    number: item.number ?? null,
    itemId,
    comparison: {
      action,
      originalMatched: original !== null,
      priorMatched: prior !== null,
      canonicalChanged: action === "rewrite" || action === "remove" || action === "supplement",
      substantiveRewrite,
      splitMerge: splitMerge?.relation ?? null,
    },
    review: {
      filled: !isUnfilledPlaceholder(reviewRaw),
      value: isUnfilledPlaceholder(reviewRaw) ? "" : reviewRaw,
      valid: isValidReviewValue(reviewRaw),
    },
    note: {
      value: isUnfilledPlaceholder(noteRaw) ? "" : noteRaw,
      signals: noteSignal ? [noteSignal] : [],
    },
    modelSource: {
      text: parsedModel.raw,
      verification: parsedModel.verification,
    },
    todoKind: null,
    reusable: null,
  };

  const unfilled = isUnfilledPlaceholder(reviewRaw);
  const valid = isValidReviewValue(reviewRaw);

  if (unfilled) {
    return {
      ...base,
      bodyFix: { status: BODY_FIX_STATUS.unverified, evidence: "等待人工复核后重新对账" },
      disposition: {
        status: DISPOSITIONS.pendingReview,
        pending: true,
        reason: "人工复核未填写：缺项指回工作稿补齐后重新对账",
      },
      caseRequirement: CASE_REQUIREMENTS.none,
      linkage: {
        caseId: null,
        caseDraftCreated: false,
        caseDraftPath: null,
        noNewCaseReason: null,
        tracedTo: null,
        tracedToSource: null,
        tracingPending: false,
      },
      todoKind: TODO_KINDS.reviewUnfilled,
    };
  }
  if (!valid) {
    return {
      ...base,
      bodyFix: { status: BODY_FIX_STATUS.unverified, evidence: "等待人工复核取值修正后重新对账" },
      disposition: {
        status: DISPOSITIONS.invalidReview,
        pending: true,
        reason: `人工复核取值无效（${reviewRaw}）：指回工作稿修正为确认缺陷/确认误报/证据不足/范围外`,
      },
      caseRequirement: CASE_REQUIREMENTS.none,
      linkage: {
        caseId: null,
        caseDraftCreated: false,
        caseDraftPath: null,
        noNewCaseReason: null,
        tracedTo: null,
        tracedToSource: null,
        tracingPending: false,
      },
      todoKind: TODO_KINDS.invalidReview,
    };
  }

  // T014（FR-019）：影响判定的实质改写而未填人工说明 → 说明必填，保持待核对。
  if (substantiveRewrite && isUnfilledPlaceholder(noteRaw)) {
    return {
      ...base,
      bodyFix: {
        status: BODY_FIX_STATUS.unverified,
        evidence: "实质改写未填人工说明：待说明改动意图或处置理由后重新对账",
      },
      disposition: {
        status: DISPOSITIONS.pendingReview,
        pending: true,
        reason: "实质改写未填人工说明：改写影响判定的内容须说明改动意图或处置理由",
      },
      caseRequirement: CASE_REQUIREMENTS.none,
      linkage: {
        caseId: null,
        caseDraftCreated: false,
        caseDraftPath: null,
        noNewCaseReason: null,
        tracedTo: null,
        tracedToSource: null,
        tracingPending: false,
      },
      todoKind: TODO_KINDS.explanationRequired,
    };
  }

  // 正文修复状态由实际 Git 差异或既有变更材料派生；处置状态（误报/缺陷等）
  // 只由人工复核派生——正文已修复不改变旧版误报或缺陷判定。
  const bodyFix = computeBodyFix(item, changesData, document, verification);

  if (reviewRaw === "证据不足") {
    return {
      ...base,
      bodyFix,
      disposition: {
        status: DISPOSITIONS.insufficientEvidence,
        pending: true,
        reason: "证据不足：保留待处理，不产生误报/漏报确认，也不建立案例",
      },
      caseRequirement: CASE_REQUIREMENTS.none,
      linkage: {
        caseId: null,
        caseDraftCreated: false,
        caseDraftPath: null,
        noNewCaseReason: null,
        tracedTo: null,
        tracedToSource: null,
        tracingPending: false,
      },
      todoKind: TODO_KINDS.insufficientEvidence,
    };
  }

  if (reviewRaw === "范围外") {
    const reason = "判定范围外：本轮不构成缺陷或误报，无需新建案例";
    return {
      ...base,
      bodyFix,
      disposition: {
        status: DISPOSITIONS.outOfScope,
        pending: false,
        reason,
      },
      caseRequirement: CASE_REQUIREMENTS.noNewCase,
      linkage: {
        caseId: null,
        caseDraftCreated: false,
        caseDraftPath: null,
        noNewCaseReason: reason,
        tracedTo: null,
        tracedToSource: null,
        tracingPending: false,
      },
      todoKind: null,
    };
  }

  if (reviewRaw === "确认误报") {
    if (noteSignal === "duplicate") {
      const tracedTo = extractTracedRecordRef(noteRaw);
      return {
        ...base,
        bodyFix,
        disposition: {
          status: DISPOSITIONS.confirmedFalsePositive,
          pending: false,
          reason: "确认误报且说明表示重复：追溯已有记录，不重复建立案例",
        },
        caseRequirement: CASE_REQUIREMENTS.traceExisting,
        linkage: {
          caseId: null,
          caseDraftCreated: false,
          caseDraftPath: null,
          noNewCaseReason: null,
          tracedTo,
          tracedToSource: tracedTo ? "人工说明中的案例引用" : null,
          tracingPending: tracedTo === null,
        },
        todoKind: tracedTo === null ? TODO_KINDS.duplicateTracingPending : null,
      };
    }
    return {
      ...base,
      bodyFix,
      disposition: {
        status: DISPOSITIONS.confirmedFalsePositive,
        pending: false,
        reason: "确认误报：须关联已有案例或建立候选案例草稿，供回归防复发",
      },
      caseRequirement: CASE_REQUIREMENTS.createOrAssociate,
      linkage: {
        caseId: null,
        caseDraftCreated: false,
        caseDraftPath: null,
        noNewCaseReason: null,
        tracedTo: null,
        tracedToSource: null,
        tracingPending: false,
      },
      todoKind: null,
    };
  }

  // reviewRaw === "确认缺陷"
  if (noteSignal === "defer") {
    return {
      ...base,
      bodyFix,
      disposition: {
        status: DISPOSITIONS.confirmedDefectDeferred,
        pending: true,
        reason: "确认缺陷但暂缓：保留待处理，暂不建立案例，待后续处置",
      },
      caseRequirement: CASE_REQUIREMENTS.none,
      linkage: {
        caseId: null,
        caseDraftCreated: false,
        caseDraftPath: null,
        noNewCaseReason: null,
        tracedTo: null,
        tracedToSource: null,
        tracingPending: false,
      },
      todoKind: TODO_KINDS.deferred,
    };
  }
  if (noteSignal === "duplicate") {
    const tracedTo = extractTracedRecordRef(noteRaw);
    return {
      ...base,
      bodyFix,
      disposition: {
        status: DISPOSITIONS.confirmedDefectDuplicate,
        pending: false,
        reason: "确认为重复：追溯已有记录，不新建案例",
      },
      caseRequirement: CASE_REQUIREMENTS.traceExisting,
      linkage: {
        caseId: null,
        caseDraftCreated: false,
        caseDraftPath: null,
        noNewCaseReason: null,
        tracedTo,
        tracedToSource: tracedTo ? "人工说明中的案例引用" : null,
        tracingPending: tracedTo === null,
      },
      todoKind: tracedTo === null ? TODO_KINDS.duplicateTracingPending : null,
    };
  }

  const missConfirmed = supplement && /漏报/.test(noteRaw);
  const reusable = computeReusable(item, changesData, ruleDocs, verification);

  if (missConfirmed) {
    return {
      ...base,
      bodyFix,
      reusable,
      disposition: {
        status: DISPOSITIONS.confirmedMiss,
        pending: false,
        reason:
          "确认漏报（本条目未在原稿中记录，人工说明确认漏报）：须关联已有案例或建立候选案例草稿",
      },
      caseRequirement: CASE_REQUIREMENTS.createOrAssociate,
      linkage: {
        caseId: null,
        caseDraftCreated: false,
        caseDraftPath: null,
        noNewCaseReason: null,
        tracedTo: null,
        tracedToSource: null,
        tracingPending: false,
      },
      todoKind: null,
    };
  }

  if (reusable.reusable) {
    return {
      ...base,
      bodyFix,
      reusable,
      disposition: {
        status: DISPOSITIONS.confirmedDefect,
        pending: false,
        reason: `确认缺陷且可复用（${reusable.reason}）：须关联已有案例或建立候选案例草稿`,
      },
      caseRequirement: CASE_REQUIREMENTS.createOrAssociate,
      linkage: {
        caseId: null,
        caseDraftCreated: false,
        caseDraftPath: null,
        noNewCaseReason: null,
        tracedTo: null,
        tracedToSource: null,
        tracingPending: false,
      },
      todoKind: null,
    };
  }

  const noNewCaseReason =
    bodyFix.status === BODY_FIX_STATUS.fixedWithEvidence
      ? "一次性缺陷：正文已修复且既有变更材料提供证据，无规范/技能条文缺口 → 无需新建案例"
      : "确认缺陷但暂无规范/技能条文缺口或回归需要 → 无需新建案例；如复发或需长期跟踪可在接收环节另行建立案例";
  return {
    ...base,
    bodyFix,
    reusable,
    disposition: {
      status: DISPOSITIONS.confirmedDefect,
      pending: false,
      reason:
        bodyFix.status === BODY_FIX_STATUS.fixedWithEvidence
          ? "确认缺陷：正文已修复（既有变更材料证据），无规范缺口"
          : "确认缺陷：无充分修复证据或暂无可复用缺口，保留观察",
    },
    caseRequirement: CASE_REQUIREMENTS.noNewCase,
    linkage: {
      caseId: null,
      caseDraftCreated: false,
      caseDraftPath: null,
      noNewCaseReason,
      tracedTo: null,
      tracedToSource: null,
      tracingPending: false,
    },
    todoKind: null,
  };
}

/**
 * 计算待处理清单：由条目处置派生 + 整项移除 + 疑似漏报。
 * @param {object} input
 * @param {Array<object>} input.disposed 已处置的候选条目记录。
 * @param {Array<object>} input.originalItems 原稿条目。
 * @param {Array<object>} input.priorItems 前一工作稿条目。
 * @param {Array<object>} input.candidateItems 候选条目。
 * @param {string[]} input.ruleDocs 规范/技能路径。
 * @returns {Array<object>} 待处理清单（稳定字段 kind / ref / itemId / detail）。
 */
function buildTodos({ disposed, originalItems, priorItems, candidateItems, ruleDocs }) {
  const todos = [];
  const candidateRefs = new Set(candidateItems.map((item) => item.ref));
  const priorRefs = new Set(priorItems.map((item) => item.ref));

  for (const record of disposed) {
    if (record.todoKind) {
      let detail = record.disposition.reason;
      if (record.todoKind === TODO_KINDS.duplicateTracingPending) {
        detail = "重复判定但无法从人工说明解析既有案例引用：追溯到已有记录后再关闭";
      }
      todos.push({
        kind: record.todoKind,
        ref: record.ref,
        itemId: record.itemId || null,
        detail,
      });
    }
  }

  // 整项移除：原稿与前一工作稿均有、但当前输入缺失 → 待核对（前一版已移除的不再重复标记）。
  for (const item of originalItems) {
    if (item.ref && !candidateRefs.has(item.ref) && priorRefs.has(item.ref)) {
      todos.push({
        kind: TODO_KINDS.removedPending,
        ref: item.ref,
        itemId: item.itemId || null,
        detail: "原稿条目出现在前一工作稿但当前输入缺失：整块移除需人工说明理由，否则保持待核对",
      });
    }
  }

  // 疑似漏报：规范/技能条文已变更，但当前输入无任何条目的判定依据引用该条文。
  const basisList = candidateItems.map((item) => fieldValue(item, "判定依据"));
  for (const doc of ruleDocs) {
    if (!basisList.some((basis) => basisMentions(basis, doc))) {
      todos.push({
        kind: TODO_KINDS.possibleMiss,
        ref: null,
        itemId: null,
        detail: `规范/技能变更：${doc}，但当前输入无条目引用 → 可能为漏报，待确认后决定是否建立案例`,
      });
    }
  }

  return todos;
}

// ─────────────────────────────────────────────────────────────────────────────
// 候选案例草稿
// ─────────────────────────────────────────────────────────────────────────────

/** 生成确定性候选案例标识：CASE-<runToken>-<itemIdToken>。 */
export function candidateCaseId(runId, itemId) {
  const runToken = sanitizeRunToken(runId);
  const itemToken = String(itemId ?? "")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return `CASE-${runToken}-${itemToken || "item"}`;
}

/** 在既有案例中查找已关联条目的案例。 */
function existingCaseFor(existingCases, itemId, ref, runId) {
  for (const entry of existingCases ?? []) {
    const caseId = String(entry?.caseId ?? "").trim();
    if (caseId === "") {
      continue;
    }
    const items = Array.isArray(entry?.items) ? entry.items.map((value) => String(value)) : [];
    if (items.includes(itemId) || items.includes(ref) || items.includes(runId)) {
      return caseId;
    }
  }
  return null;
}

/** 候选案例草稿的 Markdown 内容（唯一人工占位为「## 回归结果」，T025 可附归因）。 */
function caseDraftMarkdown({
  caseId,
  runId,
  itemId,
  ref,
  verdict,
  document,
  baseVersion,
  candidateVersion,
  modelSource,
  attribution,
}) {
  const revision =
    baseVersion && candidateVersion ? `${baseVersion} → ${candidateVersion}` : "待核对";
  const lines = [
    `# 案例草稿：${caseId}`,
    "",
    `- 案例身份：${caseId}（候选案例草稿，reconcile 生成；T023 将扩展案例模型并纳入归因）`,
    `- 轮次：${runId}`,
    `- 关联条目：${itemId || "（未填条目标识）"}（${ref || "无标题"}）`,
    `- 判定：${verdict}`,
    `- 证据来源：留痕 ${runId}/${RECONCILE_RECORD_NAME}`,
    `- 修订关联：${revision}`,
    `- 影响文档：${document || "待核对"}`,
    `- 模型来源：${modelSource || "未知（缺少模型来源）"}`,
    `- 状态：初始待验证（initial-pending）`,
    "",
    "## 回归结果",
    "",
    "/*填写通过、未通过或无法判定，说明实际观察并关联运行证据*/",
    "",
  ];
  if (attribution) {
    const landing = attribution.landing
      ? `修订落点：${attribution.landing.kind}/${attribution.landing.mode}@${attribution.landing.target}（影响 ${attribution.landing.affectedTypes.join("、") || "待核对"}）`
      : "修订落点：待核对（归因缺项或无需持久修订）";
    const attributionLine = `- 归因：${attribution.status}（${landing}）`;
    const insertAt = lines.findIndex((line) => line.startsWith("- 判定："));
    if (insertAt >= 0) {
      lines.splice(insertAt + 1, 0, attributionLine);
      if ((attribution.missingInfo ?? []).length > 0) {
        lines.splice(insertAt + 2, 0, `- 归因缺项：${attribution.missingInfo.join("；")}`);
      }
    }
  }
  return lines.join("\n");
}

// ─────────────────────────────────────────────────────────────────────────────
// 案例检索、重复合并与新证据追加（T025，依赖 T023 案例模型与 T024 归因）
// ─────────────────────────────────────────────────────────────────────────────

/** 归因落点无法从对账材料确定层级时的缺项标注（与 evidence-attribution 缺项口径一致）。 */
const ATTRIBUTION_MISSING_LAYER =
  "无法从对账材料确定 L1/L2/L3/路由/技能的层级，须在归因环节核对落点";

/** 单行化文本（合并换行、去重、限制长度），供案例记录字段使用。 */
function toSingleLine(value, maxLength = 600) {
  const text = String(value ?? "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/\s*\n\s*/g, "；")
    .replace(/[；;]{2,}/g, "；")
    .trim();
  return text.length > maxLength ? `${text.slice(0, maxLength)}…` : text;
}

/** 从条目处置结果构建「原问题」视图（供追加证据与案例记录使用）。 */
function originalIssueFromDisposed(item) {
  if (!item || typeof item !== "object") {
    return {
      verdict: null,
      dispositionStatus: null,
      dispositionReason: "对账条目缺少对应记录",
      review: { filled: false, value: "", valid: false, missing: true },
      note: { value: "", signals: [] },
      bodyFix: { status: "unverified", evidence: "无正文修复状态" },
    };
  }
  const disposition = item.disposition ?? {};
  const review = item.review ?? {};
  const note = item.note ?? {};
  const bodyFix = item.bodyFix ?? {};
  return {
    verdict: disposition.status ?? null,
    dispositionStatus: disposition.status ?? null,
    dispositionReason: toSingleLine(disposition.reason ?? ""),
    review: {
      filled: review.filled === true,
      value: toSingleLine(review.value ?? ""),
      valid: review.valid === true,
      missing: item.review === undefined || item.review === null,
    },
    note: {
      value: toSingleLine(note.value ?? ""),
      signals: Array.isArray(note.signals) ? note.signals : [],
    },
    bodyFix: {
      status: bodyFix.status ?? "unverified",
      evidence: toSingleLine(bodyFix.evidence ?? ""),
    },
  };
}

/** 从既有变更材料与 Git 核验构建「材料」视图（追加证据时使用，与 cases 提取口径一致）。 */
function materialFromChanges(changesData, gitVerification) {
  const differences = Array.isArray(changesData?.differences) ? changesData.differences : [];
  const changedDocs = [];
  const ruleDocs = [];
  for (const difference of differences) {
    const doc = normalizeDocumentRef(difference.document);
    if (doc === "") {
      continue;
    }
    if (!changedDocs.some((existing) => sameDocument(existing, doc))) {
      changedDocs.push(doc);
    }
    if (RULE_PATH_RE.test(doc) && !ruleDocs.some((existing) => sameDocument(existing, doc))) {
      ruleDocs.push(doc);
    }
  }
  return {
    changesAvailable: changesData !== null && typeof changesData === "object",
    document:
      typeof changesData?.document === "string" && changesData.document.trim() !== ""
        ? normalizeDocumentRef(changesData.document)
        : null,
    differences: differences.map((difference) => ({
      document: normalizeDocumentRef(difference.document),
      action: String(difference.action ?? ""),
      evidence: toSingleLine(difference.evidence ?? ""),
    })),
    changedDocs: changedDocs.sort(),
    ruleDocs: ruleDocs.sort(),
    gitVerification: {
      gitAvailable: gitVerification?.gitAvailable === true,
      versionsResolved: gitVerification?.versionsResolved === true,
      unprocessedChangeCount: Number.isSafeInteger(gitVerification?.unprocessedChanges?.length)
        ? gitVerification.unprocessedChanges.length
        : null,
    },
  };
}

/** 判定依据（或条目所在文档）引用的、且本次已变更的规则文档。 */
function ruleDocForItem(item, ruleDocs) {
  if (!item || !Array.isArray(ruleDocs) || ruleDocs.length === 0) {
    return null;
  }
  const basis = fieldValue(item, "判定依据");
  const ordered = [...ruleDocs].sort();
  for (const doc of ordered) {
    if (basisMentions(basis, doc)) {
      return doc;
    }
    const itemDoc = itemDocumentRef(item);
    if (itemDoc !== null && sameDocument(itemDoc, doc)) {
      return doc;
    }
  }
  return null;
}

/**
 * 由对账材料构造 attributeCase（T024）的等价归因证据（T025，FR-006/FR-007）。
 *
 * 仅当变更材料中的规范/技能/路由文档与条目判定依据相关时推断根因与落点判别输入；
 * 无法确定层级时标记缺项并交由 attributeCase 保持开放，不自动写规范。全部字段为
 * 只读派生，供案例草稿与留痕记录修订目标与影响范围建议。
 */
export function attributionEvidenceOf({ item, caseId, changesData, contextSnapshot, document }) {
  const contextRules =
    contextSnapshot && typeof contextSnapshot === "object" ? contextSnapshot.applicableRules : null;
  const articleTypeRaw =
    (contextRules && typeof contextRules.articleType === "string" && contextRules.articleType !== ""
      ? contextRules.articleType
      : "") || (document ? String(document).trim().split("/").pop().replace(/\.md$/i, "") : "");
  const articleType = typeof articleTypeRaw === "string" ? articleTypeRaw.trim() : "";
  const ruleDocs = ruleDocumentPaths(changesData);
  const involved = ruleDocForItem(item, ruleDocs);
  const base = {
    caseId: String(caseId ?? "").trim() || "attribution",
    articleType: articleType !== "" ? articleType : "AGENTS.md",
    crossType: false,
    projectSpecific: false,
    l3Registered: null,
    inScope: null,
    ruleAllows: null,
    skillBehavior: null,
    routeTypeCorrect: false,
    routeMissing: false,
    appliedRulesVerified: null,
    missingInfo: [],
  };
  if (!involved) {
    // 无相关规范/技能变更 → 仅当次上下文（US2 场景 5 / FR-029）。
    return { ...base, rootCause: "context-only", caseId: normalizeCaseId(base.caseId) };
  }
  if (/\.agents\/skills\//i.test(involved)) {
    // 技能路径变更：条文允许但技能执行问题（US2 场景 2 / FR-007）。
    return {
      ...base,
      rootCause: "skill-execution",
      ruleAllows: true,
      caseId: normalizeCaseId(base.caseId),
    };
  }
  if (/docs\/文章类型路由\.md$/i.test(involved)) {
    // 路由登记错误：类型正确但启用登记缺少应加载规范（US2 场景 1）。
    return {
      ...base,
      rootCause: "route-registration",
      routeTypeCorrect: true,
      routeMissing: true,
      caseId: normalizeCaseId(base.caseId),
    };
  }
  if (/docs\/rules\/l1\//i.test(involved)) {
    // L1 变更属职责匹配的跨类型要求（FR-006）。
    return {
      ...base,
      rootCause: "rule-gap",
      crossType: true,
      ruleAllows: false,
      caseId: normalizeCaseId(base.caseId),
    };
  }
  if (/docs\/rules\/l2\//i.test(involved)) {
    // L2 变更属单一文章类型增量（FR-006）。
    return {
      ...base,
      rootCause: "rule-gap",
      ruleAllows: false,
      caseId: normalizeCaseId(base.caseId),
    };
  }
  if (/docs\/rules\/l3\//i.test(involved) || /\.wenlab\/l3\.yaml$/i.test(involved)) {
    // 项目特有要求且 L3 登记在案（FR-006）。
    return {
      ...base,
      rootCause: "rule-gap",
      projectSpecific: true,
      l3Registered: true,
      ruleAllows: false,
      caseId: normalizeCaseId(base.caseId),
    };
  }
  // 其余规范/技能类路径（templates/、审查要点等）：层级待核对，保持开放。
  return {
    ...base,
    rootCause: "rule-gap",
    ruleAllows: false,
    missingInfo: [ATTRIBUTION_MISSING_LAYER],
    caseId: normalizeCaseId(base.caseId),
  };
}

/** 计算条目的归因建议（attributeCase 只读调用；失败时保持 null，不阻塞对账）。 */
function attributionDecisionOf({ item, caseId, changesData, contextSnapshot, document }) {
  try {
    const evidence = attributionEvidenceOf({
      item,
      caseId,
      changesData,
      contextSnapshot,
      document,
    });
    return attributeCase(evidence);
  } catch {
    return null;
  }
}

/** 归因决定的留痕/草稿摘要（开放状态保留缺项，不自动写规范）。 */
function attributionSummaryOf(decision) {
  if (!decision) {
    return {
      status: "open",
      landing: null,
      openReasons: ["missing-evidence"],
      missingInfo: ["归因证据无法解析，保持待核对"],
      note: "reconcile 无法解析归因证据",
    };
  }
  const landing = decision.landing
    ? {
        kind: decision.landing.kind,
        mode: decision.landing.mode,
        target: decision.landing.target,
        affectedTypes: [...(decision.landing.affectedTypes ?? [])],
        scopeDescription: decision.landing.scopeDescription ?? "",
        expectedBehavior: decision.landing.expectedBehavior ?? "",
      }
    : null;
  return {
    status: decision.status,
    landing,
    openReasons: [...(decision.openReasons ?? [])],
    missingInfo: [...(decision.missingInfo ?? [])],
    note:
      decision.status === "landed"
        ? "归因落点已由 evidence-attribution 从对账材料推导"
        : "归因判别输入不足，保持开放，待归因环节补充证据",
  };
}

/**
 * 在证据根目录案例注册表中检索可合并的既有案例（T025，FR-012 案例检索）。
 *
 * 使用 evidence-cases 的 findCases 检索，按匹配强度确定性选择最可能的既有案例：
 *   1) 条目标识精确命中（itemId）；
 *   2) 同轮次且条目引用精确命中（runId + ref）；
 *   3) 同影响文档且条目引用精确命中（document + ref）。
 * 检索不到时返回 null，由调用方新建案例草稿。
 */
function lookupCaseForItem(records, { itemId, runId, ref, document }) {
  if (!Array.isArray(records) || records.length === 0) {
    return null;
  }
  const pickStrong = (hits, predicate) =>
    (hits ?? []).find((entry) => entry && predicate(entry.matchedBy ?? [])) ?? null;
  if (typeof itemId === "string" && itemId !== "") {
    const strong = pickStrong(findCases(records, { itemId, runId }), (matched) =>
      matched.includes("itemId")
    );
    if (strong) {
      return strong;
    }
  }
  if (typeof runId === "string" && runId !== "" && typeof ref === "string" && ref !== "") {
    const strong = pickStrong(
      findCases(records, { runId, ref }),
      (matched) => matched.includes("runId") && matched.includes("ref")
    );
    if (strong) {
      return strong;
    }
  }
  if (typeof ref === "string" && ref !== "" && typeof document === "string" && document !== "") {
    const strong = pickStrong(
      findCases(records, { ref, document }),
      (matched) => matched.includes("document") && matched.includes("ref")
    );
    if (strong) {
      return strong;
    }
  }
  return null;
}

/** 既有案例草稿的文件路径（record.source.caseDraftPath 可能为绝对或相对路径）。 */
function existingDraftPath(record, rootResolved) {
  const relative = record?.source?.caseDraftPath ?? null;
  if (typeof relative === "string" && relative !== "") {
    return path.join(rootResolved, relative);
  }
  return null;
}

/**
 * 向既有案例追加本轮证据（T025，FR-004 新证据追加）。
 *
 * 读取既有案例草稿（若存在，保留人工填写的「回归结果」），在既有案例记录之上把
 * 本轮对账证据作为新事件追加，累计影响范围（被影响文档与规范/技能条文跨事件并集），
 * 再重新渲染案例草稿并原子写回。不覆盖既有记录与人工字段；任意一步失败时返回既有
 * 草稿路径（或落空），由调用方回退为仅关联，不阻塞对账。
 *
 * @returns {Promise<string|null>} 案例草稿路径（写入或回退位置）。
 */
async function appendCaseEvidence({
  rootResolved,
  runDir,
  existing,
  item,
  changesData,
  gitVerification,
  now,
}) {
  const caseId = normalizeCaseId(existing.caseId);
  let record;
  try {
    record = normalizeCaseRecord(existing);
  } catch {
    record = null;
  }
  if (!record) {
    return existingDraftPath(existing, rootResolved);
  }
  // 保留人工填写的「回归结果」：优先读取既有草稿原文合入记录。
  const draftPath = existingDraftPath(existing, rootResolved);
  if (draftPath) {
    try {
      const draftText = await fs.readFile(draftPath, "utf8");
      mergeDraftIntoRecord(record, parseCaseDraft(draftText));
    } catch {
      // 草稿缺失或不可解析时保留已收集记录携带的回归结果。
    }
  }
  const material = materialFromChanges(changesData, gitVerification);
  const appended = {
    eventIndex: (record.events ?? []).length + 1,
    recordedAt: now,
    originalIssue: originalIssueFromDisposed(item),
    revision: {
      baseVersion: typeof changesData?.baseVersion === "string" ? changesData.baseVersion : null,
      candidateVersion:
        typeof changesData?.candidateVersion === "string" ? changesData.candidateVersion : null,
    },
    material,
  };
  const sourceChanged =
    typeof changesData?.oldSource === "string" &&
    typeof changesData?.newSource === "string" &&
    changesData.newSource !== changesData.oldSource;
  record.events = [...(record.events ?? []), appended];
  record.originalIssue = appended.originalIssue;
  record.revision = {
    baseVersion: appended.revision.baseVersion,
    candidateVersion: appended.revision.candidateVersion,
    sourceChanged,
  };
  // 影响范围取并集：追加证据时被影响文档与规范/技能条文跨事件累计保留（FR-002/FR-004）。
  const changedDocs = new Set(record.impactScope?.changedDocs ?? []);
  const ruleDocs = new Set(record.impactScope?.ruleDocs ?? []);
  for (const doc of material.changedDocs ?? []) {
    changedDocs.add(doc);
  }
  for (const doc of material.ruleDocs ?? []) {
    ruleDocs.add(doc);
  }
  record.impactScope = {
    document: record.impactScope?.document ?? material.document ?? null,
    changedDocs: [...changedDocs].sort(),
    ruleDocs: [...ruleDocs].sort(),
  };
  const dest = draftPath ?? path.join(runDir, CASE_DRAFT_DIR, `${sanitizeRunToken(caseId)}.md`);
  await atomicWriteTextVerified(dest, renderCaseDraft(record));
  return dest;
}

/**
 * 为需要建立案例的条目生成候选案例草稿，或合并进既有案例并追加本轮证据（T025）。
 *
 * 优先级（FR-012 案例检索、FR-004 重复合并与证据追加）：
 *   1) 既有变更材料（changes.cases）中已关联同一条目 → 关联复用，不新建草稿；
 *   2) 证据根目录案例注册表中检索命中（条目标识/同轮次引用/同文档引用）→ 合并进
 *      既有案例并追加本轮证据，保留原 caseId 与人工「回归结果」；
 *   3) 未命中 → 新建候选案例草稿（含 T024 归因建议）。
 * 注册表检索或追加失败时回退为仅关联/新建，绝不阻塞对账。
 *
 * @returns {Promise<{registered: Array<object>, merged: Array<object>}>}
 *           registered：新建或由既有材料复用的注册项；merged：合并进既有案例的项。
 */
async function materializeCaseDrafts({
  runDir,
  runId,
  disposedItems,
  existingCases,
  changesData,
  registryRecords,
  contextSnapshot,
  gitVerification,
  rootResolved,
  now,
}) {
  const registered = [];
  const merged = [];
  for (const item of disposedItems) {
    if (item.caseRequirement !== CASE_REQUIREMENTS.createOrAssociate || item.linkage.caseId) {
      continue;
    }
    const existingFromChanges = existingCaseFor(existingCases, item.itemId, item.ref, runId);
    if (existingFromChanges !== null) {
      // 已由既有变更材料登记关联：复用并记录到留痕（不新建草稿、不重复立案）。
      item.linkage.caseId = existingFromChanges;
      item.linkage.tracedTo = existingFromChanges;
      item.linkage.tracedToSource = "既有案例（changes 材料）";
      item.linkage.tracingPending = false;
      registered.push({
        caseId: existingFromChanges,
        caseDraftPath: item.linkage.caseDraftPath ?? null,
        itemId: item.itemId || null,
        ref: item.ref,
        verdict: item.disposition.status,
        created: false,
        mergedFromChanges: true,
        evidenceAppended: false,
      });
      continue;
    }
    // 案例检索：在证据根目录案例注册表中按强度寻找同一案例。
    const existing = lookupCaseForItem(registryRecords, {
      itemId: item.itemId,
      runId,
      ref: item.ref,
      document: changesData?.document ?? null,
    });
    if (existing) {
      // 重复合并 + 新证据追加（FR-004）。
      const caseId = existing.record.caseId;
      item.linkage.caseId = caseId;
      item.linkage.tracedTo = caseId;
      item.linkage.tracedToSource = "既有案例（证据根目录检索）";
      item.linkage.tracingPending = false;
      item.linkage.mergedIntoExisting = true;
      item.linkage.evidenceAppended = true;
      let caseDraftPath = existingDraftPath(existing.record, rootResolved) ?? null;
      try {
        caseDraftPath = await appendCaseEvidence({
          rootResolved,
          runDir,
          existing: existing.record,
          item,
          changesData,
          gitVerification,
          now,
        });
      } catch {
        // 追加失败时回退为仅关联（caseDraftPath 保持既有草稿路径或 null）。
      }
      item.linkage.caseDraftPath = caseDraftPath;
      merged.push({
        caseId,
        caseDraftPath,
        itemId: item.itemId || null,
        ref: item.ref,
        verdict: item.disposition.status,
        created: false,
        merged: true,
        evidenceAppended: true,
      });
      continue;
    }
    // 未命中：新建候选案例草稿（唯一人工占位为「## 回归结果」，附 T024 归因建议）。
    const caseId = candidateCaseId(runId, item.itemId || item.ref);
    const modelSource = item.modelSource?.text ?? "";
    const attributionDecision = attributionDecisionOf({
      item,
      caseId,
      changesData,
      contextSnapshot,
      document: changesData?.document ?? null,
    });
    const attribution = attributionSummaryOf(attributionDecision);
    const approval = {
      caseId,
      caseDraftPath: path.join(runDir, CASE_DRAFT_DIR, `${sanitizeRunToken(caseId)}.md`),
      itemId: item.itemId || null,
      ref: item.ref,
      verdict: item.disposition.status,
    };
    const content = caseDraftMarkdown({
      caseId,
      runId,
      itemId: item.itemId || "",
      ref: item.ref,
      verdict: item.disposition.reason,
      document: changesData?.document ?? null,
      baseVersion: changesData?.baseVersion ?? null,
      candidateVersion: changesData?.candidateVersion ?? null,
      modelSource: modelSource || "未知（缺少模型来源）",
      attribution,
    });
    await atomicWriteTextVerified(approval.caseDraftPath, content);
    item.linkage.caseId = caseId;
    item.linkage.caseDraftCreated = true;
    item.linkage.caseDraftPath = approval.caseDraftPath;
    registered.push({ ...approval, created: true, attribution });
  }
  return { registered, merged };
}

// ─────────────────────────────────────────────────────────────────────────────
// 对账工作流
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 对账：逐项比较原稿、前一工作稿与当前输入（候选工作稿），结合既有变更材料生成
 * 留痕、待处理清单与候选案例草稿。
 *
 * 退出码（契约 review-evidence-cli.md）：
 *   0 = 对账完成（含生成待办）；重复同输入重用结果；
 *   2 = 输入、配置、快照或执行错误（保留旧状态，不写留痕）。
 *
 * @param {object} input
 * @param {string} input.root 证据根目录（已存在）。
 * @param {string} input.draft 当前输入（候选工作稿）文件路径。
 * @param {string|object} [input.changes] 既有变更材料文件路径或已解析对象（可选）。
 * @returns {Promise<object>} { exitCode, runId, trace, tracePath,
 *           reused, eventsAdded, summary, todos, candidateCases }。
 */
export async function reconcileEvidence({ root, draft, changes } = {}) {
  const rootResolved = path.resolve(String(root ?? ""));
  let rootStat;
  try {
    rootStat = await fs.stat(rootResolved);
  } catch (failure) {
    return {
      exitCode: 2,
      summary: { reason: `证据根目录不可用：${rootResolved}（${failure.message}）` },
      trace: null,
      tracePath: null,
      totalEvents: 0,
    };
  }
  if (!rootStat.isDirectory()) {
    return {
      exitCode: 2,
      summary: { reason: `证据根目录不是目录：${rootResolved}` },
      trace: null,
      tracePath: null,
      totalEvents: 0,
    };
  }
  if (typeof draft !== "string" || draft.trim() === "") {
    return {
      exitCode: 2,
      summary: { reason: "缺少候选工作稿路径（--draft）" },
      trace: null,
      tracePath: null,
      totalEvents: 0,
    };
  }
  const draftPath = path.resolve(draft);
  let draftBytes;
  try {
    draftBytes = await fs.readFile(draftPath);
  } catch (failure) {
    return {
      exitCode: 2,
      summary: { reason: `无法读取候选工作稿：${draftPath}（${failure.message}）` },
      trace: null,
      tracePath: null,
      totalEvents: 0,
    };
  }
  const draftText = draftBytes.toString("utf8").replace(/^\uFEFF/, "");
  const draftDigest = versionOf(draftBytes);
  let candidateScanned;
  try {
    candidateScanned = scanReviewMarkdown(draftText);
  } catch (failure) {
    return {
      exitCode: 2,
      summary: { reason: `候选工作稿解析失败：${failure.message}` },
      trace: null,
      tracePath: null,
      totalEvents: 0,
    };
  }

  // 既有变更材料：文件形式读取并校验；对象形式直接归一化。
  let changesData = null;
  let changesRawDigest = null;
  if (typeof changes === "string" && changes.trim() !== "") {
    let changesBytes;
    try {
      changesBytes = await fs.readFile(path.resolve(changes));
    } catch (failure) {
      return {
        exitCode: 2,
        summary: { reason: `无法读取既有变更材料：${changes}（${failure.message}）` },
        trace: null,
        tracePath: null,
        totalEvents: 0,
      };
    }
    changesRawDigest = versionOf(changesBytes);
    let parsed;
    try {
      parsed = JSON.parse(changesBytes.toString("utf8").replace(/^\uFEFF/, ""));
    } catch (failure) {
      return {
        exitCode: 2,
        summary: { reason: `既有变更材料解析失败：${changes}（${failure.message}）` },
        trace: null,
        tracePath: null,
        totalEvents: 0,
      };
    }
    try {
      changesData = normalizeChangesDocument(parsed);
    } catch (failure) {
      return {
        exitCode: 2,
        summary: {
          reason: `既有变更材料结构无效：${failure instanceof Error ? failure.message : String(failure)}`,
        },
        trace: null,
        tracePath: null,
        totalEvents: 0,
      };
    }
  } else if (changes !== undefined && changes !== null) {
    try {
      changesData = normalizeChangesDocument(changes);
      changesRawDigest = versionOf(String(JSON.stringify(changes)));
    } catch (failure) {
      return {
        exitCode: 2,
        summary: {
          reason: `既有变更材料结构无效：${failure instanceof Error ? failure.message : String(failure)}`,
        },
        trace: null,
        tracePath: null,
        totalEvents: 0,
      };
    }
  }

  // 确定轮次：优先既有材料；其次按候选摘要探测定版注册表；最后回退 run。
  let runId = changesData?.runId || "";
  if (runId === "") {
    const probe = await probeRunByDraftDigest(rootResolved, draftDigest);
    if (probe) {
      runId = probe;
    }
  }
  if (runId === "") {
    runId = "run";
  }
  const runDir = path.join(rootResolved, sanitizeRunToken(runId));

  // 轮次内基线：采集记录（原稿）、前一工作稿与上下文副本。
  const captureRecord = await readJsonFile(path.join(runDir, CAPTURE_RECORD_NAME));
  const originalItems = captureRecord ? rebuildOriginalItems(captureRecord) : [];
  const originalAvailable = captureRecord !== null && Array.isArray(captureRecord.items);
  const originalDigest =
    captureRecord?.original?.digest && typeof captureRecord.original.digest === "string"
      ? captureRecord.original.digest
      : null;

  let priorItems = [];
  let priorDigest = null;
  let priorAvailable = false;
  const priorPath = path.join(runDir, WORK_FILE_NAME);
  try {
    const priorBytes = await fs.readFile(priorPath);
    priorDigest = versionOf(priorBytes);
    priorAvailable = true;
    priorItems = scanReviewMarkdown(priorBytes.toString("utf8").replace(/^\uFEFF/, "")).items;
  } catch {
    // 无前一工作稿时按缺失处理。
  }

  const contextSnapshot = await readJsonFile(path.join(runDir, CONTEXT_SNAPSHOT_NAME));
  const document =
    changesData?.document ||
    (contextSnapshot?.target?.document ? String(contextSnapshot.target.document) : "") ||
    null;

  const candidateItems = candidateScanned.items;
  const originalLookup = buildLookup(originalItems);
  const priorLookup = buildLookup(priorItems);
  const ruleDocs = ruleDocumentPaths(changesData);

  // T014：实际 Git 差异、版本与修订关联核验 + 拆合对应关系（只读，不新增依赖）。
  // 核验失败或 Git 不可用时回退到既有的材料判定，绝不因核验失败阻塞对账。
  const gitVerification = await collectGitVerification({
    scopeCandidates: [rootResolved, process.cwd()],
    changesData,
    document,
  });
  const splitMerge = detectItemSplitMerge({ originalItems, candidateItems });

  const disposed = candidateItems.map((item, index) =>
    disposeItem({
      item,
      original: matchBaseline(originalLookup, item),
      prior: matchBaseline(priorLookup, item),
      originalAvailable,
      changesData,
      document,
      ruleDocs,
      verification: gitVerification,
      splitMerge: { relation: splitMerge.relations[index] ?? null },
    })
  );

  const todos = buildTodos({
    disposed,
    originalItems,
    priorItems,
    candidateItems,
    ruleDocs,
  });

  // T014：实际 Git 差异中的未登记变更（绕过技能直接修改、对账后再次编辑等）
  // 追加为待办，须补齐处置或核验后才能常规接收（FR-013/FR-027/SC-005）。
  for (const change of gitVerification.unprocessedChanges ?? []) {
    todos.push({
      kind: TODO_KINDS.unprocessedChange,
      ref: null,
      itemId: null,
      detail: change.reason,
    });
  }

  const existingCases = changesData?.cases ?? [];
  // T025：检索证据根目录既有案例注册表（证据集合成自既有留痕与案例草稿）。
  // 注册表不可用时回退为空，缺失仅影响检索/合并，不阻塞对账。
  const caseRegistry = await collectCasesUnderRoot(rootResolved).catch(() => []);
  const now = new Date().toISOString();
  const { registered: registeredCases, merged: mergedCases } = await materializeCaseDrafts({
    runDir,
    runId,
    disposedItems: disposed,
    existingCases,
    changesData,
    registryRecords: caseRegistry,
    contextSnapshot,
    gitVerification,
    rootResolved,
    now,
  });

  // 汇总新建/复用与合并两类案例注册，写入留痕事件（合并项标记 merged 与证据追加）。
  const candidateCaseRecords = [
    ...registeredCases.map((entry) => ({
      caseId: entry.caseId,
      caseDraftPath: entry.caseDraftPath,
      itemId: entry.itemId,
      ref: entry.ref,
      verdict: entry.verdict,
      created: entry.created === true,
      merged: entry.merged === true || entry.mergedFromChanges === true,
      mergedFromChanges: entry.mergedFromChanges === true,
      evidenceAppended: entry.evidenceAppended === true,
      attribution: entry.attribution ?? null,
    })),
    ...mergedCases.map((entry) => ({
      caseId: entry.caseId,
      caseDraftPath: entry.caseDraftPath,
      itemId: entry.itemId,
      ref: entry.ref,
      verdict: entry.verdict,
      created: false,
      merged: true,
      mergedFromChanges: false,
      evidenceAppended: entry.evidenceAppended === true,
    })),
  ];

  const sourceChanged =
    typeof changesData?.oldSource === "string" &&
    typeof changesData?.newSource === "string" &&
    changesData.newSource !== changesData.oldSource;

  // 本轮事件与输入身份（同一输入重复提交 → 重用，不重复写事件）。
  const inputIdentity = versionOf(
    JSON.stringify([draftDigest, changesRawDigest, originalDigest, priorDigest])
  );
  const event = {
    eventIndex: 0,
    recordedAt: now,
    input: {
      identity: inputIdentity,
      draftDigest,
      changesDigest: changesRawDigest,
      originalDigest,
      priorDraftDigest: priorDigest,
    },
    documentChanges: {
      document: document ?? null,
      baseVersion: changesData?.baseVersion ?? null,
      candidateVersion: changesData?.candidateVersion ?? null,
      oldSourceAvailable: typeof changesData?.oldSource === "string",
      newSourceAvailable: typeof changesData?.newSource === "string",
      sourceChanged,
      differences: changesData ? changesData.differences : [],
      gitVerification: {
        gitAvailable: gitVerification.gitAvailable,
        worktreeRoot: gitVerification.worktreeRoot,
        baseSha: gitVerification.baseSha,
        candidateSha: gitVerification.candidateSha,
        versionsResolved: gitVerification.versionsResolved,
        unprocessedChangeCount: (gitVerification.unprocessedChanges ?? []).length,
      },
    },
    itemMapping: {
      summary: splitMerge.summary,
      relations: candidateItems.map((item, index) => ({
        ref: item.ref,
        relation: splitMerge.relations[index] ?? null,
      })),
    },
    items: disposed.map((entry) => ({
      itemId: entry.itemId,
      ref: entry.ref,
      number: entry.number,
      comparison: entry.comparison,
      review: entry.review,
      note: entry.note,
      bodyFix: entry.bodyFix,
      disposition: entry.disposition,
      caseRequirement: entry.caseRequirement,
      linkage: entry.linkage,
      reusable: entry.reusable,
      modelSource: entry.modelSource ?? { text: "", verification: "unknown" },
      todoKind: entry.todoKind ?? null,
    })),
    todos,
    candidateCases: candidateCaseRecords,
  };

  const tracePath = path.join(runDir, RECONCILE_RECORD_NAME);
  const existingTrace = await readJsonFile(tracePath);
  const events = Array.isArray(existingTrace?.Events) ? existingTrace.Events : [];
  const lastInput = events.length > 0 ? events[events.length - 1].input : null;
  const reused = lastInput !== null && lastInput.identity === inputIdentity;
  let eventsAdded = 0;
  if (!reused) {
    event.eventIndex = events.length + 1;
    events.push(event);
    eventsAdded = 1;
  }

  const pendingCount = disposed.filter((entry) => entry.disposition.pending === true).length;
  const caseRequiredCount = disposed.filter(
    (entry) => entry.caseRequirement === CASE_REQUIREMENTS.createOrAssociate
  ).length;
  const duplicateCount = disposed.filter(
    (entry) => entry.caseRequirement === CASE_REQUIREMENTS.traceExisting
  ).length;
  const noNewCaseCount = disposed.filter(
    (entry) => entry.caseRequirement === CASE_REQUIREMENTS.noNewCase
  ).length;
  const confirmations = {
    defects: disposed.filter((entry) => entry.disposition.status === DISPOSITIONS.confirmedDefect)
      .length,
    falsePositives: disposed.filter(
      (entry) => entry.disposition.status === DISPOSITIONS.confirmedFalsePositive
    ).length,
    misses: disposed.filter((entry) => entry.disposition.status === DISPOSITIONS.confirmedMiss)
      .length,
  };

  const trace = {
    schema: RECONCILE_SCHEMA,
    runId,
    createdAt: existingTrace?.createdAt ?? now,
    lastInput: { identity: inputIdentity, draftDigest, changesDigest: changesRawDigest },
    baselines: {
      original: {
        available: originalAvailable,
        digest: originalDigest,
      },
      priorDraft: {
        available: priorAvailable,
        digest: priorDigest,
      },
      candidate: {
        digest: draftDigest,
        newlineStyle: candidateScanned.newlineStyle,
        itemCount: candidateItems.length,
      },
      changes: {
        available: changesData !== null,
        digest: changesRawDigest,
      },
      git: {
        gitAvailable: gitVerification.gitAvailable,
        worktreeRoot: gitVerification.worktreeRoot,
        versionsResolved: gitVerification.versionsResolved,
        baseSha: gitVerification.baseSha,
        candidateSha: gitVerification.candidateSha,
      },
      caseRegistry: {
        available: true,
        recordCount: caseRegistry.length,
        mergedCount: mergedCases.length,
      },
    },
    Events: events,
    summary: {
      status: reused ? "reused" : "reconciled",
      eventCount: events.length,
      itemCount: candidateItems.length,
      pendingCount,
      caseRequiredCount,
      duplicateCount,
      noNewCaseCount,
      confirmations,
      todoCount: todos.length,
      caseRegistryCount: caseRegistry.length,
      caseMergedCount: mergedCases.length,
      caseEvidenceAppendedCount: mergedCases.length,
    },
  };

  try {
    await atomicWriteText(tracePath, `${JSON.stringify(trace, null, 2)}\n`);
  } catch (failure) {
    return {
      exitCode: 2,
      summary: { reason: `无法写入留痕：${tracePath}（${failure.message}）` },
      trace: null,
      tracePath,
      totalEvents: events.length,
    };
  }

  return {
    exitCode: 0,
    runId,
    tracePath,
    trace,
    reused,
    eventsAdded,
    totalEvents: events.length,
    todos,
    candidateCases: candidateCaseRecords,
    summary: trace.summary,
    event: reused ? events[events.length - 1] : event,
  };
}

/** 在证据根目录下按候选摘要探测匹配的采集记录轮次。 */
async function probeRunByDraftDigest(root, draftDigest) {
  const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue;
    }
    const record = await readJsonFile(path.join(root, entry.name, CAPTURE_RECORD_NAME));
    if (record && record.schema && typeof record.work?.digest === "string") {
      if (record.work.digest === draftDigest && typeof record.runId === "string") {
        return record.runId;
      }
    }
  }
  return null;
}

// ─────────────────────────────────────────────────────────────────────────────
// 结果格式化（供命令入口输出）
// ─────────────────────────────────────────────────────────────────────────────

/** 把对账结果格式化为可定位的诊断文本（供 T019 命令入口输出，不写文件）。 */
export function formatReconcileResult(result) {
  if (result.summary?.reason) {
    return [`reconcile: ${result.summary.reason}`, "result: ERROR（2）"].join("\n");
  }
  const event = result.event;
  const lines = [
    `reconcile: ${result.runId} ${result.reused ? "复用已保存留痕（同输入）" : "已生成留痕"}（${result.summary.itemCount} items、${result.summary.pendingCount} 待处理、${result.summary.caseRequiredCount} 需关联或建立案例）`,
    `  trace: ${result.tracePath}`,
  ];
  for (const item of event?.items ?? []) {
    if (item.todoKind || item.disposition.pending) {
      lines.push(`  todo [${item.ref}] ${item.disposition.reason}（${item.disposition.status}）`);
    } else if (item.caseRequirement !== CASE_REQUIREMENTS.none) {
      const linked =
        item.linkage.caseId || item.linkage.tracedTo || item.linkage.noNewCaseReason || "—";
      lines.push(
        `  [${item.ref}] ${item.disposition.reason}（${item.caseRequirement}；${linked}）`
      );
    } else {
      lines.push(`  [${item.ref}] ${item.disposition.reason}（${item.disposition.status}）`);
    }
  }
  for (const todo of event?.todos ?? []) {
    if (!(todo.kind === "review-unfilled" || todo.kind === "invalid-review")) {
      lines.push(`  todo [${todo.ref ?? "—"}] ${todo.detail}（${todo.kind}）`);
    }
  }
  for (const entry of event?.candidateCases ?? []) {
    if (entry.merged === true) {
      lines.push(
        `  case ${entry.caseId} → ${entry.caseDraftPath ?? "（无草稿）"}（${
          entry.evidenceAppended === true ? "合并并追加本轮证据" : "关联既有案例"
        }）`
      );
    } else {
      lines.push(
        `  case ${entry.caseId} → ${entry.caseDraftPath ?? "（无草稿）"}${
          entry.created === true ? "（新建候选）" : "（关联既有）"
        }`
      );
    }
  }
  lines.push(
    result.exitCode === 0
      ? "result: PASS（0），对账留痕已保存（待办与案例归因见上；不保证正式发布通过）"
      : `result: FAIL（${result.exitCode}）`
  );
  return lines.join("\n");
}

// ─────────────────────────────────────────────────────────────────────────────
// 指针命令面对账（T008：reconcile --pointer <file> [+ --commit <sha>]）
// ─────────────────────────────────────────────────────────────────────────────
//
// 契约依据（contracts/review-evidence-cli.md、spec.md FR-013/FR-014/FR-027）：
//   reconcile 只接受交接指针（JSON 唯一字段 draft，值是已存在的 work.md 绝对
//   路径）。先校验指针（失败退出码 1，不改写目标文档、不写批次目录），读取同
//   目录 original.md 与 context.json（缺失或不可解析退出码 2，保留旧文件），再
//   调用 validateWorkingDraft 只读校验工作稿（未通过退出码 1，绝不创建或覆盖
//   reconcile.json）。
//   有必改项（人工复核「确认缺陷」且非暂缓/重复/纯排版）时必须带 --commit，该
//   提交须在目标 git 仓库中解析（无法解析退出码 2）且恰好只有一个父提交（否则
//   退出码 1），每项必改目标文档必须出现在 git diff <parent> <sha> --name-only
//   中（否则退出码 1）。无必改项时不得带 --commit（否则退出码 1），并确认目标
//   文档相对 context.json 复核 SHA 没有新差异、工作区（含暂存区）也没有这些
//   文档的未提交修改（否则退出码 1）。行号不参与判断。
//   通过后只在批次目录写入 trace.md、reconcile.json 与 cases/（案例草稿经
//   evidence-store 批次原语）；同一工作稿摘要与同一 SHA 重复执行时重用已有
//   reconcile.json，事件数量不重复增加。验证或提交核对失败时绝不覆盖已有的
//   reconcile.json。

/** 取首个非空字符串（全部为空或非字符串时返回空串）。 */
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

/** 收集 context.json 中声明的目标文档 / 审阅范围（POSIX 相对路径，去重）。 */
function declaredScopeDocs(contextData) {
  if (contextData === null || typeof contextData !== "object" || Array.isArray(contextData)) {
    return [];
  }
  const out = [];
  const push = (value) => {
    if (typeof value === "string" && value.trim() !== "") {
      out.push(value.trim().replace(/\\/g, "/"));
    }
  };
  push(contextData.target?.document);
  const scope = contextData.scope;
  if (scope !== null && typeof scope === "object" && !Array.isArray(scope)) {
    if (Array.isArray(scope.documents)) {
      for (const entry of scope.documents) {
        push(typeof entry === "string" ? entry : entry?.path);
      }
    } else {
      push(scope.document);
    }
    if (Array.isArray(scope.files)) {
      for (const entry of scope.files) {
        push(typeof entry === "string" ? entry : entry?.path);
      }
    }
    if (Array.isArray(scope.paths)) {
      for (const entry of scope.paths) {
        push(typeof entry === "string" ? entry : entry?.path);
      }
    }
  }
  return [...new Set(out)];
}

/** 剥离「位置」文本末尾的行号范围（AGENTS.md:84-140、doc:12 等）。 */
function stripLineRangeSuffix(value) {
  return String(value ?? "")
    .replace(/:\d+(?:\s*[-–—]\s*\d+)?\s*$/u, "")
    .trim();
}

/**
 * 把单个文档候选规整为相对 repoRoot 的 POSIX 路径；无法规整时返回 null。
 * 支持 file:// 绝对路径、Windows 盘符路径与相对路径；绝对路径在 repoRoot 之外
 * 时回退为 basename（位置中的行号已剥离）。
 */
function normalizeDocumentCandidate(value, repoRoot) {
  let raw = String(value ?? "").trim();
  if (raw.startsWith("[") && raw.endsWith("]")) {
    raw = raw.slice(1, -1).trim();
  }
  raw = stripLineRangeSuffix(raw);
  if (/^file:/i.test(raw)) {
    raw = raw.replace(/^file:\/\//i, "").replace(/^\/+/, "");
  }
  if (raw === "") {
    return null;
  }
  const normalized = raw.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
  if (normalized === "") {
    return null;
  }
  if (/^[A-Za-z]:\//.test(normalized) || normalized.startsWith("/")) {
    let absolute = normalized;
    if (absolute.startsWith("/") && /^\/[A-Za-z]:\//.test(absolute)) {
      absolute = absolute.slice(1);
    }
    const relative = path.relative(repoRoot, absolute).split(path.sep).join("/");
    if (relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative)) {
      return relative;
    }
    const base = normalized.split("/").pop();
    return base && base !== "" ? base : null;
  }
  return normalized;
}

/**
 * 从条目的「位置」字段提取目标文档相对路径（POSIX）。兼容：
 *   - [AGENTS.md:84-140](file:///...) 与 [AGENTS.md:84-140](file:///D:/repo/AGENTS.md)（优先链接文本，其次 URL）；
 *   - AGENTS.md:84-140、docs/foo.md 等裸文本（剥离行号后缀）。
 * 行号不参与对账是否通过的判断。无法提取时返回 null。
 */
export function extractDocumentPath(locationText, repoRoot) {
  const candidates = [];
  const pushCandidate = (value) => {
    const text = String(value ?? "").trim();
    if (text !== "" && !candidates.includes(text)) {
      candidates.push(text);
    }
  };
  for (const rawLine of String(locationText ?? "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "") {
      continue;
    }
    const link = line.match(/\[([^\]]+)\]\(([^)]+)\)/);
    if (link) {
      pushCandidate(link[1]);
      pushCandidate(link[2]);
    } else {
      pushCandidate(line);
    }
  }
  for (const candidate of candidates) {
    const resolved = normalizeDocumentCandidate(candidate, repoRoot);
    if (resolved) {
      return resolved;
    }
  }
  return null;
}

/** 规范化 git 路径用于差异列表成员判定。 */
function normalizeGitPath(value) {
  return String(value ?? "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .replace(/\/+$/, "");
}

/** 读取提交的父提交列表；读取失败返回 null。 */
async function gitRevParents(sha, { cwd }) {
  const { exitCode, stdout } = await runGit(["rev-list", "--parents", "-n", "1", sha], { cwd });
  if (exitCode !== 0) {
    return null;
  }
  const tokens = String(stdout ?? "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  return tokens.length > 0 ? tokens.slice(1) : null;
}

/** 读取一次提交相对另一提交的路径差异（NUL 分隔，避免引号转义干扰）。 */
async function gitDiffNameOnly(from, to, { cwd }) {
  const { exitCode, stdout } = await runGit(["diff", "--name-only", "-z", from, to], { cwd });
  if (exitCode !== 0) {
    return null;
  }
  return String(stdout ?? "")
    .split("\0")
    .map((value) => value.trim())
    .filter((value) => value !== "");
}

/** 依据人工复核取值派生条目的处置（只读，全部由人工字段决定）。 */
function dispositionForReview({ reviewRaw, noteSignal, typography, supplement }) {
  if (reviewRaw === "证据不足") {
    return {
      status: DISPOSITIONS.insufficientEvidence,
      pending: true,
      reason: "证据不足：保留待处理，不产生误报/漏报确认，也不建立案例",
    };
  }
  if (reviewRaw === "范围外") {
    return {
      status: DISPOSITIONS.outOfScope,
      pending: false,
      reason: "判定范围外：本轮不构成缺陷或误报，无需新建案例",
    };
  }
  if (reviewRaw === "确认误报") {
    return {
      status: DISPOSITIONS.confirmedFalsePositive,
      pending: false,
      reason: "确认误报：须关联已有案例或建立候选案例草稿，供回归防复发",
    };
  }
  if (noteSignal === "defer") {
    return {
      status: DISPOSITIONS.confirmedDefectDeferred,
      pending: true,
      reason: "确认缺陷但暂缓：保留待处理，暂不建立案例",
    };
  }
  if (noteSignal === "duplicate") {
    return {
      status: DISPOSITIONS.confirmedDefectDuplicate,
      pending: false,
      reason: "确认为重复：追溯已有记录，不新建案例",
    };
  }
  if (typography) {
    return {
      status: DISPOSITIONS.confirmedDefect,
      pending: false,
      reason: "确认缺陷（纯排版）：仅排版调整，不属于必改项，可凭理由结束",
    };
  }
  if (supplement) {
    return {
      status: DISPOSITIONS.confirmedMiss,
      pending: false,
      reason: "确认漏报（补充条目且人工说明确认漏报）：须关联已有案例或建立候选案例草稿",
    };
  }
  return {
    status: DISPOSITIONS.confirmedDefect,
    pending: false,
    reason: "确认缺陷：目标文档须出现在对账提交相对父提交的路径差异中（不做语义核对）",
  };
}

/** 判定是否可复用规范缺陷（FR-029）：判定依据或条目所在文档引用本次已变更的规则文档。 */
function reusableDefectCheck({ basis, itemDocument, diffDocs }) {
  if (!Array.isArray(diffDocs)) {
    return false;
  }
  const ruleDocs = diffDocs.filter((doc) => RULE_PATH_RE.test(doc));
  for (const doc of ruleDocs) {
    if (basisMentions(basis, doc)) {
      return true;
    }
    if (itemDocument !== null && sameDocument(itemDocument, doc)) {
      return true;
    }
  }
  return false;
}

/** 从 context.json 提取当时适用的规范视图（案例草稿「历史规范」）。 */
function normsFromContextSnapshot(contextSnapshot) {
  const rules = contextSnapshot?.applicableRules;
  if (rules === null || typeof rules !== "object") {
    return { available: false, articleType: null, l1: [], l2: [], l3: null, citedClause: null };
  }
  const toStrings = (value) =>
    Array.isArray(value)
      ? value
          .map((entry) => (typeof entry === "string" ? entry.trim().replace(/\\/g, "/") : ""))
          .filter((entry) => entry !== "")
      : [];
  const cited = rules.citedClause;
  return {
    available: true,
    articleType: typeof rules.articleType === "string" ? rules.articleType.trim() : null,
    l1: toStrings(rules.l1),
    l2: toStrings(rules.l2),
    l3: typeof rules.l3 === "string" ? rules.l3.trim() : null,
    citedClause:
      cited !== null && typeof cited === "object"
        ? {
            source: typeof cited.source === "string" ? cited.source.trim() : null,
            text: typeof cited.text === "string" ? cited.text.trim() : "",
            verifiedAt: typeof cited.verifiedAt === "string" ? cited.verifiedAt.trim() : null,
          }
        : null,
  };
}

/** 从处置说明中剥离前置的判定标签，避免在案例草稿「原问题」中重复展示。 */
function issueReasonOf(decision) {
  const raw = String(decision.disposition.reason ?? "").trim();
  return raw
    .replace(/^确认缺陷\s*[（(][^：:）)]*[）)]\s*[：:]\s*/, "")
    .replace(/^确认缺陷\s*[：:]\s*/, "")
    .replace(/^确认误报\s*[：:]\s*/, "")
    .replace(/^确认漏报\s*[（(][^：:）)]*[）)]\s*[：:]\s*/, "")
    .replace(/^确认漏报\s*[：:]\s*/, "");
}

/** 工作稿「人工说明」的展示值：占位/空表示未填写（案例草稿不留占位字段）。 */
function displayableNote(noteValue) {
  const text = String(noteValue ?? "").trim();
  return isUnfilledPlaceholder(text) ? "" : text;
}

/** 从当前对账材料构建新建案例记录（唯一人工字段为「回归结果」）。 */
function caseRecordForDecision({
  decision,
  caseId,
  runId,
  contextSnapshot,
  reviewSha,
  commitSha,
  sourceChanged,
  diffDocs,
  now,
}) {
  const revisionSuggestion = String(decision.revisionSuggestion ?? "").trim();
  const model =
    typeof decision.modelSource === "string" && decision.modelSource.trim() !== ""
      ? { text: decision.modelSource.trim(), verification: "unverified" }
      : null;
  const issue = {
    verdict: decision.disposition.status,
    dispositionStatus: decision.disposition.status,
    dispositionReason: issueReasonOf(decision),
    review: { filled: true, value: decision.review.value, valid: true, missing: false },
    note: {
      value: displayableNote(decision.review.note),
      signals: decision.review.noteSignal ? [decision.review.noteSignal] : [],
    },
    bodyFix: decision.bodyFix,
    revisionSuggestion,
  };
  const ruleDocs = [...diffDocs].filter((doc) => RULE_PATH_RE.test(doc));
  const record = normalizeCaseRecord({
    caseId,
    runId,
    item: {
      itemId: decision.itemId,
      ref: decision.ref,
      disposition: decision.disposition,
      review: issue.review,
      note: issue.note,
      bodyFix: decision.bodyFix,
      modelSource: model,
    },
    linkedItem: { itemId: decision.itemId, ref: decision.ref },
    originalIssue: issue,
    historicalNorms: normsFromContextSnapshot(contextSnapshot),
    revision: {
      baseVersion: reviewSha,
      candidateVersion: commitSha,
      sourceChanged,
    },
    impactScope: {
      document: decision.document ?? null,
      changedDocs: [...diffDocs],
      ruleDocs,
    },
    revisionSuggestion,
    modelSource: model,
    status: "initial-pending",
  });
  record.source.kind = "trace";
  record.source.caseDraftPath = null;
  record.events = [
    {
      eventIndex: 1,
      recordedAt: now,
      originalIssue: issue,
      revision: { baseVersion: reviewSha, candidateVersion: commitSha },
      material: {
        changesAvailable: true,
        document: decision.document ?? null,
        differences: decision.document
          ? [
              {
                document: decision.document,
                action: "updated",
                evidence: "目标文档出现在对账提交相对父提交的路径差异中",
              },
            ]
          : [],
        changedDocs: [...diffDocs],
        ruleDocs,
      },
    },
  ];
  return record;
}

/** 向既有案例草稿追加本轮证据（保留人工填写的「回归结果」与 caseId）。 */
async function appendBatchCaseEvidence({
  batchDir,
  caseName,
  existingRecord,
  decision,
  reviewSha,
  commitSha,
  sourceChanged,
  diffDocs,
  now,
}) {
  const merged = normalizeCaseRecord(existingRecord);
  try {
    const draftBytes = await readBatchCaseFile({ batchDir, caseName });
    if (draftBytes !== null) {
      const parsed = parseCaseDraft(draftBytes.toString("utf8").replace(/^\uFEFF/, ""));
      mergeDraftIntoRecord(merged, parsed);
    }
  } catch {
    // 草稿缺失或不可解析时保留记录携带的回归结果。
  }
  const eventIndex = (Array.isArray(merged.events) ? merged.events.length : 0) + 1;
  const issue = {
    verdict: decision.disposition.status,
    dispositionStatus: decision.disposition.status,
    dispositionReason: issueReasonOf(decision),
    review: { filled: true, value: decision.review.value, valid: true, missing: false },
    note: {
      value: displayableNote(decision.review.note),
      signals: decision.review.noteSignal ? [decision.review.noteSignal] : [],
    },
    bodyFix: decision.bodyFix,
  };
  const material = {
    changesAvailable: true,
    document: decision.document ?? null,
    differences: decision.document
      ? [
          {
            document: decision.document,
            action: "updated",
            evidence: "目标文档出现在对账提交相对父提交的路径差异中",
          },
        ]
      : [],
    changedDocs: [...diffDocs],
    ruleDocs: [...diffDocs].filter((doc) => RULE_PATH_RE.test(doc)),
  };
  merged.events = [
    ...(Array.isArray(merged.events) ? merged.events : []),
    {
      eventIndex,
      recordedAt: now,
      originalIssue: issue,
      revision: { baseVersion: reviewSha, candidateVersion: commitSha },
      material,
    },
  ];
  merged.originalIssue = issue;
  merged.revision = { baseVersion: reviewSha, candidateVersion: commitSha, sourceChanged };
  const changedDocs = new Set(merged.impactScope?.changedDocs ?? []);
  const ruleDocs = new Set(merged.impactScope?.ruleDocs ?? []);
  for (const doc of diffDocs) {
    changedDocs.add(doc);
    if (RULE_PATH_RE.test(doc)) {
      ruleDocs.add(doc);
    }
  }
  merged.impactScope = {
    document: merged.impactScope?.document ?? decision.document ?? null,
    changedDocs: [...changedDocs].sort(),
    ruleDocs: [...ruleDocs].sort(),
  };
  await writeBatchCaseFile({ batchDir, caseName, data: renderCaseDraft(merged) });
}

/** 渲染留痕 Markdown（无人工待填占位字段）。 */
function renderReconcileTrace(record) {
  const lines = [];
  lines.push("# 对账留痕（trace）", "");
  lines.push(`- 批次：${record.batch}`);
  lines.push(`- 复核 SHA：${record.reviewCommit}`);
  lines.push(`- 对账 SHA：${record.commit}`);
  lines.push(`- 唯一父提交：${record.parent ?? "（无必改项，不要求新提交）"}`);
  lines.push(`- 必改项：${record.hasRequiredChanges ? "有" : "无"}`);
  lines.push(
    `- 无新差异核验：${
      record.noNewDiffVerified
        ? "已确认（目标文档相对复核 SHA 无新差异、工作区无未提交修改）"
        : "不适用（有必改项时以提交差异为准）"
    }`
  );
  lines.push(`- 创建时间：${record.createdAt}`);
  lines.push(`- 最近对账：${record.reconciledAt}`);
  lines.push("");
  lines.push("## 版本摘要", "");
  lines.push(`- 原始报告摘要：${record.originalDigest}`);
  lines.push(`- 工作稿摘要：${record.workDigest}`);
  lines.push(
    `- 工作稿条目：${record.items?.length ?? 0} 项，必改 ${record.required?.length ?? 0} 项`
  );
  if (record.hasRequiredChanges) {
    lines.push("- 必改文档：");
    for (const entry of record.required ?? []) {
      lines.push(`  - ${entry.document}（${entry.ref}，inCommitDiff=${entry.inCommitDiff}）`);
    }
  }
  lines.push("");
  lines.push("## 事件记录", "");
  const noteDisplay = (item) => {
    const value = String(item?.note?.value ?? "").trim();
    return isUnfilledPlaceholder(value) ? "（无）" : value;
  };
  for (const event of record.Events ?? []) {
    lines.push(`### 事件 ${event.eventIndex}：${event.recordedAt}`, "");
    lines.push(`- 输入：工作稿摘要 ${event.input?.workDigest}，对账 SHA ${event.input?.commit}`);
    lines.push(
      `- 对账提交：${event.commit?.sha}（父提交 ${event.commit?.parent ?? "无"}；必改项=${
        event.commit?.hasRequiredChanges ? "有" : "无"
      }；无新差异核验=${event.commit?.noNewDiffVerified ? "通过" : "不适用"}）`
    );
    lines.push("- 条目处理：");
    for (const item of event.items ?? []) {
      lines.push(
        `  - [${item.itemId || item.ref}] 处置 ${item.disposition?.status ?? "未知"}；必改=${
          item.required ? "是" : "否"
        }${item.document ? `；目标文档 ${item.document}` : ""}`
      );
      lines.push(`    人工复核：${item.review?.value ?? ""}；人工说明：${noteDisplay(item)}`);
    }
    if ((event.candidateCases ?? []).length > 0) {
      lines.push("- 案例：");
      for (const entry of event.candidateCases ?? []) {
        lines.push(
          `  - ${entry.caseId} → ${entry.caseDraftPath}（${
            entry.created ? "新建草稿" : entry.merged ? "合并并追加证据" : "关联既有"
          }）`
        );
      }
    }
    lines.push("");
  }
  return `${lines.join("\n")}\n`;
}

/**
 * T008：按交接指针执行对账（reconcile --pointer <file> [+ --commit <sha>]）。
 *
 * 退出码（contracts/review-evidence-cli.md）：
 *   0 = 对账通过，批次目录写入 trace.md、reconcile.json 与 cases/（重复同输入重用）；
 *   1 = 指针不合约定、工作稿验证未通过、提交不是单父提交、必改文档不在差异、
 *       无必改项却带 --commit 或目标文档已有新差异（不写/不覆盖 reconcile.json）；
 *   2 = 输入或 git 读取失败，例如批次结构缺失、SHA 无法解析、目标不是 git 仓库。
 *
 * @param {object} input
 * @param {string} input.pointer 交接指针文件路径（--pointer，不在 CLI 预解析）。
 * @param {string} [input.commit] 对账技能的落地提交（--commit；有必改项时必填）。
 * @returns {Promise<object>} { exitCode, summary?, tracePath?, reconcilePath?,
 *           reused?, eventsAdded?, totalEvents?, commit?, parent?,
 *           hasRequiredChanges?, noNewDiffVerified?, required?, candidateCases?,
 *           record?, event? }。
 */
export async function reconcileFromPointer({ pointer, commit } = {}) {
  const fail = (exitCode, reason, extra = {}) => ({
    exitCode,
    summary: { reason },
    tracePath: null,
    reconcilePath: null,
    reused: false,
    eventsAdded: 0,
    totalEvents: 0,
    ...extra,
  });

  // 1) 指针校验优先：不合约定 → 退出码 1，不改写目标文档、不写批次目录。
  const checked = await validateHandoffPointer(pointer);
  if (!checked.ok) {
    return fail(1, checked.reason, { pointerCode: checked.code });
  }
  const batchDir = path.resolve(checked.batchDir);
  const draftPath = path.resolve(checked.draftPath);

  // 2) 批次目录与前置检查：original.md / context.json 缺失或不可解析 → 退出码 2。
  let originalBytes;
  try {
    originalBytes = await readBatchFile({ batchDir, fileName: BATCH_ORIGINAL_NAME });
  } catch (failure) {
    return fail(2, `无法读取批次原始稿 original.md：${batchDir}（${failure.message}）`);
  }
  if (originalBytes === null) {
    return fail(2, `批次目录缺少 original.md：${batchDir}`);
  }
  const contextData = await readJsonFile(path.join(batchDir, BATCH_CONTEXT_NAME));
  if (contextData === null || typeof contextData !== "object" || Array.isArray(contextData)) {
    return fail(2, `批次目录缺少或无法解析 context.json：${batchDir}`);
  }

  // 3) 工作稿只读校验：未通过 → 退出码 1；结构错误 → 退出码 2。都不写 reconcile.json。
  const draftValidation = await validateWorkingDraft({ draft: draftPath });
  if (draftValidation.exitCode !== 0) {
    return fail(
      draftValidation.exitCode === 2 ? 2 : 1,
      draftValidation.summary?.reason ?? "工作稿验证未通过",
      { issues: draftValidation.issues ?? [] }
    );
  }

  let workBytes;
  try {
    workBytes = await fs.readFile(draftPath);
  } catch (failure) {
    return fail(2, `无法读取工作稿：${draftPath}（${failure.message}）`);
  }
  const workText = workBytes.toString("utf8").replace(/^\uFEFF/, "");
  const workDigest = versionOf(workBytes);
  const originalDigest = versionOf(originalBytes);
  let scanned;
  try {
    scanned = scanReviewMarkdown(workText);
  } catch (failure) {
    return fail(2, `工作稿解析失败：${failure.message}`);
  }
  const items = scanned.items;

  // 4) 目标 git 仓库：context 的 repoRoot 字段优先；否则从批次目录向上定位。
  const explicit = explicitRepoPathFromContext(contextData);
  let repoRoot;
  let repoSource;
  if (explicit !== "") {
    const located = await locateWorktreeRoot(explicit);
    if (!located.inGit || !located.root) {
      return fail(2, `context.json 指定的目标路径不是 git 仓库：${explicit}`);
    }
    repoRoot = located.root;
    repoSource = "context.json";
  } else {
    const located = await locateWorktreeRoot(batchDir);
    if (!located.inGit || !located.root) {
      return fail(2, "目标仓库不是 git 仓库：从批次目录无法定位 git 工作树");
    }
    repoRoot = located.root;
    repoSource = "从批次目录向上定位";
  }

  // 5) 复核 commit SHA：context.json 必须提供且可在目标仓库解析（否则退出码 2）。
  const contextTarget = contextData.target;
  const given = firstNonEmptyString(
    contextTarget?.auditedVersion?.commit,
    contextData.reviewCommit
  );
  const reviewSha = await resolveGitRevision(given, { cwd: repoRoot });
  if (!reviewSha) {
    return fail(
      2,
      given === ""
        ? "context.json 缺少复核 commit SHA（reviewCommit 或 target.auditedVersion.commit）"
        : `复核 SHA 无法在目标 git 仓库中解析：${given}`
    );
  }

  // 6) 条目处置与必改判定（行号不参与判断；确认误报/证据不足/范围外/暂缓/重复/纯排版非必改）。
  const originalText = originalBytes.toString("utf8").replace(/^\uFEFF/, "");
  const originalRefs = new Set(scanReviewMarkdown(originalText).items.map((item) => item.ref));
  const decisions = items.map((item) => {
    const reviewRaw = fieldValue(item, "人工复核").trim();
    const noteRaw = fieldValue(item, "人工说明").trim();
    // 占位/空的「人工说明」只是填写提示，不表达暂缓或重复；真正填写内容才判信号。
    const noteSignal = isUnfilledPlaceholder(noteRaw) ? null : noteSignalsAction(noteRaw);
    const typography = /纯排版|排版/.test(noteRaw);
    const supplement = !originalRefs.has(item.ref) && /漏报/.test(noteRaw);
    const document = extractDocumentPath(fieldValue(item, "位置"), repoRoot);
    const allowedReview = isValidReviewValue(reviewRaw);
    const required =
      allowedReview &&
      reviewRaw === "确认缺陷" &&
      noteSignal !== "defer" &&
      noteSignal !== "duplicate" &&
      !typography;
    const disposition = dispositionForReview({
      reviewRaw,
      noteSignal,
      typography,
      supplement,
    });
    return {
      itemId: fieldValue(item, "审阅条目标识").trim(),
      ref: item.ref,
      number: item.number ?? null,
      document,
      required,
      reasoning: required ? "人工复核确认缺陷且非暂缓/重复/纯排版" : disposition.reason,
      review: { value: reviewRaw, note: noteRaw, noteSignal },
      disposition,
      basis: fieldValue(item, "判定依据"),
      modelSource: fieldValue(item, "模型来源").trim(),
      revisionSuggestion: fieldValue(item, "修订建议"),
      bodyFix: {
        status: BODY_FIX_STATUS.unverified,
        evidence: "对账只记录必改文档是否出现在提交差异中，不做语义核对",
      },
    };
  });
  const requiredDecisions = decisions.filter((decision) => decision.required);
  const hasRequiredChanges = requiredDecisions.length > 0;

  // 7) 必改项判定与 Git 核对（FR-013 / FR-014）。
  const commitRef = typeof commit === "string" ? commit.trim() : "";
  let commitSha;
  let parentSha;
  let noNewDiffVerified = false;
  const required = [];
  let diffNamesForCommit = [];

  if (hasRequiredChanges) {
    if (commitRef === "") {
      return fail(1, "存在必改项但未提供 --commit <sha>");
    }
    commitSha = await resolveGitRevision(commitRef, { cwd: repoRoot });
    if (!commitSha) {
      return fail(2, `无法在目标 git 仓库中解析 --commit：${commitRef}`);
    }
    const parents = await gitRevParents(commitSha, { cwd: repoRoot });
    if (parents === null) {
      return fail(2, `无法读取提交父信息：${commitRef}`);
    }
    if (parents.length !== 1) {
      return fail(1, `提交不是单父提交：${commitRef}（父提交数 ${parents.length}）`);
    }
    parentSha = parents[0];
    const names = await gitDiffNameOnly(parentSha, commitSha, { cwd: repoRoot });
    if (names === null) {
      return fail(2, `无法读取提交差异：${commitRef}`);
    }
    diffNamesForCommit = names.map(normalizeGitPath);
    const present = new Set(diffNamesForCommit);
    for (const decision of requiredDecisions) {
      if (!decision.document) {
        return fail(1, `必改项缺少可解析的目标文档路径：${decision.ref}`);
      }
      const normalized = normalizeGitPath(decision.document);
      if (!present.has(normalized)) {
        return fail(
          1,
          `必改文档未出现在提交相对父提交的差异中：${decision.document}（${decision.ref}）`
        );
      }
      required.push({
        itemId: decision.itemId,
        ref: decision.ref,
        document: decision.document,
        inCommitDiff: true,
      });
    }
  } else {
    if (commitRef !== "") {
      return fail(1, "无必改项时不得带 --commit");
    }
    commitSha = reviewSha;
    parentSha = null;
    const checkDocs = [
      ...new Set(
        [...decisions.map((decision) => decision.document), ...declaredScopeDocs(contextData)]
          .filter(Boolean)
          .map(normalizeGitPath)
      ),
    ].sort();
    if (checkDocs.length > 0) {
      const checks = [
        [
          "相对复核 SHA 的新提交差异",
          ["diff", "--name-only", reviewSha, "HEAD", "--", ...checkDocs],
        ],
        ["工作区相对复核 SHA 的差异", ["diff", "--name-only", reviewSha, "--", ...checkDocs]],
        ["工作区（含暂存区）未提交修改", ["status", "--porcelain", "--", ...checkDocs]],
      ];
      for (const [label, args] of checks) {
        const result = await runGit(args, { cwd: repoRoot });
        if (result.exitCode !== 0) {
          return fail(2, `git 检查失败（${label}）：${String(result.stderr ?? "").trim()}`);
        }
        if (String(result.stdout ?? "").trim() !== "") {
          const firstLine = String(result.stdout).trim().split(/\r?\n/)[0];
          return fail(1, `目标文档已有新差异（${label}）：${firstLine}`);
        }
      }
    }
    noNewDiffVerified = true;
  }

  // 8) 已有 reconcile.json 只读守卫（FR-014/FR-028，data-model「对账证据」：
  //    创建后不改写、重跑使用新的批次目录）：
  //    - 同一工作稿摘要与同一 SHA 重复执行时复用已有 reconcile.json（退出码 0，
  //      reused: true，不覆写文件、事件数不增）；
  //    - 已有合法对账证据（非空 commit 或已记录对账证据）但本次 workDigest 或
  //      commitSha 与已有记录不一致 → 拒绝覆盖（退出码 1），原 reconcile.json 已
  //      绑定原 commit SHA，重新对账须使用新的批次目录；
  //    - 已有 reconcile.json 但内容损坏不可解析为 JSON → 退出码 2，保留原文件不覆盖。
  const inputIdentity = versionOf(JSON.stringify([workDigest, commitSha, repoRoot]));
  const existingReconcileState = await readExistingReconcileState(batchDir);
  if (existingReconcileState.status === "corrupted") {
    return fail(
      2,
      `批次目录已有 reconcile.json 但内容损坏不可解析为 JSON，保留原文件不覆盖：${path.join(batchDir, BATCH_RECONCILE_NAME)}`
    );
  }
  const existingReconcile =
    existingReconcileState.status === "ok" ? existingReconcileState.record : null;
  const existingIsRecord =
    existingReconcile !== null &&
    typeof existingReconcile === "object" &&
    !Array.isArray(existingReconcile) &&
    ((typeof existingReconcile.commit === "string" && existingReconcile.commit.trim() !== "") ||
      (Array.isArray(existingReconcile.Events) && existingReconcile.Events.length > 0) ||
      (typeof existingReconcile.workDigest === "string" &&
        existingReconcile.workDigest.trim() !== ""));
  if (existingIsRecord) {
    const digestMatch = existingReconcile.workDigest === workDigest;
    const commitMatch = existingReconcile.commit === commitSha;
    if (digestMatch && commitMatch) {
      return {
        exitCode: 0,
        summary: {
          reason: `同工作稿摘要与同 SHA（${commitSha}）已有对账证据，复用 reconcile.json`,
        },
        tracePath: path.join(batchDir, BATCH_TRACE_NAME),
        reconcilePath: path.join(batchDir, BATCH_RECONCILE_NAME),
        reused: true,
        eventsAdded: 0,
        totalEvents: Array.isArray(existingReconcile.Events) ? existingReconcile.Events.length : 1,
        commit: commitSha,
        parent: parentSha,
        hasRequiredChanges,
        noNewDiffVerified,
        required,
        record: existingReconcile,
      };
    }
    return fail(
      1,
      `批次目录已有 reconcile.json 并已绑定原 commit SHA（workDigest ${existingReconcile.workDigest ?? ""}，commit ${existingReconcile.commit ?? ""}）；本次输入（workDigest ${workDigest}，commit ${commitSha}）与已有记录不一致，拒绝覆盖：重新对账须使用新的批次目录（已完成的对账继续指向原 commit SHA，FR-028）`,
      { existingReconcile: existingReconcile.commit ?? null }
    );
  }

  const now = new Date().toISOString();
  const runId = "run";

  // 9) 案例草稿：确认误报 / 确认漏报 / 可复用缺陷在 <batchDir>/cases/ 生成或追加（FR-029/FR-030）。
  const diffDocs = hasRequiredChanges ? diffNamesForCommit : [];
  const caseRequiredDecisions = decisions.filter((decision) => {
    if (decision.disposition.status === DISPOSITIONS.confirmedFalsePositive) {
      return true;
    }
    if (decision.disposition.status === DISPOSITIONS.confirmedMiss) {
      return true;
    }
    if (decision.disposition.status === DISPOSITIONS.confirmedDefect) {
      return reusableDefectCheck({
        basis: decision.basis,
        itemDocument: decision.document,
        diffDocs,
      });
    }
    return false;
  });

  const registry = await collectCasesUnderRoot(batchDir).catch(() => []);
  await ensureBatchCaseDir(batchDir).catch(() => {});
  const candidateCases = [];
  for (const decision of caseRequiredDecisions) {
    const existing = lookupCaseForItem(registry, {
      itemId: decision.itemId,
      runId,
      ref: decision.ref,
      document: decision.document ?? null,
    });
    if (existing) {
      const caseId = existing.record.caseId;
      const caseName = `${sanitizeRunToken(caseId)}.md`;
      await appendBatchCaseEvidence({
        batchDir,
        caseName,
        existingRecord: existing.record,
        decision,
        reviewSha,
        commitSha,
        sourceChanged: hasRequiredChanges,
        diffDocs,
        now,
      });
      candidateCases.push({
        caseId,
        caseDraftPath: `cases/${caseName}`,
        itemId: decision.itemId,
        ref: decision.ref,
        verdict: decision.disposition.status,
        created: false,
        merged: true,
        evidenceAppended: true,
      });
    } else {
      const caseId = candidateCaseId(runId, decision.itemId || decision.ref);
      const caseName = `${sanitizeRunToken(caseId)}.md`;
      const record = caseRecordForDecision({
        decision,
        caseId,
        runId,
        contextSnapshot: contextData,
        reviewSha,
        commitSha,
        sourceChanged: hasRequiredChanges,
        diffDocs,
        now,
      });
      await writeBatchCaseFile({ batchDir, caseName, data: renderCaseDraft(record) });
      candidateCases.push({
        caseId,
        caseDraftPath: `cases/${caseName}`,
        itemId: decision.itemId,
        ref: decision.ref,
        verdict: decision.disposition.status,
        created: true,
      });
    }
  }

  // 10) 组装对账事件与对账证据（reconcile.json），落盘 trace.md 与 reconcile.json。
  const eventIndex =
    (Array.isArray(existingReconcile?.Events) ? existingReconcile.Events.length : 0) + 1;
  const primaryDocument =
    decisions.find((decision) => decision.document)?.document ??
    declaredScopeDocs(contextData)[0] ??
    null;

  const event = {
    eventIndex,
    recordedAt: now,
    input: { identity: inputIdentity, workDigest, commit: commitSha, hasRequiredChanges },
    commit: {
      sha: commitSha,
      parent: parentSha,
      hasRequiredChanges,
      noNewDiffVerified,
      reviewSha,
    },
    documentChanges: {
      document: primaryDocument,
      baseVersion: reviewSha,
      candidateVersion: commitSha,
      sourceChanged: hasRequiredChanges,
      differences: required.map((entry) => ({
        document: entry.document,
        action: "updated",
        evidence: "目标文档出现在对账提交相对父提交的路径差异中（未做语义核对）",
      })),
      gitVerification: {
        gitAvailable: true,
        worktreeRoot: repoRoot,
        baseSha: reviewSha,
        candidateSha: commitSha,
        versionsResolved: true,
        unprocessedChangeCount: 0,
      },
    },
    items: decisions.map((decision) => ({
      itemId: decision.itemId,
      ref: decision.ref,
      number: decision.number,
      review: {
        filled: decision.review.value !== "" && !isUnfilledPlaceholder(decision.review.value),
        value: decision.review.value,
        valid: decision.review.valid ?? false,
      },
      note: {
        value: displayableNote(decision.review.note),
        signals: decision.review.noteSignal ? [decision.review.noteSignal] : [],
      },
      disposition: decision.disposition,
      bodyFix: decision.bodyFix,
      modelSource: decision.modelSource
        ? { text: decision.modelSource, verification: "unverified" }
        : { text: "", verification: "unknown" },
      document: decision.document,
      required: decision.required,
    })),
    candidateCases,
  };

  const reconcileRecord = {
    schema: RECONCILE_SCHEMA,
    batch: batchDir,
    runId,
    workDigest,
    originalDigest,
    reviewCommit: reviewSha,
    commit: commitSha,
    parent: parentSha,
    hasRequiredChanges,
    required,
    noNewDiffVerified,
    repoRoot,
    repoSource,
    items: decisions.map((decision) => ({
      itemId: decision.itemId,
      ref: decision.ref,
      number: decision.number,
      document: decision.document,
      required: decision.required,
      reasoning: decision.reasoning,
      review: { value: decision.review.value, note: decision.review.note },
      disposition: decision.disposition,
    })),
    candidateCases,
    Events: [...(Array.isArray(existingReconcile?.Events) ? existingReconcile.Events : []), event],
    lastInput: { identity: inputIdentity, workDigest, commit: commitSha },
    createdAt: existingReconcile?.createdAt ?? now,
    reconciledAt: now,
  };

  // 落盘顺序：cases/ 先写，reconcile.json 最后（写入失败不覆盖旧对账证据）。
  try {
    await writeBatchFile({
      batchDir,
      fileName: BATCH_TRACE_NAME,
      data: renderReconcileTrace(reconcileRecord),
    });
    await writeBatchFile({
      batchDir,
      fileName: BATCH_RECONCILE_NAME,
      data: `${JSON.stringify(reconcileRecord, null, 2)}\n`,
    });
  } catch (failure) {
    return fail(
      2,
      `对账产物写入失败：${failure instanceof Error ? failure.message : String(failure)}`
    );
  }

  return {
    exitCode: 0,
    tracePath: path.join(batchDir, BATCH_TRACE_NAME),
    reconcilePath: path.join(batchDir, BATCH_RECONCILE_NAME),
    reused: false,
    eventsAdded: 1,
    totalEvents: reconcileRecord.Events.length,
    commit: commitSha,
    parent: parentSha,
    hasRequiredChanges,
    noNewDiffVerified,
    required,
    candidateCases,
    record: reconcileRecord,
    event,
  };
}

/**
 * 把指针命令面对账结果格式化为可定位的诊断文本（供命令入口输出，不写文件）。
 * 退出码 2 转由命令入口输出到 stderr。
 */
export function formatPointerReconcileResult(result) {
  if (result.summary?.reason) {
    const lines = [`reconcile: ${result.summary.reason}`];
    if (result.exitCode === 0) {
      lines.push("result: PASS（0），复用已有对账证据");
    } else if (result.exitCode === 1) {
      lines.push("result: FAIL（1），未创建或未改写 reconcile.json");
    } else {
      lines.push("result: ERROR（2），保留旧文件");
    }
    return lines.join("\n");
  }
  const lines = [
    `reconcile: 对账通过并写入批次目录（${result.reused ? "复用" : "完成"}）`,
    `  trace: ${result.tracePath}`,
    `  reconcile: ${result.reconcilePath}`,
    `  commit: ${result.commit}${
      result.parent ? `（唯一父提交 ${result.parent}）` : "（无必改项，不要求新提交，parent=null）"
    }`,
    `  必改项：${result.hasRequiredChanges ? `有（${result.required?.length ?? 0} 项）` : "无"}`,
    `  无新差异核验：${result.noNewDiffVerified ? "通过" : "不适用"}`,
  ];
  for (const entry of result.required ?? []) {
    lines.push(`  required ${entry.document}：${entry.ref}（inCommitDiff=${entry.inCommitDiff}）`);
  }
  for (const entry of result.candidateCases ?? []) {
    lines.push(
      `  case ${entry.caseId} → ${entry.caseDraftPath}（${
        entry.created ? "新建候选草稿" : entry.merged ? "合并并追加本轮证据" : "关联既有"
      }）`
    );
  }
  lines.push("result: PASS（0），对账通过（批次目录里已经留下 SHA）");
  return lines.join("\n");
}
