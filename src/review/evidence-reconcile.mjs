// src/review/evidence-reconcile.mjs — T010（003-retain-case-evidence，Phase 3 / US1）对账。
//
// 本模块实现 reconcile 工作流（命令面改为读取固定指针，不再接受 --pointer）：
//   - 只从命令启动目录定位目标 git 工作树，读取 `.wenlab/review-pointer.json`
//     （唯一字段 output，指向输出目录），工作稿固定取指针下 `batch/work.md`；
//   - 批次结构：`batch/original.md` 与审阅上下文必须已存在且可解析；
//   - 工作稿必须已通过 validate（占位未填 → 退出码 1，不创建 reconcile.json）；
//   - 人工复核为「确认缺陷」或「确认漏报」且非暂缓/重复/纯排版的条目是必改项：--commit 必须是
//     目标仓库中的单父提交，且每个必改文档都出现在 `git diff <parent> <sha>
//     --name-only` 中；合并提交、差异里没有必改文档、缺少 --commit 都是退出码 1；
//   - 无必改项时不得带 --commit（否则退出码 1），并确认目标文档相对审阅上下文
//     的复核 SHA 没有新差异、工作区也没有这些文档的未提交修改；
//   - 通过后只在 batch/ 写 reconcile.json，
//     不改写 audit-input.md 与 batch/original.md，不生成 report.md / review-summary.md；
//   - 行号不参与通过判断；失败时不创建、不覆盖已有的 reconcile.json。
//
// 本模块完全自包含：只依赖 Node 标准库与本仓库可加载模块（evidence-batch /
// evidence-store / evidence-markdown / evidence-workflow / git-worktree），不再
// import evidence-cases / evidence-attribution（T016/T025 将按新契约重写它们，
// 在此之前 reconcile 不依赖其加载状态）。批次读写全部经 evidence-store 的输出
// 目录原语（readOutputFile / writeOutputFile），路径边界与回读校验由这些原语保证。

import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { readOutputPointer } from "./evidence-batch.mjs";
import {
  OUTPUT_BATCH_DIR,
  OUTPUT_ORIGINAL_NAME,
  OUTPUT_RECONCILE_NAME,
  OUTPUT_WORK_NAME,
  readOutputFile,
  versionOf,
  writeOutputFile,
} from "./evidence-store.mjs";
import {
  fieldValue,
  isUnfilledPlaceholder,
  noteSignalsAction,
  scanReviewMarkdown,
} from "./evidence-markdown.mjs";
import { locateWorktreeRoot } from "../core/git-worktree.mjs";
import { validateWorkingDraft } from "./evidence-workflow.mjs";
import { readBatchContext } from "./evidence-audit-input.mjs";

/** 统一对账证据文件名（reconcile 在批次目录内固定产物名）。 */
export const RECONCILE_RECORD_NAME = "reconcile.json";

/** 对账证据记录结构版本。 */
export const RECONCILE_SCHEMA = "review-evidence-reconcile/v1";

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

// ─────────────────────────────────────────────────────────────────────────────
// 通用基元
// ─────────────────────────────────────────────────────────────────────────────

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
  if (Array.isArray(contextData.documents)) {
    for (const entry of contextData.documents) {
      push(typeof entry === "string" ? entry : (entry?.document ?? entry?.path));
    }
  }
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

