// src/review/evidence-provenance.mjs — T011（规范迭代案例与证据留存）模型来源提取与核验。
//
// 本模块为审阅轮次、文档、条目与条目贡献提供模型来源的提取、核验和覆盖感知的
// 统一标注继承，对应 spec.md FR-023～FR-025、SC-009 与 data-model.md 的「模型来源
// 记录」：
//
//   1. 模型来源可附在轮次（run）、文档（document）、条目（item）或条目贡献
//      （contribution）上。条目贡献按三个能力维度区分模型归属：规范适用与缺陷
//      判定（judgment）、原文理解与证据核对（evidence）、修订建议（suggestion）。
//   2. 统一标注仅在全部覆盖范围一致时继承（FR-023：整份报告或一篇文档均由同一
//      模型生成时，可在相应层级标注一次适用范围，由条目继承）。覆盖不一致、
//      出现更具体的不同模型标注、或同一条目由多个模型实质贡献时，统一标注不
//      继承；相应条目取自身标注，或按贡献维度逐项归属。
//   3. 派发记录（dispatch-record）与模型自述（model-self-report）保留为证据但
//      标记未核验（unverified）；来源未核验的结果不计入任何已确认模型的表现
//      统计（FR-025）。无法核实的身份或来源标记未知（unknown）。缺口以
//      PROVENANCE_GAPS 的稳定码暴露，供校验与接收逻辑消费（FR-024、FR-027）。
//
// 纯计算模块：不访问文件系统，无新增 npm 依赖。runId / itemId 复用
// evidence-identity 的归一化，保证与身份模块口径一致（不含该模块则保持拒绝）。

import { normalizeItemId, normalizeRunId } from "./evidence-identity.mjs";

/** 模型来源可附着的层级。与 data-model.md「模型来源可附在轮次、文档、条目或条目贡献上」一致。 */
export const PROVENANCE_LEVELS = Object.freeze({
  run: "run",
  document: "document",
  item: "item",
  contribution: "contribution",
});

/** 模型来源的证据种类。只有 runtime-record 可作为已核验的依据。 */
export const MODEL_SOURCE_KINDS = Object.freeze({
  /** 派发/编排记录：只能证明派发行为，不能证明实际运行。 */
  dispatchRecord: "dispatch-record",
  /** 实际运行记录：唯一的可核验来源。 */
  runtimeRecord: "runtime-record",
  /** 模型自述：无独立运行信息的自我声明。 */
  modelSelfReport: "model-self-report",
  /** 无法确定来源种类。 */
  unknown: "unknown",
});

/** 核验状态。unknown 表示身份或来源无法核实。 */
export const VERIFICATION_STATUS = Object.freeze({
  verified: "verified",
  unverified: "unverified",
  unknown: "unknown",
});

/** 条目贡献的三个能力维度（FR-023：区分规范适用与缺陷判定、原文理解与证据核对、修订建议）。 */
export const CONTRIBUTION_ASPECTS = Object.freeze({
  judgment: "judgment",
  evidence: "evidence",
  suggestion: "suggestion",
});

/** 工作稿「模型来源」在无法取得运行模型全称时的固定取值。 */
export const UNKNOWN_MODEL_LABEL = "未知模型";

/** 模型来源字段不收录的状态或定语。 */
const MODEL_SOURCE_STATUS_RE = /未审阅|未核验|待核验|已核验|实际运行|派发记录|模型自述|运行记录/u;

/**
 * 把运行模型全称与可选思考强度写成「模型来源」字段。
 * 没有全称时返回「未知模型」。没有思考强度时只返回全称。
 */
export function formatModelSourceLabel(model, thinking) {
  const name = typeof model === "string" ? model.trim() : "";
  const effort = typeof thinking === "string" ? thinking.trim() : "";
  if (name === "" || name === UNKNOWN_MODEL_LABEL) {
    return UNKNOWN_MODEL_LABEL;
  }
  if (MODEL_SOURCE_STATUS_RE.test(name) || MODEL_SOURCE_STATUS_RE.test(effort)) {
    return normalizeModelSourceLabel(effort === "" ? name : `${name}，${effort}`);
  }
  if (effort === "") {
    return name;
  }
  return `${name}，${effort}`;
}

