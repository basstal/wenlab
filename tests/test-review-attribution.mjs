// tests/test-review-attribution.mjs — T015（003-retain-case-evidence，Phase 4 / US2 测试）。
//
// 本文件是用户故事 2「从同一份证据确定应修订的位置」的 T015 契约测试，先于 T016
// 实现任务，断言归因只使用批次内已留存的证据：
//
//   - 静态契约：evidence-attribution.mjs 与 evidence-cases.mjs 的源码不导入、
//     不调用 src/review/evidence-acceptance.mjs（acceptEvidence 等接收/例外入口
//     已随 T009 移除，本目录不再依赖该模块）；
//   - 静态契约：两个实现模块不得再导入已删除的批次原语（evidence-store.mjs 在
//     T003 后只导出 OUTPUT_* 输出目录原语；normalizeBatchDir、BATCH_*、readBatchFile
//     等旧名字已删除）；
//   - 运行时契约：在只准备了 batch/work.md、batch/trace.md、batch/reconcile.json
//     与 batch/cases/ 的批次目录上运行归因或案例查找，不读取 evidence-acceptance.mjs，
//     也不读取该四项以外的批次文件（例如 context.json、original.md、acceptance/）。
//
// 当前实现状态说明（工委 T015 的输入）：
//   - evidence-store.mjs 已迁移为 OUTPUT_* 输出目录原语；
//   - evidence-cases.mjs 与 evidence-attribution.mjs 仍从 evidence-store.mjs 导入
//     已删除的 normalizeBatchDir、BATCH_*、readBatchFile → 两个模块当前无法加载。
//   - 因此本测试的「运行时」场景现在会在断言处失败（预期红灯）：实现模块无法
//     加载本身就是批次目录契约尚未满足的证据；测试文件自身必须始终可加载。
//
// 本测试自身遵守两条硬约束：
//   - 顶层只导入 Node.js 标准库与 ./test-support.mjs，不导入 src/review 的旧批次
//     导出、也不导入当前无法加载的实现模块（实现模块全部改用动态 import，在
//     场景内捕获加载失败并转换为断言失败）；
//   - 临时目录固定使用 <repo>/.tmp/orchestration/t015-run/。
//
// 运行：node ./tests/test-review-attribution.mjs
// 退出码：0 = 全部场景通过（含实现已满足批次目录契约的绿灯情形）；
//         1 = 存在未通过场景（当前预期：静态旧导入断言与运行时场景红灯）。
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { assert, repoRoot } from "./test-support.mjs";

// ---------------------------------------------------------------------------
// 测试自身文档化自检：本文件绝不导入 src/review 的已删除批次导出。
// ---------------------------------------------------------------------------

/** 已删除的批次原语（evidence-store.mjs 迁移 OUTPUT_* 前的旧导出）。 */
const DELETED_BATCH_EXPORTS = Object.freeze([
  "normalizeBatchDir",
  "BATCH_ARTIFACTS",
  "BATCH_CASES_DIR",
  "BATCH_CONTEXT_NAME",
  "BATCH_RECONCILE_NAME",
  "BATCH_TRACE_NAME",
  "BATCH_WORK_NAME",
  "readBatchFile",
  "readBatchCaseFile",
  "writeBatchFile",
  "writeBatchCaseFile",
  "resolveBatchPath",
]);

/** T015 临时根目录（唯一允许的临时位置）。 */
const T015_RUN_ROOT = path.join(repoRoot, ".tmp", "orchestration", "t015-run");

/** T015 场景创建的临时批次目录登记，统一在 finally 回收。 */
const t015TempRoots = [];

/** 运行时场景使用的案例身份与轮次。 */
const T015_CASE_ID = "att-t015-batch-only";
const T015_RUN_ID = "attribution-t015";

// ---------------------------------------------------------------------------
// 场景运行器：逐场景记录结果，继续执行后续场景，最后汇总并设置退出码。
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// T015 静态契约
// ---------------------------------------------------------------------------

/** 读取实现模块源码文本。 */
async function sourceText(relativePath) {
  return await fs.readFile(path.join(repoRoot, relativePath), "utf8");
}

/**
 * 断言源码文本不导入、不调用 evidence-acceptance.mjs。
 * 只检查 import / 调用本身，不把注释中的说明文字计入。
 */
