import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { readOutputPointer, writeOutputPointer } from "./evidence-batch.mjs";
import {
  EvidenceStoreError,
  OUTPUT_AUDIT_INPUT_NAME,
  OUTPUT_BATCH_DIR,
  OUTPUT_ORIGINAL_NAME,
  OUTPUT_WORK_NAME,
  isInsideRoot,
  readOutputFile,
  versionOf,
  writeOutputFile,
} from "./evidence-store.mjs";
import { mergeAuditInputContext, readBatchContext } from "./evidence-audit-input.mjs";
import { locateWorktreeRoot } from "../core/git-worktree.mjs";
import {
  CANONICAL_FIELDS,
  TOOL_FIELDS,
  buildWorkingDraft,
  draftIssues,
  duplicateItemIdIssues,
  fieldValue,
  scanReviewMarkdown,
} from "./evidence-markdown.mjs";
import { normalizeItemId, stableItemId } from "./evidence-identity.mjs";
import {
  PROVENANCE_GAPS,
  UNKNOWN_MODEL_LABEL,
  formatModelSourceLabel,
  normalizeModelSourceLabel,
  parseModelSourceText,
} from "./evidence-provenance.mjs";
import { locationDocumentIssues, locationDocuments } from "./evidence-location.mjs";

export const WORK_FILE_NAME = "work.md";

export const CAPTURE_RECORD_NAME = "capture.json";

export const CONTEXT_SNAPSHOT_NAME = "context.json";

export class WorkflowError extends Error {
  constructor(message, options = {}) {
    super(message, { cause: options.cause });
    this.name = "WorkflowError";
    this.code = options.code ?? "EVIDENCE_WORKFLOW";
    this.target = options.target;
  }
}