/**
 * 把已写好的「模型来源」收成全称，或全称加思考强度。
 * 去掉未审阅、未核验、待核验、已核验和「实际运行」等定语。无法得到全称时返回「未知模型」。
 */
export function normalizeModelSourceLabel(text) {
  const raw = String(text ?? "").trim();
  if (raw === "" || raw === UNKNOWN_MODEL_LABEL) {
    return UNKNOWN_MODEL_LABEL;
  }
  // 派发记录只证明派发，不是运行模型全称。
  if (raw.startsWith("派发记录") || raw.startsWith("派发")) {
    return UNKNOWN_MODEL_LABEL;
  }
  if (!MODEL_SOURCE_STATUS_RE.test(raw)) {
    return raw;
  }
  let body = raw.replace(/^(?:派发记录|模型自述|实际运行|运行记录)\s*/u, "");
  body = body.replace(/[（(][^）)]*[）)]/gu, "");
  body = body.replace(/[，,]\s*实际运行.*/u, "");
  body = body.replace(MODEL_SOURCE_STATUS_RE, "");
  body = body.replace(/\s+/g, " ").trim().replace(/^[，,\s]+|[，,\s]+$/g, "");
  const [name, ...rest] = body.split("，");
  const modelName = (name ?? "").trim();
  const thinking = rest.join("，").trim();
  if (modelName === "" || modelName === "未知" || modelName === UNKNOWN_MODEL_LABEL) {
    return UNKNOWN_MODEL_LABEL;
  }
  if (thinking === "") {
    return modelName;
  }
  return `${modelName}，${thinking}`;
}

/** 模型来源缺口的稳定码，供校验与接收逻辑消费。 */
export const PROVENANCE_GAPS = Object.freeze({
  unverified: "model-source-unverified",
  unknown: "model-source-unknown",
  coverageMismatch: "model-coverage-mismatch",
});

/** 模型来源的结构错误。 */
export class ProvenanceError extends Error {
  constructor(message, options = {}) {
    super(message, { cause: options.cause });
    this.name = "ProvenanceError";
    this.code = options.code ?? "EVIDENCE_PROVENANCE";
    this.target = options.target;
  }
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

/** 归一化可选说明文本：无值或空白返回 null，其余返回 trim 后文本。 */
function normalizeOptionalText(value, label, maxLength) {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "string") {
    throw new ProvenanceError(`${label} 必须是字符串`, {
      code: "EVIDENCE_PROVENANCE_FIELD",
      target: value,
    });
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (trimmed.length > maxLength) {
    throw new ProvenanceError(`${label} 不能超过 ${maxLength} 个字符`, {
      code: "EVIDENCE_PROVENANCE_FIELD",
      target: value,
    });
  }
  return trimmed;
}

/**
 * 校验并归一化模型标识。空值（undefined / null / 空白）返回 null 表示身份未知；
 * 非空字符串须为不含空白与控制字符的单行标识（长度 ≤ 256）。
 */
export function normalizeModelId(value) {
  if (value === undefined || value === null || (typeof value === "string" && value.trim() === "")) {
    return null;
  }
  if (typeof value !== "string") {
    throw new ProvenanceError("模型标识必须是字符串或空值", {
      code: "EVIDENCE_PROVENANCE_MODEL",
      target: value,
    });
  }
  const trimmed = value.trim();
  if (trimmed.length > 256) {
    throw new ProvenanceError("模型标识不能超过 256 个字符", {
      code: "EVIDENCE_PROVENANCE_MODEL",
      target: value,
    });
  }
  if (/\s/.test(trimmed) || hasControlCharacter(trimmed)) {
    throw new ProvenanceError("模型标识不能包含空白或控制字符", {
      code: "EVIDENCE_PROVENANCE_MODEL",
      target: value,
    });
  }
  return trimmed;
}

/** 校验并归一化模型版本（可选）。空值返回 null；非空时长度 ≤ 128。 */
export function normalizeVersion(value) {
  return normalizeOptionalText(value, "模型版本", 128);
}

/**
 * 校验并归一化文档引用。文档名允许空格（如「docs/专项验证指南.md」），
 * 但不能为空或超过 1024 个字符。
 */
export function normalizeDocumentRef(value) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new ProvenanceError("文档引用不能为空", {
      code: "EVIDENCE_PROVENANCE_DOCUMENT",
      target: value,
    });
  }
  const trimmed = value.trim();
  if (trimmed.length > 1024) {
    throw new ProvenanceError("文档引用不能超过 1024 个字符", {
      code: "EVIDENCE_PROVENANCE_DOCUMENT",
      target: value,
    });
  }
  return trimmed;
}

