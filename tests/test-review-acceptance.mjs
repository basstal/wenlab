import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { assert, assertEqual, repoRoot, run, writeFile } from "./test-support.mjs";

const FIXTURE_DIR = path.join(repoRoot, "tests", "fixtures", "review-evidence");
const ORIGINAL_FILE = path.join(FIXTURE_DIR, "c2-original.md");
const CONTEXT_FIXTURE = path.join(FIXTURE_DIR, "c2-context.json");
const REVIEW_EVIDENCE_CLI = path.join(repoRoot, "src", "review-evidence.mjs");

const TEMP_ROOT = path.join(repoRoot, ".tmp", "orchestration", "t006-run");

const OUTPUT_VALUE = ".wenlab/wenlab-docs-audit/output-20261218T101500";

const REVIEW_PLACEHOLDER = "/*确认缺陷｜确认误报｜确认漏报｜证据不足｜范围外*/";
const REASON_FILLED = "本轮复核补充说明";

const results = [];

function cryptoRandom() {
  return randomBytes(6).toString("hex");
}

function draftText(review) {
  const reviewLine = review === null || review === undefined ? REVIEW_PLACEHOLDER : String(review);
  return [
    "C2. 验证章节包含过多低频、按子系统分支的测试步骤。",
    "   - 位置：",
    "     [AGENTS.md:84-140](file:///absolute/path/AGENTS.md)",
    "   - 判定依据：",
    "     docs/rules/l2/AGENTSmd写作规范.md R9",
    "     「应当：只把项目最底层、最高频的约束写进 `AGENTS.md`。不要写那些低频或步骤较多的流程。」",
    "   - 判定证据：",
    "     第 84–140 行分别为审计配置、初始化、词典、依赖、审阅包、其他脚本及缺陷修复列出专用触发条件与测试步骤。",
    "   - 修订建议：把这些子系统级测试映射集中到专项验证指南，在 `AGENTS.md` 保留高频验证入口并链接至该指南。",
    "   - 审阅条目标识：AUDIT-DEMO-01/C2",
    "   - 模型来源：未知模型",
    `   - 人工复核：${reviewLine}`,
    `   - 人工说明：${REASON_FILLED}`,
    "",
  ].join("\n");
}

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

function firstDiagnosticLine(result) {
  const line = `${result.stderr}\n${result.stdout}`
    .split(/\r?\n/)
    .map((value) => value.trim())
    .find((value) => value !== "");
  return line === undefined ? "(无输出)" : line;
}

async function runGitOk(repo, args) {
  const result = await run("git", ["-C", repo, ...args], { cwd: repoRoot });
  if (result.code !== 0) {
    throw new Error(
      `git ${args.join(" ")} 失败（${result.code}）：\n${result.stdout}\n${result.stderr}`
    );
  }
  return result;
}

async function makeGitRepo() {
  const repo = path.join(TEMP_ROOT, `repo-${cryptoRandom()}`);
  await fs.mkdir(repo, { recursive: true });
  const init = await run("git", ["init", "-q", "--", repo], { cwd: repoRoot });
  assertEqual(init.code, 0, `git init 失败：${init.stderr}`);
  await runGitOk(repo, ["config", "user.name", "T006 Reviewer"]);
  await runGitOk(repo, ["config", "user.email", "reviewer@example.invalid"]);
  return repo;
}

async function headSha(repo) {
  const out = await runGitOk(repo, ["rev-parse", "HEAD"]);
  return out.stdout.trim();
}

async function commitAll(repo, message) {
  await runGitOk(repo, ["add", "-A"]);
  await runGitOk(repo, ["commit", "-q", "-m", message]);
  return headSha(repo);
}

async function gitParents(repo, sha) {
  const out = await runGitOk(repo, ["rev-list", "--parents", "-n", "1", sha]);
  return out.stdout.trim().split(/\s+/).slice(1).filter(Boolean);
}

