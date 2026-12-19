// src/review/evidence-reconcile.mjs — T010（003-retain-case-evidence，Phase 3 / US1）对账。
//
// 本模块实现 reconcile 工作流（命令面改为读取固定指针，不再接受 --pointer）：
//   - 只从命令启动目录定位目标 git 工作树，读取 `.wenlab/review-pointer.json`
//     （唯一字段 output，指向输出目录），工作稿固定取指针下 `batch/work.md`；
//   - 批次结构：`batch/original.md` 与 `batch/context.json` 必须已存在且可解析；
//   - 工作稿必须已通过 validate（占位未填 → 退出码 1，不创建 reconcile.json）；
//   - 人工复核为「确认缺陷」且非暂缓/重复/纯排版的条目是必改项：--commit 必须是
//     目标仓库中的单父提交，且每个必改文档都出现在 `git diff <parent> <sha>
//     --name-only` 中；合并提交、差异里没有必改文档、缺少 --commit 都是退出码 1；
//   - 无必改项时不得带 --commit（否则退出码 1），并确认目标文档相对 context.json
//     的复核 SHA 没有新差异、工作区也没有这些文档的未提交修改；
//   - 通过后只在 batch/ 写 trace.md、reconcile.json 和 cases/ 下的案例草稿，
//     不改写 audit-input.md 与 batch/original.md，不生成 report.md / review-summary.md；
//   - 行号不参与通过判断；失败时不创建、不覆盖已有的 reconcile.json。
//
// 本模块完全自包含：只依赖 Node 标准库与本仓库可加载模块（evidence-batch /
// evidence-store / evidence-markdown / evidence-workflow / git-worktree），不再
// import evidence-cases / evidence-attribution（T016/T025 将按新契约重写它们，
// 在此之前 reconcile 不依赖其加载状态）。批次读写全部经 evidence-store 的输出
// 目录原语（readOutputFile / writeOutputFile / writeOutputCaseFile /
// ensureOutputCaseDir），路径边界与回读校验由这些原语保证。

import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { readOutputPointer } from "./evidence-batch.mjs";
import {
  OUTPUT_BATCH_DIR,
  OUTPUT_CONTEXT_NAME,
  OUTPUT_ORIGINAL_NAME,
  OUTPUT_RECONCILE_NAME,
  OUTPUT_TRACE_NAME,
  OUTPUT_WORK_NAME,
  ensureOutputCaseDir,
  readOutputFile,
  versionOf,
  writeOutputCaseFile,
  writeOutputFile,
} from "./evidence-store.mjs";
import {
  fieldValue,
  isUnfilledPlaceholder,
  noteSignalsAction,
  scanReviewMarkdown,
} from "./evidence-markdown.mjs";
import { locateWorktreeRoot } from "../core/git-worktree.mjs";
import { normalizeModelSourceLabel } from "./evidence-provenance.mjs";
import { validateWorkingDraft } from "./evidence-workflow.mjs";

/** 统一对账证据文件名（reconcile 在批次目录内固定产物名）。 */
export const RECONCILE_RECORD_NAME = "reconcile.json";

/** 对账证据记录结构版本。 */
export const RECONCILE_SCHEMA = "review-evidence-reconcile/v1";

/** 候选案例草稿的存放子目录名（批次目录内）。 */
export const CASE_DRAFT_DIR = "cases";

/** 正文修复状态：本命令只记录差异存在性，不做语义核对，统一保持未核验。 */
export const BODY_FIX_STATUS = Object.freeze({
  fixedWithEvidence: "fixed-with-evidence",
  notFixed: "not-fixed",
  unverified: "unverified",
});

/** 条目对账处置状态（由人工复核取值派生）。 */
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

/** 规范/技能/模板类路径（可复用缺陷判定依据）。 */
const RULE_PATH_RE =
  /^(docs\/rules\/|\.agents\/skills\/|templates\/|docs\/文章类型路由\.md|docs\/规范候选条文审查要点\.md)/i;

// ─────────────────────────────────────────────────────────────────────────────
// 通用基元
// ─────────────────────────────────────────────────────────────────────────────