/** 校验来源种类：无效值时抛错，未提供时返回 null（由调用方推断）。 */
export function normalizeSourceKind(value) {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== "string" || !Object.values(MODEL_SOURCE_KINDS).includes(value)) {
    throw new ProvenanceError(
      `来源种类无效：${String(value)}（允许 dispatch-record / runtime-record / model-self-report / unknown）`,
      {
        code: "EVIDENCE_PROVENANCE_SOURCE",
        target: value,
      }
    );
  }
  return value;
}

/** 校验核验状态：无效值时抛错。 */
export function normalizeVerificationStatus(value) {
  if (typeof value !== "string" || !Object.values(VERIFICATION_STATUS).includes(value)) {
    throw new ProvenanceError(
      `核验状态无效：${String(value)}（允许 verified / unverified / unknown）`,
      {
        code: "EVIDENCE_PROVENANCE_STATUS",
        target: value,
      }
    );
  }
  return value;
}

/**
 * 从「模型来源」字段文本（contracts/review-markdown.md 的条目字段）提取模型与
 * 来源种类。字段只携带派发/自述/运行等标记与模型标识，不单独携带可核验的运行
 * 版本；因此本函数只产出结构化字段，核验语义由 verifyModelSource 负责。
 *
 * 可识别形态：
 *   - 「派发记录 gpt-6-luna，实际运行待核验」→ dispatch-record / unverified
 *   - 「模型自述 gpt-6-luna」→ model-self-report / unverified
 *   - 「实际运行 gpt-6-luna（已核验）」「model-x（已核验）」→ runtime-record / verified
 *   - 无法识别标记或模型 → source unknown / verification unknown
 */
export function parseModelSourceText(text) {
  const raw = String(text ?? "").trim();
  const empty = {
    model: null,
    version: null,
    source: MODEL_SOURCE_KINDS.unknown,
    verification: VERIFICATION_STATUS.unknown,
    raw,
  };
  if (raw === "" || raw === UNKNOWN_MODEL_LABEL) {
    return empty;
  }
  const markedVerified = /已核验/.test(raw);
  const markedUnverified = /(未核验|待核验)/.test(raw);
  const markedUnknown = /未知|无法核实|不可核验/.test(raw);

  let source = MODEL_SOURCE_KINDS.unknown;
  if (raw.startsWith("派发记录") || raw.startsWith("派发")) {
    source = MODEL_SOURCE_KINDS.dispatchRecord;
  } else if (raw.startsWith("模型自述")) {
    source = MODEL_SOURCE_KINDS.modelSelfReport;
  } else if (raw.startsWith("实际运行") || raw.startsWith("运行记录") || markedVerified) {
    source = MODEL_SOURCE_KINDS.runtimeRecord;
  }

  const match = raw.match(/[A-Za-z0-9][A-Za-z0-9._-]*/);
  const model = match ? normalizeModelId(match[0]) : null;
  if (model === null) {
    return {
      model: null,
      version: null,
      source: MODEL_SOURCE_KINDS.unknown,
      verification: VERIFICATION_STATUS.unknown,
      raw,
    };
  }

  let verification = VERIFICATION_STATUS.unverified;
  if (markedUnknown) {
    verification = VERIFICATION_STATUS.unknown;
  } else if (markedVerified) {
    verification = VERIFICATION_STATUS.verified;
  } else if (markedUnverified || source !== MODEL_SOURCE_KINDS.unknown) {
    verification = VERIFICATION_STATUS.unverified;
  }
  // 有身份但来源种类为 unknown（裸模型标识、无任何标记）：身份已知但缺少来源
  // 证据 → 保留身份、标记未核验（FR-024「缺少运行信息时，明确标记未核验」）。

  return { model, version: null, source, verification, raw };
}

