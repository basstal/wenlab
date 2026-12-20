#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { parseCli } from "./cli/cli.mjs";
import {
  captureReviewEvidence,
  prepareReviewOutput,
  validateWorkingDraft,
  formatValidateResult,
} from "./review/evidence-workflow.mjs";
import { validateReport } from "./review/evidence-report-validation.mjs";

const entryFileName = process.argv[1] ? path.basename(process.argv[1]) : "";
const commandNames = ["prepare", "capture", "validate", "reconcile", "validate-report"];

const reviewOptionDefinitions = [
  { name: "Batch", aliases: ["batch"] },
  { name: "Report", aliases: ["report"] },
  { name: "Context", aliases: ["context"] },
  { name: "Draft", aliases: ["draft"] },
  { name: "Pointer", aliases: ["pointer"] },
  { name: "Commit", aliases: ["commit"] },
  { name: "Help", aliases: ["h", "help"], type: "boolean" },
];

const fileValuedOptions = new Set(["Report", "Context", "Draft"]);

const optionNameOf = (name) =>
  reviewOptionDefinitions.find((definition) => definition.name === name).aliases[0];

const commandSpecs = new Map([
  ["prepare", { required: [], optional: [] }],
  ["capture", { required: ["Report", "Context"], optional: [] }],
  ["validate", { required: [], optional: [] }],
  ["reconcile", { required: [], optional: ["Commit"] }],
  ["validate-report", { required: [], optional: [] }],
]);

const exitCodeContract = {
  0: "该命令已完成。validate 通过表示工作稿字段和位置中的目标文档可进入修订，reconcile 通过只表示批次目录里已经留下 SHA。",
  1: "指针不合约定、工作稿仍有待填项、提交不是单父提交、必改文档没有出现在差异中、无必改项时却带了 --commit 或目标文档已有新差异。不覆盖已有的 reconcile.json。",
  2: "输入或 git 读取失败，例如批次目录无法创建、原稿缺失、SHA 无法解析或标识冲突。保留旧文件。",
};

class UsageError extends Error {
  constructor(detail, location) {
    super(detail);
    this.name = "UsageError";
    this.location = location;
  }
}

function usage() {
  return [
    `Usage: node ${entryFileName || "review-evidence.mjs"} <command> [options]`,
    "",
    "Commands (contracts/review-evidence-cli.md):",
    "  prepare         无路径参数；目标仓库取被审文档所在 git 仓库",
    "  capture         --report <file> --context <file>",
    "  validate        无路径参数；工作稿取指针下的 batch/work.md，并核对位置中的目标文档",
    "  reconcile       有必改项时另加 --commit <sha>",
    "  validate-report 无路径参数",
    "",
    "reconcile 无必改项时不得带 --commit。通用帮助：--help 或 -h。",
    "",
    "Exit codes (review-evidence-cli.md):",
    "  0  该命令已完成。validate 通过表示工作稿字段和位置中的目标文档可进入修订。reconcile 通过只表示 batch/ 里已经留下 SHA。",
    "  1  指针不合约定、工作稿仍有待填项、提交不是单父提交、必改文档没有出现在差异中、无必改项时却带了 --commit 或目标文档已有新差异。不覆盖已有的 reconcile.json。",
    "  2  输入或 git 读取失败，例如目标不是 git 仓库、输出目录无法创建、原稿缺失、SHA 无法解析或标识冲突。保留旧文件。不回落当前工作目录。",
  ].join("\n");
}

function resolveRequiresExisting(value, optionName) {
  if (value === undefined || value === "") {
    throw new UsageError(`选项 --${optionNameOf(optionName)} 的取值为空`);
  }
  const target = path.isAbsolute(value) ? value : path.resolve(process.cwd(), value);
  if (!fs.existsSync(target)) {
    throw new UsageError(`找不到输入文件：${target}`, { optionName, optionValue: value });
  }
  let stat;
  try {
    stat = fs.statSync(target);
  } catch (failure) {
    throw new UsageError(`无法读取输入文件：${target}（${failure.message}）`, {
      optionName,
      optionValue: value,
    });
  }
  if (!stat.isFile()) {
    throw new UsageError(`指定的输入不是文件：${target}`, { optionName, optionValue: value });
  }
  return target;
}

function prepareCommand(command, options, spec) {
  const context = { command, options };
  if (command === "validate" || command === "validate-report") {
    return context;
  }
  for (const name of [...spec.required, ...spec.optional]) {
    if (fileValuedOptions.has(name) && options.specified.has(name)) {
      resolveRequiresExisting(options[name], name);
    }
  }
  return context;
}

