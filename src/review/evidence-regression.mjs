// src/review/evidence-regression.mjs — T028/T029/T030（003-retain-case-evidence）回归计划冻结、
// 观察记录、结果解析与关闭核验。
//
// 本模块在案例模型（T023 / evidence-cases.mjs）之上提供 US3 回归证据留存的冻结与
// 记录能力，是 T029（结果解析）、T030（关闭核验）与 T031（verify-case 注册）的
// 共同基座；T028 只冻结与记录，不判定关闭（FR-009/FR-015/FR-016/FR-025/FR-030）：
//
//   - 冻结回归计划（freezeRegressionPlan）：对照输入（文档、片段、基准/候选版本、
//     输入摘要与说明）、运行次数与通过条件、判定方式（自动/语义复核/待复核及其
//     条件清单）、模型及可得版本（基线/复跑，区分已核验/未核验/未知）、触发案例、
//     相邻正反边界与影响范围内的历史案例（含必验标记），以及排除理由（FR-030）；
//   - 计划版本（planIdentity：caseId + planVersion，T005 身份约束）：变化另起计划
//     版本，旧计划标记 superseded 并逐字保留，旧观察按 planVersion 保留（FR-030/
//     FR-004「更正、重判和重新打开案例时保留可追溯的历史」）；
//   - 观察记录（recordObservation / recordHistoricalObservation）：对照回归的每次
//     观察与历史观察分别记录、按内容摘要去重、重复提交不覆盖（FR-016「保留每次
//     结果」，同一输入不重复写事件）；
//   - 只读派生（planGaps / validateRegressionPlan / regressionLedgerStatus）：缺
//     版本、触发、必验案例、运行次数、判定方式、通过条件或模型时标记缺项并保持
//     开放，不代替人工填写（FR-011/FR-030「无法得到可判定预期时，保持待验证」）；
//   - T029 结果解析（parseRegressionResult / summarizeRegressionRuns /
//     classifyRegressionObservation）：解析「回归结果」人工字段与各次运行观察，
//     分别记录无法重跑、未复现与不稳定（FR-016），按模型查看规范适用判定、
//     原文理解与证据、修订建议各自的结果（FR-025），模型与规范同时变化时保留
//     全部观测并要求有控制条件的验证（FR-025/FR-031），未知来源不计入具体模型
//     统计（FR-025）；
//   - T030 关闭核验（checkRegressionClose）：核对 FR-031 全部关闭条件（计划就绪
//     与预期确认、对账留下的 commit SHA（同批次 reconcile.json 的 commit）与运行
//     覆盖 SHA 一致、对照运行与基线、稳定性和通过条件、同时变化的受控验证、
//     复发重开），记录已验证关闭或待验证并生成关闭记录；只读纯计算，不写台账
//     （T031 才注册 verify-case 写入命令入口）。T016 起不再读取例外补核或任何
//     接收记录：关闭只绑定批次目录 reconcile.json 的 commit SHA。
//
// 本模块为只读纯计算模块：不访问文件系统（持久化布局由 T029/T030/verify-case
// 接入时决定），不注册命令（T031 才注册 verify-case）；仅使用 Node.js 标准库与
// 本仓库既有模块（evidence-identity 的身份约束、evidence-cases 的案例记录归一化），
// 不引入新依赖。依赖 T023 仅通过 normalizeCaseRecord（单一方向，无循环 import）。
//
// 契约依据（specs/003-retain-case-evidence/）：
//   - data-model.md「回归计划及运行」：caseId + planVersion；工具冻结输入、版本、
//     适用条文、模型、预期、次数、案例范围与排除理由；保留每次观察及人工回归
//     结果；修改计划新建版本、复跑；基线未复现或未核验条件不能关闭。
//   - spec.md FR-030：回归前留存对照版本、预期判定、运行次数及通过条件、必验案例
//     和排除理由，覆盖触发案例、最接近的正反边界和受影响的历史案例；保留全部运行
//     结果；运行后修改计划须留存原计划、结果和调整理由，并按新版重新验证。
//   - spec.md FR-015/FR-016/FR-025：运行回归前固定必需证据清单和语义判定条件；
//     预先记录运行次数和判定方式并保留每次结果；分别记录历史观察和对照回归；保留
//     基线和复跑实际使用的模型标识及可得版本，来源未核验不计入已确认模型统计。
//   - contracts/review-markdown.md「案例草稿」：唯一人工字段为「回归结果」，预期与
//     冻结计划由材料生成；只有可定位到全部必验运行、与冻结计划及实际接收版本一致
//     且符合关闭条件的结果才可能关闭（关闭核验由 T030 执行）。
//
// 对外主入口：freezeRegressionPlan / buildPlanFromCaseRecord / recordObservation /
// recordHistoricalObservation / reviseRegressionPlan / planGaps /
// validateRegressionPlan / regressionLedgerStatus / getRegressionPlan /
// latestRegressionPlan / parseRegressionResult / classifyRegressionObservation /
// summarizeRegressionRuns / checkRegressionClose。