/**
 * 核验一条模型来源并归一化。
 *
 * 核验口径（FR-023～FR-025、data-model.md）：
 *   - runtime-record 且 verified=true → verified（可计入已确认模型统计）；
 *   - runtime-record 未核验，或 dispatch-record / model-self-report → unverified
 *     （保留证据，不计入已确认模型统计），并给出 PROVENANCE_GAPS.unverified；
 *   - 模型标识缺失或无法核实 → source/status 均为 unknown，并给出
 *     PROVENANCE_GAPS.unknown。
 *
 * @param {object} input
 * @param {string} [input.model] 模型标识（可空）。
 * @param {string} [input.version] 可得模型版本（可空）。
 * @param {string} [input.source] 来源种类（MODEL_SOURCE_KINDS）。
 * @param {boolean} [input.verified] 是否已有经验证的运行记录。
 * @param {string} [input.evidence] 来源依据说明。
 * @param {string} [input.note] 备注。
 * @returns {object} 冻结的核验结果：{ model, version, source, verification, evidence, note, problems }。
 */
export function verifyModelSource({ model, version, source, verified, evidence, note } = {}) {
  const modelId = normalizeModelId(model);
  const versionValue = normalizeVersion(version);
  const verifiedFlag = verified === true;
  let sourceKind = normalizeSourceKind(source);
  if (modelId === null) {
    sourceKind = MODEL_SOURCE_KINDS.unknown;
  } else if (sourceKind === null) {
    sourceKind = verifiedFlag ? MODEL_SOURCE_KINDS.runtimeRecord : MODEL_SOURCE_KINDS.unknown;
  }

  const problems = [];
  let status;
  if (modelId === null) {
    status = VERIFICATION_STATUS.unknown;
    problems.push({
      code: PROVENANCE_GAPS.unknown,
      message: "模型身份无法核实（缺少模型标识或标识无法解析）",
    });
  } else if (sourceKind === MODEL_SOURCE_KINDS.runtimeRecord && verifiedFlag) {
    status = VERIFICATION_STATUS.verified;
  } else if (sourceKind === MODEL_SOURCE_KINDS.runtimeRecord) {
    status = VERIFICATION_STATUS.unverified;
    problems.push({
      code: PROVENANCE_GAPS.unverified,
      message: "存在运行记录但来源尚未核验，不计入已确认模型统计",
    });
  } else if (sourceKind === MODEL_SOURCE_KINDS.dispatchRecord) {
    status = VERIFICATION_STATUS.unverified;
    problems.push({
      code: PROVENANCE_GAPS.unverified,
      message: "派发记录仅作为来源证据保留，不能替代可核验的实际运行记录",
    });
  } else if (sourceKind === MODEL_SOURCE_KINDS.modelSelfReport) {
    status = VERIFICATION_STATUS.unverified;
    problems.push({
      code: PROVENANCE_GAPS.unverified,
      message: "模型自述缺少独立运行信息，标记未核验",
    });
  } else {
    status = VERIFICATION_STATUS.unknown;
    problems.push({
      code: PROVENANCE_GAPS.unknown,
      message: "缺少可核验的模型来源（来源种类未知）",
    });
  }

  return Object.freeze({
    model: modelId,
    version: versionValue,
    source: sourceKind,
    verification: status,
    evidence: normalizeOptionalText(evidence, "来源依据", 4096),
    note: normalizeOptionalText(note, "备注", 4096),
    problems,
  });
}

/** 归一化覆盖范围描述。返回 { all?, documents?, items? }，数组去重排序后冻结。 */
export function normalizeCoverage(coverage) {
  if (coverage === undefined || coverage === null) {
    return null;
  }
  if (typeof coverage !== "object" || Array.isArray(coverage)) {
    throw new ProvenanceError("覆盖范围必须是对象", {
      code: "EVIDENCE_PROVENANCE_COVERAGE",
      target: coverage,
    });
  }
  const result = {};
  if (coverage.all === true) {
    result.all = true;
  }
  if (coverage.documents !== undefined) {
    if (!Array.isArray(coverage.documents)) {
      throw new ProvenanceError("coverage.documents 必须是数组", {
        code: "EVIDENCE_PROVENANCE_COVERAGE",
      });
    }
    result.documents = [...new Set(coverage.documents.map(normalizeDocumentRef))].sort();
  }
  if (coverage.items !== undefined) {
    if (!Array.isArray(coverage.items)) {
      throw new ProvenanceError("coverage.items 必须是数组", {
        code: "EVIDENCE_PROVENANCE_COVERAGE",
      });
    }
    result.items = [...new Set(coverage.items.map(normalizeItemId))].sort();
  }
  if (Object.keys(result).length === 0) {
    throw new ProvenanceError("覆盖范围不能为空（须声明 all、documents 或 items 至少其一）", {
      code: "EVIDENCE_PROVENANCE_COVERAGE",
    });
  }
  return Object.freeze(result);
}

