// tests/test-review-regression.mjs — T018（Phase 5 / US3）关闭契约验收测试。
//
// 本轮只写测试、不改回归实现。验收对象是 src/review/evidence-regression.mjs 的
// 关闭路径对「同批次 batch/reconcile.json 的 commit SHA」的绑定契约；T019 将按
// 此契约从关闭路径删除例外补核与接收版本残留，本文件的红色场景届时转绿。
//
// T018 关闭契约（spec.md FR-031 条件 2 / data-model.md「回归计划及运行」）：
//   - 关闭只绑定案例所在批次目录 batch/reconcile.json 的 commit SHA，覆盖 SHA
//     必须等于该值才关闭；测试从与案例同目录的 batch/reconcile.json 实读该 SHA，
//     且不把 receivedVersion /「实际接收版本」传给关闭函数来制造通过；
//   - 覆盖 SHA 与同目录 batch/reconcile.json 的 commit SHA 不一致时保持待验证
//     （version-mismatch），不得关闭；
//   - 对账文件缺失或没有 commit SHA（对账未完成）时保持待验证（missing-reconcile），
//     不得关闭；
//   - 关闭路径源码不再出现「实际接收版本」、receivedVersion、exceptionFulfilled、
//     exception-pending 标识。T019 删除前该断言为预期红（本任务验收即为退出码 1
//     且失败原因是接收版本/例外补核仍在）。
//
// 本文件只在线性模块面（checkRegressionClose）做关闭契约断言。旧的十类回归场景（模型来源、历史观察与对照、必验案例及排除
// 理由、改变计划、结果不稳定、缺基线、无需持久修订、复发重开等）不依赖已删除
// 导出，继续保留并直接断言真实模块。
//
// 运行：node ./tests/test-review-regression.mjs
// 退出码：0 = 全部契约场景通过；1 = 存在未通过场景（汇总中列出清单）。
// 预期（T019 之前）：仅「关闭路径不再出现接收版本/例外补核标识」场景为红。
import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {
  checkRegressionClose,
  classifyRegressionObservation,
  freezeRegressionPlan,
  latestRegressionPlan,
  MODEL_VERIFICATIONS,
  OBSERVATION_STATUSES,
  planGaps,
  recordHistoricalObservation,
  recordObservation,
  regressionLedgerStatus,
  reviseRegressionPlan,
  summarizeRegressionRuns,
  validateRegressionPlan,
} from "../src/review/evidence-regression.mjs";
import { CASE_STATUS, findCases, normalizeCaseRecord } from "../src/review/evidence-cases.mjs";
import {
  OUTPUT_RECONCILE_NAME,
  readOutputFile,
  writeOutputFile,
} from "../src/review/evidence-store.mjs";
import { assert, assertEqual, repoRoot } from "./test-support.mjs";

// ---------------------------------------------------------------------------
// 契约常量（与 tests/fixtures/review-evidence/regression-cases.json 一致）
// ---------------------------------------------------------------------------

const REGRESSION_FIXTURE = path.join(
  repoRoot,
  "tests",
  "fixtures",
  "review-evidence",
  "regression-cases.json"
);

/** 任务要求覆盖的十类回归场景（T027 验收清单，与夹具 contract.coverage 一致）。 */
const REQUIRED_COVERAGE = Object.freeze([
  "模型来源",
  "历史观察与对照",
  "必验案例及排除理由",
  "改变计划",
  "结果不稳定",
  "缺基线",
  "接收版本不符",
  "通过关闭",
  "无需持久修订",
  "复发重开",
]);

/**
 * 关闭核验的问题码契约（与夹具 contract.problemCodes 一致；T018 起关闭只绑定
 * 同批次 batch/reconcile.json 的 commit SHA：版本不一致 version-mismatch、对账
 * 未完成 missing-reconcile，不再有依赖例外补核的 exception-pending）。
 */
const PROBLEM_CODES = Object.freeze({
  versionMismatch: "version-mismatch",
  missingReconcile: "missing-reconcile",
  missingBaseline: "missing-baseline",
  mandatoryNotRun: "mandatory-not-run",
  unstable: "unstable",
  coChangeUncontrolled: "co-change-uncontrolled",
  reopenedOnRecurrence: "reopened-on-recurrence",
  missingRun: "missing-run",
});

// T018 起「对账留下的提交」默认取同批次 batch/reconcile.json 的 commit SHA（不再
// 来自 acceptance/ 接收记录或例外补核）；21e4adc 是 C2 落地的对账提交
// （quickstart.md 第 3 节），本文件用它作为 reconcile.json 的 commit 夹具。
const RECONCILE_SHA = "21e4adc";
const RUN_ID = "regression-t018";
const RECORDED_AT = "2026-12-18T08:00:00+08:00";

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

const fixture = JSON.parse(await fs.readFile(REGRESSION_FIXTURE, "utf8"));

// ---------------------------------------------------------------------------
// 计划与台账构建契约（T028 freezeRegressionPlan 的真实输入形态）。
// ---------------------------------------------------------------------------

function clonePlanData(base) {
  return JSON.parse(JSON.stringify(base));
}