async function gitDiffNames(repo, from, to) {
  const out = await runGitOk(repo, ["diff", "--name-only", from, to]);
  return out.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

async function baseFiles(repo) {
  await writeFile(path.join(repo, "AGENTS.md"), "# AGENTS\n\n高频验证入口\n");
  await writeFile(path.join(repo, "docs", "other.md"), "docs v1\n");
}

async function buildFixRepo() {
  const repo = await makeGitRepo();
  await baseFiles(repo);
  const base = await commitAll(repo, "base");
  await writeFile(
    path.join(repo, "AGENTS.md"),
    "# AGENTS\n\n高频验证入口\n\n低频步骤已移到专项指南。\n"
  );
  const fix = await commitAll(repo, "fix AGENTS");
  return { repo, base, fix };
}

async function buildIrrelevantRepo() {
  const repo = await makeGitRepo();
  await baseFiles(repo);
  const base = await commitAll(repo, "base");
  await writeFile(path.join(repo, "docs", "other.md"), "docs v2\n");
  const irrelevant = await commitAll(repo, "touch other only");
  return { repo, base, irrelevant };
}

async function buildMergeRepo() {
  const repo = await makeGitRepo();
  await baseFiles(repo);
  const base = await commitAll(repo, "base");
  const branch = (await runGitOk(repo, ["rev-parse", "--abbrev-ref", "HEAD"])).stdout.trim();
  await writeFile(path.join(repo, "docs", "other.md"), "docs v2\n");
  await commitAll(repo, "main touches other");
  await runGitOk(repo, ["checkout", "-q", "-b", "stop-side", base]);
  await writeFile(path.join(repo, "AGENTS.md"), "# AGENTS\n\n高频验证入口（修订 v2）\n");
  await commitAll(repo, "side touches AGENTS");
  await runGitOk(repo, ["checkout", "-q", branch]);
  await runGitOk(repo, ["merge", "--no-ff", "-m", "merge stop-side into main", "stop-side"]);
  const mergeSha = await headSha(repo);
  return { repo, base, mergeSha };
}

async function makeReviewCase(repo, { review, auditedSha }) {
  const outputDir = path.join(repo, ...OUTPUT_VALUE.split("/"));
  const batchDir = path.join(outputDir, "batch");
  await fs.mkdir(batchDir, { recursive: true });

  const context = JSON.parse((await fs.readFile(CONTEXT_FIXTURE, "utf8")).replace(/^\uFEFF/, ""));
  const runtimeModel = context?.models?.runtime?.model ?? "";
  const demoItemId = context?.fixture?.demoItemId ?? "";
  const auditInput = [
    "# 审阅报告汇总",
    "",
    "链接：[batch/work.md](batch/work.md)",
    "",
    "## 执行记录",
    "",
    `- 项目根目录：\`${repo.replace(/\\/g, "/")}\``,
    `- 复核 SHA：\`${auditedSha}\``,
    "- 工作稿格式版本：无",
    `- 模型来源：${runtimeModel === "" || runtimeModel === null ? "无" : runtimeModel}`,
    `- 演示条目标识：\`${demoItemId || "无"}\``,
    "",
  ].join("\n");
  await fs.writeFile(path.join(outputDir, "audit-input.md"), auditInput, "utf8");

  const originalBytes = await fs.readFile(ORIGINAL_FILE);
  await fs.writeFile(path.join(batchDir, "original.md"), originalBytes);

  await fs.writeFile(path.join(batchDir, "work.md"), draftText(review), "utf8");

  const pointerDir = path.join(repo, ".wenlab");
  await fs.mkdir(pointerDir, { recursive: true });
  await fs.writeFile(
    path.join(pointerDir, "review-pointer.json"),
    `${JSON.stringify({ output: OUTPUT_VALUE }, null, 2)}\n`,
    "utf8"
  );

  return {
    outputDir,
    batchDir,
    auditInputBytes: Buffer.from(auditInput, "utf8"),
    originalBytes,
  };
}

async function runReconcile(repo, args) {
  return await run(process.execPath, [REVIEW_EVIDENCE_CLI, "reconcile", ...args], {
    cwd: repo,
  });
}

async function hasOfficialArtifacts(dir) {
  let found = false;
  async function walk(current) {
    const entries = await fs.readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      const target = path.join(current, entry.name);
      if (entry.isDirectory()) {
        await walk(target);
      } else if (entry.name === "report.md" || entry.name === "review-summary.md") {
        found = true;
      }
    }
  }
  await walk(dir);
  return found;
}

