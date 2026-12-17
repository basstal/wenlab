// src/review/evidence-store.mjs — T003 证据持久存储基元。
//
// 显式持久根目录、路径边界、原始字节与内容摘要保存。版本按输入内容摘要绑定
// （内容寻址：同一输入得到同一版本号，重复提交复用已有版本；不同输入落到
// 不同版本槽，不会相互覆盖）。写入采用同目录临时文件 + 原子重命名，并回读
// 校验实际落盘的字节摘要；已保存版本与输入摘要不一致时报告冲突并保留原版本，
// 并发提交不会覆盖已保存版本。仅使用 Node.js 标准库，不引入新依赖。
//
// 本模块只提供低层持久化基元；批次固定产物白名单、越界拒绝与 original.md 防覆盖
// 保护（T003）在此落地，轮次、工作稿等语义由后续任务在此基础上实现。
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

const RECORD_SCHEMA_VERSION = 1;
const BYTE_EXTENSION = ".bin";
const RECORD_EXTENSION = ".json";

/** 证据存储的结构错误：路径越界、已保存版本冲突或输入无效。 */
export class EvidenceStoreError extends Error {
  constructor(message, options = {}) {
    super(message, { cause: options.cause });
    this.name = "EvidenceStoreError";
    this.code = options.code ?? "EVIDENCE_STORE";
    this.target = options.target;
  }
}

/** 把输入规范化为字节视图；字符串按 UTF-8 编码，不附加或改写任何字节。 */
export function toByteView(input) {
  if (typeof input === "string") {
    return Buffer.from(input, "utf8");
  }
  if (input instanceof Uint8Array) {
    return Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  }
  throw new EvidenceStoreError("输入必须是字符串或字节数据（string | Uint8Array）", {
    code: "EVIDENCE_INVALID_INPUT",
  });
}

/** 归一化路径用于边界比较；Windows 下按不区分大小写比较。 */
function normalizedForCompare(value) {
  const cleaned = path.resolve(value).replace(/[\\/]+$/, "");
  return process.platform === "win32" ? cleaned.toLowerCase() : cleaned;
}

/** 判断 target 是否位于 root 之内（root 本身视为内部）。 */
export function isInsideRoot(root, target) {
  const parent = normalizedForCompare(root);
  const child = normalizedForCompare(target);
  if (child === parent) {
    return true;
  }
  const relative = path.relative(parent, child);
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    return false;
  }
  return true;
}

/**
 * 把相对路径解析到根目录内并校验路径边界。
 * 返回解析后的绝对路径；相对路径越出根目录时抛出 EvidenceStoreError。
 */
export function resolveInsideRoot(root, relative) {
  if (typeof root !== "string" || root.trim() === "") {
    throw new EvidenceStoreError("持久根目录必须显式提供且非空", {
      code: "EVIDENCE_INVALID_ROOT",
    });
  }
  const base = path.resolve(root);
  const target = path.resolve(base, String(relative ?? ""));
  if (!isInsideRoot(base, target)) {
    throw new EvidenceStoreError(`路径越出证据根目录：${relative}（根目录 ${base}）`, {
      code: "EVIDENCE_PATH_OUTSIDE",
      target,
    });
  }
  return target;
}

/** 计算输入字节的 SHA-256 内容摘要，作为按输入绑定的版本号。 */
export function versionOf(input) {
  return createHash("sha256").update(toByteView(input)).digest("hex");
}

/** 确保根目录存在并返回解析后的绝对路径。 */
async function ensureRoot(root) {
  const resolved = resolveInsideRoot(root, "");
  await fs.mkdir(resolved, { recursive: true });
  return resolved;
}

/** 解析区域（可选相对子目录）并确保存在；越界时抛出。 */
async function ensureArea(root, area) {
  const base = await ensureRoot(root);
  const normalizedArea = String(area ?? "")
    .trim()
    .replace(/[\\/]+$/, "");
  if (!normalizedArea || normalizedArea === ".") {
    return base;
  }
  const areaPath = resolveInsideRoot(base, normalizedArea);
  await fs.mkdir(areaPath, { recursive: true });
  return areaPath;
}

/** 生成同目录唯一临时文件名，避免并发写入互相覆盖临时文件。 */
function temporaryNameFor(target) {
  return path.join(
    path.dirname(target),
    `.${path.basename(target)}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`
  );
}

/**
 * 原子写入：先写同目录临时文件，再重命名到目标路径。
 * 失败时尽力清除临时文件；目标路径只出现完整内容。
 */