/** 浅合并一层的计划数据覆盖（input/run/models 按对象合并，scope/exclusions 整体替换）。 */
function mergePlanData(base, overrides) {
  const merged = clonePlanData(base);
  if (overrides === null || typeof overrides !== "object" || Array.isArray(overrides)) {
    return merged;
  }
  for (const key of ["input", "run", "models"]) {
    const value = overrides[key];
    if (value && typeof value === "object" && !Array.isArray(value)) {
      merged[key] = { ...(merged[key] ?? {}), ...value };
    }
  }
  for (const key of ["scope", "exclusions"]) {
    if (Array.isArray(overrides[key])) {
      merged[key] = clonePlanData(overrides[key]);
    }
  }
  if (typeof overrides.expectedBehavior === "string") {
    merged.expectedBehavior = overrides.expectedBehavior;
  }
  if (typeof overrides.notes === "string") {
    merged.notes = overrides.notes;
  }
  return merged;
}

/** 按夹具计划模板冻结首个回归计划并建立台账。 */
function freezeLedger(planName, { caseId = "reg-close-by-pass", overrides } = {}) {
  const template = fixture.plans[planName];
  assert(template, `夹具缺少计划模板：${planName}`);
  const plan = mergePlanData(template.plan, overrides);
  const { ledger, plan: frozen } = freezeRegressionPlan({
    caseId,
    runId: RUN_ID,
    plan,
    recordedAt: RECORDED_AT,
  });
  return { ledger, plan: frozen, template };
}

/** 在当前最新计划版本上记录一次对照回归观察（T028 recordObservation 契约）。 */
function observe(
  ledger,
  { runNo, status, result, evidence = "run-evidence", aspect, modelRef, inputRef, notes } = {}
) {
  const planVersion = latestRegressionPlan(ledger).planVersion;
  return recordObservation(ledger, {
    planVersion,
    runNo,
    recordedAt: RECORDED_AT,
    result: result ?? `运行 #${runNo} 的观察结果`,
    notes,
    evidence,
    status,
    aspect,
    modelRef,
    inputRef,
  });
}

/** 断言台账内合并问题码契约出现在 checkRegressionClose 的 problems 中（T030 契约）。 */
function assertProblemCode(close, code, message) {
  assert(
    Array.isArray(close.problems) && close.problems.some((problem) => problem.code === code),
    `${message}（T030 契约问题码 ${code} 缺失）`
  );
}

// ---------------------------------------------------------------------------
// T018：同批次 batch/reconcile.json 夹具（evidence-store 输出目录原语，临时目录
// 只用 .tmp/orchestration/t018-run/）
// ---------------------------------------------------------------------------

/** 生成临时批次（=输出）目录：<repoRoot>/.tmp/orchestration/t018-run/regression-<rand>/<caseId>。 */
function tempBatchDir(caseId) {
  return path.join(
    repoRoot,
    ".tmp",
    "orchestration",
    "t018-run",
    `regression-${randomBytes(4).toString("hex")}`,
    caseId
  );
}

/** 模拟已完成的对账证据 reconcile.json（数据模型的对账证据形态，commit 为对账留下的 SHA）。 */
function reconcileFixture(batchDir, commit) {
  return {
    schema: "review-evidence-reconcile/v1",
    batch: batchDir,
    workDigest: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    originalDigest: "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210",
    commit,
    parent: "43ab04f",
    hasRequiredChanges: true,
    required: [{ document: "AGENTS.md", inCommitDiff: true }],
    noNewDiffVerified: false,
    reconciledAt: RECORDED_AT,
  };
}

/**
 * 建立同批次回归夹具：在 .tmp/orchestration/t018-run/ 创建输出目录，用
 * evidence-store 输出目录原语写入 batch/reconcile.json（缺省含 commit SHA）。
 * 回调结束后整目录清理。返回的 reconcileCommit 是测试从同目录
 * batch/reconcile.json 实读回的对账 SHA；文件缺失或 commit 为空时返回 ""
 * （对账未完成）。
 */
