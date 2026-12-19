// src/review/evidence-cases.mjs — T023（003-retain-case-evidence）案例提取、关联与查找。
//
// 本模块在留痕（reconcile.json）或等价案例夹具之上建立可复核的案例模型：
//   - 案例记录（case record）为确定性结构，关联原问题、历史规范、修订版本、
//     影响范围与预期行为；缺项用 CASE_GAPS 标记并无损保留，不凭空断言；
//   - 查找（findCases）支持按案例身份、轮次、条目标识、条目引用与影响文档
//     找回案例，供归因（T024）与对账（T025）复用同一注册表。
//
// 契约依据（specs/003-retain-case-evidence/）：
//   - data-model.md「案例」：caseId 可关联多个问题项、留痕及受控变更；工具或
//     Agent 生成来源、归因、修订关联、预期、边界及历史范围；人只填回归结果；
//     初始待验证，待裁定或无法核实继续开放，区分已验证关闭与无需持久修订。
//   - contracts/review-markdown.md「自动产物及案例字段」：条目对照以
//     original.md 与 work.md 为准；无法证实的资料标记待核对。
//   - spec.md FR-030/SC-012：回归所需的原文、判定、修订版本和模型来源从同批次
//     original.md、work.md、reconcile.json、audit-input.md 与提交历史回查；
//     无法从已有资料推导验收条件时保持开放。
//   - evidence-identity.mjs：案例身份与轮次沿用 normalizeCaseId / normalizeRunId
//     的身份约束，稳定 ID 不由显示编号推导。
//
// 本模块为只读派生模型：不修改 reconcile 产物。案例只从批次目录的
// work.md 与 reconcile.json 读取并派生；固定产物直接以批次目录为根读取，
// 所有读取目标位于批次目录之内，不读取 context.json、original.md 或
// acceptance/。仅使用 Node.js 标准库与本仓库既有模块。
//
// 无新增依赖说明：与 evidence-reconcile 保持单向解耦（本模块不 import reconcile），
// 避免在 reconcile 中接入本模块时形成循环依赖；留痕字段名按 reconcile.json 的
// 实际结构读取。批次固定文件名与读取边界由本模块自带常量与 normalizeBatchDir
// 直接约束。

import path from "node:path";
import fs from "node:fs/promises";
import { normalizeCaseId, normalizeRunId } from "./evidence-identity.mjs";
import {
  fieldValue,
  isUnfilledPlaceholder,
  isValidReviewValue,
  scanReviewMarkdown,
} from "./evidence-markdown.mjs";
import {
  UNKNOWN_MODEL_LABEL,
  formatModelSourceLabel,
  normalizeModelSourceLabel,
} from "./evidence-provenance.mjs";

/** 案例记录结构版本。 */
export const CASE_SCHEMA = "review-evidence-cases/v1";

/** 留痕统一文件名（与 reconcile 的 RECONCILE_RECORD_NAME 一致，避免循环 import）。 */
export const RECONCILE_RECORD_NAME = "reconcile.json";

/** 案例状态（FR-011 / data-model.md「案例」）。 */
export const CASE_STATUS = Object.freeze({
  /** 初始待验证：案例已登记，回归尚未运行。 */
  initialPending: "initial-pending",
  /** 待裁定或无法核实：冲突待裁定、证据缺口未补齐，保持开放。 */
  open: "open",
  /** 待验证：已登记回归计划但关闭条件未全部满足。 */
  pendingVerification: "pending-verification",
  /** 已验证关闭：关闭条件按 FR-031 全部满足。 */
  closedVerified: "closed-verified",
  /** 无需持久修订：仅涉及当次任务的事实更新，无规范/路由/技能修改（FR-029/FR-011）。 */
  noPersistentRevision: "no-persistent-revision",
  /** 已重新打开：复发后补充新证据并保留旧证据（FR-004/FR-031）。 */
  reopened: "reopened",
});

/** 案例记录的来源种类。 */
export const CASE_SOURCE_KINDS = Object.freeze({
  trace: "trace",
  fixture: "fixture",
});

/**
 * 案例缺项标记：无法从已有材料证实的关键资料。缺项只标记状态、保留原始字段，
 * 不代替人工填写，案例保持开放（数据模型「案例」列）。
 */
export const CASE_GAPS = Object.freeze({
  /** 当时适用的历史规范（L1/L2/L3 及引用条文）无法获取。 */
  missingNorms: "missing-norms",
  /** 修订版本（基准/候选）未知或未关联。 */
  missingRevision: "missing-revision",
  /** 影响范围（被审文档与受影响条文）无法确定。 */
  missingScope: "missing-scope",
  /** 预期行为无法从已有材料推导，须在回归前冻结（FR-009）。 */
  missingExpected: "missing-expected",
  /** 模型来源缺失或未核验（来源未核验不计入已确认模型统计）。 */
  missingModel: "missing-model",
});

/** 模型来源核验状态的中文展示标签。 */
const MODEL_VERIFICATION_LABELS = {
  verified: "已核验",
  unverified: "未核验",
  unknown: "未知",
};

/** 规范/技能/模板类路径（影响范围中的规则文档判定口径，与 reconcile 一致）。 */
const RULE_PATH_RE =
  /^(docs\/rules\/|\.agents\/skills\/|templates\/|docs\/文章类型路由\.md|docs\/规范候选条文审查要点\.md)/i;