/**
 * 构造一条模型来源声明（claim）。用于在 run / document / item 层级声明统一标注。
 * level 与 coverage 必填；model / source / verification 经核验归一化，identity
 * 与来源相互矛盾的取值会被核验口径统一（如 source=dispatch-record 恒为未核验）。
 */
export function buildProvenanceClaim({
  level,
  model,
  version,
  source,
  verified,
  verification,
  coverage,
  evidence,
  note,
} = {}) {
  if (!Object.values(PROVENANCE_LEVELS).includes(level)) {
    throw new ProvenanceError(
      `未知模型来源层级：${String(level)}（允许 run / document / item / contribution）`,
      {
        code: "EVIDENCE_PROVENANCE_LEVEL",
        target: level,
      }
    );
  }
  // 同时接受布尔 verified 与显式 verification 状态；两者相左时以布尔为准，
  // 且 verifyModelSource 会按来源种类统一核验（如派发记录恒为未核验）。
  const verifiedFlag =
    verified === true ||
    verification === VERIFICATION_STATUS.verified ||
    (typeof verification === "string" && verification === "verified");
  const core = verifyModelSource({
    model,
    version,
    source,
    verified: verifiedFlag,
    evidence,
    note,
  });
  return Object.freeze({
    level,
    model: core.model,
    version: core.version,
    source: core.source,
    verification: core.verification,
    coverage: normalizeCoverage(coverage),
    evidence: core.evidence,
    note: core.note,
  });
}

/** 判断某个实体是否落在声明的覆盖范围内。 */
export function isCoveredByLabel(label, entity) {
  if (!label || !label.coverage || !entity || typeof entity !== "object") {
    return false;
  }
  const coverage = label.coverage;
  if (coverage.all === true) {
    return true;
  }
  if (
    entity.document &&
    Array.isArray(coverage.documents) &&
    coverage.documents.includes(entity.document)
  ) {
    return true;
  }
  if (entity.itemId && Array.isArray(coverage.items) && coverage.items.includes(entity.itemId)) {
    return true;
  }
  return false;
}

/**
 * 从层级标签中剥离 level 与 coverage，得到可继承的条目级有效标注。
 * 覆盖不一致时返回 null（统一标注不继承）。
 */
export function stripLabelForInheritance(label) {
  if (!label) {
    return null;
  }
  return Object.freeze({
    model: label.model,
    version: label.version,
    source: label.source,
    verification: label.verification,
    evidence: label.evidence,
    note: label.note,
  });
}

/**
 * 归一化条目贡献列表：校验数组结构、维度取值唯一。
 * 返回 [{ aspect, model, version, source, verified, evidence, note }]，顺序保留。
 */
export function normalizeContributions(contributions, where = "条目") {
  if (contributions === undefined || contributions === null) {
    return [];
  }
  if (!Array.isArray(contributions)) {
    throw new ProvenanceError(`${where}的贡献必须是数组`, {
      code: "EVIDENCE_PROVENANCE_CONTRIBUTION",
      target: contributions,
    });
  }
  const seen = new Set();
  return contributions.map((entry, index) => {
    if (entry === null || typeof entry !== "object") {
      throw new ProvenanceError(`${where} 贡献[${index}] 必须是对象`, {
        code: "EVIDENCE_PROVENANCE_CONTRIBUTION",
      });
    }
    const aspect = entry.aspect;
    if (!Object.values(CONTRIBUTION_ASPECTS).includes(aspect)) {
      throw new ProvenanceError(
        `${where} 贡献[${index}] 的 aspect 无效：${String(aspect)}（允许 judgment / evidence / suggestion）`,
        { code: "EVIDENCE_PROVENANCE_CONTRIBUTION", target: aspect }
      );
    }
    if (seen.has(aspect)) {
      throw new ProvenanceError(`${where} 贡献重复覆盖 ${aspect}，必须合并为单条`, {
        code: "EVIDENCE_PROVENANCE_CONTRIBUTION",
      });
    }
    seen.add(aspect);
    return {
      aspect,
      model: entry.model,
      version: entry.version,
      source: entry.source,
      verified: entry.verified === true,
      evidence: entry.evidence,
      note: entry.note,
    };
  });
}

