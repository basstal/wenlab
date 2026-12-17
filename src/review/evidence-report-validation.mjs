// src/review/evidence-report-validation.mjs — T016（规范迭代案例与证据留存）正式报告后置校验。
//
// 本模块实现只读的 validate-report 校验：读取 manifest.artifacts 指向的实际候选
// Markdown，核对章节、逐项字段、编号、覆盖、占位、同轮正式引用与编排链接，并核对
// manifest 记录摘要与实际文件摘要；输出可定位的文件/条目/字段诊断与当前文件摘要。
// 只读校验：不修改候选文件，也不改写清单。
//
// 契约依据（specs/003-retain-case-evidence/）：
//   - contracts/review-markdown.md「正式产物与链接」「占位与校验规则」；
//   - contracts/review-evidence-cli.md「validate-report」行与退出码 0/1/2 语义；
//   - tests/test-review-report.mjs 的输出侧条目契约与全部负面场景；
//   - data-model.md「正式审阅产物组」：统一检查章节、条目编号和链接类型，禁止发布
//     编排产物引用；把校验结果绑定到文件摘要（校验后改写由此可检出）。
//
// 复用约定：
//   - T010（evidence-markdown.mjs）的定向扫描与人工字段规则：仅把两条人工字段
//     （人工复核、人工说明）的取值当作待填占位候选；原文证据、引述或围栏代码中的
//     普通 /*…*/ 原样保留、不作为待填字段。
//   - T015（evidence-compose.mjs）的 sanitizeRunToken：本轮输出目录 <root>/<runId>/
//     与 compose 的落盘目录保持一致，综述链接的核验范围只覆盖本轮正式产物目录或
//     清单声明的产物路径；外部业务引用（如被审文档路径）不在此限，不产生误报。
//
// 退出码语义（沿用 contracts/review-evidence-cli.md）：
//   0 = 检查完成且候选可常规发布；
//   1 = 待补字段、占位未填、覆盖未完成、坏链接、编排引用、编号/结论不一致或候选
//       版本已变化（与 manifest 记录摘要不符）；
//   2 = 输入/配置/快照/执行错误（清单不可读或结构无效、标识或编号/覆盖冲突致无法
//       解析、候选产物缺失或读取失败）。

import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { sanitizeRunToken } from "./evidence-compose.mjs";
import {
  CANONICAL_FIELDS,
  fieldValue,
  isUnfilledPlaceholder,
  isValidReviewValue,
  scanReviewMarkdown,
} from "./evidence-markdown.mjs";

/** validate-report 支持的清单模式（与 compose 一致）。 */
const COMPOSE_MODES = Object.freeze(["content", "format-only"]);

/** 正式产物约定标题与章节。 */
const REPORT_HEADING = "# 内容质量报告";
const SUMMARY_HEADING = "# 审阅综述";
const REPORT_CHAPTERS = Object.freeze(["## 审阅范围", "## 问题", "## 结论"]);
const SUMMARY_CHAPTERS = Object.freeze(["## 审阅范围与执行状态", "## 覆盖与链接", "## 结论"]);

/** 正式产物不得包含的编排过程与父子 Agent 引用关键词。 */
const ORCHESTRATION_MARKERS = Object.freeze([
  "父子 Agent 报告",
  "子 Agent 报告",
  "父报告",
  "编排说明",
]);

/** Markdown 行内链接：`[标签](目标)`，目标不含空白与右括号。 */
const MD_LINK_RE = /\[[^\]]*\]\(([^)\s]+)\)/g;

/** 覆盖行取值（sectionListLines 已去掉 `- ` 前缀）：`<文档> <版本>：已审|未完成`。 */
const COVERAGE_LINE_RE = /^(.+?)\s*[：:]\s*(已审|未完成)\s*$/;

/** compute SHA-256（小写十六进制，与 evidence-store.versionOf 同口径）。 */
function sha256Hex(data) {
  return createHash("sha256").update(data).digest("hex");
}