/** 把 runId 规整为可安全用于文件名的形态。 */
function sanitizeRunToken(runId) {
  const cleaned = String(runId ?? "run").replace(/[^A-Za-z0-9._-]+/g, "-") || "run";
  return cleaned;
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
 * 对账证据创建后不可改写（data-model「对账证据」：创建后不改写；重跑使用新的
 * 批次目录），因此必须能区分「没有对账证据」与「有但损坏」，避免把损坏文件当
 * 不存在而直接覆盖。
 */
async function readExistingReconcileState(outputDir) {
  const filePath = path.join(outputDir, OUTPUT_RECONCILE_NAME);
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
// Git 只读原语（Node 内置 child_process，无 shell，不新增依赖）
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 运行一次 Git 命令（无 shell）。返回 { exitCode, stdout, stderr, timedOut }；
 * spawn 失败按 exitCode 2 记录，超时按退出码 1 记录，调用方只读消费，不抛错。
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

// ─────────────────────────────────────────────────────────────────────────────
// context.json 的仓库与审阅范围提取
// ─────────────────────────────────────────────────────────────────────────────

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

// ─────────────────────────────────────────────────────────────────────────────
// 目标文档路径解析（从「位置」字段，忽略行号）
// ─────────────────────────────────────────────────────────────────────────────

/** 剥离「位置」文本末尾的起始行号或旧版行号范围。 */
function stripLineRangeSuffix(value) {
  return String(value ?? "")
    .replace(/(?:#\d+|:\d+(?:\s*[-–—]\s*\d+)?)\s*$/u, "")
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
    raw = raw.replace(/^file:\/\//i, "").replace(/^\/(?=[A-Za-z]:\/)/, "");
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
 *   - [AGENTS.md:84-140](file:///D:/repo/AGENTS.md#84) 与旧版无片段链接（优先链接文本，其次 URL）；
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

/** 工作稿中必须形成目标文档差异的条目。 */
export function isRequiredRevision(review, note) {
  const signal = isUnfilledPlaceholder(note) ? null : noteSignalsAction(note);
  return review === "确认缺陷" && signal !== "defer" && signal !== "duplicate" && !/排版/.test(note);
}

// ─────────────────────────────────────────────────────────────────────────────
// 条目处置与必改判定（行号不参与；判定只由人工字段派生）
// ─────────────────────────────────────────────────────────────────────────────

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

/** 判定是否可复用规范缺陷：判定依据或条目所在文档引用本次已变更的规则文档。 */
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

// ─────────────────────────────────────────────────────────────────────────────
// 候选案例草稿（唯一人工占位为「## 回归结果」）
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

/** 候选案例草稿的 Markdown 内容（唯一人工占位为「## 回归结果」）。 */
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
}) {
  const revision =
    baseVersion && candidateVersion ? `${baseVersion} → ${candidateVersion}` : "待核对";
  const lines = [
    `# 案例草稿：${caseId}`,
    "",
    `- 案例身份：${caseId}（候选案例草稿，reconcile 生成）`,
    `- 轮次：${runId}`,
    `- 关联条目：${itemId || "（未填条目标识）"}（${ref || "无标题"}）`,
    `- 判定：${verdict}`,
    `- 证据来源：留痕 ${runId}/${RECONCILE_RECORD_NAME}`,
    `- 修订关联：${revision}`,
    `- 影响文档：${document || "待核对"}`,
    `- 模型来源：${normalizeModelSourceLabel(modelSource)}`,
    `- 状态：初始待验证（initial-pending）`,
    "",
    "## 回归结果",
    "",
    "/*填写通过、未通过或无法判定，说明实际观察并关联运行证据*/",
    "",
  ];
  return lines.join("\n");
}

// ─────────────────────────────────────────────────────────────────────────────
// 留痕（trace）渲染
// ─────────────────────────────────────────────────────────────────────────────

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

// ─────────────────────────────────────────────────────────────────────────────
// 指针命令面对账（reconcile [+ --commit <sha>]）
// ─────────────────────────────────────────────────────────────────────────────
//
// 契约依据（specs/003-retain-case-evidence/contracts/review-evidence-cli.md、
// spec.md FR-013/FR-014/FR-027 与 research.md）：
//   reconcile 读取固定指针 `.wenlab/review-pointer.json`（唯一字段 output，指向
//   输出目录），工作稿取指针下 `batch/work.md`。先校验指针（失败退出码 1，不改写
//   目标文档、不写批次目录），读取同目录 `batch/original.md` 与 `batch/context.json`
//   （缺失或不可解析退出码 2，保留旧文件），再调用 validateWorkingDraft 只读校验
//   工作稿（未通过退出码 1，绝不创建或覆盖 reconcile.json）。
//   有必改项（人工复核「确认缺陷」且非暂缓/重复/纯排版）时必须带 --commit，该提交
//   须在目标 git 仓库中解析（无法解析退出码 2）且恰好只有一个父提交（否则退出码
//   1），每项必改目标文档必须出现在 `git diff <parent> <sha> --name-only` 中（否则
//   退出码 1）。无必改项时不得带 --commit（否则退出码 1），并确认目标文档相对
//   context.json 复核 SHA 没有新差异、工作区（含暂存区）也没有这些文档的未提交
//   修改（否则退出码 1）。行号不参与判断。
//   通过后只在批次目录写 trace.md、reconcile.json 与 cases/（案例草稿经
//   evidence-store 批次原语）；同一工作稿摘要与同一 SHA 重复执行时重用已有
//   reconcile.json，事件数量不重复增加。验证或提交核对失败时绝不覆盖已有的
//   reconcile.json。

/**
 * T010：读取固定指针对账（reconcile [+ --commit <sha>]；不再接受 --pointer）。
 *
 * 退出码（contracts/review-evidence-cli.md）：
 *   0 = 对账通过，批次目录写入 trace.md、reconcile.json 与 cases/（重复同输入重用）；
 *   1 = 指针不合约定、工作稿验证未通过、提交不是单父提交、必改文档不在差异、
 *       无必改项却带 --commit 或目标文档已有新差异（不写/不覆盖 reconcile.json）；
 *   2 = 输入或 git 读取失败，例如批次结构缺失、SHA 无法解析、目标不是 git 仓库。
 *
 * @param {object} input
 * @param {string} [input.startDirectory] 命令启动目录（默认 process.cwd()）。
 * @param {string} [input.commit] 对账技能的落地提交（--commit；有必改项时必填）。
 * @returns {Promise<object>} { exitCode, summary?, tracePath?, reconcilePath?,
 *           reused?, eventsAdded?, totalEvents?, commit?, parent?,
 *           hasRequiredChanges?, noNewDiffVerified?, required?, candidateCases?,
 *           record?, event? }。
 */
export async function reconcileFromStartDirectory({ startDirectory = process.cwd(), commit } = {}) {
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

  // 1) 目标 git 仓库与固定指针：只从命令启动目录定位（不回落到其他仓库），读取
  //    .wenlab/review-pointer.json。不是 git 工作树 → 退出码 2；指针不合约定 →
  //    退出码 1。都不写批次目录。
  const start = path.resolve(String(startDirectory ?? process.cwd()));
  const located = await locateWorktreeRoot(start);
  if (!located.inGit || !located.root) {
    return fail(2, `目标不是 git 工作树：${start}（reconcile 只从命令启动目录定位 git 仓库）`);
  }
  const pointer = await readOutputPointer(located.root);
  if (!pointer.ok) {
    return fail(pointer.exitCode, pointer.reason, { pointerCode: pointer.code });
  }
  const outputDir = pointer.outputDir;
  const batchDir = path.join(outputDir, OUTPUT_BATCH_DIR);
  const draftPath = path.join(outputDir, OUTPUT_WORK_NAME);

  // 2) 批次结构：original.md / context.json 缺失或不可解析 → 退出码 2。
  let originalBytes;
  try {
    originalBytes = await readOutputFile({ outputDir, name: OUTPUT_ORIGINAL_NAME });
  } catch (failure) {
    return fail(
      2,
      `无法读取批次原始稿 original.md：${batchDir}（${
        failure instanceof Error ? failure.message : String(failure)
      }）`
    );
  }
  if (originalBytes === null) {
    return fail(2, `批次目录缺少 original.md：${batchDir}`);
  }
  const contextData = await readJsonFile(path.join(outputDir, OUTPUT_CONTEXT_NAME));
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
    const repoLocated = await locateWorktreeRoot(explicit);
    if (!repoLocated.inGit || !repoLocated.root) {
      return fail(2, `context.json 指定的目标路径不是 git 仓库：${explicit}`);
    }
    repoRoot = repoLocated.root;
    repoSource = "context.json";
  } else {
    const repoLocated = await locateWorktreeRoot(batchDir);
    if (!repoLocated.inGit || !repoLocated.root) {
      return fail(2, "目标仓库不是 git 仓库：从批次目录无法定位 git 工作树");
    }
    repoRoot = repoLocated.root;
    repoSource = "从批次目录向上定位";
  }

  // 5) 复核 commit SHA：context.json 必须提供且可在目标仓库解析（否则退出码 2）。
  //    target.auditedVersion.commit（测试夹具）与 reviewCommit（capture 写入）都要认。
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
    const required = isRequiredRevision(reviewRaw, noteRaw);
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
      modelSource:
        fieldValue(item, "模型来源").trim() ||
        draftValidation.modelSources.get(fieldValue(item, "审阅条目标识")) ||
        "",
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
  const existingReconcileState = await readExistingReconcileState(outputDir);
  if (existingReconcileState.status === "corrupted") {
    return fail(
      2,
      `批次目录已有 reconcile.json 但内容损坏不可解析为 JSON，保留原文件不覆盖：${path.join(outputDir, OUTPUT_RECONCILE_NAME)}`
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
        tracePath: path.join(outputDir, OUTPUT_TRACE_NAME),
        reconcilePath: path.join(outputDir, OUTPUT_RECONCILE_NAME),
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

  // 9) 案例草稿：确认误报 / 确认漏报 / 可复用缺陷在 <batchDir>/cases/ 生成（FR-029/FR-030）。
  //    经 evidence-store 的 writeOutputCaseFile 写入，路径边界与回读校验由原语保证。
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

  const candidateCases = [];
  if (caseRequiredDecisions.length > 0) {
    await ensureOutputCaseDir(outputDir).catch(() => {});
  }
  for (const decision of caseRequiredDecisions) {
    const caseId = candidateCaseId(runId, decision.itemId || decision.ref);
    const caseName = `${sanitizeRunToken(caseId)}.md`;
    const content = caseDraftMarkdown({
      caseId,
      runId,
      itemId: decision.itemId || "",
      ref: decision.ref,
      verdict: decision.disposition.reason,
      document: decision.document ?? null,
      baseVersion: reviewSha,
      candidateVersion: commitSha,
      modelSource:
        typeof decision.modelSource === "string" && decision.modelSource.trim() !== ""
          ? decision.modelSource.trim()
          : "",
    });
    try {
      await writeOutputCaseFile({ outputDir, caseName, data: content });
    } catch (failure) {
      return fail(
        2,
        `案例草稿写入失败：${failure instanceof Error ? failure.message : String(failure)}`
      );
    }
    candidateCases.push({
      caseId,
      caseDraftPath: `${CASE_DRAFT_DIR}/${caseName}`,
      itemId: decision.itemId || null,
      ref: decision.ref,
      verdict: decision.disposition.status,
      created: true,
    });
  }

  // 10) 组装对账事件与对账证据（reconcile.json），落盘 trace.md 与 reconcile.json
  //     （顺序：cases/ 已先写，reconcile.json 最后写入失败不覆盖旧对账证据）。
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
        value: isUnfilledPlaceholder(decision.review.note) ? "" : decision.review.note,
        signals: decision.review.noteSignal ? [decision.review.noteSignal] : [],
      },
      disposition: decision.disposition,
      bodyFix: decision.bodyFix,
      modelSource:
        typeof decision.modelSource === "string" && decision.modelSource.trim() !== ""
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

  try {
    await writeOutputFile({
      outputDir,
      name: OUTPUT_TRACE_NAME,
      data: renderReconcileTrace(reconcileRecord),
    });
    await writeOutputFile({
      outputDir,
      name: OUTPUT_RECONCILE_NAME,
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
    tracePath: path.join(outputDir, OUTPUT_TRACE_NAME),
    reconcilePath: path.join(outputDir, OUTPUT_RECONCILE_NAME),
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
 * 把对账结果格式化为可定位的诊断文本（供命令入口输出，不写文件）。
 * 退出码 2 转由命令入口输出到 stderr。
 */
export function formatReconcileCLIResult(result) {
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