import {
  normalizeCaseId,
  normalizeRunId,
  normalizePlanVersion,
  planIdentity,
  stableItemId,
} from "./evidence-identity.mjs";
import { normalizeCaseRecord } from "./evidence-cases.mjs";
// 复用 T011 的来源口径（FR-025：未知来源不计入具体模型统计；三个能力维度与
// 规范适用判定/原文理解与证据/修订建议一一对应）。evidence-provenance 不依赖
// 本模块，无循环 import。
import {
  CONTRIBUTION_ASPECTS,
  VERIFICATION_STATUS,
  modelStatistics,
} from "./evidence-provenance.mjs";

/** 回归台账（ledger）结构版本。 */
export const REGRESSION_SCHEMA = "review-evidence-regression/v1";

/** 冻结计划结构版本。 */
export const PLAN_SCHEMA = "review-evidence-regression-plan/v1";

/** 单次观察结构版本。 */
export const OBSERVATION_SCHEMA = "review-evidence-regression-observation/v1";

/** 计划状态：已冻结 / 已被后续版本取代（原记录逐字保留）。 */
export const PLAN_STATUS = Object.freeze({
  frozen: "frozen",
  superseded: "superseded",
});

/** 回归范围条目的类别（FR-030：触发案例、最接近的正反边界、受影响的历史案例）。 */
export const SCOPE_KINDS = Object.freeze({
  /** 触发案例：本次回归要核验的原案例输入。 */
  trigger: "trigger",
  /** 相邻正边界：与触发案例措辞相近但合规的输入，预期通过（FR-009「保留合理写法的通过能力」）。 */
  positiveBoundary: "positive-boundary",
  /** 相邻反边界：相邻但应被识别为违规的输入，预期失败（FR-009「保留真实缺陷的检出能力」）。 */
  negativeBoundary: "negative-boundary",
  /** 影响范围内的历史案例：与本次修订影响范围相关的既有案例输入。 */
  historical: "historical",
});

/** 每条范围内的冻结预期：输入经修订后的审阅/写作判定（无法判定时保持待复核）。 */
export const EXPECTED_OUTCOMES = Object.freeze({
  /** 该输入应通过检查（合规）。 */
  pass: "pass",
  /** 该输入应被识别（违规、缺陷或误报/漏报判定成立）。 */
  fail: "fail",
  /** 预先无法判定，须在回归时依据判定条件复核。 */
  pendingReview: "pending-review",
});

/** 判定方式（FR-016：预先记录判定方式；FR-015：语义结果由维护者依据原文与条件确认）。 */
export const DETERMINATION_METHODS = Object.freeze({
  /** 机械可判定：条件可定位到片段、条文或预期行为，可机械核验。 */
  automatic: "automatic",
  /** 语义复核：由维护者依据原文与判定条件确认，Agent 可提交带证据的建议。 */
  semanticReview: "semantic-review",
  /** 待复核：缺少依据、有争议或无法判定，保持待复核。 */
  pendingReview: "pending-review",
});

/** 模型角色（FR-025：基线和复跑实际使用的模型标识及可得版本）。 */
export const MODEL_ROLES = Object.freeze({
  baseline: "baseline",
  rerun: "rerun",
});

/** 模型来源核验状态（与 evidence-provenance / evidence-cases 口径一致）。 */
export const MODEL_VERIFICATIONS = Object.freeze({
  verified: "verified",
  unverified: "unverified",
  unknown: "unknown",
});

/** 运行通过条件的预置口径（T030 关闭核验沿用该冻结值）。 */
export const RUN_PASS_CONDITIONS = Object.freeze({
  /** 全部记录运行的结果一致且达到预期才视为通过。 */
  allRunsConsistent: "all-runs-consistent",
  /** 任一记录运行达到预期即可视为通过（不稳定时优先保留全部观察）。 */
  anyRunMatch: "any-run-match",
});

/** 观察结果状态词表（T029 细化解析；T028 保留原始观察并可预置状态）。 */
export const OBSERVATION_STATUSES = Object.freeze({
  pass: "pass",
  fail: "fail",
  pendingReview: "pending-review",
  /** 无法重跑：旧模型不可用或运行条件无法复现（T029 记录）。 */
  cannotRerun: "cannot-rerun",
  /** 对照未复现：历史失败在修订后不复现（T029 记录）。 */
  notReproduced: "not-reproduced",
  /** 结果不稳定：多次运行结果不一致，断言保持待验证（T029 记录）。 */
  unstable: "unstable",
});

/** 「回归结果」人工结论词表（T029 解析口径；与 contracts/review-markdown.md
 *  「填写通过、未通过或无法判定，说明实际观察并关联运行证据」一致）。 */
export const REGRESSION_VERDICTS = Object.freeze({
  /** 通过：对照回归实际达到预期。 */
  pass: "pass",
  /** 未通过：对照回归未达到预期（失败或出现新回归）。 */
  fail: "fail",
  /** 无法判定：缺少依据、待验证或结果不可裁定，保持待验证。 */
  cannotDetermine: "cannot-determine",
});

