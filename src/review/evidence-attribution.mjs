import path from "node:path";
import { repoRoot } from "../core/audit-runtime.mjs";
import {
  ARTICLE_TYPE_ROUTES_FILE,
  loadArticleTypeRoutes,
  matchArticleTypeRoute,
} from "../context/article-type-routes.mjs";
import { normalizeCaseId } from "./evidence-identity.mjs";
import { collectCasesFromBatch, readBatchEvidenceContext } from "./evidence-cases.mjs";

export const ATTRIBUTION_SCHEMA = "review-evidence-attribution/v1";

export const ATTRIBUTION_STATUS = Object.freeze({
  landed: "landed",
  open: "open",
  noRevisionNeeded: "no-revision-needed",
});

export const LANDING_KINDS = Object.freeze({
  l1: "l1",
  l2: "l2",
  l3: "l3",
  route: "route",
  skill: "skill",
});

export const LANDING_MODES = Object.freeze({
  content: "content",
  scope: "scope",
});

export const ROOT_CAUSES = Object.freeze({
  ruleGap: "rule-gap",
  routeRegistration: "route-registration",
  skillExecution: "skill-execution",
  l3Scope: "l3-scope",
  contextOnly: "context-only",
});

export const OPEN_REASONS = Object.freeze({
  missingEvidence: "missing-evidence",
  conflictPending: "conflict-pending",
  adjudicationNotImplemented: "adjudication-not-implemented",
});

export const ATTRIBUTION_TARGETS = Object.freeze({
  l1: "docs/rules/l1/通用写作规范.md",
  route: `docs/${ARTICLE_TYPE_ROUTES_FILE}`,
  skill: ".agents/skills/wenlab-docs-audit/SKILL.md",
  l3Registration: ".wenlab/l3.yaml",
});

let cachedRoutes = null;

async function ensureRouteCache() {
  if (cachedRoutes === null) {
    cachedRoutes = await loadArticleTypeRoutes(
      path.join(repoRoot, "docs", ARTICLE_TYPE_ROUTES_FILE),
      repoRoot
    );
  }
  return cachedRoutes;
}

const SKILL_BEHAVIOR_TEXT = Object.freeze({
  "wrong-type": "按正确文章类型装载并应用规范（现行按错误类型判定）",
  "missed-load": "按文章类型路由加载并应用全部应启用的 L1/L2",
  "missed-exception": "应用既有条文规定的例外，不误判该写法",
  "evidence-unverified": "对引用原文与版本做证据核验，无法核实的标注缺失",
});

export class EvidenceAttributionError extends Error {
  constructor(message, options = {}) {
    super(message, { cause: options.cause });
    this.name = "EvidenceAttributionError";
    this.code = options.code ?? "EVIDENCE_ATTRIBUTION";
    this.target = options.target;
  }
}

function l2Target(articleType) {
  if (!Array.isArray(cachedRoutes)) {
    throw new EvidenceAttributionError("归因前必须先加载文章类型路由表", {
      code: "EVIDENCE_ATTRIBUTION_ROUTES",
    });
  }
  try {
    const route = matchArticleTypeRoute(cachedRoutes, articleType);
    return route.l2Relative ?? ATTRIBUTION_TARGETS.route;
  } catch {
    return ATTRIBUTION_TARGETS.route;
  }
}

function skillBehaviorText(behavior) {
  return SKILL_BEHAVIOR_TEXT[behavior] ?? "按既有条文与正确文章类型执行审阅";
}

