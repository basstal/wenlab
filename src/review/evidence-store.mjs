import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

const RECORD_SCHEMA_VERSION = 1;
const BYTE_EXTENSION = ".bin";
const RECORD_EXTENSION = ".json";

export class EvidenceStoreError extends Error {
  constructor(message, options = {}) {
    super(message, { cause: options.cause });
    this.name = "EvidenceStoreError";
    this.code = options.code ?? "EVIDENCE_STORE";
    this.target = options.target;
  }
}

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

function normalizedForCompare(value) {
  const cleaned = path.resolve(value).replace(/[\\/]+$/, "");
  return process.platform === "win32" ? cleaned.toLowerCase() : cleaned;
}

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

export function versionOf(input) {
  return createHash("sha256").update(toByteView(input)).digest("hex");
}

async function ensureRoot(root) {
  const resolved = resolveInsideRoot(root, "");
  await fs.mkdir(resolved, { recursive: true });
  return resolved;
}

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

function temporaryNameFor(target) {
  return path.join(
    path.dirname(target),
    `.${path.basename(target)}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`
  );
}

async function atomicWrite(target, data, exclusive = false) {
  const temporary = temporaryNameFor(target);
  try {
    await fs.writeFile(temporary, data);
    if (exclusive) {
      await fs.link(temporary, target);
      await fs.unlink(temporary);
    } else {
      await fs.rename(temporary, target);
    }
  } catch (failure) {
    try {
      await fs.unlink(temporary);
    } catch {}
    throw failure;
  }
}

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