/** 工作稿中必须形成目标文档差异的条目。确认缺陷与确认漏报都要改文档。 */
export function isRequiredRevision(review, note) {
  const signal = isUnfilledPlaceholder(note) ? null : noteSignalsAction(note);
  return (
    (review === "确认缺陷" || review === "确认漏报") &&
    signal !== "defer" &&
    signal !== "duplicate" &&
    !/排版/.test(note)
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// 条目处置与必改判定（行号不参与；判定只由人工字段派生）
// ─────────────────────────────────────────────────────────────────────────────

/** 依据人工复核取值派生条目的处置（只读；误报与漏报只看人工复核）。 */
function dispositionForReview({ reviewRaw, noteSignal, typography }) {
  if (reviewRaw === "证据不足") {
    return {
      status: DISPOSITIONS.insufficientEvidence,
      pending: true,
      reason: "证据不足：保留待处理，不产生误报/漏报确认",
    };
  }
  if (reviewRaw === "范围外") {
    return {
      status: DISPOSITIONS.outOfScope,
      pending: false,
      reason: "判定范围外：本轮不构成缺陷或误报",
    };
  }
  if (reviewRaw === "确认误报") {
    return {
      status: DISPOSITIONS.confirmedFalsePositive,
      pending: false,
      reason: "确认误报：以工作稿人工复核为准",
    };
  }
  if (reviewRaw === "确认漏报") {
    return {
      status: DISPOSITIONS.confirmedMiss,
      pending: false,
      reason: "确认漏报：以工作稿人工复核为准",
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
  return {
    status: DISPOSITIONS.confirmedDefect,
    pending: false,
    reason: "确认缺陷：目标文档须出现在对账提交相对父提交的路径差异中（不做语义核对）",
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 指针命令面对账（reconcile [+ --commit <sha>]）
// ─────────────────────────────────────────────────────────────────────────────
//
// 契约依据（specs/003-retain-case-evidence/contracts/review-evidence-cli.md、
// spec.md FR-013/FR-014/FR-027 与 research.md）：
//   reconcile 读取固定指针 `.wenlab/review-pointer.json`（唯一字段 output，指向
//   输出目录），工作稿取指针下 `batch/work.md`。先校验指针（失败退出码 1，不改写
//   目标文档、不写批次目录），读取同目录 `batch/original.md` 与输出目录的审阅上下文
//   （缺失或不可解析退出码 2，保留旧文件），再调用 validateWorkingDraft 只读校验
//   工作稿（未通过退出码 1，绝不创建或覆盖 reconcile.json）。
//   有必改项（人工复核「确认缺陷」或「确认漏报」且非暂缓/重复/纯排版）时必须带 --commit，该提交
//   须在目标 git 仓库中解析（无法解析退出码 2）且恰好只有一个父提交（否则退出码
//   1），每项必改目标文档必须出现在 `git diff <parent> <sha> --name-only` 中（否则
//   退出码 1）。无必改项时不得带 --commit（否则退出码 1），并确认目标文档相对
//   审阅上下文复核 SHA 没有新差异、工作区（含暂存区）也没有这些文档的未提交
//   修改（否则退出码 1）。行号不参与判断。
//   通过后只在批次目录写 reconcile.json；同一工作稿摘要与同一 SHA 重复执行时重用已有
//   reconcile.json。验证或提交核对失败时绝不覆盖已有的
//   reconcile.json。

/**
 * T010：读取固定指针对账（reconcile [+ --commit <sha>]；不再接受 --pointer）。
 *
 * 退出码（contracts/review-evidence-cli.md）：
 *   0 = 对账通过，批次目录写入 reconcile.json（重复同输入重用）；
 *   1 = 指针不合约定、工作稿验证未通过、提交不是单父提交、必改文档不在差异、
 *       无必改项却带 --commit 或目标文档已有新差异（不写/不覆盖 reconcile.json）；
 *   2 = 输入或 git 读取失败，例如批次结构缺失、SHA 无法解析、目标不是 git 仓库。
 *
 * @param {object} input
 * @param {string} [input.startDirectory] 命令启动目录（默认 process.cwd()）。
 * @param {string} [input.commit] 对账技能的落地提交（--commit；有必改项时必填）。
 * @returns {Promise<object>} { exitCode, summary?, reconcilePath?,
 *           reused?, commit?, parent?,
 *           hasRequiredChanges?, noNewDiffVerified?, required?,
 *           record? }。
 */
export async function reconcileFromStartDirectory({ startDirectory = process.cwd(), commit } = {}) {
  const fail = (exitCode, reason, extra = {}) => ({
    exitCode,
    summary: { reason },
    reconcilePath: null,
    reused: false,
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

  // 2) 批次结构：original.md / 审阅上下文缺失或不可解析 → 退出码 2。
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
  const contextData = await readBatchContext(outputDir);
  if (contextData === null || typeof contextData !== "object" || Array.isArray(contextData)) {
    return fail(2, `输出目录缺少或无法解析审阅上下文：${outputDir}`);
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
  if (explicit !== "") {
    const repoLocated = await locateWorktreeRoot(explicit);
    if (!repoLocated.inGit || !repoLocated.root) {
      return fail(2, `审阅上下文指定的目标路径不是 git 仓库：${explicit}`);
    }
    repoRoot = repoLocated.root;
  } else {
    const repoLocated = await locateWorktreeRoot(batchDir);
    if (!repoLocated.inGit || !repoLocated.root) {
      return fail(2, "目标仓库不是 git 仓库：从批次目录无法定位 git 工作树");
    }
    repoRoot = repoLocated.root;
  }

  // 5) 复核 commit SHA：审阅上下文必须提供且可在目标仓库解析（否则退出码 2）。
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
        ? "审阅上下文缺少复核 commit SHA（复核 SHA 或 target.auditedVersion.commit）"
        : `复核 SHA 无法在目标 git 仓库中解析：${given}`
    );
  }

  // 6) 条目处置与必改判定（行号不参与判断；误报与漏报只看人工复核）。
  const decisions = items.map((item) => {
    const reviewRaw = fieldValue(item, "人工复核").trim();
    const noteRaw = fieldValue(item, "人工说明").trim();
    // 占位/空的「人工说明」只是填写提示，不表达暂缓或重复；真正填写内容才判信号。
    const noteSignal = isUnfilledPlaceholder(noteRaw) ? null : noteSignalsAction(noteRaw);
    const typography = /纯排版|排版/.test(noteRaw);
    const document = extractDocumentPath(fieldValue(item, "位置"), repoRoot);
    const required = isRequiredRevision(reviewRaw, noteRaw);
    const disposition = dispositionForReview({
      reviewRaw,
      noteSignal,
      typography,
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
    const present = new Set(names.map(normalizeGitPath));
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
        reconcilePath: path.join(outputDir, OUTPUT_RECONCILE_NAME),
        reused: true,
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

  // 9) 组装对账证据（reconcile.json）。条目复核以 work.md 为准，这里只保留
  //     无法从 original.md / work.md 对照得到的绑定事实。
  const reconcileRecord = {
    schema: RECONCILE_SCHEMA,
    runId,
    workDigest,
    originalDigest,
    reviewCommit: reviewSha,
    commit: commitSha,
    parent: parentSha,
    hasRequiredChanges,
    required,
    noNewDiffVerified,
    createdAt: existingReconcile?.createdAt ?? now,
    reconciledAt: now,
  };

  try {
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
    reconcilePath: path.join(outputDir, OUTPUT_RECONCILE_NAME),
    reused: false,
    commit: commitSha,
    parent: parentSha,
    hasRequiredChanges,
    noNewDiffVerified,
    required,
    record: reconcileRecord,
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
  lines.push("result: PASS（0），对账通过（批次目录里已经留下 SHA）");
  return lines.join("\n");
}
