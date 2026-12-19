// src/review/evidence-batch.mjs
//
// T002（规范迭代案例与证据留存，Phase 2：Foundational）——交接指针的读写。
//
// 交接指针是被审 git 仓库内唯一的一份 `.wenlab/review-pointer.json`。JSON 只含
// `output` 一个字段，值是最近一次审阅输出目录相对该 git 仓库根的路径：使用 `/`
// 分隔，不以 `/` 开头，不含 `..`，目录还必须符合
// `.wenlab/wenlab-docs-audit/output-<yyyyMMddTHHmmss>` 这一输出形式。
//
// 本文件已从旧的 draft 绝对路径模型改为 output 相对路径模型，draft 不再作为合法
// 字段。旧导出 parseHandoffPointerText / validateHandoffPointer /
// resolveBatchDirFromDraft 已删除（名称见任务报告）。仅使用 Node.js 标准库，
// 不引入新依赖。
//
// 本模块提供：
//   1. readOutputPointer(repoRoot)        —— 读取并校验固定指针，严格只读：不创建、
//      不改写指针，不创建、不写入输出目录，不改写目标文档。
//   2. writeOutputPointer(repoRoot, outputValue) —— 全部校验通过后只写入指针文件
//      本身，不创建输出目录（输出目录必须已经存在才算合法）。
//
// 失败语义与 specs/003-retain-case-evidence/contracts/review-evidence-cli.md 的
// 「交接指针」一节及 data-model.md 的交接指针一行一致：缺少 output、值为绝对路径、
// 空值、含 `..`、含反斜杠、跳出仓库、目录不存在、目录形式不符，或出现任何其他字段，
// 均映射退出码 1，且不创建、不改写指针，不改写目标文档，不创建、不写入输出目录。

import fs from "node:fs/promises";
import path from "node:path";

/** 指针不合约定或打不开时，CLI 应使用的退出码（见 review-evidence-cli.md）。 */
export const POINTER_FAILURE_EXIT_CODE = 1;

/** 交接指针相对 git 仓库根的固定路径（被审项目内唯一）。 */
export const POINTER_RELATIVE_PATH = ".wenlab/review-pointer.json";

/** 输出目录必须符合的形式：.wenlab/wenlab-docs-audit/output-<yyyyMMddTHHmmss>。 */
export const OUTPUT_DIR_FORM = /^\.wenlab\/wenlab-docs-audit\/output-\d{8}T\d{6}$/;

/** 稳定的错误码集合，供调用方与 CLI 区分失败类别。 */
export const POINTER_ERRORS = Object.freeze({
  /** 指针文件不存在（ENOENT）。 */
  POINTER_NOT_FOUND: "POINTER_NOT_FOUND",
  /** 指针文件存在但读取失败（读取异常，例如 EACCES）。 */
  POINTER_UNREADABLE: "POINTER_UNREADABLE",
  /** 指针写入失败（写入异常）。 */
  POINTER_WRITE_FAILED: "POINTER_WRITE_FAILED",
  /** 指针内容不是合法 JSON。 */
  POINTER_INVALID_JSON: "POINTER_INVALID_JSON",
  /** 解析结果不是普通 JSON 对象（数组、null 或其他标量）。 */
  POINTER_NOT_OBJECT: "POINTER_NOT_OBJECT",
  /** 键集合缺少 output。 */
  POINTER_MISSING_OUTPUT: "POINTER_MISSING_OUTPUT",
  /** 键集合包含 output 以外的字段。 */
  POINTER_UNEXPECTED_FIELDS: "POINTER_UNEXPECTED_FIELDS",
  /** output 不是字符串。 */
  OUTPUT_NOT_A_STRING: "OUTPUT_NOT_A_STRING",
  /** output 为空值。 */
  OUTPUT_EMPTY: "OUTPUT_EMPTY",
  /** output 是绝对路径（含以 / 开头或以盘符/根开头）。 */
  OUTPUT_ABSOLUTE: "OUTPUT_ABSOLUTE",
  /** output 含反斜杠。 */
  OUTPUT_BACKSLASH: "OUTPUT_BACKSLASH",
  /** output 含 .. 段或解析后跳出该 git 仓库。 */
  OUTPUT_ESCAPES_REPO: "OUTPUT_ESCAPES_REPO",
  /** output 不符合输出目录形式。 */
  OUTPUT_DIR_FORM_INVALID: "OUTPUT_DIR_FORM_INVALID",
  /** output 指向的目录不存在或不是目录。 */
  OUTPUT_DIR_NOT_EXISTS: "OUTPUT_DIR_NOT_EXISTS",
});