/** 案例记录的结构错误。 */
export class EvidenceCasesError extends Error {
  constructor(message, options = {}) {
    super(message, { cause: options.cause });
    this.name = "EvidenceCasesError";
    this.code = options.code ?? "EVIDENCE_CASES";
    this.target = options.target;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 通用基元
// ─────────────────────────────────────────────────────────────────────────────

/** 文档引用归一化（仅用于匹配与展示）。 */
function normalizeDocumentRef(value) {
  return String(value ?? "")
    .trim()
    .replace(/^\.\//, "")
    .replace(/\\/g, "/")
    .replace(/\/+$/, "");
}

/** 判断两个文档引用是否指向同一文档（支持全路径或同 basename）。 */
function sameDocument(a, b) {
  const left = normalizeDocumentRef(a).toLowerCase();
  const right = normalizeDocumentRef(b).toLowerCase();
  if (left === "" || right === "") {
    return false;
  }
  if (left === right) {
    return true;
  }
  const leftBase = left.split("/").pop();
  const rightBase = right.split("/").pop();
  return leftBase !== "" && leftBase === rightBase;
}

/** 把任意输入规整为单行安全文本（换行合并、首尾去空、限制长度）。 */
function singleLine(value, maxLength = 2000) {
  const text = String(value ?? "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/\s*\n\s*/g, "；")
    .replace(/[；;]{2,}/g, "；")
    .trim();
  return text.length > maxLength ? `${text.slice(0, maxLength)}…` : text;
}

/** 从对象中按候选键名取值（兼容大小写混用）。 */
function pick(obj, keys) {
  if (obj === null || typeof obj !== "object") {
    return undefined;
  }
  for (const key of keys) {
    if (obj[key] !== undefined && obj[key] !== null) {
      return obj[key];
    }
  }
  return undefined;
}

/** 计算案例缺项清单（只读派生）。 */
function computeGaps(record) {
  const gaps = [];
  if (!record.historicalNorms?.available) {
    gaps.push(CASE_GAPS.missingNorms);
  }
  const revision = record.revision ?? {};
  if (!revision.baseVersion && !revision.candidateVersion) {
    gaps.push(CASE_GAPS.missingRevision);
  }
  const scope = record.impactScope ?? {};
  if (!scope.document && !Array.isArray(scope.changedDocs)) {
    gaps.push(CASE_GAPS.missingScope);
  } else if (!scope.document && (scope.changedDocs ?? []).length === 0) {
    gaps.push(CASE_GAPS.missingScope);
  }
  if (!record.expectedBehavior?.available) {
    gaps.push(CASE_GAPS.missingExpected);
  }
  const model = record.modelSource ?? {};
  if (!model.text && model.verification === MODEL_VERIFICATION_LABELS.unknown) {
    gaps.push(CASE_GAPS.missingModel);
  }
  return [...new Set(gaps)].sort();
}

// ─────────────────────────────────────────────────────────────────────────────
// 预期行为推导
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 从已有材料推导回归预期（FR-009/SC-012）。
 *
 * 只有当材料给出可判定的验收预期时才标记 available：
 *   - 提供「修订建议」文本 → 以建议落实为回归预期（修复后审阅对同类输入不再
 *     误报/漏报是该判定案例的常见预期，但回归是否通过仍由冻结计划判定）；
 *   - 未提供 → 无法从已有材料推导验收条件，标记缺失证据并保持开放。
 * 精简后的 reconcile.json 不保留条目的「修订建议」，因此从对账证据提取时
 * 改从同批次工作稿读取该字段；工作稿也缺失时该字段为缺失证据。
 * 等价案例夹具可显式提供 expectedBehavior 或 revisionSuggestion。
 *
 * @param {object} input
 * @param {string} [input.revisionSuggestion] 候选工作稿「修订建议」字段文本。
 * @param {string} [input.dispositionReason] 条目处置说明（用于上下文，可选）。
 * @returns {{available: boolean, text: string}}
 */
export function deriveExpectedBehavior({ revisionSuggestion, dispositionReason } = {}) {
  const suggestion = String(revisionSuggestion ?? "").trim();
  if (suggestion !== "") {
    return {
      available: true,
      text: `回归预期：修订建议的落实效果须经对照验证——「${singleLine(suggestion)}」。通过条件、运行次数与必验案例在回归前冻结（FR-009），接收版本与实际验证版本须一致（FR-031）。`,
    };
  }
  const disposition = String(dispositionReason ?? "").trim();
  return {
    available: false,
    text: `缺失证据：无法从已有材料推导验收条件（${disposition || "缺少已确认判定"}）。案例保持开放，待回归前依据适用条文与文档变更冻结预期（FR-009/SC-012）。`,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 从留痕提取案例记录（主路径）
// ─────────────────────────────────────────────────────────────────────────────

/** 由轮次与条目标识生成确定性案例标识：CASE-<runToken>-<itemIdToken>。 */
function derivedCaseId(runId, itemId) {
  const runToken = String(runId ?? "run").replace(/[^A-Za-z0-9._-]+/g, "-") || "run";
  const itemToken = String(itemId ?? "")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return `CASE-${runToken}-${itemToken || "item"}`;
}

/** 新批次不再登记 candidateCases 时，从工作稿已确认条目还原案例候选。 */
function deriveCandidatesFromWorkItems(runId, items) {
  const confirmed = new Set(["确认缺陷", "确认误报", "确认漏报"]);
  return (Array.isArray(items) ? items : [])
    .filter((item) => confirmed.has(item?.review?.value))
    .map((item) => ({
      caseId: derivedCaseId(runId, item.itemId || item.ref),
      itemId: item.itemId || null,
      ref: item.ref || "",
      verdict: item.review.value,
      created: false,
    }));
}

/** 从工作稿条目还原留痕提取所需的条目视图。 */
function itemsFromWorkText(workText) {
  if (typeof workText !== "string" || workText.trim() === "") {
    return [];
  }
  let scanned;
  try {
    scanned = scanReviewMarkdown(workText);
  } catch {
    return [];
  }
  return scanned.items.map((item) => {
    const reviewValue = fieldValue(item, "人工复核").trim();
    const noteRaw = fieldValue(item, "人工说明").trim();
    const reviewFilled = !isUnfilledPlaceholder(reviewValue);
    return {
      itemId: fieldValue(item, "审阅条目标识").trim(),
      ref: item.ref,
      number: item.number ?? null,
      document: fieldValue(item, "位置"),
      revisionSuggestion: fieldValue(item, "修订建议"),
      review: {
        filled: reviewFilled,
        value: reviewFilled ? reviewValue : "",
        valid: reviewFilled && isValidReviewValue(reviewValue),
      },
      note: {
        value: isUnfilledPlaceholder(noteRaw) ? "" : noteRaw,
        signals: [],
      },
      disposition: {
        status: reviewFilled ? reviewValue : null,
        reason: reviewFilled ? reviewValue : "",
      },
      bodyFix: {
        status: "unverified",
        evidence: "条目内容以工作稿为准",
      },
    };
  });
}

/** 从留痕条目的处置结果构建「原问题」视图。 */
function originalIssueFromItem(item) {
  if (!item || typeof item !== "object") {
    return {
      verdict: null,
      dispositionStatus: null,
      dispositionReason: "留痕事件缺少对应条目记录",
      review: { filled: false, value: "", valid: false, missing: true },
      note: { value: "", signals: [] },
      bodyFix: { status: "unverified", evidence: "留痕中无正文修复状态" },
    };
  }
  const disposition = item.disposition ?? {};
  const review = item.review ?? {};
  const note = item.note ?? {};
  const bodyFix = item.bodyFix ?? {};
  return {
    verdict: disposition.status ?? null,
    dispositionStatus: disposition.status ?? null,
    dispositionReason: singleLine(disposition.reason ?? ""),
    review: {
      filled: review.filled === true,
      value: singleLine(review.value ?? ""),
      valid: review.valid === true,
      missing: item.review === undefined || item.review === null,
    },
    note: {
      value: singleLine(note.value ?? ""),
      signals: Array.isArray(note.signals) ? note.signals : [],
    },
    bodyFix: {
      status: bodyFix.status ?? "unverified",
      evidence: singleLine(bodyFix.evidence ?? ""),
    },
  };
}

/** 从留痕事件的文档变更材料构建「修订版本」与「影响范围」视图。 */
function materialFromEvent(event) {
  const changes = documentChangesFromEvent(event);
  const differences = Array.isArray(changes.differences) ? changes.differences : [];
  const changedDocs = [];
  const ruleDocs = [];
  for (const difference of differences) {
    if (!difference || typeof difference !== "object") {
      continue;
    }
    const doc = normalizeDocumentRef(difference.document);
    if (doc === "") {
      continue;
    }
    if (!changedDocs.some((existing) => sameDocument(existing, doc))) {
      changedDocs.push(doc);
    }
    if (RULE_PATH_RE.test(doc) && !ruleDocs.some((existing) => sameDocument(existing, doc))) {
      ruleDocs.push(doc);
    }
  }
  changedDocs.sort();
  ruleDocs.sort();
  return {
    changesAvailable: changes !== null && typeof changes === "object",
    document: normalizeDocumentRef(changes.document),
    differences: differences.map((difference) => ({
      document: normalizeDocumentRef(difference.document),
      action: String(difference.action ?? ""),
      evidence: singleLine(difference.evidence ?? ""),
    })),
    changedDocs,
    ruleDocs,
    gitVerification: {
      gitAvailable: changes.gitVerification?.gitAvailable === true,
      versionsResolved: changes.gitVerification?.versionsResolved === true,
      unprocessedChangeCount: Number.isSafeInteger(changes.gitVerification?.unprocessedChangeCount)
        ? changes.gitVerification.unprocessedChangeCount
        : null,
    },
  };
}

/** 从旧 Events 结构或精简后的 reconcile.json 还原文档变更视图。 */
function documentChangesFromEvent(event) {
  if (event?.documentChanges && typeof event.documentChanges === "object") {
    return event.documentChanges;
  }
  const required = Array.isArray(event?.required) ? event.required : [];
  const differences = required
    .filter((entry) => entry && typeof entry === "object")
    .map((entry) => ({
      document: entry.document,
      action: "updated",
      evidence: "目标文档出现在对账提交相对父提交的路径差异中（未做语义核对）",
    }));
  return {
    document: differences[0]?.document ?? null,
    baseVersion: typeof event?.reviewCommit === "string" ? event.reviewCommit : null,
    candidateVersion: typeof event?.commit === "string" ? event.commit : null,
    sourceChanged: event?.hasRequiredChanges === true,
    differences,
  };
}

/** 从上下文快照的 applicableRules 构建「历史规范」视图。 */
function normsFromContext(contextSnapshot) {
  const rules = contextSnapshot?.applicableRules ?? null;
  if (!rules || typeof rules !== "object") {
    return {
      available: false,
      articleType: null,
      l1: [],
      l2: [],
      l3: null,
      citedClause: null,
    };
  }
  const toStrings = (value) => {
    if (!Array.isArray(value)) {
      return [];
    }
    return value
      .map((entry) => (typeof entry === "string" ? normalizeDocumentRef(entry) : ""))
      .filter((entry) => entry !== "");
  };
  const cited = rules.citedClause;
  return {
    available: true,
    articleType:
      typeof rules.articleType === "string" && rules.articleType.trim() !== ""
        ? rules.articleType.trim()
        : null,
    l1: toStrings(rules.l1),
    l2: toStrings(rules.l2),
    l3: typeof rules.l3 === "string" && rules.l3.trim() !== "" ? rules.l3.trim() : null,
    citedClause:
      cited && typeof cited === "object"
        ? {
            source:
              typeof cited.source === "string" && cited.source.trim() !== ""
                ? cited.source.trim()
                : null,
            text: typeof cited.text === "string" ? cited.text.trim() : "",
            verifiedAt:
              typeof cited.verifiedAt === "string" && cited.verifiedAt.trim() !== ""
                ? cited.verifiedAt.trim()
                : null,
          }
        : null,
  };
}

/** 从上下文或条目记录构建「模型来源」视图。 */
function modelFromMaterials(item, contextSnapshot) {
  const itemModel = item?.modelSource ?? null;
  if (itemModel && typeof itemModel === "object") {
    const textVal = typeof itemModel.text === "string" ? itemModel.text.trim() : "";
    const verification =
      typeof itemModel.verification === "string" &&
      MODEL_VERIFICATION_LABELS[itemModel.verification]
        ? itemModel.verification
        : MODEL_VERIFICATION_LABELS.unknown;
    if (textVal !== "") {
      return { text: normalizeModelSourceLabel(textVal), verification };
    }
  }
  const models = contextSnapshot?.models ?? null;
  if (models && typeof models === "object") {
    const runtime = models.runtime ?? {};
    if (typeof runtime.model === "string" && runtime.model.trim() !== "") {
      const thinking = typeof runtime.thinking === "string" ? runtime.thinking : "";
      return {
        text: formatModelSourceLabel(runtime.model.trim(), thinking),
        verification: runtime.verified === true ? "verified" : "unverified",
      };
    }
  }
  return { text: UNKNOWN_MODEL_LABEL, verification: MODEL_VERIFICATION_LABELS.unknown };
}

/** 首个事件用于建立记录，后续事件只用于追加历史并刷新“当前状态”视图。 */
function appendTraceEvent(record, { eventIndex, event, item }) {
  const existing = record.events ?? [];
  if (eventIndex >= 0 && existing.some((entry) => entry.eventIndex === eventIndex)) {
    return record;
  }
  const material = materialFromEvent(event);
  const changes = documentChangesFromEvent(event);
  const snapshot = {
    eventIndex,
    recordedAt:
      typeof event?.recordedAt === "string" && event.recordedAt !== "" ? event.recordedAt : null,
    originalIssue: originalIssueFromItem(item),
    revision: {
      baseVersion: typeof changes.baseVersion === "string" ? changes.baseVersion : null,
      candidateVersion:
        typeof changes.candidateVersion === "string" ? changes.candidateVersion : null,
    },
    material,
  };
  existing.push(snapshot);
  existing.sort((a, b) => (a.eventIndex ?? -1) - (b.eventIndex ?? -1));
  record.events = existing;
  // 「当前状态」以最近一次事件为准（后一次对账反映既有确认与处置），
  // 全部事件历史保留在 events 中供追溯（FR-004）。
  const latest = existing[existing.length - 1];
  record.originalIssue = latest.originalIssue;
  record.revision = {
    baseVersion: latest.revision.baseVersion,
    candidateVersion: latest.revision.candidateVersion,
    sourceChanged: documentChangesFromEvent(event).sourceChanged === true,
  };
  // 影响范围对全部事件取并集：同一案例的多次对账追加证据时，被影响文档与
  // 规范/技能条文跨事件累计保留，不被后一事件的精简材料覆盖（FR-002/FR-004）。
  const scopeDocument =
    existing.map((entry) => entry.material?.document ?? "").find((doc) => doc !== "") ??
    record.impactScope?.document ??
    null;
  const changedDocs = new Set();
  const ruleDocs = new Set();
  for (const entry of existing) {
    for (const doc of entry.material?.changedDocs ?? []) {
      changedDocs.add(doc);
    }
    for (const doc of entry.material?.ruleDocs ?? []) {
      ruleDocs.add(doc);
    }
  }
  record.impactScope = {
    document: scopeDocument,
    changedDocs: [...changedDocs].sort(),
    ruleDocs: [...ruleDocs].sort(),
  };
  return record;
}

/** 从留痕事件中的候选案例注册构建初始案例记录。 */
function buildRecordFromTrace({ caseId, runId, event, item, candidate, contextSnapshot }) {
  const material = materialFromEvent(event);
  const norms = normsFromContext(contextSnapshot);
  const model = modelFromMaterials(item, contextSnapshot);
  const document =
    normalizeDocumentRef(documentChangesFromEvent(event).document) ||
    normalizeDocumentRef(item?.document) ||
    normalizeDocumentRef(contextSnapshot?.target?.document) ||
    null;
  const expected = deriveExpectedBehavior({
    revisionSuggestion: item?.revisionSuggestion ?? "",
    dispositionReason: item?.disposition?.reason ?? "",
  });
  const record = {
    schema: CASE_SCHEMA,
    caseId: normalizeCaseId(caseId),
    runId: normalizeRunId(runId),
    status: CASE_STATUS.initialPending,
    source: {
      kind: CASE_SOURCE_KINDS.trace,
      tracePath: null,
    },
    candidate: {
      verdict: typeof candidate?.verdict === "string" ? candidate.verdict : null,
      created: candidate?.created === true,
    },
    originalIssue: {
      verdict: null,
      dispositionStatus: null,
      dispositionReason: "留痕事件缺少对应条目记录",
      review: { filled: false, value: "", valid: false, missing: true },
      note: { value: "", signals: [] },
      bodyFix: { status: "unverified", evidence: "留痕中无正文修复状态" },
    },
    linkedItem: {
      itemId: typeof item?.itemId === "string" ? item.itemId : "",
      ref: typeof candidate?.ref === "string" ? candidate.ref : "",
    },
    historicalNorms: norms,
    revision: {
      baseVersion:
        typeof documentChangesFromEvent(event).baseVersion === "string"
          ? documentChangesFromEvent(event).baseVersion
          : null,
      candidateVersion:
        typeof documentChangesFromEvent(event).candidateVersion === "string"
          ? documentChangesFromEvent(event).candidateVersion
          : null,
      sourceChanged: documentChangesFromEvent(event).sourceChanged === true,
    },
    impactScope: {
      document,
      changedDocs: material.changedDocs,
      ruleDocs: material.ruleDocs,
    },
    expectedBehavior: expected,
    modelSource: model,
    events: [],
    regressionResult: { filled: false, value: "" },
    gaps: [],
  };
  record.events = [];
  appendTraceEvent(record, {
    eventIndex: Number.isSafeInteger(event?.eventIndex) ? event.eventIndex : -1,
    event,
    item,
  });
  record.linkedItem = {
    itemId: typeof item?.itemId === "string" ? item.itemId : "",
    ref: typeof candidate?.ref === "string" ? candidate.ref : "",
  };
  record.gaps = computeGaps(record);
  return record;
}

/**
 * 从留痕对象提取可建立的案例记录（主提取路径，同步、确定性）。
 *
 * 逐事件读取 candidateCases 注册；新批次没有该字段时，从工作稿已确认条目还原。
 * 合并同 caseId 的事件历史，保留全部事件便于追溯；原问题、修订、影响范围以最近
 * 一次事件（当前对账状态）为准。上下文快照用于提供历史规范与模型来源；缺少时
 * 相应字段标记缺项，不抛错。
 *
 * @param {object} input
 * @param {object} input.trace 解析后的 reconcile.json 留痕对象。
 * @param {object} [input.contextSnapshot] 解析后的 context.json 快照（可选）。
 * @param {string} [input.workText] 同批次工作稿原文；精简留痕缺少 items 时从这里还原条目。
 * @returns {Array<object>} 案例记录数组（按 caseId 排序；无候选案例时为空数组）。
 */
export function extractCasesFromTrace({ trace, contextSnapshot, workText } = {}) {
  if (trace === null || typeof trace !== "object" || Array.isArray(trace)) {
    throw new EvidenceCasesError("留痕必须是对象（reconcile.json 解析结果）", {
      code: "EVIDENCE_CASES_TRACE",
    });
  }
  if (typeof trace.runId !== "string" || trace.runId.trim() === "") {
    throw new EvidenceCasesError("留痕缺少 runId，无法提取案例", {
      code: "EVIDENCE_CASES_TRACE",
      target: trace,
    });
  }
  const runId = trace.runId.trim();
  // 兼容带 Events 的完整留痕与仅有单事件结构的等价输入。
  const events = Array.isArray(trace.Events)
    ? trace.Events.filter((entry) => entry !== null && typeof entry === "object")
    : [trace];
  const workItems = itemsFromWorkText(workText);
  const records = new Map();
  for (const event of events) {
    const items = Array.isArray(event.items) && event.items.length > 0 ? event.items : workItems;
    const registered = Array.isArray(event.candidateCases) ? event.candidateCases : [];
    const candidates =
      registered.length > 0 ? registered : deriveCandidatesFromWorkItems(runId, items);
    for (const candidate of candidates) {
      if (!candidate || typeof candidate !== "object") {
        continue;
      }
      const caseId = typeof candidate.caseId === "string" ? candidate.caseId.trim() : "";
      if (caseId === "") {
        continue;
      }
      const itemId = typeof candidate.itemId === "string" ? candidate.itemId : "";
      const itemRef = typeof candidate.ref === "string" ? candidate.ref : "";
      const item =
        items.find((entry) => entry && entry.itemId === itemId) ??
        items.find((entry) => entry && entry.ref === itemRef) ??
        null;
      const existing = records.get(caseId);
      if (!existing) {
        records.set(
          caseId,
          buildRecordFromTrace({
            caseId,
            runId,
            event,
            item,
            candidate,
            contextSnapshot,
          })
        );
      } else {
        appendTraceEvent(existing, {
          eventIndex: Number.isSafeInteger(event.eventIndex) ? event.eventIndex : -1,
          event,
          item,
        });
        existing.gaps = computeGaps(existing);
      }
    }
  }
  return [...records.values()].sort((a, b) =>
    a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : 0
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// 等价案例夹具归一化
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 归一化等价案例夹具（JSON 对象）为规范案例记录。
 *
 * 夹具可为完整记录形态、trace 提取形态或最小 `{caseId, runId}` 起点；归一化
 * 校验必填身份、规整状态与各关联字段，缺项字段保留为空并由 computeGaps 标记，
 * 供归因（T024）与对账（T025）作为等价输入使用。重复调用结果确定。
 *
 * @param {object} input 案例夹具或案例记录。
 * @returns {object} 规范化的案例记录。
 */
export function normalizeCaseRecord(input) {
  if (input === null || typeof input !== "object" || Array.isArray(input)) {
    throw new EvidenceCasesError("案例夹具必须是对象", {
      code: "EVIDENCE_CASES_FIXTURE",
    });
  }
  const caseId = String(pick(input, ["caseId", "case_id", "id"]) ?? "").trim();
  if (caseId === "") {
    throw new EvidenceCasesError("案例夹具缺少 caseId", {
      code: "EVIDENCE_CASES_FIXTURE",
      target: input,
    });
  }
  const runId = String(pick(input, ["runId", "run_id"]) ?? "").trim();
  if (runId === "") {
    throw new EvidenceCasesError("案例夹具缺少 runId", {
      code: "EVIDENCE_CASES_FIXTURE",
      target: input,
    });
  }
  const statusValue =
    typeof input.status === "string" &&
    CASE_STATUS[Object.keys(CASE_STATUS).find((key) => CASE_STATUS[key] === input.status)]
      ? input.status
      : CASE_STATUS.initialPending;

  const fixtureIssue = input.originalIssue ?? {};
  const fixtureItem = input.item ?? {};
  const linkedItem = input.linkedItem ?? {};
  const review = fixtureIssue.review ?? fixtureItem.review ?? {};
  const note = fixtureIssue.note ?? fixtureItem.note ?? {};
  const bodyFix = fixtureIssue.bodyFix ?? fixtureItem.bodyFix ?? {};
  const verdictValue =
    typeof fixtureIssue.verdict === "string"
      ? fixtureIssue.verdict
      : typeof fixtureIssue.dispositionStatus === "string"
        ? fixtureIssue.dispositionStatus
        : typeof fixtureItem.disposition?.status === "string"
          ? fixtureItem.disposition.status
          : null;

  let expectedBehavior = input.expectedBehavior;
  if (typeof expectedBehavior === "string") {
    expectedBehavior = { available: expectedBehavior.trim() !== "", text: expectedBehavior.trim() };
  }
  if (!expectedBehavior || typeof expectedBehavior !== "object") {
    expectedBehavior = deriveExpectedBehavior({
      revisionSuggestion:
        typeof input.revisionSuggestion === "string"
          ? input.revisionSuggestion
          : typeof fixtureIssue.revisionSuggestion === "string"
            ? fixtureIssue.revisionSuggestion
            : "",
      dispositionReason:
        typeof fixtureIssue.dispositionReason === "string" ? fixtureIssue.dispositionReason : "",
    });
  } else {
    expectedBehavior = {
      available:
        expectedBehavior.available === true && String(expectedBehavior.text ?? "").trim() !== "",
      text: singleLine(expectedBehavior.text ?? ""),
    };
  }

  const revision = input.revision ?? {};
  const scope = input.impactScope ?? {};
  const norms = input.historicalNorms ?? {};
  const model = input.modelSource ?? {};

  const record = {
    schema: CASE_SCHEMA,
    caseId: normalizeCaseId(caseId),
    runId: normalizeRunId(runId),
    status: statusValue,
    source: {
      kind: CASE_SOURCE_KINDS.fixture,
      tracePath:
        typeof input.tracePath === "string" && input.tracePath !== "" ? input.tracePath : null,
    },
    candidate: {
      verdict: typeof input.candidate?.verdict === "string" ? input.candidate.verdict : null,
      created: input.candidate?.created === true,
    },
    originalIssue: {
      verdict: verdictValue,
      dispositionStatus: verdictValue,
      dispositionReason: singleLine(
        fixtureIssue.dispositionReason ?? fixtureItem.disposition?.reason ?? ""
      ),
      review: {
        filled: review.filled === true,
        value: singleLine(review.value ?? ""),
        valid: review.valid === true,
        missing: review.missing === true,
      },
      note: {
        value: singleLine(note.value ?? ""),
        signals: Array.isArray(note.signals) ? note.signals : [],
      },
      bodyFix: {
        status: bodyFix.status ?? "unverified",
        evidence: singleLine(bodyFix.evidence ?? ""),
      },
    },
    linkedItem: {
      itemId:
        typeof linkedItem.itemId === "string"
          ? linkedItem.itemId
          : typeof fixtureItem.itemId === "string"
            ? fixtureItem.itemId
            : "",
      ref:
        typeof linkedItem.ref === "string"
          ? linkedItem.ref
          : typeof fixtureItem.ref === "string"
            ? fixtureItem.ref
            : "",
    },
    historicalNorms: {
      available: norms.available === true,
      articleType: typeof norms.articleType === "string" ? norms.articleType : null,
      l1: Array.isArray(norms.l1)
        ? norms.l1.map((entry) => normalizeDocumentRef(entry)).filter(Boolean)
        : [],
      l2: Array.isArray(norms.l2)
        ? norms.l2.map((entry) => normalizeDocumentRef(entry)).filter(Boolean)
        : [],
      l3: typeof norms.l3 === "string" ? norms.l3 : null,
      citedClause:
        norms.citedClause && typeof norms.citedClause === "object"
          ? {
              source:
                typeof norms.citedClause.source === "string" ? norms.citedClause.source : null,
              text: typeof norms.citedClause.text === "string" ? norms.citedClause.text : "",
              verifiedAt:
                typeof norms.citedClause.verifiedAt === "string"
                  ? norms.citedClause.verifiedAt
                  : null,
            }
          : null,
    },
    revision: {
      baseVersion:
        typeof revision.baseVersion === "string" && revision.baseVersion.trim() !== ""
          ? revision.baseVersion.trim()
          : null,
      candidateVersion:
        typeof revision.candidateVersion === "string" && revision.candidateVersion.trim() !== ""
          ? revision.candidateVersion.trim()
          : null,
      sourceChanged: revision.sourceChanged === true,
    },
    impactScope: {
      document:
        typeof scope.document === "string" && scope.document.trim() !== ""
          ? normalizeDocumentRef(scope.document)
          : null,
      changedDocs: Array.isArray(scope.changedDocs)
        ? [
            ...new Set(
              scope.changedDocs.map((entry) => normalizeDocumentRef(entry)).filter(Boolean)
            ),
          ].sort()
        : [],
      ruleDocs: Array.isArray(scope.ruleDocs)
        ? [
            ...new Set(scope.ruleDocs.map((entry) => normalizeDocumentRef(entry)).filter(Boolean)),
          ].sort()
        : [],
    },
    expectedBehavior,
    modelSource: {
      text: typeof model.text === "string" && model.text.trim() !== "" ? model.text.trim() : "",
      verification:
        typeof model.verification === "string" && MODEL_VERIFICATION_LABELS[model.verification]
          ? model.verification
          : MODEL_VERIFICATION_LABELS.unknown,
    },
    events: [],
    regressionResult: {
      filled: input.regressionResult?.filled === true,
      value: singleLine(input.regressionResult?.value ?? ""),
    },
    gaps: [],
  };
  record.gaps = computeGaps(record);
  return record;
}

// ─────────────────────────────────────────────────────────────────────────────
// 收集案例（批次目录优先；证据根目录为兼容回退）
// ─────────────────────────────────────────────────────────────────────────────

/** 批次目录固定文件名（与 reconcile 的 RECONCILE_RECORD_NAME 一致，避免循环 import）。 */
const BATCH_WORK_NAME = "work.md";

/**
 * 批次目录固定产物清单，用于识别批次目录根。
 */
const BATCH_ARTIFACTS = Object.freeze([BATCH_WORK_NAME, RECONCILE_RECORD_NAME]);

/**
 * 归一化批次目录（T016 起由本模块直接约束，不再依赖 evidence-store 的
 * normalizeBatchDir）：必须显式提供且非空，解析为绝对路径后返回。
 */
function normalizeBatchDir(batchDir) {
  if (typeof batchDir !== "string" || batchDir.trim() === "") {
    throw new EvidenceCasesError("批次目录必须显式提供且非空", {
      code: "EVIDENCE_CASES_BATCH_DIR",
    });
  }
  return path.resolve(batchDir);
}

/** 递归收集目录下全部文件路径（证据根目录规模有限，直接遍历）。 */
async function listFilesRecursive(current) {
  const out = [];
  let entries;
  try {
    entries = await fs.readdir(current, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const target = path.join(current, entry.name);
    if (entry.isDirectory()) {
      out.push(...(await listFilesRecursive(target)));
    } else {
      out.push(target);
    }
  }
  return out;
}

/** 读取 JSON 文件；不存在或解析失败返回 null。 */
async function readJsonFile(filePath) {
  try {
    const text = await fs.readFile(filePath, "utf8");
    return JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
}

/** 解析 JSON 文本；空文本或解析失败返回 null。 */
function parseJsonText(text) {
  if (typeof text !== "string" || text.trim() === "") {
    return null;
  }
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
}

/** 判断目录是否形如批次目录：根下直接出现任一固定批次产物。 */
async function looksLikeBatchRoot(root) {
  let entries;
  try {
    entries = await fs.readdir(root, { withFileTypes: true });
  } catch {
    return false;
  }
  const names = new Set(entries.map((entry) => entry.name));
  return BATCH_ARTIFACTS.some((artifact) => names.has(artifact));
}

/** 从 reconcile.json 提取对账 commit SHA；缺失返回 null。 */
function extractBatchCommitSha(reconcile) {
  if (reconcile === null || typeof reconcile !== "object") {
    return null;
  }
  for (const key of ["commit", "commitSha", "sha"]) {
    if (typeof reconcile[key] === "string" && reconcile[key].trim() !== "") {
      return reconcile[key].trim();
    }
  }
  const events = Array.isArray(reconcile.Events) ? reconcile.Events : [];
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const sha = events[index]?.commit?.sha;
    if (typeof sha === "string" && sha.trim() !== "") {
      return sha.trim();
    }
  }
  return null;
}

/** 从 reconcile.json 提取复核 commit SHA；缺失返回 null。 */
function extractBatchReviewCommit(reconcile) {
  if (reconcile === null || typeof reconcile !== "object") {
    return null;
  }
  if (typeof reconcile.reviewCommit === "string" && reconcile.reviewCommit.trim() !== "") {
    return reconcile.reviewCommit.trim();
  }
  const events = Array.isArray(reconcile.Events) ? reconcile.Events : [];
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const sha = events[index]?.commit?.reviewSha ?? events[index]?.input?.reviewCommit;
    if (typeof sha === "string" && sha.trim() !== "") {
      return sha.trim();
    }
  }
  return null;
}

/**
 * 读取批次目录证据上下文（只读）。
 *
 * 只从批次目录读取 work.md 与 reconcile.json：固定产物直接以批次目录为根
 * 拼路径读取，不读取 context.json / original.md。所有读取目标都位于批次
 * 目录之内，不读取 acceptance/ 接收或例外记录。
 *
 * @param {string} batchDir 批次目录（工作稿路径的父目录）。
 * @returns {Promise<object>} 批次证据上下文（缺失文件为 null），含
 *           reconcile.json 的 runId / commitSha / reviewCommit。
 */
export async function readBatchEvidenceContext(batchDir) {
  const base = normalizeBatchDir(batchDir);
  const readText = async (fileName) => {
    try {
      const text = await fs.readFile(path.join(base, fileName), "utf8");
      return text.replace(/^\uFEFF/, "");
    } catch (error) {
      if (error && error.code === "ENOENT") {
        return null;
      }
      throw error;
    }
  };
  const work = await readText(BATCH_WORK_NAME);
  const trace = null;
  const context = null;
  const reconcile = parseJsonText(await readText(RECONCILE_RECORD_NAME));
  return {
    batchDir: base,
    work,
    trace,
    context,
    reconcile,
    runId:
      typeof reconcile?.runId === "string" && reconcile.runId.trim() !== ""
        ? reconcile.runId.trim()
        : null,
    commitSha: extractBatchCommitSha(reconcile),
    reviewCommit: extractBatchReviewCommit(reconcile),
  };
}

/**
 * 从批次目录证据上下文收集案例注册表（批次内专用，T014）。
 *
 * 主路径为批次目录内的 reconcile.json 留痕；没有候选案例时从工作稿确认项
 * 派生。不读取 context.json 上下文快照（context 为 null，规范/模型来源字段
 * 按缺项处理）。全程不离开批次目录，不读取 acceptance/。
 */
async function collectFromBatchContext(context) {
  const records = new Map();
  if (context.reconcile && typeof context.reconcile === "object") {
    let extracted;
    try {
      extracted = extractCasesFromTrace({
        trace: context.reconcile,
        contextSnapshot: context.context,
        workText: context.work,
      });
    } catch {
      extracted = [];
    }
    for (const record of extracted) {
      record.source.tracePath = RECONCILE_RECORD_NAME;
      if (records.has(record.caseId)) {
        continue;
      }
      records.set(record.caseId, record);
    }
  }
  return [...records.values()].sort((a, b) =>
    a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : 0
  );
}

/**
 * 从批次目录收集案例注册表（T014）。
 *
 * 只扫描批次目录内的 reconcile.json 与 work.md，所有读取目标都位于批次
 * 目录之内；绝不扫描或依赖 acceptance/ 目录。返回按 caseId 排序的记录数组。
 *
 * @param {string} batchDir 批次目录（工作稿路径的父目录）。
 * @returns {Promise<Array<object>>} 案例记录数组。
 */
export async function collectCasesFromBatch(batchDir) {
  const base = normalizeBatchDir(batchDir);
  const context = await readBatchEvidenceContext(base);
  return await collectFromBatchContext(context);
}

/**
 * 从证据根目录收集案例注册表。
 *
 * 当 root 指向批次目录（根下直接存在任一固定批次产物）时，改为只扫描
 * 批次目录内的 reconcile.json 与 work.md（所有读取都位于批次目录之内），
 * 且不读取 acceptance/；仅对不含批次产物的普通证据根目录保留递归扫描
 * 各轮次 reconcile.json。
 *
 * @param {string} root 证据根目录或批次目录。
 * @returns {Promise<Array<object>>} 案例记录数组。
 */
export async function collectCasesUnderRoot(root) {
  const rootResolved = path.resolve(String(root ?? ""));
  if (await looksLikeBatchRoot(rootResolved)) {
    return await collectCasesFromBatch(rootResolved);
  }
  const files = (await listFilesRecursive(rootResolved)).sort();
  const records = new Map();

  // 1) 留痕主路径：reconcile.json + 同目录 context.json。
  for (const file of files) {
    if (path.basename(file) !== RECONCILE_RECORD_NAME) {
      continue;
    }
    const trace = await readJsonFile(file);
    if (!trace || typeof trace !== "object") {
      continue;
    }
    const contextSnapshot = await readJsonFile(path.join(path.dirname(file), "context.json"));
    const workText = await fs
      .readFile(path.join(path.dirname(file), BATCH_WORK_NAME), "utf8")
      .then((text) => text.replace(/^\uFEFF/, ""))
      .catch(() => null);
    let extracted;
    try {
      extracted = extractCasesFromTrace({ trace, contextSnapshot, workText });
    } catch {
      continue;
    }
    for (const record of extracted) {
      record.source.tracePath = path.relative(rootResolved, file).split(path.sep).join("/");
      const existing = records.get(record.caseId);
      if (existing) {
        continue;
      }
      records.set(record.caseId, record);
    }
  }

  return [...records.values()].sort((a, b) =>
    a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : 0
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// 案例查找
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 在案例记录中查找案例。
 *
 * 支持按 caseId（精确）、runId（精确）、itemId（精确）、ref（精确或包含）、
 * document（文档引用，支持全路径或 basename）与 status（精确）查找。匹配依据
 * 按特异性排序：caseId > itemId > runId > ref > document；全部命中保留并按
 * caseId 确定性排序。空查询返回全部记录。
 *
 * @param {Array<object>} records 案例记录数组。
 * @param {object} [query]
 * @param {string} [query.caseId]
 * @param {string} [query.runId]
 * @param {string} [query.itemId]
 * @param {string} [query.ref]
 * @param {string} [query.document]
 * @param {string} [query.status]
 * @returns {Array<{record: object, matchedBy: Array<string>}>}
 */
export function findCases(records, query = {}) {
  if (!Array.isArray(records)) {
    throw new EvidenceCasesError("findCases 需要案例记录数组", {
      code: "EVIDENCE_CASES_FIND",
    });
  }
  const q = {
    caseId: String(query?.caseId ?? "").trim(),
    runId: String(query?.runId ?? "").trim(),
    itemId: String(query?.itemId ?? "").trim(),
    ref: String(query?.ref ?? "").trim(),
    document: String(query?.document ?? "").trim(),
    status: String(query?.status ?? "").trim(),
  };
  const hasQuery = Object.values(q).some((value) => value !== "");

  const scored = [];
  for (const record of records) {
    if (!record || typeof record !== "object") {
      continue;
    }
    const matchedBy = [];
    if (q.caseId !== "" && String(record.caseId ?? "") === q.caseId) {
      matchedBy.push("caseId");
    }
    if (q.itemId !== "" && String(record.linkedItem?.itemId ?? "") === q.itemId) {
      matchedBy.push("itemId");
    }
    if (q.runId !== "" && String(record.runId ?? "") === q.runId) {
      matchedBy.push("runId");
    }
    if (q.ref !== "") {
      const refExact =
        String(record.linkedItem?.ref ?? "").trim() === q.ref ||
        String(record.originalIssue?.ref ?? "").trim() === q.ref;
      const refContains = String(record.linkedItem?.ref ?? "").includes(q.ref);
      if (refExact || refContains) {
        matchedBy.push(refExact ? "ref" : "ref-contains");
      }
    }
    if (q.document !== "") {
      const docHit =
        sameDocument(record.impactScope?.document, q.document) ||
        (record.impactScope?.changedDocs ?? []).some((doc) => sameDocument(doc, q.document));
      if (docHit) {
        matchedBy.push("document");
      }
    }
    if (q.status !== "" && String(record.status ?? "") === q.status) {
      matchedBy.push("status");
    }

    const matched = matchedBy.length > 0;
    if (!hasQuery || matched) {
      scored.push({
        record,
        matchedBy: matchedBy.length > 0 ? matchedBy : [],
        specificity: matchedBy.includes("caseId")
          ? 6
          : matchedBy.includes("itemId")
            ? 5
            : matchedBy.includes("runId")
              ? 4
              : matchedBy.includes("ref")
                ? 3
                : matchedBy.includes("ref-contains")
                  ? 2
                  : matchedBy.includes("document")
                    ? 1
                    : 0,
      });
    }
  }
  scored.sort((a, b) => {
    if (b.specificity !== a.specificity) {
      return b.specificity - a.specificity;
    }
    const left = String(a.record.caseId ?? "");
    const right = String(b.record.caseId ?? "");
    return left < right ? -1 : left > right ? 1 : 0;
  });
  return scored.map((entry) => ({ record: entry.record, matchedBy: entry.matchedBy }));
}

// ─────────────────────────────────────────────────────────────────────────────
// 结果格式化（供命令入口与调试输出）
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 把案例记录格式化为一行可定位摘要（供命令输出，不写文件）。
 * @param {object} record 案例记录。
 * @returns {string} 单行摘要。
 */
export function formatCaseRecord(record) {
  const item = record?.linkedItem ?? {};
  const issue = record?.originalIssue ?? {};
  const expectedAvailable = record?.expectedBehavior?.available === true;
  const gaps = Array.isArray(record?.gaps) ? record.gaps : [];
  const regression = record?.regressionResult ?? {};
  return [
    `case ${record?.caseId ?? "?"} [${record?.runId ?? "?"}]`,
    `item=${item.itemId || item.ref || "?"}`,
    `verdict=${issue.verdict ?? "?"}`,
    `expected=${expectedAvailable ? "yes" : "missing"}`,
    `regression=${regression.filled ? "filled" : "unfilled"}`,
    `gaps=${gaps.join(",") || "none"}`,
  ].join(" ");
}