/** 不抛错的声明校验，供只读校验命令逐项汇报。 */
export function checkProvenanceClaim(input) {
  try {
    const claim = buildProvenanceClaim(input);
    return { valid: true, claim, problems: [] };
  } catch (failure) {
    const message = failure instanceof Error ? failure.message : String(failure);
    return {
      valid: false,
      claim: null,
      problems: [
        {
          code: failure instanceof ProvenanceError ? failure.code : "EVIDENCE_PROVENANCE",
          message,
        },
      ],
    };
  }
}

/**
 * 解析并核验一组条目及其覆盖感知的模型来源。这是覆盖一致继承与逐项归属的
 * 确定性入口：
 *
 * 优先级（由具体到抽象）：
 *   1. 条目贡献（contribution）：同一条目由多个模型实质贡献时逐维度归属，
 *      统一标注不继承（覆盖不一致）；
 *   2. 条目级标注（item）：仅覆盖该条目；
 *   3. 文档级标注（document）：仅覆盖该文档；
 *   4. 轮次级标注（run）：声明整轮统一标注，覆盖整轮范围。
 *
 * 只有覆盖范围包含目标实体时才允许继承；更具体的标注优先；统一标注（文档级、
 * 轮次级）与更具体的标注矛盾时记入 unified.mismatches，特别标注不覆盖该实体。
 *
 * @param {object} input
 * @param {string} input.runId 审阅轮次。
 * @param {Array<{itemId: string, document: string, contributions?: Array}>} input.items
 * @param {object} [input.labels] 标注来源。
 *   labels.run / labels.documents[key] / labels.items[itemId] 为声明对象
 *   （含 model / version / source / verification / coverage / evidence / note）。
 * @returns {object} 解析结果：{ runId, items, unified, sourceGaps, models }。
 */