/** 描述值的形态，用于可定位的失败原因。 */
function describeKind(value) {
  if (value === null) {
    return "null";
  }
  if (Array.isArray(value)) {
    return "数组";
  }
  if (typeof value === "object") {
    return "对象";
  }
  return `标量（${typeof value}）`;
}

/** 把底层异常描述为可读文本。 */
function describeError(value) {
  if (value instanceof Error) {
    return value.message;
  }
  return String(value);
}

/** 构造统一的失败结果；调用方（CLI）按 exitCode 映射退出码。 */
function failureResult(code, reason, extra = {}) {
  return { ok: false, exitCode: POINTER_FAILURE_EXIT_CODE, code, reason, ...extra };
}

/** 交接指针在该 git 仓库根下的绝对路径。 */
export function resolvePointerPath(repoRoot) {
  return path.join(path.resolve(repoRoot), POINTER_RELATIVE_PATH);
}

/**
 * 纯结构解析：把指针文本解析为对象并校验键集合。不做任何文件系统访问。
 * 键集合必须恰好为 { output }：缺少 output 或出现任何其他字段都失败，
 * draft 不再作为合法字段。
 *
 * @param {string} text 指针文件内容（可含 UTF-8 BOM）。
 * @param {string} [sourcePath] 出错时用于定位诊断的指针路径。
 * @returns {{ok: true, output: unknown} | {ok: false, exitCode: number, code: string, reason: string}}
 */
export function parsePointerJson(text, sourcePath = "<pointer>") {
  const normalizedText = String(text ?? "").replace(/^\uFEFF/, "");
  let parsed;
  try {
    parsed = JSON.parse(normalizedText);
  } catch (parseError) {
    return failureResult(
      POINTER_ERRORS.POINTER_INVALID_JSON,
      `交接指针不是合法 JSON（${sourcePath}）：${describeError(parseError)}`
    );
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return failureResult(
      POINTER_ERRORS.POINTER_NOT_OBJECT,
      `交接指针必须是普通 JSON 对象（${sourcePath}），实际为${describeKind(parsed)}`
    );
  }
  if (!Object.prototype.hasOwnProperty.call(parsed, "output")) {
    return failureResult(
      POINTER_ERRORS.POINTER_MISSING_OUTPUT,
      `交接指针缺少 output 字段（${sourcePath}），唯一允许的字段是 output`
    );
  }
  const extraFields = Object.keys(parsed).filter((key) => key !== "output");
  if (extraFields.length > 0) {
    return failureResult(
      POINTER_ERRORS.POINTER_UNEXPECTED_FIELDS,
      `交接指针出现额外字段 ${extraFields.map((key) => JSON.stringify(key)).join("、")}（${sourcePath}），` +
        "唯一允许的字段是 output"
    );
  }
  return { ok: true, output: parsed.output };
}

/**
 * 纯值校验：output 必须是相对该 git 仓库根的非空 `/` 分隔路径，不以 `/` 开头，
 * 不含反斜杠，不含 `..` 段，解析后不跳出仓库，且必须符合输出目录形式。不做任何
 * 文件系统访问；目录存在性由调用方另行校验。
 *
 * @param {unknown} value output 字段值。
 * @param {string} repoRoot 该 git 仓库根。
 * @returns {{ok: true, outputRelativePath: string, outputDir: string} |
 *   {ok: false, exitCode: number, code: string, reason: string}}
 */
