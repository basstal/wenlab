#!/usr/bin/env node
import path from "node:path";
import { parseCli } from "./cli/cli.mjs";
import { locateWorktreeRoot } from "./core/git-worktree.mjs";
import { collectBatchMetrics } from "./review/batch-metrics.mjs";
import { readOutputPointer } from "./review/evidence-batch.mjs";

const optionDefinitions = [
  { name: "Batch", aliases: ["batch"] },
  { name: "ProjectRoot", aliases: ["projectroot", "project-root"] },
  { name: "Help", aliases: ["h", "help"], type: "boolean" },
];

function usage() {
  return [
    "Usage: node src/review-metrics.mjs [-ProjectRoot <dir>] [-Batch <output-dir>]",
    "",
    "未指定 -Batch 时，读取项目根目录 .wenlab/review-pointer.json 指向的输出目录。",
    "成功时向标准输出写入 JSON。人工复核未填完或取值无效时仍写出 JSON，并以退出码 1 结束。",
  ].join("\n");
}

function fail(code, message) {
  process.stderr.write(`${message}\n`);
  process.exitCode = code;
}

async function resolveProjectRoot(specified) {
  if (specified) {
    return path.resolve(specified);
  }
  const located = await locateWorktreeRoot(process.cwd());
  if (!located.inGit || !located.root) {
    throw new Error("当前目录不在 git 仓库内，无法定位审阅批次");
  }
  return located.root;
}

async function resolveOutputDir(projectRoot, batch) {
  if (batch) {
    return path.isAbsolute(batch) ? path.resolve(batch) : path.resolve(projectRoot, batch);
  }
  const pointer = await readOutputPointer(projectRoot);
  if (!pointer.ok) {
    throw new Error(pointer.reason);
  }
  return pointer.outputDir;
}

async function main() {
  let options;
  try {
    options = parseCli(process.argv.slice(2), optionDefinitions);
  } catch (error) {
    fail(2, error instanceof Error ? error.message : String(error));
    return;
  }
  if (options.Help) {
    process.stdout.write(`${usage()}\n`);
    return;
  }
  try {
    const projectRoot = await resolveProjectRoot(options.ProjectRoot);
    const outputDir = await resolveOutputDir(projectRoot, options.Batch);
    const metrics = await collectBatchMetrics(outputDir);
    const payload = {
      projectRoot,
      outputDir,
      outputRelativePath: path.relative(projectRoot, outputDir).replaceAll("\\", "/"),
      ...metrics,
    };
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    if (!metrics.reviewFilled) {
      process.exitCode = 1;
    }
  } catch (error) {
    fail(2, error instanceof Error ? error.message : String(error));
  }
}

await main();
