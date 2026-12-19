// tests/test-review-evidence.mjs — T005（003-retain-case-evidence，Phase 3 / User Story 1 契约测试）
//
// 本文件是本阶段的红灯契约测试：先于 T007/T008 编写，把
// specs/003-retain-case-evidence/contracts/review-evidence-cli.md 与
// review-markdown.md 的「交接指针」「prepare」「capture」契约编码为可执行断言。
//
// 实现约束：
//   - 通过子进程运行 node ./src/review-evidence.mjs，不再导入已删除的旧导出
//     （validateHandoffPointer / resolveBatchDirFromDraft / BATCH_* /
//     writeBatchFile 等）；本文件也不导入 src/review/* 的任何模块，只依赖
//     Node.js 标准库与本仓库稳定的 tests/test-support.mjs。
//   - 断言只落在契约行为表面（退出码、产物文件存在性、路径与内容），因此
//     当前 prepare/capture 尚未按新契约实现时必然红灯，但测试本身可加载并
//     执行到断言，不会因为导入已删除导出而无法启动。
//
// 覆盖断言（T005 原文）：
//   1. 临时 git 仓库里，.wenlab/review-pointer.json 只接受
//      { "output": ".wenlab/wenlab-docs-audit/output-<yyyyMMddTHHmmss>" } 这种仓库
//      相对路径；绝对路径、额外字段（runId）与含 .. 被拒绝（退出码 1），且不改写
//      目标文档、不写输出目录。
//   2. 被审文档放在不属于任何 git 工作树的目录时，prepare 退出码为 2：失败后该
//      目录下没有新建 .wenlab/wenlab-docs-audit/，也不回落到当前工作目录或 wenlab
//      仓库去创建输出目录。
//   3. 审阅输出里 audit-input.md 的标题是「审阅报告汇总」，链接 batch/work.md，
//      且不重列问题全文；batch/original.md 与 batch/work.md 只含内容质量问题，
//      不含文章分类和过程汇报。使用固化的 tests/fixtures/review-evidence/
//      c2-original.md 与 c2-context.json。
//
// 临时目录策略（任务限定：临时目录只能用 .tmp/orchestration/t005-run/）：
//   - git 仓库场景建在 <repoRoot>/.tmp/orchestration/t005-run/ 下（嵌套 git 仓库
//     是合法工作树，git 发现层会取嵌套仓库自己的 .git）；
//   - 非 git 场景必须「不属于任何 git 工作树」，而 wenlab 工作树内的任何路径
//     （含 .tmp/）git rev-parse --is-inside-work-tree 都返回 true，因此该场景用
//     tests/test-support.mjs 的 createTempProject 放到操作系统临时目录，并在测试
//     前置断言里用 git rev-parse 复核。其余一次性脚本与手工验证文件仍只放
//     .tmp/orchestration/t005-run/。
//
// 运行：node ./tests/test-review-evidence.mjs
// 退出码：0 = 全部契约场景通过（US1 落地后应达到）；1 = 存在失败（当前预期红灯）。
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {
  assert,
  assertEqual,
  cleanupTempProject,
  createTempProject,
  repoRoot,
  run,
  writeFile,
} from "./test-support.mjs";

const REVIEW_EVIDENCE_CLI = path.join(repoRoot, "src", "review-evidence.mjs");
const FIXTURE_DIR = path.join(repoRoot, "tests", "fixtures", "review-evidence");
const ORIGINAL_FIXTURE = path.join(FIXTURE_DIR, "c2-original.md");
const CONTEXT_FIXTURE = path.join(FIXTURE_DIR, "c2-context.json");

/** 任务限定：本任务临时目录根。 */
const T005_RUN_ROOT = path.join(repoRoot, ".tmp", "orchestration", "t005-run");

/** 契约规定的输出目录仓库相对形式（.wenlab/wenlab-docs-audit/output-<yyyyMMddTHHmmss>）。 */
const OUTPUT_FORM = /^\.wenlab\/wenlab-docs-audit\/output-\d{8}T\d{6}$/;