export function validateOutputValue(value, repoRoot) {
  if (typeof repoRoot !== "string" || repoRoot.trim() === "") {
    return failureResult(
      POINTER_ERRORS.POINTER_NOT_FOUND,
      `缺少 git 仓库根：${JSON.stringify(repoRoot)}`
    );
  }
  const root = path.resolve(repoRoot);
  if (typeof value !== "string") {
    return failureResult(
      POINTER_ERRORS.OUTPUT_NOT_A_STRING,
      `output 必须是字符串路径，实际为${describeKind(value)}`
    );
  }
  if (value === "") {
    return failureResult(
      POINTER_ERRORS.OUTPUT_EMPTY,
      "output 为空值，必须是相对该 git 仓库根的非空路径"
    );
  }
  if (value.includes("\\")) {
    return failureResult(
      POINTER_ERRORS.OUTPUT_BACKSLASH,
      `output 必须使用 / 分隔，实际含反斜杠：${JSON.stringify(value)}`
    );
  }
  if (path.isAbsolute(value) || value.startsWith("/")) {
    return failureResult(
      POINTER_ERRORS.OUTPUT_ABSOLUTE,
      `output 必须是相对该 git 仓库根的路径（不以 / 开头），实际为 ${JSON.stringify(value)}`
    );
  }
  if (value.split("/").includes("..")) {
    return failureResult(
      POINTER_ERRORS.OUTPUT_ESCAPES_REPO,
      `output 不含 .. 段（跳出该 git 仓库），实际为 ${JSON.stringify(value)}`
    );
  }
  if (!OUTPUT_DIR_FORM.test(value)) {
    return failureResult(
      POINTER_ERRORS.OUTPUT_DIR_FORM_INVALID,
      `output 必须符合输出目录形式 .wenlab/wenlab-docs-audit/output-<yyyyMMddTHHmmss>，` +
        `实际为 ${JSON.stringify(value)}`
    );
  }
  const outputDir = path.resolve(root, value);
  const within = path.relative(root, outputDir);
  if (path.isAbsolute(within) || within === "" || within.split(path.sep).includes("..")) {
    return failureResult(
      POINTER_ERRORS.OUTPUT_ESCAPES_REPO,
      `output 解析后跳出该 git 仓库：${JSON.stringify(value)}（仓库根 ${root}）`
    );
  }
  return { ok: true, outputRelativePath: value, outputDir };
}

/** 校验 output 指向的目录已经存在且是目录。严格只读，不做任何写入。 */
async function requireExistingOutputDir(outputDir) {
  let stat;
  try {
    stat = await fs.stat(outputDir);
  } catch (statError) {
    if (statError && statError.code === "ENOENT") {
      return failureResult(
        POINTER_ERRORS.OUTPUT_DIR_NOT_EXISTS,
        `output 指向的输出目录不存在：${outputDir}`
      );
    }
    return failureResult(
      POINTER_ERRORS.OUTPUT_DIR_NOT_EXISTS,
      `无法读取 output 指向的输出目录（${outputDir}）：${describeError(statError)}`,
      { error: statError }
    );
  }
  if (!stat.isDirectory()) {
    return failureResult(
      POINTER_ERRORS.OUTPUT_DIR_NOT_EXISTS,
      `output 指向的路径不是目录：${outputDir}`
    );
  }
  return { ok: true };
}

/**
 * 读取并校验该 git 仓库根下的交接指针 `.wenlab/review-pointer.json`。
 * 严格只读：不创建、不改写指针，不创建、不写入输出目录，不改写目标文档。
 *
 * @param {string} repoRoot 该 git 仓库根。
 * @returns {Promise<{ok: true, exitCode: 0, pointerPath: string, outputRelativePath: string,
 *   outputDir: string} |
 *   {ok: false, exitCode: number, code: string, reason: string, pointerPath?: string}>}
 */
