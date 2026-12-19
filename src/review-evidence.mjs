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
// T012：validate-report 命令体已按新契约自包含重写（无路径参数），改为顶层静态
// 导入，不再推迟动态导入。
import { validateReport } from "./review/evidence-report-validation.mjs";
// T007：以下模块的顶层导入曾引用已删除导出（evidence-store 的 BATCH_* 与
// evidence-batch 的 validateHandoffPointer / resolveBatchDirFromDraft 均已删除），
// 静态导入会让整个 CLI 无法启动。因此 evidence-reconcile / evidence-report-validation /
// evidence-regression / evidence-cases 改为在各命令处理函数内推迟动态导入。
// T010 起 evidence-reconcile 已按新契约自包含重写，不再依赖已删除导出与
// evidence-cases / evidence-attribution。T012 起 evidence-report-validation 已按
// 新契约自包含重写（无路径参数，不再依赖 evidence-compose 与已删除导出），改为
// 顶层静态导入。

const entryFileName = process.argv[1] ? path.basename(process.argv[1]) : "";
const commandNames = ["prepare", "capture", "validate", "reconcile", "validate-report"];

// 与 src/cli/cli.mjs 一致的参数解析惯例；命令与选项来自 contracts/review-evidence-cli.md。
const reviewOptionDefinitions = [
  { name: "Batch", aliases: ["batch"] },
  { name: "Report", aliases: ["report"] },
  { name: "Context", aliases: ["context"] },
  { name: "Draft", aliases: ["draft"] },
  { name: "Pointer", aliases: ["pointer"] },
  { name: "Commit", aliases: ["commit"] },
  { name: "Help", aliases: ["h", "help"], type: "boolean" },
];

// 指向必须已存在的输入文件的选项。
// T021：已移除废弃的 Root（--root）、RunId（--run-id）、Changes（--changes）
// 选项定义；仍传入这些旧选项时由解析器以 Unknown option 拒绝（退出码 2）。
const fileValuedOptions = new Set(["Report", "Context", "Draft"]);

const optionNameOf = (name) =>
  reviewOptionDefinitions.find((definition) => definition.name === name).aliases[0];

// 各命令的必填选项；可选选项以「可选」明确标注（契约中的 --commit）。
// capture 自 T008 起改为指针命令面：只接受 --report <file> --context <file>，不再
// 接受 --batch（输出目录改由 .wenlab/review-pointer.json 的 output 推导）；
// validate 自 T009 起改为只读指针命令面：无必填参数，只从命令启动目录定位 git
// 仓库、读取交接指针下的 batch/work.md（不再接受 --draft，与 prepare 相同）；
// reconcile 只接受可选 --commit <sha>，无必填参数：命令体从启动目录定位 git
// 仓库、读取固定指针 .wenlab/review-pointer.json，不再接受 --pointer；
// validate-report 自 T012 起无路径参数（不再接受 --draft），只从命令启动目录定位
// git 仓库、读取固定指针，只读校验对账留存绑定与审阅过程汇报字节
// （compose 已随 T011 移除，不再生成/校验 report.md / review-summary.md）。
const commandSpecs = new Map([
  ["prepare", { required: [], optional: [] }],
  ["capture", { required: ["Report", "Context"], optional: [] }],
  ["validate", { required: [], optional: [] }],
  ["reconcile", { required: [], optional: ["Commit"] }],
  ["validate-report", { required: [], optional: [] }],
]);

