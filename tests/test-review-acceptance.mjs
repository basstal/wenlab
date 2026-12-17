// tests/test-review-acceptance.mjs — T005（specs/003-retain-case-evidence，Phase 3 / US1 Tests）
//
// 本文件把新契约的「停点」语义编码为可执行断言：对账在任何前置条件不满足时必须停在
// 原地，不留下对账证据；正式产物校验失败时保留已形成的对账证据，工作稿不被交还人工。
//
// 契约依据（specs/003-retain-case-evidence/contracts/review-evidence-cli.md 与
// quickstart.md 第 3 节）——命令面已不再提供 `accept`，也不读取例外批准、责任人或期限：
//   - reconcile --pointer <file> [--commit <sha>]：工作稿未通过验证、有必改项却缺
//     --commit、提交不是单父提交、必改文档未出现在相对父提交的路径差异、无必改项却带
//     --commit、无必改项时目标文档相对 context.json 复核 SHA 已有新差异，或工作区有这些
//     文档的未提交修改 → 退出码 1，且不创建 reconcile.json；
//   - validate-report --draft <work.md>：正式产物校验失败 → 退出码 1，已有 reconcile.json
//     保留、工作稿不打回（work.md 内容不变）。
//
// 已删除的旧用例：例外批准、逾期与补核（不再断言 accept、exception、overdue、
// reVerification 放行）。
//
// TDD 状态：这是契约/失败优先测试。命令体仍在 T006–T010 接线（当前 CLI 仍是旧的
// --root/--manifest 面，甚至不认识 --pointer/--draft），因此下面的命令体断言在当前
// 实现下预期为 FAIL（TDD 红灯），退出码断言会给出实际值以便定位；夹具与批次/指针
// 原语自检应通过。实现接线后本文件须整体转绿。
//
// 夹具准备复用已完成的批次/指针原语（evidence-store 的 writeBatchFile/readBatchFile、
// evidence-batch 的 validateHandoffPointer），并复用 tests/fixtures/review-evidence/
// 下的 C2 固化材料。本文件只断言停点语义，不重复 T004 的指针字段细节。
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {
  BATCH_CONTEXT_NAME,
  BATCH_ORIGINAL_NAME,
  BATCH_RECONCILE_NAME,
  BATCH_REPORT_NAME,
  BATCH_REVIEW_SUMMARY_NAME,
  BATCH_WORK_NAME,
  readBatchFile,
  writeBatchFile,
} from "../src/review/evidence-store.mjs";
import { validateHandoffPointer } from "../src/review/evidence-batch.mjs";
import { assert, assertEqual, repoRoot, run, writeFile } from "./test-support.mjs";

const FIXTURE_DIR = path.join(repoRoot, "tests", "fixtures", "review-evidence");
const ORIGINAL_FILE = path.join(FIXTURE_DIR, "c2-original.md");
const REVIEW_EVIDENCE_CLI = path.join(repoRoot, "src", "review-evidence.mjs");

const REVIEW_PLACEHOLDER = "/*确认缺陷｜确认误报｜证据不足｜范围外*/";
const REASON_PLACEHOLDER = "/*改写、移除、补充、判为重复或暂缓时说明原因；保留原项可留空*/";

const tempRoot = path.join(repoRoot, ".tmp", `review-acceptance-t005-${cryptoRandom()}`);
const results = [];

function cryptoRandom() {
  return randomBytes(6).toString("hex");
}

/** 计算内容摘要（与 evidence-store.versionOf 同口径）。 */
function sha256Hex(data) {
  return createHash("sha256").update(data).digest("hex");
}

async function readJsonFixture(name) {
  return JSON.parse(await fs.readFile(path.join(FIXTURE_DIR, name), "utf8"));
}

async function runCli(args) {
  return await run(process.execPath, [REVIEW_EVIDENCE_CLI, ...args], { cwd: repoRoot });
}

