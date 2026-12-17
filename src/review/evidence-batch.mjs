// src/review/evidence-batch.mjs
//
// T002（规范迭代案例与证据留存，Phase 2：Foundational）——交接指针校验与批次目录推导。
//
// 交接指针是审阅技能交给对账技能的一份独立 JSON，唯一字段为 draft，值必须是已存在的
// work.md 绝对路径，其父目录就是这一批次的目录。本模块只做只读校验：
//   1. 读取并解析指针文件（存在性、JSON 合法性、必须是普通对象、键集合恰好为 {draft}）；
//   2. 用同一套 work.md 规则校验 draft 值（字符串、绝对路径、已存在的普通文件、文件名 work.md）；
//   3. 校验通过返回 { ok: true, pointerPath, draftPath, batchDir }，batchDir 为 draft 的父目录；
//   4. 指针不合约定或打不开时返回 { ok: false, exitCode: 1, code, reason } 的统一结构化
//      结果，CLI 直接映射退出码 1；不改写目标文档、不创建或修改批次目录。
//
// 本模块严格只读：不 mkdir、不 writeFile、不改写任何已存在文件。仅使用 Node.js 标准库，
// 不引入新依赖。结构/指针不合约定与不可恢复读取/系统异常通过稳定的错误码区分
// （见 POINTER_ERRORS），供调用方定位诊断。
//
// 校验失败与读取异常的语义边界与 specs/003-retain-case-evidence/contracts/
// review-evidence-cli.md 一致：缺少 draft、路径不存在、文件名不是 work.md、出现任何
// 其他字段、指针打不开或 JSON 非法，均映射退出码 1，且不改写目标文档、不写批次目录。

import fs from "node:fs/promises";
import path from "node:path";

/** 指针不合约定或打不开时，CLI 应使用的退出码（见 review-evidence-cli.md）。 */
export const POINTER_FAILURE_EXIT_CODE = 1;

