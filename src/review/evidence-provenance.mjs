import { normalizeItemId, normalizeRunId } from "./evidence-identity.mjs";

export const PROVENANCE_LEVELS = Object.freeze({
  run: "run",
  document: "document",
  item: "item",
  contribution: "contribution",
});

export const MODEL_SOURCE_KINDS = Object.freeze({
  dispatchRecord: "dispatch-record",
  runtimeRecord: "runtime-record",
  modelSelfReport: "model-self-report",
  unknown: "unknown",
});

export const VERIFICATION_STATUS = Object.freeze({
  verified: "verified",
  unverified: "unverified",
  unknown: "unknown",
});

export const CONTRIBUTION_ASPECTS = Object.freeze({
  judgment: "judgment",
  evidence: "evidence",
  suggestion: "suggestion",
});

export const UNKNOWN_MODEL_LABEL = "未知模型";

const MODEL_SOURCE_STATUS_RE = /未审阅|未核验|待核验|已核验|实际运行|派发记录|模型自述|运行记录/u;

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

export function normalizeModelSourceLabel(text) {
  const raw = String(text ?? "").trim();
  if (raw === "" || raw === UNKNOWN_MODEL_LABEL) {
    return UNKNOWN_MODEL_LABEL;
  }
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
  body = body
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[，,\s]+|[，,\s]+$/g, "");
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

export const PROVENANCE_GAPS = Object.freeze({
  unverified: "model-source-unverified",
  unknown: "model-source-unknown",
  coverageMismatch: "model-coverage-mismatch",
});

export class ProvenanceError extends Error {
  constructor(message, options = {}) {
    super(message, { cause: options.cause });
    this.name = "ProvenanceError";
    this.code = options.code ?? "EVIDENCE_PROVENANCE";
    this.target = options.target;
  }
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

export function normalizeVersion(value) {
  return normalizeOptionalText(value, "模型版本", 128);
}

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

  return { model, version: null, source, verification, raw };
}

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

export function confirmedModelIds(records) {
  const { byModel } = modelStatistics(records);
  return Object.keys(byModel);
}

export function confirmedModelCount(records) {
  return confirmedModelIds(records).length;
}