async function batchExists(batchDir, fileName) {
  return (await readBatchFile({ batchDir, fileName })) !== null;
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

// ─────────────────────────────────────────────────────────────────────────────
// 目标仓库夹具：在 .tmp/ 下自建临时 git 仓库，提供确定性的提交拓扑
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
  const repo = path.join(tempRoot, `repo-${cryptoRandom()}`);
  await fs.mkdir(repo, { recursive: true });
  const init = await run("git", ["init", "-q", "--", repo], { cwd: repoRoot });
  assertEqual(init.code, 0, `git init 失败：${init.stderr}`);
  await runGitOk(repo, ["config", "user.name", "T005 Reviewer"]);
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

/** 基线仓库：AGENTS.md 与 docs/other.md 各一个初始提交。 */
async function buildBaseRepo() {
  const repo = await makeGitRepo();
  await baseFiles(repo);
  const base = await commitAll(repo, "base");
  return { repo, base };
}

/** 含单父修复提交的仓库：第二个提交修改 AGENTS.md。 */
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
  const mainSha = await headSha(repo);
  await runGitOk(repo, ["checkout", "-q", "-b", "stop-side", base]);
  await writeFile(path.join(repo, "AGENTS.md"), "# AGENTS\n\n高频验证入口（修订 v2）\n");
  await commitAll(repo, "side touches AGENTS");
  const sideSha = await headSha(repo);
  await runGitOk(repo, ["checkout", "-q", branch]);
  await runGitOk(repo, ["merge", "--no-ff", "-m", "merge stop-side into main", "stop-side"]);
  const mergeSha = await headSha(repo);
  return { repo, base, mainSha, sideSha, mergeSha };
}

/** 含新差异的仓库：基线后被审文档 AGENTS.md 又出现一次修改提交。 */
async function buildLaterDiffRepo() {
  const repo = await makeGitRepo();
  await baseFiles(repo);
  const base = await commitAll(repo, "base");
  await writeFile(path.join(repo, "AGENTS.md"), "# AGENTS\n\n高频验证入口（后续修改）\n");
  const later = await commitAll(repo, "later edit AGENTS");
  return { repo, base, later };
}

// ─────────────────────────────────────────────────────────────────────────────
// 批次夹具：复用 evidence-store 的批次原语写入固定产物
// ─────────────────────────────────────────────────────────────────────────────

/** 建立批次目录并写入 original.md（C2 固化原文逐字副本）。 */
async function makeBatch(repo, label) {
  const batchDir = path.join(repo, "batch", label);
  const originalBytes = await fs.readFile(ORIGINAL_FILE);
  await writeBatchFile({ batchDir, fileName: BATCH_ORIGINAL_NAME, data: originalBytes });
  return { batchDir, originalBytes };
}

/**
 * 生成契约形态的工作稿（contracts/review-markdown.md 的 C2 示例）。
 * review=null 时人工复核保留斜杠星占位（验证失败）；否则填入允许取值。
 */
function draftText(review) {
  const reviewLine = review === null || review === undefined ? REVIEW_PLACEHOLDER : String(review);
  return [
    "C2. 验证章节包含过多低频、按子系统分支的测试步骤。",
    "   - 位置：",
    "     [AGENTS.md:84-140](file:///absolute/path/AGENTS.md)",
    "   - 判定依据：",
    "     AGENTSmd写作规范.md",
    "     「应当：只把项目最底层、最高频的约束写进 `AGENTS.md`。不要写那些低频或步骤较多的流程。」",
    "   - 判定证据：",
    "     第 84–140 行分别为审计配置、初始化、词典、依赖、审阅包、其他脚本及缺陷修复列出专用触发条件与测试步骤。",
    "   - 修订建议：把这些子系统级测试映射集中到专项验证指南，在 `AGENTS.md` 保留高频验证入口并链接至该指南。",
    "   - 审阅条目标识：AUDIT-DEMO-01/C2",
    "   - 模型来源：派发记录 gpt-6-luna，实际运行待核验",
    `   - 人工复核：${reviewLine}`,
    `   - 人工说明：${REASON_PLACEHOLDER}`,
    "",
  ].join("\n");
}

