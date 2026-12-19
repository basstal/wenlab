// src/review/evidence-attribution.mjs — T024（003-retain-case-evidence）案例归因。
//
// 本模块从同一份案例证据确定应修订的位置（US2 / FR-006~FR-008 / SC-002），
// 是对 evidence-cases.mjs（T023）建立的案例证据做归因的只读派生模块：
//   - 核对归因来源与实际启用规范（FR-005/FR-007）：实际启用的 L1–L3、路由与
//     技能登记是否可核对（appliedRulesVerified）、当时启用条文是否已允许该写法
//     （ruleAllows）、项目 L3 登记是否可核对（l3Registered）。关键输入无法核对时
//     标记缺项（missingInfo）并保持开放，不自动写规范；
//   - 记录根因、修订目标与范围（FR-006）：attributeCase 返回根因对应的修订目标
//     （修订文件）、修订模式（正文 content / 适用范围或登记 scope）与影响范围
//     （受影响文章类型），以及选择依据与预期行为；
//   - 六类落点分支（SC-002）：L1 提升（跨类型要求）、L2 类型增量（单一类型）、
//     L3 项目要求（含未登记 L3 的 scope 落点）、路由修订、技能修订、仅当次上下文
//     （context-only → 无需持久修订）；
//   - 冲突待裁定或已裁定未落实时保持开放（FR-008）：保留冲突各方依据与待裁定
//     事项；未裁定/未落实的变更不自动写规范，状态为 open、无落点；
//   - 需求变更后仍可追溯先前决定（FR-004）：caseId 稳定，先前决定逐字保留于
//     priorDecisions，同一决定重复提交不复制。
//
// 本模块只计算归因决定，不修改、不写入任何规范/路由/技能文档；落点只是给维护者
// 与后续修订（T025）的建议位置。仅使用 Node.js 标准库与本仓库既有模块
// （evidence-identity.mjs 的案例身份约束），不引入新依赖。
//
// 契约依据（specs/003-retain-case-evidence/）：spec.md FR-006~FR-008、FR-011、
// FR-029、SC-002 与 data-model.md「案例」「变更决策」实体；tests/
// test-review-attribution.mjs 中的 attributeCaseReference 锁定归因口径（T022），
// 本模块的 attributeCase 与契约参考保持一致，T024 契约场景据此转绿。
//
// 输入形态（等价案例证据）：每条证据自包含归因维度输入（见 fixture
// tests/fixtures/review-evidence/attribution-cases.json 的 evidence 结构），
// 由对账链路（T025）从案例记录与规范差异观察构建；本模块的 attributeCase
// 不做文件访问，只做确定性计算。
//
// T014（US2）新增批次目录归因入口 attributeBatchCases / findBatchAttributions：
// 只从批次目录的 work.md、trace.md、reconcile.json 与 cases/（经
// evidence-cases 的 readBatchEvidenceContext / collectCasesFromBatch 读取，
// 所有读取目标都位于批次目录之内，不读取 acceptance/）生成或查找归因，并把
// 归因决定直接绑定批次 reconcile.json 中的 commit SHA。
//
// 无新增依赖说明：attributeCase 仍是纯计算，不访问文件；批次入口复用仓库既有
// 模块（evidence-cases），evidence-cases 不 import 本模块，reconcile → cases →
// attribution 链路无循环依赖。案例记录形态由 normalizeCaseRecord（T023）负责，
// 归因输入由调用方按本模块文档化的字段构建。

import path from "node:path";
import { normalizeCaseId } from "./evidence-identity.mjs";
import { collectCasesFromBatch, readBatchEvidenceContext } from "./evidence-cases.mjs";

/** 归因决定结构版本。 */
export const ATTRIBUTION_SCHEMA = "review-evidence-attribution/v1";

