// Task T021（specs/003-retain-case-evidence，Phase 6 收尾）：validate-report 契约测试。
//
// 说明：T011/T012 起 compose 已从命令面移除，不再生成 report.md / review-summary.md；
// evidence-store 已按输出目录原语重写（BATCH_* / readBatchFile / writeBatchFile /
// resolveBatchDirFromDraft 等旧导出已删除）。本文件因此不再导入
// src/review/evidence-compose.mjs，改为通过 CLI 子进程（node ./src/review-evidence.mjs）
// 覆盖当前 validate-report 契约：
//   - 无路径参数，只从命令启动目录定位 git 仓库并读取固定指针
//     .wenlab/review-pointer.json；
//   - 只读校验 batch/reconcile.json 的对账留存是否绑定工作稿版本（workDigest）与
//     对账 SHA（commit 为非空完整 SHA），并核对 batch/original.md 的
//     originalDigest 与 audit-input.md 的标题（「审阅报告汇总」）与 batch/work.md
//     链接；
//   - 失败时该轮不记为对账完成：已有 reconcile.json 保留原字节，工作稿不打回；
//   - 不生成 report.md / review-summary.md，不导入已删除的 compose。
//
// 退出码沿用 contracts/review-evidence-cli.md 语义：
//   0  = 对账留存绑定全部成立；
//   1  = 指针不合约定、对账留存缺失/不可解析、任一绑定失败（workDigest /
//       commit / originalDigest）、audit-input.md 缺失或标题/链接不符，或
//       work.md / original.md 在调用后被改写；
//   2  = 目标不是 git 工作树或读取输出目录文件失败。
//
// 运行：node ./tests/test-review-report.mjs
// 退出码：0 = 全部契约场景通过。
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { extractDocumentPath } from "../src/review/evidence-reconcile.mjs";

import { assert, assertEqual, repoRoot, run, writeFile } from "./test-support.mjs";

const REVIEW_EVIDENCE_CLI = path.join(repoRoot, "src", "review-evidence.mjs");
const REVIEW_REVISION_CLI = path.join(repoRoot, "src", "review-revision.mjs");

/** 任务限定：本测试临时目录根（.tmp 已在根 .gitignore 中）。 */
const TEST_RUN_ROOT = path.join(repoRoot, ".tmp", "orchestration", "t021-report-run");

const OUTPUT_FORM = /^\.wenlab\/wenlab-docs-audit\/output-\d{8}T\d{6}$/;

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

async function readText(target) {
  return await fs.readFile(target, "utf8");
}

async function bytesOf(target) {
  return await fs.readFile(target);
}

async function runCli(entry, args, { cwd = repoRoot } = {}) {
  return await run(process.execPath, [entry, ...args], { cwd });
}

function cliDetail(result) {
  const combined = `${result.stdout}\n${result.stderr}`.trim();
  const first = combined
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line !== "");
  return first ?? "(无输出)";
}

async function isInsideGitWorkTree(dir) {
  const result = await run("git", ["rev-parse", "--is-inside-work-tree"], { cwd: dir });
  return result.code === 0 && result.stdout.trim() === "true";
}

/** 创建并返回一个可用的临时 git 仓库（含初始提交）。 */
async function makeTempRepo(label) {
  const id = crypto.randomUUID().replaceAll("-", "");
  const repoDir = path.join(TEST_RUN_ROOT, `${label}-${id}`);
  await fs.mkdir(repoDir, { recursive: true });
  const init = await run("git", ["init", "-q"], { cwd: repoDir });
  assertEqual(init.code, 0, `git init 失败：${init.stderr}`);
  await run("git", ["config", "user.name", "wenlab-t021-report"], { cwd: repoDir });
  await run("git", ["config", "user.email", "wenlab-t021-report@example.com"], { cwd: repoDir });
  return repoDir;
}

