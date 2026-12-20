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

export const CASE_SCHEMA = "review-evidence-cases/v1";

export const RECONCILE_RECORD_NAME = "reconcile.json";

export const CASE_STATUS = Object.freeze({
  initialPending: "initial-pending",
  open: "open",
  pendingVerification: "pending-verification",
  closedVerified: "closed-verified",
  noPersistentRevision: "no-persistent-revision",
  reopened: "reopened",
});

export const CASE_SOURCE_KINDS = Object.freeze({
  trace: "trace",
  fixture: "fixture",
});

export const CASE_GAPS = Object.freeze({
  missingNorms: "missing-norms",
  missingRevision: "missing-revision",
  missingScope: "missing-scope",
  missingExpected: "missing-expected",
  missingModel: "missing-model",
});

const MODEL_VERIFICATION_LABELS = {
  verified: "已核验",
  unverified: "未核验",
  unknown: "未知",
};

const RULE_PATH_RE =
  /^(docs\/rules\/|\.agents\/skills\/|templates\/|docs\/文章类型路由\.csv|docs\/文章类型语义判定\.csv|docs\/文章类型判定\.md|docs\/规范候选条文审查要点\.md)/i;

export class EvidenceCasesError extends Error {
  constructor(message, options = {}) {
    super(message, { cause: options.cause });
    this.name = "EvidenceCasesError";
    this.code = options.code ?? "EVIDENCE_CASES";
    this.target = options.target;
  }
}

function normalizeDocumentRef(value) {
  return String(value ?? "")
    .trim()
    .replace(/^\.\//, "")
    .replace(/\\/g, "/")
    .replace(/\/+$/, "");
}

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

function singleLine(value, maxLength = 2000) {
  const text = String(value ?? "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/\s*\n\s*/g, "；")
    .replace(/[；;]{2,}/g, "；")
    .trim();
  return text.length > maxLength ? `${text.slice(0, maxLength)}…` : text;
}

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

function derivedCaseId(runId, itemId) {
  const runToken = String(runId ?? "run").replace(/[^A-Za-z0-9._-]+/g, "-") || "run";
  const itemToken = String(itemId ?? "")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return `CASE-${runToken}-${itemToken || "item"}`;
}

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
  const latest = existing[existing.length - 1];
  record.originalIssue = latest.originalIssue;
  record.revision = {
    baseVersion: latest.revision.baseVersion,
    candidateVersion: latest.revision.candidateVersion,
    sourceChanged: documentChangesFromEvent(event).sourceChanged === true,
  };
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

const BATCH_WORK_NAME = "work.md";

const BATCH_ARTIFACTS = Object.freeze([BATCH_WORK_NAME, RECONCILE_RECORD_NAME]);

function normalizeBatchDir(batchDir) {
  if (typeof batchDir !== "string" || batchDir.trim() === "") {
    throw new EvidenceCasesError("批次目录必须显式提供且非空", {
      code: "EVIDENCE_CASES_BATCH_DIR",
    });
  }
  return path.resolve(batchDir);
}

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

async function readJsonFile(filePath) {
  try {
    const text = await fs.readFile(filePath, "utf8");
    return JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
}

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

export async function collectCasesFromBatch(batchDir) {
  const base = normalizeBatchDir(batchDir);
  const context = await readBatchEvidenceContext(base);
  return await collectFromBatchContext(context);
}

export async function collectCasesUnderRoot(root) {
  const rootResolved = path.resolve(String(root ?? ""));
  if (await looksLikeBatchRoot(rootResolved)) {
    return await collectCasesFromBatch(rootResolved);
  }
  const files = (await listFilesRecursive(rootResolved)).sort();
  const records = new Map();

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