export function resolveProvenance({ runId, items = [], labels = {} } = {}) {
  const run = normalizeRunId(runId);
  if (!Array.isArray(items)) {
    throw new ProvenanceError("items 必须是数组", {
      code: "EVIDENCE_PROVENANCE_INPUT",
      target: items,
    });
  }
  if (labels === null || typeof labels !== "object" || Array.isArray(labels)) {
    throw new ProvenanceError("labels 必须是对象", {
      code: "EVIDENCE_PROVENANCE_INPUT",
      target: labels,
    });
  }

  const normalizedItems = items.map((item, index) => {
    if (item === null || typeof item !== "object") {
      throw new ProvenanceError(`items[${index}] 必须是对象`, {
        code: "EVIDENCE_PROVENANCE_INPUT",
      });
    }
    return {
      itemId: normalizeItemId(item.itemId),
      document: normalizeDocumentRef(item.document),
      contributions: normalizeContributions(item.contributions, `条目 ${String(item.itemId)}`),
    };
  });

  // 归一化各层级标注。item 级强制覆盖自身条目；document 级强制覆盖该文档；
  // run 级未声明覆盖时视为声明覆盖整轮（all），由 unified 核验是否一致。
  const buildLevelClaim = (level, claim, fallbackCoverage) => {
    const { coverage, ...rest } = claim ?? {};
    return buildProvenanceClaim({ level, coverage: coverage ?? fallbackCoverage, ...rest });
  };
  const runClaim =
    labels.run === undefined || labels.run === null
      ? null
      : buildLevelClaim(PROVENANCE_LEVELS.run, labels.run, { all: true });
  const documentLabels = new Map();
  for (const [document, claim] of Object.entries(labels.documents ?? {})) {
    const normalized = normalizeDocumentRef(document);
    documentLabels.set(
      normalized,
      buildLevelClaim(PROVENANCE_LEVELS.document, claim, { documents: [normalized] })
    );
  }
  const itemLabels = new Map();
  for (const [itemId, claim] of Object.entries(labels.items ?? {})) {
    const normalized = normalizeItemId(itemId);
    itemLabels.set(
      normalized,
      buildLevelClaim(PROVENANCE_LEVELS.item, claim, { items: [normalized] })
    );
  }

  const mismatches = [];
  const resolvedItems = [];

  for (const item of normalizedItems) {
    const gaps = [];
    const contributionRecords = item.contributions.map((entry) =>
      verifyModelSource({
        model: entry.model,
        version: entry.version,
        source: entry.source,
        verified: entry.verified,
        evidence: entry.evidence,
        note: entry.note,
      })
    );
    for (const record of contributionRecords) {
      for (const problem of record.problems) {
        gaps.push(problem.code);
      }
    }

    const distinctModels = new Set(
      contributionRecords.map((record) => record.model).filter(Boolean)
    );
    const distinctPairs = new Set(
      contributionRecords.map((record) => `${record.model ?? ""}@${record.verification}`)
    );
    const mixed =
      contributionRecords.length > 1 && (distinctModels.size > 1 || distinctPairs.size > 1);

    // 逐级查找可继承标注（更具体者优先）。
    const candidates = [
      { label: itemLabels.get(item.itemId) ?? null, level: PROVENANCE_LEVELS.item },
      { label: documentLabels.get(item.document) ?? null, level: PROVENANCE_LEVELS.document },
      { label: runClaim, level: PROVENANCE_LEVELS.run },
    ];
    let attribution = null;
    for (const candidate of candidates) {
      if (!candidate.label) {
        continue;
      }
      if (!isCoveredByLabel(candidate.label, item)) {
        mismatches.push({
          itemId: item.itemId,
          document: item.document,
          level: candidate.level,
          reason: "coverage-mismatch",
          message: `${candidate.level} 级标注未覆盖该实体，统一标注不继承`,
        });
        continue;
      }
      attribution = candidate;
      break;
    }

    // 逐项有效标注：贡献级归属优先；无贡献时继承最具体且覆盖一致的层级标注。
    let effective;
    let inherited = false;
    if (contributionRecords.length > 0) {
      const allVerified = contributionRecords.every(
        (record) => record.verification === VERIFICATION_STATUS.verified
      );
      const anyModel = distinctModels.size === 1 ? [...distinctModels][0] : null;
      const anySource =
        contributionRecords.length === 1
          ? contributionRecords[0].source
          : MODEL_SOURCE_KINDS.unknown;
      effective = Object.freeze({
        model: anyModel,
        version: contributionRecords.length === 1 ? contributionRecords[0].version : null,
        source: anySource,
        verification: allVerified ? VERIFICATION_STATUS.verified : VERIFICATION_STATUS.unverified,
        level: PROVENANCE_LEVELS.contribution,
        inherited: false,
        coverageConsistent: attribution ? isCoveredByLabel(attribution.label, item) : false,
        reason: mixed ? "同一条目由多个模型实质贡献，按贡献维度归属" : "按条目贡献维度归属",
      });
    } else if (attribution) {
      const stripped = stripLabelForInheritance(attribution.label);
      effective = Object.freeze({
        ...stripped,
        level: attribution.level,
        inherited: attribution.level !== PROVENANCE_LEVELS.item,
        coverageConsistent: true,
        reason: null,
      });
      inherited = effective.inherited;
      if (effective.verification === VERIFICATION_STATUS.unverified) {
        gaps.push(PROVENANCE_GAPS.unverified);
      } else if (effective.verification === VERIFICATION_STATUS.unknown) {
        gaps.push(PROVENANCE_GAPS.unknown);
      }
    } else {
      effective = Object.freeze({
        model: null,
        version: null,
        source: MODEL_SOURCE_KINDS.unknown,
        verification: VERIFICATION_STATUS.unknown,
        level: null,
        inherited: false,
        coverageConsistent: false,
        reason: "没有覆盖该实体的模型来源标注",
      });
      gaps.push(PROVENANCE_GAPS.unknown);
    }

    resolvedItems.push(
      Object.freeze({
        itemId: item.itemId,
        document: item.document,
        effective,
        inherited,
        mixed,
        contributionModels: contributionRecords.map((record) => record.model),
        sourceGaps: [...new Set(gaps)],
      })
    );
  }

  // 统一标注核验：run 级标注声明整轮统一来源时，须覆盖全部实体且无更具体的
  // 矛盾标注、无混合贡献条目，才算覆盖一致。未声明 run 级标注时视为无统一标注
  // 可核验（不算覆盖不一致）。
  let unifiedConsistent = runClaim === null;
  const unifiedMismatches = [];
  if (runClaim) {
    unifiedConsistent = true;
    for (const item of normalizedItems) {
      const issues = [];
      if (!isCoveredByLabel(runClaim, item)) {
        issues.push({
          itemId: item.itemId,
          document: item.document,
          reason: "coverage-mismatch",
          message: "run 级统一标注未覆盖该实体",
        });
      }
      const ownLabel = itemLabels.get(item.itemId) ?? documentLabels.get(item.document) ?? null;
      if (ownLabel && ownLabel.model !== runClaim.model) {
        issues.push({
          itemId: item.itemId,
          document: item.document,
          reason: "conflicting-label",
          message: `存在更具体的模型来源标注（${String(ownLabel.model)}），与 run 级 ${String(runClaim.model)} 不一致`,
        });
      }
      if (
        item.contributions.length > 0 &&
        new Set(item.contributions.map((entry) => entry.model).filter(Boolean)).size > 1
      ) {
        issues.push({
          itemId: item.itemId,
          document: item.document,
          reason: "mixed-contributions",
          message: "该条目由多个模型实质贡献，无法继承单一统一标注",
        });
      }
      for (const issue of issues) {
        unifiedConsistent = false;
        unifiedMismatches.push(issue);
      }
    }
  }

  const models = modelStatistics(
    resolvedItems.map((item) => ({
      model: item.effective.model,
      verification: item.effective.verification,
    }))
  );
  const sourceGaps = [...new Set(resolvedItems.flatMap((item) => item.sourceGaps))].sort();

  return Object.freeze({
    runId: run,
    items: resolvedItems,
    unified: Object.freeze({
      applicable: runClaim !== null,
      label: runClaim !== null ? stripLabelForInheritance(runClaim) : null,
      coverageConsistent: unifiedConsistent,
      mismatches: Object.freeze(unifiedMismatches),
      retained: runClaim !== null,
    }),
    sourceGaps: Object.freeze(sourceGaps),
    models,
    mismatches: Object.freeze(mismatches),
  });
}