/** 归因决定状态（data-model.md「案例」状态约束与 FR-011）。 */
export const ATTRIBUTION_STATUS = Object.freeze({
  /** 可给出持久修订落点。 */
  landed: "landed",
  /** 缺信息或冲突待裁定/未落实，保持开放，不自动写规范。 */
  open: "open",
  /** 仅当次上下文，无需持久修订（FR-029）。 */
  noRevisionNeeded: "no-revision-needed",
});

/** 持久修订落点的层级/类别（SC-002 六类中的五类落点）。 */
export const LANDING_KINDS = Object.freeze({
  /** 符合 L1 提升条件的跨类型要求（FR-006）。 */
  l1: "l1",
  /** 单一文章类型增量（FR-006）。 */
  l2: "l2",
  /** 项目特有要求或项目 L3 适用范围（FR-006/FR-007）。 */
  l3: "l3",
  /** 文章类型路由登记缺少应启用的规范（FR-007/US2 场景 1）。 */
  route: "route",
  /** 条文和登记正确但技能判错类型、漏加载、忽略例外或缺少证据核验（FR-007/US2 场景 2）。 */
  skill: "skill",
});

/** 落点修订模式：正文修订或适用范围/登记修订。 */
export const LANDING_MODES = Object.freeze({
  /** 修订规范/路由/技能正文（content）。 */
  content: "content",
  /** 修正适用范围或登记（项目 L3 未登记、超出声明范围时指向登记，不直接写正文）。 */
  scope: "scope",
});

/** 根因类别（归因输入的关键判别输入）。 */
export const ROOT_CAUSES = Object.freeze({
  /** 条文缺口：当时启用条文不允许该写法（可来自跨类型、单一类型或项目特有）。 */
  ruleGap: "rule-gap",
  /** 路由登记错误：适用类型判对但启用登记缺少应加载的 L1/L2。 */
  routeRegistration: "route-registration",
  /** 技能执行问题：条文和登记正确但技能判错类型、漏加载、忽略例外或缺少证据核验。 */
  skillExecution: "skill-execution",
  /** 项目 L3 适用范围问题：对象超出项目 L3 声明适用范围。 */
  l3Scope: "l3-scope",
  /** 仅当次上下文：仅有当次信息缺失或表达偏好，无需持久修订。 */
  contextOnly: "context-only",
});

/** 开放原因（状态为 open 时的可核查原因；FR-011/FR-008）。 */
export const OPEN_REASONS = Object.freeze({
  /** 归因来源无法核对或判别输入缺失，保持开放（FR-005/FR-011）。 */
  missingEvidence: "missing-evidence",
  /** 规范冲突未裁定，保持待裁定（FR-008）。 */
  conflictPending: "conflict-pending",
  /** 冲突已裁定但未落实，保持开放（FR-008）。 */
  adjudicationNotImplemented: "adjudication-not-implemented",
});

/** 修订目标文件（持久落点的权威登记，与仓库实际路径一致）。 */
export const ATTRIBUTION_TARGETS = Object.freeze({
  /** 职责匹配的 L1 规范：通用写作规范为跨类型基座 L1。 */
  l1: "docs/rules/l1/通用写作规范.md",
  /** 文章类型路由（L1 引用与加载顺序的权威入口）。 */
  route: "docs/文章类型路由.md",
  /** 审阅技能（wenlab-docs-audit）。 */
  skill: ".agents/skills/wenlab-docs-audit/SKILL.md",
  /** 项目 L3 登记（目标仓库 `.wenlab/l3.yaml`）。 */
  l3Registration: ".wenlab/l3.yaml",
});