async function commitAll(repoDir, message) {
  const add = await run("git", ["add", "-A"], { cwd: repoDir });
  assertEqual(add.code, 0, `git add 失败：${add.stderr}`);
  const commit = await run("git", ["commit", "-q", "-m", message], { cwd: repoDir });
  assertEqual(commit.code, 0, `git commit 失败：${commit.stderr}`);
  const rev = await run("git", ["rev-parse", "HEAD"], { cwd: repoDir });
  assertEqual(rev.code, 0, `git rev-parse 失败：${rev.stderr}`);
  return rev.stdout.trim();
}

/** 读取当前指针 output 并解析为仓库内绝对路径；指针缺失时返回 null。 */
async function pointerOutputDir(repoDir) {
  const pointerPath = path.join(repoDir, ".wenlab", "review-pointer.json");
  if (!(await fileExists(pointerPath))) {
    return null;
  }
  const parsed = JSON.parse((await readText(pointerPath)).replace(/^\uFEFF/, ""));
  if (!parsed || typeof parsed.output !== "string") {
    return null;
  }
  return path.join(repoDir, parsed.output.split("/").join(path.sep));
}

async function prepareBatch(repoDir, reportPath, contextPath) {
  const prepare = await runCli(REVIEW_EVIDENCE_CLI, ["prepare"], { cwd: repoDir });
  assertEqual(prepare.code, 0, `prepare 失败：${cliDetail(prepare)}`);
  const outputDir = await pointerOutputDir(repoDir);
  assert(outputDir !== null, "prepare 后指针必须可解析");
  const capture = await runCli(
    REVIEW_EVIDENCE_CLI,
    ["capture", "--report", reportPath, "--context", contextPath],
    { cwd: repoDir }
  );
  assertEqual(capture.code, 0, `capture 失败：${cliDetail(capture)}`);
  return outputDir;
}

async function writeAuditInput(outputDir, overrides = {}) {
  const lines = [
    "# 审阅报告汇总",
    "",
    "- 审阅范围：AGENTS.md",
    "- 文章分类：当前有效文档",
    "- 适用规范：docs/rules/l1/通用写作规范.md、docs/rules/l2/AGENTSmd写作规范.md",
    "- 执行状态：已完成内容质量审阅",
    "- 覆盖：已审 1 条，未完成 0 条",
    "- 结论：存在内容质量问题，详见 [batch/work.md](batch/work.md)。",
    "",
  ];
  if (overrides.title) {
    lines[0] = overrides.title;
  }
  if (overrides.noWorkLink) {
    lines[lines.length - 2] = "- 结论：存在内容质量问题，详见 batch/work.md。";
  }
  if (overrides.customLink) {
    lines[lines.length - 2] = overrides.customLink;
  }
  const auditPath = path.join(outputDir, "audit-input.md");
  let preserved = "";
  try {
    const existing = await readText(auditPath);
    const marker = existing.indexOf("## 审阅上下文");
    if (marker >= 0) {
      preserved = `\n${existing.slice(marker).trimEnd()}\n`;
    }
  } catch {
    preserved = "";
  }
  await writeFile(auditPath, `${lines.join("\n")}${preserved}`);
}

/** 把工作稿全部条目的人工复核填为指定值，人工说明留空。 */
async function fillWork(workPath, reviewValue) {
  let text = await readText(workPath);
  text = text
    .replaceAll(
      "   - 人工复核：/*确认缺陷｜确认误报｜确认漏报｜证据不足｜范围外*/",
      `   - 人工复核：${reviewValue}`
    )
    .replaceAll(
      "   - 人工说明：/*改写、移除、补充、判为重复或暂缓时说明原因；保留原项可留空*/",
      "   - 人工说明："
    );
  await writeFile(workPath, text);
}

const ORIGINAL_C2 = [
  "C2. P1 — 验证章节包含过多低频、按子系统分支的测试步骤。",
  "   - 位置：",
  "     [AGENTS.md:1-5](file:///D:/tmp/repo/AGENTS.md#1)",
  "   - 判定依据：",
  "     docs/rules/l2/AGENTSmd写作规范.md R9",
  "     「应当：只把项目最底层、最高频的约束写进 `AGENTS.md`。不要写那些低频或步骤较多的流程。」",
  "   - 判定证据：",
  "     按子系统分支列出低频频测试步骤。",
  "   - 修订建议：保留高频验证入口并链接专项验证指南。",
  "",
].join("\n");

