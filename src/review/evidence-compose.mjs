// src/review/evidence-compose.mjs — T015/T010（规范迭代案例与证据留存）compose：归并结果并渲染正式产物。
//
// 本模块实现 compose 命令的核心：接收一份或多份已对账审阅结果，统一审阅范围、
// 覆盖状态、排序与编号，渲染一篇独立内容质量报告与一篇审阅综述。契约依据
// （specs/003-retain-case-evidence/）：
//   - contracts/review-markdown.md「正式产物与链接」「占位与校验规则」；
//   - contracts/review-evidence-cli.md「compose」行：compose --draft <work.md>
//     只读取同批次目录里已有的 reconcile.json，生成 report.md 与 review-summary.md，
//     文件只写在批次目录；
//   - spec.md FR-020 / FR-032 / FR-033 与 SC-013 / SC-014；
//   - data-model.md「正式审阅产物组」：内容质量报告、综述及其引用的同轮正式审计
//     文档按批次目录留存，分篇来源映射仅留内部证据（trace.md 或清单）。
//
// 双模式入口：
//   - 批次目录模式（compose({ draft })）：从 `--draft <work.md>` 推导批次目录，
//     只读取同目录的 reconcile.json / context.json / work.md。未对账（没有
//     reconcile.json）时返回退出码 1 且不生成正式产物、绝不创建 reconcile.json；
//     reconcile.json 存在但不可解析返回退出码 2。仅在批次目录写入白名单固定产物：
//     内容质量（默认，除非 context.json 声明 mode=format-only）写 report.md 与
//     review-summary.md；仅格式质量只写 review-summary.md。不写 mapping.json，
//     不改写 reconcile.json，产物绑定 reconcile.json 的 commit SHA。
//   - 清单目录模式（compose({ root, contextFile, manifestFile })）：T015 旧契约，
//     兼容 tests/test-review-report.mjs 的直接模块调用。写入 <root>/<runId>/，
//     生成 report.md / review-summary.md / mapping.json 并把摘要写回清单。
//
// 行为口径（两种模式一致）：
//   - 仅格式质量（mode=format-only）：只生成审阅综述并引用本轮格式门禁产物，
//     不生成内容质量报告（reportPath 为 null，不写 report.md）；
//   - 内容质量（mode=content）：生成 report.md / review-summary.md；
//   - 应审而未收到结果的文档在报告与综述中标为「未完成」；已审且零确认问题的
//     文档标为「已审」且结论通过，二者严格区分；
//   - 输入冲突（同片段重复编号、同一文档被多份结果覆盖、结果覆盖 scope 之外的
//     文档、状态或结构错误）返回 code 2 且不下发候选产物；
//   - 正式产物按文档顺序与问题位置统一排序并连续编号 C1…Cn，省略编排说明与
//     父子 Agent 报告链接，保留业务引用；批次模式只列出已确认缺陷条目，定稿
//     不再残留必填人工占位。
//
// 仅使用 Node.js 标准库，不引入新依赖；路径边界与摘要口径复用 evidence-store。

import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

import { resolveBatchDirFromDraft } from "./evidence-batch.mjs";
import {
  BATCH_CONTEXT_NAME,
  BATCH_RECONCILE_NAME,
  BATCH_REPORT_NAME,
  BATCH_REVIEW_SUMMARY_NAME,
  BATCH_WORK_NAME,
  readBatchFile,
  resolveInsideRoot,
  writeBatchFile,
} from "./evidence-store.mjs";
import {
  fieldValue,
  isUnfilledPlaceholder,
  scanReviewMarkdown,
  stripSeverityTitle,
} from "./evidence-markdown.mjs";

/** compose 支持的模式：内容质量或仅格式质量。 */
export const COMPOSE_MODES = Object.freeze(["content", "format-only"]);

/** 正式产物文件名（清单模式写入 <root>/<runId>/，批次模式写入批次目录根）。 */
const REPORT_FILENAME = "report.md";
const SUMMARY_FILENAME = "review-summary.md";
const MAPPING_FILENAME = "mapping.json";

/** 人工复核中视为确认缺陷的取值（批次模式据此列出报告问题条目）。 */
const CONFIRMED_DEFECT = "确认缺陷";

