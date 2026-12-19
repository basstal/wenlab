import {
  normalizeCaseId,
  normalizeRunId,
  normalizePlanVersion,
  planIdentity,
  stableItemId,
} from "./evidence-identity.mjs";
import { normalizeCaseRecord } from "./evidence-cases.mjs";
import {
  CONTRIBUTION_ASPECTS,
  VERIFICATION_STATUS,
  modelStatistics,
} from "./evidence-provenance.mjs";

export const REGRESSION_SCHEMA = "review-evidence-regression/v1";

export const PLAN_SCHEMA = "review-evidence-regression-plan/v1";

export const OBSERVATION_SCHEMA = "review-evidence-regression-observation/v1";

export const PLAN_STATUS = Object.freeze({
  frozen: "frozen",
  superseded: "superseded",
});

export const SCOPE_KINDS = Object.freeze({
  trigger: "trigger",
  positiveBoundary: "positive-boundary",
  negativeBoundary: "negative-boundary",
  historical: "historical",
});

export const EXPECTED_OUTCOMES = Object.freeze({
  pass: "pass",
  fail: "fail",
  pendingReview: "pending-review",
});

export const DETERMINATION_METHODS = Object.freeze({
  automatic: "automatic",
  semanticReview: "semantic-review",
  pendingReview: "pending-review",
});

export const MODEL_ROLES = Object.freeze({
  baseline: "baseline",
  rerun: "rerun",
});

export const MODEL_VERIFICATIONS = Object.freeze({
  verified: "verified",
  unverified: "unverified",
  unknown: "unknown",
});

export const RUN_PASS_CONDITIONS = Object.freeze({
  allRunsConsistent: "all-runs-consistent",
  anyRunMatch: "any-run-match",
});

export const OBSERVATION_STATUSES = Object.freeze({
  pass: "pass",
  fail: "fail",
  pendingReview: "pending-review",
  cannotRerun: "cannot-rerun",
  notReproduced: "not-reproduced",
  unstable: "unstable",
});

export const REGRESSION_VERDICTS = Object.freeze({
  pass: "pass",
  fail: "fail",
  cannotDetermine: "cannot-determine",
});

export const REGRESSION_ASPECTS = CONTRIBUTION_ASPECTS;

const RESULT_FAIL_MARKERS = ["未通过", "不通过", "未达标", "未达预期", "验收失败", "结果失败"];

const RESULT_PASS_MARKERS = ["通过", "达标", "达到预期", "符合预期", "复现预期"];

const RESULT_CANNOT_DETERMINE_MARKERS = [
  "无法判定",
  "无法判断",
  "不能判定",
  "无法确定",
  "不能确定",
  "无法验证",
  "待复核",
  "待验证",
];

const CANNOT_RERUN_MARKERS = [
  "无法重跑",
  "不能重跑",
  "未能重跑",
  "无法再运行",
  "无法运行",
  "不能运行",
  "未能运行",
  "旧模型不可用",
  "模型已不可用",
  "基线未运行",
  "基线无法重跑",
  "无法重跑基线",
  "运行条件无法复现",
  "无法复现运行条件",
  "无法回放",
  "无法重放",
];

const NOT_REPRODUCED_MARKERS = [
  "未复现",
  "未重现",
  "未再复现",
  "未再出现",
  "不再复现",
  "不再出现",
  "没有复现",
  "没有重现",
  "不复现",
  "未能复现",
  "未重复出现",
  "未重演",
];

const UNSTABLE_MARKERS = [
  "不稳定",
  "结果不一致",
  "时好时坏",
  "时对时错",
  "未保持一致",
  "前后不一致",
  "先后结果不同",
  "多次运行结果不同",
  "多次运行结果不一致",
  "不同运行结果不同",
  "结果波动",
];

const ASPECT_MARKERS = {
  [CONTRIBUTION_ASPECTS.judgment]: [
    "规范适用判定",
    "规范适用",
    "适用规范",
    "规范判定",
    "条文适用",
    "判定（规范",
  ],
  [CONTRIBUTION_ASPECTS.evidence]: [
    "原文理解与证据",
    "原文理解",
    "原文证据",
    "原文与证据",
    "证据核对",
    "原文",
  ],
  [CONTRIBUTION_ASPECTS.suggestion]: ["修订建议", "建议"],
};

const CONTROLLED_VALIDATION_MARKERS = [
  "控制其他条件",
  "控制变量",
  "隔离验证",
  "单变量",
  "同模型",
  "固定模型",
  "同规范",
  "固定规范",
  "对照控制",
  "排除模型影响",
  "另设对照",
  "独立验证",
];

export const PLAN_GAPS = Object.freeze({
  missingInputVersion: "missing-input-version",
  missingTrigger: "missing-trigger",
  missingMandatoryCase: "missing-mandatory-case",
  missingRunCount: "missing-run-count",
  missingDetermination: "missing-determination",
  missingPassCondition: "missing-pass-condition",
  missingModel: "missing-model",
});

const SCOPE_KIND_ORDER = Object.freeze({
  [SCOPE_KINDS.trigger]: 0,
  [SCOPE_KINDS.negativeBoundary]: 1,
  [SCOPE_KINDS.positiveBoundary]: 2,
  [SCOPE_KINDS.historical]: 3,
});

export class EvidenceRegressionError extends Error {
  constructor(message, options = {}) {
    super(message, { cause: options.cause });
    this.name = "EvidenceRegressionError";
    this.code = options.code ?? "EVIDENCE_REGRESSION";
    this.target = options.target;
  }
}

function singleLine(value, maxLength = 1200) {
  const text = String(value ?? "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/\s*\n\s*/g, "；")
    .replace(/[；;]{2,}/g, "；")
    .trim();
  return text.length > maxLength ? `${text.slice(0, maxLength)}…` : text;
}

function optionalText(value, maxLength = 1200) {
  const text = singleLine(value, maxLength);
  return text === "" ? null : text;
}

function canonicalJson(value) {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function provided(obj, key) {
  if (obj === null || typeof obj !== "object" || Array.isArray(obj)) {
    return undefined;
  }
  const value = obj[key];
  if (value === undefined || value === null) {
    return undefined;
  }
  return value;
}

function normalizeScopeEntry(raw) {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const kind =
    typeof raw.kind === "string" && Object.values(SCOPE_KINDS).includes(raw.kind)
      ? raw.kind
      : SCOPE_KINDS.trigger;
  const expected =
    typeof raw.expected === "string" && Object.values(EXPECTED_OUTCOMES).includes(raw.expected)
      ? raw.expected
      : EXPECTED_OUTCOMES.pendingReview;
  const caseRef = optionalText(raw.caseRef, 400) ?? "";
  const inputRef = optionalText(raw.inputRef, 800) ?? "";
  const documentRef = optionalText(raw.documentRef, 400) ?? "";
  const note = optionalText(raw.note, 1000);
  const entryId =
    optionalText(raw.entryId, 300) ??
    stableItemId(canonicalJson({ kind, caseRef, inputRef, documentRef }), {
      index: 0,
      prefixLength: 16,
    });
  return {
    entryId,
    kind,
    caseRef,
    inputRef,
    documentRef,
    expected,
    required: raw.required === true,
    note,
  };
}

function normalizeScope(raw) {
  if (!Array.isArray(raw)) {
    return [];
  }
  const entries = new Map();
  for (const item of raw) {
    const entry = normalizeScopeEntry(item);
    if (!entry) {
      continue;
    }
    const key = entry.entryId;
    if (!entries.has(key)) {
      entries.set(key, entry);
    }
  }
  return [...entries.values()].sort((a, b) => {
    const order = SCOPE_KIND_ORDER[a.kind] - SCOPE_KIND_ORDER[b.kind];
    if (order !== 0) {
      return order;
    }
    return a.entryId < b.entryId ? -1 : a.entryId > b.entryId ? 1 : 0;
  });
}

function normalizeExclusions(raw) {
  if (!Array.isArray(raw)) {
    return [];
  }
  const exclusions = new Map();
  for (const item of raw) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      continue;
    }
    const excludedId = optionalText(item.excludedId, 300) ?? optionalText(item.caseRef, 300) ?? "";
    if (excludedId === "") {
      continue;
    }
    const key = excludedId;
    const reason = optionalText(item.reason, 800);
    if (!exclusions.has(key)) {
      exclusions.set(key, {
        excludedId,
        caseRef: optionalText(item.caseRef, 400) ?? "",
        inputRef: optionalText(item.inputRef, 800) ?? "",
        reason: reason ?? "未说明排除理由",
        recordedAt: optionalText(item.recordedAt, 200),
      });
    }
  }
  return [...exclusions.values()].sort((a, b) =>
    a.excludedId < b.excludedId ? -1 : a.excludedId > b.excludedId ? 1 : 0
  );
}