async function atomicWrite(target, data) {
  const temporary = temporaryNameFor(target);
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

/** 读取已保存字节并回校摘要；不存在返回 null，摘要不符抛出冲突。 */
async function readVerifiedBytes(bytePath, digest) {
  let data;
  try {
    data = await fs.readFile(bytePath);
  } catch (failure) {
    if (failure && failure.code === "ENOENT") {
      return null;
    }
    throw failure;
  }
  const actual = versionOf(data);
  if (actual !== digest) {
    throw new EvidenceStoreError(
      `已保存版本摘要不符：预期 ${digest}，实际 ${actual}；保留已保存版本`,
      { code: "EVIDENCE_VERSION_CONFLICT", target: bytePath }
    );
  }
  return data;
}

/** 读取版本记录；不存在或解析失败返回 null。 */
async function readRecord(recordPath) {
  try {
    const text = await fs.readFile(recordPath, "utf8");
    return JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
}

/**
 * 保存一条原始字节版本：按输入内容摘要绑定版本，原子写入并回读校验。
 * 同一输入复用已有版本；字节已保存但记录缺失或损坏时只补写记录，
 * 不触碰已保存的字节版本。已保存字节与本次输入摘要冲突时抛出
 * EVIDENCE_VERSION_CONFLICT 且保留原版本。
 */
export async function saveBytes({ root, bytes, area = "" }) {
  const areaPath = await ensureArea(root, area);
  const data = toByteView(bytes);
  const digest = versionOf(data);
  const bytePath = path.join(areaPath, `${digest}${BYTE_EXTENSION}`);
  const recordPath = path.join(areaPath, `${digest}${RECORD_EXTENSION}`);

  const existing = await readVerifiedBytes(bytePath, digest);
  const reused = existing !== null;
  if (existing === null) {
    await atomicWrite(bytePath, data);
    // 回读校验实际落盘的字节，确认与输入摘要一致后才视为保存成功。
    const written = await readVerifiedBytes(bytePath, digest);
    if (written === null) {
      throw new EvidenceStoreError(`写入后无法读取已保存版本：${bytePath}`, {
        code: "EVIDENCE_VERSION_CONFLICT",
        target: bytePath,
      });
    }
  }

  let record = await readRecord(recordPath);
  if (!record || record.digest !== digest || record.size !== data.length) {
    record = {
      schemaVersion: RECORD_SCHEMA_VERSION,
      digest,
      size: data.length,
      savedAt: new Date().toISOString(),
    };
    await atomicWrite(recordPath, Buffer.from(`${JSON.stringify(record, null, 2)}\n`, "utf8"));
  }
  return {
    digest,
    size: data.length,
    path: bytePath,
    recordPath,
    reused,
    savedAt: record.savedAt,
  };
}

/** 读取已保存的原始字节；不存在返回 null，摘要不符抛出冲突。 */
export async function readBytes({ root, digest, area = "" }) {
  const areaPath = await ensureArea(root, area);
  const bytePath = path.join(areaPath, `${digest}${BYTE_EXTENSION}`);
  return await readVerifiedBytes(bytePath, digest);
}

/** 判断某个输入版本是否已保存且摘要一致。 */
export async function hasVersion({ root, digest, area = "" }) {
  const areaPath = await ensureArea(root, area);
  const bytePath = path.join(areaPath, `${digest}${BYTE_EXTENSION}`);
  const data = await readVerifiedBytes(bytePath, digest);
  return data !== null;
}

/** 读取版本记录；不存在时返回 null。 */
export async function getRecord({ root, digest, area = "" }) {
  const areaPath = await ensureArea(root, area);
  const recordPath = path.join(areaPath, `${digest}${RECORD_EXTENSION}`);
  return await readRecord(recordPath);
}

/**
 * 创建绑定显式持久根目录的证据存储。
 * 根目录为必填且非空，按需创建；返回的存储对象各项操作都限制在该根目录内。
 */
export async function createEvidenceStore(root) {
  const resolved = await ensureRoot(root);
  return {
    root: resolved,
    saveBytes: (options) => saveBytes({ root: resolved, ...options }),
    readBytes: (options) => readBytes({ root: resolved, ...options }),
    hasVersion: (options) => hasVersion({ root: resolved, ...options }),
    getRecord: (options) => getRecord({ root: resolved, ...options }),
    resolve: (relative) => resolveInsideRoot(resolved, relative),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 批次目录原语（T003）
// ─────────────────────────────────────────────────────────────────────────────
//
// 一个批次目录对应一次审阅交接（specs/003-retain-case-evidence/data-model.md）。
// 固定产物白名单在前，所有路径解析都强制落在批次目录根下：固定文件名必须是
// 白名单成员，cases/ 产物必须严格位于 <batchDir>/cases/ 之内，任何目录穿越、
// 子路径逃逸、绝对路径逃逸或非白名单文件名都会抛出携带明确错误码的
// EvidenceStoreError。写入前还会通过 realpath 检查已存在祖先目录没有经符号
// 链接逃出批次目录。所有写入采用同目录临时文件 + 原子重命名，并在落盘后回读
// 校验字节一致。

/** 批次目录根下的固定文件白名单（确定性命令共用的固定产物名）。 */
export const BATCH_FILES = Object.freeze([
  "original.md",
  "work.md",
  "context.json",
  "trace.md",
  "reconcile.json",
  "report.md",
  "review-summary.md",
]);

/** 批次内案例目录名；案例文件必须严格位于 <batchDir>/cases/ 之下。 */
export const BATCH_CASES_DIR = "cases";

/** 批次目录的完整固定产物清单：七个固定文件与 cases/ 目录。 */
export const BATCH_ARTIFACTS = Object.freeze([...BATCH_FILES, BATCH_CASES_DIR]);

/** 各固定文件的单一名称常量（后续任务可直接引用，避免手写字符串漂移）。 */
export const BATCH_ORIGINAL_NAME = "original.md";
export const BATCH_WORK_NAME = "work.md";
export const BATCH_CONTEXT_NAME = "context.json";
export const BATCH_TRACE_NAME = "trace.md";
export const BATCH_RECONCILE_NAME = "reconcile.json";
export const BATCH_REPORT_NAME = "report.md";
export const BATCH_REVIEW_SUMMARY_NAME = "review-summary.md";

const BATCH_FILES_SET = new Set(BATCH_FILES);
const BATCH_ARTIFACTS_SET = new Set(BATCH_ARTIFACTS);

/**
 * 校验并规范化批次目录：必须是显式提供的非空路径，解析为绝对路径后返回。
 * 空值或非字符串视为调用方错误，抛出 EVIDENCE_INVALID_BATCH。
 */
export function normalizeBatchDir(batchDir) {
  if (typeof batchDir !== "string" || batchDir.trim() === "") {
    throw new EvidenceStoreError("批次目录必须显式提供且非空", {
      code: "EVIDENCE_INVALID_BATCH",
    });
  }
  return path.resolve(batchDir);
}

/** 判断名称是否为批次固定产物白名单成员（七个固定文件或 cases/ 目录）。 */
export function isBatchArtifactName(name) {
  return typeof name === "string" && BATCH_ARTIFACTS_SET.has(name);
}

/** 判断名称是否为批次根下的固定文件（不含 cases/ 目录）。 */
export function isBatchFileName(name) {
  return typeof name === "string" && BATCH_FILES_SET.has(name);
}

/** 判断目标路径是否位于批次目录之内（不抛错，批次目录本身视为内部）。 */
export function isInsideBatch(batchDir, targetPath) {
  return isInsideRoot(normalizeBatchDir(batchDir), String(targetPath ?? ""));
}

/**
 * 断言目标路径严格位于批次目录之内（批次目录本身视为内部）。
 * 越界时抛出 EVIDENCE_PATH_OUTSIDE，返回规范化后的目标绝对路径。
 */
export function assertInsideBatch(batchDir, targetPath) {
  const base = normalizeBatchDir(batchDir);
  const target = path.resolve(String(targetPath ?? ""));
  if (!isInsideRoot(base, target)) {
    throw new EvidenceStoreError(`目标路径越出批次目录：${targetPath}（批次目录 ${base}）`, {
      code: "EVIDENCE_PATH_OUTSIDE",
      target,
    });
  }
  return target;
}

/**
 * 解析批次固定产物路径：名称必须是固定产物白名单成员（七个固定文件或 cases/），
 * 解析结果必须严格位于批次目录根下（防御目录穿越与绝对路径逃逸）。
 * cases/ 目录名按其目录路径解析，案例文件请使用 resolveBatchCasePath。
 */
export function resolveBatchPath(batchDir, name) {
  const base = normalizeBatchDir(batchDir);
  if (!isBatchArtifactName(name)) {
    throw new EvidenceStoreError(`未知批次产物名：${name}（允许 ${BATCH_ARTIFACTS.join("、")}）`, {
      code: "EVIDENCE_INVALID_ARTIFACT",
      target: name,
    });
  }
  return assertInsideBatch(base, path.resolve(base, name));
}

/**
 * 解析批次案例文件路径：必须严格位于 <batchDir>/cases/ 之下。
 * 空名称、目录穿越（../）、子路径逃逸或绝对路径逃逸都会被拒绝。
 */
export function resolveBatchCasePath(batchDir, caseName) {
  const base = normalizeBatchDir(batchDir);
  const relative = String(caseName ?? "").trim();
  if (relative === "" || relative === ".") {
    throw new EvidenceStoreError("案例文件名必须提供且非空", {
      code: "EVIDENCE_INVALID_ARTIFACT",
    });
  }
  const casesDir = path.resolve(base, BATCH_CASES_DIR);
  const target = path.resolve(casesDir, relative);
  if (!isInsideRoot(casesDir, target)) {
    throw new EvidenceStoreError(
      `案例路径越出批次案例目录：${caseName}（应位于 ${BATCH_CASES_DIR}/ 之内）`,
      { code: "EVIDENCE_PATH_OUTSIDE", target }
    );
  }
  return target;
}

/** 读取目录真实路径；目录不存在或无法解析时返回输入路径本身。 */
async function realBatchRoot(batchDir) {
  try {
    return await fs.realpath(batchDir);
  } catch {
    return batchDir;
  }
}

/**
 * 校验目标路径的所有已存在层（含目标自身）没有经符号链接或目录联接逃出批次
 * 目录之外。批次目录本身不存在时跳过；只检查批次目录之内层级，不会向上误报。
 * 越界时抛出 EVIDENCE_PATH_OUTSIDE。
 */
export async function assertBatchRealpathInside(batchDir, targetPath) {
  const base = normalizeBatchDir(batchDir);
  const target = assertInsideBatch(base, targetPath);
  const rootReal = await realBatchRoot(base);
  let current = target;
  while (isInsideRoot(base, current)) {
    let resolved;
    try {
      resolved = await fs.realpath(current);
    } catch (failure) {
      if (failure && (failure.code === "ENOENT" || failure.code === "ENOTDIR")) {
        const parent = path.dirname(current);
        if (parent === current) {
          break;
        }
        current = parent;
        continue;
      }
      throw failure;
    }
    if (!isInsideRoot(rootReal, resolved)) {
      throw new EvidenceStoreError(
        `路径 ${current} 经符号链接解析到批次目录之外：${resolved}（批次目录 ${base}）`,
        { code: "EVIDENCE_PATH_OUTSIDE", target: current }
      );
    }
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
  return target;
}

/** 原子写入并在落盘后回读校验：实际字节摘要必须与输入一致。 */
async function atomicWriteVerified(target, bytes) {
  const digest = versionOf(bytes);
  await atomicWrite(target, bytes);
  const written = await fs.readFile(target);
  if (versionOf(written) !== digest) {
    throw new EvidenceStoreError(`写入后回读字节与输入不一致：${target}`, {
      code: "EVIDENCE_VERSION_CONFLICT",
      target,
    });
  }
  return { digest, size: bytes.length };
}

/** 读取文件字节；文件不存在返回 null。 */
async function readOptional(target) {
  try {
    return await fs.readFile(target);
  } catch (failure) {
    if (failure && failure.code === "ENOENT") {
      return null;
    }
    throw failure;
  }
}

/**
 * 把固定批次产物原子写入批次目录：写入前强制校验文件名白名单与符号链接边界，
 * 落盘后回读校验字节一致，目标路径永远只出现完整内容。
 *
 * 写入 original.md 时启用防覆盖保护：相同字节直接复用；已存在不同字节时拒绝
 * 覆盖（EVIDENCE_ORIGINAL_CONFLICT）并保持已保存字节不变。
 *
 * @param {object} options
 * @param {string} options.batchDir 批次目录（不存在则按需创建）。
 * @param {string} options.fileName 固定产物文件名（BATCH_FILES 之一，不含 cases/）。
 * @param {string|Uint8Array} options.data 写入内容（UTF-8 字符串或字节数据）。
 * @returns {Promise<object>} { path, fileName, size, digest, reused }
 *           reused=true 表示本次写入复用了已存在的相同字节（original.md）。
 */
export async function writeBatchFile({ batchDir, fileName, data } = {}) {
  const base = normalizeBatchDir(batchDir);
  if (!isBatchFileName(fileName)) {
    throw new EvidenceStoreError(
      `未知批次固定产物：${fileName}（允许 ${BATCH_FILES.join("、")}）`,
      { code: "EVIDENCE_INVALID_ARTIFACT", target: fileName }
    );
  }
  const target = resolveBatchPath(base, fileName);
  await assertBatchRealpathInside(base, target);
  await fs.mkdir(base, { recursive: true });
  const bytes = toByteView(data);
  if (fileName === BATCH_ORIGINAL_NAME) {
    const existing = await readOptional(target);
    if (existing !== null) {
      const existingDigest = versionOf(existing);
      if (existingDigest === versionOf(bytes)) {
        return {
          path: target,
          fileName,
          size: bytes.length,
          digest: existingDigest,
          reused: true,
        };
      }
      throw new EvidenceStoreError(
        `批次原始稿已存在且内容不同，拒绝覆盖已保存版本（已保存 ${existingDigest}，本次 ${versionOf(bytes)}）`,
        { code: "EVIDENCE_ORIGINAL_CONFLICT", target }
      );
    }
  }
  const written = await atomicWriteVerified(target, bytes);
  return { path: target, fileName, size: written.size, digest: written.digest, reused: false };
}

/** 读取批次固定产物字节；文件不存在返回 null。 */
export async function readBatchFile({ batchDir, fileName } = {}) {
  const base = normalizeBatchDir(batchDir);
  if (!isBatchFileName(fileName)) {
    throw new EvidenceStoreError(
      `未知批次固定产物：${fileName}（允许 ${BATCH_FILES.join("、")}）`,
      { code: "EVIDENCE_INVALID_ARTIFACT", target: fileName }
    );
  }
  const target = resolveBatchPath(base, fileName);
  return await readOptional(target);
}

/**
 * 把案例文件原子写入 <batchDir>/cases/：写入前强制校验案例路径边界与符号链接
 * 边界，落盘后回读校验字节一致。子目录按需创建。
 *
 * @returns {Promise<object>} { path, caseName, size, digest }。
 */
export async function writeBatchCaseFile({ batchDir, caseName, data } = {}) {
  const base = normalizeBatchDir(batchDir);
  const target = resolveBatchCasePath(base, caseName);
  await assertBatchRealpathInside(base, target);
  await fs.mkdir(path.dirname(target), { recursive: true });
  const written = await atomicWriteVerified(target, toByteView(data));
  return { path: target, caseName, size: written.size, digest: written.digest };
}

/** 读取批次案例文件字节；文件不存在返回 null。 */
export async function readBatchCaseFile({ batchDir, caseName } = {}) {
  const base = normalizeBatchDir(batchDir);
  const target = resolveBatchCasePath(base, caseName);
  return await readOptional(target);
}

/** 确保批次目录存在并返回其绝对路径。 */
export async function ensureBatchDir(batchDir) {
  const base = normalizeBatchDir(batchDir);
  await fs.mkdir(base, { recursive: true });
  return base;
}

/** 确保批次案例目录 <batchDir>/cases/ 存在并返回其绝对路径。 */
export async function ensureBatchCaseDir(batchDir) {
  const base = normalizeBatchDir(batchDir);
  const casesDir = path.join(base, BATCH_CASES_DIR);
  await fs.mkdir(casesDir, { recursive: true });
  return casesDir;
}

/**
 * 创建绑定批次目录的批次存储：批次根在创建时冻结，所有读写仍逐次强制执行
 * 文件名白名单、路径边界与符号链接边界校验，任何写到批次目录之外的请求
 * 都会抛出 EvidenceStoreError，不会留下任何位于批次目录之外的文件。
 */
export async function createBatchStore(batchDir) {
  const resolved = await ensureBatchDir(batchDir);
  return {
    root: resolved,
    casesDir: path.join(resolved, BATCH_CASES_DIR),
    isInsideBatch: (target) => isInsideBatch(resolved, target),
    isBatchArtifactName,
    isBatchFileName,
    resolveBatchPath: (name) => resolveBatchPath(resolved, name),
    resolveBatchCasePath: (caseName) => resolveBatchCasePath(resolved, caseName),
    assertInsideBatch: (target) => assertInsideBatch(resolved, target),
    assertBatchRealpathInside: (target) => assertBatchRealpathInside(resolved, target),
    writeFile: (options) => writeBatchFile({ batchDir: resolved, ...options }),
    readFile: (options) => readBatchFile({ batchDir: resolved, ...options }),
    writeCaseFile: (options) => writeBatchCaseFile({ batchDir: resolved, ...options }),
    readCaseFile: (options) => readBatchCaseFile({ batchDir: resolved, ...options }),
    ensureCaseDir: () => ensureBatchCaseDir(resolved),
  };
}