async function writeDraft(batchDir, review) {
  const work = draftText(review);
  await writeBatchFile({ batchDir, fileName: BATCH_WORK_NAME, data: work });
  return work;
}

/** 在批次目录写入 context.json（复用 C2 上下文，复核 SHA 指向夹具仓库基线提交）。 */
async function writeContext(batchDir, repo, reviewSha, baseFixSha) {
  const context = await readJsonFixture("c2-context.json");
  context.target.document = "AGENTS.md";
  context.target.auditedVersion = {
    commit: reviewSha,
    commitDate: new Date().toISOString(),
    verification: "T005 停点测试：自建临时目标仓库的复核基线。",
  };
  context.target.fixVersion = {
    commit: baseFixSha ?? reviewSha,
    commitDate: new Date().toISOString(),
    verification: "T005 停点测试：自建临时目标仓库。",
  };
  await writeBatchFile({
    batchDir,
    fileName: BATCH_CONTEXT_NAME,
    data: `${JSON.stringify(context, null, 2)}\n`,
  });
}

/** 交接指针只写工作稿绝对路径；指针文件放在临时根目录（允许位于批次目录外）。 */
async function writePointer(batchDir) {
  const pointerPath = path.join(tempRoot, `pointer-${cryptoRandom()}.json`);
  const draftPath = path.join(batchDir, BATCH_WORK_NAME);
  await writeFile(pointerPath, `${JSON.stringify({ draft: draftPath }, null, 2)}\n`);
  return pointerPath;
}

/** 模拟已完成的对账：在批次目录写入 reconcile.json（数据模型的对账证据形态）。 */
async function writeReconcileFixture(batchDir, originalBytes, workText, commit, parent) {
  const record = {
    schema: "review-evidence-reconcile/v1",
    batch: batchDir,
    workDigest: sha256Hex(Buffer.from(workText, "utf8")),
    originalDigest: sha256Hex(Buffer.from(originalBytes)),
    commit,
    parent,
    required: [{ document: "AGENTS.md", inCommitDiff: true }],
    reconciledAt: new Date().toISOString(),
  };
  await writeBatchFile({
    batchDir,
    fileName: BATCH_RECONCILE_NAME,
    data: `${JSON.stringify(record, null, 2)}\n`,
  });
}

/** 正式报告：含未填占位、缺结论章节与坏链接，任何符合契约的校验都会失败。 */
function malformedReport(reviewSha) {
  return [
    "# 内容质量报告",
    "",
    "## 审阅范围",
    "",
    `- AGENTS.md ${reviewSha.slice(0, 7)}：已审`,
    "",
    "## 问题",
    "",
    "C1. 示例问题。",
    "",
    "   - 位置：",
    "     [AGENTS.md:1-2](file:///x)",
    "   - 判定依据：",
    "     依据示例。",
    "   - 判定证据：",
    "     证据示例。",
    "   - 修订建议：",
    "     建议示例。",
    "   - 人工复核：/*确认缺陷｜确认误报｜证据不足｜范围外*/",
    "   - 勘误：[不存在的正式产物](not-generated-report.md)",
    "",
    "（缺少「## 结论」章节）",
    "",
  ].join("\n");
}

/** 正式综述：缺结论章节并引用不存在的产物。 */
function malformedSummary(reviewSha) {
  return [
    "# 审阅综述",
    "",
    "## 审阅范围与执行状态",
    "",
    `- AGENTS.md ${reviewSha.slice(0, 7)}：已审`,
    "",
    "## 覆盖与链接",
    "",
    "- 报告：[内容质量报告](report.md)",
    "- 缺失产物：[不存在的产物](not-generated-summary.md)",
    "",
    "（缺少「## 结论」章节）",
    "",
  ].join("\n");
}

/** 取输出首行，用于在断言消息中给出可定位的执行器诊断，避免整段 usage 刷屏。 */
function firstDiagnosticLine(result) {
  const line = `${result.stderr}\n${result.stdout}`
    .split(/\r?\n/)
    .map((value) => value.trim())
    .find((value) => value !== "");
  return line === undefined ? "(无输出)" : line;
}

