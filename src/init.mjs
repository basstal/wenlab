#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { locateWorktreeRoot } from "./core/git-worktree.mjs";

const PRODUCT_NAMES = ["l3.yaml", "docs-audit.yaml", "dictionary.txt"];
const GITIGNORE_NAME = ".gitignore";
const REVIEW_POINTER_RULE = "review-pointer.json";
const AUDIT_OUTPUT_RULE = "wenlab-docs-audit/";
const GITIGNORE_RULES = [REVIEW_POINTER_RULE, AUDIT_OUTPUT_RULE];

const here = path.dirname(fileURLToPath(import.meta.url));
// Init 唯一源模板为本仓库 `.wenlab/`，不再读取 `templates/init/`。
const templateDirectory = path.join(here, "..", ".wenlab");

/**
 * Place one initialization product under `.wenlab`.
 *
 * Existing regular files are preserved byte-for-byte; a directory occupying a
 * product path is reported as a failure of that item so a later run can retry.
 * Before copying, the single source in this repo's `.wenlab/` must exist as a
 * regular readable file; otherwise that item fails without creating anything
 * and a later run can retry once the template is provided at that path.
 * Returns `{ status: "created" | "preserved" | "failed", label, reason? }`.
 */
function placeProduct(settingsDirectory, name) {
  const target = path.join(settingsDirectory, name);
  const label = `.wenlab/${name}`;
  try {
    const existing = fs.statSync(target);
    if (existing.isDirectory()) {
      return { status: "failed", label, reason: `${label} 位置已被目录占用` };
    }
    return { status: "preserved", label };
  } catch (error) {
    if (error.code !== "ENOENT") {
      return { status: "failed", label, reason: `${label} 无法检查: ${error.message}` };
    }
  }
  const source = path.join(templateDirectory, name);
  let sourceStats;
  try {
    sourceStats = fs.statSync(source);
  } catch (error) {
    if (error.code === "ENOENT") {
      return {
        status: "failed",
        label,
        reason: `${label} 源缺失：请先在 .wenlab/ 对应路径提供模板`,
      };
    }
    return { status: "failed", label, reason: `${label} 源无法检查: ${error.message}` };
  }
  if (!sourceStats.isFile()) {
    return {
      status: "failed",
      label,
      reason: `${label} 源不是普通文件：请先在 .wenlab/ 对应路径提供模板`,
    };
  }
  try {
    fs.accessSync(source, fs.constants.R_OK);
  } catch {
    return {
      status: "failed",
      label,
      reason: `${label} 源不可读：请先在 .wenlab/ 对应路径提供模板`,
    };
  }
  try {
    // Exclusive copy: never overwrite a file created concurrently.
    fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL);
    return { status: "created", label };
  } catch (error) {
    if (error.code === "EEXIST") {
      try {
        if (fs.statSync(target).isDirectory()) {
          return { status: "failed", label, reason: `${label} 位置已被目录占用` };
        }
      } catch {
        // The target disappeared or cannot be read; treat as preserved below.
      }
      return { status: "preserved", label };
    }
    return { status: "failed", label, reason: `${label} 写入失败: ${error.message}` };
  }
}

/**
 * Ensure `.wenlab/.gitignore` carries the review pointer and audit output rules.
 *
 * A missing file is created with the required rules; an existing file only ever
 * gets missing rules appended and its original bytes are never rewritten, so
 * other rules stay byte-for-byte identical. When every required rule is already
 * present on its own line, nothing is appended. A directory occupying the
 * ignore path is reported as a failure without touching it.
 * Returns `{ status: "created" | "appended" | "preserved" | "failed", label, reason?, added? }`.
 */
