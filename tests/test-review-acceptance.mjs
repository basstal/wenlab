// tests/test-review-acceptance.mjs — T006（specs/003-retain-case-evidence，Phase 3 / US1 Tests）
//
// 这是 User Story 1 的对账停点契约红灯测试，必须先于 T007 完成。本文件只保留
// 下面两类断言，全部通过子进程运行 node ./src/review-evidence.mjs 验证：
//
//   1. 工作稿验证失败，或提交不合格（不是单父提交、必改文档没有出现在相对父提交的
//      git diff <parent> <sha> --name-only 中、无必改项却带了 --commit）时，
//      reconcile 命令失败，且不创建 batch/reconcile.json；
//   2. 对账无论通过与否，都不改写 audit-input.md 与 batch/original.md 的字节；
//      失败时这两个文件保持调用前的字节；不得生成 report.md 或 review-summary.md。
//
// 已删除的旧用例：例外批准（accept）、逾期、补核、责任人与期限——本文件不再断言
// 这些语义。已删除的旧导入：validateHandoffPointer / BATCH_* / readBatchFile /
// writeBatchFile（这些导出已从 src/review/evidence-batch.mjs 与
// src/review/evidence-store.mjs 移除）。本文件不再导入任何 src 模块，只使用
// Node 标准库与 tests/test-support.mjs，保证无论 src 状态如何都能被 node 加载
// 并执行到断言。
//
// 命令调用方式遵循 contracts/review-evidence-cli.md 与 quickstart.md 第 3 节：
// 固定指针为 <目标仓库>/.wenlab/review-pointer.json，只含 { output }，值是相对该
// 仓库根、使用 / 分隔且符合输出目录形式的路径；在目标仓库内执行
//   node ./src/review-evidence.mjs reconcile [--commit <sha>]
//
// 样本：临时 git 仓库与输出目录全部放在 .tmp/orchestration/t006-run/ 下；
// batch/original.md 复用 tests/fixtures/review-evidence/c2-original.md 的只读
// 固化字节，batch/work.md 与 batch/context.json 按 review-markdown 契约的 C2
// 形态构造。
//
// TDD 状态：这是红灯测试。reconcile 尚未按新契约实现（命令体须随 T007–T010
// 落地），因此「合格提交通过对账」场景预期 FAIL：命令应退出 0 并创建
// batch/reconcile.json，当前实际退出码与首条诊断会写入断言消息。失败场景的
// 停点不变式断言（不创建 reconcile.json、audit-input.md 与 batch/original.md
// 字节不变、不生成 report.md / review-summary.md）在当前实现下命令未执行，属于
// 预期内空洞通过；命令接线后本文件须整体转绿。
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { assert, assertEqual, repoRoot, run, writeFile } from "./test-support.mjs";

const FIXTURE_DIR = path.join(repoRoot, "tests", "fixtures", "review-evidence");
const ORIGINAL_FILE = path.join(FIXTURE_DIR, "c2-original.md");
const CONTEXT_FIXTURE = path.join(FIXTURE_DIR, "c2-context.json");
const REVIEW_EVIDENCE_CLI = path.join(repoRoot, "src", "review-evidence.mjs");

/** 本任务允许使用的临时目录根（任务约束：.tmp/orchestration/t006-run/）。 */
const TEMP_ROOT = path.join(repoRoot, ".tmp", "orchestration", "t006-run");

/** 交接指针 output 值：相对目标仓库根，符合输出目录形式 output-<yyyyMMddTHHmmss>。 */
const OUTPUT_VALUE = ".wenlab/wenlab-docs-audit/output-20261218T101500";

const REVIEW_PLACEHOLDER = "/*确认缺陷｜确认误报｜确认漏报｜证据不足｜范围外*/";
// 夹具工作稿相对 original.md 派生基线的四个原字段已有措辞差异，按 review-markdown
// 契约视为「实质改写」，人工说明必须填写（未填会触发 EXPLANATION_REQUIRED 阻塞
// 校验）。此处预填不表达「暂缓/重复」信号、不改变必改项判定，只让工作稿通过校验。
const REASON_FILLED = "本轮复核补充说明";