/** 综述中绑定对账 SHA 的固定行：`- 对账 SHA：<sha>`。 */
export const SHA_BINDING_PREFIX = "- 对账 SHA：";

/** 综述中记录报告摘要的固定行：`- 报告摘要：report.md=<digest>`。 */
export const REPORT_DIGEST_PREFIX = "- 报告摘要：report.md=";

/** 把 runId 规整为可用于输出目录名的形态。 */
export function sanitizeRunToken(runId) {
  const cleaned = String(runId ?? "run").replace(/[^A-Za-z0-9._-]+/g, "-") || "run";
  return cleaned;
}

/** 计算字节数据的 SHA-256 摘要（小写十六进制，与 evidence-store.versionOf 同口径）。 */
function sha256Hex(data) {
  return createHash("sha256").update(data).digest("hex");
}

/** 同目录临时文件 + 原子重命名，目标路径只出现完整内容。 */
async function atomicWrite(target, data) {
  const temporary = path.join(
    path.dirname(target),
    `.${path.basename(target)}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`
  );
  try {
    await fs.writeFile(temporary, data);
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

/** 目标是否存在。 */
async function exists(target) {
  return fs.stat(target).then(
    () => true,
    () => false
  );
}

/** Windows 反斜杠路径转 URL 形态（与 tests/test-review-report.mjs 的 fileUrl 同口径）。 */
function fileUrl(target) {
  return `file:///${String(target).replaceAll("\\", "/")}`;
}

/** 把字段值规范化为一行的字符串；null / undefined 视为空串。 */
function text(value) {
  if (typeof value === "string") {
    return value;
  }
  if (value === null || value === undefined) {
    return "";
  }
  return String(value);
}

/** 条目的确定性排序尺度：位置起始行号与片段内局部编号（两者都不可解析时回退原始顺序）。 */
function locationOrder(item) {
  const location = String(text(item?.location)).match(/^\s*(\d+)/);
  const local = String(text(item?.localNumber)).match(/^C([0-9]+)$/i);
  return {
    locationNumber: location ? Number(location[1]) : Number.POSITIVE_INFINITY,
    localNumber: local ? Number(local[1]) : Number.POSITIVE_INFINITY,
  };
}

/** 渲染内容质量报告的单个条目（正式编号 + 模板字段，人工说明为空时省略）。 */
function itemBlock(entry, root, linkBase = root) {
  const document = text(entry.item.document);
  const location = text(entry.item.location);
  const absolute = path.resolve(linkBase, document);
  const lines = [
    `${entry.formalNumber}. ${text(entry.item.title)}`,
    "   - 位置：",
    `     [${document}:${location}](${fileUrl(absolute)})`,
    "   - 判定依据：",
    `     ${text(entry.item.basis)}`,
    "   - 判定证据：",
    `     ${text(entry.item.evidence)}`,
    `   - 修订建议：${text(entry.item.suggestion)}`,
    `   - 审阅条目标识：${text(entry.item.itemId)}`,
    `   - 模型来源：${text(entry.item.modelSource)}`,
    `   - 人工复核：${text(entry.item.manualReview)}`,
  ];
  const manualNote = text(entry.item.manualNote);
  if (manualNote !== "") {
    lines.push(`   - 人工说明：${manualNote}`);
  }
  return `${lines.join("\n")}\n`;
}

/**
 * 渲染内容质量报告正文。按文档顺序与问题位置连续编号 C1…Cn；未收到结果的文档
 * 标为「未完成」并与「已审」严格区分。省略编排说明与父子 Agent 报告链接。
 * linkBase 指定条目位置链接的解析基准（批次模式指向目标仓库，避免误报坏链接）。
 */
function renderReport({ runId, coverage, formalEntries, root, linkBase = root }) {
  const gapDocuments = coverage.filter((entry) => !entry.covered).map((entry) => entry.document);
  const conclusion =
    gapDocuments.length > 0
      ? `未完成：部分应审文档未收到审阅结果（${gapDocuments.join("、")}）。`
      : formalEntries.length > 0
        ? `未通过：存在 ${formalEntries.length} 项确认问题，编号：${formalEntries
            .map((entry) => entry.formalNumber)
            .join("、")}`
        : "通过：未发现确认问题";
  const lines = [
    "# 内容质量报告",
    "",
    `审阅轮次：${runId}`,
    "",
    "## 审阅范围",
    ...coverage.map(
      (entry) => `- ${entry.document} ${entry.version}：${entry.covered ? "已审" : "未完成"}`
    ),
    "",
    "## 问题",
    ...formalEntries.map((entry) => itemBlock(entry, root, linkBase)),
    "## 结论",
    `- ${conclusion}`,
    "",
  ];
  return `${lines.join("\n")}\n`;
}

/**
 * 渲染审阅综述正文。只引用同轮正式内容质量报告及确实生成（存在）的格式门禁产物；
 * 引用目标缺失时只记录状态、不生成无效链接。仅格式质量时结论说明未开展内容审阅。
 * binding 可携带对账 SHA 与报告摘要（批次模式绑定 reconcile.json 的 commit SHA，
 * 供 validate-report 只读校验，不写任何非白名单文件）。
 */
async function renderSummary({
  runId,
  mode,
  coverage,
  formalEntries,
  reportPath,
  formatGateProducts,
  root,
  binding = {},
}) {
  const gapDocuments = coverage.filter((entry) => !entry.covered).map((entry) => entry.document);
  let conclusion;
  if (mode === "format-only") {
    conclusion = "仅执行格式质量门禁；内容质量审阅未开展，应审文档标记未完成。";
  } else if (gapDocuments.length > 0) {
    conclusion = `未完成：部分应审文档未收到审阅结果（${gapDocuments.join("、")}）。`;
  } else if (formalEntries.length > 0) {
    conclusion = `未通过（存在 ${formalEntries.length} 项确认问题），详见内容质量报告。`;
  } else {
    conclusion = "通过：未发现确认问题。";
  }

  const links = [];
  if (mode === "content" && reportPath) {
    links.push(`- 内容质量报告：[内容质量报告](${fileUrl(reportPath)})`);
  }
  for (const product of Array.isArray(formatGateProducts) ? formatGateProducts : []) {
    const id = text(product?.id) || "未知";
    const rawPath = text(product?.path);
    const absolute = path.isAbsolute(rawPath) ? rawPath : path.resolve(root, rawPath);
    if (await exists(absolute)) {
      links.push(`- 格式门禁产物 ${id}：[${id}](${fileUrl(absolute)})`);
    } else {
      links.push(`- 格式门禁产物 ${id}：未生成（${absolute}）`);
    }
  }
  const commitSha = typeof binding.commitSha === "string" ? binding.commitSha.trim() : "";
  if (commitSha !== "") {
    links.push(`${SHA_BINDING_PREFIX}${commitSha}`);
  }
  const reportDigest = typeof binding.reportDigest === "string" ? binding.reportDigest.trim() : "";
  if (reportDigest !== "") {
    links.push(`${REPORT_DIGEST_PREFIX}${reportDigest}`);
  }

  const lines = [
    "# 审阅综述",
    "",
    `审阅轮次：${runId}`,
    "",
    "## 审阅范围与执行状态",
    ...coverage.map(
      (entry) => `- ${entry.document} ${entry.version}：${entry.covered ? "已审" : "未完成"}`
    ),
    "",
    "## 覆盖与链接",
    ...links,
    "",
    "## 结论",
    `- ${conclusion}`,
    "",
  ];
  return `${lines.join("\n")}\n`;
}

/**
 * 校验 manifest 的 runId/mode/scope/results 输入契约并计算统一编号与覆盖。
 * 与 contracts/review-markdown.md 及 FR-032 一致：scope 必须声明全部覆盖面，
 * 结果不得覆盖 scope 之外的文档，同一文档不得被多份结果重复覆盖，同片段内
 * 不得出现重复局部编号。任何冲突都返回 { ok: false, diagnostics }，由调用方
 * 映射退出码 2 且不下发候选产物。
 */
function buildFormalModel(manifest) {
  const diagnostics = [];
  const runId =
    typeof manifest.runId === "string" && manifest.runId.trim() !== ""
      ? manifest.runId.trim()
      : null;
  if (runId === null) {
    return { ok: false, diagnostics: ["清单缺少审阅轮次 runId"] };
  }
  if (!COMPOSE_MODES.includes(manifest.mode)) {
    return {
      ok: false,
      diagnostics: [`无效模式：${String(manifest.mode)}（允许 content / format-only）`],
    };
  }
  const mode = manifest.mode;

  const scope = Array.isArray(manifest.scope) ? manifest.scope : [];
  const scopeDocuments = [];
  for (let index = 0; index < scope.length; index += 1) {
    const entry = scope[index];
    const document = entry && typeof entry.document === "string" ? entry.document.trim() : "";
    if (document === "") {
      return { ok: false, diagnostics: [`scope[${index}] 缺少 document`] };
    }
    const version = entry && typeof entry.version === "string" ? entry.version.trim() : "";
    scopeDocuments.push({ document, version });
  }
  const declaredDocuments = new Set(scopeDocuments.map((entry) => entry.document));

  const results = Array.isArray(manifest.results) ? manifest.results : [];
  const resultByDocument = new Map();
  for (let index = 0; index < results.length; index += 1) {
    const result = results[index];
    if (result === null || typeof result !== "object" || Array.isArray(result)) {
      diagnostics.push(`results[${index}] 必须是对象`);
      continue;
    }
    const document = typeof result.document === "string" ? result.document.trim() : "";
    const segmentId = text(result.segmentId);
    if (document === "") {
      diagnostics.push(`results[${index}] 缺少 document（${segmentId || index}）`);
      continue;
    }
    if (!declaredDocuments.has(document)) {
      diagnostics.push(
        `未声明文档：${document}（结果 ${segmentId || `results[${index}]`} 超出 scope）`
      );
    }
    const previous = resultByDocument.get(document);
    if (previous !== undefined) {
      diagnostics.push(
        `覆盖冲突：文档 ${document} 被 ${previous} 与 ${segmentId || index} 重复覆盖`
      );
    }
    resultByDocument.set(document, segmentId);
    if (result.status !== "reviewed") {
      diagnostics.push(
        `片段 ${segmentId || index}：异常状态 ${String(result.status)}（允许 reviewed）`
      );
    }
    const items = Array.isArray(result.items) ? result.items : [];
    const seenNumbers = new Map();
    const seenItemIds = new Map();
    for (let itemIndex = 0; itemIndex < items.length; itemIndex += 1) {
      const item = items[itemIndex];
      if (item === null || typeof item !== "object") {
        diagnostics.push(`片段 ${segmentId || index}：条目 ${itemIndex} 必须是对象`);
        continue;
      }
      const localNumber = text(item.localNumber);
      if (seenNumbers.has(localNumber)) {
        diagnostics.push(
          `片段 ${segmentId || index}：编号重复 ${localNumber}（条目 ${seenNumbers.get(localNumber)} 与 ${itemIndex}）`
        );
      }
      seenNumbers.set(localNumber, itemIndex);
      const itemId = text(item.itemId);
      if (itemId !== "" && seenItemIds.has(itemId)) {
        diagnostics.push(
          `片段 ${segmentId || index}：条目标识重复 ${itemId}（条目 ${seenItemIds.get(itemId)} 与 ${itemIndex}）`
        );
      }
      if (itemId !== "") {
        seenItemIds.set(itemId, itemIndex);
      }
    }
  }
  if (diagnostics.length > 0) {
    return { ok: false, diagnostics };
  }

  // 按声明文档组织条目；文档内按位置行号、局部编号、原始出现顺序确定排序。
  const itemsByDocument = new Map();
  for (const result of results) {
    for (let itemIndex = 0; itemIndex < (result.items ?? []).length; itemIndex += 1) {
      const bucket = itemsByDocument.get(result.document) ?? [];
      bucket.push({ result, item: result.items[itemIndex], originalIndex: itemIndex });
      itemsByDocument.set(result.document, bucket);
    }
  }
  const coverage = scopeDocuments.map(({ document, version }) => ({
    document,
    version,
    covered: resultByDocument.has(document),
  }));

  const unified = [];
  for (const { document } of scopeDocuments) {
    const bucket = itemsByDocument.get(document) ?? [];
    bucket.sort((left, right) => {
      const lo = locationOrder(left.item);
      const ro = locationOrder(right.item);
      if (lo.locationNumber !== ro.locationNumber) {
        return lo.locationNumber - ro.locationNumber;
      }
      if (lo.localNumber !== ro.localNumber) {
        return lo.localNumber - ro.localNumber;
      }
      return left.originalIndex - right.originalIndex;
    });
    for (const entry of bucket) {
      unified.push(entry);
    }
  }
  const formalEntries = unified.map((entry, index) => ({
    ...entry,
    formalNumber: `C${index + 1}`,
  }));
  return {
    ok: true,
    model: { runId, mode, scopeDocuments, results, coverage, formalEntries },
  };
}

/** 构造失败结果（批次与清单模式共用）。 */
function failResult(code, diagnostics) {
  return {
    code,
    reportPath: null,
    summaryPath: null,
    mappingPath: null,
    commitSha: null,
    diagnostics: [...diagnostics],
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 批次目录模式（T010）：compose --draft <work.md>
// ─────────────────────────────────────────────────────────────────────────────

/** 从「位置」字段文本提取被审文档名与行号范围（`AGENTS.md:84-140` 等）。 */
function parseLocationField(locationText) {
  const joined = String(locationText ?? "")
    .replace(/\r/g, "")
    .trim();
  const match = joined.match(/\[([^\]\s]+)\](?:\([^)]*\))?/);
  if (!match) {
    return null;
  }
  const label = match[1];
  const colon = label.indexOf(":");
  if (colon === -1) {
    return label.trim() === "" ? null : { document: label.trim(), location: "" };
  }
  const document = label.slice(0, colon).trim();
  const location = label.slice(colon + 1).trim();
  return document === "" ? null : { document, location };
}

/** 条目的被审文档：优先 reconcile.json items 的 document，其次位置字段，最后回退上下文。 */
function documentOfItem(item, reconcileByItemId, fallbackDoc) {
  const itemId = fieldValue(item, "审阅条目标识").trim();
  const record = itemId !== "" ? reconcileByItemId.get(itemId) : undefined;
  if (record && typeof record.document === "string" && record.document.trim() !== "") {
    return record.document.trim();
  }
  const parsed = parseLocationField(fieldValue(item, "位置"));
  if (parsed && parsed.document !== "") {
    return parsed.document;
  }
  return fallbackDoc;
}

/**
 * 从工作稿 + reconcile.json 派生结果（单工作稿批次）：按文档分组，
 * 报告只列出「确认缺陷」条目（FR-020 已确认的问题），其余文档仍记为已审
 * （有工作稿条目即视为已开展审阅，与未完成严格区分）。
 */
function deriveResultsFromWork({ workText, contextData, reconcileRecord }) {
  const scanned = scanReviewMarkdown(workText);
  const reconcileByItemId = new Map();
  for (const entry of Array.isArray(reconcileRecord.items) ? reconcileRecord.items : []) {
    if (entry && typeof entry.itemId === "string") {
      reconcileByItemId.set(entry.itemId, entry);
    }
  }
  const fallbackDoc =
    contextData && contextData.target && typeof contextData.target.document === "string"
      ? contextData.target.document.trim()
      : "";
  const segmentId =
    typeof reconcileRecord.runId === "string" && reconcileRecord.runId.trim() !== ""
      ? reconcileRecord.runId.trim()
      : "seg";

  const reviewedDocuments = new Set();
  const confirmedItemsByDocument = new Map();
  for (const item of scanned.items) {
    const document = documentOfItem(item, reconcileByItemId, fallbackDoc);
    if (document === "") {
      continue;
    }
    reviewedDocuments.add(document);
    if ((fieldValue(item, "人工复核") || "").trim() !== CONFIRMED_DEFECT) {
      continue;
    }
    const noteRaw = fieldValue(item, "人工说明").trim();
    const localNumber =
      typeof item.number === "string" && /^C[0-9]+$/i.test(item.number) ? item.number : "";
    const parsed = parseLocationField(fieldValue(item, "位置"));
    const bucket = confirmedItemsByDocument.get(document) ?? [];
    bucket.push({
      itemId: fieldValue(item, "审阅条目标识").trim(),
      localNumber,
      title: stripSeverityTitle(item.ref),
      document,
      location: parsed && parsed.location !== "" ? parsed.location : "",
      basis: fieldValue(item, "判定依据"),
      evidence: fieldValue(item, "判定证据"),
      suggestion: fieldValue(item, "修订建议"),
      modelSource: fieldValue(item, "模型来源").trim(),
      manualReview: (fieldValue(item, "人工复核") || "").trim(),
      manualNote: isUnfilledPlaceholder(noteRaw) ? "" : noteRaw,
    });
    confirmedItemsByDocument.set(document, bucket);
  }

  const results = [];
  for (const document of reviewedDocuments) {
    results.push({
      segmentId,
      document,
      status: "reviewed",
      items: confirmedItemsByDocument.get(document) ?? [],
    });
  }
  return results;
}

/** 推导批次审阅范围：context 显式 scope/reviewScope 优先，其次上下文目标文档，最后工作稿与对账记录文档。 */
function deriveBatchScope({ contextData, reconcileRecord, workText }) {
  const commit = typeof reconcileRecord.commit === "string" ? reconcileRecord.commit.trim() : "";
  const toScope = (documents) =>
    [
      ...new Set(
        documents.map((entry) => String(entry ?? "").trim()).filter((entry) => entry !== "")
      ),
    ].map((document) => ({ document, version: commit }));
  if (Array.isArray(contextData?.scope)) {
    const out = [];
    for (const entry of contextData.scope) {
      if (entry && typeof entry.document === "string" && entry.document.trim() !== "") {
        out.push({
          document: entry.document.trim(),
          version:
            typeof entry.version === "string" && entry.version.trim() !== ""
              ? entry.version.trim()
              : commit,
        });
      }
    }
    if (out.length > 0) {
      return out;
    }
  }
  if (Array.isArray(contextData?.reviewScope)) {
    return toScope(
      contextData.reviewScope.map((entry) =>
        entry && typeof entry === "object" && typeof entry.document === "string"
          ? entry.document
          : String(entry ?? "")
      )
    );
  }
  if (contextData?.target && typeof contextData.target.document === "string") {
    const targetDoc = contextData.target.document.trim();
    if (targetDoc !== "") {
      return [{ document: targetDoc, version: commit }];
    }
  }
  const fromRecords = [];
  for (const entry of Array.isArray(reconcileRecord.items) ? reconcileRecord.items : []) {
    if (entry && typeof entry.document === "string" && entry.document.trim() !== "") {
      fromRecords.push(entry.document.trim());
    }
  }
  if (workText) {
    for (const item of scanReviewMarkdown(workText).items) {
      const parsed = parseLocationField(fieldValue(item, "位置"));
      if (parsed && parsed.document !== "") {
        fromRecords.push(parsed.document);
      }
    }
  }
  return toScope(fromRecords);
}

/**
 * 批次目录模式的 compose 实现：只读 reconcile.json / context.json / work.md，
 * 仅在批次目录写入 report.md 与 review-summary.md（白名单固定产物，绝不写
 * mapping.json、绝不改写 reconcile.json）。
 *
 * @param {string} draft `--draft <work.md>` 参数。
 * @returns {Promise<{code: number, reportPath: (string|null), summaryPath: (string|null),
 *           mappingPath: (string|null), commitSha: (string|null), diagnostics: string[]}>}
 */
async function composeFromBatchDraft(draft) {
  const checked = await resolveBatchDirFromDraft(draft);
  if (!checked.ok) {
    return failResult(1, [`--draft 不符合批次约定：${checked.reason}`]);
  }
  const batchDir = path.resolve(checked.batchDir);

  const workBytes = await readBatchFile({ batchDir, fileName: BATCH_WORK_NAME });
  if (workBytes === null) {
    return failResult(2, [`批次目录缺少 work.md：${batchDir}`]);
  }
  const contextBytes = await readBatchFile({ batchDir, fileName: BATCH_CONTEXT_NAME });
  let contextData = null;
  if (contextBytes !== null) {
    try {
      contextData = JSON.parse(contextBytes.toString("utf8").replace(/^\uFEFF/, ""));
    } catch (failure) {
      return failResult(2, [`context.json 无法解析：${batchDir}（${describe(failure)}）`]);
    }
    if (contextData === null || typeof contextData !== "object" || Array.isArray(contextData)) {
      return failResult(2, [`context.json 结构无效：${batchDir}`]);
    }
  }
  const reconcileBytes = await readBatchFile({ batchDir, fileName: BATCH_RECONCILE_NAME });
  if (reconcileBytes === null) {
    return failResult(1, [
      `批次目录缺少 reconcile.json：${batchDir}。对账未完成时不得生成正式产物，且绝不创建 reconcile.json`,
    ]);
  }
  let reconcileRecord;
  try {
    reconcileRecord = JSON.parse(reconcileBytes.toString("utf8").replace(/^\uFEFF/, ""));
  } catch (failure) {
    return failResult(2, [`reconcile.json 无法解析：${batchDir}（${describe(failure)}）`]);
  }
  if (
    reconcileRecord === null ||
    typeof reconcileRecord !== "object" ||
    Array.isArray(reconcileRecord)
  ) {
    return failResult(2, [`reconcile.json 结构无效：${batchDir}`]);
  }
  const commitSha = typeof reconcileRecord.commit === "string" ? reconcileRecord.commit.trim() : "";
  if (commitSha === "") {
    return failResult(2, [`reconcile.json 缺少 commit SHA：${batchDir}`]);
  }

  const mode = contextData?.mode === "format-only" ? "format-only" : "content";
  const runId =
    (contextData && typeof contextData.runId === "string" && contextData.runId.trim() !== ""
      ? contextData.runId.trim()
      : "") ||
    (typeof reconcileRecord.runId === "string" && reconcileRecord.runId.trim() !== ""
      ? reconcileRecord.runId.trim()
      : "") ||
    "run";

  // 支持多 Agent 分篇结果：context.json 显式声明 results 时按清单契约校验并归并，
  // 否则从同一份工作稿派生（单工作稿/单 Agent 路径）。
  let results;
  if (Array.isArray(contextData?.results)) {
    results = contextData.results;
  } else {
    results = deriveResultsFromWork({
      workText: workBytes.toString("utf8"),
      contextData,
      reconcileRecord,
    });
  }
  const scope = deriveBatchScope({
    contextData,
    reconcileRecord,
    workText: workBytes.toString("utf8"),
  });

  const built = buildFormalModel({
    runId,
    mode,
    scope,
    results,
    formatGateProducts: Array.isArray(contextData?.formatGateProducts)
      ? contextData.formatGateProducts
      : [],
    artifacts: {},
  });
  if (!built.ok) {
    return failResult(
      2,
      built.diagnostics.map((message) => `输入冲突：${message}`)
    );
  }
  const { coverage, formalEntries } = built.model;

  const linkBase =
    contextData && typeof contextData.repoRoot === "string" && contextData.repoRoot.trim() !== ""
      ? contextData.repoRoot.trim()
      : batchDir;

  let reportPath = null;
  let reportDigest = null;
  if (mode === "content") {
    const reportText = renderReport({
      runId,
      coverage,
      formalEntries,
      root: batchDir,
      linkBase,
    });
    const written = await writeBatchFile({
      batchDir,
      fileName: BATCH_REPORT_NAME,
      data: reportText,
    });
    reportPath = written.path;
    reportDigest = written.digest;
  }
  const summaryText = await renderSummary({
    runId,
    mode,
    coverage,
    formalEntries,
    reportPath,
    formatGateProducts:
      contextData && Array.isArray(contextData.formatGateProducts)
        ? contextData.formatGateProducts
        : [],
    root: batchDir,
    binding: { commitSha, reportDigest },
  });
  const summaryWritten = await writeBatchFile({
    batchDir,
    fileName: BATCH_REVIEW_SUMMARY_NAME,
    data: summaryText,
  });

  return {
    code: 0,
    reportPath,
    summaryPath: summaryWritten.path,
    mappingPath: null,
    commitSha,
    diagnostics: [`对账 SHA：${commitSha}`],
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 清单目录模式（T015）：compose({ root, contextFile, manifestFile })
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 清单目录模式的 compose 实现：读取声明范围与一份或多份结果（manifest），
 * 渲染正式产物并写回清单摘要。兼容 tests/test-review-report.mjs 的模块调用。
 */
async function composeFromManifest({ root, contextFile, manifestFile }) {
  const diagnostics = [];
  const fail = (extra) => ({
    code: 2,
    reportPath: null,
    summaryPath: null,
    mappingPath: null,
    diagnostics: [...diagnostics, ...extra],
  });

  if (typeof root !== "string" || root.trim() === "") {
    return fail(["证据根目录 root 必须显式提供且非空"]);
  }
  const evidenceRoot = path.resolve(root.trim());

  let manifestRaw;
  try {
    manifestRaw = await fs.readFile(manifestFile, "utf8");
  } catch (failure) {
    return fail([`无法读取清单 ${manifestFile}：${describe(failure)}`]);
  }
  let manifest;
  try {
    manifest = JSON.parse(manifestRaw.replace(/^\uFEFF/, ""));
  } catch (failure) {
    return fail([`清单 JSON 解析失败 ${manifestFile}：${describe(failure)}`]);
  }

  if (typeof manifest !== "object" || manifest === null || Array.isArray(manifest)) {
    return fail([`清单根对象必须是 JSON 对象（${manifestFile}）`]);
  }

  if (typeof contextFile === "string" && contextFile.trim() !== "") {
    try {
      const contextRaw = await fs.readFile(contextFile, "utf8");
      JSON.parse(contextRaw.replace(/^\uFEFF/, ""));
    } catch (failure) {
      return fail([`无法读取审阅上下文 ${contextFile}：${describe(failure)}`]);
    }
  }

  const built = buildFormalModel(manifest);
  if (!built.ok) {
    return fail(built.diagnostics.map((message) => `${message}（${manifestFile}）`));
  }
  const { runId, mode, coverage, formalEntries } = built.model;

  const outputDir = resolveInsideRoot(evidenceRoot, sanitizeRunToken(runId));
  await fs.mkdir(outputDir, { recursive: true });

  const reportPath = mode === "content" ? path.join(outputDir, REPORT_FILENAME) : null;
  const summaryPath = path.join(outputDir, SUMMARY_FILENAME);
  const mappingPath = path.join(outputDir, MAPPING_FILENAME);

  const artifacts = {};
  if (mode === "content") {
    await atomicWrite(
      reportPath,
      renderReport({ runId, coverage, formalEntries, root: evidenceRoot })
    );
    artifacts.report = { path: reportPath, digest: sha256Hex(await fs.readFile(reportPath)) };
  }
  const summaryText = await renderSummary({
    runId,
    mode,
    coverage,
    formalEntries,
    reportPath,
    formatGateProducts: manifest.formatGateProducts,
    root: evidenceRoot,
  });
  await atomicWrite(summaryPath, summaryText);
  artifacts.summary = { path: summaryPath, digest: sha256Hex(await fs.readFile(summaryPath)) };

  const mapping = formalEntries.map((entry) => ({
    segmentId: text(entry.result.segmentId),
    itemId: text(entry.item.itemId),
    localNumber: text(entry.item.localNumber),
    formalNumber: entry.formalNumber,
    document: text(entry.result.document),
  }));
  await atomicWrite(mappingPath, `${JSON.stringify(mapping, null, 2)}\n`);
  artifacts.mapping = { path: mappingPath, digest: sha256Hex(await fs.readFile(mappingPath)) };

  manifest.artifacts = artifacts;
  await atomicWrite(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);

  return { code: 0, reportPath, summaryPath, mappingPath, diagnostics };
}

/** 把错误对象描述为可读字符串。 */
function describe(failure) {
  return failure instanceof Error ? failure.message : String(failure);
}

/**
 * compose：根据入参分支。
 *   - 提供 draft（compose --draft <work.md>）→ 批次目录模式；
 *   - 否则保留 T015 清单模式（compose({ root, contextFile, manifestFile })）。
 */
export async function compose(input = {}) {
  if (typeof input?.draft === "string" && input.draft.trim() !== "") {
    return await composeFromBatchDraft(input.draft.trim());
  }
  return await composeFromManifest({
    root: input.root,
    contextFile: input.contextFile,
    manifestFile: input.manifestFile,
  });
}