async function expectFailedReconcileInvariant(repo, { batchDir, outputDir, label, args }) {
  const beforeAudit = await fs.readFile(path.join(outputDir, "audit-input.md"));
  const beforeOriginal = await fs.readFile(path.join(batchDir, "original.md"));

  const result = await runReconcile(repo, args);

  assert(
    result.code !== 0,
    `${label}：命令应失败（当前实际退出码 ${result.code}：${firstDiagnosticLine(result)}）`
  );
  assert(
    !(await fileExists(path.join(batchDir, "reconcile.json"))),
    `${label}：不得创建 batch/reconcile.json`
  );

  const afterAudit = await fs.readFile(path.join(outputDir, "audit-input.md"));
  const afterOriginal = await fs.readFile(path.join(batchDir, "original.md"));
  assert(
    Buffer.from(afterAudit).equals(beforeAudit),
    `${label}：audit-input.md 必须保持调用前的字节（被改写）`
  );
  assert(
    Buffer.from(afterOriginal).equals(beforeOriginal),
    `${label}：batch/original.md 必须保持调用前的字节（被改写）`
  );
  assert(
    !(await hasOfficialArtifacts(outputDir)),
    `${label}：不得生成 report.md 或 review-summary.md`
  );
  return result;
}

try {
  await fs.rm(TEMP_ROOT, { recursive: true, force: true });
  await fs.mkdir(TEMP_ROOT, { recursive: true });

  await scenario(
    "灯具自检：修复提交为单父提交，且 AGENTS.md 出现在相对父提交的 git diff <parent> <sha> --name-only 中",
    async () => {
      const { repo, base, fix } = await buildFixRepo();
      const parents = await gitParents(repo, fix);
      assertEqual(parents.length, 1, "修复提交必须是单父提交");
      const names = await gitDiffNames(repo, base, fix);
      assert(names.includes("AGENTS.md"), "修复提交相对父提交的差异必须包含 AGENTS.md");
    }
  );

  await scenario("灯具自检：无关提交差异不含 AGENTS.md；合并提交有两个父提交", async () => {
    const { repo, base, irrelevant } = await buildIrrelevantRepo();
    const names = await gitDiffNames(repo, base, irrelevant);
    assert(!names.includes("AGENTS.md"), "无关提交相对父提交的差异不得包含 AGENTS.md");
    const { repo: mergeRepo, mergeSha } = await buildMergeRepo();
    const parents = await gitParents(mergeRepo, mergeSha);
    assertEqual(parents.length, 2, "合并提交必须有两个父提交");
  });

  await scenario(
    "对账通过时：合格单父提交应退出 0 并创建 batch/reconcile.json，且不改写 audit-input.md 与 batch/original.md、不生成 report.md/review-summary.md",
    async () => {
      const { repo, base, fix } = await buildFixRepo();
      const { outputDir, batchDir, auditInputBytes, originalBytes } = await makeReviewCase(repo, {
        review: "确认缺陷",
        auditedSha: base,
      });
      const beforeAudit = await fs.readFile(path.join(outputDir, "audit-input.md"));
      const beforeOriginal = await fs.readFile(path.join(batchDir, "original.md"));
      assert(
        Buffer.from(beforeAudit).equals(auditInputBytes) &&
          Buffer.from(beforeOriginal).equals(originalBytes),
        "灯具前提：audit-input.md 与 batch/original.md 必须以审阅技能写出的字节进入对账"
      );

      const result = await runReconcile(repo, ["--commit", fix]);
      assertEqual(
        result.code,
        0,
        `对账合格应按契约退出 0（当前实际 ${result.code}：${firstDiagnosticLine(result)}；预期 TDD 红灯：命令体尚未接线）`
      );
      assert(
        await fileExists(path.join(batchDir, "reconcile.json")),
        "对账合格必须创建 batch/reconcile.json"
      );
      const afterAudit = await fs.readFile(path.join(outputDir, "audit-input.md"));
      const afterOriginal = await fs.readFile(path.join(batchDir, "original.md"));
      assert(
        Buffer.from(afterAudit).equals(beforeAudit),
        "对账通过后 audit-input.md 必须保持调用前的字节（对账不得改写）"
      );
      assert(
        Buffer.from(afterOriginal).equals(beforeOriginal),
        "对账通过后 batch/original.md 必须保持调用前的字节（对账不得改写）"
      );
      assert(
        !(await hasOfficialArtifacts(outputDir)),
        "对账通过后也不得生成 report.md 或 review-summary.md"
      );
    }
  );

  await scenario(
    "停点：工作稿验证失败时不创建 batch/reconcile.json，且不改写 audit-input.md 与 batch/original.md、不生成 report.md/review-summary.md",
    async () => {
      const { repo, base, fix } = await buildFixRepo();
      const { outputDir, batchDir } = await makeReviewCase(repo, {
        review: null,
        auditedSha: base,
      });
      await expectFailedReconcileInvariant(repo, {
        batchDir,
        outputDir,
        label: "工作稿验证失败",
        args: ["--commit", fix],
      });
    }
  );

  await scenario(
    "停点：提交不是单父提交时不创建 batch/reconcile.json，且不改写 audit-input.md 与 batch/original.md、不生成 report.md/review-summary.md",
    async () => {
      const { repo, base, mergeSha } = await buildMergeRepo();
      const { outputDir, batchDir } = await makeReviewCase(repo, {
        review: "确认缺陷",
        auditedSha: base,
      });
      await expectFailedReconcileInvariant(repo, {
        batchDir,
        outputDir,
        label: "提交不是单父提交",
        args: ["--commit", mergeSha],
      });
    }
  );

  await scenario(
    "停点：必改文档未出现在相对父提交的 git diff <parent> <sha> --name-only 中时不创建 batch/reconcile.json，且不改写 audit-input.md 与 batch/original.md、不生成 report.md/review-summary.md",
    async () => {
      const { repo, base, irrelevant } = await buildIrrelevantRepo();
      const { outputDir, batchDir } = await makeReviewCase(repo, {
        review: "确认缺陷",
        auditedSha: base,
      });
      await expectFailedReconcileInvariant(repo, {
        batchDir,
        outputDir,
        label: "必改文档未出现在提交差异",
        args: ["--commit", irrelevant],
      });
    }
  );

  await scenario(
    "停点：无必改项却带 --commit 时不创建 batch/reconcile.json，且不改写 audit-input.md 与 batch/original.md、不生成 report.md/review-summary.md",
    async () => {
      const { repo, base, fix } = await buildFixRepo();
      const { outputDir, batchDir } = await makeReviewCase(repo, {
        review: "确认误报",
        auditedSha: base,
      });
      await expectFailedReconcileInvariant(repo, {
        batchDir,
        outputDir,
        label: "无必改项却带 --commit",
        args: ["--commit", fix],
      });
    }
  );
} finally {
  await fs.rm(TEMP_ROOT, { recursive: true, force: true });
}

const passed = results.filter((result) => result.status === "PASS").length;
const failed = results.filter((result) => result.status === "FAIL");
console.log(
  `\nT006 对账停点契约测试汇总：PASS ${passed}，FAIL ${failed.length}（本文件未导入已删除的旧导出，可被 node 加载并执行到断言）`
);
if (failed.length > 0) {
  console.log("以下失败为预期 TDD 红灯：reconcile 尚未按新契约实现（命令体待 T007–T010 落地）：");
  for (const failure of failed) {
    console.log(`  - ${failure.name}`);
  }
  console.log(
    `  （各失败断言的实际退出码见上方 FAIL 行；仪表自检与停点不变式通过，红灯来自契约行为尚未满足）`
  );
  process.exitCode = 1;
} else {
  console.log("全部对账停点契约断言通过（绿灯）。");
  process.exitCode = 0;
}