function ensureReviewPointerIgnore(settingsDirectory) {
  const target = path.join(settingsDirectory, GITIGNORE_NAME);
  const label = `.wenlab/${GITIGNORE_NAME}`;
  try {
    const existing = fs.statSync(target);
    if (existing.isDirectory()) {
      return { status: "failed", label, reason: `${label} 位置已被目录占用` };
    }
  } catch (error) {
    if (error.code !== "ENOENT") {
      return { status: "failed", label, reason: `${label} 无法检查: ${error.message}` };
    }
  }

  let content = null;
  try {
    content = fs.readFileSync(target);
  } catch (error) {
    if (error.code !== "ENOENT") {
      return { status: "failed", label, reason: `${label} 无法读取: ${error.message}` };
    }
  }

  const existingLines =
    content === null
      ? []
      : content
          .toString("utf8")
          .split("\n")
          .map((line) => line.replace(/\r$/, ""));
  const missingRules = GITIGNORE_RULES.filter((rule) => !existingLines.includes(rule));
  if (content !== null && missingRules.length === 0) {
    return { status: "preserved", label, added: [] };
  }

  try {
    if (content === null || content.length === 0) {
      fs.writeFileSync(target, `${GITIGNORE_RULES.join("\n")}\n`, "utf8");
      return { status: "created", label, added: [...GITIGNORE_RULES] };
    }
    const prefix = content.toString("utf8").endsWith("\n") ? "" : "\n";
    fs.appendFileSync(target, `${prefix}${missingRules.join("\n")}\n`, "utf8");
    return { status: "appended", label, added: missingRules };
  } catch (error) {
    return { status: "failed", label, reason: `${label} 写入失败: ${error.message}` };
  }
}

async function main() {
  const cwd = process.cwd();
  let root;
  try {
    const located = await locateWorktreeRoot(cwd);
    if (!located.inGit) {
      console.error("初始化未完成：当前目录不属于 Git 工作树。");
      console.error(`当前工作目录: ${cwd}`);
      console.error("请改为在一个 Git 仓库内运行 `node <wenlab>/src/init.mjs`。");
      process.exitCode = 1;
      return;
    }
    root = located.root;
  } catch (error) {
    console.error("初始化未完成：无法定位 Git 工作树根目录。");
    console.error(`当前工作目录: ${cwd}`);
    console.error(`原因: ${error.message}`);
    process.exitCode = 1;
    return;
  }

  const settingsDirectory = path.join(root, ".wenlab");
  try {
    const existing = fs.statSync(settingsDirectory);
    if (!existing.isDirectory()) {
      console.error("初始化未完成：.wenlab 位置被文件占用。");
      console.error(`占用路径: ${settingsDirectory}`);
      process.exitCode = 1;
      return;
    }
  } catch (error) {
    if (error.code !== "ENOENT") {
      console.error("初始化未完成：无法检查 .wenlab 位置。");
      console.error(`路径: ${settingsDirectory}`);
      console.error(`原因: ${error.message}`);
      process.exitCode = 1;
      return;
    }
  }
  fs.mkdirSync(settingsDirectory, { recursive: true });

  console.log(`工作树根目录: ${root}`);
  console.log(`初始化目录: ${settingsDirectory}`);

  const results = [];
  for (const name of PRODUCT_NAMES) {
    results.push(placeProduct(settingsDirectory, name));
  }
  const created = results.filter((item) => item.status === "created");
  const preserved = results.filter((item) => item.status === "preserved");
  const failed = results.filter((item) => item.status === "failed");

  for (const item of created) {
    console.log(`创建: ${item.label}`);
  }
  for (const item of preserved) {
    console.log(`保留: ${item.label}`);
  }
  for (const item of failed) {
    console.error(`失败: ${item.reason}`);
  }

  // 忽略指针与审阅输出目录：尽力而为，失败只警告，不阻塞常规产物初始化。
  const ignoreResult = ensureReviewPointerIgnore(settingsDirectory);
  const ignoreSummary = GITIGNORE_RULES.join("、");
  if (ignoreResult.status === "created") {
    console.log(`创建: ${ignoreResult.label}（忽略 ${ignoreSummary}）`);
  } else if (ignoreResult.status === "appended") {
    console.log(`更新: ${ignoreResult.label}（补写 ${ignoreResult.added.join("、")}）`);
  } else if (ignoreResult.status === "preserved") {
    console.log(`保留: ${ignoreResult.label}（已忽略 ${ignoreSummary}）`);
  } else {
    console.error(`警告: ${ignoreResult.reason}`);
  }

  if (failed.length > 0) {
    console.error(
      `初始化未完成：${failed.length} 项失败。修复冲突后重新运行本命令可补齐其余产物。`
    );
    console.log(`本次已创建 ${created.length} 项，保留 ${preserved.length} 项。`);
    process.exitCode = 1;
    return;
  }
  console.log(`初始化完成：创建 ${created.length} 项，保留 ${preserved.length} 项。`);
}

await main();
