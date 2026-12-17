// src/review/evidence-compose.mjs — T015（规范迭代案例与证据留存）compose：归并已对账结果并渲染正式产物。
//
// 本模块实现 compose 命令的核心：接收一份或多份已对账审阅结果（manifest），统一
// 审阅范围、覆盖状态、排序与编号，归档来源映射，渲染一篇独立内容质量报告与一篇
// 审阅综述。契约依据（specs/003-retain-case-evidence/）：
//   - contracts/review-markdown.md「正式产物与链接」「占位与校验规则」；
//   - contracts/review-evidence-cli.md「compose」行：读取声明范围、已对账结果与
//     本轮门禁产物，校验输入、归并排序和编号，生成候选正式 Markdown 与内部来源映射；
//   - spec.md FR-020 / FR-032 / FR-033 与 SC-013 / SC-014；
//   - data-model.md「正式审阅产物组」：内容质量报告、综述及其引用的同轮正式审计
//     文档按 runId 留存，分篇来源映射仅留内部证据。
//
// 行为口径：
//   - 仅格式质量（mode=format-only）：只生成审阅综述并引用本轮格式门禁产物，
//     不生成内容质量报告（reportPath 为 null，不写 report.md）；
//   - 内容质量（mode=content）：生成 report.md / review-summary.md / mapping.json；
//   - 应审而未收到结果的文档在报告与综述中标为「未完成」；已审且零确认问题的
//     文档标为「已审」且结论通过，二者严格区分；
//   - 输入冲突（清单不可解析、无效模式、同片段重复编号、同一文档被多份结果覆盖、
//     结果覆盖 scope 之外的文档、状态或结构错误）返回 code 2 且不下发候选产物；
//   - 正式产物按文档顺序与问题位置统一排序并连续编号 C1…Cn，省略编排说明与
//     父子 Agent 报告链接，保留业务引用；原文占位 /*…*/ 已在对账时替换，定稿
//     不再残留必填人工占位；
//   - 每次落盘把实际文件路径与 SHA-256 摘要写回清单 artifacts，供后置校验
//     validate-report（T016）绑定文件版本（校验后改写由此可检出）。
//
// 仅使用 Node.js 标准库，不引入新依赖；路径边界与摘要口径复用 evidence-store。

import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

import { resolveInsideRoot } from "./evidence-store.mjs";

/** compose 支持的模式：内容质量或仅格式质量。 */
export const COMPOSE_MODES = Object.freeze(["content", "format-only"]);

/** 正式产物文件名（<root>/<runId>/ 下）。 */
const REPORT_FILENAME = "report.md";
const SUMMARY_FILENAME = "review-summary.md";
const MAPPING_FILENAME = "mapping.json";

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
function itemBlock(entry, root) {
  const document = text(entry.item.document);
  const location = text(entry.item.location);
  const absolute = path.resolve(root, document);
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
 */
function renderReport({ runId, coverage, formalEntries, root }) {
  const gapDocuments = coverage
    .filter((entry) => !entry.covered)
    .map((entry) => entry.document);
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
    ...coverage.map((entry) => `- ${entry.document} ${entry.version}：${entry.covered ? "已审" : "未完成"}`),
    "",
    "## 问题",
    ...formalEntries.map((entry) => itemBlock(entry, root)),
    "## 结论",
    `- ${conclusion}`,
    "",
  ];
  return `${lines.join("\n")}\n`;
}

/**
 * 渲染审阅综述正文。只引用同轮正式内容质量报告及确实生成（存在）的格式门禁产物；
 * 引用目标缺失时只记录状态、不生成无效链接。仅格式质量时结论说明未开展内容审阅。
 */