/**
 * 回归观察按能力维度查看的口径（FR-025：规范适用判定、原文理解与证据、修订建议）。
 * 与 evidence-provenance.CONTRIBUTION_ASPECTS 取值一致，避免两处口径分叉。
 */
export const REGRESSION_ASPECTS = CONTRIBUTION_ASPECTS;

// ── T029 解析词表（内部常量，禁止作为公开 API）───────────────────────────────

/** 明确未通过「回归结果」的结论标记（先于「通过」判定，防止「未通过」命中「通过」）。 */
const RESULT_FAIL_MARKERS = ["未通过", "不通过", "未达标", "未达预期", "验收失败", "结果失败"];

/** 明确通过的结论标记。 */
const RESULT_PASS_MARKERS = ["通过", "达标", "达到预期", "符合预期", "复现预期"];

/** 无法判定的结论标记。 */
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

/** 无法重跑标记（FR-016/SC-006：旧模型不可用或运行条件无法复现）。 */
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

/** 未复现标记（历史失败在修订后不复现，对照基线未确认）。 */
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

/** 不稳定标记（多次运行结果不一致）。 */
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

/** 「回归结果」中按能力维度查看的标记（每个标记对应一个方面）。 */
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

/** 有控制条件的验证标记（FR-031：控制其他条件、隔离或单变量验证）。 */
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

/** 计划缺项标记（只读派生；缺项保持开放，不代替人工填写）。 */
export const PLAN_GAPS = Object.freeze({
  /** 对照版本缺失：基准与候选版本都未冻结。 */
  missingInputVersion: "missing-input-version",
  /** 缺少触发案例输入。 */
  missingTrigger: "missing-trigger",
  /** 缺少必验案例（影响范围的必验历史案例或边界均未冻结）。 */
  missingMandatoryCase: "missing-mandatory-case",
  /** 运行次数未冻结（必须为不小于 1 的整数）。 */
  missingRunCount: "missing-run-count",
  /** 判定方式未冻结。 */
  missingDetermination: "missing-determination",
  /** 通过条件未冻结。 */
  missingPassCondition: "missing-pass-condition",
  /** 基线与复跑模型都未记录（来源未核验时不计入已确认模型统计）。 */
  missingModel: "missing-model",
});

/** 案例范围类别的排序权重（展示与输出用，与语义优先级一致）。 */
const SCOPE_KIND_ORDER = Object.freeze({
  [SCOPE_KINDS.trigger]: 0,
  [SCOPE_KINDS.negativeBoundary]: 1,
  [SCOPE_KINDS.positiveBoundary]: 2,
  [SCOPE_KINDS.historical]: 3,
});