function normalizeModel(raw, role) {
  const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const verification =
    typeof source.verification === "string" &&
    Object.values(MODEL_VERIFICATIONS).includes(source.verification)
      ? source.verification
      : MODEL_VERIFICATIONS.unknown;
  return {
    role,
    model: optionalText(source.model, 400),
    availableVersion: optionalText(source.availableVersion, 200),
    verification,
  };
}

function normalizeDetermination(raw) {
  const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const conditions = [];
  if (Array.isArray(source.conditions)) {
    for (const item of source.conditions) {
      if (item === null || typeof item !== "object" || Array.isArray(item)) {
        continue;
      }
      conditions.push({
        id: optionalText(item.id, 300) ?? "",
        appliesTo: optionalText(item.appliesTo, 400) ?? "",
        target: optionalText(item.target, 800) ?? "",
        expected: optionalText(item.expected, 800) ?? "",
        exception: optionalText(item.exception, 800) ?? "",
      });
    }
    conditions.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }
  const requiredEvidence = Array.isArray(source.requiredEvidence)
    ? [
        ...new Set(
          source.requiredEvidence
            .map((entry) => optionalText(entry, 800))
            .filter((entry) => entry !== null)
        ),
      ].sort()
    : [];
  const method =
    typeof source.method === "string" &&
    Object.values(DETERMINATION_METHODS).includes(source.method)
      ? source.method
      : null;
  return { method, conditions, requiredEvidence };
}

function normalizeRun(raw) {
  const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  let runCount = null;
  const numeric =
    typeof source.runCount === "number"
      ? source.runCount
      : typeof source.runCount === "string" && /^[0-9]+$/.test(source.runCount.trim())
        ? Number(source.runCount.trim())
        : Number.NaN;
  if (Number.isSafeInteger(numeric) && numeric >= 1) {
    runCount = numeric;
  }
  const passCondition =
    typeof source.passCondition === "string" &&
    Object.values(RUN_PASS_CONDITIONS).includes(source.passCondition)
      ? source.passCondition
      : null;
  return {
    runCount,
    passCondition,
    determination: normalizeDetermination(source.determination),
  };
}

function normalizeInput(raw) {
  const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  return {
    document: optionalText(source.document, 400),
    fragment: optionalText(source.fragment, 800),
    baseVersion: optionalText(source.baseVersion, 200),
    candidateVersion: optionalText(source.candidateVersion, 200),
    inputDigest: optionalText(source.inputDigest, 80),
    note: optionalText(source.note, 1000),
  };
}

function normalizeModels(raw) {
  const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  return {
    baseline: normalizeModel(source.baseline, MODEL_ROLES.baseline),
    rerun: normalizeModel(source.rerun, MODEL_ROLES.rerun),
  };
}

function buildPlan(data, { planVersion, base, reason, recordedAt }) {
  const plan = {
    schema: PLAN_SCHEMA,
    identity: planIdentity({ caseId: data.caseId, planVersion }).canonical,
    caseId: data.caseId,
    planVersion,
    status: PLAN_STATUS.frozen,
    createdAt: optionalText(recordedAt, 200),
    basedOnPlanVersion: base ? base.planVersion : null,
    revisionReason: reason ? optionalText(reason, 500) : null,
    input: normalizeInput(data.input),
    scope: normalizeScope(data.scope),
    exclusions: normalizeExclusions(data.exclusions),
    run: normalizeRun(data.run),
    models: normalizeModels(data.models),
    expectedBehavior: optionalText(data.expectedBehavior, 1500),
    notes: optionalText(data.notes, 2000),
  };
  return plan;
}

function resolvePlan(ledger, planVersion) {
  if (ledger === null || typeof ledger !== "object" || Array.isArray(ledger)) {
    throw new EvidenceRegressionError("回归台账必须是对象", {
      code: "EVIDENCE_REGRESSION_LEDGER",
      target: ledger,
    });
  }
  const versions = Array.isArray(ledger.versions) ? ledger.versions : [];
  if (versions.length === 0) {
    throw new EvidenceRegressionError("回归台账没有已冻结的计划版本", {
      code: "EVIDENCE_REGRESSION_LEDGER",
      target: ledger,
    });
  }
  if (planVersion !== undefined) {
    const numeric = normalizePlanVersion(planVersion);
    const match = versions.find((entry) => entry.planVersion === numeric);
    if (!match) {
      throw new EvidenceRegressionError(`找不到计划版本 ${numeric}`, {
        code: "EVIDENCE_REGRESSION_LEDGER",
        target: planVersion,
      });
    }
    return match;
  }
  return [...versions].sort((a, b) => b.planVersion - a.planVersion)[0];
}

function planContentKey(plan) {
  const content = { ...plan };
  delete content.schema;
  delete content.identity;
  delete content.caseId;
  delete content.planVersion;
  delete content.status;
  delete content.createdAt;
  delete content.basedOnPlanVersion;
  delete content.revisionReason;
  return canonicalJson(content);
}