/** 输出目录在仓库根下的相对目录名（前置 .tmp/ 段）。 */
const OUTPUT_RELATIVE_ROOT = ".wenlab/wenlab-docs-audit";

const results = [];

async function scenario(name, fn) {
  try {
    await fn();
    results.push({ name, status: "PASS" });
    console.log(`PASS: ${name}`);
  } catch (failure) {
    results.push({ name, status: "FAIL", failure });
    console.log(`FAIL: ${name}`);
    console.log(`      ${failure instanceof Error ? failure.message : String(failure)}`);
  }
}

async function fileExists(filePath) {
  try {
    await fs.stat(filePath);
    return true;
  } catch {
    return false;
  }
}

/**
 * 运行 review-evidence CLI（子进程）。cwd 传入被审文档所在目录，命令本身按契约
 * 只从目录推导目标 git 仓库，不依赖仓库根。
 */
async function runCli(args, { cwd = repoRoot } = {}) {
  return await run(process.execPath, [REVIEW_EVIDENCE_CLI, ...args], { cwd });
}

/** 取 CLI 输出首行有效内容，用于在断言消息中给出可定位诊断。 */
function cliDetail(result) {
  const combined = `${result.stdout}\n${result.stderr}`.trim();
  const first = combined
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line !== "");
  const detail = first ?? "(无输出)";
  return detail.length > 220 ? `${detail.slice(0, 220)}…` : detail;
}

/** 判断目录是否属于任意 git 工作树；git 不可用或返回非 true 都视为「不属于」。 */
async function isInsideGitWorkTree(dir) {
  const result = await run("git", ["rev-parse", "--is-inside-work-tree"], { cwd: dir });
  if (result.code !== 0) {
    return false;
  }
  return result.stdout.trim() === "true";
}

/** 创建并返回一个可用的临时 git 仓库（本地提交所需配置一并写好）。 */
async function makeTempRepo(label) {
  const id = crypto.randomUUID().replaceAll("-", "");
  const repoDir = path.join(T005_RUN_ROOT, `${label}-${id}`);
  await fs.mkdir(repoDir, { recursive: true });
  const init = await run("git", ["init", "-q"], { cwd: repoDir });
  assertEqual(init.code, 0, `git init 失败：${init.stderr}`);
  await run("git", ["config", "user.name", "wenlab-t005"], { cwd: repoDir });
  await run("git", ["config", "user.email", "wenlab-t005@example.com"], { cwd: repoDir });
  return repoDir;
}

/** 在仓库内写一个文件并做初始提交，使仓库有可解析的 HEAD。 */
async function commitStarterFile(repoDir, relativePath, contents) {
  await writeFile(path.join(repoDir, relativePath), contents);
  await run("git", ["add", "-A"], { cwd: repoDir });
  const commit = await run("git", ["commit", "-q", "-m", "t005 initial"], { cwd: repoDir });
  assertEqual(commit.code, 0, `初始提交失败：${commit.stderr}`);
}

/** 读取交接指针并把 output 解析为仓库内绝对路径；指针缺失时返回 null。 */
async function readPointerOutputDir(repoDir) {
  const pointerPath = path.join(repoDir, ".wenlab", "review-pointer.json");
  if (!(await fileExists(pointerPath))) {
    return null;
  }
  const parsed = JSON.parse((await fs.readFile(pointerPath, "utf8")).replace(/^\uFEFF/, ""));
  if (!parsed || typeof parsed.output !== "string") {
    return null;
  }
  return path.join(repoDir, parsed.output.split("/").join(path.sep));
}

// ---------------------------------------------------------------------------
// 契约场景
// ---------------------------------------------------------------------------

const cleanups = [];