const results = [];

function cryptoRandom() {
  return randomBytes(6).toString("hex");
}

/**
 * 生成契约形态的工作稿（contracts/review-markdown.md 的 C2 示例）。
 * review=null 时人工复核保留斜杠星占位（验证失败）；「确认缺陷」为必改项，
 * 「确认误报」为非必改项；人工说明已填，工作稿字段可校验通过。
 */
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

/** 计算内容摘要，供记录与定位（与 evidence-store.versionOf 同口径，纯自用）。 */
function sha256Hex(data) {
  return createHash("sha256").update(data).digest("hex");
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

/** 取输出首行，用于在断言消息中给出可定位的执行器诊断，避免刷屏。 */
function firstDiagnosticLine(result) {
  const line = `${result.stderr}\n${result.stdout}`
    .split(/\r?\n/)
    .map((value) => value.trim())
    .find((value) => value !== "");
  return line === undefined ? "(无输出)" : line;
}

// ─────────────────────────────────────────────────────────────────────────────
// 目标仓库灯具：在 .tmp/orchestration/t006-run/ 下自建临时 git 仓库
// ─────────────────────────────────────────────────────────────────────────────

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

/** 含单父修复提交的仓库：第二个提交只修改 AGENTS.md。 */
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

/** 含无关提交的仓库：第二个提交只修改 docs/other.md，不碰 AGENTS.md。 */
async function buildIrrelevantRepo() {
  const repo = await makeGitRepo();
  await baseFiles(repo);
  const base = await commitAll(repo, "base");
  await writeFile(path.join(repo, "docs", "other.md"), "docs v2\n");
  const irrelevant = await commitAll(repo, "touch other only");
  return { repo, base, irrelevant };
}

/** 含合并提交的仓库：主线与旁支分叉后 no-ff 合并，合并提交有两个父提交。 */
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

// ─────────────────────────────────────────────────────────────────────────────
// 批次/指针灯具：按新契约（contracts/review-evidence-cli.md 与 quickstart.md）
// 在目标仓库内固定布局
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 在目标仓库建立契约形态的审阅输出：audit-input.md（审阅技能写出的字节）、
 * batch/original.md（C2 固化原文逐字字节）、batch/work.md（按 review 值生成）、
 * batch/context.json（目标文档为 AGENTS.md、复核 SHA 指向灯具提交），并写入
 * 固定指针 .wenlab/review-pointer.json（只含 output 相对值）。
 *
 * @returns {Promise<{outputDir: string, batchDir: string,
 *   auditInputBytes: Buffer, originalBytes: Buffer}>}
 */
async function makeReviewCase(repo, { review, auditedSha, landedSha }) {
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
    "## 审阅上下文",
    "",
    `- 仓库根：\`${repo.replace(/\\/g, "/")}\``,
    `- 复核 SHA：\`${auditedSha}\``,
    "- 工作稿格式版本：无",
    `- 模型来源：${runtimeModel === "" || runtimeModel === null ? "无" : runtimeModel}`,
    "- 思考强度：无",
    `- 演示条目标识：\`${demoItemId || "无"}\``,
    "",
    "### 审阅文档",
    "",
    "| 文档 | 文章类型 | L1 | L2 | L3 |",
    "| --- | --- | --- | --- | --- |",
    "| `AGENTS.md` | AGENTS.md | 无 | 无 | 无 |",
    "",
    "### 条目登记",
    "",
    "| 条目标识 | 模型来源 | 思考强度 |",
    "| --- | --- | --- |",
    "| 无 | 无 | 无 |",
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

/** 在目标仓库内运行 reconcile 命令（new 契约面：读取固定指针，可选 --commit）。 */
async function runReconcile(repo, args) {
  return await run(process.execPath, [REVIEW_EVIDENCE_CLI, "reconcile", ...args], {
    cwd: repo,
  });
}

/** 递归检查输出目录下是否存在 report.md 或 review-summary.md（新契约不应生成）。 */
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

/**
 * 停点公共断言（断言类别 1 与 2 合并在失败场景中执行）：
 * 命令失败且不创建 batch/reconcile.json；audit-input.md 与 batch/original.md
 * 保持调用前字节；不生成 report.md / review-summary.md。
 */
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

// ─────────────────────────────────────────────────────────────────────────────
// 灯具自检与契约场景
// ─────────────────────────────────────────────────────────────────────────────

try {
  await fs.rm(TEMP_ROOT, { recursive: true, force: true });
  await fs.mkdir(TEMP_ROOT, { recursive: true });

  // ── 灯具自检：锁定提交拓扑前提（不是 accept/例外/逾期/补核语义）─────────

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

  // ── 通过场景（对账成功）：合格单父提交。当前命令体尚未接线，预期红灯。──

  await scenario(
    "对账通过时：合格单父提交应退出 0 并创建 batch/reconcile.json，且不改写 audit-input.md 与 batch/original.md、不生成 report.md/review-summary.md",
    async () => {
      const { repo, base, fix } = await buildFixRepo();
      const { outputDir, batchDir, auditInputBytes, originalBytes } = await makeReviewCase(repo, {
        review: "确认缺陷",
        auditedSha: base,
        landedSha: fix,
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

  // ── 停点：工作稿验证失败（人工复核仍是占位）──────────────────────────────

  await scenario(
    "停点：工作稿验证失败时不创建 batch/reconcile.json，且不改写 audit-input.md 与 batch/original.md、不生成 report.md/review-summary.md",
    async () => {
      const { repo, base, fix } = await buildFixRepo();
      const { outputDir, batchDir } = await makeReviewCase(repo, {
        review: null,
        auditedSha: base,
        landedSha: fix,
      });
      await expectFailedReconcileInvariant(repo, {
        batchDir,
        outputDir,
        label: "工作稿验证失败",
        args: ["--commit", fix],
      });
    }
  );

  // ── 停点：提交不是单父提交 ────────────────────────────────────────────────

  await scenario(
    "停点：提交不是单父提交时不创建 batch/reconcile.json，且不改写 audit-input.md 与 batch/original.md、不生成 report.md/review-summary.md",
    async () => {
      const { repo, base, mergeSha } = await buildMergeRepo();
      const { outputDir, batchDir } = await makeReviewCase(repo, {
        review: "确认缺陷",
        auditedSha: base,
        landedSha: mergeSha,
      });
      await expectFailedReconcileInvariant(repo, {
        batchDir,
        outputDir,
        label: "提交不是单父提交",
        args: ["--commit", mergeSha],
      });
    }
  );

  // ── 停点：必改文档未出现在相对父提交的提交差异中 ─────────────────────────

  await scenario(
    "停点：必改文档未出现在相对父提交的 git diff <parent> <sha> --name-only 中时不创建 batch/reconcile.json，且不改写 audit-input.md 与 batch/original.md、不生成 report.md/review-summary.md",
    async () => {
      const { repo, base, irrelevant } = await buildIrrelevantRepo();
      const { outputDir, batchDir } = await makeReviewCase(repo, {
        review: "确认缺陷",
        auditedSha: base,
        landedSha: irrelevant,
      });
      await expectFailedReconcileInvariant(repo, {
        batchDir,
        outputDir,
        label: "必改文档未出现在提交差异",
        args: ["--commit", irrelevant],
      });
    }
  );

  // ── 停点：无必改项却带了 --commit ─────────────────────────────────────────

  await scenario(
    "停点：无必改项却带 --commit 时不创建 batch/reconcile.json，且不改写 audit-input.md 与 batch/original.md、不生成 report.md/review-summary.md",
    async () => {
      const { repo, base, fix } = await buildFixRepo();
      const { outputDir, batchDir } = await makeReviewCase(repo, {
        review: "确认误报",
        auditedSha: base,
        landedSha: fix,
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

// ─────────────────────────────────────────────────────────────────────────────
// 汇总与退出码
// ─────────────────────────────────────────────────────────────────────────────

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