function normalizeLines(text) {
  return String(text ?? "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .split("\n");
}

function rawItemContent(text, item) {
  const lines = normalizeLines(text);
  let end = item.endLine;
  while (end > item.startLine && lines[end].trim() === "") {
    end -= 1;
  }
  return lines.slice(item.startLine, end + 1).join("\n");
}

async function readJsonFile(filePath) {
  try {
    const text = await fs.readFile(filePath, "utf8");
    return JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
}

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
  const runtimeThinking =
    typeof contextData?.models?.runtime?.thinking === "string"
      ? contextData.models.runtime.thinking.trim()
      : "";

  return scanned.items.map((item, index) => {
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
    let modelSource;
    const normalizedExplicit =
      explicitSource === "" ? "" : normalizeModelSourceLabel(explicitSource);
    if (explicitSource === UNKNOWN_MODEL_LABEL) {
      modelSource = UNKNOWN_MODEL_LABEL;
    } else if (normalizedExplicit !== "" && normalizedExplicit !== UNKNOWN_MODEL_LABEL) {
      modelSource = normalizedExplicit;
      if (itemThinking !== "" && !modelSource.includes("，")) {
        modelSource = formatModelSourceLabel(modelSource, itemThinking);
      }
    } else if (runtimeModel) {
      modelSource = formatModelSourceLabel(runtimeModel, itemThinking);
    } else {
      modelSource = UNKNOWN_MODEL_LABEL;
    }
    return { itemId, modelSource };
  });
}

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
  const outputValue = `.wenlab/wenlab-docs-audit/output-${stamp}`;
  const outputDir = path.join(repoRoot, ".wenlab", "wenlab-docs-audit", `output-${stamp}`);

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

export async function captureReviewEvidence({
  report,
  context,
  startDirectory = process.cwd(),
} = {}) {
  const failure = (exitCode, message, extra = {}) => ({
    exitCode,
    conflict: false,
    reused: false,
    message,
    ...extra,
  });

  const start = path.resolve(String(startDirectory ?? process.cwd()));
  const located = await locateWorktreeRoot(start);
  if (!located.inGit || !located.root) {
    return failure(
      2,
      `目标不是 git 工作树：${start}（capture 只从命令启动目录定位 git 仓库，不回落到当前工作目录或脚本所在仓库）`
    );
  }
  const repoRoot = located.root;

  const pointer = await readOutputPointer(repoRoot);
  if (!pointer.ok) {
    return failure(pointer.exitCode, pointer.reason, { repoRoot });
  }
  const outputDir = pointer.outputDir;
  const batchDir = path.join(outputDir, "batch");
  const auditScratchRoot = path.join(repoRoot, ".wenlab", "wenlab-docs-audit");

  if (typeof report !== "string" || report.trim() === "") {
    return failure(2, "采集需要 report（原始报告路径）");
  }
  const reportPath = path.resolve(report);
  if (isInsideRoot(auditScratchRoot, reportPath)) {
    return failure(2, `--report 不得位于被审仓库的 .wenlab/wenlab-docs-audit/ 内：${reportPath}`);
  }
  if (typeof context === "string" && context.trim() !== "") {
    const contextPath = path.resolve(context);
    if (isInsideRoot(auditScratchRoot, contextPath)) {
      return failure(
        2,
        `--context 不得位于被审仓库的 .wenlab/wenlab-docs-audit/ 内：${contextPath}`
      );
    }
  }
  let rawBytes;
  try {
    rawBytes = await fs.readFile(reportPath);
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

  const head = await resolveCurrentHead(repoRoot);
  if (!head.ok) {
    return failure(2, head.message, { repoRoot, batchDir });
  }
  const reviewCommit = head.reviewCommit;

  const scanned = scanReviewMarkdown(text);
  const itemMeta = assignItemMetadata(contextData, scanned, text);
  const draft = buildWorkingDraft(text, {
    items: itemMeta,
    runId: "run",
  });
  const draftDigest = versionOf(draft.lf);

  let originalResult;
  try {
    originalResult = await writeOutputFile({
      outputDir,
      name: OUTPUT_ORIGINAL_NAME,
      data: rawBytes,
    });
  } catch (writeFailure) {
    if (
      writeFailure instanceof EvidenceStoreError &&
      writeFailure.code === "EVIDENCE_ORIGINAL_CONFLICT"
    ) {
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
  const mergedContext = { ...contextData, repoRoot, reviewCommit, workFormatVersion: 2 };
  const existingAudit = await readOutputFile({ outputDir, name: OUTPUT_AUDIT_INPUT_NAME });
  const auditResult = await writeOutputFile({
    outputDir,
    name: OUTPUT_AUDIT_INPUT_NAME,
    data: mergeAuditInputContext(
      existingAudit === null ? "" : existingAudit.toString("utf8"),
      mergedContext
    ),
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
    contextPath: auditResult.path,
  };
}

function deriveExpectedDraft(contextData, originalText) {
  const scanned = scanReviewMarkdown(originalText);
  const itemMeta = assignItemMetadata(contextData, scanned, originalText);
  const includeLegacyModelSource = contextData.workFormatVersion === undefined;
  const expected = buildWorkingDraft(originalText, {
    items: itemMeta,
    includeLegacyModelSource,
    runId: "run",
  });
  return {
    lf: expected.lf,
    itemIds: new Set(itemMeta.map((meta) => meta.itemId)),
    modelSources: new Map(itemMeta.map((meta) => [meta.itemId, meta.modelSource])),
    includeLegacyModelSource,
    itemCount: itemMeta.length,
  };
}

function git(root, args) {
  return execFileSync("git", ["--literal-pathspecs", ...args], {
    cwd: root,
    stdio: ["pipe", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });
}

async function locateRepoRoot({ draftPath, startDirectory }) {
  const candidates = [];
  if (startDirectory) {
    candidates.push(path.resolve(String(startDirectory)));
  }
  if (draftPath) {
    candidates.push(path.dirname(draftPath));
  }
  for (const candidate of candidates) {
    const located = await locateWorktreeRoot(candidate);
    if (located.inGit && located.root) {
      return located.root;
    }
  }
  return null;
}

function resolveReviewCommit(root, contextData) {
  const given = String(
    contextData?.reviewCommit || contextData?.target?.auditedVersion?.commit || ""
  ).trim();
  const resolved = git(root, ["rev-parse", given || "HEAD"])
    .toString("utf8")
    .trim();
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(resolved)) {
    throw new Error("审阅上下文缺少可解析的复核 SHA");
  }
  return resolved;
}

function listTrackedDocuments(root, tree, documents) {
  if (documents.length === 0) {
    return new Set();
  }
  return new Set(
    git(root, ["ls-tree", "-z", tree, "--", ...documents])
      .toString("utf8")
      .split("\0")
      .filter(Boolean)
      .filter((entry) => /^100(?:644|755) blob /u.test(entry))
      .map((entry) => entry.slice(entry.indexOf("\t") + 1))
  );
}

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

  let batchDir;
  let draftPath;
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
  const repoRoot = await locateRepoRoot({ draftPath, startDirectory });
  if (!repoRoot) {
    return failureResult(
      2,
      `目标不是 git 工作树：${draftPath}（validate 需要 git 仓库才能核对位置中的目标文档）`
    );
  }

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
  let contextData;
  try {
    contextData = await readBatchContext(outputDir);
  } catch (failure) {
    return failureResult(
      2,
      `无法读取审阅上下文：${outputDir}（${failure instanceof Error ? failure.message : String(failure)}）`
    );
  }
  if (contextData === null || typeof contextData !== "object" || Array.isArray(contextData)) {
    return failureResult(2, `输出目录缺少或无法解析审阅上下文：${outputDir}`);
  }
  const originalText = originalBytes.toString("utf8").replace(/^\uFEFF/, "");

  let expected;
  try {
    expected = deriveExpectedDraft(contextData, originalText);
  } catch (failure) {
    return failureResult(
      2,
      `无法依据 original.md 与审阅上下文生成期望工作稿：${failure instanceof Error ? failure.message : String(failure)}`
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
  const requiredFields = [
    ...CANONICAL_FIELDS,
    ...TOOL_FIELDS.filter((label) => label !== "模型来源" || expected.includeLegacyModelSource),
  ];

  for (let index = 0; index < scanned.items.length; index += 1) {
    const draftItem = scanned.items[index];
    const line = draftItem.startLine + 1;

    if (draftItem.number) {
      const refs = numberRefs.get(draftItem.number) ?? [];
      refs.push(draftItem.ref);
      numberRefs.set(draftItem.number, refs);
    }

    for (const label of requiredFields) {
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

    if (!expected.includeLegacyModelSource) {
      continue;
    }
    const modelSource = fieldValue(draftItem, "模型来源");
    if (modelSource !== "" && modelSource !== UNKNOWN_MODEL_LABEL) {
      const parsed = parseModelSourceText(modelSource);
      const legacyStatus = /未审阅|未核验|待核验|已核验|实际运行|派发记录|模型自述/.test(
        modelSource
      );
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

  const contractCheck = draftIssues({
    draftText,
    expectedText: expected.lf,
    registeredItemIds: expected.itemIds,
  });
  issues.push(...contractCheck.issues);

  issues.push(...duplicateItemIdIssues({ draftItems: scanned.items }));

  let reviewCommit;
  try {
    reviewCommit = resolveReviewCommit(repoRoot, contextData);
  } catch (failure) {
    return {
      ...failureResult(
        2,
        `无法解析复核 SHA：${failure instanceof Error ? failure.message : String(failure)}`
      ),
      digest,
    };
  }

  const candidateDocuments = [
    ...new Set(
      scanned.items.flatMap((item) => locationDocuments(fieldValue(item, "位置"), repoRoot))
    ),
  ];
  let trackedDocuments;
  try {
    trackedDocuments = listTrackedDocuments(repoRoot, reviewCommit, candidateDocuments);
  } catch (failure) {
    return {
      ...failureResult(
        2,
        `无法读取复核版本中的目标文档：${failure instanceof Error ? failure.message : String(failure)}`
      ),
      digest,
    };
  }
  for (const draftItem of scanned.items) {
    issues.push(
      ...locationDocumentIssues({
        draftItem,
        repoRoot,
        tracked: trackedDocuments,
      }).issues
    );
  }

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
    modelSources: expected.modelSources,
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