function assertNoEvidenceAcceptanceUsage(label, source) {
  assert(
    !/from\s*["']\.\/evidence-acceptance(?:\.mjs)?["']/.test(source),
    `${label} 不应静态导入 ./evidence-acceptance.mjs`
  );
  assert(
    !/import\s*\(\s*["'][^"']*evidence-acceptance/.test(source),
    `${label} 不应动态导入 evidence-acceptance.mjs`
  );
  assert(
    !source.includes("acceptEvidence"),
    `${label} 不应调用 acceptEvidence（T009 已移除的接收入口）`
  );
}

/**
 * 断言源码不导入任何已删除的批次原语（旧 evidence-store 导出）。
 * 返回当前仍被导入的旧名字列表（空数组表示已满足）。
 */
function deletedBatchImportsStillUsed(source) {
  const storeImportMatch = source.match(
    /import\s*\{([^}]*)\}\s*from\s*["'][^"']*evidence-store\.mjs["']/
  );
  if (!storeImportMatch) {
    return [];
  }
  const importedNames = storeImportMatch[1]
    .split(",")
    .map((part) => part.trim().split(/\s+as\s+/)[0].trim())
    .filter((name) => name !== "");
  return importedNames.filter(
    (name) => DELETED_BATCH_EXPORTS.includes(name) || name.startsWith("BATCH_")
  );
}

// ---------------------------------------------------------------------------
// T015 运行时场景：批次目录只含四项
// ---------------------------------------------------------------------------

/**
 * 创建只包含 batch/work.md、batch/trace.md、batch/reconcile.json 与 batch/cases/
 * 四项的批次目录（目录内不放 context.json、original.md、acceptance/），返回
 * batchDir。使用 .tmp/orchestration/t015-run/ 下的唯一子目录。
 */
async function makeT015BatchOnlyDir() {
  const id = crypto.randomUUID().replaceAll("-", "");
  const batchDir = path.join(T015_RUN_ROOT, `t015-batch-only-${id}`);
  await fs.mkdir(path.join(batchDir, "cases"), { recursive: true });
  t015TempRoots.push(batchDir);

  // 固定产物 work.md：审阅工作稿。
  await fs.writeFile(
    path.join(batchDir, "work.md"),
    [
      "# 审阅工作稿",
      "",
      "T015 批次的审阅工作稿：本批次只含 batch/work.md、batch/trace.md、",
      "batch/reconcile.json 与 batch/cases/，不读取 context.json、original.md",
      "或 acceptance/。",
      "",
    ].join("\n"),
    "utf8"
  );
  // 固定产物 trace.md：留痕。
  await fs.writeFile(
    path.join(batchDir, "trace.md"),
    ["# 留痕", "", "T015 批次留痕（固定产物 trace.md，无待填字段）。", ""].join("\n"),
    "utf8"
  );
  // 固定产物 reconcile.json：对账证据（含 runId 与 commit SHA）。
  await fs.writeFile(
    path.join(batchDir, "reconcile.json"),
    `${JSON.stringify(
      {
        runId: T015_RUN_ID,
        commitSha: "21e4adc2a1b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e",
        reviewCommit: "21e4adc2a1b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e",
        workDigest: "t015-work-digest",
        traceDigest: "t015-trace-digest",
        note: "T015 对账证据：案例由批次目录 cases/ 提供，归因只读批次内四项。",
      },
      null,
      2
    )}\n`,
    "utf8"
  );
  // 固定产物 cases/：一张案例草稿（唯一人工字段为「回归结果」）。
  await fs.writeFile(
    path.join(batchDir, "cases", `${T015_CASE_ID}.md`),
    [
      `# 案例草稿：${T015_CASE_ID}`,
      "",
      `- 案例身份：${T015_CASE_ID}（工具从留痕/夹具生成；案例草稿唯一人工字段为「回归结果」）`,
      `- 轮次：${T015_RUN_ID}`,
      "- 状态：初始待验证（initial-pending）",
      "- 关联条目：（未填条目标识）",
      "- 原问题：待核对",
      "- 历史规范：待核对（当时适用的 L1/L2/L3 或引用条文无法获取）",
      "- 影响范围：待核对（被审文档与影响条文无法确定）",
      "- 预期行为：缺失证据（无法从已有材料推导验收条件，案例保持开放，待回归前冻结预期）",
      `- 证据来源：案例草稿 ${T015_CASE_ID}.md（位于批次目录 cases/）`,
      "",
      "## 回归结果",
      "",
      "/*填写通过、未通过或无法判定，说明实际观察并关联运行证据*/",
      "",
    ].join("\n"),
    "utf8"
  );
  return batchDir;
}

/** 加载实现模块；加载失败时转换为带上下文的断言式失败（预期红灯）。 */
async function loadT015Module(relativePath) {
  const moduleUrl = pathToFileURL(path.join(repoRoot, relativePath)).href;
  try {
    return await import(moduleUrl);
  } catch (loadFailure) {
    throw new Error(
      `T015 运行时依赖 ${relativePath} 当前无法加载，批次目录契约未满足（预期红灯，T016 应修复）：` +
        `${loadFailure.message}`,
      { cause: loadFailure }
    );
  }
}

/**
 * 在调用 fn 期间追踪 fs/promises 的 readFile / readdir 目标路径。
 * 返回值含 readFiles（文件读取目标）与 readDirs（目录列表目标）。
 */
async function withBatchReadTracking(fn) {
  const fsp = (await import("node:fs/promises")).default;
  const originalReadFile = fsp.readFile;
  const originalReaddir = fsp.readdir;
  const readFiles = [];
  const readDirs = [];
  fsp.readFile = async function (target, ...rest) {
    readFiles.push(path.resolve(String(target)));
    return originalReadFile.call(fsp, target, ...rest);
  };
  fsp.readdir = async function (target, ...rest) {
    readDirs.push(path.resolve(String(target)));
    return originalReaddir.call(fsp, target, ...rest);
  };
  try {
    const runResult = await fn();
    return { readFiles, readDirs, runResult };
  } finally {
    fsp.readFile = originalReadFile;
    fsp.readdir = originalReaddir;
  }
}

/** 断言某文件读取目标在四项批次清单之内（work.md / trace.md / reconcile.json / cases/**）。 */
function assertAllowedBatchRead(batchDir, target) {
  const relative = path.relative(batchDir, target).split(path.sep).join("/");
  const allowed =
    relative === "work.md" ||
    relative === "trace.md" ||
    relative === "reconcile.json" ||
    relative.startsWith("cases/");
  assert(
    allowed,
    `归因/案例查找读取了四项以外的批次文件：${target}（批次目录 ${batchDir}）`
  );
}

/** 运行批次的案例查找与归因，并校验只读四项、不读 evidence-acceptance.mjs。 */
async function runAndVerifyBatchOnly(batchDir) {
  const acceptanceModulePath = path.resolve(
    repoRoot,
    "src",
    "review",
    "evidence-acceptance.mjs"
  );

  // 实现模块动态加载（当前预期：evidence-cases / evidence-attribution 加载失败）。
  const casesMod = await loadT015Module("src/review/evidence-cases.mjs");
  const attributionMod = await loadT015Module("src/review/evidence-attribution.mjs");

  assert(
    typeof casesMod.collectCasesFromBatch === "function",
    "evidence-cases.mjs 应导出批次目录入口 collectCasesFromBatch"
  );
  assert(
    typeof attributionMod.attributeBatchCases === "function",
    "evidence-attribution.mjs 应导出批次目录入口 attributeBatchCases"
  );

  const tracked = await withBatchReadTracking(async () => {
    const records = await casesMod.collectCasesFromBatch(batchDir);
    const attribution = await attributionMod.attributeBatchCases(batchDir, {
      caseIds: [T015_CASE_ID],
    });
    return { records, attribution };
  });

  // 案例查找必须从批次目录 cases/ 找回本批次案例。
  assert(
    Array.isArray(tracked.runResult.records) &&
      tracked.runResult.records.some((record) => record.caseId === T015_CASE_ID),
    `案例查找应从批次目录 cases/ 按 caseId 找回 ${T015_CASE_ID}`
  );
  // 归因必须给出本批次案例的决定（未命中也是契约破坏）。
  assert(
    Array.isArray(tracked.runResult.attribution?.decisions) &&
      tracked.runResult.attribution.decisions.some(
        (entry) => entry.caseId === T015_CASE_ID && entry.decision !== null
      ),
    `归因应对批次案例 ${T015_CASE_ID} 给出决定（不依赖 evidence-acceptance.mjs）`
  );

  // 不读取四项以外的任何批次文件（context.json / original.md / acceptance/ 等）。
  for (const target of tracked.readFiles) {
    assertAllowedBatchRead(batchDir, target);
  }
  // 目录列表（readdir）只允许批次目录本身或其内部。
  for (const target of tracked.readDirs) {
    const relative = path.relative(batchDir, target);
    const inside =
      relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
    assert(
      inside,
      `目录列表越出批次目录：${target}（批次目录 ${batchDir}）`
    );
  }
  // 全程不读取 evidence-acceptance.mjs。
  assert(
    !tracked.readFiles.includes(acceptanceModulePath),
    "归因/案例查找读取了 src/review/evidence-acceptance.mjs（不应依赖该模块）"
  );
}

// ---------------------------------------------------------------------------
// 测试自身约束自检（说明性场景，始终应通过）
// ---------------------------------------------------------------------------

await scenario("T015 自检：测试自身不导入 src/review 的旧批次导出", async () => {
  const ownSource = await fs.readFile(
    path.join(repoRoot, "tests", "test-review-attribution.mjs"),
    "utf8"
  );
  const implImports = [...ownSource.matchAll(/^\s*import\s+.*?from\s*["']\.\.\/src\/review\//gm)]
    .map((match) => match[0].trim());
  for (const statement of implImports) {
    assert(
      !DELETED_BATCH_EXPORTS.some((name) => new RegExp(`\\b${name}\\b`).test(statement)) &&
        !/BATCH_[A-Z_]+/.test(statement),
      `测试自身不应静态导入 src/review 的已删除批次原语：${statement}`
    );
  }
});

// ---------------------------------------------------------------------------
// 静态契约场景
// ---------------------------------------------------------------------------

await scenario(
  "T015 静态契约：evidence-attribution.mjs 与 evidence-cases.mjs 不导入、不调用 evidence-acceptance.mjs",
  async () => {
    for (const [label, relativePath] of [
      ["evidence-attribution.mjs", "src/review/evidence-attribution.mjs"],
      ["evidence-cases.mjs", "src/review/evidence-cases.mjs"],
    ]) {
      const source = await sourceText(relativePath);
      assertNoEvidenceAcceptanceUsage(label, source);
    }
  }
);

await scenario(
  "T015 静态契约：两个实现模块不再导入已删除的批次原语（normalizeBatchDir / BATCH_* / readBatchFile）",
  async () => {
    const offenders = [];
    for (const [label, relativePath] of [
      ["evidence-attribution.mjs", "src/review/evidence-attribution.mjs"],
      ["evidence-cases.mjs", "src/review/evidence-cases.mjs"],
    ]) {
      const source = await sourceText(relativePath);
      const stillUsed = deletedBatchImportsStillUsed(source);
      for (const name of stillUsed) {
        offenders.push(`${label} 仍导入 ${name}`);
      }
    }
    assert(
      offenders.length === 0,
      `实现模块仍导入已删除的批次原语（T016 应清理，当前为预期红灯）：\n  ${offenders.join("\n  ")}`
    );
  }
);

// ---------------------------------------------------------------------------
// 运行时契约场景：批次目录只含四项
// ---------------------------------------------------------------------------

await scenario(
  "T015 运行时契约：归因/案例查找在只含 work.md/trace.md/reconcile.json/cases/ 的批次目录上只读该项目、不读 evidence-acceptance.mjs",
  async () => {
    const batchDir = await makeT015BatchOnlyDir();
    // 复核批次目录现状：恰好四项，无 acceptance/。
    const entries = await fs.readdir(batchDir);
    const entryNames = entries.map((entry) => (typeof entry === "string" ? entry : String(entry)));
    for (const fixedName of ["work.md", "trace.md", "reconcile.json", "cases"]) {
      assert(entryNames.includes(fixedName), `批次目录必须固定包含 ${fixedName}`);
    }
    assert(!entryNames.includes("acceptance"), "批次目录不得包含 acceptance/ 接收目录");
    assert(
      !entryNames.includes("context.json") && !entryNames.includes("original.md"),
      "批次目录不得包含 context.json 或 original.md"
    );

    await runAndVerifyBatchOnly(batchDir);
  }
);

// ---------------------------------------------------------------------------
// 汇总与退出码
// ---------------------------------------------------------------------------

// 回收临时批次目录（无论通过或失败都清理，保留 .tmp/orchestration/t015-run/ 本身）。
for (const batchDir of t015TempRoots) {
  await fs.rm(batchDir, { recursive: true, force: true }).catch((error) => {
    console.log(`  cleanup failed for ${batchDir}: ${error.message}`);
  });
}

const passed = results.filter((result) => result.status === "PASS").length;
const failed = results.filter((result) => result.status === "FAIL");
console.log(`\nT015 契约测试汇总：PASS ${passed}，FAIL ${failed.length}`);
if (failed.length > 0) {
  console.log("以下场景未通过：");
  for (const failure of failed) {
    console.log(`  - ${failure.name}`);
  }
  process.exitCode = 1;
} else {
  console.log("全部 T015 场景通过（实现已满足批次目录契约，属于绿灯）。");
  process.exitCode = 0;
}