function gapDetail(gap) {
  switch (gap) {
    case PLAN_GAPS.missingInputVersion:
      return {
        code: gap,
        field: "input.baseVersion/input.candidateVersion",
        detail: "对照版本缺失：基准与候选版本都未冻结，无法建立对照",
      };
    case PLAN_GAPS.missingTrigger:
      return {
        code: gap,
        field: "scope[].kind",
        detail: "缺少触发案例（trigger）输入，未覆盖原案例",
      };
    case PLAN_GAPS.missingMandatoryCase:
      return {
        code: gap,
        field: "scope[].required",
        detail: "缺少必验案例：触发、边界与影响范围的历史案例均未标记必验",
      };
    case PLAN_GAPS.missingRunCount:
      return {
        code: gap,
        field: "run.runCount",
        detail: "运行次数未冻结（须为不小于 1 的整数，FR-016）",
      };
    case PLAN_GAPS.missingDetermination:
      return {
        code: gap,
        field: "run.determination.method",
        detail: "判定方式未冻结（自动/语义复核/待复核，FR-015/FR-016）",
      };
    case PLAN_GAPS.missingPassCondition:
      return {
        code: gap,
        field: "run.passCondition",
        detail: "通过条件未冻结（all-runs-consistent / any-run-match）",
      };
    case PLAN_GAPS.missingModel:
      return {
        code: gap,
        field: "models.baseline/models.rerun",
        detail: "基线与复跑模型都未记录（模型及可得版本须保留，FR-025）",
      };
    default:
      return { code: gap, field: null, detail: String(gap) };
  }
}

export function freezeRegressionPlan(input) {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new EvidenceRegressionError("freezeRegressionPlan 需要对象输入", {
      code: "EVIDENCE_REGRESSION_INPUT",
      target: input,
    });
  }
  const caseId = normalizeCaseId(input.caseId);
  const runId = normalizeRunId(input.runId);
  const data = {
    caseId,
    ...(input.plan && typeof input.plan === "object" && !Array.isArray(input.plan)
      ? input.plan
      : {}),
  };
  const plan = buildPlan(data, {
    planVersion: 1,
    base: null,
    reason: null,
    recordedAt: input.recordedAt,
  });
  const ledger = {
    schema: REGRESSION_SCHEMA,
    caseId,
    runId,
    versions: [plan],
    observations: [],
    historicalObservations: [],
    createdAt: optionalText(input.recordedAt, 200),
  };
  return { ledger, plan };
}

export function buildPlanFromCaseRecord(rawCaseRecord, overrides = {}) {
  const record = normalizeCaseRecord(rawCaseRecord);
  const model = record.modelSource ?? {};
  const plan = {
    expectedBehavior:
      record.expectedBehavior && record.expectedBehavior.available === true
        ? String(record.expectedBehavior.text ?? "")
        : null,
    input: {
      document: record.impactScope?.document ?? "",
      baseVersion: record.revision?.baseVersion ?? "",
      candidateVersion: record.revision?.candidateVersion ?? "",
      note:
        Array.isArray(record.gaps) && record.gaps.length > 0
          ? `案例缺项：${record.gaps.join("、")}`
          : "",
    },
    models: {
      baseline: {
        model: typeof model.text === "string" ? model.text : "",
        availableVersion: null,
        verification:
          typeof model.verification === "string" ? model.verification : MODEL_VERIFICATIONS.unknown,
      },
    },
    notes:
      "由案例记录推导（T023）；范围（触发/正反边界/历史案例）、运行次数、判定方式与复跑模型须在回归前冻结。",
  };
  if (overrides && typeof overrides === "object" && !Array.isArray(overrides)) {
    for (const key of [
      "input",
      "scope",
      "exclusions",
      "run",
      "models",
      "expectedBehavior",
      "notes",
    ]) {
      const value = provided(overrides, key);
      if (value !== undefined) {
        plan[key] = value;
      }
    }
  }
  return {
    caseId: record.caseId,
    runId: record.runId,
    plan,
    recordedAt: provided(overrides, "recordedAt") ?? null,
  };
}

export function reviseRegressionPlan(ledger, { changes = {}, reason, recordedAt } = {}) {
  const latest = resolvePlan(ledger, undefined);
  if (changes === null || typeof changes !== "object" || Array.isArray(changes)) {
    throw new EvidenceRegressionError("reviseRegressionPlan 的 changes 必须是对象", {
      code: "EVIDENCE_REGRESSION_REVISE",
      target: changes,
    });
  }
  const data = {
    caseId: latest.caseId,
    input: { ...(latest.input ?? {}) },
    scope: latest.scope ?? [],
    exclusions: latest.exclusions ?? [],
    run: { ...(latest.run ?? {}) },
    models: {
      baseline: { ...(latest.models?.baseline ?? {}) },
      rerun: { ...(latest.models?.rerun ?? {}) },
    },
    expectedBehavior: latest.expectedBehavior,
    notes: latest.notes,
  };
  for (const key of ["input", "run", "models"]) {
    const value = provided(changes, key);
    if (value && typeof value === "object" && !Array.isArray(value)) {
      data[key] = { ...(data[key] ?? {}), ...value };
    }
  }
  for (const key of ["scope", "exclusions"]) {
    const value = provided(changes, key);
    if (Array.isArray(value)) {
      data[key] = value;
    }
  }
  for (const key of ["expectedBehavior", "notes"]) {
    const value = provided(changes, key);
    if (value !== undefined && value !== null) {
      data[key] = value;
    }
  }
  const nextVersion = latest.planVersion + 1;
  const candidate = buildPlan(data, {
    planVersion: nextVersion,
    base: latest,
    reason,
    recordedAt,
  });
  if (planContentKey(latest) === planContentKey(candidate)) {
    return { ledger, planVersion: latest.planVersion, created: false };
  }
  const superseded = { ...latest, status: PLAN_STATUS.superseded };
  const versions = ledger.versions
    .map((entry) => (entry.planVersion === latest.planVersion ? superseded : entry))
    .concat(candidate);
  return { ledger: { ...ledger, versions }, planVersion: nextVersion, created: true };
}

function observationId(seed) {
  return stableItemId(canonicalJson(seed), { index: 0, prefixLength: 16 });
}

export function recordObservation(ledger, input) {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new EvidenceRegressionError("recordObservation 需要对象输入", {
      code: "EVIDENCE_REGRESSION_OBSERVE",
      target: input,
    });
  }
  const plan = resolvePlan(ledger, input.planVersion);
  const runNo = input.runNo;
  if (!Number.isSafeInteger(runNo) || runNo < 1) {
    throw new EvidenceRegressionError("runNo 必须是不小于 1 的整数", {
      code: "EVIDENCE_REGRESSION_OBSERVE",
      target: runNo,
    });
  }
  const status =
    typeof input.status === "string" && OBSERVATION_STATUSES[input.status] ? input.status : null;
  const aspect =
    typeof input.aspect === "string" && CONTRIBUTION_ASPECTS[input.aspect] ? input.aspect : null;
  const seed = {
    planVersion: plan.planVersion,
    runNo,
    recordedAt: optionalText(input.recordedAt, 200),
    result: optionalText(input.result, 4000),
    notes: optionalText(input.notes, 4000),
    evidence: optionalText(input.evidence, 800),
    status,
    aspect,
    modelRef: optionalText(input.modelRef, 400),
    inputRef: optionalText(input.inputRef, 800),
  };
  const id = observationId(seed);
  const existing = ledger.observations ?? [];
  if (existing.some((entry) => entry.observationId === id)) {
    return ledger;
  }
  const observation = {
    schema: OBSERVATION_SCHEMA,
    observationId: id,
    ...seed,
  };
  return { ...ledger, observations: [...existing, observation] };
}