try {
  await fs.mkdir(T005_RUN_ROOT, { recursive: true });

  // 场景 1a：prepare 在临时 git 仓库写出只含 output 的仓库相对指针。
  await scenario(
    "指针契约（T005）：prepare 在临时 git 仓库写出的 .wenlab/review-pointer.json 只接受 { output: 仓库相对路径 }",
    async () => {
      const repo = await makeTempRepo("pointer-valid");
      cleanups.push(repo);
      await commitStarterFile(repo, "docs/sample.md", "# 示例目标文档\n");

      const prepare = await runCli(["prepare"], { cwd: repo });
      assertEqual(
        prepare.code,
        0,
        `prepare 必须完成并退出 0，实际 ${prepare.code}（${cliDetail(prepare)}）`
      );

      const pointerPath = path.join(repo, ".wenlab", "review-pointer.json");
      assert(await fileExists(pointerPath), "prepare 必须写出 .wenlab/review-pointer.json");
      const pointerText = (await fs.readFile(pointerPath, "utf8")).replace(/^\uFEFF/, "");
      let parsed;
      try {
        parsed = JSON.parse(pointerText);
      } catch (failure) {
        throw new Error(`指针必须是合法 JSON（${failure.message}）：${pointerText}`);
      }
      assertEqual(
        Object.keys(parsed).join(","),
        "output",
        `指针唯一字段必须是 output，实际字段 ${Object.keys(parsed).join(",")}`
      );
      const output = parsed.output;
      assert(
        typeof output === "string" && OUTPUT_FORM.test(output),
        `output 必须是 .wenlab/wenlab-docs-audit/output-<yyyyMMddTHHmmss> 仓库相对路径，实际 ${JSON.stringify(output)}`
      );

      const outputDir = await readPointerOutputDir(repo);
      assert(outputDir !== null, "指针 output 必须能解析为仓库内绝对路径");
      assert(
        await fileExists(path.join(outputDir, "batch")),
        `prepare 必须创建输出目录的 batch/ 子目录：${outputDir}`
      );
    }
  );

  // 场景 1b：绝对路径、额外字段（runId）、含 .. 的指针被拒绝，退出码 1，
  // 且不改写目标文档、不写输出目录、不改写指针本身。
  await scenario(
    "指针契约（T005）：绝对路径、额外字段、含 .. 的 output 被拒绝（退出码 1），不改写目标文档也不写输出目录",
    async () => {
      const repo = await makeTempRepo("pointer-invalid");
      cleanups.push(repo);
      const targetRel = "docs/document.md";
      const targetBytes = Buffer.from("# 审阅目标文档\n\n本轮捕获不得改写本文件。\n", "utf8");
      await commitStarterFile(repo, targetRel, targetBytes.toString("utf8"));

      const invalidPointers = [
        { name: "绝对路径", value: { output: "D:/tmp/wenlab-docs-audit/output-20261218T101500" } },
        {
          name: "额外字段 runId",
          value: { output: ".wenlab/wenlab-docs-audit/output-20261218T101500", runId: "run-1" },
        },
        { name: "含 ..", value: { output: "../wenlab-docs-audit/output-20261218T101500" } },
      ];
      for (const invalid of invalidPointers) {
        const pointerPath = path.join(repo, ".wenlab", "review-pointer.json");
        const pointerText = `${JSON.stringify(invalid.value, null, 2)}\n`;
        await writeFile(pointerPath, pointerText);

        const result = await runCli(
          ["capture", "--report", ORIGINAL_FIXTURE, "--context", CONTEXT_FIXTURE],
          { cwd: repo }
        );
        assertEqual(
          result.code,
          1,
          `${invalid.name} 指针必须被拒绝并退出 1，实际 ${result.code}（${cliDetail(result)}）`
        );
        const after = await fs.readFile(path.join(repo, targetRel));
        assert(after.equals(targetBytes), `${invalid.name}：捕获失败不得改写目标文档`);
        assert(
          (await fileExists(pointerPath)) &&
            (await fs.readFile(pointerPath, "utf8")) === pointerText,
          `${invalid.name}：捕获失败不得改写指针`
        );
        assert(
          !(await fileExists(path.join(repo, OUTPUT_RELATIVE_ROOT))),
          `${invalid.name}：捕获失败不得创建输出目录`
        );
      }
    }
  );

  // 场景 2：被审文档不在任何 git 工作树时，prepare 退出码 2，不创建输出目录，
  // 不回落到当前工作目录或 wenlab 仓库。
  await scenario(
    "非 git 目标（T005）：被审文档不在任何 git 工作树时 prepare 退出码 2，不创建输出目录也不回落工作目录",
    async () => {
      const temp = await createTempProject("t005-nongit");
      cleanups.push({ kind: "temp", project: temp.project, prefix: "t005-nongit", id: temp.id });
      // 测试前提：先用 git rev-parse 复核该目录不属于任何 git 工作树。
      assertEqual(
        await isInsideGitWorkTree(temp.project),
        false,
        "测试前提：非 git 目录必须不属于任何 git 工作树"
      );
      await writeFile(path.join(temp.project, "AGENTS.md"), "# 被审文档\n");

      // 记录 wenlab 仓库既有输出目录集合，用于检测「回落到 wenlab 仓库」。
      const wenlabAuditRoot = path.join(repoRoot, OUTPUT_RELATIVE_ROOT);
      const beforeEntries = await fs.readdir(wenlabAuditRoot).catch(() => null);

      const result = await runCli(["prepare"], { cwd: temp.project });
      assertEqual(
        result.code,
        2,
        `prepare 在非 git 目录必须退出 2，实际 ${result.code}（${cliDetail(result)}）`
      );

      assert(
        !(await fileExists(path.join(temp.project, OUTPUT_RELATIVE_ROOT))),
        "失败后目标目录下不得新建 .wenlab/wenlab-docs-audit/"
      );
      assert(
        !(await fileExists(path.join(temp.project, ".wenlab", "review-pointer.json"))),
        "失败后不得在目标目录写交接指针"
      );
      const afterEntries = await fs.readdir(wenlabAuditRoot).catch(() => null);
      if (beforeEntries === null) {
        assert(afterEntries === null, "不得回落到 wenlab 仓库创建输出目录");
      } else {
        const gained = (afterEntries ?? []).filter(
          (entry) => /^output-\d{8}T\d{6}$/.test(entry) && !beforeEntries.includes(entry)
        );
        assertEqual(
          gained.length,
          0,
          `不得回落到 wenlab 仓库新建输出目录（本次新增：${gained.join("、") || "无"}）`
        );
      }
    }
  );

  // 场景 3：审阅输出契约——audit-input.md 的标题与链接、batch/original.md 与
  // batch/work.md 只含内容质量问题。audit-input.md 由审阅技能写入（T013），
  // 测试按 contracts/review-markdown.md 的形态模拟这一步，capture 的 batch 产物
  // 由 CLI 读取指针写入。
  await scenario(
    "审阅输出（T005）：audit-input.md 标题为「审阅报告汇总」并链接 batch/work.md 且不重列问题全文，batch 只含内容质量问题",
    async () => {
      const repo = await makeTempRepo("output-contract");
      cleanups.push(repo);
      await commitStarterFile(
        repo,
        "AGENTS.md",
        "# wenlab\n\n高频验证入口见专项验证指南；不在此列按子系统分支的低频测试步骤。\n"
      );

      const prepare = await runCli(["prepare"], { cwd: repo });
      assertEqual(
        prepare.code,
        0,
        `prepare 必须完成并退出 0，实际 ${prepare.code}（${cliDetail(prepare)}）`
      );
      const outputDir = await readPointerOutputDir(repo);
      assert(outputDir !== null, "prepare 必须写出可解析的交接指针");

      // 审阅技能在图 2 节写出的 audit-input.md（contracts/review-markdown.md）：
      // 标题为「审阅报告汇总」，记录审阅范围、文章分类、适用规范、执行状态、
      // 覆盖与结论，链接 batch/work.md，不重列 C2 问题全文。
      const auditInput = [
        "# 审阅报告汇总",
        "",
        "- 审阅范围：AGENTS.md",
        "- 文章分类：当前有效文档",
        "- 适用规范：docs/rules/l1/通用写作规范.md、docs/rules/l1/当前有效文档写作规范.md、docs/rules/l2/AGENTSmd写作规范.md",
        "- 执行状态：已完成内容质量审阅",
        "- 覆盖：已审 1 条，未完成 0 条",
        "- 结论：存在内容质量问题，详见 [batch/work.md](batch/work.md)。",
        "",
      ].join("\n");
      await writeFile(path.join(outputDir, "audit-input.md"), auditInput);

      // capture 读取指针，在 batch/ 写入 original.md、work.md，并把上下文写入 audit-input.md。
      const capture = await runCli(
        ["capture", "--report", ORIGINAL_FIXTURE, "--context", CONTEXT_FIXTURE],
        { cwd: repo }
      );
      assertEqual(
        capture.code,
        0,
        `capture 必须读取指针并完成，退出 0，实际 ${capture.code}（${cliDetail(capture)}）`
      );

      const auditText = await fs.readFile(path.join(outputDir, "audit-input.md"), "utf8");
      const firstHeading = auditText.split(/\r?\n/).find((line) => /^#{1,6}\s+/.test(line)) ?? "";
      assert(
        firstHeading.includes("审阅报告汇总"),
        `audit-input.md 标题必须为「审阅报告汇总」，实际首标题 ${JSON.stringify(firstHeading)}`
      );
      assert(auditText.includes("batch/work.md"), "audit-input.md 必须链接 batch/work.md");
      assert(
        !auditText.includes("验证章节包含过多低频、按子系统分支的测试步骤"),
        "audit-input.md 不得重列问题全文"
      );

      // batch/original.md：原始快照保持问题稿字节，只含内容质量问题。
      const originalPath = path.join(outputDir, "batch", "original.md");
      assert(await fileExists(originalPath), "capture 必须写入 batch/original.md");
      const originalBytes = await fs.readFile(originalPath);
      const fixtureBytes = await fs.readFile(ORIGINAL_FIXTURE);
      assert(
        originalBytes.equals(fixtureBytes),
        "batch/original.md 必须保持原始问题稿字节（c2-original.md 固化快照）"
      );
      const originalText = originalBytes.toString("utf8");
      assert(!originalText.includes("文章分类"), "batch/original.md 不得含文章分类");
      assert(!originalText.includes("过程汇报"), "batch/original.md 不得含过程汇报");

      // batch/work.md：同一批问题并附加人工字段，只含内容质量问题。
      const workPath = path.join(outputDir, "batch", "work.md");
      assert(await fileExists(workPath), "capture 必须写入 batch/work.md");
      const workText = await fs.readFile(workPath, "utf8");
      assert(
        workText.includes("验证章节包含过多低频、按子系统分支的测试步骤"),
        "batch/work.md 必须包含同一批内容质量问题"
      );
      assert(workText.includes("人工复核"), "batch/work.md 必须附加人工复核字段");
      assert(!workText.includes("文章分类"), "batch/work.md 不得含文章分类");
      assert(!workText.includes("过程汇报"), "batch/work.md 不得含过程汇报");
      assert(!workText.includes("C2. P1 —"), "batch/work.md 按契约省略旧标题中的严重度 P1");

      const capturedAudit = await fs.readFile(path.join(outputDir, "audit-input.md"), "utf8");
      assert(
        capturedAudit.includes("## 审阅上下文"),
        "capture 必须把审阅上下文写入 audit-input.md"
      );
      assert(capturedAudit.includes("复核 SHA"), "audit-input.md 必须记录复核 SHA");
      assert(
        !(await fileExists(path.join(outputDir, "batch", "context.json"))),
        "capture 不得再写入 batch/context.json"
      );
    }
  );

  // 场景 4：采集输入不得放在被审仓库的 .wenlab/wenlab-docs-audit/ 内。
  await scenario(
    "采集输入路径：--report 或 --context 位于 .wenlab/wenlab-docs-audit/ 时 capture 退出码 2，不写批次产物",
    async () => {
      const repo = await makeTempRepo("capture-input-path");
      cleanups.push(repo);
      await commitStarterFile(repo, "docs/sample.md", "# 示例目标文档\n");

      const prepare = await runCli(["prepare"], { cwd: repo });
      assertEqual(
        prepare.code,
        0,
        `prepare 必须完成并退出 0，实际 ${prepare.code}（${cliDetail(prepare)}）`
      );
      const outputDir = await readPointerOutputDir(repo);
      assert(outputDir !== null, "prepare 必须写出可解析的交接指针");

      const scratchRoot = path.join(repo, ".wenlab", "wenlab-docs-audit");
      const misplacedReport = path.join(scratchRoot, "content-misplaced.md");
      const misplacedContext = path.join(scratchRoot, "context-misplaced.json");
      await fs.copyFile(ORIGINAL_FIXTURE, misplacedReport);
      await fs.copyFile(CONTEXT_FIXTURE, misplacedContext);

      const reportInside = await runCli(
        ["capture", "--report", misplacedReport, "--context", CONTEXT_FIXTURE],
        { cwd: repo }
      );
      assertEqual(
        reportInside.code,
        2,
        `--report 位于 .wenlab/wenlab-docs-audit/ 时必须退出 2，实际 ${reportInside.code}（${cliDetail(reportInside)}）`
      );

      const contextInside = await runCli(
        ["capture", "--report", ORIGINAL_FIXTURE, "--context", misplacedContext],
        { cwd: repo }
      );
      assertEqual(
        contextInside.code,
        2,
        `--context 位于 .wenlab/wenlab-docs-audit/ 时必须退出 2，实际 ${contextInside.code}（${cliDetail(contextInside)}）`
      );

      assert(
        !(await fileExists(path.join(outputDir, "batch", "original.md"))),
        "采集输入路径被拒绝时不得写入 batch/original.md"
      );
      assert(
        !(await fileExists(path.join(outputDir, "batch", "work.md"))),
        "采集输入路径被拒绝时不得写入 batch/work.md"
      );
      assert(
        !(await fileExists(path.join(outputDir, "batch", "context.json"))),
        "采集输入路径被拒绝时不得写入 batch/context.json"
      );
      assert(
        !(await fileExists(path.join(outputDir, "audit-input.md"))),
        "采集输入路径被拒绝时不得写入 audit-input.md"
      );
    }
  );
} finally {
  for (const entry of cleanups) {
    if (typeof entry === "string") {
      await fs.rm(entry, { recursive: true, force: true });
    } else if (entry && entry.kind === "temp") {
      await cleanupTempProject(entry.project, entry.prefix, entry.id);
    }
  }
  await fs.rm(T005_RUN_ROOT, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// 汇总与退出码
// ---------------------------------------------------------------------------

const passed = results.filter((result) => result.status === "PASS").length;
const failed = results.filter((result) => result.status === "FAIL");
console.log(`\n契约测试汇总：PASS ${passed}，FAIL ${failed.length}`);
if (failed.length > 0) {
  console.log(
    "以下场景失败，说明 T005 契约行为尚未满足（prepare/capture 未按 review-evidence-cli.md 实现）：预期红灯。"
  );
  for (const failure of failed) {
    console.log(`  - ${failure.name}`);
  }
  process.exitCode = 1;
} else {
  console.log("全部 T005 契约场景通过。");
  process.exitCode = 0;
}
