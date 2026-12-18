// src/review/evidence-identity.mjs — T005（规范迭代案例与证据留存）身份约束。
//
// 本模块提供轮次、问题、工作稿、案例及计划的身份约束，是所有后续对账、
// 留痕、归并与接收逻辑的共享基础。纯计算模块：不访问文件系统，仅使用
// Node.js 标准库（node:crypto），不引入新依赖。
//
// 身份约束口径（与 specs/003-retain-case-evidence/data-model.md 一致）：
//   1. 四个组合键必须成对出现并各自成立：
//        - 问题项        runId + itemId
//        - 工作稿版本    runId + draftDigest
//        - 回归计划版本  caseId + planVersion
//        - 正式审阅产物组 runId + acceptedDigest
//      组合键由 issueIdentity / draftIdentity / planIdentity / acceptedIdentity
//      强制校验；checkIdentity 提供不抛错的可诊断版本供校验命令逐项汇报。
//   2. 稳定条目 ID 不由行号或可重编号的显示编号（C1、C2…）推导，而是由
//      条目原始内容摘要（内容寻址）派生（stableItemId）。同一内容的条目
//      在同一冻结快照内仍是同一身份；内容相同导致无法唯一对齐时，由调用方
//      用确定性的 duplicate 序号消歧，或保留为待复核。
//   3. 拆合保留映射：buildItemMapping 按内容摘要确定性地给出 exact / split /
//      merge / duplicates 对应关系；无法唯一对齐或缺少对应方（移除、新增、
//      合并后内容变化）的项进入 pendingReview，交由人工复核，不自动断言。
//
// 摘要约定：draftDigest / acceptedDigest 为 64 位小写十六进制 SHA-256
// （与 evidence-store 的 versionOf 口径一致）。稳定 ID 前缀默认 16 位
// 十六进制（64 位熵），重复项追加 "-N" 序号。

import { createHash } from "node:crypto";

/** 身份类别：与四个组合键一一对应。 */
export const IDENTITY_KINDS = Object.freeze({
  issue: "issue",
  draft: "draft",
  plan: "plan",
  accepted: "accepted",
});

/** SHA-256 内容摘要格式：64 位小写十六进制。 */
export const DIGEST_PATTERN = /^[0-9a-f]{64}$/;

/** 稳定条目 ID 的内部校验：至少 8 位十六进制，可带 "-N" 序号。 */
const STABLE_ITEM_ID_PATTERN = /^[0-9a-f]{8,64}(-[0-9]+)?$/;

/** 身份或映射的结构错误。 */
export class IdentityError extends Error {
  constructor(message, options = {}) {
    super(message, { cause: options.cause });
    this.name = "IdentityError";
    this.code = options.code ?? "EVIDENCE_IDENTITY";
    this.target = options.target;
  }
}

/** 把输入规范化为字节视图；字符串按 UTF-8 编码，不附加或改写字节。 */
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

/** 递归按键名排序的确定性序列化，供组合键与指纹计算使用。 */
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

/** 计算内容字节的 SHA-256 摘要（小写十六进制）。 */
export function fingerprintOf(content) {
  return createHash("sha256").update(toBytes(content)).digest("hex");
}