/** 结构错误。 */
export class EvidenceRegressionError extends Error {
  constructor(message, options = {}) {
    super(message, { cause: options.cause });
    this.name = "EvidenceRegressionError";
    this.code = options.code ?? "EVIDENCE_REGRESSION";
    this.target = options.target;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 内部基元
// ─────────────────────────────────────────────────────────────────────────────

/** 输出文本单行化（换行合并、首尾去空、限制长度）。 */
function singleLine(value, maxLength = 1200) {
  const text = String(value ?? "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/\s*\n\s*/g, "；")
    .replace(/[；;]{2,}/g, "；")
    .trim();
  return text.length > maxLength ? `${text.slice(0, maxLength)}…` : text;
}

/** 可空单行文本；空白输入归一化为 null。 */
function optionalText(value, maxLength = 1200) {
  const text = singleLine(value, maxLength);
  return text === "" ? null : text;
}

/** 递归按键名排序的确定性序列化，用于内容比较与观察身份。 */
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

/** 取对象的非空字符串属性（用于浅合并时忽略空值）。 */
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

/** 归一化单条范围条目（缺失或不合法类别按 trigger 计，保守不丢输入）。 */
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

/** 归一化范围条目列表：去重、按 类别/标识 确定性排序。 */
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

/** 归一化排除理由：排除条目不在范围列表内，单独记录并保留理由（FR-030）。 */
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

/** 归一化模型记录（角色固定；来源未核验时 verifation 默认 unknown，不计入已确认统计）。 */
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

/** 归一化判定方式（FR-015：条件须可定位到目标片段、适用条文或预期行为）。 */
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

/** 归一化运行次数与通过条件（缺失时由 planGaps 标记，不默认填充）。 */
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

/** 归一化对照输入（固定输入绑定版本与摘要；摘要由调用方按原始字节计算）。 */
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

/** 归一化模型组（基线/复跑两个角色固定）。 */
function normalizeModels(raw) {
  const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  return {
    baseline: normalizeModel(source.baseline, MODEL_ROLES.baseline),
    rerun: normalizeModel(source.rerun, MODEL_ROLES.rerun),
  };
}

/** 从计划数据构建规范计划对象（版本、身份与修订元数据由此函数唯一负责）。 */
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

/** 取台账内指定或最新的计划（不存在时抛结构错误）。 */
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

/** 计划内容比较：忽略版本元数据（版本号、状态、时间、修订依据），只比较冻结内容。 */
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

/** 计划缺项对应的定位描述（供 validateRegressionPlan 与格式化输出）。 */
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

// ─────────────────────────────────────────────────────────────────────────────
// 冻结与台账
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 冻结首个回归计划并建立该案例的回归台账。
 *
 * 缺项不抛错：凡对照输入、运行次数、判定方式、模型、触发、必验边界与排除理由
 * 缺失的都在计划上保留，并由 planGaps/validateRegressionPlan 标记为开放待补；
 * 身份字段（caseId、runId）缺失或非法时抛 EvidenceRegressionError。
 *
 * @param {object} input
 * @param {string} input.caseId 归一化案例身份（T023 案例记录）。
 * @param {string} input.runId 审阅轮次（T005 轮次身份）。
 * @param {object} [input.plan] 计划数据。其字段：
 *   - input        ：{ document, fragment, baseVersion, candidateVersion, inputDigest, note }
 *   - scope        ：[{ entryId, kind, caseRef, inputRef, documentRef, expected, required, note }]
 *   - exclusions   ：[{ excludedId, caseRef, inputRef, reason, recordedAt }]
 *   - run          ：{ runCount, passCondition, determination: { method, conditions, requiredEvidence } }
 *   - models       ：{ baseline: {model, availableVersion, verification}, rerun: {...} }
 *   - expectedBehavior / notes：文本。
 * @param {string} [input.recordedAt] 冻结时间（ISO 字符串或可读时间）。
 * @returns {{ledger: object, plan: object}} 新台账（planVersion = 1）与首个计划。
 */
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

/**
 * 从 T023 案例记录推导回归计划的初始数据（等价种子）。
 *
 * 依赖 T023（evidence-cases.normalizeCaseRecord）：把案例记录的预期行为、修订
 * 版本、被审文档与来源提示复制为计划种子；范围、运行次数、判定方式与复跑模型
 * 无法从案例记录独立推导，保持开放并由 planGaps 标记缺项（FR-030 冻结前补全）。
 *
 * @param {object} rawCaseRecord T023 案例记录或等价案例夹具。
 * @param {object} [overrides] 可选的计划字段覆盖（与 plan 同形，浅合并）。
 * @returns {{caseId: string, runId: string, plan: object, recordedAt: string|null}}
 */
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

/**
 * 计划变化时另起新计划版本，旧计划与原观察逐字保留（FR-030/FR-004）。
 *
 * changes 只替换或合并指定维度：
 *   - input / run / models 为对象时对既有对象做浅合并（缺失键沿用原值）；
 *   - scope / exclusions 为数组时整体替换（重新冻结案例范围与排除理由）；
 *   - expectedBehavior / notes / run.passCondition 等提供的非空值覆盖。
 * 若变更后的冻结内容与最新版本完全相同，则不新建版本（幂等，避免无意义递增）。
 *
 * @param {object} ledger 回归台账。
 * @param {object} [changes] 计划内容变更（见上）。
 * @param {string} [reason] 调整理由（必填建议；实现不强制，缺省记 null）。
 * @param {string} [recordedAt] 变更时间。
 * @returns {{ledger: object, planVersion: number, created: boolean}}
 */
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

// ─────────────────────────────────────────────────────────────────────────────
// 观察记录
// ─────────────────────────────────────────────────────────────────────────────

/** 观察的身份：按内容摘要派生（同一轮、同一结果、同一说明视为同一观察，幂等）。 */
function observationId(seed) {
  return stableItemId(canonicalJson(seed), { index: 0, prefixLength: 16 });
}

/**
 * 记录一次对照回归观察（FR-016「保留每次结果」）。
 *
 * 观察绑定到指定计划版本；同一计划、同一运行序号、同一观察内容重复提交时幂等
 * 返回（不复制事件）。多次运行同一次输入且结果不一致时逐次保留，供 T029 判定
 * 不稳定并保持待验证。
 *
 * @param {object} ledger 回归台账。
 * @param {object} input
 * @param {number} input.planVersion 绑定的计划版本。
 * @param {number} input.runNo 运行序号（不小于 1 的整数）。
 * @param {string} [input.recordedAt] 记录时间。
 * @param {string} [input.result] 实际观察（运行输出、判定或现象）。
 * @param {string} [input.notes] 运行条件、环境或补充说明。
 * @param {string} [input.evidence] 运行证据定位（可追溯的产物引用）。
 * @param {string} [input.status] 可选预置状态（OBSERVATION_STATUSES；缺省待解析）。
 * @param {string} [input.aspect] 可选能力维度（REGRESSION_ASPECTS：judgment /
 *   evidence / suggestion），T029 按模型分维度查看的依据（FR-025）。
 * @param {string} [input.modelRef] 可选模型归属（计划角色的 baseline / rerun，
 *   或与计划 models 一致的模型标识），T029 按模型归组时使用。
 * @param {string} [input.inputRef] 可选输入归属（范围内条目或输入的引用），
 *   T029 据此判定同一输入多次运行是否结果不稳定（FR-016/SC-006）。
 * @returns {object} 新的台账（观察已追加或幂等跳过）。
 */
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

/**
 * 记录历史观察（FR-016「分别记录历史观察和对照回归」）。
 *
 * 历史观察来自原报告或历史产物（可证明曾发生过的失败/行为），不是本次复跑的
 * 结果；与对照回归观察分开保存，供对照与 T029 分类使用。按内容摘要幂等。
 *
 * @param {object} ledger 回归台账。
 * @param {object} input
 * @param {string} [input.ref] 历史来源定位（原报告/留痕/提交）。
 * @param {string} [input.recordedAt] 历史时点。
 * @param {string} [input.result] 历史观察内容。
 * @param {string} [input.notes] 补充说明。
 * @param {string} [input.status] 可选预置状态（OBSERVATION_STATUSES）。
 * @returns {object} 新的台账（历史观察已追加或幂等跳过）。
 */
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

// ─────────────────────────────────────────────────────────────────────────────
// 只读派生：缺项、校验与状态
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 计算计划缺项清单（只读派生，不抛错）。
 *
 * 对照版本、触发案例、必验案例、运行次数、判定方式、通过条件或模型任一项缺失
 * 即列入缺项；缺项保持计划开放（FR-011），不代替人工填写。
 *
 * @param {object} plan 冻结计划。
 * @returns {Array<string>} PLAN_GAPS 取值排序后的数组。
 */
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

/**
 * 校验冻结计划：返回是否就绪、缺项清单与可定位的问题描述。
 * @param {object} plan 冻结计划。
 * @returns {{valid: boolean, gaps: Array<string>, problems: Array<object>}}
 */
export function validateRegressionPlan(plan) {
  const gaps = planGaps(plan);
  return {
    valid: gaps.length === 0,
    gaps,
    problems: gaps.map((gap) => gapDetail(gap)),
  };
}

/**
 * 只读查看台账的当前回归状态（T028 口径：不判定关闭，关闭由 T030 接入）。
 *
 * @param {object} ledger 回归台账。
 * @param {object} [options]
 * @param {number} [options.planVersion] 指定计划版本（缺省取最新）。
 * @returns {object} 状态摘要。
 */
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

/** 取台账内指定计划版本（不存在抛 EvidenceRegressionError）。 */
export function getRegressionPlan(ledger, planVersion) {
  return resolvePlan(ledger, planVersion);
}

/** 取台账内最新计划版本（无计划抛 EvidenceRegressionError）。 */
export function latestRegressionPlan(ledger) {
  return resolvePlan(ledger, undefined);
}

// ─────────────────────────────────────────────────────────────────────────────
// T029：结果解析与按模型查看
// ─────────────────────────────────────────────────────────────────────────────
//
// T028 只保留每次观察的结构与预置状态。T029 在此解析「回归结果」人工字段及对应
// 运行证据（recordObservation 记录的运行、evidence 引用与可选 aspect / modelRef
// 归属），实现 spec.md FR-016/FR-025/FR-031 与 SC-006：
//   - 分别记录无法重跑（旧模型或运行条件不可复现）、未复现（历史失败修订后不复
//     现，对照基线未确认）与不稳定（同输入多次运行结果不一致），保持待验证；
//   - 按模型查看规范适用判定（judgment）、原文理解与证据（evidence）、修订建议
//     （suggestion）各自的结果（FR-025）；
//   - 模型与规范同时变化时保留全部观测并要求有控制条件的验证（FR-025/FR-031）；
//   - 未知来源不计入具体模型统计，沿用 evidence-provenance.modelStatistics 口径
//     （FR-025）。
// 纯计算只读派生：不写台账，不判定关闭（关闭核验留给 T030）。

const RESULT_EVIDENCE_LABEL_RE =
  /(?:运行证据|运行记录|复跑记录|重跑记录|留痕|观测记录|产物)\s*(?:[：:]|为|见)\s*(.+)/;

/** 是否仍是「回归结果」的斜杠星占位（含空白与装饰变体）。 */
function isResultPlaceholder(text) {
  const compact = String(text ?? "").replace(/\s+/g, "");
  return (
    compact.length > 0 &&
    /^\/\*.+\*\/$/.test(compact) &&
    compact.includes("填写通过、未通过或无法判定")
  );
}

/** 从文本提取模型或角色引用（启发式，仅用于按模型查看的提示线索）。 */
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

/** 识别「回归结果」结论；无法识别时返回 cannot-determine（按无法判定处理）。 */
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

/** 从文本识别特殊归类（无法重跑 / 未复现 / 不稳定）；未命中返回 null。 */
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

/**
 * 解析「回归结果」人工字段（T029 入口）。
 *
 * 「回归结果」是案例草稿的唯一人工字段（contracts/review-markdown.md），人工
 * 填写结论、实际观察并关联运行证据。本函数对该字段做确定性解析：
 *   - 结论（verdict）：通过 / 未通过 / 无法判定；
 *   - 特殊归类（classification）：无法重跑 / 未复现 / 不稳定（FR-016），由文本
 *     标记词识别，供 T030 关闭核验消费；
 *   - 按能力维度的发现（findings）：带方面的文本行（judgment / evidence /
 *     suggestion，FR-025）与可选模型引用；
 *   - 运行证据引用（evidenceRefs）：带标签的证据定位。
 * 占位、空白和缺失输入都视为未填写（filled=false），不抛错；已填写但结论无法
 * 识别时 verdict=cannot-determine 并给出可定位问题，保持待验证（FR-011）。
 *
 * @param {string|object} input 「回归结果」正文（string）或 { filled, value }。
 * @returns {object} 结构化解析结果（含 filled / verdict / classification /
 *   findings / evidenceRefs / problems / raw）。
 */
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

/**
 * 归类单次运行观察（T029）。显式状态优先；否则按文本标记识别无法重跑、未复现
 * 与不稳定；其余保持待复核（pending-review），不改写 T028 预置状态。
 *
 * @param {object} observation 运行观察记录。
 * @returns {string} OBSERVATION_STATUSES 中的一个状态值。
 */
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

/** 观察的输出基调（通过/未通过），用于组内稳定性判定；无法判定返回 null。 */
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

/**
 * 检测同输入多次运行的结果不稳定（FR-016/SC-006）。
 *
 * 仅当观察带可区分的输入归属（inputRef，T029 扩展字段）且同一输入出现至少两次
 * 运行、输出基调（通过/未通过）不一致时判定不稳定；不带 inputRef 的观察不参与
 * 组内判定，避免把不同范围的正常差异误判为不稳定。返回命中的 observationId。
 */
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

/** 观察的方面归属（judgment / evidence / suggestion），非法或缺失返回 null。 */
function observationAspect(observation) {
  const value = observation?.aspect;
  return typeof value === "string" && CONTRIBUTION_ASPECTS[value] ? value : null;
}

/** 观察的模型引用（模型标识或角色名），规范化后返回或 null。 */
function observationModelRef(observation) {
  const value = String(observation?.modelRef ?? "").trim();
  return value === "" ? null : value;
}

/**
 * 把观察归组到计划内的基线/复跑角色。支持按角色名（baseline / rerun）或按与
 * 计划一致的模型标识归属；无法匹配的返回 null（不计入任何模型组）。
 */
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

/** 按模型查看：把观察按角色与方面（判定/证据/建议）归组（FR-025）。 */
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

  // 计划外的模型引用（观察与「回归结果」中出现、但不在基线/复跑冻结模型内）单独列出。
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

/** 按路径取对象的嵌套值（缺失返回 undefined）。 */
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

/**
 * 判定模型与规范是否同时变化，并给出控制条件验证的要求（FR-025/FR-031）。
 *
 * 模型变化优先采用显式传入的 modelChanged；未提供时按计划基线/复跑模型标识不同
 * 推导。规范变化优先采用显式 normsChanged；未提供时按计划修订依据或与前一版本
 * 的规范相关字段（预期行为、判定条件、对照版本）差异推导（T028 的修订保留前一
 * 版本，逐字保留的原因可回查）。控制条件验证沿用显式 controlledValidation，未
 * 提供时按「回归结果」文本中的控制标记识别。
 *
 * 模型与规范同时变化时保留全部观测（FR-025），在缺少控制条件验证时标记
 * validationRequired=true，供 T030 关闭核验消费（FR-031：须有控制其他条件的验证
 * 支持该项修订的关闭）。
 */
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

/**
 * 汇总指定计划的运行观察与「回归结果」（T029 主入口）。
 *
 * 解析「回归结果」与各次运行观察，分别记录无法重跑、未复现和不稳定；按模型与
 * 能力维度查看结果；模型与规范同时变化时保留观测并要求控制条件验证；未知来源
 * 不计入具体模型统计（FR-016/FR-025/FR-031）。只读派生，不写台账。
 *
 * @param {object} ledger 回归台账。
 * @param {object} [options]
 * @param {number} [options.planVersion] 指定计划版本（缺省取最新）。
 * @param {string|object} [options.regressionResult] 「回归结果」正文或 { value }
 *   对象（通常来自解析后的案例草稿，T031 verify-case 接入时传入）。
 * @param {boolean} [options.modelChanged] 显式声明模型是否变化（缺省按计划推导）。
 * @param {boolean} [options.normsChanged] 显式声明规范是否变化（缺省按计划推导）。
 * @param {boolean} [options.controlledValidation] 是否有控制其他条件的验证
 *   （缺省按「回归结果」文本识别）。
 * @returns {object} 汇总结构：counters、classifications、perModel、
 *   modelStatistics、instability、combinedChange 与 overall。
 */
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

// ─────────────────────────────────────────────────────────────────────────────
// T030：关闭条件核验（FR-031 / FR-016 / US3 场景 4、7、8）
// ─────────────────────────────────────────────────────────────────────────────
//
// T028 只冻结与记录、T029 解析结果与按模型查看，二者都不判定关闭；T030 在此
// 核对 FR-031 的全部关闭条件并记录已验证关闭或待验证：
//   - 计划就绪与期望确认（条件 1）：planGaps 为空（对照版本、触发、必验、运行
//     次数、判定方式、通过条件、模型齐备）；缺项保持待验证（missing-baseline）；
//   - 对账留下的 commit SHA（条件 2）：关闭只绑定案例所在批次目录 reconcile.json
//     的 commit（T016）。经 reconcileCommit / batchReconcileCommit 传入该 SHA 时，
//     运行覆盖的 SHA（receivedVersion，缺省为计划候选版本 candidateVersion）必须
//     等于它；不一致时保持待验证（version-mismatch），关闭记录关联的 SHA 必须
//     等于该 commit。缺失对账留下的 commit（对账未完成）时同样不得关闭，给出
//     可定位的缺项问题（missing-reconcile）。不再读取例外补核或 acceptance/ 接收
//     记录（FR-028 的 exception-pending 判定已随 T009/T016 从命令面删除）；
//   - 对照运行与基线（条件 3/4）：至少有一次对照运行，仅历史观察或单填通过保持
//     待验证（missing-run）；记录运行数须达到冻结运行次数（mandatory-not-run）；
//     无法重跑/未复现时基线未确认（missing-baseline）；
//   - 稳定性与通过条件（条件 3/4）：多次运行不一致或结果不稳定时断言保持待验证
//     （unstable）；对照回归须达到已确认的通过条件（not-passed）；
//   - 变更归因（条件 5）：规范或技能与模型等判定条件同时变化时，须有控制其他
//     条件的验证支持关闭（co-change-uncontrolled，FR-025/FR-031）；
//   - 复发重开（US3 场景 4/FR-004）：基于旧计划的复发修订在新版未重跑前保持
//     重开状态，旧裁定、变更与运行记录逐字保留（reopened-on-recurrence）；
// 全部条件满足才生成已验证关闭记录（条件 6：关联对账留下的 commit SHA、对照
// 运行、回归结果与记录时间），否则保持待验证并给出可定位问题。历史 C2 未实际
// 复跑时只有历史观察、没有对照运行，保持待验证（quickstart.md 第 5 节）。

/** 关闭记录结构版本。 */
export const CLOSE_RECORD_SCHEMA = "review-evidence-regression-close/v1";

/** 识别「复发重开」修订原因的标记（US3 场景 4/FR-004）。 */
const REOPEN_MARKERS = /(复发|重开|重新打开|同类错误)/;

/** 从观察记录取最近一次记录时间（无观察返回 null）。 */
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

/** 解析可选的「回归结果」输入（T031 verify-case 接入时可传入；非法输入返回 null）。 */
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

/**
 * 核验关闭条件（T030 主入口）。
 *
 * 只读纯计算：不写台账、不访问文件系统。按 FR-031 核对计划就绪、对账留下的
 * commit SHA（同批次 reconcile.json 的 commit）与运行覆盖 SHA 的一致、对照基线、
 * 必验运行、结果稳定性、通过条件与同时变化的受控验证，并识别复发重开。全部
 * 条件满足时返回 closeStatus=closed-verified 及工具生成的关闭记录（record），
 * 否则返回 pending-verification 及可定位问题清单。
 *
 * T016 起关闭只绑定批次目录 reconcile.json 的 commit SHA：经 reconcileCommit /
 * batchReconcileCommit 传入该 SHA 时，运行覆盖的 SHA（receivedVersion，缺省为
 * 计划候选版本 candidateVersion）必须等于该值，不一致时保持待验证并标记
 * version-mismatch；缺失对账留下的 commit（对账未完成）时保持待验证并标记
 * missing-reconcile。不再读取例外补核或任何接收记录（exception-pending 已删除）。
 *
 * @param {object} ledger 回归台账。
 * @param {object} [options]
 * @param {number} [options.planVersion] 指定计划版本（缺省取最新）。
 * @param {string} [options.reconcileCommit] 同批次 reconcile.json 的 commit SHA
 *   （T016 起的对账留下的提交；T031 verify-case 从批次目录读取后传入）。
 * @param {string} [options.batchReconcileCommit] reconcileCommit 的别名（兼容
 *   调用方命名），任一提供即生效。
 * @param {string} [options.receivedVersion] 运行覆盖的 SHA（FR-031 条件 2；缺省
 *   按计划候选版本 candidateVersion 核对，legacy 兼容路径保留 receivedVersion
 *   与 candidateVersion 的一致性校验）。
 * @param {string|object} [options.regressionResult] 人工「回归结果」正文或
 *   { value, filled }（T031 verify-case 接入时传入；缺省按运行观察派生）。
 * @param {boolean} [options.modelChanged] 显式声明模型是否变化（缺省按计划推导）。
 * @param {boolean} [options.normsChanged] 显式声明规范是否变化（缺省按计划推导）。
 * @param {boolean} [options.controlledValidation] 是否有控制其他条件的验证。
 * @param {string} [options.recordedAt] 关闭记录时间（缺省取最近运行观察时间，
 *   再取当前时间）。
 * @returns {object} 关闭核验结构（hook=T030）与关闭记录。
 */
export function checkRegressionClose(
  ledger,
  {
    planVersion,
    receivedVersion,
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

  const normalizedReceived = typeof receivedVersion === "string" ? receivedVersion.trim() : "";
  // T016：对账留下的 commit SHA 只来自案例所在批次目录的 reconcile.json（commit
  // 字段）。reconcileCommit / batchReconcileCommit 为可选参数；T031 verify-case
  // 从批次目录读取后传入。
  const binding =
    [
      typeof reconcileCommit === "string" ? reconcileCommit.trim() : "",
      typeof batchReconcileCommit === "string" ? batchReconcileCommit.trim() : "",
    ].find((value) => value !== "") ?? "";
  const candidateVersion = String(plan?.input?.candidateVersion ?? "").trim();
  const covered = normalizedReceived !== "" ? normalizedReceived : candidateVersion;

  // ── 条件 1/3：计划就绪与基线（缺项保持待验证）────────────────────────────
  const gaps = planGaps(plan);
  if (gaps.length > 0) {
    addProblem(
      "missing-baseline",
      `对照基线/预期未确认：计划缺项 ${gaps.join("、")}，案例保持待验证（FR-031 条件 1/3）`
    );
  }

  // ── 条件 2：对账留下的 commit SHA 与运行覆盖 SHA 的一致性（FR-031 条件 2；
  //    T016 起只绑定同批次 reconcile.json 的 commit）────────────────────────
  if (binding !== "") {
    if (covered === "") {
      addProblem(
        "version-mismatch",
        `无法核验覆盖 SHA 等于对账留下的 ${binding}：未提供 receivedVersion 且计划未冻结候选版本（candidateVersion）`
      );
    } else if (covered !== binding) {
      addProblem(
        "version-mismatch",
        `运行覆盖的 SHA（${covered}）与同批次 reconcile.json 的 commit（${binding}）不一致：验证结果未覆盖对账留下的提交，须补验该 SHA（FR-031 条件 2）`
      );
    }
  } else if (normalizedReceived === "") {
    // 对账未完成：既没有 reconcile.json 的 commit SHA，也没有 receivedVersion。
    addProblem(
      "missing-reconcile",
      "对账未完成：缺少对账留下的 commit SHA（批次 reconcile.json 缺失、不可解析或未记录 commit），无法核验运行覆盖的 SHA 是否等于对账留下的提交，案例保持待验证"
    );
  } else if (candidateVersion !== "" && normalizedReceived !== candidateVersion) {
    addProblem(
      "version-mismatch",
      `验证版本 ${candidateVersion} 未覆盖实际接收版本 ${normalizedReceived}：验证结果未覆盖实际接收版本时须补验该版本（FR-031 条件 2）`
    );
  }

  // ── 条件 3/4：对照运行、必验覆盖、稳定性与通过条件（FR-016/FR-030）──────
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

  // 复发重开（US3 场景 4/FR-004）：基于旧计划的复发修订。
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
    if (requiredRuns !== null && recordedRuns < requiredRuns) {
      addProblem(
        "mandatory-not-run",
        `必验案例未全部运行：冻结 ${requiredRuns} 次运行，仅记录 ${recordedRuns} 次（FR-030：必验项未运行该轮未完成）`
      );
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

  // ── 条件 5：规范与模型同时变化的受控验证（FR-025/FR-031 条件 4）──────────
  const combinedChange = deriveChangeConditions(plan, ledger, {
    modelChanged,
    normsChanged,
    controlledValidation,
    resultText: parsedResult?.raw ?? "",
  });
  if (combinedChange.bothChanged && combinedChange.validationRequired) {
    addProblem("co-change-uncontrolled", combinedChange.note);
  }

  // ── 人工「回归结果」（T031 传入时核对；缺省按运行观察派生状态）────────────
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

  // ── 条件 6：工具生成的关闭记录（关联实际接收版本、对照运行、回归结果与时间）─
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
    // T016：关闭记录关联的 SHA 必须等于同批次 reconcile.json 的 commit SHA。
    acceptedVersion:
      binding !== "" ? binding : normalizedReceived === "" ? null : normalizedReceived,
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
    receivedVersion: normalizedReceived === "" ? null : normalizedReceived,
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

// ─────────────────────────────────────────────────────────────────────────────
// 结果格式化（供命令入口与调试输出）
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 把冻结计划格式化为可定位单行摘要（供命令输出，不写文件）。
 * @param {object} plan 冻结计划。
 * @returns {string} 单行摘要。
 */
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

/**
 * 把回归台账格式化为单行摘要（供命令输出，不写文件）。
 * @param {object} ledger 回归台账。
 * @returns {string} 单行摘要。
 */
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

/**
 * 把单次观察格式化为单行摘要（供命令输出，不写文件）。
 * @param {object} observation 观察记录。
 * @returns {string} 单行摘要。
 */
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
