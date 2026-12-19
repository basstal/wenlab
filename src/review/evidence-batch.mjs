import fs from "node:fs/promises";
import path from "node:path";

export const POINTER_FAILURE_EXIT_CODE = 1;

export const POINTER_RELATIVE_PATH = ".wenlab/review-pointer.json";

export const OUTPUT_DIR_FORM = /^\.wenlab\/wenlab-docs-audit\/output-\d{8}T\d{6}$/;

export const POINTER_ERRORS = Object.freeze({
  POINTER_NOT_FOUND: "POINTER_NOT_FOUND",
  POINTER_UNREADABLE: "POINTER_UNREADABLE",
  POINTER_WRITE_FAILED: "POINTER_WRITE_FAILED",
  POINTER_INVALID_JSON: "POINTER_INVALID_JSON",
  POINTER_NOT_OBJECT: "POINTER_NOT_OBJECT",
  POINTER_MISSING_OUTPUT: "POINTER_MISSING_OUTPUT",
  POINTER_UNEXPECTED_FIELDS: "POINTER_UNEXPECTED_FIELDS",
  OUTPUT_NOT_A_STRING: "OUTPUT_NOT_A_STRING",
  OUTPUT_EMPTY: "OUTPUT_EMPTY",
  OUTPUT_ABSOLUTE: "OUTPUT_ABSOLUTE",
  OUTPUT_BACKSLASH: "OUTPUT_BACKSLASH",
  OUTPUT_ESCAPES_REPO: "OUTPUT_ESCAPES_REPO",
  OUTPUT_DIR_FORM_INVALID: "OUTPUT_DIR_FORM_INVALID",
  OUTPUT_DIR_NOT_EXISTS: "OUTPUT_DIR_NOT_EXISTS",
});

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

function describeError(value) {
  if (value instanceof Error) {
    return value.message;
  }
  return String(value);
}

function failureResult(code, reason, extra = {}) {
  return { ok: false, exitCode: POINTER_FAILURE_EXIT_CODE, code, reason, ...extra };
}

export function resolvePointerPath(repoRoot) {
  return path.join(path.resolve(repoRoot), POINTER_RELATIVE_PATH);
}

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

export function toOutputRelativeValue(repoRoot, absolutePath) {
  const root = path.resolve(repoRoot);
  const resolved = path.resolve(root, absolutePath);
  const relative = path.relative(root, resolved);
  if (relative === "") {
    return ".";
  }
  return relative.split(path.sep).join("/");
}
