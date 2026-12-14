#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { locateWorktreeRoot } from "./core/git-worktree.mjs";

const PRODUCT_NAMES = ["l3.yaml", "docs-audit.yaml", "dictionary.txt"];

const here = path.dirname(fileURLToPath(import.meta.url));
const templateDirectory = path.join(here, "..", "templates", "init");

/**
 * Place one initialization product under `.wenlab`.
 *
 * Existing regular files are preserved byte-for-byte; a directory occupying a
 * product path is reported as a failure of that item so a later run can retry.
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