/** 单一文章类型增量 → 对应 L2 规范目标（与 docs/文章类型路由.md 的 L2 表一致）。 */
const L2_TARGET_BY_TYPE = Object.freeze({
  "AGENTS.md": "docs/rules/l2/AGENTSmd写作规范.md",
  README: "docs/rules/l2/READMEmd写作规范.md",
  当前状态文档: "docs/rules/l2/当前状态文档写作规范.md",
  剪藏: "docs/rules/l2/剪藏写作规范.md",
  学习笔记: "docs/rules/l2/学习笔记写作规范.md",
  "游戏攻略-游戏内容实录": "docs/rules/l2/游戏攻略-游戏内容实录写作规范.md",
  技术踩坑: "docs/rules/l2/技术踩坑写作规范.md",
  运维实践与实践记录: "docs/rules/l2/运维实践与实践记录写作规范.md",
});

/** 技能执行问题的正确判定描述（US2 场景 2 / FR-007）。 */
const SKILL_BEHAVIOR_TEXT = Object.freeze({
  "wrong-type": "按正确文章类型装载并应用规范（现行按错误类型判定）",
  "missed-load": "按文章类型路由加载并应用全部应启用的 L1/L2",
  "missed-exception": "应用既有条文规定的例外，不误判该写法",
  "evidence-unverified": "对引用原文与版本做证据核验，无法核实的标注缺失",
});

