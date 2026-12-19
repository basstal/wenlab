import { createHash } from "node:crypto";

export const IDENTITY_KINDS = Object.freeze({
  issue: "issue",
  draft: "draft",
  plan: "plan",
  accepted: "accepted",
});

export const DIGEST_PATTERN = /^[0-9a-f]{64}$/;

const STABLE_ITEM_ID_PATTERN = /^[0-9a-f]{8,64}(-[0-9]+)?$/;

export class IdentityError extends Error {
  constructor(message, options = {}) {
    super(message, { cause: options.cause });
    this.name = "IdentityError";
    this.code = options.code ?? "EVIDENCE_IDENTITY";
    this.target = options.target;
  }
}

function toBytes(content) {
  if (typeof content === "string") {
    return Buffer.from(content, "utf8");
  }
  if (content instanceof Uint8Array) {
    return Buffer.from(content.buffer, content.byteOffset, content.byteLength);
  }
  throw new IdentityError("条目内容必须是字符串或字节数据（string | Uint8Array）", {
    code: "EVIDENCE_IDENTITY_CONTENT",
  });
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

export function fingerprintOf(content) {
  return createHash("sha256").update(toBytes(content)).digest("hex");
}

function hasControlCharacter(value) {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function normalizeToken(value, label, code) {
  if (typeof value !== "string") {
    throw new IdentityError(`${label} 必须是字符串`, { code, target: value });
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new IdentityError(`${label} 不能为空`, { code, target: value });
  }
  if (trimmed.length > 256) {
    throw new IdentityError(`${label} 不能超过 256 个字符`, { code, target: value });
  }
  if (/\s/.test(trimmed) || hasControlCharacter(trimmed)) {
    throw new IdentityError(`${label} 不能包含空白或控制字符`, { code, target: value });
  }
  return trimmed;
}

export function normalizeRunId(value) {
  return normalizeToken(value, "runId", "EVIDENCE_IDENTITY_INVALID_RUN_ID");
}

export function normalizeCaseId(value) {
  return normalizeToken(value, "caseId", "EVIDENCE_IDENTITY_INVALID_CASE_ID");
}

export function normalizeItemId(value) {
  return normalizeToken(value, "itemId", "EVIDENCE_IDENTITY_INVALID_ITEM_ID");
}

export function normalizeDigest(value, label = "摘要") {
  if (typeof value !== "string" || !DIGEST_PATTERN.test(value)) {
    throw new IdentityError(`${label} 必须是 64 位小写十六进制 SHA-256 摘要`, {
      code: "EVIDENCE_IDENTITY_INVALID_DIGEST",
      target: value,
    });
  }
  return value;
}

export function normalizePlanVersion(value) {
  const numeric =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^[0-9]+$/.test(value.trim())
        ? Number(value.trim())
        : Number.NaN;
  if (!Number.isSafeInteger(numeric) || numeric <= 0) {
    throw new IdentityError("planVersion 必须是大于 0 的整数", {
      code: "EVIDENCE_IDENTITY_INVALID_PLAN_VERSION",
      target: value,
    });
  }
  return numeric;
}

function sealIdentity(kind, components) {
  const identity = { kind, ...components };
  return Object.freeze({ ...identity, canonical: canonicalJson(identity) });
}

export function issueIdentity({ runId, itemId } = {}) {
  return sealIdentity(IDENTITY_KINDS.issue, {
    runId: normalizeRunId(runId),
    itemId: normalizeItemId(itemId),
  });
}

export function draftIdentity({ runId, draftDigest } = {}) {
  return sealIdentity(IDENTITY_KINDS.draft, {
    runId: normalizeRunId(runId),
    draftDigest: normalizeDigest(draftDigest, "draftDigest"),
  });
}

export function planIdentity({ caseId, planVersion } = {}) {
  return sealIdentity(IDENTITY_KINDS.plan, {
    caseId: normalizeCaseId(caseId),
    planVersion: normalizePlanVersion(planVersion),
  });
}

export function acceptedIdentity({ runId, acceptedDigest } = {}) {
  return sealIdentity(IDENTITY_KINDS.accepted, {
    runId: normalizeRunId(runId),
    acceptedDigest: normalizeDigest(acceptedDigest, "acceptedDigest"),
  });
}

export function identityOf(kind, components = {}) {
  switch (kind) {
    case IDENTITY_KINDS.issue:
      return issueIdentity(components);
    case IDENTITY_KINDS.draft:
      return draftIdentity(components);
    case IDENTITY_KINDS.plan:
      return planIdentity(components);
    case IDENTITY_KINDS.accepted:
      return acceptedIdentity(components);
    default:
      throw new IdentityError(`未知身份类别：${String(kind)}`, {
        code: "EVIDENCE_IDENTITY_INVALID_KIND",
        target: kind,
      });
  }
}

export function checkIdentity(kind, components = {}) {
  try {
    const identity = identityOf(kind, components);
    return { valid: true, identity, problems: [] };
  } catch (failure) {
    const message = failure instanceof Error ? failure.message : String(failure);
    return {
      valid: false,
      identity: null,
      problems: [
        { code: failure instanceof IdentityError ? failure.code : "EVIDENCE_IDENTITY", message },
      ],
    };
  }
}

export function parseIdentity(canonical) {
  if (typeof canonical !== "string" || canonical.trim() === "") {
    throw new IdentityError("身份 canonical 串不能为空", {
      code: "EVIDENCE_IDENTITY_INVALID_CANONICAL",
      target: canonical,
    });
  }
  let parsed;
  try {
    parsed = JSON.parse(canonical);
  } catch {
    throw new IdentityError("无法解析身份 canonical 串", {
      code: "EVIDENCE_IDENTITY_INVALID_CANONICAL",
      target: canonical,
    });
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new IdentityError("身份 canonical 串必须对应身份对象", {
      code: "EVIDENCE_IDENTITY_INVALID_CANONICAL",
      target: canonical,
    });
  }
  return identityOf(parsed.kind, parsed);
}

export function stableItemId(content, { index = 0, prefixLength = 16 } = {}) {
  if (!Number.isSafeInteger(prefixLength) || prefixLength < 8 || prefixLength > 64) {
    throw new IdentityError("prefixLength 必须是 8–64 的整数", {
      code: "EVIDENCE_IDENTITY_INVALID_ITEM_ID",
      target: prefixLength,
    });
  }
  if (!Number.isSafeInteger(index) || index < 0) {
    throw new IdentityError("index 必须是不小于 0 的整数", {
      code: "EVIDENCE_IDENTITY_INVALID_ITEM_ID",
      target: index,
    });
  }
  const base = fingerprintOf(content).slice(0, prefixLength);
  return index === 0 ? base : `${base}-${index}`;
}

export function isStableItemId(value) {
  return typeof value === "string" && STABLE_ITEM_ID_PATTERN.test(value);
}

function normalizeMappingEntry(entry, side) {
  if (entry === null || typeof entry !== "object") {
    throw new IdentityError(`${side === "source" ? "来源" : "候选"} 条目必须是对象`, {
      code: "EVIDENCE_IDENTITY_MAPPING",
      target: entry,
    });
  }
  const id = normalizeItemId(entry.id);
  const digest = fingerprintOf(entry.content);
  return { id, digest };
}

export const MAPPING_REVIEW_REASONS = Object.freeze({
  duplicates: "双方存在多条相同内容的条目，无法唯一对齐；保留组内映射，留待人工复核",
  unmatchedSource: "来源条目没有对应候选；可能是移除或对账缺口，留待人工复核",
  unmatchedCandidate: "候选条目没有对应来源；可能是新增或对账缺口，留待人工复核",
});

export function buildItemMapping({ sources = [], candidates = [] } = {}) {
  if (!Array.isArray(sources) || !Array.isArray(candidates)) {
    throw new IdentityError("sources 与 candidates 必须是数组", {
      code: "EVIDENCE_IDENTITY_MAPPING",
    });
  }
  const sourceList = sources.map((entry) => normalizeMappingEntry(entry, "source"));
  const candidateList = candidates.map((entry) => normalizeMappingEntry(entry, "candidate"));

  const conflicts = [];
  const countIds = (list, side) => {
    const counts = new Map();
    for (const item of list) {
      counts.set(item.id, (counts.get(item.id) ?? 0) + 1);
    }
    for (const [id, count] of counts) {
      if (count > 1) {
        conflicts.push({ side, ids: Array.from({ length: count }, () => id) });
      }
    }
  };
  countIds(sourceList, "source");
  countIds(candidateList, "candidate");

  const sourcesByDigest = new Map();
  const candidatesByDigest = new Map();
  for (const item of sourceList) {
    const group = sourcesByDigest.get(item.digest) ?? [];
    group.push(item);
    sourcesByDigest.set(item.digest, group);
  }
  for (const item of candidateList) {
    const group = candidatesByDigest.get(item.digest) ?? [];
    group.push(item);
    candidatesByDigest.set(item.digest, group);
  }

  const exact = [];
  const split = [];
  const merge = [];
  const duplicates = [];
  const unmatchedSources = [];
  const unmatchedCandidates = [];

  const allDigests = new Set([...sourcesByDigest.keys(), ...candidatesByDigest.keys()]);
  for (const digest of [...allDigests].sort()) {
    const sourceGroup = sourcesByDigest.get(digest) ?? [];
    const candidateGroup = candidatesByDigest.get(digest) ?? [];
    const toIdDigest = (item) => ({ id: item.id, digest });
    if (sourceGroup.length === 0) {
      unmatchedCandidates.push(...candidateGroup.map(toIdDigest));
    } else if (candidateGroup.length === 0) {
      unmatchedSources.push(...sourceGroup.map(toIdDigest));
    } else if (sourceGroup.length === 1 && candidateGroup.length === 1) {
      exact.push({ source: toIdDigest(sourceGroup[0]), candidate: toIdDigest(candidateGroup[0]) });
    } else if (sourceGroup.length === 1 && candidateGroup.length > 1) {
      split.push({
        source: toIdDigest(sourceGroup[0]),
        candidates: candidateGroup.map(toIdDigest),
      });
    } else if (sourceGroup.length > 1 && candidateGroup.length === 1) {
      merge.push({
        sources: sourceGroup.map(toIdDigest),
        candidate: toIdDigest(candidateGroup[0]),
      });
    } else {
      duplicates.push({
        sources: sourceGroup.map(toIdDigest),
        candidates: candidateGroup.map(toIdDigest),
      });
    }
  }

  const pendingReview = [
    ...duplicates.map((group) => ({
      reason: MAPPING_REVIEW_REASONS.duplicates,
      digest: group.sources[0].digest,
      sourceIds: group.sources.map((item) => item.id),
      candidateIds: group.candidates.map((item) => item.id),
    })),
    ...unmatchedSources.map((item) => ({
      reason: MAPPING_REVIEW_REASONS.unmatchedSource,
      digest: item.digest,
      sourceIds: [item.id],
      candidateIds: [],
    })),
    ...unmatchedCandidates.map((item) => ({
      reason: MAPPING_REVIEW_REASONS.unmatchedCandidate,
      digest: item.digest,
      sourceIds: [],
      candidateIds: [item.id],
    })),
  ];

  return {
    exact,
    split,
    merge,
    duplicates,
    unmatchedSources,
    unmatchedCandidates,
    pendingReview,
    conflicts,
    summary: {
      sourceCount: sourceList.length,
      candidateCount: candidateList.length,
      exactCount: exact.length,
      splitCount: split.length,
      mergeCount: merge.length,
      duplicatesCount: duplicates.length,
      unmatchedSourceCount: unmatchedSources.length,
      unmatchedCandidateCount: unmatchedCandidates.length,
      pendingReviewCount: pendingReview.length,
      conflictCount: conflicts.length,
    },
  };
}