async function renderSummary({ runId, mode, coverage, formalEntries, reportPath, formatGateProducts, root }) {
  const gapDocuments = coverage
    .filter((entry) => !entry.covered)
    .map((entry) => entry.document);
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

  const lines = [
    "# 审阅综述",
    "",
    `审阅轮次：${runId}`,
    "",
    "## 审阅范围与执行状态",
    ...coverage.map((entry) => `- ${entry.document} ${entry.version}：${entry.covered ? "已审" : "未完成"}`),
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
 * compose：归并一份或多份已对账审阅结果并渲染正式产物。
 *
 * @param {object} input
 * @param {string} input.root       证据根目录（正式产物写入 <root>/<runId>/）。
 * @param {string} input.contextFile 审阅上下文 JSON 路径（配置错误时返回 code 2）。
 * @param {string} input.manifestFile 清单 JSON 路径（声明范围、结果、门禁产物）。
 * @returns {Promise<{code: number, reportPath: (string|null), summaryPath: string,
 *           mappingPath: string, diagnostics: string[]}>}
 *   code 0 表示已完成生成，候选产物已落盘；code 2 表示输入冲突或配置错误（不下发候选产物）。
 */
export async function compose({ root, contextFile, manifestFile } = {}) {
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
    return fail([`无法读取清单 ${manifestFile}：${failure && failure.message ? failure.message : failure}`]);
  }
  let manifest;
  try {
    manifest = JSON.parse(manifestRaw.replace(/^\uFEFF/, ""));
  } catch (failure) {
    return fail([`清单 JSON 解析失败 ${manifestFile}：${failure && failure.message ? failure.message : failure}`]);
  }

  if (typeof manifest !== "object" || manifest === null || Array.isArray(manifest)) {
    return fail([`清单根对象必须是 JSON 对象（${manifestFile}）`]);
  }

  if (typeof contextFile === "string" && contextFile.trim() !== "") {
    try {
      const contextRaw = await fs.readFile(contextFile, "utf8");
      JSON.parse(contextRaw.replace(/^\uFEFF/, ""));
    } catch (failure) {
      return fail([`无法读取审阅上下文 ${contextFile}：${failure && failure.message ? failure.message : failure}`]);
    }
  }

  const runId =
    typeof manifest.runId === "string" && manifest.runId.trim() !== "" ? manifest.runId.trim() : null;
  if (runId === null) {
    return fail([`清单缺少审阅轮次 runId（${manifestFile}）`]);
  }
  if (!COMPOSE_MODES.includes(manifest.mode)) {
    return fail([`无效模式：${String(manifest.mode)}（允许 content / format-only）`]);
  }
  const mode = manifest.mode;

  const scope = Array.isArray(manifest.scope) ? manifest.scope : [];
  const scopeDocuments = [];
  for (let index = 0; index < scope.length; index += 1) {
    const entry = scope[index];
    const document =
      entry && typeof entry.document === "string" ? entry.document.trim() : "";
    if (document === "") {
      return fail([`scope[${index}] 缺少 document（${manifestFile}）`]);
    }
    const version =
      entry && typeof entry.version === "string" ? entry.version.trim() : "";
    scopeDocuments.push({ document, version });
  }
  const declaredDocuments = new Set(scopeDocuments.map((entry) => entry.document));

  const results = Array.isArray(manifest.results) ? manifest.results : [];
  const resultByDocument = new Map();
  for (let index = 0; index < results.length; index += 1) {
    const result = results[index];
    if (result === null || typeof result !== "object" || Array.isArray(result)) {
      return fail([`results[${index}] 必须是对象（${manifestFile}）`]);
    }
    const document = typeof result.document === "string" ? result.document.trim() : "";
    const segmentId = text(result.segmentId);
    if (document === "") {
      return fail([`results[${index}] 缺少 document（${segmentId || index}）`]);
    }
    if (!declaredDocuments.has(document)) {
      return fail([`未声明文档：${document}（结果 ${segmentId || `results[${index}]`} 超出 scope）`]);
    }
    const previous = resultByDocument.get(document);
    if (previous !== undefined) {
      return fail([`覆盖冲突：文档 ${document} 被 ${previous} 与 ${segmentId || index} 重复覆盖`]);
    }
    resultByDocument.set(document, segmentId);
    if (result.status !== "reviewed") {
      return fail([`片段 ${segmentId || index}：异常状态 ${String(result.status)}（允许 reviewed）`]);
    }
    const items = Array.isArray(result.items) ? result.items : [];
    const seenNumbers = new Map();
    const seenItemIds = new Map();
    for (let itemIndex = 0; itemIndex < items.length; itemIndex += 1) {
      const item = items[itemIndex];
      if (item === null || typeof item !== "object") {
        return fail([`片段 ${segmentId || index}：条目 ${itemIndex} 必须是对象`]);
      }
      const localNumber = text(item.localNumber);
      if (seenNumbers.has(localNumber)) {
        return fail([
          `片段 ${segmentId || index}：编号重复 ${localNumber}（条目 ${seenNumbers.get(localNumber)} 与 ${itemIndex}）`,
        ]);
      }
      seenNumbers.set(localNumber, itemIndex);
      const itemId = text(item.itemId);
      if (itemId !== "" && seenItemIds.has(itemId)) {
        return fail([
          `片段 ${segmentId || index}：条目标识重复 ${itemId}（条目 ${seenItemIds.get(itemId)} 与 ${itemIndex}）`,
        ]);
      }
      if (itemId !== "") {
        seenItemIds.set(itemId, itemIndex);
      }
    }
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

  const outputDir = resolveInsideRoot(evidenceRoot, sanitizeRunToken(runId));
  await fs.mkdir(outputDir, { recursive: true });

  const reportPath = mode === "content" ? path.join(outputDir, REPORT_FILENAME) : null;
  const summaryPath = path.join(outputDir, SUMMARY_FILENAME);
  const mappingPath = path.join(outputDir, MAPPING_FILENAME);

  const artifacts = {};
  if (mode === "content") {
    await atomicWrite(reportPath, renderReport({ runId, coverage, formalEntries, root: evidenceRoot }));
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