/**
 * 模型表现统计（FR-025：来源未核验的结果不计入具体模型的表现统计）。
 * 只统计验证状态为 verified 且具备模型标识的记录为已确认；unverified 与
 * unknown 分别计数但不确定到具体模型。
 *
 * @param {Array<{model: (string|null), verification: string}>} records
 * @returns {{byModel: object, confirmedCount: number, unverifiedCount: number, unknownCount: number}}
 */
export function modelStatistics(records) {
  if (!Array.isArray(records)) {
    throw new ProvenanceError("records 必须是数组", {
      code: "EVIDENCE_PROVENANCE_STATS",
      target: records,
    });
  }
  const byModel = Object.create(null);
  let confirmedCount = 0;
  let unverifiedCount = 0;
  let unknownCount = 0;
  for (const record of records) {
    if (record === null || typeof record !== "object") {
      continue;
    }
    const model =
      typeof record.model === "string" && record.model.trim() !== "" ? record.model : null;
    const status = record.verification;
    if (status === VERIFICATION_STATUS.verified && model) {
      byModel[model] = (byModel[model] ?? 0) + 1;
      confirmedCount += 1;
    } else if (status === VERIFICATION_STATUS.unverified) {
      unverifiedCount += 1;
    } else {
      unknownCount += 1;
    }
  }
  const sorted = Object.fromEntries(
    Object.keys(byModel)
      .sort()
      .map((key) => [key, byModel[key]])
  );
  return { byModel: sorted, confirmedCount, unverifiedCount, unknownCount };
}

/** 已确认（verified）且具备标识的模型列表，排序后返回。 */
export function confirmedModelIds(records) {
  const { byModel } = modelStatistics(records);
  return Object.keys(byModel);
}

/** 已确认模型的去重数量。 */
export function confirmedModelCount(records) {
  return confirmedModelIds(records).length;
}