/** 归因输入或决定的结构错误。 */
export class EvidenceAttributionError extends Error {
  constructor(message, options = {}) {
    super(message, { cause: options.cause });
    this.name = "EvidenceAttributionError";
    this.code = options.code ?? "EVIDENCE_ATTRIBUTION";
    this.target = options.target;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 内部基元
// ─────────────────────────────────────────────────────────────────────────────

/** 单一文章类型增量 → L2 目标；未登记类型按约定命名回退为「类型写作规范」。 */
function l2Target(articleType) {
  return L2_TARGET_BY_TYPE[articleType] ?? `docs/rules/l2/${articleType}写作规范.md`;
}

/** 技能根因的正确判定描述；未知行为回退为通用表述。 */
function skillBehaviorText(behavior) {
  return SKILL_BEHAVIOR_TEXT[behavior] ?? "按既有条文与正确文章类型执行审阅";
}

/** 输出文本单行化（换行合并、首尾去空、限制长度），供字段值使用。 */
function singleLine(value, maxLength = 600) {
  const text = String(value ?? "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/\s*\n\s*/g, "；")
    .replace(/[；;]{2,}/g, "；")
    .trim();
  return text.length > maxLength ? `${text.slice(0, maxLength)}…` : text;
}

/**
 * 构造「条文修订类」落点（L1 提升 / L2 类型增量 / L3 项目要求）。
 * 统一记录修订目标、影响范围、预期行为与选择依据（FR-006）。
 */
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

/** 归一化后的归因输入（只读视图，供内部使用）。 */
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

// ─────────────────────────────────────────────────────────────────────────────
// 归因来源核对（FR-005/FR-007）
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 核对归因来源并累积缺项清单（不抛错，只读）。
 *
 * 实际启用的 L1–L3、路由与技能登记以及条文判别输入无法核对时，逐项记录缺项，
 * 由 attributeCase 转成 missing-evidence 开放原因 —— 缺项时绝不自动写规范。
 */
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

// ─────────────────────────────────────────────────────────────────────────────
// 主入口
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 从一条案例证据计算归因决定（确定性、只读）。
 *
 * 输出决定对象字段（契约口径与 tests/test-review-attribution.mjs 的
 * attributeCaseReference 一致）：
 *   - caseId            ：归一化的案例身份（稳定，需求变更后仍可追溯）；
 *   - status            ：landed（可落点）/ open（缺信息或冲突未落实）/ no-revision-needed；
 *   - openReasons       ：开放原因数组（missing-evidence / conflict-pending /
 *                          adjudication-not-implemented），空数组表示可落点；
 *   - landing           ：落点对象（无落点时为 null）——修订目标 kind/mode/target、
 *                         影响范围 affectedTypes、适用范围 scopeDescription、
 *                         预期行为 expectedBehavior 与选择依据 basis；
 *   - missingInfo       ：归因来源核对出的缺项清单；
 *   - conflictParties / pendingAdjudication：冲突各方依据与待裁定/落实事项；
 *   - priorDecisions    ：先前决定逐字保留（需求变更后仍可追溯，重复提交不复制）；
 *   - requirementChanged / normVersion / noRevisionBasis：需求/规范变化与无需
 *                         持久修订的依据。
 *
 * 本函数不写任何规范文档：落点只是建议位置，是否写回由维护者/后续修订决定；
 * 冲突未裁定或已裁定未落实时状态保持 open。
 *
 * @param {object} rawEvidence 等价案例证据（字段见 fixtures/attribution-cases.json）。
 * @returns {object} 归因决定（含 schema）。
 * @throws {EvidenceAttributionError} 输入缺失或 caseId 非法时。
 */
export function attributeCase(rawEvidence) {
  const input = normalizeInput(rawEvidence);

  const missingInfo = collectMissingInfo(input);
  const openReasons = [];
  const pendingAdjudication = [];

  // 冲突裁定（FR-008）：未裁定或已裁定未落实时保持开放，保留各方依据与待办。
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
          // 符合 L1 提升条件的跨类型要求归入职责匹配的 L1（FR-006）。
          landing = ruledLanding(
            LANDING_KINDS.l1,
            LANDING_MODES.content,
            ATTRIBUTION_TARGETS.l1,
            null,
            input.articleType
          );
        } else if (input.projectSpecific) {
          if (input.l3Registered === false) {
            // 项目特有但未登记 L3：先登记适用范围，不直接写正文（FR-007）。
            landing = ruledLanding(
              LANDING_KINDS.l3,
              LANDING_MODES.scope,
              ATTRIBUTION_TARGETS.l3Registration,
              "项目 L3 未登记：需先登记项目特有要求或声明适用范围，不直接写正文",
              input.articleType
            );
          } else {
            // 项目 L3 登记在案：落点指向项目 L3 条文（FR-006）。
            landing = ruledLanding(
              LANDING_KINDS.l3,
              LANDING_MODES.content,
              ATTRIBUTION_TARGETS.l3Registration,
              "项目 L3 登记在案，落点指向项目 L3 条文",
              input.articleType
            );
          }
        } else {
          // 单一文章类型增量归入 L2（FR-006）。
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
        // 类型正确但启用登记错误（US2 场景 1 / FR-007）。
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
        // 条文和登记正确但技能判错类型、漏加载、忽略例外或缺少证据核验（US2 场景 2 / FR-007）。
        landing = {
          kind: LANDING_KINDS.skill,
          mode: LANDING_MODES.content,
          target: ATTRIBUTION_TARGETS.skill,
          affectedTypes: [input.articleType],
          scopeDescription: `修订审阅行为（影响文章类型「${input.articleType}」的审阅判定）`,
          expectedBehavior: `正确判定：${skillBehaviorText(input.skillBehavior)}`,
          basis: [
            "当时启用条文允许该写法（ruleAllows=true）",
            "docs/文章类型路由.md（已装载规范）",
            "wenlab-docs-audit 技能加载与证据核验步骤",
          ],
        };
        break;
      }
      case ROOT_CAUSES.l3Scope: {
        // 项目 L3 适用范围问题（FR-007）：对象超出声明范围时先修正适用范围/登记。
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
        // 仅当次上下文（US2 场景 5 / FR-029）：无需持久修订，不产生落点。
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

// ─────────────────────────────────────────────────────────────────────────────
// 结果格式化（供命令入口与调试输出）
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 把归因决定格式化为一行可定位摘要（供命令输出，不写文件）。
 * @param {object} decision attributeCase 的返回值。
 * @returns {string} 单行摘要。
 */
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

// ─────────────────────────────────────────────────────────────────────────────
// 批次目录归因（T014 / US2）：从批次目录生成或查找归因
// ─────────────────────────────────────────────────────────────────────────────
//
// attributeCase 是纯计算入口；批次目录入口 attributeBatchCases /
// findBatchAttributions 只从批次目录的 work.md、trace.md、reconcile.json 与
// cases/ 读取证据（经 evidence-cases 的 readBatchEvidenceContext /
// collectCasesFromBatch，所有读取目标都位于批次目录之内），不再读取
// acceptance/ 接收或例外记录。每条归因决定直接绑定批次 reconcile.json
// 中的 commit SHA（含 reviewCommit），并返回证据来源清点。

/** 案例草稿「影响范围」「历史规范」标签名（与 evidence-cases 渲染口径一致）。 */
const DRAFT_LABEL_SCOPE = "影响范围";
const DRAFT_LABEL_NORMS = "历史规范";

/** 案例草稿「影响范围」标签中「规范/技能类：」段的前缀。 */
const DRAFT_SCOPE_RULE_PREFIX = "规范/技能类：";

/** 从案例草稿「影响范围」标签文本提取规范/技能/路由类文档路径。 */
function scopeRuleDocsFromDraft(scopeLabel) {
  const label = String(scopeLabel ?? "");
  const segmentIndex = label.indexOf(DRAFT_SCOPE_RULE_PREFIX);
  if (segmentIndex < 0) {
    return [];
  }
  return label
    .slice(segmentIndex + DRAFT_SCOPE_RULE_PREFIX.length)
    .split(/[、；;]/)
    .map((part) => part.trim())
    .filter((part) => part !== "" && !part.startsWith("（") && !part.endsWith("）"));
}

/** 从案例草稿「历史规范」「影响范围」标签推导文章类型。 */
function articleTypeFromDraft(normsLabel, scopeLabel) {
  const norms = String(normsLabel ?? "");
  const labeled = norms.match(/文章类型：([^\s；;、]+)/);
  if (labeled) {
    return labeled[1].trim();
  }
  const document = String(scopeLabel ?? "").match(/被审文档：([^\s；;、]+)/);
  if (document) {
    const base = document[1].trim().split("/").pop().replace(/\.md$/i, "");
    if (base !== "") {
      return base;
    }
  }
  return "AGENTS.md";
}

/**
 * 从批次归因证据中的规范/技能/路由文档路径推导根因与判别输入。
 * 优先级：技能路径 > 路由登记 > L1 > L2 > L3/项目登记；无规则文档时按
 * 仅当次上下文（无需持久修订）。多条路径命中时取最能区分落点的类别。
 */
function rootCauseFromRuleDocs(ruleDocs) {
  const docs = Array.isArray(ruleDocs) ? [...ruleDocs] : [];
  if (docs.some((doc) => /\.agents\/skills\//i.test(doc))) {
    return { rootCause: ROOT_CAUSES.skillExecution, ruleAllows: true };
  }
  if (docs.some((doc) => /docs\/文章类型路由\.md$/i.test(doc))) {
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

/** 从 reconcile.json 各事件的 candidateCases 收集已记录归因（权威查找路径）。 */
function storedAttributionsFromReconcile(reconcile) {
  const stored = new Map();
  if (reconcile === null || typeof reconcile !== "object") {
    return stored;
  }
  for (const event of Array.isArray(reconcile.Events) ? reconcile.Events : []) {
    for (const candidate of Array.isArray(event?.candidateCases) ? event.candidateCases : []) {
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

/**
 * 从批次案例记录与案例草稿文本推导 attributeCase 的等价归因证据（T014）。
 *
 * 结构化字段优先（record.impactScope.ruleDocs / historicalNorms.articleType，
 * 来自 reconcile.json 事件的条目）；草稿派生记录缺少结构时回退到案例草稿的
 * 「影响范围」「历史规范」标签文本。调用方可用 options.evidenceOverrides /
 * options.evidenceFor 覆盖判别输入（如 l3-scope 的 inScope=false、冲突未裁定
 * 的 conflict、信息不足的 appliedRulesVerified=false），从而支持规范冲突未
 * 裁定与信息不足保持开放的批次归因。
 */
function batchEvidenceFor({ record, draftParsed, override }) {
  const recordRuleDocs = ((record?.impactScope?.ruleDocs ?? []) || []).filter(
    (doc) => typeof doc === "string" && doc.trim() !== ""
  );
  const labels = draftParsed?.labels ?? {};
  const ruleDocs =
    recordRuleDocs.length > 0 ? recordRuleDocs : scopeRuleDocsFromDraft(labels[DRAFT_LABEL_SCOPE]);
  const articleType =
    typeof record?.historicalNorms?.articleType === "string" &&
    record.historicalNorms.articleType.trim() !== ""
      ? record.historicalNorms.articleType.trim()
      : articleTypeFromDraft(labels[DRAFT_LABEL_NORMS], labels[DRAFT_LABEL_SCOPE]);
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

/**
 * 从批次目录生成归因决定（T014）。
 *
 * 只读取批次目录内的 work.md、trace.md、reconcile.json 与 cases/；案例记录
 * 来自批次目录 cases/（与 reconcile.json 事件），归因决定按案例逐条生成或按
 * reconcile.json 已记录归因查找，并直接绑定 reconcile.json 的 commit SHA。
 *
 * 规则：
 *   - reconcile.json 已为某 caseId 记录归因（事件 candidateCases.attribution）
 *     时，查找并原样复用该归因（source=reconcile-attribution）；
 *   - 未记录时，从批次记录与案例草稿文本推导等价证据并调用 attributeCase
 *     （source=batch-derived），保持六类落点、冲突未裁定与信息不足的口径；
 *   - options.evidenceOverrides / options.evidenceFor 可覆盖/补充判别输入；
 *   - 所有文件读取都发生在批次目录之内（work.md / trace.md / reconcile.json /
 *     cases/），不会读取批次目录之外的文件。
 *
 * @param {string} batchDir 批次目录（工作稿路径的父目录）。
 * @param {object} [options]
 * @param {string[]} [options.caseIds] 只归因这些 caseId。
 * @param {object} [options.evidenceOverrides] caseId → 归因证据覆盖片段。
 * @param {Function} [options.evidenceFor] (record, draftParsed) → 归因证据补充片段。
 * @returns {Promise<object>} { schema, batchDir, runId, commitSha, reviewCommit,
 *           commitBound, sources, decisions }。
 */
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
  const decisions = [];

  for (const record of records) {
    if (desired && !desired.has(record.caseId)) {
      continue;
    }
    const draftParsed =
      (context.caseDrafts ?? []).find(
        (draft) => draft.parsed !== null && draft.parsed.caseId === record.caseId
      )?.parsed ?? null;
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
      const override =
        overrides[record.caseId] ?? (evidenceFor ? evidenceFor(record, draftParsed) : null);
      try {
        decision = attributeCase(batchEvidenceFor({ record, draftParsed, override }));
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
      cases: context.caseDrafts.length,
      caseFiles: context.caseDrafts.map((draft) => draft.relativePath),
    },
    decisions,
  };
}

/**
 * 在批次目录中查找归因决定（T014）。
 *
 * 先经 attributeBatchCases 生成/查找本批次全部归因，再按查询字段过滤：
 * caseId（精确）、runId（精确）、status（landed / open / no-revision-needed）、
 * landingKind（l1 / l2 / l3 / route / skill）、commitSha（批次对账 SHA）。命中项
 * 保留 matchedBy 与实际批次绑定（commitSha）。
 *
 * @param {string} batchDir 批次目录。
 * @param {object} [query] 查询字段（见上）。
 * @param {object} [options] 透传给 attributeBatchCases 的选项。
 * @returns {Promise<Array<object>>} 按 caseId 排序的命中项。
 */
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