async function withRegressionBatch(
  { caseId, coveredSha, reconcileCommit, withReconcile = true },
  fn
) {
  const batchDir = tempBatchDir(caseId);
  await fs.mkdir(batchDir, { recursive: true });
  try {
    if (withReconcile) {
      await writeOutputFile({
        outputDir: batchDir,
        name: OUTPUT_RECONCILE_NAME,
        data: `${JSON.stringify(reconcileFixture(batchDir, reconcileCommit), null, 2)}\n`,
      });
    }
    const bytes = await readOutputFile({ outputDir: batchDir, name: OUTPUT_RECONCILE_NAME });
    let boundCommit = "";
    if (bytes !== null) {
      const record = JSON.parse(bytes.toString("utf8").replace(/^\uFEFF/, ""));
      boundCommit = String(record?.commit ?? "").trim();
    }
    return await fn({ batchDir, caseId, coveredSha, reconcileCommit: boundCommit });
  } finally {
    await fs.rm(path.dirname(batchDir), { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// 场景：已落地契约（T023 / T028 / T029，应即时应通过）
// ---------------------------------------------------------------------------

// -- 模型来源（FR-025/US3 场景 6 / SC-009）-------------------------------------

await scenario(
  "模型来源：冻结计划保留基线/复跑模型标识、可得版本与核验状态（FR-025）",
  async () => {
    const { plan } = freezeLedger("reg-close-by-pass");
    assertEqual(planGaps(plan).length, 0, "模型齐备时计划不应有缺项");
    assertEqual(plan.models.baseline.model, "model-a", "基线模型标识须保留");
    assertEqual(plan.models.baseline.availableVersion, "1.2.0", "基线模型可得版本须保留");
    assertEqual(plan.models.baseline.verification, "verified", "基线模型来源核验须保留");
    assertEqual(plan.models.rerun.model, "model-a", "复跑模型标识须保留");
    assertEqual(plan.models.rerun.availableVersion, "1.2.0", "复跑模型可得版本须保留");
    assertEqual(plan.models.rerun.verification, "verified", "复跑模型来源核验须保留");
    for (const verification of Object.values(MODEL_VERIFICATIONS)) {
      assert(
        ["verified", "unverified", "unknown"].includes(verification),
        "模型核验状态须区分已核验/未核验/未知（FR-024/FR-025）"
      );
    }
  }
);

await scenario("模型来源：基线与复跑模型均未记录时标缺项并保持待验证（FR-025）", async () => {
  const { ledger, plan, template } = freezeLedger("reg-missing-model");
  assertEqual(
    JSON.stringify(planGaps(plan)),
    JSON.stringify(template.expectedGaps),
    "缺模型必须标记 missing-model（FR-025）"
  );
  assertEqual(validateRegressionPlan(plan).valid, false, "缺模型时计划不就绪");
  assertEqual(regressionLedgerStatus(ledger).ready, false, "缺模型时保持待验证");
});

await scenario(
  "模型来源：规范与模型同时变化时保留观测并要求受控验证（FR-025/FR-031 条件 4）",
  async () => {
    const { ledger } = freezeLedger("reg-co-change");
    // 模型与规范同时变化：另起计划版本并记录调整理由（含条文/规范变化）。
    const revised = reviseRegressionPlan(ledger, {
      changes: { run: { runCount: 3 } },
      reason: "修订规范条文并同时更换复跑模型（模型与规范同时变化，FR-025）",
      recordedAt: RECORDED_AT,
    });
    assertEqual(revised.created, true, "规范与模型共同变化须另起计划版本");
    assertEqual(revised.planVersion, 2, "共同变化后的计划版本递增");

    // 未作隔离验证（注意避开「隔离验证」等受控标记）→ validationRequired（不能单独归因，
    // 关闭前须补控制条件验证）。
    const withoutControl = summarizeRegressionRuns(revised.ledger, {
      regressionResult: "通过。模型与规范同时变化，未检验规范修订效果",
    });
    assertEqual(withoutControl.combinedChange.modelChanged, true, "模型变化必须如实记录");
    assertEqual(withoutControl.combinedChange.normsChanged, true, "规范变化必须如实记录");
    assertEqual(withoutControl.combinedChange.bothChanged, true, "模型与规范同时变化必须标明");
    assertEqual(
      withoutControl.combinedChange.validationRequired,
      true,
      "共同变化且无控制条件的验证时，关闭前须补控制条件验证（FR-031 条件 4）"
    );

    // 提供固定模型/控制其他条件的验证 → 不再要求补控制条件验证。
    const controlled = summarizeRegressionRuns(revised.ledger, {
      regressionResult: "通过。固定模型并控制其他条件，隔离验证规范修订效果",
    });
    assertEqual(
      controlled.combinedChange.validationRequired,
      false,
      "有控制条件的验证时共同变化可归因（FR-025）"
    );
  }
);

await scenario(
  "模型来源：按模型查看三个能力维度的结果并排除未核验来源（FR-025/SC-009）",
  async () => {
    const { ledger } = freezeLedger("reg-close-by-pass", {
      overrides: {
        models: {
          baseline: { model: "model-a", availableVersion: "1.2.0", verification: "verified" },
          rerun: { model: "model-b", availableVersion: "2.0.0", verification: "unverified" },
        },
      },
    });
    let current = observe(ledger, {
      runNo: 1,
      inputRef: "r-1",
      modelRef: "baseline",
      aspect: "judgment",
      result: "规范适用判定：适用（model-a）",
    });
    current = observe(current, {
      runNo: 2,
      inputRef: "r-1",
      modelRef: "baseline",
      aspect: "evidence",
      result: "原文理解与证据：引用 AGENTS.md:84-140（model-a）",
    });
    current = observe(current, {
      runNo: 3,
      inputRef: "r-1",
      modelRef: "rerun",
      aspect: "suggestion",
      result: "修订建议：迁移到专项验证指南（model-b）",
    });
    const summary = summarizeRegressionRuns(current);

    const baselineView = (summary.perModel ?? []).find((entry) => entry.role === "baseline");
    const rerunView = (summary.perModel ?? []).find((entry) => entry.role === "rerun");
    assert(baselineView, "已记录基线模型时须提供按模型查看");
    assertEqual(baselineView.model, "model-a", "基线模型标识须可查看");
    assertEqual(baselineView.verification, "verified", "基线模型核验状态须可查看");
    assertEqual(baselineView.confirmed, true, "已核验基线模型计入已确认统计");
    assertEqual(baselineView.aspects.judgment.observationIds.length, 1, "判定维度须按模型归组");
    assertEqual(baselineView.aspects.evidence.observationIds.length, 1, "证据维度须按模型归组");

    assert(rerunView, "记录复跑模型时须提供按模型查看");
    assertEqual(rerunView.verification, "unverified", "未核验复跑模型状态须可查看");
    assertEqual(rerunView.confirmed, false, "未核验模型不计入已确认统计（SC-009）");
    assertEqual(rerunView.aspects.suggestion.observationIds.length, 1, "建议维度须按模型归组");

    assertEqual(summary.modelStatistics.confirmedCount, 2, "仅已核验来源计入具体模型统计");
    assertEqual(
      JSON.stringify(summary.modelStatistics.byModel),
      JSON.stringify({ "model-a": 2 }),
      "未核验来源不得归入具体模型统计（FR-025/SC-009）"
    );
    assertEqual(summary.modelStatistics.unverifiedCount, 1, "未核验来源单独计数");
    assertEqual(summary.modelStatistics.unknownCount, 0, "无未知来源观测");
  }
);

// -- 历史观察与对照（FR-016）----------------------------------------------------

await scenario("历史观察与对照：历史观察与对照运行分库保存，重复提交幂等（FR-016）", async () => {
  const { ledger } = freezeLedger("reg-close-by-pass");
  let current = observe(ledger, { runNo: 1, status: "pass", result: "对照运行 #1 通过" });
  current = observe(current, { runNo: 2, status: "pass", result: "对照运行 #2 通过" });
  assertEqual((current.observations ?? []).length, 2, "对照回归观察须完整保留（FR-016）");

  current = recordHistoricalObservation(current, {
    ref: "原 C2 报告（43ab04f 时点）",
    recordedAt: "2026-12-16T12:43:00+08:00",
    result: "历史失败：低频维护步骤未被识别为问题",
    status: "fail",
  });
  assertEqual((current.historicalObservations ?? []).length, 1, "历史观察须进入独立存储");
  assertEqual(
    current.historicalObservations[0].ref,
    "原 C2 报告（43ab04f 时点）",
    "历史观察须保留历史来源定位"
  );
  assertEqual((current.observations ?? []).length, 2, "历史观察不得混入对照运行");

  // 同一内容重复提交不制造重复事件。
  const again = recordHistoricalObservation(current, {
    ref: "原 C2 报告（43ab04f 时点）",
    recordedAt: "2026-12-16T12:43:00+08:00",
    result: "历史失败：低频维护步骤未被识别为问题",
    status: "fail",
  });
  assertEqual((again.historicalObservations ?? []).length, 1, "重复历史观察不复制事件");
  const againRun = observe(current, { runNo: 1, status: "pass", result: "对照运行 #1 通过" });
  assertEqual((againRun.observations ?? []).length, 2, "重复对照观察不复制事件");

  const summary = summarizeRegressionRuns(current);
  assertEqual(summary.historicalObservations, 1, "汇总须单列历史观察数量（对照基线来源）");
});

// -- 必验案例及排除理由（FR-030/US3 场景 8）--------------------------------------

await scenario("必验案例及排除理由：冻结必验案例与排除理由；缺触发/必验时标缺项", async () => {
  const { plan } = freezeLedger("reg-close-by-pass");
  const requiredEntries = (plan.scope ?? []).filter((entry) => entry.required === true);
  assert(requiredEntries.length > 0, "范围必须冻结必验案例（required，FR-030）");
  assert(
    (plan.scope ?? []).some((entry) => entry.kind === "trigger"),
    "范围必须冻结触发案例"
  );
  assert(
    (plan.exclusions ?? []).some(
      (entry) => typeof entry.reason === "string" && entry.reason.trim() !== ""
    ),
    "排除理由必须可复核（FR-030）"
  );
  assertEqual(validateRegressionPlan(plan).valid, true, "触发与必验齐备时计划就绪");

  const missing = freezeLedger("reg-missing-trigger");
  assertEqual(
    JSON.stringify(planGaps(missing.plan)),
    JSON.stringify(missing.template.expectedGaps),
    "缺少触发与必验案例必须标 missing-trigger/missing-mandatory-case"
  );
  assertEqual(regressionLedgerStatus(missing.ledger).ready, false, "缺触发/必验时保持待验证");
});

// -- 改变计划（FR-030/US3 场景 7）-----------------------------------------------

await scenario("改变计划：修订另起版本、原计划逐字保留、新旧观察按版本保留（FR-030）", async () => {
  const { ledger } = freezeLedger("reg-close-by-pass");
  let current = observe(ledger, { runNo: 1, status: "pass", result: "v1 运行 #1 通过" });
  current = observe(current, { runNo: 2, status: "pass", result: "v1 运行 #2 通过" });
  assertEqual((current.observations ?? []).length, 2, "v1 观察须完整保留");

  const revised = reviseRegressionPlan(current, {
    changes: { run: { runCount: 3 } },
    reason: "运行后调整运行次数：由 2 次改为 3 次，并按新版重新验证",
    recordedAt: RECORDED_AT,
  });
  assertEqual(revised.created, true, "内容变化必须另起计划版本");
  assertEqual(revised.planVersion, 2, "变更计划版本必须递增（caseId + planVersion）");

  const versions = revised.ledger.versions ?? [];
  const v1 = versions.find((entry) => entry.planVersion === 1);
  const v2 = versions.find((entry) => entry.planVersion === 2);
  assert(v1, "v1 计划必须保留");
  assertEqual(v1.status, "superseded", "旧计划必须标记 superseded 并逐字保留");
  assertEqual(v1.run.runCount, 2, "被取代计划的内容必须原样保留");
  assert(v2, "v2 计划必须生成");
  assertEqual(v2.status, "frozen", "新计划保持冻结");
  assertEqual(v2.run.runCount, 3, "新计划的变更须生效");
  assert(
    typeof v2.revisionReason === "string" && v2.revisionReason.includes("调整"),
    "计划修订必须留存调整理由（FR-030）"
  );

  const retained = (revised.ledger.observations ?? []).filter((entry) => entry.planVersion === 1);
  assertEqual(retained.length, 2, "旧计划结果必须按版本保留");
  const v2Status = regressionLedgerStatus(revised.ledger, { planVersion: 2 });
  assertEqual(v2Status.recordedRuns, 0, "新版未复跑前旧结果不计入新版（须按新版重验）");
  assertEqual(v2Status.gaps.length, 0, "新版计划本身就绪");
});

// -- 结果不稳定（FR-016/边界场景）------------------------------------------------

await scenario(
  "结果不稳定：多次运行结果不一致时逐次保留并归类为不稳定（FR-016/SC-006）",
  async () => {
    const { ledger } = freezeLedger("reg-close-by-pass", {
      overrides: { run: { runCount: 3 } },
    });
    let current = observe(ledger, { runNo: 1, inputRef: "r-1", result: "通过" });
    current = observe(current, { runNo: 2, inputRef: "r-1", result: "未通过" });
    current = observe(current, { runNo: 3, inputRef: "r-1", result: "通过" });
    const observations = current.observations ?? [];
    assertEqual(observations.length, 3, "每次运行观察都必须保留（FR-016）");
    assert(new Set(observations.map((entry) => entry.result)).size > 1, "不一致的结果必须逐次可见");

    const summary = summarizeRegressionRuns(current);
    assertEqual(summary.instability.groups.length, 1, "同输入多次运行结果不一致须识别为不稳定组");
    assertEqual(summary.instability.unstableIds.length, 3, "不一致的一组观察全部保持待验证");
    assertEqual(summary.overall.classification, "unstable", "不稳定断言必须标为待验证（SC-006）");
  }
);

// -- 缺基线（FR-016/FR-031/SC-006）----------------------------------------------

await scenario(
  "缺基线：运行次数/判定方式/通过条件/对照版本/模型缺失均保持待验证（SC-006）",
  async () => {
    for (const planName of [
      "reg-missing-run-count",
      "reg-missing-determination",
      "reg-missing-pass-condition",
      "reg-missing-input-version",
      "reg-missing-model",
    ]) {
      const { ledger, plan, template } = freezeLedger(planName);
      assertEqual(
        JSON.stringify(planGaps(plan)),
        JSON.stringify(template.expectedGaps),
        `计划 ${planName} 缺项与契约不一致`
      );
      assertEqual(validateRegressionPlan(plan).valid, false, `计划 ${planName} 不就绪`);
      assertEqual(regressionLedgerStatus(ledger).ready, false, `计划 ${planName} 保持待验证`);
    }
  }
);

await scenario("缺基线：无法重跑与未复现分别记录并按真实分类器识别（FR-016/SC-006）", async () => {
  const { ledger } = freezeLedger("reg-close-by-pass");
  let current = observe(ledger, { runNo: 1, result: "旧模型不可用，基线无法重跑" });
  current = observe(current, { runNo: 2, result: "历史失败未复现（对照基线未确认）" });
  const observations = current.observations ?? [];
  assertEqual(observations.length, 2, "无法重跑与未复现的观察须分别保留");

  const classifications = observations.map((entry) => classifyRegressionObservation(entry));
  assert(
    classifications.includes("cannot-rerun"),
    "无法重跑必须单独识别（OBSERVATION_STATUSES.cannotRerun）"
  );
  assert(
    classifications.includes("not-reproduced"),
    "未复现必须单独识别（OBSERVATION_STATUSES.notReproduced）"
  );
  assertEqual(OBSERVATION_STATUSES.cannotRerun, "cannot-rerun", "无法重跑状态词契约");
  assertEqual(OBSERVATION_STATUSES.notReproduced, "not-reproduced", "未复现状态词契约");
  assertEqual(OBSERVATION_STATUSES.unstable, "unstable", "不稳定状态词契约");

  const summary = summarizeRegressionRuns(current);
  assertEqual(summary.counters["cannot-rerun"], 1, "无法重跑在汇总中分别计数");
  assertEqual(summary.counters["not-reproduced"], 1, "未复现在汇总中分别计数");
});

// -- 无需持久修订（FR-029/FR-011）-----------------------------------------------

await scenario(
  "无需持久修订：案例按独立状态结束并统计，不与回归验证关闭混同（FR-011）",
  async () => {
    const record = normalizeCaseRecord({
      caseId: "reg-no-persistent-revision",
      runId: RUN_ID,
      status: CASE_STATUS.noPersistentRevision,
    });
    assertEqual(record.status, "no-persistent-revision", "无需持久修订是案例的独立状态（FR-011）");
    assertEqual(
      CASE_STATUS.noPersistentRevision,
      "no-persistent-revision",
      "无需持久修订状态常量契约"
    );
    assertEqual(
      CASE_STATUS.closedVerified,
      "closed-verified",
      "已验证关闭是另一个独立状态，二者统计分开"
    );
    assertEqual(
      CASE_STATUS.noPersistentRevision !== CASE_STATUS.closedVerified,
      true,
      "无需持久修订不等于回归验证关闭"
    );
    // 其回归台账缺省保持待验证，不会因无需持久修订而标记关闭（统计口径分开）。
    const { ledger } = freezeLedger("reg-close-by-pass", {
      caseId: "reg-no-persistent-revision",
    });
    assertEqual(
      regressionLedgerStatus(ledger).close,
      "pending-verification",
      "无需持久修订与回归待验证分别统计（FR-011）"
    );
  }
);

// -- 复发重开（US3 场景 4/FR-004）------------------------------------------------

await scenario("复发重开：案例重新打开并保留旧裁定、旧计划与旧观察（US3 场景 4）", async () => {
  const reopenedRecord = normalizeCaseRecord({
    caseId: "reg-reopen",
    runId: RUN_ID,
    status: CASE_STATUS.reopened,
  });
  assertEqual(reopenedRecord.status, "reopened", "复发后案例重新打开（FR-004）");
  assertEqual(CASE_STATUS.reopened, "reopened", "重开状态常量契约");

  // 重开的登记依据：案例注册表仍可按 caseId 找回，此前记录不被覆盖（FR-012）。
  const registry = [
    normalizeCaseRecord({ caseId: "reg-reopen", runId: RUN_ID, status: "reopened" }),
  ];
  const hits = findCases(registry, { caseId: "reg-reopen" });
  assert(
    hits.some((hit) => hit.record.caseId === "reg-reopen" && hit.matchedBy.includes("caseId")),
    "重开后的案例仍可从注册表按 caseId 找回"
  );

  // 回归台账在重开后保留全部旧证据：另起版本，旧计划逐字保留、旧观察不覆盖。
  const { ledger } = freezeLedger("reg-close-by-pass", { caseId: "reg-reopen" });
  let current = observe(ledger, { runNo: 1, status: "pass", result: "关闭前运行 #1" });
  current = observe(current, { runNo: 2, status: "pass", result: "关闭前运行 #2" });
  const reopened = reviseRegressionPlan(current, {
    changes: { run: { runCount: 3 } },
    reason: "同类错误复发：重新打开案例并保留旧裁定、变更与运行记录",
    recordedAt: RECORDED_AT,
  });
  assertEqual(reopened.created, true, "复发重开须另起计划版本");
  assertEqual(reopened.planVersion, 2, "复发重开后的计划版本递增");
  const oldObservations = (reopened.ledger.observations ?? []).filter(
    (entry) => entry.planVersion === 1
  );
  assertEqual(oldObservations.length, 2, "复发重开必须保留此前运行记录（FR-004）");
  assert(
    (reopened.ledger.versions ?? []).some(
      (entry) => entry.planVersion === 2 && entry.revisionReason.includes("复发")
    ),
    "复发重开必须保留旧裁定与变更记录"
  );
});

// -- 工具一致性：夹具计划模板的预期缺项与真实模块 planGaps 一致（T028）------------

await scenario("契约一致性：计划模板预期缺项与真实 planGaps 一致并覆盖十类场景", async () => {
  for (const item of fixture.contract.coverage) {
    for (const planRef of item.plans) {
      assert(fixture.plans[planRef], `契约覆盖指向不存在的计划模板：${planRef}`);
    }
  }
  const covered = new Set(fixture.contract.coverage.map((item) => item.category));
  for (const required of REQUIRED_COVERAGE) {
    assert(covered.has(required), `契约缺少 T027 要求的场景类别：${required}`);
  }
  for (const [planName, template] of Object.entries(fixture.plans)) {
    const { plan } = freezeLedger(planName);
    assertEqual(
      JSON.stringify(planGaps(plan)),
      JSON.stringify(template.expectedGaps),
      `计划模板 ${planName} 的缺项与契约预期不一致`
    );
  }
});

// ---------------------------------------------------------------------------
// 场景：关闭契约（T018 起只绑定同目录 batch/reconcile.json 的 commit SHA；
// 不传 receivedVersion，不读取例外、补核或 acceptance/）
// ---------------------------------------------------------------------------

/**
 * 可关闭台账：reg-close-by-pass 全部关闭条件满足，计划候选版本（=运行覆盖 SHA）
 * 为 coveredSha。
 */
async function satisfyingLedger(coveredSha, caseId = "reg-batch-close") {
  const { ledger } = freezeLedger("reg-close-by-pass", {
    caseId,
    overrides: { input: { candidateVersion: coveredSha } },
  });
  let current = ledger;
  current = observe(current, {
    runNo: 1,
    status: "pass",
    inputRef: "r-1",
    result: `对照运行 #1 通过（覆盖 ${coveredSha}）`,
  });
  current = observe(current, {
    runNo: 2,
    status: "pass",
    inputRef: "r-2",
    result: `对照运行 #2 通过（覆盖 ${coveredSha}）`,
  });
  return observe(current, {
    runNo: 3,
    status: "pass",
    inputRef: "r-4",
    result: `对照运行 #3 通过（覆盖 ${coveredSha}）`,
  });
}

await scenario(
  "关闭绑定：覆盖 SHA 等于同目录 batch/reconcile.json 的 commit SHA → closed-verified（不传 receivedVersion，不依赖 acceptance/）",
  async () => {
    await withRegressionBatch(
      {
        caseId: "reg-batch-close",
        coveredSha: RECONCILE_SHA,
        reconcileCommit: RECONCILE_SHA,
      },
      async ({ batchDir, caseId, reconcileCommit }) => {
        // 输出目录根只有 batch/（其下为 reconcile.json），不放置任何
        // acceptance/ 接收记录或例外补核产物。
        const rootEntries = await fs.readdir(batchDir).catch(() => []);
        assert(
          !rootEntries.some((name) => String(name).startsWith("accept")),
          "关闭判定不得依赖 <root>/acceptance/ 接收记录（输出目录根无 accept 产物）"
        );
        assertEqual(reconcileCommit, RECONCILE_SHA, "从同目录 batch/reconcile.json 实读 commit");

        const current = await satisfyingLedger(RECONCILE_SHA, caseId);
        // 只把同目录 reconcile.json 的 commit 传给关闭函数；不传 receivedVersion。
        const close = checkRegressionClose(current, { reconcileCommit });
        assertEqual(
          close.closeStatus,
          "closed-verified",
          "覆盖 SHA 等于同批次 batch/reconcile.json 的 commit SHA 且其余关闭条件满足时应为已验证关闭（FR-031）"
        );
        assertEqual(close.ready, true, "关闭核验通过时 ready 应为 true");
        assertEqual(close.problems.length, 0, "关闭核验通过时不得保留问题");
        assert(close.record, "关闭必须生成关闭记录（FR-031 条件 6）");
        assertEqual(
          close.record.acceptedVersion,
          reconcileCommit,
          "关闭记录关联的 SHA 必须等于同批次 batch/reconcile.json 的 commit SHA"
        );
        assertEqual(close.record.runCount, 3, "关闭记录须关联对照运行");
        assert(
          close.record.regressionResult &&
            typeof close.record.regressionResult.recordedAt === "string" &&
            close.record.regressionResult.recordedAt.length > 0,
          "关闭记录须关联回归结果与记录时间（FR-031 条件 6）"
        );
      }
    );
  }
);

await scenario(
  "关闭绑定：覆盖 SHA 与同目录 batch/reconcile.json 的 commit SHA 不一致 → 保持待验证（不传 receivedVersion）",
  async () => {
    await withRegressionBatch(
      {
        caseId: "reg-batch-mismatch",
        coveredSha: "43ab04f",
        reconcileCommit: RECONCILE_SHA,
      },
      async ({ caseId, reconcileCommit }) => {
        assertEqual(reconcileCommit, RECONCILE_SHA, "从同目录 batch/reconcile.json 实读 commit");
        // 对账落在 21e4adc，而本批次回归运行覆盖的是 43ab04f（US3 场景 7）：
        // 旧结果不能关闭对账后的版次。
        const current = await satisfyingLedger("43ab04f", caseId);
        const close = checkRegressionClose(current, { reconcileCommit });
        assertEqual(
          close.closeStatus,
          "pending-verification",
          "运行覆盖 SHA（43ab04f）与同批次 batch/reconcile.json 的 commit（21e4adc）不一致时不得关闭"
        );
        assertProblemCode(close, PROBLEM_CODES.versionMismatch, "必须标出版本/SHA 不一致问题");
        assertEqual(
          close.record.acceptedVersion,
          RECONCILE_SHA,
          "关闭记录关联的 SHA 必须等于同批次 batch/reconcile.json 的 commit SHA"
        );
      }
    );
  }
);

await scenario(
  "关闭绑定：对账文件缺失或没有 commit SHA → 不得关闭（missing-reconcile）",
  async () => {
    // 子场景 1：同目录缺失 batch/reconcile.json（对账未完成）。
    await withRegressionBatch(
      {
        caseId: "reg-batch-noreconcile",
        coveredSha: RECONCILE_SHA,
        reconcileCommit: RECONCILE_SHA,
        withReconcile: false,
      },
      async ({ caseId, reconcileCommit }) => {
        assertEqual(reconcileCommit, "", "缺失 batch/reconcile.json 时实读 commit 应为空");
        const current = await satisfyingLedger(RECONCILE_SHA, caseId);
        const close = checkRegressionClose(current, {});
        assertEqual(close.closeStatus, "pending-verification", "对账文件缺失时不得关闭");
        assertProblemCode(
          close,
          PROBLEM_CODES.missingReconcile,
          "对账未完成必须标记 missing-reconcile"
        );
        assertEqual(
          String(close.record.acceptedVersion ?? ""),
          "",
          "对账未完成时关闭记录不关联任何 SHA"
        );
      }
    );
    // 子场景 2：batch/reconcile.json 存在但没有 commit SHA。
    await withRegressionBatch(
      {
        caseId: "reg-batch-nocommit",
        coveredSha: RECONCILE_SHA,
        reconcileCommit: "",
        withReconcile: true,
      },
      async ({ caseId, reconcileCommit }) => {
        assertEqual(reconcileCommit, "", "reconcile.json 未记录 commit 时实读 commit 应为空");
        const current = await satisfyingLedger(RECONCILE_SHA, caseId);
        const close = checkRegressionClose(current, {});
        assertEqual(
          close.closeStatus,
          "pending-verification",
          "batch/reconcile.json 没有 commit SHA 时不得关闭"
        );
        assertProblemCode(
          close,
          PROBLEM_CODES.missingReconcile,
          "没有对账 commit 必须标记 missing-reconcile"
        );
        assertEqual(
          String(close.record.acceptedVersion ?? ""),
          "",
          "没有对账 commit 时关闭记录不关联任何 SHA"
        );
      }
    );
  }
);

await scenario("关闭条件：缺基线/必验未运行/不稳定时保持待验证", async () => {
  // 基线缺项：对照版本未冻结 → problems 须携带基线/计划缺口码。
  const missingBaseline = freezeLedger("reg-missing-input-version");
  const closeBaseline = checkRegressionClose(missingBaseline.ledger, {
    planVersion: 1,
    reconcileCommit: RECONCILE_SHA,
  });
  assertEqual(closeBaseline.closeStatus, "pending-verification", "缺基线时保持待验证");
  assertProblemCode(closeBaseline, PROBLEM_CODES.missingBaseline, "必须标记基线缺口");

  // 必验未运行：运行数不足 → problems 须携带必验未运行码。
  const { ledger: partialLedger } = freezeLedger("reg-close-by-pass");
  const partial = observe(partialLedger, { runNo: 1, status: "pass", result: "仅 1/2 次运行" });
  const closePartial = checkRegressionClose(partial, { reconcileCommit: RECONCILE_SHA });
  assertProblemCode(closePartial, PROBLEM_CODES.mandatoryNotRun, "必验案例未全部运行须标记");

  // 结果不稳定：多次运行结果不一致且通过条件为全部一致 → problems 须携带不稳定码。
  const { ledger: unstableLedger } = freezeLedger("reg-close-by-pass", {
    overrides: { run: { runCount: 3 } },
  });
  let unstable = observe(unstableLedger, { runNo: 1, inputRef: "r-1", result: "通过" });
  unstable = observe(unstable, { runNo: 2, inputRef: "r-1", result: "未通过" });
  unstable = observe(unstable, { runNo: 3, inputRef: "r-1", result: "通过" });
  const closeUnstable = checkRegressionClose(unstable, { reconcileCommit: RECONCILE_SHA });
  assertEqual(closeUnstable.closeStatus, "pending-verification", "结果不稳定时保持待验证");
  assertProblemCode(closeUnstable, PROBLEM_CODES.unstable, "结果不稳定断言保持待验证");
});

await scenario("关闭条件：运行次数达标后仍须覆盖当前计划中的每个必验输入", async () => {
  const { ledger } = freezeLedger("reg-close-by-pass");
  const check = (current) => checkRegressionClose(current, { reconcileCommit: RECONCILE_SHA });
  let current = observe(ledger, { runNo: 1, inputRef: "r-1", status: "pass" });
  current = observe(current, { runNo: 2, inputRef: "r-1", status: "pass" });
  current = observe(current, { runNo: 3, inputRef: "rg-hist", status: "pass" });
  current = observe(current, { runNo: 4, status: "pass" });
  current = observe(current, { runNo: 5, inputRef: "r-2", status: "pending-review" });

  const incomplete = check(current);
  assertEqual(incomplete.closeStatus, "pending-verification", "重复触发运行不能补足必验边界");
  assertProblemCode(incomplete, PROBLEM_CODES.mandatoryNotRun, "缺少可裁定的边界观察须标记");
  assert(
    incomplete.problems
      .find((problem) => problem.code === PROBLEM_CODES.mandatoryNotRun)
      .detail.includes("rg-neg-b"),
    "诊断须指出缺失的必验条目"
  );

  current = observe(current, { runNo: 6, inputRef: "r-2", status: "pass" });
  assertEqual(check(current).closeStatus, "closed-verified", "补齐当前计划的必验边界后可关闭");

  const revised = reviseRegressionPlan(current, {
    changes: { run: { runCount: 3 } },
    reason: "调整运行次数后重新验证",
    recordedAt: RECORDED_AT,
  });
  let rerun = observe(revised.ledger, { runNo: 1, inputRef: "r-1", status: "pass" });
  rerun = observe(rerun, { runNo: 2, inputRef: "r-4", status: "pass" });
  rerun = observe(rerun, { runNo: 3, inputRef: "r-1", status: "pass" });
  assertProblemCode(check(rerun), PROBLEM_CODES.mandatoryNotRun, "旧版边界观察不能覆盖新版");
});

// -- T018 红清单：关闭路径源码不再出现接收版本/例外补核标识 ----------------------

await scenario(
  "T018 红清单：关闭路径源码不再出现「实际接收版本」/receivedVersion/exceptionFulfilled/exception-pending（T019 删除后转绿）",
  async () => {
    // 关闭路径不再读取例外、补核或 acceptance/：这些标识在
    // src/review/evidence-regression.mjs 中还出现时，即断言失败（预期红，等待
    // T019 从关闭路径删除）。
    const source = await fs.readFile(
      path.join(repoRoot, "src", "review", "evidence-regression.mjs"),
      "utf8"
    );
    const markers = ["实际接收版本", "receivedVersion", "exceptionFulfilled", "exception-pending"];
    const remaining = markers.filter((marker) => source.includes(marker));
    assert(
      remaining.length === 0,
      `关闭路径源码仍出现例外/补核/接收版本标识（T019 待删除）：${remaining.join("、")}；关闭只应绑定同批次 batch/reconcile.json 的 commit SHA，不再读取例外、补核或 acceptance/`
    );
  }
);

// ---------------------------------------------------------------------------
// 汇总与退出码
// ---------------------------------------------------------------------------

const passed = results.filter((result) => result.status === "PASS").length;
const failed = results.filter((result) => result.status === "FAIL");
console.log(`\n契约测试汇总：PASS ${passed}，FAIL ${failed.length}`);
if (failed.length > 0) {
  console.log("以下场景未通过：");
  for (const failure of failed) {
    console.log(`  - ${failure.name}`);
  }
  process.exitCode = 1;
} else {
  console.log("全部契约场景通过。");
  process.exitCode = 0;
}