/**
 * reconcile 停点的公共断言：退出码 1 且批次目录不出现 reconcile.json。
 * 当前 CLI 未接线 --pointer 时退出码为 2，属于预期红灯，消息中会给出实际值。
 */
async function expectReconcileStop(result, batchDir, label) {
  assertEqual(
    result.code,
    1,
    `${label}：reconcile 应退出 1（契约停点，当前实际 ${result.code}：${firstDiagnosticLine(result)}）`
  );
  assert(!(await batchExists(batchDir, BATCH_RECONCILE_NAME)), `${label}：不得创建 reconcile.json`);
}

// ─────────────────────────────────────────────────────────────────────────────
// 夹具准备
// ─────────────────────────────────────────────────────────────────────────────

try {
  await fs.mkdir(tempRoot, { recursive: true });

  // 各停点场景使用独立的目标仓库，避免工作区或提交状态互相污染。
  const repos = {};
  repos.verifyFail = await buildBaseRepo(); // 停点1：验证失败
  repos.missingCommit = await buildBaseRepo(); // 停点2：缺 --commit
  repos.withFix = await buildFixRepo(); // 停点5/8：单父修复提交
  repos.diffAbsent = await buildIrrelevantRepo(); // 停点4：必改文档不在差异
  repos.nonSingleParent = await buildMergeRepo(); // 停点3：非单父提交
  repos.newDiff = await buildLaterDiffRepo(); // 停点6：复核后新差异
  repos.uncommitted = await buildBaseRepo(); // 停点7：未提交修改

  // ── 夹具自检：复用已完成的批次/指针原语与 git 拓扑，锁定测试自身前提 ──

  await scenario("夹具: 交接指针只含 draft 且指向批次内 work.md（复用 T002 原语）", async () => {
    const { repo } = repos.verifyFail;
    const { batchDir } = await makeBatch(repo, "pointer-selfcheck");
    await writeDraft(batchDir, "确认缺陷");
    await writeContext(batchDir, repo, repos.verifyFail.base);
    const pointer = await writePointer(batchDir);
    const checked = await validateHandoffPointer(pointer);
    assertEqual(checked.ok, true, "T002 指针原语应判定指针有效");
    assertEqual(
      path.resolve(checked.batchDir),
      path.resolve(batchDir),
      "指针应解析到工作稿所在批次目录"
    );
  });

  await scenario("夹具: 修复提交为单父提交且 AGENTS.md 出现在相对父提交的差异中", async () => {
    const parents = await gitParents(repos.withFix.repo, repos.withFix.fix);
    assertEqual(parents.length, 1, "修复提交必须是单父提交");
    const names = await gitDiffNames(repos.withFix.repo, repos.withFix.base, repos.withFix.fix);
    assert(names.includes("AGENTS.md"), "修复提交相对父提交的差异必须包含 AGENTS.md");
  });

  await scenario("夹具: 无关提交的差异不含 AGENTS.md（必改文档未出现场景）", async () => {
    const names = await gitDiffNames(
      repos.diffAbsent.repo,
      repos.diffAbsent.base,
      repos.diffAbsent.irrelevant
    );
    assert(!names.includes("AGENTS.md"), "无关提交相对父提交的差异不得包含 AGENTS.md");
  });

  await scenario("夹具: 合并提交有两个父提交（非单父场景）", async () => {
    const parents = await gitParents(repos.nonSingleParent.repo, repos.nonSingleParent.mergeSha);
    assertEqual(parents.length, 2, "合并提交必须有两个父提交");
  });

  await scenario("夹具: 复核后目标文档确有新差异 / 工作区未提交修改", async () => {
    const names = await gitDiffNames(repos.newDiff.repo, repos.newDiff.base, repos.newDiff.later);
    assert(names.includes("AGENTS.md"), "后续提交必须修改 AGENTS.md（制造新差异）");
    const status = await runGitOk(repos.uncommitted.repo, [
      "status",
      "--porcelain",
      "--",
      "AGENTS.md",
    ]);
    assert(status.stdout.trim() === "", "基线后工作区 AGENTS.md 初始应无未提交修改");
  });

  // ── 停点1：工作稿验证失败 ──

  await scenario("停点: 工作稿验证失败时不创建 reconcile.json（退出码 1）", async () => {
    const { repo } = repos.verifyFail;
    const { batchDir } = await makeBatch(repo, "verify-fail");
    await writeDraft(batchDir, null); // 人工复核仍是 /*…*/ 占位 → 验证失败
    await writeContext(batchDir, repo, repos.verifyFail.base);
    const pointer = await writePointer(batchDir);
    const result = await runCli(["reconcile", "--pointer", pointer]);
    await expectReconcileStop(result, batchDir, "工作稿验证失败");
  });

  // ── 停点2：有必改项但缺 --commit ──

  await scenario("停点: 有必改项但缺 --commit 时不创建 reconcile.json（退出码 1）", async () => {
    const { repo } = repos.missingCommit;
    const { batchDir } = await makeBatch(repo, "missing-commit");
    await writeDraft(batchDir, "确认缺陷"); // 必改项指向 AGENTS.md
    await writeContext(batchDir, repo, repos.missingCommit.base);
    const pointer = await writePointer(batchDir);
    const result = await runCli(["reconcile", "--pointer", pointer]);
    await expectReconcileStop(result, batchDir, "有必改项但缺 --commit");
  });

  // ── 停点3：提交不是单父提交 ──

  await scenario(
    "停点: 有必改项但提交不是单父提交时不创建 reconcile.json（退出码 1）",
    async () => {
      const { repo, base, mergeSha } = repos.nonSingleParent;
      const { batchDir } = await makeBatch(repo, "non-single-parent");
      await writeDraft(batchDir, "确认缺陷");
      await writeContext(batchDir, repo, base);
      const pointer = await writePointer(batchDir);
      const result = await runCli(["reconcile", "--pointer", pointer, "--commit", mergeSha]);
      await expectReconcileStop(result, batchDir, "提交不是单父提交");
    }
  );

  // ── 停点4：必改文档未出现在提交差异 ──

  await scenario(
    "停点: 有必改项但必改文档未出现在提交差异时不创建 reconcile.json（退出码 1）",
    async () => {
      const { repo, base, irrelevant } = repos.diffAbsent;
      const { batchDir } = await makeBatch(repo, "doc-not-in-diff");
      await writeDraft(batchDir, "确认缺陷");
      await writeContext(batchDir, repo, base);
      const pointer = await writePointer(batchDir);
      const result = await runCli(["reconcile", "--pointer", pointer, "--commit", irrelevant]);
      await expectReconcileStop(result, batchDir, "必改文档未出现在提交差异");
    }
  );

  // ── 停点5：无必改项却带 --commit ──

  await scenario("停点: 无必改项却带 --commit 时不创建 reconcile.json（退出码 1）", async () => {
    const { repo, base, fix } = repos.withFix;
    const { batchDir } = await makeBatch(repo, "no-change-with-commit");
    await writeDraft(batchDir, "确认误报"); // 非必改项
    await writeContext(batchDir, repo, base);
    const pointer = await writePointer(batchDir);
    const result = await runCli(["reconcile", "--pointer", pointer, "--commit", fix]);
    await expectReconcileStop(result, batchDir, "无必改项却带 --commit");
  });

  // ── 停点6：无必改项但目标文档已有新差异 ──

  await scenario(
    "停点: 无必改项但目标文档相对复核 SHA 已有新差异时不创建 reconcile.json（退出码 1）",
    async () => {
      const { repo, base } = repos.newDiff; // 基线后 AGENTS.md 已被 later 提交修改
      const { batchDir } = await makeBatch(repo, "new-diff-no-change");
      await writeDraft(batchDir, "确认误报");
      await writeContext(batchDir, repo, base, repos.newDiff.later);
      const pointer = await writePointer(batchDir);
      const result = await runCli(["reconcile", "--pointer", pointer]);
      await expectReconcileStop(result, batchDir, "目标文档已有新差异");
    }
  );

  // ── 停点7：无必改项但目标文档有未提交修改 ──

  await scenario(
    "停点: 无必改项但目标文档有未提交修改时不创建 reconcile.json（退出码 1）",
    async () => {
      const { repo, base } = repos.uncommitted;
      const { batchDir } = await makeBatch(repo, "uncommitted-no-change");
      await writeDraft(batchDir, "确认误报");
      await writeContext(batchDir, repo, base);
      const pointer = await writePointer(batchDir);
      await writeFile(path.join(repo, "AGENTS.md"), "# AGENTS\n\n高频验证入口（未提交修改）\n");
      const result = await runCli(["reconcile", "--pointer", pointer]);
      await expectReconcileStop(result, batchDir, "目标文档有未提交修改");
    }
  );

  // ── 停点8：正式产物校验失败 ──

  await scenario(
    "停点: 正式产物校验失败时保留已有 reconcile.json 且不把工作稿打回（退出码 1）",
    async () => {
      const { repo, base, fix } = repos.withFix;
      const { batchDir, originalBytes } = await makeBatch(repo, "report-fail");
      const workText = await writeDraft(batchDir, "确认缺陷");
      await writeContext(batchDir, repo, base);
      await writeReconcileFixture(batchDir, originalBytes, workText, fix, base); // 已形成提交与 SHA
      await writeBatchFile({ batchDir, fileName: BATCH_REPORT_NAME, data: malformedReport(base) });
      await writeBatchFile({
        batchDir,
        fileName: BATCH_REVIEW_SUMMARY_NAME,
        data: malformedSummary(base),
      });

      const reconcileBefore = await readBatchFile({ batchDir, fileName: BATCH_RECONCILE_NAME });
      const workBefore = await readBatchFile({ batchDir, fileName: BATCH_WORK_NAME });
      const result = await runCli([
        "validate-report",
        "--draft",
        path.join(batchDir, BATCH_WORK_NAME),
      ]);
      assertEqual(
        result.code,
        1,
        `正式产物校验失败应退出 1（契约；当前实际 ${result.code}：${firstDiagnosticLine(result)}）`
      );

      const reconcileAfter = await readBatchFile({ batchDir, fileName: BATCH_RECONCILE_NAME });
      assert(reconcileAfter !== null, "正式产物校验失败后必须保留已有 reconcile.json");
      assert(
        Buffer.from(reconcileAfter).equals(Buffer.from(reconcileBefore)),
        "已有 reconcile.json 必须原样保留，不得被改写或删除"
      );
      const workAfter = await readBatchFile({ batchDir, fileName: BATCH_WORK_NAME });
      assert(
        Buffer.from(workAfter).equals(Buffer.from(workBefore)),
        "正式产物校验失败不得把工作稿打回（work.md 内容不变）"
      );
    }
  );
} finally {
  await fs.rm(tempRoot, { recursive: true, force: true });
}

// ─────────────────────────────────────────────────────────────────────────────
// 汇总与退出码
// ─────────────────────────────────────────────────────────────────────────────

const passed = results.filter((result) => result.status === "PASS").length;
const failed = results.filter((result) => result.status === "FAIL");
console.log(`\n停点契约测试汇总：PASS ${passed}，FAIL ${failed.length}`);
if (failed.length > 0) {
  console.log("以下场景为命令体（reconcile --pointer / validate-report --draft）尚未接线导致的");
  console.log("预期 TDD 红灯，待 T006–T010 落地后须转绿，并将失败原因逐一消解：");
  for (const failure of failed) {
    console.log(`  - ${failure.name}`);
  }
  process.exitCode = 1;
} else {
  console.log("全部停点契约场景通过。");
  process.exitCode = 0;
}
