// tests/test-review-regression.mjs — T027（003-retain-case-evidence）回归契约与验收测试（US3）。
//
// 本文件把 specs/003-retain-case-evidence/spec.md 的 US3 验收场景、FR-009~FR-012、
// FR-015~FR-016、FR-025、FR-029~FR-031、SC-003/SC-004/SC-006/SC-012 与 data-model.md
// 的「回归计划及运行」实体编码为可执行断言，覆盖任务要求的十类回归场景：
//   - 模型来源（FR-025/US3 场景 6）：基线与复跑保留模型标识及可得版本，可按模型查看
//     规范适用判定、原文理解与证据、修订建议；来源未核验不计入已确认模型统计（SC-009）；
//   - 历史观察与对照（FR-016）：历史观察与对照运行分库保存；仅关联历史审阅报告
//     仍待验证，不能单独作为关闭依据；
//   - 必验案例及排除理由（FR-030/US3 场景 8）：回归前冻结必验案例（required）与
//     排除理由；必验项未运行则该轮未完成；
//   - 改变计划（FR-030/US3 场景 7）：修改计划另起版本并逐字保留原计划与旧观察，
//     旧结果不能关闭变更后的版次；
//   - 结果不稳定（FR-016/边界场景）：多次运行结果不一致时保留运行次数与每次观察，
//     由 T029 归类为不稳定并保持待验证；
//   - 缺基线（FR-016/FR-031/SC-006）：运行次数、判定方式、通过条件、对照版本或模型
//     缺失时标缺项并待验证；无法重跑、未复现分别记录；
//   - 接收版本不符（FR-031/US3 场景 7）：验证未覆盖实际接收版本时须补验该版本；
//   - 通过关闭（FR-031/SC-004/SC-012）：全部关闭条件满足才标记已验证关闭，关闭记录
//     关联实际接收版本、对照运行、回归结果与记录时间；
//   - 无需持久修订（FR-029/FR-011）：按无需持久修订单独结束并统计，不与回归验证
//     关闭混同；
//   - 复发重开（US3 场景 4/FR-004）：已关闭案例复发时重新打开并保留旧证据。
//
// TDD 状态说明（TDD red OK until T028–T030 land）：工作区已落地 T023（evidence-cases
// 案例状态）、T028（evidence-regression 的冻结/修订/观察/缺项）与 T029（结果解析、
// 无法重跑/未复现/不稳定分类、按模型查看与统计），对应场景驱动真实实现并通过；
// T030（checkRegressionClose 关闭核验，依赖 T017/T018/T024/T028/T029）仍为占位钩子，
// 对应实现契约场景按 FR-031 契约断言，当前预期失败并在汇总中明确列出，待 T030
// 落地后转绿。
//
// 运行：node ./tests/test-review-regression.mjs
// 退出码：0 = 全部契约场景通过；1 = 存在未通过场景（含 T030 未落地时的预期红），
// 汇总中列出清单。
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
import {
  CASE_STATUS,
  findCases,
  normalizeCaseRecord,
} from "../src/review/evidence-cases.mjs";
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

/** 模型能力维度（FR-025/US3 场景 6，与 evidence-provenance.CONTRIBUTION_ASPECTS 一致）。 */
const MODEL_ASPECTS = Object.freeze(["judgment", "evidence", "suggestion"]);

/** 关闭核验的问题码契约（T030 落地后须输出；与夹具 contract.problemCodes 一致）。 */
const PROBLEM_CODES = Object.freeze({
  versionMismatch: "version-mismatch",
  exceptionPending: "exception-pending",
  missingBaseline: "missing-baseline",
  mandatoryNotRun: "mandatory-not-run",
  unstable: "unstable",
  coChangeUncontrolled: "co-change-uncontrolled",
  reopenedOnRecurrence: "reopened-on-recurrence",
  missingRun: "missing-run",
});