export function recordHistoricalObservation(ledger, input) {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new EvidenceRegressionError("recordHistoricalObservation 需要对象输入", {
      code: "EVIDENCE_REGRESSION_HISTORICAL",
      target: input,
    });
  }
  const status =
    typeof input.status === "string" && OBSERVATION_STATUSES[input.status] ? input.status : null;
  const seed = {
    ref: optionalText(input.ref, 800),
    recordedAt: optionalText(input.recordedAt, 200),
    result: optionalText(input.result, 4000),
    notes: optionalText(input.notes, 4000),
    status,
  };
  const id = observationId(seed);
  const existing = ledger.historicalObservations ?? [];
  if (existing.some((entry) => entry.observationId === id)) {
    return ledger;
  }
  const observation = {
    schema: OBSERVATION_SCHEMA,
    observationId: id,
    ...seed,
  };
  return { ...ledger, historicalObservations: [...existing, observation] };
}

export function planGaps(plan) {
  if (plan === null || typeof plan !== "object" || Array.isArray(plan)) {
    return [
      PLAN_GAPS.missingInputVersion,
      PLAN_GAPS.missingTrigger,
      PLAN_GAPS.missingMandatoryCase,
      PLAN_GAPS.missingRunCount,
      PLAN_GAPS.missingDetermination,
      PLAN_GAPS.missingPassCondition,
      PLAN_GAPS.missingModel,
    ];
  }
  const gaps = [];
  const input = plan.input ?? {};
  if (!String(input.baseVersion ?? "").trim() && !String(input.candidateVersion ?? "").trim()) {
    gaps.push(PLAN_GAPS.missingInputVersion);
  }
  const scope = Array.isArray(plan.scope) ? plan.scope : [];
  if (!scope.some((entry) => entry && entry.kind === SCOPE_KINDS.trigger)) {
    gaps.push(PLAN_GAPS.missingTrigger);
  }
  if (!scope.some((entry) => entry && entry.required === true)) {
    gaps.push(PLAN_GAPS.missingMandatoryCase);
  }
  const run = plan.run ?? {};
  if (!Number.isSafeInteger(run.runCount) || run.runCount < 1) {
    gaps.push(PLAN_GAPS.missingRunCount);
  }
  if (!run.passCondition) {
    gaps.push(PLAN_GAPS.missingPassCondition);
  }
  if (!run.determination || !run.determination.method) {
    gaps.push(PLAN_GAPS.missingDetermination);
  }
  const models = plan.models ?? {};
  const baseline = models.baseline ?? {};
  const rerun = models.rerun ?? {};
  if (!String(baseline.model ?? "").trim() && !String(rerun.model ?? "").trim()) {
    gaps.push(PLAN_GAPS.missingModel);
  }
  return [...new Set(gaps)].sort();
}

export function validateRegressionPlan(plan) {
  const gaps = planGaps(plan);
  return {
    valid: gaps.length === 0,
    gaps,
    problems: gaps.map((gap) => gapDetail(gap)),
  };
}

export function regressionLedgerStatus(ledger, { planVersion } = {}) {
  const plan = resolvePlan(ledger, planVersion);
  const gaps = planGaps(plan);
  const observations = (ledger.observations ?? []).filter(
    (entry) => entry.planVersion === plan.planVersion
  );
  return {
    caseId: ledger.caseId,
    runId: ledger.runId,
    planVersion: plan.planVersion,
    planStatus: plan.status,
    ready: gaps.length === 0,
    gaps,
    runCount: plan.run?.runCount ?? null,
    recordedRuns: observations.length,
    historicalObservations: (ledger.historicalObservations ?? []).length,
    close: "pending-verification",
  };
}

export function getRegressionPlan(ledger, planVersion) {
  return resolvePlan(ledger, planVersion);
}

export function latestRegressionPlan(ledger) {
  return resolvePlan(ledger, undefined);
}

const RESULT_EVIDENCE_LABEL_RE =
  /(?:运行证据|运行记录|复跑记录|重跑记录|留痕|观测记录|产物)\s*(?:[：:]|为|见)\s*(.+)/;

function isResultPlaceholder(text) {
  const compact = String(text ?? "").replace(/\s+/g, "");
  return (
    compact.length > 0 &&
    /^\/\*.+\*\/$/.test(compact) &&
    compact.includes("填写通过、未通过或无法判定")
  );
}

function extractModelRefFromText(text) {
  const labeled = String(text ?? "").match(/模型\s*[：:]?\s*([A-Za-z0-9][A-Za-z0-9._-]*)/i);
  if (labeled) {
    return labeled[1];
  }
  if (/(^|[，。；、\s])(基线)($|[，。；、：\s])/.test(String(text ?? ""))) {
    return "baseline";
  }
  if (/(^|[，。；、\s])(复跑|重跑)($|[，。；、：\s])/.test(String(text ?? ""))) {
    return "rerun";
  }
  return null;
}

function classifyResultVerdict(text) {
  if (RESULT_FAIL_MARKERS.some((marker) => text.includes(marker))) {
    return REGRESSION_VERDICTS.fail;
  }
  if (RESULT_CANNOT_DETERMINE_MARKERS.some((marker) => text.includes(marker))) {
    return REGRESSION_VERDICTS.cannotDetermine;
  }
  if (RESULT_PASS_MARKERS.some((marker) => text.includes(marker))) {
    return REGRESSION_VERDICTS.pass;
  }
  return REGRESSION_VERDICTS.cannotDetermine;
}

function classifyTextStatus(text) {
  const source = String(text ?? "").trim();
  if (source === "") {
    return null;
  }
  if (CANNOT_RERUN_MARKERS.some((marker) => source.includes(marker))) {
    return OBSERVATION_STATUSES.cannotRerun;
  }
  if (NOT_REPRODUCED_MARKERS.some((marker) => source.includes(marker))) {
    return OBSERVATION_STATUSES.notReproduced;
  }
  if (UNSTABLE_MARKERS.some((marker) => source.includes(marker))) {
    return OBSERVATION_STATUSES.unstable;
  }
  return null;
}

export function parseRegressionResult(input) {
  let raw = "";
  let declaredFilled = null;
  if (typeof input === "string") {
    raw = input;
  } else if (
    input !== null &&
    input !== undefined &&
    typeof input === "object" &&
    !Array.isArray(input)
  ) {
    raw = String(input.value ?? "");
    declaredFilled = input.filled === true;
  } else if (input !== null && input !== undefined) {
    throw new EvidenceRegressionError("parseRegressionResult 需要字符串或 { value, filled } 对象", {
      code: "EVIDENCE_REGRESSION_RESULT",
      target: input,
    });
  }
  const clean = String(raw).trim();
  const placeholder = isResultPlaceholder(clean);
  const filled = declaredFilled === true ? true : clean !== "" && !placeholder;
  if (!filled) {
    return {
      schema: REGRESSION_SCHEMA,
      filled: false,
      verdict: null,
      classification: null,
      findings: [],
      evidenceRefs: [],
      problems: [
        clean === ""
          ? { code: "REGRESSION_RESULT_EMPTY", detail: "「回归结果」未填写（空内容）" }
          : {
              code: "REGRESSION_RESULT_PLACEHOLDER",
              detail: "「回归结果」仍为 /*…*/ 占位，尚未填写",
            },
      ],
      notes: null,
      raw: clean,
    };
  }

  const verdict = classifyResultVerdict(clean);
  const problems = [];
  if (verdict === REGRESSION_VERDICTS.cannotDetermine) {
    problems.push({
      code: "REGRESSION_RESULT_VERDICT_UNKNOWN",
      detail: "「回归结果」已填写但未识别到明确结论，按无法判定处理并保持待验证",
    });
  }

  const classification = classifyTextStatus(clean);
  const lines = String(clean).split(/\r?\n/);
  const evidenceRefs = [];
  const findings = [];
  let inFence = false;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line === "") {
      continue;
    }
    if (line.startsWith("```")) {
      inFence = !inFence;
      continue;
    }
    if (inFence) {
      continue;
    }
    const evidenceMatch = line.match(RESULT_EVIDENCE_LABEL_RE);
    if (evidenceMatch && evidenceMatch[1]) {
      const value = evidenceMatch[1].trim();
      if (value !== "") {
        evidenceRefs.push(value);
      }
    }
    for (const [aspect, markers] of Object.entries(ASPECT_MARKERS)) {
      if (markers.some((marker) => line.includes(marker))) {
        findings.push({
          text: singleLine(line, 800),
          aspect,
          modelRef: extractModelRefFromText(line),
        });
        break;
      }
    }
  }

  return {
    schema: REGRESSION_SCHEMA,
    filled: true,
    verdict,
    classification,
    findings,
    evidenceRefs: [...new Set(evidenceRefs)],
    problems,
    notes: null,
    raw: clean,
  };
}

