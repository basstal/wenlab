import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { assert, repoRoot } from "./test-support.mjs";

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

const T015_RUN_ROOT = path.join(repoRoot, ".tmp", "orchestration", "t015-run");

const t015TempRoots = [];

const T015_ITEM_ID = "att-t015-batch-only";
const T015_RUN_ID = "attribution-t015";
const T015_CASE_ID = `CASE-${T015_RUN_ID}-${T015_ITEM_ID}`;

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

async function sourceText(relativePath) {
  return await fs.readFile(path.join(repoRoot, relativePath), "utf8");
}

function assertNoAcceptEvidenceUsage(label, source) {
  assert(
    !source.includes("acceptEvidence"),
    `${label} 不应调用 acceptEvidence（T009 已移除的接收入口）`
  );
}

function deletedBatchImportsStillUsed(source) {
  const storeImportMatch = source.match(
    /import\s*\{([^}]*)\}\s*from\s*["'][^"']*evidence-store\.mjs["']/
  );
  if (!storeImportMatch) {
    return [];
  }
  const importedNames = storeImportMatch[1]
    .split(",")
    .map((part) =>
      part
        .trim()
        .split(/\s+as\s+/)[0]
        .trim()
    )
    .filter((name) => name !== "");
  return importedNames.filter(
    (name) => DELETED_BATCH_EXPORTS.includes(name) || name.startsWith("BATCH_")
  );
}

async function makeT015BatchOnlyDir() {
  const id = crypto.randomUUID().replaceAll("-", "");
  const batchDir = path.join(T015_RUN_ROOT, `t015-batch-only-${id}`);
  await fs.mkdir(batchDir, { recursive: true });
  t015TempRoots.push(batchDir);

  await fs.writeFile(
    path.join(batchDir, "work.md"),
    [
      "# 审阅工作稿",
      "",
      "C1. T015 归因夹具",
      "   - 位置：",
      "     [AGENTS.md:1](file:///D:/tmp/repo/AGENTS.md#1)",
      "   - 判定依据：",
      "     docs/rules/l2/AGENTSmd写作规范.md R9",
      "     「应当：只把项目最底层、最高频的约束写进 `AGENTS.md`。不要写那些低频或步骤较多的流程。」",
      "   - 判定证据：",
      "     T015 只从工作稿与对账证据还原条目。",
      "   - 修订建议：保持工作稿条目可回查。",
      `   - 审阅条目标识：${T015_ITEM_ID}`,
      "   - 人工复核：确认缺陷",
      "   - 人工说明：",
      "",
    ].join("\n"),
    "utf8"
  );
  await fs.writeFile(
    path.join(batchDir, "reconcile.json"),
    `${JSON.stringify(
      {
        runId: T015_RUN_ID,
        commit: "21e4adc2a1b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e",
        reviewCommit: "21e4adc2a1b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e",
        workDigest: "t015-work-digest",
        note: "T015 对账证据：归因只读工作稿与对账证据。",
      },
      null,
      2
    )}\n`,
    "utf8"
  );
  return batchDir;
}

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

function assertAllowedBatchRead(batchDir, target) {
  const resolved = path.resolve(target);
  const relative = path.relative(batchDir, resolved).split(path.sep).join("/");
  const allowedBatch = relative === "work.md" || relative === "reconcile.json";
  const routeFile = path.join(repoRoot, "docs", "文章类型路由.csv");
  const allowedRoute =
    process.platform === "win32"
      ? resolved.toLowerCase() === routeFile.toLowerCase()
      : resolved === routeFile;
  assert(
    allowedBatch || allowedRoute,
    `归因/案例查找读取了批次工作稿、对账证据和路由表以外的文件：${target}（批次目录 ${batchDir}）`
  );
}

async function runAndVerifyBatchOnly(batchDir) {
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

  assert(
    Array.isArray(tracked.runResult.records) &&
      tracked.runResult.records.some((record) => record.caseId === T015_CASE_ID),
    `案例查找应从工作稿按条目标识找回 ${T015_CASE_ID}`
  );
  assert(
    Array.isArray(tracked.runResult.attribution?.decisions) &&
      tracked.runResult.attribution.decisions.some(
        (entry) => entry.caseId === T015_CASE_ID && entry.decision !== null
      ),
    `归因应对批次案例 ${T015_CASE_ID} 给出决定`
  );

  for (const target of tracked.readFiles) {
    assertAllowedBatchRead(batchDir, target);
  }
  for (const target of tracked.readDirs) {
    const relative = path.relative(batchDir, target);
    const inside = relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
    assert(inside, `目录列表越出批次目录：${target}（批次目录 ${batchDir}）`);
  }
}

await scenario("T015 自检：测试自身不导入 src/review 的旧批次导出", async () => {
  const ownSource = await fs.readFile(
    path.join(repoRoot, "tests", "test-review-attribution.mjs"),
    "utf8"
  );
  const implImports = [
    ...ownSource.matchAll(/^\s*import\s+.*?from\s*["']\.\.\/src\/review\//gm),
  ].map((match) => match[0].trim());
  for (const statement of implImports) {
    assert(
      !DELETED_BATCH_EXPORTS.some((name) => new RegExp(`\\b${name}\\b`).test(statement)) &&
        !/BATCH_[A-Z_]+/.test(statement),
      `测试自身不应静态导入 src/review 的已删除批次原语：${statement}`
    );
  }
});

await scenario(
  "T015 静态契约：evidence-attribution.mjs 与 evidence-cases.mjs 不调用 acceptEvidence",
  async () => {
    for (const [label, relativePath] of [
      ["evidence-attribution.mjs", "src/review/evidence-attribution.mjs"],
      ["evidence-cases.mjs", "src/review/evidence-cases.mjs"],
    ]) {
      const source = await sourceText(relativePath);
      assertNoAcceptEvidenceUsage(label, source);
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

await scenario(
  "T015 运行时契约：归因/案例查找在只含 work.md/reconcile.json 的批次目录上只读该项目",
  async () => {
    const batchDir = await makeT015BatchOnlyDir();
    const entries = await fs.readdir(batchDir);
    const entryNames = entries.map((entry) => (typeof entry === "string" ? entry : String(entry)));
    for (const fixedName of ["work.md", "reconcile.json"]) {
      assert(entryNames.includes(fixedName), `批次目录必须固定包含 ${fixedName}`);
    }
    assert(!entryNames.includes("trace.md"), "批次目录不得再要求 trace.md");
    assert(!entryNames.includes("acceptance"), "批次目录不得包含 acceptance/ 接收目录");
    assert(
      !entryNames.includes("context.json") && !entryNames.includes("original.md"),
      "批次目录不得包含 context.json 或 original.md"
    );

    await runAndVerifyBatchOnly(batchDir);
  }
);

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