const RECEIVED_VERSION = "21e4adc"; // 计划输入 candidateVersion（实际接收版本契约）。
const RUN_ID = "regression-t027";
const RECORDED_AT = "2026-12-17T08:00:00+08:00";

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
// 场景：已落地契约（T023 / T028 / T029，应即时应通过）
// ---------------------------------------------------------------------------

// -- 模型来源（FR-025/US3 场景 6 / SC-009）-------------------------------------

await scenario("模型来源：冻结计划保留基线/复跑模型标识、可得版本与核验状态（FR-025）", async () => {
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
});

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

await scenario("模型来源：规范与模型同时变化时保留观测并要求受控验证（FR-025/FR-031 条件 4）", async () => {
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
});

await scenario("模型来源：按模型查看三个能力维度的结果并排除未核验来源（FR-025/SC-009）", async () => {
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
});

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
  const { ledger, plan } = freezeLedger("reg-close-by-pass");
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

  const retained = (revised.ledger.observations ?? []).filter(
    (entry) => entry.planVersion === 1
  );
  assertEqual(retained.length, 2, "旧计划结果必须按版本保留");
  const v2Status = regressionLedgerStatus(revised.ledger, { planVersion: 2 });
  assertEqual(v2Status.recordedRuns, 0, "新版未复跑前旧结果不计入新版（须按新版重验）");
  assertEqual(v2Status.gaps.length, 0, "新版计划本身就绪");
});

// -- 结果不稳定（FR-016/边界场景）------------------------------------------------

await scenario("结果不稳定：多次运行结果不一致时逐次保留并归类为不稳定（FR-016/SC-006）", async () => {
  const { ledger } = freezeLedger("reg-close-by-pass", {
    overrides: { run: { runCount: 3 } },
  });
  let current = observe(ledger, { runNo: 1, inputRef: "r-1", result: "通过" });
  current = observe(current, { runNo: 2, inputRef: "r-1", result: "未通过" });
  current = observe(current, { runNo: 3, inputRef: "r-1", result: "通过" });
  const observations = current.observations ?? [];
  assertEqual(observations.length, 3, "每次运行观察都必须保留（FR-016）");
  assert(
    new Set(observations.map((entry) => entry.result)).size > 1,
    "不一致的结果必须逐次可见"
  );

  const summary = summarizeRegressionRuns(current);
  assertEqual(summary.instability.groups.length, 1, "同输入多次运行结果不一致须识别为不稳定组");
  assertEqual(summary.instability.unstableIds.length, 3, "不一致的一组观察全部保持待验证");
  assertEqual(summary.overall.classification, "unstable", "不稳定断言必须标为待验证（SC-006）");
});

// -- 缺基线（FR-016/FR-031/SC-006）----------------------------------------------

await scenario("缺基线：运行次数/判定方式/通过条件/对照版本/模型缺失均保持待验证（SC-006）", async () => {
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
});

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

await scenario("无需持久修订：案例按独立状态结束并统计，不与回归验证关闭混同（FR-011）", async () => {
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
});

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
// 场景：实现契约（T030 未落地前预期红，落地后转绿）
// ---------------------------------------------------------------------------

async function satisfyingLedger() {
  const { ledger } = freezeLedger("reg-close-by-pass");
  let current = observe(ledger, { runNo: 1, status: "pass", result: "对照运行 #1 通过" });
  current = observe(current, { runNo: 2, status: "pass", result: "对照运行 #2 通过" });
  return current;
}

await scenario(
  "实现契约：checkRegressionClose 全部关闭条件满足时标记已验证关闭并生成关闭记录（T030 落地后转绿）",
  async () => {
    const current = await satisfyingLedger();
    const close = checkRegressionClose(current, {
      receivedVersion: RECEIVED_VERSION,
      exceptionFulfilled: true,
    });
    assertEqual(
      close.closeStatus,
      "closed-verified",
      "全部关闭条件满足时应为已验证关闭（FR-031），当前为占位"
    );
    assertEqual(close.ready, true, "关闭核验通过时 ready 应为 true");
    assertEqual(close.problems.length, 0, "关闭核验通过时不得保留问题");
    assert(close.record, "关闭必须生成关闭记录（FR-031 条件 6）");
    assertEqual(close.record.acceptedVersion, RECEIVED_VERSION, "关闭记录须关联实际接收版本");
    assertEqual(close.record.runCount, 2, "关闭记录须关联对照运行");
    assert(
      close.record.regressionResult &&
        typeof close.record.regressionResult.recordedAt === "string" &&
        close.record.regressionResult.recordedAt.length > 0,
      "关闭记录须关联回归结果与记录时间（FR-031 条件 6）"
    );
  }
);