export function classifyRegressionObservation(observation) {
  if (observation === null || typeof observation !== "object") {
    return OBSERVATION_STATUSES.pendingReview;
  }
  if (typeof observation.status === "string" && OBSERVATION_STATUSES[observation.status]) {
    return observation.status;
  }
  const text = singleLine(`${observation.result ?? ""} ${observation.notes ?? ""}`, 1200);
  const hit = classifyTextStatus(text);
  if (hit) {
    return hit;
  }
  return OBSERVATION_STATUSES.pendingReview;
}

function outcomeToken(observation) {
  if (observation === null || typeof observation !== "object") {
    return null;
  }
  if (observation.status === OBSERVATION_STATUSES.pass) {
    return "pass";
  }
  if (observation.status === OBSERVATION_STATUSES.fail) {
    return "fail";
  }
  const text = singleLine(`${observation.result ?? ""} ${observation.notes ?? ""}`, 1200);
  if (RESULT_FAIL_MARKERS.some((marker) => text.includes(marker))) {
    return "fail";
  }
  if (RESULT_PASS_MARKERS.some((marker) => text.includes(marker))) {
    return "pass";
  }
  return null;
}

function detectUnstableRuns(observations) {
  const groups = new Map();
  for (const observation of observations) {
    const key = String(observation?.inputRef ?? "").trim();
    if (key === "") {
      continue;
    }
    if (!groups.has(key)) {
      groups.set(key, []);
    }
    groups.get(key).push(observation);
  }
  const unstableIds = [];
  const groupsInfo = [];
  for (const [key, list] of groups) {
    const outcomes = [...new Set(list.map(outcomeToken).filter(Boolean))];
    if (list.length >= 2 && outcomes.length > 1) {
      unstableIds.push(...list.map((entry) => entry.observationId));
      groupsInfo.push({
        inputRef: key,
        observationIds: list.map((entry) => entry.observationId),
        differingOutcomes: outcomes,
      });
    }
  }
  return { unstableIds: [...new Set(unstableIds)], groups: groupsInfo };
}

function observationAspect(observation) {
  const value = observation?.aspect;
  return typeof value === "string" && CONTRIBUTION_ASPECTS[value] ? value : null;
}

function observationModelRef(observation) {
  const value = String(observation?.modelRef ?? "").trim();
  return value === "" ? null : value;
}

function roleAttribution(plan, observation) {
  const ref = observationModelRef(observation);
  if (ref === null) {
    return null;
  }
  if (ref === "baseline" || ref === "rerun") {
    return { role: ref, by: "role" };
  }
  const baseline = plan?.models?.baseline?.model;
  const rerun = plan?.models?.rerun?.model;
  if (baseline && ref === baseline) {
    return { role: "baseline", by: "model-id" };
  }
  if (rerun && ref === rerun) {
    return { role: "rerun", by: "model-id" };
  }
  return null;
}

function buildPerModelView(plan, observations, findings) {
  const perModel = [];
  const roleSlots = [
    ["baseline", plan?.models?.baseline ?? {}],
    ["rerun", plan?.models?.rerun ?? {}],
  ];
  for (const [role, slot] of roleSlots) {
    if (!slot.model) {
      continue;
    }
    const aspects = {
      [CONTRIBUTION_ASPECTS.judgment]: [],
      [CONTRIBUTION_ASPECTS.evidence]: [],
      [CONTRIBUTION_ASPECTS.suggestion]: [],
    };
    const unattributed = [];
    for (const observation of observations) {
      const attribution = roleAttribution(plan, observation);
      if (!attribution || attribution.role !== role) {
        continue;
      }
      const aspect = observationAspect(observation);
      if (aspect && aspects[aspect]) {
        aspects[aspect].push(observation.observationId);
      } else {
        unattributed.push(observation.observationId);
      }
    }
    const verification =
      typeof slot.verification === "string" && VERIFICATION_STATUS[slot.verification]
        ? slot.verification
        : VERIFICATION_STATUS.unknown;
    const attributedCount =
      aspects[CONTRIBUTION_ASPECTS.judgment].length +
      aspects[CONTRIBUTION_ASPECTS.evidence].length +
      aspects[CONTRIBUTION_ASPECTS.suggestion].length;
    perModel.push({
      role,
      model: slot.model,
      availableVersion: typeof slot.availableVersion === "string" ? slot.availableVersion : null,
      verification,
      confirmed: verification === VERIFICATION_STATUS.verified,
      aspects: {
        [CONTRIBUTION_ASPECTS.judgment]: { observationIds: [...aspects.judgment].sort() },
        [CONTRIBUTION_ASPECTS.evidence]: { observationIds: [...aspects.evidence].sort() },
        [CONTRIBUTION_ASPECTS.suggestion]: { observationIds: [...aspects.suggestion].sort() },
      },
      unattributedObservationIds: [...unattributed].sort(),
      note:
        attributedCount === 0
          ? "该模型的结果未按能力维度（判定/证据/建议）归组；如需按方面查看，记录观察时注明 aspect（FR-025）"
          : null,
    });
  }

  const known = new Set(
    ["baseline", "rerun"]
      .map((role) => plan?.models?.[role]?.model)
      .filter((model) => typeof model === "string" && model !== "")
  );
  const otherModels = new Set();
  for (const observation of observations) {
    const ref = observationModelRef(observation);
    if (ref !== null && !known.has(ref) && ref !== "baseline" && ref !== "rerun") {
      otherModels.add(ref);
    }
  }
  for (const finding of findings) {
    if (finding.modelRef && !known.has(finding.modelRef)) {
      otherModels.add(finding.modelRef);
    }
  }

  return {
    perModel,
    otherModels: [...otherModels].sort(),
    note: perModel.length === 0 ? "计划未冻结基线/复跑模型，无法按模型查看结果（FR-025）" : null,
  };
}

function deepGet(obj, path) {
  let current = obj;
  for (const key of String(path).split(".")) {
    if (current === null || current === undefined) {
      return undefined;
    }
    current = current[key];
  }
  return current;
}