async function runCommand(context) {
  const { command, options } = context;

  if (command === "prepare") {
    const result = await prepareReviewOutput({ startDirectory: process.cwd() });
    if (result.exitCode !== 0) {
      console.error(`prepare: ${result.message ?? "目标不是 git 工作树或输出目录无法创建"}`);
      console.error("result: ERROR（2），未创建输出目录或交接指针");
      return result.exitCode;
    }
    console.log(`prepare: 已创建审阅输出目录 ${result.outputDir}（含 batch/）`);
    console.log(`  pointer: ${result.pointerPath}（output ${result.outputValue}）`);
    console.log("result: PASS（0），交接指针已就绪");
    return 0;
  }

  if (command === "capture") {
    const result = await captureReviewEvidence({
      report: options.Report,
      context: options.Context,
    });
    if (result.exitCode !== 0) {
      console.error(`capture: ${result.message ?? "采集输入或执行错误，保留旧状态"}`);
      if (result.conflict) {
        console.error("result: CONFLICT（2），已保留 batch/original.md 旧字节");
      } else if (result.exitCode === 1) {
        console.error("result: POINTER FAILURE（1），未改写指针、目标文档或输出目录");
      } else {
        console.error("result: ERROR（2），未创建或污染批次目录");
      }
      return result.exitCode;
    }
    console.log(
      `capture: ${result.reused ? "复用已保存版本（同指针、同原稿）" : "已完成采集并落盘批次产物"}（original digest ${result.originalDigest}）`
    );
    console.log(`  original: ${result.originalPath}`);
    console.log(`  work: ${result.workPath}`);
    console.log(`  audit-input: ${result.contextPath}`);
    console.log(`  repo: ${result.repoRoot}（review commit ${result.reviewCommit}）`);
    console.log("result: PASS（0），批次产物已生成（内容与发布是否通过须经后续对账）");
    return 0;
  }

  if (command === "validate") {
    const result = await validateWorkingDraft({ startDirectory: process.cwd() });
    const text = formatValidateResult(result);
    if (result.exitCode === 2) {
      console.error(text);
    } else {
      console.log(text);
    }
    return result.exitCode;
  }

  if (command === "reconcile") {
    const { reconcileFromStartDirectory, formatReconcileCLIResult } =
      await import("./review/evidence-reconcile.mjs");
    const result = await reconcileFromStartDirectory({
      startDirectory: process.cwd(),
      commit: options.Commit,
    });
    const text = formatReconcileCLIResult(result);
    if (result.exitCode === 2) {
      console.error(text);
    } else {
      console.log(text);
    }
    return result.exitCode;
  }

  if (command === "validate-report") {
    const result = await validateReport();
    const code = result.code;
    const lines = [
      "validate-report: 只读校验对账留存绑定与审阅过程汇报字节（不改写任何输出目录文件，不生成 report.md / review-summary.md）",
    ];
    for (const diagnostic of result.diagnostics) {
      lines.push(`  ${diagnostic}`);
    }
    for (const file of result.files) {
      lines.push(`  file ${file.name}: ${file.path}（${file.digest}）`);
    }
    if (result.commitSha) {
      lines.push(`  对账 SHA：${result.commitSha}`);
    }
    lines.push(
      code === 0
        ? "result: PASS（0），对账留存绑定成立（工作稿版本与对账 SHA 一致）"
        : code === 1
          ? "result: FAIL（1），该轮不记为对账完成（reconcile.json 保留，工作稿不打回）"
          : "result: ERROR（2）"
    );
    const text = lines.join("\n");
    if (code === 2) {
      console.error(text);
    } else {
      console.log(text);
    }
    return code;
  }
}

async function runReviewEvidenceCli() {
  let command = "";
  try {
    const options = parseCli(process.argv.slice(2), reviewOptionDefinitions);
    command = options._[0] ?? "";
    if (options.Help) {
      console.log(usage());
      return 0;
    }
    if (options._.length === 0) {
      throw new UsageError(`缺少命令，需要以下之一：${commandNames.join("、")}`);
    }
    if (options._.length > 1) {
      throw new UsageError(`存在多余的位置参数：${options._.slice(1).join("、")}`);
    }
    const spec = commandSpecs.get(command);
    if (!spec) {
      throw new UsageError(`未知命令：${command}，需要以下之一：${commandNames.join("、")}`);
    }
    for (const name of spec.required) {
      if (!options.specified.has(name)) {
        throw new UsageError(`缺少必填参数 --${optionNameOf(name)}`);
      }
      if (options[name] === "") {
        throw new UsageError(`选项 --${optionNameOf(name)} 的取值为空`);
      }
    }
    const declared = new Set([...spec.required, ...spec.optional]);
    for (const name of options.specified) {
      if (name === "Help" || declared.has(name)) {
        continue;
      }
      const accepted =
        spec.optional.length > 0
          ? [...spec.required, ...spec.optional]
              .map((option) => `--${optionNameOf(option)}`)
              .join("、")
          : spec.required.map((option) => `--${optionNameOf(option)}`).join("、");
      throw new UsageError(
        `${command} 不接受选项 --${optionNameOf(name)}（该命令只接受：${accepted}）`
      );
    }
    const context = prepareCommand(command, options, spec);
    const status = await runCommand(context);
    if (!Object.hasOwn(exitCodeContract, status)) {
      throw new Error(`命令 ${command} 返回了未约定的退出码：${status}`);
    }
    return status;
  } catch (failure) {
    const location = failure.location
      ? ` (--${optionNameOf(failure.location.optionName)} = ${JSON.stringify(failure.location.optionValue)})`
      : "";
    console.error(
      `[ERROR] review-evidence ${command}: ${failure instanceof Error ? failure.message : String(failure)}${location}`
    );
    console.error(usage());
    return 2;
  }
}

process.exitCode = await runReviewEvidenceCli();