async function readRecord(recordPath) {
  try {
    const text = await fs.readFile(recordPath, "utf8");
    return JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
}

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

export async function readBytes({ root, digest, area = "" }) {
  const areaPath = await ensureArea(root, area);
  const bytePath = path.join(areaPath, `${digest}${BYTE_EXTENSION}`);
  return await readVerifiedBytes(bytePath, digest);
}

export async function hasVersion({ root, digest, area = "" }) {
  const areaPath = await ensureArea(root, area);
  const bytePath = path.join(areaPath, `${digest}${BYTE_EXTENSION}`);
  const data = await readVerifiedBytes(bytePath, digest);
  return data !== null;
}

export async function getRecord({ root, digest, area = "" }) {
  const areaPath = await ensureArea(root, area);
  const recordPath = path.join(areaPath, `${digest}${RECORD_EXTENSION}`);
  return await readRecord(recordPath);
}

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

export const OUTPUT_BATCH_DIR = "batch";

export const OUTPUT_AUDIT_INPUT_NAME = "audit-input.md";

export const OUTPUT_ORIGINAL_NAME = "batch/original.md";
export const OUTPUT_WORK_NAME = "batch/work.md";
export const OUTPUT_CONTEXT_NAME = "batch/context.json";
export const OUTPUT_RECONCILE_NAME = "batch/reconcile.json";
export const OUTPUT_REVISION_BASELINE_NAME = "batch/revision-baseline.diff";
export const OUTPUT_MANUAL_EDITS_NAME = "batch/manual-edits.diff";
export const OUTPUT_REVISION_PREEXISTING_NAME = "batch/revision-preexisting.json";
export const OUTPUT_REVISION_FILES_NAME = "batch/revision-files.json";

const IMMUTABLE_REVISION_FILES = new Set([
  OUTPUT_REVISION_BASELINE_NAME,
  OUTPUT_MANUAL_EDITS_NAME,
  OUTPUT_REVISION_PREEXISTING_NAME,
  OUTPUT_REVISION_FILES_NAME,
]);

export const OUTPUT_FILES = Object.freeze([
  OUTPUT_AUDIT_INPUT_NAME,
  OUTPUT_ORIGINAL_NAME,
  OUTPUT_WORK_NAME,
  OUTPUT_CONTEXT_NAME,
  OUTPUT_RECONCILE_NAME,
  ...IMMUTABLE_REVISION_FILES,
]);

export const OUTPUT_ARTIFACTS = Object.freeze([...OUTPUT_FILES]);

const OUTPUT_FILES_SET = new Set(OUTPUT_FILES);
const OUTPUT_ARTIFACTS_SET = new Set(OUTPUT_ARTIFACTS);

export function normalizeOutputDir(outputDir) {
  if (typeof outputDir !== "string" || outputDir.trim() === "") {
    throw new EvidenceStoreError("输出目录必须显式提供且非空", {
      code: "EVIDENCE_INVALID_OUTPUT",
    });
  }
  return path.resolve(outputDir);
}

export function isOutputArtifactName(name) {
  return typeof name === "string" && OUTPUT_ARTIFACTS_SET.has(name);
}

export function isOutputFileName(name) {
  return typeof name === "string" && OUTPUT_FILES_SET.has(name);
}

export function isInsideOutput(outputDir, targetPath) {
  return isInsideRoot(normalizeOutputDir(outputDir), String(targetPath ?? ""));
}

export function assertInsideOutput(outputDir, targetPath) {
  const base = normalizeOutputDir(outputDir);
  const target = path.resolve(String(targetPath ?? ""));
  if (!isInsideRoot(base, target)) {
    throw new EvidenceStoreError(`目标路径越出输出目录：${targetPath}（输出目录 ${base}）`, {
      code: "EVIDENCE_PATH_OUTSIDE",
      target,
    });
  }
  return target;
}

export function resolveOutputPath(outputDir, name) {
  const base = normalizeOutputDir(outputDir);
  if (!isOutputArtifactName(name)) {
    throw new EvidenceStoreError(`未知输出产物名：${name}（允许 ${OUTPUT_ARTIFACTS.join("、")}）`, {
      code: "EVIDENCE_INVALID_ARTIFACT",
      target: name,
    });
  }
  return assertInsideOutput(base, path.resolve(base, name));
}

async function realOutputRoot(outputDir) {
  try {
    return await fs.realpath(outputDir);
  } catch {
    return outputDir;
  }
}

export async function assertOutputRealpathInside(outputDir, targetPath) {
  const base = normalizeOutputDir(outputDir);
  const target = assertInsideOutput(base, targetPath);
  const rootReal = await realOutputRoot(base);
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
        `路径 ${current} 经符号链接解析到输出目录之外：${resolved}（输出目录 ${base}）`,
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

async function atomicWriteVerified(target, bytes, exclusive = false) {
  const digest = versionOf(bytes);
  await atomicWrite(target, bytes, exclusive);
  const written = await fs.readFile(target);
  if (versionOf(written) !== digest) {
    throw new EvidenceStoreError(`写入后回读字节与输入不一致：${target}`, {
      code: "EVIDENCE_VERSION_CONFLICT",
      target,
    });
  }
  return { digest, size: bytes.length };
}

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

export async function writeOutputFile({ outputDir, name, data } = {}) {
  const base = normalizeOutputDir(outputDir);
  if (!isOutputFileName(name)) {
    throw new EvidenceStoreError(
      `未知输出目录固定产物：${name}（允许 ${OUTPUT_FILES.join("、")}）`,
      { code: "EVIDENCE_INVALID_ARTIFACT", target: name }
    );
  }
  const target = resolveOutputPath(base, name);
  await assertOutputRealpathInside(base, target);
  await fs.mkdir(path.dirname(target), { recursive: true });
  const bytes = toByteView(data);
  if (name === OUTPUT_ORIGINAL_NAME || IMMUTABLE_REVISION_FILES.has(name)) {
    let existing = await readOptional(target);
    if (existing === null && IMMUTABLE_REVISION_FILES.has(name)) {
      try {
        const written = await atomicWriteVerified(target, bytes, true);
        return { path: target, name, size: written.size, digest: written.digest, reused: false };
      } catch (failure) {
        if (failure.code !== "EEXIST") {
          throw failure;
        }
        existing = await fs.readFile(target);
      }
    }
    if (existing !== null) {
      const existingDigest = versionOf(existing);
      if (existingDigest === versionOf(bytes)) {
        return {
          path: target,
          name,
          size: bytes.length,
          digest: existingDigest,
          reused: true,
        };
      }
      throw new EvidenceStoreError(
        `批次产物 ${name} 已保存不同内容，拒绝覆盖（已保存 ${existingDigest}，本次 ${versionOf(bytes)}）`,
        {
          code:
            name === OUTPUT_ORIGINAL_NAME
              ? "EVIDENCE_ORIGINAL_CONFLICT"
              : "EVIDENCE_REVISION_CONFLICT",
          target,
        }
      );
    }
  }
  const written = await atomicWriteVerified(target, bytes);
  return { path: target, name, size: written.size, digest: written.digest, reused: false };
}

export async function readOutputFile({ outputDir, name } = {}) {
  const base = normalizeOutputDir(outputDir);
  if (!isOutputFileName(name)) {
    throw new EvidenceStoreError(
      `未知输出目录固定产物：${name}（允许 ${OUTPUT_FILES.join("、")}）`,
      { code: "EVIDENCE_INVALID_ARTIFACT", target: name }
    );
  }
  const target = resolveOutputPath(base, name);
  return await readOptional(target);
}

export async function ensureOutputDir(outputDir) {
  const base = normalizeOutputDir(outputDir);
  await fs.mkdir(base, { recursive: true });
  return base;
}

export async function ensureOutputBatchDir(outputDir) {
  const base = normalizeOutputDir(outputDir);
  const batchDir = path.join(base, OUTPUT_BATCH_DIR);
  await fs.mkdir(batchDir, { recursive: true });
  return batchDir;
}

export async function createOutputStore(outputDir) {
  const resolved = await ensureOutputDir(outputDir);
  return {
    root: resolved,
    batchDir: path.join(resolved, OUTPUT_BATCH_DIR),
    isInsideOutput: (target) => isInsideOutput(resolved, target),
    isOutputArtifactName,
    isOutputFileName,
    resolveOutputPath: (name) => resolveOutputPath(resolved, name),
    assertInsideOutput: (target) => assertInsideOutput(resolved, target),
    assertOutputRealpathInside: (target) => assertOutputRealpathInside(resolved, target),
    writeFile: (options) => writeOutputFile({ outputDir: resolved, ...options }),
    readFile: (options) => readOutputFile({ outputDir: resolved, ...options }),
    ensureBatchDir: () => ensureOutputBatchDir(resolved),
  };
}