function deriveChangeConditions(
  plan,
  ledger,
  { modelChanged, normsChanged, controlledValidation, resultText }
) {
  const baseline = plan?.models?.baseline ?? {};
  const rerun = plan?.models?.rerun ?? {};

  let modelChangedFinal = typeof modelChanged === "boolean" ? modelChanged : false;
  let modelVersionChanged = false;
  if (typeof modelChanged !== "boolean") {
    modelChangedFinal = Boolean(baseline.model && rerun.model && baseline.model !== rerun.model);
    modelVersionChanged = Boolean(
      !modelChangedFinal &&
      baseline.model &&
      rerun.model &&
      baseline.model === rerun.model &&
      baseline.availableVersion &&
      rerun.availableVersion &&
      baseline.availableVersion !== rerun.availableVersion
    );
  }

  let normsChangedFinal = typeof normsChanged === "boolean" ? normsChanged : false;
  if (typeof normsChanged !== "boolean") {
    const reason = singleLine(plan?.revisionReason ?? "", 300) ?? "";
    const reasonHits = /(规范|条文|路由|技能|模板|规则|L1|L2|L3)/.test(reason);
    let contentHits = false;
    if (plan?.basedOnPlanVersion !== undefined && plan?.basedOnPlanVersion !== null) {
      const previous = (Array.isArray(ledger?.versions) ? ledger.versions : []).find(
        (entry) => entry.planVersion === plan.basedOnPlanVersion
      );
      if (previous) {
        const normFields = [
          "expectedBehavior",
          "run.determination.conditions",
          "input.baseVersion",
          "input.candidateVersion",
        ];
        contentHits = normFields.some(
          (field) => canonicalJson(deepGet(plan, field)) !== canonicalJson(deepGet(previous, field))
        );
      }
    }
    normsChangedFinal = reasonHits || contentHits;
  }

  let controlled;
  if (typeof controlledValidation === "boolean") {
    controlled = controlledValidation;
  } else {
    controlled = CONTROLLED_VALIDATION_MARKERS.some((marker) =>
      String(resultText ?? "").includes(marker)
    );
  }

  const bothChanged = modelChangedFinal && normsChangedFinal;
  let note;
  if (bothChanged) {
    note = controlled
      ? "模型与规范同时变化：保留全部观测，已有控制其他条件的验证可支持修订效果归因"
      : "模型与规范同时变化：保留全部观测，但缺少控制其他条件的验证，修订效果不能单独归因，关闭前须补控制条件验证";
  } else if (modelChangedFinal) {
    note = "仅模型变化：比较规范修订效果时应固定模型等其他条件（FR-025）";
  } else if (normsChangedFinal) {
    note = "仅规范/条文变化：比较时应固定模型等其他条件（FR-025）";
  } else {
    note = "模型与规范均未确认变化，可单独归因";
  }

  return {
    modelChanged: modelChangedFinal,
    modelVersionChanged,
    normsChanged: normsChangedFinal,
    bothChanged,
    controlledValidation: bothChanged ? controlled : null,
    validationRequired: bothChanged && !controlled,
    note,
  };
}

export function summarizeRegressionRuns(
  ledger,
  { planVersion, regressionResult, modelChanged, normsChanged, controlledValidation } = {}
) {
  const plan = resolvePlan(ledger, planVersion);
  const observations = (ledger.observations ?? []).filter(
    (entry) => entry.planVersion === plan.planVersion
  );
  const parsedResult =
    typeof regressionResult === "string" ||
    (regressionResult && typeof regressionResult === "object" && !Array.isArray(regressionResult))
      ? parseRegressionResult(regressionResult)
      : parseRegressionResult(null);

  const effectiveStatus = new Map();
  for (const observation of observations) {
    effectiveStatus.set(observation.observationId, classifyRegressionObservation(observation));
  }
  const instability = detectUnstableRuns(observations);
  for (const observationId of instability.unstableIds) {
    effectiveStatus.set(observationId, OBSERVATION_STATUSES.unstable);
  }

  const counters = Object.fromEntries(
    Object.values(OBSERVATION_STATUSES).map((status) => [status, 0])
  );
  for (const status of effectiveStatus.values()) {
    counters[status] += 1;
  }

  const classifications = observations
    .map((observation) => ({
      observationId: observation.observationId,
      planVersion: observation.planVersion,
      runNo: observation.runNo,
      status: effectiveStatus.get(observation.observationId),
      aspect: observationAspect(observation),
      modelRef: observationModelRef(observation),
      evidence: observation.evidence ?? null,
      result: singleLine(observation.result ?? "", 400),
    }))
    .sort(
      (a, b) =>
        a.runNo - b.runNo ||
        (a.observationId < b.observationId ? -1 : a.observationId > b.observationId ? 1 : 0)
    );

  const modelView = buildPerModelView(plan, observations, parsedResult.findings);

  const statsRecords = observations.map((observation) => {
    const attribution = roleAttribution(plan, observation);
    if (attribution) {
      const slot = plan.models?.[attribution.role] ?? {};
      return {
        model: typeof slot.model === "string" ? slot.model : null,
        verification:
          typeof slot.verification === "string" && VERIFICATION_STATUS[slot.verification]
            ? slot.verification
            : VERIFICATION_STATUS.unknown,
      };
    }
    return { model: null, verification: VERIFICATION_STATUS.unknown };
  });
  const statistics = modelStatistics(statsRecords);

  const combinedChange = deriveChangeConditions(plan, ledger, {
    modelChanged,
    normsChanged,
    controlledValidation,
    resultText: parsedResult.raw,
  });

  const overallClassification =
    parsedResult.classification ??
    (instability.groups.length > 0 ? OBSERVATION_STATUSES.unstable : null);

  return {
    schema: REGRESSION_SCHEMA,
    hook: "T029",
    caseId: ledger.caseId,
    planVersion: plan.planVersion,
    runCount: plan.run?.runCount ?? null,
    recordedObservations: observations.length,
    historicalObservations: (ledger.historicalObservations ?? []).length,
    regressionResult: parsedResult,
    overall: {
      verdict: parsedResult.verdict,
      classification: overallClassification,
      unstableGroups: instability.groups.length > 0,
      note:
        parsedResult.filled === false
          ? "「回归结果」尚未填写，案例保持待验证"
          : overallClassification
            ? `按「回归结果」与运行观察归类为「${overallClassification}」，对应结果须在关闭前处理`
            : "「回归结果」已填写且无特殊归类，进一步关闭核验由 T030 执行",
    },
    counters,
    classifications,
    instability,
    perModel: modelView.perModel,
    otherModels: modelView.otherModels,
    modelStatistics: {
      byModel: statistics.byModel,
      confirmedCount: statistics.confirmedCount,
      unverifiedCount: statistics.unverifiedCount,
      unknownCount: statistics.unknownCount,
      note: "来源未核验与未知的观测不计入具体模型统计（FR-025）",
    },
    combinedChange,
    note: "T029 实现：已解析「回归结果」与运行证据，无法重跑/未复现/不稳定分别记录并按模型查看；关闭核验由 T030 接入",
  };
}

export const CLOSE_RECORD_SCHEMA = "review-evidence-regression-close/v1";