/** 稳定的错误码集合，供调用方与 CLI 区分失败类别。 */
export const POINTER_ERRORS = Object.freeze({
  /** 指针文件不存在（ENOENT）。 */
  POINTER_NOT_FOUND: "POINTER_NOT_FOUND",
  /** 指针文件存在但读取失败（读取异常，例如 EACCES）。 */
  POINTER_UNREADABLE: "POINTER_UNREADABLE",
  /** 指针内容不是合法 JSON。 */
  POINTER_INVALID_JSON: "POINTER_INVALID_JSON",
  /** 解析结果不是普通 JSON 对象（数组、null 或其他标量）。 */
  POINTER_NOT_OBJECT: "POINTER_NOT_OBJECT",
  /** 键集合缺少 draft。 */
  POINTER_MISSING_DRAFT: "POINTER_MISSING_DRAFT",
  /** 键集合包含 draft 以外的字段。 */
  POINTER_UNEXPECTED_FIELDS: "POINTER_UNEXPECTED_FIELDS",
  /** draft 不是字符串。 */
  DRAFT_NOT_A_STRING: "DRAFT_NOT_A_STRING",
  /** draft 不是绝对路径（相对路径或空）。 */
  DRAFT_NOT_ABSOLUTE: "DRAFT_NOT_ABSOLUTE",
  /** draft 指向的路径不存在（ENOENT）。 */
  DRAFT_PATH_NOT_EXISTS: "DRAFT_PATH_NOT_EXISTS",
  /** draft 指向的路径存在但无法读取（读取异常，例如 EACCES）。 */
  DRAFT_PATH_UNREADABLE: "DRAFT_PATH_UNREADABLE",
  /** draft 指向已存在路径但不是普通文件（例如目录或其他文件类型）。 */
  DRAFT_NOT_A_FILE: "DRAFT_NOT_A_FILE",
  /** draft 已存在且是普通文件，但文件名不是 work.md。 */
  DRAFT_NOT_WORK_MD: "DRAFT_NOT_WORK_MD",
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

/** 构造统一的成功结果。 */
function successResult(pointerPath, draftPath, batchDir) {
  return { ok: true, exitCode: 0, pointerPath, draftPath, batchDir };
}

/**
 * 纯结构解析：把指针文本解析为对象并校验键集合。不做任何文件系统访问。
 *
 * @param {string} text 指针文件内容（可含 UTF-8 BOM）。
 * @param {string} [sourcePath] 出错时用于定位诊断的指针路径。
 * @returns {{ok: true, draft: unknown} | {ok: false, exitCode: number, code: string, reason: string}}
 */
export function parseHandoffPointerText(text, sourcePath = "<pointer>") {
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
  if (!Object.prototype.hasOwnProperty.call(parsed, "draft")) {
    return failureResult(
      POINTER_ERRORS.POINTER_MISSING_DRAFT,
      `交接指针缺少 draft 字段（${sourcePath}），唯一允许的字段是 draft`
    );
  }
  const extraFields = Object.keys(parsed).filter((key) => key !== "draft");
  if (extraFields.length > 0) {
    return failureResult(
      POINTER_ERRORS.POINTER_UNEXPECTED_FIELDS,
      `交接指针出现额外字段 ${extraFields.map((key) => JSON.stringify(key)).join("、")}（${sourcePath}），` +
        "唯一允许的字段是 draft"
    );
  }
  return { ok: true, draft: parsed.draft };
}

/**
 * 用同一套 work.md 规则校验 draft 值并推导批次目录。指针校验与 `--draft` 辅助函数
 * 共用本规则，保证行为一致：字符串、绝对路径、已存在的普通文件、文件名必须为 work.md。
 * 通过时返回批次的 draftPath 与其父目录 batchDir。
 *
 * @param {unknown} value draft 字段值或 `--draft` 参数。
 * @returns {Promise<{ok: true, draftPath: string, batchDir: string} |
 *   {ok: false, exitCode: number, code: string, reason: string}>}
 */
async function validateDraftValue(value) {
  if (typeof value !== "string") {
    return failureResult(
      POINTER_ERRORS.DRAFT_NOT_A_STRING,
      `draft 必须是字符串路径，实际为${describeKind(value)}`
    );
  }
  if (value.trim() === "" || !path.isAbsolute(value)) {
    return failureResult(
      POINTER_ERRORS.DRAFT_NOT_ABSOLUTE,
      `draft 必须是指向 work.md 的绝对路径，实际为 ${JSON.stringify(value)}（相对路径或空）`
    );
  }
  const draftPath = path.normalize(value);
  let stat;
  try {
    stat = await fs.stat(draftPath);
  } catch (statError) {
    if (statError && statError.code === "ENOENT") {
      return failureResult(
        POINTER_ERRORS.DRAFT_PATH_NOT_EXISTS,
        `draft 指向的工作稿不存在：${draftPath}`
      );
    }
    return failureResult(
      POINTER_ERRORS.DRAFT_PATH_UNREADABLE,
      `无法读取 draft 指向的工作稿（${draftPath}）：${describeError(statError)}`,
      { error: statError }
    );
  }
  if (!stat.isFile()) {
    const described = stat.isDirectory() ? "目录" : "非普通文件";
    return failureResult(
      POINTER_ERRORS.DRAFT_NOT_A_FILE,
      `draft 必须指向已存在的普通文件 work.md，实际指向${described}：${draftPath}`
    );
  }
  if (path.basename(draftPath) !== "work.md") {
    return failureResult(
      POINTER_ERRORS.DRAFT_NOT_WORK_MD,
      `draft 文件名必须是 work.md，实际为 ${JSON.stringify(path.basename(draftPath))}：${draftPath}`
    );
  }
  return { ok: true, draftPath, batchDir: path.dirname(draftPath) };
}

/**
 * 校验交接指针文件。严格只读：不创建、不修改批次目录或目标文档。
 *
 * @param {string} pointerPathInput 交接指针文件的路径。
 * @returns {Promise<{ok: true, exitCode: 0, pointerPath: string, draftPath: string, batchDir: string} |
 *   {ok: false, exitCode: number, code: string, reason: string, pointerPath?: string}>}
 */
export async function validateHandoffPointer(pointerPathInput) {
  if (typeof pointerPathInput !== "string" || pointerPathInput.trim() === "") {
    return failureResult(
      POINTER_ERRORS.POINTER_NOT_FOUND,
      `交接指针路径缺失或为空：${JSON.stringify(pointerPathInput)}`
    );
  }
  const pointerPath = path.normalize(String(pointerPathInput));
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

  const parsed = parseHandoffPointerText(text, pointerPath);
  if (!parsed.ok) {
    return { ...parsed, pointerPath };
  }

  const draft = await validateDraftValue(parsed.draft);
  if (!draft.ok) {
    return { ...draft, pointerPath, draft: parsed.draft };
  }

  return successResult(pointerPath, draft.draftPath, draft.batchDir);
}

/**
 * 从 `--draft <work.md>` 参数推导批次目录，与交接指针校验使用同一套 work.md 规则。
 * 通过时返回 draftPath 与其父目录 batchDir。严格只读。
 *
 * @param {unknown} draftPathInput `--draft` 参数（必须是已存在的 work.md 绝对路径）。
 * @returns {Promise<{ok: true, exitCode: 0, draftPath: string, batchDir: string} |
 *   {ok: false, exitCode: number, code: string, reason: string}>}
 */
export async function resolveBatchDirFromDraft(draftPathInput) {
  const checked = await validateDraftValue(draftPathInput);
  if (!checked.ok) {
    return checked;
  }
  return { ok: true, exitCode: 0, draftPath: checked.draftPath, batchDir: checked.batchDir };
}