await scenario(
  "实现契约：checkRegressionClose 验证未覆盖实际接收版本时保持待验证（T030 落地后转绿）",
  async () => {
    const current = await satisfyingLedger();
    const close = checkRegressionClose(current, {
      receivedVersion: "43ab04f", // 与候选/验证版本 21e4adc 不一致（FR-031 条件 2）
      exceptionFulfilled: true,
    });
    assertEqual(close.closeStatus, "pending-verification", "验证版本不符时保持待验证");
    assertProblemCode(close, PROBLEM_CODES.versionMismatch, "必须标记接收版本不符");
  }
);

await scenario(
  "实现契约：checkRegressionClose 例外待补项未复核完成时保持待验证（T030 落地后转绿）",
  async () => {
    const current = await satisfyingLedger();
    const close = checkRegressionClose(current, {
      receivedVersion: RECEIVED_VERSION,
      exceptionFulfilled: false, // 相关例外待补项未复核完成（FR-031 条件 2/FR-028）
    });
    assertEqual(close.closeStatus, "pending-verification", "例外待补时保持待验证");
    assertProblemCode(close, PROBLEM_CODES.exceptionPending, "必须标记例外待补");
  }
);

await scenario(
  "实现契约：checkRegressionClose 缺基线/必验未运行/不稳定时保持待验证（T030 落地后转绿）",
  async () => {
    // 基线缺项：对照版本未冻结 → problems 须携带基线/计划缺口码。
    const missingBaseline = freezeLedger("reg-missing-input-version");
    const closeBaseline = checkRegressionClose(missingBaseline.ledger, {
      planVersion: 1,
      receivedVersion: RECEIVED_VERSION,
      exceptionFulfilled: true,
    });
    assertEqual(closeBaseline.closeStatus, "pending-verification", "缺基线时保持待验证");
    assertProblemCode(closeBaseline, PROBLEM_CODES.missingBaseline, "必须标记基线缺口");

    // 必验未运行：运行数不足 → problems 须携带必验未运行码。
    const { ledger: partialLedger } = freezeLedger("reg-close-by-pass");
    const partial = observe(partialLedger, { runNo: 1, status: "pass", result: "仅 1/2 次运行" });
    const closePartial = checkRegressionClose(partial, {
      receivedVersion: RECEIVED_VERSION,
      exceptionFulfilled: true,
    });
    assertProblemCode(closePartial, PROBLEM_CODES.mandatoryNotRun, "必验案例未全部运行须标记");

    // 结果不稳定：多次运行结果不一致且通过条件为全部一致 → problems 须携带不稳定码。
    const { ledger: unstableLedger } = freezeLedger("reg-close-by-pass", {
      overrides: { run: { runCount: 3 } },
    });
    let unstable = observe(unstableLedger, { runNo: 1, inputRef: "r-1", result: "通过" });
    unstable = observe(unstable, { runNo: 2, inputRef: "r-1", result: "未通过" });
    unstable = observe(unstable, { runNo: 3, inputRef: "r-1", result: "通过" });
    const closeUnstable = checkRegressionClose(unstable, {
      receivedVersion: RECEIVED_VERSION,
      exceptionFulfilled: true,
    });
    assertEqual(closeUnstable.closeStatus, "pending-verification", "结果不稳定时保持待验证");
    assertProblemCode(closeUnstable, PROBLEM_CODES.unstable, "结果不稳定断言保持待验证");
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