const REOPEN_MARKERS = /(复发|重开|重新打开|同类错误)/;

function latestObservationRecordedAt(observations) {
  let latest = null;
  for (const observation of observations) {
    const value = observation?.recordedAt;
    if (typeof value === "string" && value !== "" && (latest === null || value > latest)) {
      latest = value;
    }
  }
  return latest;
}

function resolveRegressionResult(value) {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value === "string") {
    return parseRegressionResult(value);
  }
  if (typeof value === "object" && !Array.isArray(value)) {
    return parseRegressionResult(value);
  }
  return null;
}

export function checkRegressionClose(
  ledger,
  {
    planVersion,
    reconcileCommit,
    batchReconcileCommit,
    regressionResult,
    modelChanged,
    normsChanged,
    controlledValidation,
    recordedAt,
  } = {}
) {
  if (ledger === null || typeof ledger !== "object" || Array.isArray(ledger)) {
    throw new EvidenceRegressionError("checkRegressionClose 需要回归台账对象", {
      code: "EVIDENCE_REGRESSION_CLOSE",
      target: ledger,
    });
  }
  const plan = resolvePlan(ledger, planVersion);
  const currentPlanVersion = plan.planVersion;

  const problems = [];
  const problemCodes = new Set();
  const addProblem = (code, detail) => {
    if (problemCodes.has(code)) {
      return;
    }
    problemCodes.add(code);
    problems.push({ code, detail });
  };

  const binding =
    [
      typeof reconcileCommit === "string" ? reconcileCommit.trim() : "",
      typeof batchReconcileCommit === "string" ? batchReconcileCommit.trim() : "",
    ].find((value) => value !== "") ?? "";
  const candidateVersion = String(plan?.input?.candidateVersion ?? "").trim();
  const covered = candidateVersion;

  const gaps = planGaps(plan);
  if (gaps.length > 0) {
    addProblem(
      "missing-baseline",
      `对照基线/预期未确认：计划缺项 ${gaps.join("、")}，案例保持待验证（FR-031 条件 1/3）`
    );
  }

  if (binding !== "") {
    if (covered === "") {
      addProblem(
        "version-mismatch",
        `无法核验覆盖 SHA 等于对账留下的 ${binding}：计划未冻结候选版本（candidateVersion）`
      );
    } else if (covered !== binding) {
      addProblem(
        "version-mismatch",
        `运行覆盖的 SHA（${covered}）与同批次 reconcile.json 的 commit（${binding}）不一致：验证结果未覆盖对账留下的提交，须补验该 SHA（FR-031 条件 2）`
      );
    }
  } else {
    addProblem(
      "missing-reconcile",
      "对账未完成：缺少对账留下的 commit SHA（批次 reconcile.json 缺失、不可解析或未记录 commit），无法核验运行覆盖的 SHA 是否等于对账留下的提交，案例保持待验证"
    );
  }

  const observations = (ledger.observations ?? []).filter(
    (entry) => entry?.planVersion === currentPlanVersion
  );
  const historicalCount = (ledger.historicalObservations ?? []).length;
  const recordedRuns = observations.length;
  const requiredRuns = Number.isSafeInteger(plan?.run?.runCount) ? plan.run.runCount : null;
  const passCondition = plan?.run?.passCondition ?? null;

  const effectiveStatus = new Map();
  for (const observation of observations) {
    effectiveStatus.set(observation.observationId, classifyRegressionObservation(observation));
  }
  const instability = detectUnstableRuns(observations);
  for (const observationId of instability.unstableIds) {
    effectiveStatus.set(observationId, OBSERVATION_STATUSES.unstable);
  }

  let hasPass = false;
  let hasFail = false;
  const baselineUnconfirmed = [];
  for (const observation of observations) {
    const token = outcomeToken(observation);
    if (token === "pass") {
      hasPass = true;
    } else if (token === "fail") {
      hasFail = true;
    }
    const status = effectiveStatus.get(observation.observationId);
    if (
      status === OBSERVATION_STATUSES.cannotRerun ||
      status === OBSERVATION_STATUSES.notReproduced
    ) {
      baselineUnconfirmed.push({ observationId: observation.observationId, status });
    }
  }
  const unstableCount = [...effectiveStatus.values()].filter(
    (status) => status === OBSERVATION_STATUSES.unstable
  ).length;

  const reopened = Boolean(
    plan.basedOnPlanVersion !== undefined &&
    plan.basedOnPlanVersion !== null &&
    REOPEN_MARKERS.test(String(plan?.revisionReason ?? ""))
  );

  const parsedResult = resolveRegressionResult(regressionResult);

  if (recordedRuns === 0) {
    if (historicalCount > 0) {
      addProblem(
        "missing-run",
        "只有历史观察、没有本次对照运行证据：历史 C2 未实际复跑时保持待验证（FR-016）"
      );
    } else {
      addProblem("missing-run", "缺少对照运行证据：无本次运行观察，对照基线未确认，案例保持待验证");
    }
    if (reopened) {
      addProblem(
        "reopened-on-recurrence",
        "已关闭案例复发重开：旧裁定、变更与运行记录保留，须按新版重新核验后关闭（US3 场景 4/FR-004）"
      );
    }
  } else {
    const observedInputs = new Set(
      observations
        .filter((observation) => {
          const status = effectiveStatus.get(observation.observationId);
          return status === OBSERVATION_STATUSES.pass || status === OBSERVATION_STATUSES.fail;
        })
        .map((observation) => observation.inputRef)
        .filter(Boolean)
    );
    const missingRequired = (plan.scope ?? []).filter(
      (entry) =>
        entry?.required === true &&
        !observedInputs.has(entry.entryId) &&
        !observedInputs.has(entry.inputRef)
    );
    const missingRuns = [];
    if (requiredRuns !== null && recordedRuns < requiredRuns) {
      missingRuns.push(`冻结 ${requiredRuns} 次运行，仅记录 ${recordedRuns} 次`);
    }
    if (missingRequired.length > 0) {
      missingRuns.push(
        `缺少当前计划的可裁定观察：${missingRequired
          .map((entry) =>
            entry.inputRef ? `${entry.entryId}（${entry.inputRef}）` : entry.entryId
          )
          .join("、")}`
      );
    }
    if (missingRuns.length > 0) {
      addProblem("mandatory-not-run", `必验案例未全部完成：${missingRuns.join("；")}（FR-030）`);
    }
    if (baselineUnconfirmed.length > 0) {
      addProblem(
        "missing-baseline",
        `对照基线未确认：${baselineUnconfirmed
          .map((entry) => `${entry.observationId}（${entry.status}）`)
          .join("、")}；修订后检查通过但对照基线未确认时保持待验证（FR-016）`
      );
    }
    const mixedOutcome = hasPass && hasFail;
    const inconsistent = passCondition === RUN_PASS_CONDITIONS.allRunsConsistent && mixedOutcome;
    if (unstableCount > 0) {
      addProblem(
        "unstable",
        `多次运行结果不稳定（${unstableCount} 条观察），断言保持待验证（FR-016/SC-006）`
      );
    } else if (inconsistent) {
      addProblem(
        "unstable",
        "多次运行结果不一致且通过条件为全部一致（all-runs-consistent），断言保持待验证（FR-016/SC-006）"
      );
    }
    const passAchieved =
      passCondition === RUN_PASS_CONDITIONS.anyRunMatch
        ? hasPass
        : passCondition === RUN_PASS_CONDITIONS.allRunsConsistent
          ? hasPass && !hasFail
          : false;
    if (!passAchieved && !(unstableCount > 0 || inconsistent)) {
      addProblem(
        "not-passed",
        "对照回归未达到已确认的通过条件（运行结果未通过或出现新回归），案例保持待验证（FR-031 条件 3）"
      );
    }
  }

  const combinedChange = deriveChangeConditions(plan, ledger, {
    modelChanged,
    normsChanged,
    controlledValidation,
    resultText: parsedResult?.raw ?? "",
  });
  if (combinedChange.bothChanged && combinedChange.validationRequired) {
    addProblem("co-change-uncontrolled", combinedChange.note);
  }

  if (parsedResult && parsedResult.filled === true) {
    if (parsedResult.verdict === REGRESSION_VERDICTS.fail) {
      addProblem("not-passed", "人工「回归结果」判定为未通过：对照回归未达到预期");
    } else if (parsedResult.verdict === REGRESSION_VERDICTS.cannotDetermine) {
      addProblem("missing-baseline", "人工「回归结果」无法判定：关闭条件不可裁定，案例保持待验证");
    } else if (parsedResult.verdict === REGRESSION_VERDICTS.pass && recordedRuns === 0) {
      addProblem("missing-run", "「回归结果」填为通过但缺少对照运行证据：单填通过不能关闭案例");
    }
  }

  const closeStatus = problems.length === 0 ? "closed-verified" : "pending-verification";

  const derivedVerdict =
    hasFail && !hasPass
      ? REGRESSION_VERDICTS.fail
      : hasPass && !hasFail
        ? REGRESSION_VERDICTS.pass
        : REGRESSION_VERDICTS.cannotDetermine;
  const regressionVerdict = parsedResult?.filled === true ? parsedResult.verdict : derivedVerdict;
  const regressionClassification =
    parsedResult?.filled === true
      ? (parsedResult.classification ?? null)
      : unstableCount > 0 || (hasPass && hasFail)
        ? OBSERVATION_STATUSES.unstable
        : null;

  const closeRecord = {
    schema: CLOSE_RECORD_SCHEMA,
    caseId: ledger.caseId,
    planVersion: currentPlanVersion,
    closeStatus,
    acceptedVersion: binding !== "" ? binding : null,
    verifiedVersion: candidateVersion === "" ? null : candidateVersion,
    runCount: recordedRuns,
    requiredRunCount: requiredRuns,
    reopened,
    regressionResult: {
      verdict: regressionVerdict,
      classification: regressionClassification,
      recordedAt:
        latestObservationRecordedAt(observations) ??
        (typeof recordedAt === "string" && recordedAt.trim() !== ""
          ? recordedAt.trim()
          : new Date().toISOString()),
      evidenceRefs:
        parsedResult?.filled === true
          ? parsedResult.evidenceRefs
          : [
              ...new Set(
                observations.map((entry) => optionalText(entry?.evidence, 800)).filter(Boolean)
              ),
            ].sort(),
      notes:
        closeStatus === "closed-verified"
          ? "全部关闭条件已满足，工具生成已验证关闭记录（FR-031）"
          : `关闭条件未全部满足（${problemCodes.size} 项问题），保持待验证`,
    },
    observationIds: observations.map((entry) => entry.observationId).sort(),
    recordedAt:
      typeof recordedAt === "string" && recordedAt.trim() !== ""
        ? recordedAt.trim()
        : (latestObservationRecordedAt(observations) ?? new Date().toISOString()),
  };

  return {
    schema: REGRESSION_SCHEMA,
    hook: "T030",
    caseId: ledger.caseId,
    planVersion: currentPlanVersion,
    ready: closeStatus === "closed-verified",
    closeStatus,
    reconcileCommit: binding === "" ? null : binding,
    problems: [...problems],
    openedOnRecurrence: reopened,
    record: closeRecord,
    note:
      closeStatus === "closed-verified"
        ? "已验证关闭：FR-031 全部关闭条件满足，关闭记录已关联对账留下的 commit SHA（reconcile.json）、对照运行、回归结果与记录时间"
        : `待验证：关闭条件未全部满足（${problems
            .map((entry) => entry.code)
            .join("、")}），案例保持待验证`,
  };
}