/** 把错误对象描述为可读字符串。 */
function describe(failure) {
  return failure instanceof Error ? failure.message : String(failure);
}

/** Windows 下按不区分大小写比较的归一化路径。 */
function normalizedForCompare(value) {
  const cleaned = path.resolve(value).replace(/[\\/]+$/, "");
  return process.platform === "win32" ? cleaned.toLowerCase() : cleaned;
}

/** child 是否位于 parent 之内（含 parent 自身）。 */
function isWithin(parent, child) {
  const p = normalizedForCompare(parent);
  const c = normalizedForCompare(child);
  if (c === p) {
    return true;
  }
  const relative = path.relative(p, c);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

/** 把清单中的产物路径解析为绝对路径；相对路径按 root 解析。 */
function resolveArtifactPath(root, value) {
  if (typeof value !== "string" || value.trim() === "") {
    return null;
  }
  const target = value.trim();
  if (path.isAbsolute(target)) {
    return path.resolve(target);
  }
  return path.resolve(root, target);
}

/** 把 Markdown 链接目标解析为可检测的候选绝对路径（相对目标同时按 root 与所在文件目录尝试）。 */
function linkResolutions(root, sourceFile, rawTarget) {
  const value = String(rawTarget ?? "").trim();
  const candidates = [];
  if (value === "") {
    return candidates;
  }
  if (value.startsWith("file://")) {
    try {
      const decoded = fileURLToPath(value);
      candidates.push(path.resolve(decoded));
    } catch {
      // 无法解析的 file URL 不参与存在性核验。
    }
    return candidates;
  }
  if (path.isAbsolute(value)) {
    candidates.push(path.resolve(value));
    return candidates;
  }
  candidates.push(path.resolve(root, value));
  candidates.push(path.resolve(path.dirname(sourceFile), value));
  return candidates;
}

/** 提取指定章节下以 `- ` 开头的列表内容（到下一个 ## 章节前停止）。 */
function sectionListLines(text, heading) {
  const out = [];
  let inSection = false;
  for (const rawLine of String(text).split(/\n/)) {
    const line = rawLine.replace(/\r$/, "").trim();
    if (!inSection) {
      if (line === heading) {
        inSection = true;
      }
      continue;
    }
    if (line.startsWith("## ")) {
      break;
    }
    if (line.startsWith("- ")) {
      out.push(line.slice(2));
    }
  }
  return out;
}

/**
 * 提取「## 问题」章节正文（到下一个 ## 章节或文档末尾）。
 * 正式报告中条目只出现在该章节内；只扫描该段可避免条目最后一个字段吞并
 * 后续「## 结论」等章节内容。
 */
function problemSectionText(text) {
  const lines = String(text).split(/\n/);
  const start = lines.findIndex((line) => line.replace(/\r$/, "").trim() === "## 问题");
  if (start === -1) {
    return "";
  }
  const out = [];
  for (let index = start + 1; index < lines.length; index += 1) {
    const trimmed = lines[index].replace(/\r$/, "").trim();
    if (trimmed.startsWith("## ")) {
      break;
    }
    out.push(lines[index]);
  }
  return out.join("\n");
}

/** 解析报告「审阅范围」章节的覆盖行：{ subject, status }。 */
function parseCoverageStatuses(text) {
  const results = [];
  for (const line of sectionListLines(text, "## 审阅范围")) {
    const match = line.match(COVERAGE_LINE_RE);
    if (match) {
      results.push({ subject: match[1].trim(), status: match[2] });
    }
  }
  return results;
}

/** 读取清单 JSON；读取或解析失败返回错误串。 */
async function loadManifest(manifestFile) {
  try {
    const raw = await fs.readFile(manifestFile, "utf8");
    return { manifest: JSON.parse(raw.replace(/^\uFEFF/, "")) };
  } catch (failure) {
    return { error: `清单：${manifestFile} 无法读取或解析：${describe(failure)}` };
  }
}

/**
 * 清单输入冲突检查：未声明文档、同一文档被多份结果重复覆盖、同片段局部编号重复。
 * 这些是 compose 已校验的输入契约；validate-report 重新读取清单时同样拒绝（code 2）。
 * 每条诊断可定位到清单文件。
 */
function manifestConflictDiagnostics(manifest, manifestFile) {
  const diagnostics = [];
  const declared = new Set();
  for (const entry of Array.isArray(manifest.scope) ? manifest.scope : []) {
    if (entry && typeof entry.document === "string") {
      declared.add(entry.document.trim());
    }
  }
  const resultsByDocument = new Map();
  for (const result of Array.isArray(manifest.results) ? manifest.results : []) {
    if (!result || typeof result !== "object") {
      continue;
    }
    const document = typeof result.document === "string" ? result.document.trim() : "";
    const segmentId = typeof result.segmentId === "string" ? result.segmentId : "";
    if (!declared.has(document)) {
      diagnostics.push(
        `清单：${manifestFile} 未声明文档：${document}（结果 ${segmentId} 覆盖 scope 之外的文档）`
      );
    }
    const bucket = resultsByDocument.get(document) ?? [];
    bucket.push(segmentId);
    resultsByDocument.set(document, bucket);
    const seenNumbers = new Set();
    for (const item of Array.isArray(result.items) ? result.items : []) {
      if (item && typeof item.localNumber === "string" && item.localNumber !== "") {
        if (seenNumbers.has(item.localNumber)) {
          diagnostics.push(
            `清单：${manifestFile} 编号重复：片段 ${segmentId} 内多条条目使用同一局部编号 ${item.localNumber}`
          );
        }
        seenNumbers.add(item.localNumber);
      }
    }
  }
  for (const [document, segments] of resultsByDocument) {
    if (segments.length > 1) {
      diagnostics.push(
        `清单：${manifestFile} 覆盖冲突：文档 ${document} 被 ${segments.length} 份结果重复覆盖（${segments.join("、")}）`
      );
    }
  }
  return diagnostics;
}

/**
 * 校验单个链接目标：仅对落入本轮输出目录 <root>/<runId>/ 或清单声明产物
 * （artifacts / formatGateProducts 路径）的链接核验目标存在性；外部业务引用
 * （如被审文档路径）不强制核验，避免对运行环境缺失的文件误报。
 */
async function checkLinkTarget({
  root,
  roundDir,
  declaredPaths,
  rawTarget,
  sourceFile,
  diagnostics,
  kindLabel,
}) {
  const candidates = linkResolutions(root, sourceFile, rawTarget);
  let inScopeCount = 0;
  let existsInScope = false;
  for (const candidate of candidates) {
    const inScope =
      isWithin(roundDir, candidate) ||
      declaredPaths.some(
        (declared) => normalizedForCompare(declared) === normalizedForCompare(candidate)
      );
    if (!inScope) {
      continue;
    }
    inScopeCount += 1;
    try {
      await fs.access(candidate);
      existsInScope = true;
    } catch {
      // 目标不存在：继续判定其余候选。
    }
  }
  if (inScopeCount === 0) {
    return;
  }
  if (!existsInScope) {
    diagnostics.push(
      `文件：${sourceFile} 链接：目标不存在（${rawTarget}）；${kindLabel}只引用本轮正式产物，链接须落到实际文件`
    );
  }
}

/** 报告正文的内容校验：章节、条目字段、编号、覆盖、结论与编排标记。 */
async function checkReportContent({
  text,
  filePath,
  manifest,
  diagnostics,
  root,
  roundDir,
  declaredPaths,
}) {
  const trimmed = String(text).trimStart();
  if (!trimmed.startsWith(REPORT_HEADING)) {
    diagnostics.push(`文件：${filePath} 章节缺失：内容质量报告应以「${REPORT_HEADING}」开头`);
  }
  for (const chapter of REPORT_CHAPTERS) {
    if (!text.includes(chapter)) {
      diagnostics.push(`文件：${filePath} 章节缺失：内容质量报告缺少「${chapter}」`);
    }
  }
  for (const marker of ORCHESTRATION_MARKERS) {
    if (text.includes(marker)) {
      diagnostics.push(`文件：${filePath} 编排引用：正式产物不应包含「${marker}」`);
    }
  }
  for (const match of text.matchAll(MD_LINK_RE)) {
    await checkLinkTarget({
      root,
      roundDir,
      declaredPaths,
      rawTarget: match[1],
      sourceFile: filePath,
      diagnostics,
      kindLabel: "正式产物",
    });
  }

  // 只扫描「## 问题」章节内的条目，避免最后一个字段吞并后续章节。
  const scanned = scanReviewMarkdown(problemSectionText(text));
  const items = scanned.items;

  // 编号：正式报告统一连续编号 C1..Cn（跨片段局部编号碰撞已由 compose 统一）。
  for (let index = 0; index < items.length; index += 1) {
    const expected = `C${index + 1}`;
    const actual = items[index].number;
    if (actual !== expected) {
      diagnostics.push(
        `文件：${filePath} 编号不连续：第 ${index + 1} 条应为 ${expected}，实际 ${actual}（正式报告须连续编号）`
      );
      break;
    }
  }

  // 逐项字段：必填人工字段不得残留 /*…*/ 占位，取值须在允许枚举内；四个原字段不得缺失。
  for (const item of items) {
    const ref = item.ref ?? item.number ?? "";
    const reviewValue = fieldValue(item, "人工复核");
    if (isUnfilledPlaceholder(reviewValue)) {
      diagnostics.push(
        `文件：${filePath} 条目：${ref} 字段：人工复核 占位未填：必填人工字段不得残留 /*…*/（阻止常规发布）`
      );
    } else if (!isValidReviewValue(reviewValue)) {
      diagnostics.push(`文件：${filePath} 条目：${ref} 字段：人工复核 无效取值：${reviewValue}`);
    }
    for (const label of CANONICAL_FIELDS) {
      if (fieldValue(item, label).trim() === "") {
        diagnostics.push(
          `文件：${filePath} 条目：${ref} 字段：${label} 缺失：正式报告该字段不应为空`
        );
      }
    }
  }

  // 覆盖：scope 中应审文档必须有覆盖记录；标记「未完成」即阻断常规发布。
  const coverage = parseCoverageStatuses(text);
  for (const entry of Array.isArray(manifest.scope) ? manifest.scope : []) {
    if (!entry || typeof entry.document !== "string") {
      continue;
    }
    const document = entry.document.trim();
    const matched = coverage.find(
      (item) => item.subject === document || item.subject.startsWith(`${document} `)
    );
    if (!matched) {
      diagnostics.push(
        `文件：${filePath} 覆盖：范围文档 ${document} 没有覆盖记录（应标记已审或未完成）`
      );
    } else if (matched.status === "未完成") {
      diagnostics.push(
        `文件：${filePath} 覆盖：范围文档 ${document} 未完成（应审文档未收到结果，常规发布受阻）`
      );
    }
  }

  // 结论一致性：仅在无覆盖缺口时核对，避免与「未完成」状态冲突。
  const hasCoverageGap = coverage.some((item) => item.status === "未完成");
  if (!hasCoverageGap) {
    const conclusion = sectionListLines(text, "## 结论").join(" ");
    if (items.length === 0 && conclusion.includes("未通过")) {
      diagnostics.push(`文件：${filePath} 结论：零确认问题却给出未通过结论`);
    }
    if (items.length > 0 && !conclusion.includes("未通过")) {
      diagnostics.push(`文件：${filePath} 结论：存在 ${items.length} 项确认问题却未给出未通过结论`);
    }
  }
}

/** 综述的内容校验：章节、编排标记、同轮正式引用链接存在性。 */
async function checkSummaryContent({ text, filePath, diagnostics, root, roundDir, declaredPaths }) {
  const trimmed = String(text).trimStart();
  if (!trimmed.startsWith(SUMMARY_HEADING)) {
    diagnostics.push(`文件：${filePath} 章节缺失：审阅综述应以「${SUMMARY_HEADING}」开头`);
  }
  for (const chapter of SUMMARY_CHAPTERS) {
    if (!text.includes(chapter)) {
      diagnostics.push(`文件：${filePath} 章节缺失：审阅综述缺少「${chapter}」`);
    }
  }
  for (const marker of ORCHESTRATION_MARKERS) {
    if (text.includes(marker)) {
      diagnostics.push(`文件：${filePath} 编排引用：正式综述不应包含「${marker}」`);
    }
  }
  for (const match of text.matchAll(MD_LINK_RE)) {
    await checkLinkTarget({
      root,
      roundDir,
      declaredPaths,
      rawTarget: match[1],
      sourceFile: filePath,
      diagnostics,
      kindLabel: "审阅综述",
    });
  }
}

/**
 * validate-report：只读校验 manifest.artifacts 指向的实际候选文件。
 *
 * @param {object} input
 * @param {string} input.root        证据根目录（本轮输出目录为 root/<runId>/）。
 * @param {string} input.manifestFile 清单 JSON 路径（含 scope/results/artifacts）。
 * @returns {Promise<{code: number, diagnostics: string[], files: Array<{name: string, path: string, digest: string}>}>}
 *   diagnostics 每条可定位到文件（并在适用时给出条目、字段或产物）；
 *   files 为每个可读候选产物的当前 SHA-256 摘要（用于版本绑定与人工复核）。
 */
export async function validateReport({ root, manifestFile } = {}) {
  const diagnostics = [];
  let fatal = false;

  if (
    typeof root !== "string" ||
    root.trim() === "" ||
    typeof manifestFile !== "string" ||
    manifestFile.trim() === ""
  ) {
    return {
      code: 2,
      diagnostics: ["参数错误：root 与 manifestFile 必须显式提供且非空"],
      files: [],
    };
  }
  const evidenceRoot = path.resolve(root.trim());

  const loaded = await loadManifest(manifestFile);
  if (loaded.error) {
    return { code: 2, diagnostics: [loaded.error], files: [] };
  }
  const manifest = loaded.manifest;
  if (manifest === null || typeof manifest !== "object" || Array.isArray(manifest)) {
    return { code: 2, diagnostics: [`清单：${manifestFile} 根对象必须是 JSON 对象`], files: [] };
  }

  const runId = typeof manifest.runId === "string" ? manifest.runId.trim() : "";
  const mode = manifest.mode;
  if (runId === "") {
    diagnostics.push(`清单：${manifestFile} 缺少审阅轮次 runId`);
    fatal = true;
  }
  if (!COMPOSE_MODES.includes(mode)) {
    diagnostics.push(
      `清单：${manifestFile} 无效模式：${String(mode)}（允许 content / format-only）`
    );
    fatal = true;
  }
  if (!Array.isArray(manifest.scope)) {
    diagnostics.push(`清单：${manifestFile} scope 必须是数组`);
    fatal = true;
  }
  if (!Array.isArray(manifest.results)) {
    diagnostics.push(`清单：${manifestFile} results 必须是数组`);
    fatal = true;
  }
  if (fatal) {
    return { code: 2, diagnostics, files: [] };
  }

  // 清单输入冲突（未声明文档、覆盖冲突、同片段编号重复）→ code 2。
  const conflicts = manifestConflictDiagnostics(manifest, manifestFile);
  if (conflicts.length > 0) {
    return { code: 2, diagnostics: [...diagnostics, ...conflicts], files: [] };
  }

  // 产物声明：summary 必填；content 模式必填 report。
  const artifacts =
    manifest.artifacts &&
    typeof manifest.artifacts === "object" &&
    !Array.isArray(manifest.artifacts)
      ? manifest.artifacts
      : {};
  const artifactEntries = Object.entries(artifacts).filter(
    ([, artifact]) => artifact && typeof artifact.path === "string" && artifact.path.trim() !== ""
  );
  if (artifactEntries.length === 0) {
    return {
      code: 2,
      diagnostics: [
        `清单：${manifestFile} 没有候选产物（manifest.artifacts 为空；需先运行 compose）`,
      ],
      files: [],
    };
  }
  const names = new Set(artifactEntries.map(([name]) => name));
  if (mode === "content" && !names.has("report")) {
    diagnostics.push(`清单：${manifestFile} content 模式缺少报告产物 report`);
    fatal = true;
  }
  if (!names.has("summary")) {
    diagnostics.push(`清单：${manifestFile} 缺少综述产物 summary`);
    fatal = true;
  }
  if (fatal) {
    return { code: 2, diagnostics, files: [] };
  }

  // 读取全部声明产物：核对记录摘要与当前文件摘要，收集文件摘要。
  const files = [];
  const declaredPaths = [];
  const readable = new Map();
  for (const [name, artifact] of artifactEntries) {
    const resolved = resolveArtifactPath(evidenceRoot, artifact.path);
    declaredPaths.push(resolved);
    let buffer;
    try {
      buffer = await fs.readFile(resolved);
    } catch (failure) {
      diagnostics.push(`文件：${resolved} 产物：${name} 无法读取：${describe(failure)}`);
      fatal = true;
      continue;
    }
    const digest = sha256Hex(buffer);
    files.push({ name, path: resolved, digest });
    readable.set(name, { text: buffer.toString("utf8"), resolved, digest });
    if (
      typeof artifact.digest === "string" &&
      artifact.digest.trim() !== "" &&
      artifact.digest !== digest
    ) {
      diagnostics.push(
        `文件：${resolved} 产物：${name} 版本已变化：manifest 记录摘要 ${artifact.digest}，当前文件摘要 ${digest}（校验后改写须重校验）`
      );
    }
  }
  // 门禁产物路径同样纳入链接核验范围。
  for (const product of Array.isArray(manifest.formatGateProducts)
    ? manifest.formatGateProducts
    : []) {
    if (product && typeof product.path === "string" && product.path.trim() !== "") {
      const resolved = resolveArtifactPath(evidenceRoot, product.path);
      if (resolved) {
        declaredPaths.push(resolved);
      }
    }
  }
  if (fatal) {
    return { code: 2, diagnostics, files };
  }

  const roundToken = sanitizeRunToken(runId);
  const roundDir = path.resolve(evidenceRoot, roundToken);

  // 内容质量报告校验（content 模式）。
  if (mode === "content") {
    const entry = readable.get("report");
    if (!entry) {
      return {
        code: 2,
        diagnostics: [
          ...diagnostics,
          `文件：${path.resolve(evidenceRoot, "report.md")} 报告产物缺失`,
        ],
        files,
      };
    }
    await checkReportContent({
      text: entry.text,
      filePath: entry.resolved,
      manifest,
      diagnostics,
      root: evidenceRoot,
      roundDir,
      declaredPaths,
    });
  }

  // 审阅综述校验（两种模式都必须存在）。
  const summaryEntry = readable.get("summary");
  if (!summaryEntry) {
    return {
      code: 2,
      diagnostics: [
        ...diagnostics,
        `文件：${path.resolve(evidenceRoot, "review-summary.md")} 综述产物缺失`,
      ],
      files,
    };
  }
  await checkSummaryContent({
    text: summaryEntry.text,
    filePath: summaryEntry.resolved,
    diagnostics,
    root: evidenceRoot,
    roundDir,
    declaredPaths,
  });

  return { code: diagnostics.length > 0 ? 1 : 0, diagnostics, files };
}