// 命令契约 review-evidence-cli.md 统一退出码语义。
// T021：退出码 0/1/2 文案与 review-evidence-cli.md 对齐，不再保留旧「常规接收」残余。
const exitCodeContract = {
  0: "该命令已完成。validate 通过只表示工作稿字段可进入对账，reconcile 通过只表示批次目录里已经留下 SHA。",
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
    "  validate        无路径参数；工作稿取指针下的 batch/work.md",
    "  reconcile       有必改项时另加 --commit <sha>",
    "  validate-report 无路径参数",
    "",
    "reconcile 无必改项时不得带 --commit。通用帮助：--help 或 -h。",
    "",
    "Exit codes (review-evidence-cli.md):",
    "  0  该命令已完成。validate 通过只表示工作稿字段可进入对账。reconcile 通过只表示 batch/ 里已经留下 SHA。",
    "  1  指针不合约定、工作稿仍有待填项、提交不是单父提交、必改文档没有出现在差异中、无必改项时却带了 --commit 或目标文档已有新差异。不覆盖已有的 reconcile.json。",
    "  2  输入或 git 读取失败，例如目标不是 git 仓库、输出目录无法创建、原稿缺失、SHA 无法解析或标识冲突。保留旧文件。不回落当前工作目录。",
  ].join("\n");
}

// 解析为绝对路径并核验为已存在的输入文件。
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

// 校验命令的必填与相关输入，返回命令执行上下文。
// T021：不再有 --root 目录解析。validate（T009）与 validate-report（T012）均无
// 路径参数（分别只读交接指针下的 batch/work.md 与对账留存绑定），直接返回上下文，
// 不在分发层校验输入文件存在性。
// capture（T008）只接受 --report/--context，两个输入文件已在上方按
// fileValuedOptions 校验存在性，输出目录改由交接指针推导，不在此校验。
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

// T019：注册 capture、validate、reconcile、validate-report 的命令体，
// 校验参数并传递模块返回的退出码（语义见 review-evidence-cli.md 的 exitCodeContract）。
// T011：accept、compose 与例外补核的命令分发已移除；这两个命令按未知命令拒绝。
async function runCommand(context) {
  const { command, options } = context;

  // T007：prepare 无路径参数；命令启动时所在目录就是被审位置。只从该目录定位
  // git 工作树并创建输出目录与 batch/，覆盖写入交接指针（evidence-batch 的
  // writeOutputPointer）。定位失败或目录/指针写入失败退出码 2，不创建任何目录。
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
    // T009：validate 无路径参数；只从命令启动目录用 locateWorktreeRoot 定位目标
    // git 仓库，再经 readOutputPointer 读取 .wenlab/review-pointer.json，只读校验
    // 指针所指输出目录下的 batch/work.md（条目、占位与来源；不读文档差异、不写
    // 对账留存、不创建或改写 reconcile.json）。不是 git 工作树 → 退出码 2；指针
    // 不合约定 → 退出码 1；工作稿仍有待填项 → 退出码 1。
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
    // T010：evidence-reconcile 已按新契约自包含重写。reconcile 无必填参数（不再
    // 接受 --pointer），从命令启动目录定位 git 仓库并读取固定指针，--commit 可选。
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

  // T012：validate-report 无路径参数，严格只读：只从命令启动目录定位 git 仓库，
  // 经 readOutputPointer 读取 .wenlab/review-pointer.json，只读校验输出目录
  // batch/ 的对账留存是否绑定工作稿版本与对账 SHA，并确认 audit-input.md 与
  // batch/original.md 仍是审阅技能写出的字节。失败时该轮不记为对账完成：
  // 保留 reconcile.json、把工作稿不打回，也不生成 report.md / review-summary.md。
  // T012 起命令体为顶层静态导入（模块已自包含重写，不再依赖 evidence-compose）。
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
    // 按 commandSpecs 对全部命令统一拒绝未声明选项。除 Help 与该命令
    // spec.required / spec.optional 声明的选项外，传入任何其他已定义选项（如给
    // capture 传 --draft、给 reconcile 传 --draft/--batch、给 validate 传 --commit 等）
    // 一律抛出 UsageError 并返回退出码 2；已移除的 --root / --run-id / --changes 不在
    // 选项定义中，由解析器以 Unknown option 拒绝（同样退出码 2）。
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