export function formatRegressionPlan(plan) {
  const scope = Array.isArray(plan?.scope) ? plan.scope : [];
  const counts = { trigger: 0, "positive-boundary": 0, "negative-boundary": 0, historical: 0 };
  for (const entry of scope) {
    if (entry && Object.hasOwn(counts, entry.kind)) {
      counts[entry.kind] += 1;
    }
  }
  const models = plan?.models ?? {};
  const baseline = models.baseline?.model ?? "";
  const rerun = models.rerun?.model ?? "";
  const gaps = planGaps(plan);
  return [
    `plan ${plan?.caseId ?? "?"} v${plan?.planVersion ?? "?"} [${plan?.status ?? "?"}]`,
    `input=${plan?.input?.baseVersion ?? "?"}->${plan?.input?.candidateVersion ?? "?"}`,
    `scope=t:${counts.trigger},p+:${counts["positive-boundary"]},p-:${counts["negative-boundary"]},h:${counts.historical}`,
    `run=${plan?.run?.runCount ?? "?"}/${plan?.run?.passCondition ?? "?"}`,
    `determination=${plan?.run?.determination?.method ?? "?"}`,
    `models=${baseline || "?"}/${rerun || "?"}`,
    `gaps=${gaps.join(",") || "none"}`,
  ].join(" ");
}

export function formatRegressionLedger(ledger) {
  const versions = Array.isArray(ledger?.versions) ? ledger.versions : [];
  const observations = Array.isArray(ledger?.observations) ? ledger.observations : [];
  const historical = Array.isArray(ledger?.historicalObservations)
    ? ledger.historicalObservations
    : [];
  let status = "?";
  let gaps = [];
  let latestVersion = null;
  if (versions.length > 0) {
    const latest = [...versions].sort((a, b) => b.planVersion - a.planVersion)[0];
    latestVersion = latest.planVersion;
    status = latest.status;
    gaps = planGaps(latest);
  }
  return [
    `regression ${ledger?.caseId ?? "?"}`,
    `run=${ledger?.runId ?? "?"}`,
    `plans=${
      versions
        .map((entry) => entry.planVersion)
        .sort((a, b) => a - b)
        .join(",") || "none"
    }`,
    `latest=${latestVersion ?? "?"}`,
    `status=${status}`,
    `observations=${observations.length}`,
    `historical=${historical.length}`,
    `ready=${gaps.length === 0 ? "yes" : "no"}`,
    `gaps=${gaps.join(",") || "none"}`,
  ].join(" ");
}

export function formatObservation(observation) {
  const prefix =
    observation?.planVersion !== undefined
      ? `obs v${observation.planVersion}/run#${observation.runNo ?? "?"}`
      : `historical`;
  return [
    prefix,
    `id=${observation?.observationId ?? "?"}`,
    `status=${observation?.status ?? "pending-review"}`,
    `result=${singleLine(observation?.result ?? "?", 200) || "?"}`,
  ].join(" ");
}