function singleLine(value, maxLength = 600) {
  const text = String(value ?? "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/\s*\n\s*/g, "；")
    .replace(/[；;]{2,}/g, "；")
    .trim();
  return text.length > maxLength ? `${text.slice(0, maxLength)}…` : text;
}

function ruledLanding(kind, mode, target, scopeOverride, articleType) {
  return {
    kind,
    mode,
    target,
    affectedTypes: [articleType],
    scopeDescription: scopeOverride ?? `修订规范条文（影响文章类型「${articleType}」的写作判定）`,
    expectedBehavior: "新增或修订条文，使该写法被规范明确允许或禁止",
    basis: [
      target,
      kind === "l1"
        ? "符合 L1 提升条件的跨类型要求"
        : kind === "l3"
          ? "项目特有要求（项目 L3 登记在案）"
          : "单一文章类型增量",
    ],
  };
}

function normalizeInput(rawEvidence) {
  if (rawEvidence === null || typeof rawEvidence !== "object" || Array.isArray(rawEvidence)) {
    throw new EvidenceAttributionError("归因证据必须是对象（等价案例证据）", {
      code: "EVIDENCE_ATTRIBUTION_INPUT",
      target: rawEvidence,
    });
  }
  const caseId = String(rawEvidence.caseId ?? "").trim();
  if (caseId === "") {
    throw new EvidenceAttributionError("归因证据缺少 caseId，无法归因", {
      code: "EVIDENCE_ATTRIBUTION_INPUT",
      target: rawEvidence,
    });
  }
  const conflict = rawEvidence.conflict;
  return {
    caseId: normalizeCaseId(caseId),
    articleType: singleLine(rawEvidence.articleType ?? "", 200),
    rootCause: typeof rawEvidence.rootCause === "string" ? rawEvidence.rootCause : "",
    crossType: rawEvidence.crossType === true,
    projectSpecific: rawEvidence.projectSpecific === true,
    l3Registered: typeof rawEvidence.l3Registered === "boolean" ? rawEvidence.l3Registered : null,
    inScope: typeof rawEvidence.inScope === "boolean" ? rawEvidence.inScope : null,
    ruleAllows: typeof rawEvidence.ruleAllows === "boolean" ? rawEvidence.ruleAllows : null,
    skillBehavior:
      rawEvidence.skillBehavior === null || rawEvidence.skillBehavior === undefined
        ? null
        : String(rawEvidence.skillBehavior),
    routeTypeCorrect: rawEvidence.routeTypeCorrect === true,
    routeMissing: rawEvidence.routeMissing === true,
    appliedRulesVerified:
      typeof rawEvidence.appliedRulesVerified === "boolean"
        ? rawEvidence.appliedRulesVerified
        : null,
    missingInfo: Array.isArray(rawEvidence.missingInfo)
      ? rawEvidence.missingInfo.map((entry) => singleLine(entry, 400))
      : [],
    conflict:
      conflict && typeof conflict === "object" && !Array.isArray(conflict)
        ? {
            parties: Array.isArray(conflict.parties)
              ? conflict.parties.map((entry) => singleLine(entry, 300))
              : [],
            adjudicated: conflict.adjudicated === true,
            implemented: conflict.implemented === true,
          }
        : null,
    requirementChanged: rawEvidence.requirementChanged === true,
    normVersion: typeof rawEvidence.normVersion === "string" ? rawEvidence.normVersion : null,
    pastDecisions: Array.isArray(rawEvidence.pastDecisions)
      ? rawEvidence.pastDecisions.map((decision) => ({ ...decision }))
      : [],
  };
}

function collectMissingInfo(input) {
  const missingInfo = [];
  if (input.appliedRulesVerified === false) {
    missingInfo.push("实际启用的 L1–L3、路由与技能登记无法核对");
  }
  if (
    (input.rootCause === ROOT_CAUSES.ruleGap || input.rootCause === ROOT_CAUSES.skillExecution) &&
    input.ruleAllows === null
  ) {
    missingInfo.push("无法核对当时启用条文是否已允许该写法（条文缺口与技能执行无法区分）");
  }
  if (
    input.rootCause === ROOT_CAUSES.ruleGap &&
    input.projectSpecific === true &&
    input.l3Registered === null
  ) {
    missingInfo.push("无法核对项目 L3 登记（项目特有要求的落点无法确定）");
  }
  if (input.rootCause === ROOT_CAUSES.l3Scope && input.l3Registered === null) {
    missingInfo.push("无法核对项目 L3 登记与适用范围");
  }
  return missingInfo;
}

export function attributeCase(rawEvidence) {
  const input = normalizeInput(rawEvidence);

  const missingInfo = collectMissingInfo(input);
  const openReasons = [];
  const pendingAdjudication = [];

  if (input.conflict) {
    if (!input.conflict.adjudicated) {
      openReasons.push(OPEN_REASONS.conflictPending);
      pendingAdjudication.push("裁定冲突各方适用依据并记录待裁定事项");
    } else if (!input.conflict.implemented) {
      openReasons.push(OPEN_REASONS.adjudicationNotImplemented);
      pendingAdjudication.push("将已裁定变更落实到共享规范/技能/路由后再核验关闭");
    }
  }
  if (missingInfo.length > 0) {
    openReasons.push(OPEN_REASONS.missingEvidence);
  }

  let status = ATTRIBUTION_STATUS.landed;
  let landing = null;

  if (openReasons.length === 0) {
    switch (input.rootCause) {
      case ROOT_CAUSES.ruleGap: {
        if (input.crossType) {
          landing = ruledLanding(
            LANDING_KINDS.l1,
            LANDING_MODES.content,
            ATTRIBUTION_TARGETS.l1,
            null,
            input.articleType
          );
        } else if (input.projectSpecific) {
          if (input.l3Registered === false) {
            landing = ruledLanding(
              LANDING_KINDS.l3,
              LANDING_MODES.scope,
              ATTRIBUTION_TARGETS.l3Registration,
              "项目 L3 未登记：需先登记项目特有要求或声明适用范围，不直接写正文",
              input.articleType
            );
          } else {
            landing = ruledLanding(
              LANDING_KINDS.l3,
              LANDING_MODES.content,
              ATTRIBUTION_TARGETS.l3Registration,
              "项目 L3 登记在案，落点指向项目 L3 条文",
              input.articleType
            );
          }
        } else {
          landing = ruledLanding(
            LANDING_KINDS.l2,
            LANDING_MODES.content,
            l2Target(input.articleType),
            null,
            input.articleType
          );
        }
        break;
      }
      case ROOT_CAUSES.routeRegistration: {
        if (input.routeTypeCorrect && input.routeMissing) {
          landing = {
            kind: LANDING_KINDS.route,
            mode: LANDING_MODES.content,
            target: ATTRIBUTION_TARGETS.route,
            affectedTypes: [input.articleType],
            scopeDescription: `为受影响类型「${input.articleType}」加载应有的 L1/L2 规范`,
            expectedBehavior: "修订文章类型路由登记，使该类型加载本应启用的规范",
            basis: [ATTRIBUTION_TARGETS.route, l2Target(input.articleType), ATTRIBUTION_TARGETS.l1],
          };
        } else {
          missingInfo.push("归因输入不一致：路由登记与类型判断无法同时为真");
          openReasons.push(OPEN_REASONS.missingEvidence);
        }
        break;
      }
      case ROOT_CAUSES.skillExecution: {
        landing = {
          kind: LANDING_KINDS.skill,
          mode: LANDING_MODES.content,
          target: ATTRIBUTION_TARGETS.skill,
          affectedTypes: [input.articleType],
          scopeDescription: `修订审阅行为（影响文章类型「${input.articleType}」的审阅判定）`,
          expectedBehavior: `正确判定：${skillBehaviorText(input.skillBehavior)}`,
          basis: [
            "当时启用条文允许该写法（ruleAllows=true）",
            "docs/文章类型路由.csv（已装载规范）",
            "wenlab-docs-audit 技能加载与证据核验步骤",
          ],
        };
        break;
      }
      case ROOT_CAUSES.l3Scope: {
        landing = {
          kind: LANDING_KINDS.l3,
          mode: LANDING_MODES.scope,
          target: ATTRIBUTION_TARGETS.l3Registration,
          affectedTypes: [input.articleType],
          scopeDescription:
            input.inScope === false
              ? `对象「${input.articleType}」超出项目 L3 声明适用范围：先修正适用范围/登记，不直接写正文`
              : "核对并修正项目 L3 适用范围声明",
          expectedBehavior: "项目 L3 仅在其声明适用范围内启用",
          basis: [ATTRIBUTION_TARGETS.l3Registration, "docs/rules/l1/通用写作规范.md"],
        };
        break;
      }
      case ROOT_CAUSES.contextOnly: {
        status = ATTRIBUTION_STATUS.noRevisionNeeded;
        break;
      }
      default: {
        missingInfo.push(`未知根因类别：${String(input.rootCause)}`);
        openReasons.push(OPEN_REASONS.missingEvidence);
      }
    }
  }

  if (openReasons.length > 0) {
    status = ATTRIBUTION_STATUS.open;
    landing = null;
  }

  return {
    schema: ATTRIBUTION_SCHEMA,
    caseId: input.caseId,
    status,
    openReasons,
    landing,
    missingInfo,
    conflictParties: input.conflict ? [...input.conflict.parties] : [],
    pendingAdjudication,
    priorDecisions: input.pastDecisions.map((decision) => ({ ...decision })),
    requirementChanged: input.requirementChanged,
    normVersion: input.normVersion,
    noRevisionBasis:
      input.rootCause === ROOT_CAUSES.contextOnly
        ? ["仅当次上下文的事实更新或表达偏好，无需持久修订或回归价值"]
        : [],
  };
}

export function formatAttributionDecision(decision) {
  const landing = decision?.landing ?? null;
  return [
    `case ${decision?.caseId ?? "?"}`,
    `status=${decision?.status ?? "?"}`,
    landing ? `landing=${landing.kind}/${landing.mode}@${landing.target}` : "landing=null",
    `open=${(decision?.openReasons ?? []).join(",") || "none"}`,
    `missing=${(decision?.missingInfo ?? []).length}`,
  ].join(" ");
}

function rootCauseFromRuleDocs(ruleDocs) {
  const docs = Array.isArray(ruleDocs) ? [...ruleDocs] : [];
  if (docs.some((doc) => /\.agents\/skills\//i.test(doc))) {
    return { rootCause: ROOT_CAUSES.skillExecution, ruleAllows: true };
  }
  if (docs.some((doc) => /docs\/文章类型路由\.csv$/i.test(doc))) {
    return {
      rootCause: ROOT_CAUSES.routeRegistration,
      routeTypeCorrect: true,
      routeMissing: true,
    };
  }
  if (docs.some((doc) => /docs\/rules\/l1\//i.test(doc))) {
    return { rootCause: ROOT_CAUSES.ruleGap, crossType: true, ruleAllows: false };
  }
  if (docs.some((doc) => /docs\/rules\/l2\//i.test(doc))) {
    return { rootCause: ROOT_CAUSES.ruleGap, ruleAllows: false };
  }
  if (docs.some((doc) => /\.wenlab\/l3\.yaml$/i.test(doc) || /docs\/rules\/l3\//i.test(doc))) {
    return {
      rootCause: ROOT_CAUSES.ruleGap,
      projectSpecific: true,
      l3Registered: true,
      ruleAllows: false,
    };
  }
  return { rootCause: ROOT_CAUSES.contextOnly };
}

function storedAttributionsFromReconcile(reconcile) {
  const stored = new Map();
  if (reconcile === null || typeof reconcile !== "object") {
    return stored;
  }
  const candidateLists = [
    ...(Array.isArray(reconcile.candidateCases) ? [reconcile.candidateCases] : []),
    ...(Array.isArray(reconcile.Events)
      ? reconcile.Events.map((event) =>
          Array.isArray(event?.candidateCases) ? event.candidateCases : []
        )
      : []),
  ];
  for (const candidates of candidateLists) {
    for (const candidate of candidates) {
      if (!candidate || typeof candidate !== "object") {
        continue;
      }
      const caseId = typeof candidate.caseId === "string" ? candidate.caseId.trim() : "";
      if (caseId === "" || !candidate.attribution || typeof candidate.attribution !== "object") {
        continue;
      }
      stored.set(caseId, candidate.attribution);
    }
  }
  return stored;
}

function batchEvidenceFor({ record, override }) {
  const ruleDocs = ((record?.impactScope?.ruleDocs ?? []) || []).filter(
    (doc) => typeof doc === "string" && doc.trim() !== ""
  );
  const articleType =
    typeof record?.historicalNorms?.articleType === "string" &&
    record.historicalNorms.articleType.trim() !== ""
      ? record.historicalNorms.articleType.trim()
      : "AGENTS.md";
  const evidence = {
    caseId: typeof record?.caseId === "string" ? record.caseId : "attribution",
    articleType,
    rootCause: "",
    crossType: false,
    projectSpecific: false,
    l3Registered: null,
    inScope: null,
    ruleAllows: null,
    skillBehavior: null,
    routeTypeCorrect: false,
    routeMissing: false,
    appliedRulesVerified: record?.historicalNorms?.available === true ? true : null,
    missingInfo: [],
    ...rootCauseFromRuleDocs(ruleDocs),
  };
  if (override && typeof override === "object") {
    Object.assign(evidence, override);
  }
  return evidence;
}

export async function attributeBatchCases(batchDir, options = {}) {
  if (typeof batchDir !== "string" || batchDir.trim() === "") {
    throw new EvidenceAttributionError("批次目录必须显式提供且非空", {
      code: "EVIDENCE_ATTRIBUTION_BATCH_DIR",
    });
  }
  const base = path.resolve(batchDir);
  const context = await readBatchEvidenceContext(base);
  const records = await collectCasesFromBatch(base);
  const desired =
    Array.isArray(options.caseIds) && options.caseIds.length > 0 ? new Set(options.caseIds) : null;
  const overrides =
    options.evidenceOverrides && typeof options.evidenceOverrides === "object"
      ? options.evidenceOverrides
      : {};
  const evidenceFor = typeof options.evidenceFor === "function" ? options.evidenceFor : null;
  const stored = storedAttributionsFromReconcile(context.reconcile);
  await ensureRouteCache();
  const decisions = [];

  for (const record of records) {
    if (desired && !desired.has(record.caseId)) {
      continue;
    }
    const storedDecision = stored.get(record.caseId) ?? null;
    let decision;
    let source;
    if (storedDecision) {
      decision = {
        schema: ATTRIBUTION_SCHEMA,
        caseId: record.caseId,
        status: storedDecision.status,
        openReasons: [
          ...(Array.isArray(storedDecision.openReasons) ? storedDecision.openReasons : []),
        ],
        landing:
          storedDecision.landing && typeof storedDecision.landing === "object"
            ? {
                ...storedDecision.landing,
                affectedTypes: Array.isArray(storedDecision.landing.affectedTypes)
                  ? [...storedDecision.landing.affectedTypes]
                  : [],
              }
            : null,
        missingInfo: [
          ...(Array.isArray(storedDecision.missingInfo) ? storedDecision.missingInfo : []),
        ],
        conflictParties: [],
        pendingAdjudication: [],
        priorDecisions: [],
        requirementChanged: false,
        normVersion:
          typeof storedDecision.normVersion === "string" ? storedDecision.normVersion : null,
        noRevisionBasis:
          storedDecision.status === ATTRIBUTION_STATUS.noRevisionNeeded
            ? ["reconcile.json 已记录无需持久修订归因（批次内可直接复核）"]
            : [],
        attributionSource: "reconcile-attribution",
      };
      source = "reconcile-attribution";
    } else {
      const override = overrides[record.caseId] ?? (evidenceFor ? evidenceFor(record) : null);
      try {
        decision = attributeCase(batchEvidenceFor({ record, override }));
        decision.attributionSource = "batch-derived";
        source = "batch-derived";
      } catch {
        decision = null;
        source = "derivation-failed";
      }
    }
    decisions.push({
      caseId: record.caseId,
      record,
      decision,
      source,
      commitSha: context.commitSha,
      reviewCommit: context.reviewCommit,
      commitBound: context.commitSha !== null,
    });
  }
  decisions.sort((a, b) => (a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : 0));

  return {
    schema: ATTRIBUTION_SCHEMA,
    batchDir: base,
    runId: context.runId,
    commitSha: context.commitSha,
    reviewCommit: context.reviewCommit,
    commitBound: context.commitSha !== null,
    sources: {
      work: context.work !== null,
      trace: context.trace !== null,
      reconcile: context.reconcile !== null,
    },
    decisions,
  };
}

export async function findBatchAttributions(batchDir, query = {}, options = {}) {
  const result = await attributeBatchCases(batchDir, options);
  const q = {
    caseId: String(query?.caseId ?? "").trim(),
    runId: String(query?.runId ?? "").trim(),
    status: String(query?.status ?? "").trim(),
    landingKind: String(query?.landingKind ?? "").trim(),
    commitSha: String(query?.commitSha ?? "").trim(),
  };
  const hasQuery = Object.values(q).some((value) => value !== "");
  const hits = [];
  for (const entry of result.decisions) {
    const matchedBy = [];
    if (q.caseId !== "" && entry.caseId === q.caseId) {
      matchedBy.push("caseId");
    }
    if (q.runId !== "" && result.runId === q.runId) {
      matchedBy.push("runId");
    }
    if (q.status !== "" && entry.decision && entry.decision.status === q.status) {
      matchedBy.push("status");
    }
    if (q.landingKind !== "" && entry.decision?.landing?.kind === q.landingKind) {
      matchedBy.push("landingKind");
    }
    if (q.commitSha !== "" && entry.commitSha === q.commitSha) {
      matchedBy.push("commitSha");
    }
    if (!hasQuery || matchedBy.length > 0) {
      hits.push({ ...entry, matchedBy });
    }
  }
  hits.sort((a, b) => (a.caseId < b.caseId ? -1 : a.caseId > b.caseId ? 1 : 0));
  return hits;
}