const CONTEXT =
  JSON.stringify(
    {
      project: "wenlab-t021-report",
      models: {
        dispatch: { model: "gpt-6-luna", agent: "codex", status: "dispatch-evidence-only" },
        runtime: { model: "runtime-review-test", thinking: "high" },
      },
    },
    null,
    2
  ) + "\n";

const AGENTS_AUDITED = [
  "# wenlab",
  "",
  "## 验证",
  "",
  "修改文档后请按子系统分支运行下列低频频测试步骤（每个子系统一段）。",
  "",
].join("\n");

const AGENTS_FIXED = [
  "# wenlab",
  "",
  "## 验证",
  "",
  "修改文档后运行高频验证入口，详见专项验证指南的子系统分支测试步骤。",
  "",
].join("\n");

const cleanups = [];

try {
  await fs.rm(TEST_RUN_ROOT, { recursive: true, force: true });
  await fs.mkdir(TEST_RUN_ROOT, { recursive: true });
  const reportPath = path.join(TEST_RUN_ROOT, "report-c2.md");
  const contextPath = path.join(TEST_RUN_ROOT, "context.json");
  await writeFile(reportPath, ORIGINAL_C2);
  await writeFile(contextPath, CONTEXT);

  await scenario("修订交接：冻结基线、隔离手动修改并按确认版本提交", async () => {
    const repoDir = await makeTempRepo("revision-handoff");
    cleanups.push(repoDir);
    const target = path.join(repoDir, "AGENTS.md");
    const unrelated = path.join(repoDir, "unrelated.md");
    await writeFile(target, "# Audit\n\nOriginal text.\n");
    await writeFile(unrelated, "# Unrelated\n");
    await commitAll(repoDir, "audited state");
    const outputDir = await prepareBatch(repoDir, reportPath, contextPath);
    await writeAuditInput(outputDir);
    await fillWork(path.join(outputDir, "batch", "work.md"), "确认缺陷");
    const revise = (args) => runCli(REVIEW_REVISION_CLI, args, { cwd: repoDir });

    await writeFile(unrelated, "# Staged unrelated text\n");
    assertEqual((await run("git", ["add", "--", "unrelated.md"], { cwd: repoDir })).code, 0);
    const before = await revise(["start"]);
    assertEqual(before.code, 0, cliDetail(before));
    const plan = JSON.parse(before.stdout);
    assertEqual(plan.items[0].documents[0], "AGENTS.md");
    await writeFile(target, "# Audit\n\nAgent revision.\n\nAgent retained paragraph.\n");
    const baseline = await revise(["baseline"]);
    assertEqual(baseline.code, 0, cliDetail(baseline));
    const baselinePath = path.join(outputDir, "batch", "revision-baseline.diff");
    const baselineBytes = await bytesOf(baselinePath);

    await writeFile(target, "# Audit\n\nUser revision.\n\nAgent retained paragraph.\n");
    assertEqual((await revise(["baseline"])).code, 1, "不得用人工修订覆盖已有基线");
    assert((await bytesOf(baselinePath)).equals(baselineBytes), "基线必须保留原始内容");
    const compared = await revise(["compare"]);
    assertEqual(compared.code, 0, cliDetail(compared));
    const result = JSON.parse(compared.stdout);
    assertEqual(result.items[0].itemId, plan.items[0].itemId);
    assertEqual(result.manualDocuments.join(","), "AGENTS.md");
    assertEqual(result.documents.join(","), "AGENTS.md");
    const manual = await readText(result.manualDiff);
    assert(manual.includes("-Agent revision.\n+User revision."), "只从 Agent 基线计算手动修改");
    assert(
      !/Original text|Agent retained paragraph|unrelated\.md/.test(manual),
      "不得保存无关内容"
    );

    const committed = await run(
      "git",
      ["commit", "-q", "--only", "-m", "confirmed review edits", "--", "AGENTS.md"],
      { cwd: repoDir }
    );
    assertEqual(committed.code, 0, committed.stderr);
    const sha = (await run("git", ["rev-parse", "HEAD"], { cwd: repoDir })).stdout.trim();
    const verified = await revise(["verify", sha]);
    assertEqual(verified.code, 0, cliDetail(verified));
    const staged = await run("git", ["diff", "--cached", "--name-only"], { cwd: repoDir });
    assertEqual(staged.stdout.trim(), "unrelated.md", "无关的暂存内容继续由维护者处理");
    const reconciliation = await runCli(REVIEW_EVIDENCE_CLI, ["reconcile", "--commit", sha], {
      cwd: repoDir,
    });
    assertEqual(reconciliation.code, 0, cliDetail(reconciliation));
    const validation = await runCli(REVIEW_EVIDENCE_CLI, ["validate-report"], { cwd: repoDir });
    assertEqual(validation.code, 0, cliDetail(validation));
  });

  await scenario("修订交接：无必改项时保留空差异并完成无提交对账", async () => {
    const repoDir = await makeTempRepo("revision-no-required");
    cleanups.push(repoDir);
    await writeFile(path.join(repoDir, "AGENTS.md"), AGENTS_AUDITED);
    const head = await commitAll(repoDir, "audited state");
    const outputDir = await prepareBatch(repoDir, reportPath, contextPath);
    await writeAuditInput(outputDir);
    await fillWork(path.join(outputDir, "batch", "work.md"), "确认误报");

    for (const command of ["start", "baseline", "compare"]) {
      const result = await runCli(REVIEW_REVISION_CLI, [command], { cwd: repoDir });
      assertEqual(result.code, 0, cliDetail(result));
    }
    for (const file of ["revision-baseline.diff", "manual-edits.diff"]) {
      assertEqual(await readText(path.join(outputDir, "batch", file)), "", "无修改时保留空差异");
    }
    const reconciliation = await runCli(REVIEW_EVIDENCE_CLI, ["reconcile"], { cwd: repoDir });
    assertEqual(reconciliation.code, 0, cliDetail(reconciliation));
    const record = JSON.parse(await readText(path.join(outputDir, "batch", "reconcile.json")));
    assertEqual(record.commit, head, "无提交分支须绑定原复核 SHA");
  });

  await scenario("确认漏报按人工复核判定为必改项，不看人工说明", async () => {
    const repoDir = await makeTempRepo("confirmed-miss");
    cleanups.push(repoDir);
    await writeFile(path.join(repoDir, "AGENTS.md"), AGENTS_AUDITED);
    await commitAll(repoDir, "audited state");
    const outputDir = await prepareBatch(repoDir, reportPath, contextPath);
    await writeAuditInput(outputDir);
    const workPath = path.join(outputDir, "batch", "work.md");
    await fillWork(workPath, "确认漏报");
    const work = await readText(workPath);
    await writeFile(workPath, work.replace("   - 人工说明：", "   - 人工说明：这不是误报。"));

    const validation = await runCli(REVIEW_EVIDENCE_CLI, ["validate"], { cwd: repoDir });
    assertEqual(validation.code, 0, `确认漏报应通过校验：${cliDetail(validation)}`);

    const start = await runCli(REVIEW_REVISION_CLI, ["start"], { cwd: repoDir });
    assertEqual(start.code, 0, cliDetail(start));
    const plan = JSON.parse(start.stdout);
    assertEqual(plan.items.length, 1, "确认漏报须列为必改项");
    assertEqual(plan.items[0].documents[0], "AGENTS.md");
    assert(
      !(await fileExists(path.join(outputDir, "batch", "revision-plan.json"))),
      "修订开始不得再写 revision-plan.json"
    );

    const reconcile = await runCli(REVIEW_EVIDENCE_CLI, ["reconcile"], { cwd: repoDir });
    assertEqual(reconcile.code, 1, `确认漏报无提交时 reconcile 应退出 1：${cliDetail(reconcile)}`);
  });

  // ── 场景 1：完整链路（真实提交、确认缺陷、对账）→ validate-report 退出 0；
  //    不生成 report.md / review-summary.md；validate-report 严格只读。 ──
  await scenario(
    "validate-report（T021）：完整对账链路后退出 0，无 report.md/review-summary.md，命令只读",
    async () => {
      const repoDir = await makeTempRepo("valid");
      cleanups.push(repoDir);
      await writeFile(path.join(repoDir, "AGENTS.md"), AGENTS_AUDITED);
      const base = await commitAll(repoDir, "audited state");
      await writeFile(path.join(repoDir, "AGENTS.md"), AGENTS_FIXED);
      const fix = await commitAll(repoDir, "fix AGENTS.md");

      const outputDir = await prepareBatch(repoDir, reportPath, contextPath);
      await writeAuditInput(outputDir);

      const workPath = path.join(outputDir, "batch", "work.md");
      const work = await readText(workPath);
      const originalLocation = "[AGENTS.md:1-5](file:///D:/tmp/repo/AGENTS.md#1)";
      assert(work.includes(originalLocation), "链接文字须保留行号范围，链接目标须使用起始行");
      assert(!work.includes("模型来源："), "新工作稿的问题项不显示模型来源");
      const targetUrl = pathToFileURL(path.join(repoDir, "docs", "guide.md"));
      targetUrl.hash = "25";
      assertEqual(
        extractDocumentPath(targetUrl.href, repoDir),
        "docs/guide.md",
        "只用文件 URL 时也须忽略行号"
      );

      // 未填占位 → validate 1；填写确认缺陷后 → 0。
      const beforeFill = await runCli(REVIEW_EVIDENCE_CLI, ["validate"], { cwd: repoDir });
      assertEqual(beforeFill.code, 1, `未填占位 validate 应退出 1：${cliDetail(beforeFill)}`);
      await fillWork(workPath, "确认缺陷");
      const renumberedLocation = "[AGENTS.md:2-6](file:///D:/tmp/repo/AGENTS.md#2)";
      const renumberedWork = (await readText(workPath)).replace(
        originalLocation,
        renumberedLocation
      );
      await writeFile(workPath, renumberedWork);
      const afterFill = await runCli(REVIEW_EVIDENCE_CLI, ["validate"], { cwd: repoDir });
      assertEqual(afterFill.code, 0, `仅修改行号时可留空人工说明：${cliDetail(afterFill)}`);

      const differentTarget = renumberedLocation.replace("/repo/AGENTS.md", "/repo/OTHER.md");
      await writeFile(workPath, renumberedWork.replace(renumberedLocation, differentTarget));
      const afterTargetChange = await runCli(REVIEW_EVIDENCE_CLI, ["validate"], { cwd: repoDir });
      assertEqual(afterTargetChange.code, 1, "更换链接目标文件后仍须填写人工说明");
      assert(
        `${afterTargetChange.stdout}\n${afterTargetChange.stderr}`.includes("EXPLANATION_REQUIRED"),
        "须报告人工说明必填"
      );
      await writeFile(workPath, renumberedWork);

      const reconcile = await runCli(REVIEW_EVIDENCE_CLI, ["reconcile", "--commit", fix], {
        cwd: repoDir,
      });
      assertEqual(reconcile.code, 0, `reconcile 应退出 0：${cliDetail(reconcile)}`);
      assert(
        await fileExists(path.join(outputDir, "batch", "reconcile.json")),
        "reconcile 必须写出 reconcile.json"
      );
      const reconcileRecord = JSON.parse(
        await readText(path.join(outputDir, "batch", "reconcile.json"))
      );
      assert(
        !Object.prototype.hasOwnProperty.call(reconcileRecord, "candidateCases"),
        "reconcile.json 不得再登记 candidateCases"
      );

      const reconcileBytesBefore = await bytesOf(path.join(outputDir, "batch", "reconcile.json"));
      const record = JSON.parse(reconcileBytesBefore.toString("utf8"));
      assert(
        !Object.prototype.hasOwnProperty.call(record, "Events") &&
          !Object.prototype.hasOwnProperty.call(record, "items"),
        "精简后的 reconcile.json 不得再复制工作稿条目或事件流水"
      );
      assertEqual(typeof record.commit, "string", "对账须绑定 commit SHA");
      assert(
        !(await fs
          .access(path.join(outputDir, "batch", "trace.md"))
          .then(() => true)
          .catch(() => false)),
        "对账不得再生成 trace.md"
      );
      const auditText = await readText(path.join(outputDir, "audit-input.md"));
      assert(
        auditText.includes("runtime-review-test"),
        "审阅模型须留在 audit-input.md，不写入 reconcile.json"
      );
      assert(
        !(await fileExists(path.join(outputDir, "batch", "context.json"))),
        "capture 不得再写入 batch/context.json"
      );
      const auditBytesBefore = await bytesOf(path.join(outputDir, "audit-input.md"));
      const originalBytesBefore = await bytesOf(path.join(outputDir, "batch", "original.md"));

      const report = await runCli(REVIEW_EVIDENCE_CLI, ["validate-report"], { cwd: repoDir });
      assertEqual(report.code, 0, `validate-report 应退出 0：${report.stdout}\n${report.stderr}`);
      assert(report.stdout.includes(fix), "validate-report 应输出对账 SHA（= 提交）");

      // 只读：reconcile.json / audit-input.md / original.md 字节不变。
      assert(
        (await bytesOf(path.join(outputDir, "batch", "reconcile.json"))).equals(
          reconcileBytesBefore
        ),
        "validate-report 不得改写 reconcile.json"
      );
      assert(
        (await bytesOf(path.join(outputDir, "audit-input.md"))).equals(auditBytesBefore),
        "validate-report 不得改写 audit-input.md"
      );
      assert(
        (await bytesOf(path.join(outputDir, "batch", "original.md"))).equals(originalBytesBefore),
        "validate-report 不得改写 original.md"
      );

      // 不生成 report.md / review-summary.md（compose 已移除）。
      const entries = await fs.readdir(outputDir);
      assert(!entries.includes("report.md"), "对账后不得生成 report.md");
      assert(!entries.includes("review-summary.md"), "对账后不得生成 review-summary.md");
    }
  );

  // ── 场景 2：批次未对账（无 reconcile.json）→ validate-report 退出 1，无副作用。 ──
  await scenario(
    "validate-report（T021）：未对账批次退出 1（对账留存缺失），不生成 compose 产物",
    async () => {
      const repoDir = await makeTempRepo("noreconcile");
      cleanups.push(repoDir);
      await writeFile(path.join(repoDir, "AGENTS.md"), AGENTS_AUDITED);
      await commitAll(repoDir, "audited state");
      const unknownModelContextPath = path.join(TEST_RUN_ROOT, "context-unknown-model.json");
      await writeFile(unknownModelContextPath, JSON.stringify({}));
      const outputDir = await prepareBatch(repoDir, reportPath, unknownModelContextPath);
      await writeAuditInput(outputDir);
      await fillWork(path.join(outputDir, "batch", "work.md"), "确认缺陷");
      const validation = await runCli(REVIEW_EVIDENCE_CLI, ["validate"], { cwd: repoDir });
      assertEqual(validation.code, 0, `模型全称未知时工作稿校验仍须通过：${cliDetail(validation)}`);
      assert(validation.stdout.includes("0 gaps"), "新工作稿校验不应提示模型来源缺口");

      const report = await runCli(REVIEW_EVIDENCE_CLI, ["validate-report"], { cwd: repoDir });
      assertEqual(report.code, 1, `未对账 validate-report 应退出 1：${cliDetail(report)}`);
      const entries = await fs.readdir(outputDir);
      assert(!entries.includes("report.md"), "失败轮也不生成 report.md");
      assert(!entries.includes("review-summary.md"), "失败轮也不生成 review-summary.md");
    }
  );

  // ── 场景 3：对账后改写工作稿 → validate-report 退出 1，reconcile.json 保留且不打回。 ──
  await scenario(
    "validate-report（T021）：对账后改写 work.md 退出 1，reconcile.json 保留原字节",
    async () => {
      const repoDir = await makeTempRepo("rewritten");
      cleanups.push(repoDir);
      await writeFile(path.join(repoDir, "AGENTS.md"), AGENTS_AUDITED);
      await commitAll(repoDir, "audited state");
      const outputDir = await prepareBatch(repoDir, reportPath, contextPath);
      await writeAuditInput(outputDir);
      await fillWork(path.join(outputDir, "batch", "work.md"), "确认误报");
      const reconcile = await runCli(REVIEW_EVIDENCE_CLI, ["reconcile"], { cwd: repoDir });
      assertEqual(
        reconcile.code,
        0,
        `确认误报无必改项 reconcile 应退出 0：${cliDetail(reconcile)}`
      );
      const reconcileBytesBefore = await bytesOf(path.join(outputDir, "batch", "reconcile.json"));

      await fs.appendFile(
        path.join(outputDir, "batch", "work.md"),
        "\n- 校验后改写：追加说明。\n",
        "utf8"
      );
      const report = await runCli(REVIEW_EVIDENCE_CLI, ["validate-report"], { cwd: repoDir });
      assertEqual(report.code, 1, `改写工作稿后 validate-report 应退出 1：${cliDetail(report)}`);
      assert(report.stdout.includes("不记为对账完成"), "诊断应说明该轮不记为对账完成");
      assert(
        (await bytesOf(path.join(outputDir, "batch", "reconcile.json"))).equals(
          reconcileBytesBefore
        ),
        "失败的 validate-report 不得改写 reconcile.json"
      );
      await fs.rm(path.join(outputDir, "batch", "work.md"));
      assert(
        !(await fileExists(path.join(outputDir, "batch", "work.md"))),
        "工作稿不应被打回或重建"
      );
    }
  );

  // ── 场景 4：对账后删除 original.md → validate-report 退出 1，reconcile.json 保留。 ──
  await scenario(
    "validate-report（T021）：对账后 original.md 缺失退出 1，reconcile.json 保留",
    async () => {
      const repoDir = await makeTempRepo("original-gone");
      cleanups.push(repoDir);
      await writeFile(path.join(repoDir, "AGENTS.md"), AGENTS_AUDITED);
      await commitAll(repoDir, "audited state");
      const outputDir = await prepareBatch(repoDir, reportPath, contextPath);
      await writeAuditInput(outputDir);
      await fillWork(path.join(outputDir, "batch", "work.md"), "确认误报");
      const reconcile = await runCli(REVIEW_EVIDENCE_CLI, ["reconcile"], { cwd: repoDir });
      assertEqual(reconcile.code, 0, `reconcile 应退出 0：${cliDetail(reconcile)}`);
      const reconcileBytesBefore = await bytesOf(path.join(outputDir, "batch", "reconcile.json"));
      const auditBytesBefore = await bytesOf(path.join(outputDir, "audit-input.md"));

      await fs.rm(path.join(outputDir, "batch", "original.md"));
      const report = await runCli(REVIEW_EVIDENCE_CLI, ["validate-report"], { cwd: repoDir });
      assertEqual(
        report.code,
        1,
        `original.md 缺失 validate-report 应退出 1：${cliDetail(report)}`
      );
      assert(
        (await bytesOf(path.join(outputDir, "batch", "reconcile.json"))).equals(
          reconcileBytesBefore
        ),
        "reconcile.json 应保留"
      );
      assert(
        (await bytesOf(path.join(outputDir, "audit-input.md"))).equals(auditBytesBefore),
        "audit-input.md 应保留"
      );
    }
  );

  // ── 场景 5：audit-input.md 缺失 / 标题不符 / 未链接工作稿 → validate-report 退出 1。 ──
  await scenario(
    "validate-report（T021）：audit-input.md 缺失、标题不符或未链接工作稿均退出 1",
    async () => {
      // 5a：缺失。
      {
        const repoDir = await makeTempRepo("no-audit");
        cleanups.push(repoDir);
        await writeFile(path.join(repoDir, "AGENTS.md"), AGENTS_AUDITED);
        await commitAll(repoDir, "audited state");
        const outputDir = await prepareBatch(repoDir, reportPath, contextPath);
        await writeAuditInput(outputDir);
        await fillWork(path.join(outputDir, "batch", "work.md"), "确认误报");
        const reconcile = await runCli(REVIEW_EVIDENCE_CLI, ["reconcile"], { cwd: repoDir });
        assertEqual(reconcile.code, 0, `reconcile 应退出 0：${cliDetail(reconcile)}`);
        await fs.rm(path.join(outputDir, "audit-input.md"));
        const report = await runCli(REVIEW_EVIDENCE_CLI, ["validate-report"], { cwd: repoDir });
        assertEqual(
          report.code,
          1,
          `audit-input.md 缺失 validate-report 应退出 1：${cliDetail(report)}`
        );
      }
      // 5b：标题不符。
      {
        const repoDir = await makeTempRepo("bad-title");
        cleanups.push(repoDir);
        await writeFile(path.join(repoDir, "AGENTS.md"), AGENTS_AUDITED);
        await commitAll(repoDir, "audited state");
        const outputDir = await prepareBatch(repoDir, reportPath, contextPath);
        await writeAuditInput(outputDir, { title: "# 审阅报告" });
        await fillWork(path.join(outputDir, "batch", "work.md"), "确认误报");
        const reconcile = await runCli(REVIEW_EVIDENCE_CLI, ["reconcile"], { cwd: repoDir });
        assertEqual(reconcile.code, 0, `reconcile 应退出 0：${cliDetail(reconcile)}`);
        const report = await runCli(REVIEW_EVIDENCE_CLI, ["validate-report"], { cwd: repoDir });
        assertEqual(
          report.code,
          1,
          `audit-input.md 标题不符 validate-report 应退出 1：${cliDetail(report)}`
        );
      }
      // 5c：未链接 batch/work.md。
      {
        const repoDir = await makeTempRepo("no-link");
        cleanups.push(repoDir);
        await writeFile(path.join(repoDir, "AGENTS.md"), AGENTS_AUDITED);
        await commitAll(repoDir, "audited state");
        const outputDir = await prepareBatch(repoDir, reportPath, contextPath);
        await writeAuditInput(outputDir, {
          customLink: "- 结论：存在内容质量问题，详见 [工作稿文档](batch/work-file.md)。",
        });
        await fillWork(path.join(outputDir, "batch", "work.md"), "确认误报");
        const reconcile = await runCli(REVIEW_EVIDENCE_CLI, ["reconcile"], { cwd: repoDir });
        assertEqual(reconcile.code, 0, `reconcile 应退出 0：${cliDetail(reconcile)}`);
        const report = await runCli(REVIEW_EVIDENCE_CLI, ["validate-report"], { cwd: repoDir });
        assertEqual(
          report.code,
          1,
          `audit-input.md 未链接工作稿 validate-report 应退出 1：${cliDetail(report)}`
        );
      }
    }
  );

  // ── 场景 6：命令帮助不再出现 accept / compose。 ──
  await scenario("validate-report（T021）：命令帮助中不出现 accept 或 compose", async () => {
    const help = await runCli(REVIEW_EVIDENCE_CLI, ["--help"], { cwd: repoRoot });
    assertEqual(help.code, 0, `--help 应退出 0：${cliDetail(help)}`);
    assert(!help.stdout.includes("accept"), "命令帮助不应再出现 accept");
    assert(!help.stdout.includes("compose"), "命令帮助不应再出现 compose");
  });
} finally {
  for (const entry of cleanups) {
    await fs.rm(entry, { recursive: true, force: true });
  }
  await fs.rm(TEST_RUN_ROOT, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// 汇总与退出码
// ---------------------------------------------------------------------------

const failed = results.filter((result) => result.status === "FAIL");
console.log(
  `\nReview report (validate-report) contract tests：PASS ${results.length - failed.length}，FAIL ${failed.length}`
);
if (failed.length > 0) {
  for (const failure of failed) {
    console.log(`  - ${failure.name}`);
  }
  process.exitCode = 1;
} else {
  console.log("全部 validate-report 契约场景通过。");
  process.exitCode = 0;
}
