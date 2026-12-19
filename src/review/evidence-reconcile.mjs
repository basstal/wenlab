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

export const RECONCILE_RECORD_NAME = "reconcile.json";

export const RECONCILE_SCHEMA = "review-evidence-reconcile/v1";

export const BODY_FIX_STATUS = Object.freeze({
  fixedWithEvidence: "fixed-with-evidence",
  notFixed: "not-fixed",
  unverified: "unverified",
});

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
          } catch {}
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

function firstNonEmptyString(...values) {
  for (const value of values) {
    if (typeof value === "string" && value.trim() !== "") {
      return value.trim();
    }
  }
  return "";
}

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

function stripLineRangeSuffix(value) {
  return String(value ?? "")
    .replace(/(?:#\d+|:\d+(?:\s*[-–—]\s*\d+)?)\s*$/u, "")
    .trim();
}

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

function normalizeGitPath(value) {
  return String(value ?? "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .replace(/\/+$/, "");
}

export function isRequiredRevision(review, note) {
  const signal = isUnfilledPlaceholder(note) ? null : noteSignalsAction(note);
  return (
    (review === "确认缺陷" || review === "确认漏报") &&
    signal !== "defer" &&
    signal !== "duplicate" &&
    !/排版/.test(note)
  );
}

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

export async function reconcileFromStartDirectory({ startDirectory = process.cwd(), commit } = {}) {
  const fail = (exitCode, reason, extra = {}) => ({
    exitCode,
    summary: { reason },
    reconcilePath: null,
    reused: false,
    ...extra,
  });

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

  const decisions = items.map((item) => {
    const reviewRaw = fieldValue(item, "人工复核").trim();
    const noteRaw = fieldValue(item, "人工说明").trim();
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