/** 是否包含控制字符（U+0000–U+001F 或 U+007F）。 */
function hasControlCharacter(value) {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

/** 单行标识符规则：trim 后非空、无空白、无控制字符、长度受限。 */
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

/** 校验并归一化审阅轮次标识 runId。 */
export function normalizeRunId(value) {
  return normalizeToken(value, "runId", "EVIDENCE_IDENTITY_INVALID_RUN_ID");
}

/** 校验并归一化案例标识 caseId。 */
export function normalizeCaseId(value) {
  return normalizeToken(value, "caseId", "EVIDENCE_IDENTITY_INVALID_CASE_ID");
}

/** 校验并归一化问题条目标识 itemId（稳定 ID 或已导入的条目标识）。 */
export function normalizeItemId(value) {
  return normalizeToken(value, "itemId", "EVIDENCE_IDENTITY_INVALID_ITEM_ID");
}

/** 校验内容摘要：64 位小写十六进制 SHA-256。 */
export function normalizeDigest(value, label = "摘要") {
  if (typeof value !== "string" || !DIGEST_PATTERN.test(value)) {
    throw new IdentityError(`${label} 必须是 64 位小写十六进制 SHA-256 摘要`, {
      code: "EVIDENCE_IDENTITY_INVALID_DIGEST",
      target: value,
    });
  }
  return value;
}

/** 校验并归一化回归计划版本 planVersion：大于 0 的安全整数。 */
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

/** 构造组合身份对象：kind、归一化组件与确定性 canonical 串。 */
function sealIdentity(kind, components) {
  const identity = { kind, ...components };
  return Object.freeze({ ...identity, canonical: canonicalJson(identity) });
}

/**
 * 问题项身份：runId + itemId。
 * 二者都须显式提供；itemId 可以是工具分配的稳定 ID 或导入的原条目标识。
 */
export function issueIdentity({ runId, itemId } = {}) {
  return sealIdentity(IDENTITY_KINDS.issue, {
    runId: normalizeRunId(runId),
    itemId: normalizeItemId(itemId),
  });
}

/** 工作稿版本身份：runId + draftDigest（64 位小写十六进制 SHA-256）。 */
export function draftIdentity({ runId, draftDigest } = {}) {
  return sealIdentity(IDENTITY_KINDS.draft, {
    runId: normalizeRunId(runId),
    draftDigest: normalizeDigest(draftDigest, "draftDigest"),
  });
}

/** 回归计划版本身份：caseId + planVersion（大于 0 的整数）。 */
export function planIdentity({ caseId, planVersion } = {}) {
  return sealIdentity(IDENTITY_KINDS.plan, {
    caseId: normalizeCaseId(caseId),
    planVersion: normalizePlanVersion(planVersion),
  });
}

/** 正式审阅产物组身份：runId + acceptedDigest（64 位小写十六进制 SHA-256）。 */
export function acceptedIdentity({ runId, acceptedDigest } = {}) {
  return sealIdentity(IDENTITY_KINDS.accepted, {
    runId: normalizeRunId(runId),
    acceptedDigest: normalizeDigest(acceptedDigest, "acceptedDigest"),
  });
}

/** 按身份类别分发到对应的组合键校验。 */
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

/**
 * 不抛错的组合键校验，供只读校验命令逐项汇报。
 * 返回 { valid, identity?, problems }；合法时 identity 为归一化后的组合身份。
 */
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

/**
 * 从确定性 canonical 串还原组合身份。
 * 用于持久化记录的回读；解析并重新校验，非法输入抛 IdentityError。
 */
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

/**
 * 生成稳定条目 ID：由条目原始内容摘要派生，不由行号或可重编号的
 * 显示编号（C1、C2…）推导。同一内容的条目得到同一 ID；内容相同导致
 * 无法唯一对齐时，调用方用确定性的 index 追加 "-N" 消歧（如按冻结
 * 快照中的出现顺序）。原始快照字节冻结，依此派生的 ID 保持稳定。
 *
 * @param {string|Uint8Array} content 条目原始内容（快照字节或规范文本）。
 * @param {object} [options]
 * @param {number} [options.index=0] 同内容条目的确定性序号；0 表示唯一。
 * @param {number} [options.prefixLength=16] 摘要前缀位数（8–64）。
 * @returns {string} 稳定条目 ID。
 */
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

/** 判断某值是否符合工具生成的稳定条目 ID 形态。 */
export function isStableItemId(value) {
  return typeof value === "string" && STABLE_ITEM_ID_PATTERN.test(value);
}

/** 校验映射输入中的单个条目；返回 { id, digest }。 */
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

/** 供 pendingReview 使用的待复核原因，保持可判定与可复核。 */
export const MAPPING_REVIEW_REASONS = Object.freeze({
  duplicates: "双方存在多条相同内容的条目，无法唯一对齐；保留组内映射，留待人工复核",
  unmatchedSource: "来源条目没有对应候选；可能是移除或对账缺口，留待人工复核",
  unmatchedCandidate: "候选条目没有对应来源；可能是新增或对账缺口，留待人工复核",
});

/**
 * 按内容摘要确定性构建来源与候选条目之间的映射。
 *
 * 返回记录中的对应关系：
 *   - exact     ：一个来源唯一对应一个内容相同的候选。
 *   - split     ：一个来源对应多个内容相同的候选（拆）。
 *   - merge     ：多个内容相同的来源对应一个候选（合）。
 *   - duplicates：双方各有多条相同内容，组内保留映射但无法唯一对齐。
 *   - unmatchedSources / unmatchedCandidates：仅有单侧出现的内容。
 *   - pendingReview：duplicates、无对应方的来源与候选的待复核清单，
 *     携带 MAPPING_REVIEW_REASONS 中可判定原因。
 *   - conflicts ：同侧出现重复条目标识（条目标识冲突，供校验命令汇报）。
 *
 * 所有桶均按摘要、ID 排序，重复调用结果确定。
 *
 * @param {object} input
 * @param {Array<{id: string, content: string|Uint8Array}>} input.sources 来源条目。
 * @param {Array<{id: string, content: string|Uint8Array}>} input.candidates 候选条目。
 * @returns {object} 见上；拆合对应关系被保留，不确定项进入 pendingReview。
 */
export function buildItemMapping({ sources = [], candidates = [] } = {}) {
  if (!Array.isArray(sources) || !Array.isArray(candidates)) {
    throw new IdentityError("sources 与 candidates 必须是数组", {
      code: "EVIDENCE_IDENTITY_MAPPING",
    });
  }
  const sourceList = sources.map((entry) => normalizeMappingEntry(entry, "source"));
  const candidateList = candidates.map((entry) => normalizeMappingEntry(entry, "candidate"));

  // 同侧重复条目标识：身份冲突，保留记录供校验命令汇报。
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