export async function readOutputPointer(repoRoot) {
  if (typeof repoRoot !== "string" || repoRoot.trim() === "") {
    return failureResult(
      POINTER_ERRORS.POINTER_NOT_FOUND,
      `缺少 git 仓库根：${JSON.stringify(repoRoot)}`
    );
  }
  const pointerPath = resolvePointerPath(repoRoot);
  let text;
  try {
    text = await fs.readFile(pointerPath, "utf8");
  } catch (readError) {
    if (readError && readError.code === "ENOENT") {
      return failureResult(POINTER_ERRORS.POINTER_NOT_FOUND, `交接指针文件不存在：${pointerPath}`);
    }
    return failureResult(
      POINTER_ERRORS.POINTER_UNREADABLE,
      `交接指针无法读取（${pointerPath}）：${describeError(readError)}`,
      { error: readError, pointerPath }
    );
  }

  const parsed = parsePointerJson(text, pointerPath);
  if (!parsed.ok) {
    return { ...parsed, pointerPath };
  }

  const output = validateOutputValue(parsed.output, repoRoot);
  if (!output.ok) {
    return { ...output, pointerPath, output: parsed.output };
  }

  const dirOk = await requireExistingOutputDir(output.outputDir);
  if (!dirOk.ok) {
    return {
      ...dirOk,
      pointerPath,
      output: parsed.output,
      outputRelativePath: output.outputRelativePath,
    };
  }

  return {
    ok: true,
    exitCode: 0,
    pointerPath,
    outputRelativePath: output.outputRelativePath,
    outputDir: output.outputDir,
  };
}

/**
 * 写入并校验该 git 仓库根下的交接指针 `.wenlab/review-pointer.json`。
 * 全部校验（含 output 指向的目录已经存在）通过后只写指针文件本身，不创建输出目录。
 * 任一校验失败时不创建、不改写指针文件，不创建输出目录，不改写目标文档。
 *
 * @param {string} repoRoot 该 git 仓库根。
 * @param {unknown} outputValue 相对该 git 仓库根的 `/` 分隔 output 值。
 * @returns {Promise<{ok: true, exitCode: 0, pointerPath: string, outputRelativePath: string,
 *   outputDir: string} |
 *   {ok: false, exitCode: number, code: string, reason: string}>}
 */
export async function writeOutputPointer(repoRoot, outputValue) {
  if (typeof repoRoot !== "string" || repoRoot.trim() === "") {
    return failureResult(
      POINTER_ERRORS.POINTER_NOT_FOUND,
      `缺少 git 仓库根：${JSON.stringify(repoRoot)}`
    );
  }
  const pointerPath = resolvePointerPath(repoRoot);

  const output = validateOutputValue(outputValue, repoRoot);
  if (!output.ok) {
    return output;
  }

  const dirOk = await requireExistingOutputDir(output.outputDir);
  if (!dirOk.ok) {
    return dirOk;
  }

  const payload = `${JSON.stringify({ output: output.outputRelativePath }, null, 2)}\n`;
  try {
    await fs.mkdir(path.dirname(pointerPath), { recursive: true });
    await fs.writeFile(pointerPath, payload, "utf8");
  } catch (writeError) {
    return {
      ok: false,
      exitCode: POINTER_FAILURE_EXIT_CODE,
      code: POINTER_ERRORS.POINTER_WRITE_FAILED,
      reason: `交接指针写入失败（${pointerPath}）：${describeError(writeError)}`,
      error: writeError,
      pointerPath,
    };
  }

  return {
    ok: true,
    exitCode: 0,
    pointerPath,
    outputRelativePath: output.outputRelativePath,
    outputDir: output.outputDir,
  };
}

/**
 * 把一个绝对路径换算为该 git 仓库根下的 `/` 分隔相对交接值。只做换算，不做存在性
 * 校验；换算结果仍须交给 writeOutputPointer 等按交接指针规则校验。
 *
 * @param {string} repoRoot 该 git 仓库根。
 * @param {string} absolutePath 仓库内某路径的绝对路径。
 * @returns {string} 相对该 git 仓库根的 `/` 分隔路径（仓库根本身返回 "."）。
 */
export function toOutputRelativeValue(repoRoot, absolutePath) {
  const root = path.resolve(repoRoot);
  const resolved = path.resolve(root, absolutePath);
  const relative = path.relative(root, resolved);
  if (relative === "") {
    return ".";
  }
  return relative.split(path.sep).join("/");
}
