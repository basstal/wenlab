// src/review/evidence-acceptance.mjs — T017/T018（规范迭代案例与证据留存）正式报告与受控变更接收，
// 及项目既有授权例外记录的核验、逾期与补核跟踪。
//
// 本模块实现 accept 命令的核心：对一份「正式报告」（kind=report）或「受控变更」
// （kind=change）候选做版本绑定与逐项核验，写接收记录。契约依据
// （specs/003-retain-case-evidence/）：
//   - contracts/review-evidence-cli.md「accept」行与退出码 0/1/2、例外、重复提交、
//     并发提交与文件摘要绑定语义；
//   - contracts/review-markdown.md 的正式产物与人工处置字段；
//   - spec.md FR-026～FR-029、SC-005/SC-010/SC-011 / data-model.md「接收与例外记录」
//     （目标对象、对账起点、候选内容摘要与范围；批准仅适用于指定版本；例外接收
//     仍表示对账未完成；补核保留历史）；
//   - tests/test-review-acceptance.mjs（T008）固化的输出契约：接收记录写入
//     <root>/acceptance/<候选 sha256>.json，字段 status / reconciled / candidate /
//     models / sourceGaps / pending / confirmedFalsePositives / confirmedFalseNegatives /
//     exception / overdue。
//
// 行为口径：
//   - 候选版本绑定：重新检查候选文件并计算 SHA-256，与对账记录的候选摘要比对；
//     摘要不一致（校验后改写）且未按新版本重新对账时拒绝用旧校验放行（退出码 1）。
//   - 逐项处置：纯排版需可复核理由；重复、确认误报、确认漏报须关联案例；暂缓必须
//     保持待处理；正文已修复/删除/批量标注单独不足以作为无需立案依据。确认误报与
//     漏报分别计入清单。暂缓/待补项不阻断接收，进入 pending 名单。
//   - 模型来源：逐项核对实际模型来源核验状态；未核验/未知计为可见缺口，不计入已
//     确认模型统计（FR-025）。
//   - 输出配对：候选产物须引用目标对象（被审文档/变更对象），防止把别的产物当作
//     本对象接收。
//   - 例外接收：仅在缺口可见且具备有效批准（授权维护者、目标对象与版本匹配、
//     待补项含责任人与期限）时放行，status=exception-accepted 且 reconciled=false
//     （对账未完成，不产生验证通过或案例关闭）。已存在的例外记录在补核时保留原
//     批准字段并追加 reVerification 历史；逾期仅由未解决待补项判定。
//   - 每次落盘绑定候选摘要：失败的接收不新建、不覆盖该摘要的接收记录；同一轮次、
//     同一输入、同一证据重复提交时复用结果，不新增、不改写。
//
// 退出码（供 T019 命令入口映射，与 contracts/review-evidence-cli.md 一致）：
//   0 = 常规接收或有效例外接收，接收记录已写入/复用；
//   1 = 实质处置缺口、对账起点不符、范围或模型来源缺口无有效例外、候选版本已
//       变化、例外未获授权或只对别的版本生效，无法常规接收（不写记录）；
//   2 = 输入、配置或执行错误（上下文/例外不可解析、字段结构无效、读取失败），
//       保留旧状态（不写记录）。
//
// 仅使用 Node.js 标准库与本仓库既有模块（证据摘要口径复用 evidence-store）。
//
// T018（本文件内）：项目既有授权例外渠道的核验与跟踪。例外记录由项目现有授权
// 渠道产生（批准对象、精确版本、申请人、批准人与批准时间、放行理由、待补项、
// 补核责任人与期限），本模块在接收时核对指定版本、批准人和时间、理由、待补项、
// 责任人和期限：
//   - validateExceptionRecord 校验记录完整性（结构级，失败为输入/配置错误，退出码 2）：
//     指定目标对象与版本、批准人、批准时间（须为有效时间）、放行理由、待补项
//     及每项的责任人（responsible）与期限（deadline，须为有效时间）；
//   - exceptionApplicability 核验授权与版本绑定（放行级，失败按未获有效例外处理，
//     退出码 1）：批准人须在项目授权维护者名单内，且例外只对其指定对象与精确版本
//     生效，其他版本不得沿用。
// 逾期由未解决待补项的期限判定，补核按实际待接收版本复核并保留原批准与补核历史；
// 例外接收仍表示对账未完成（reconciled=false）。本模块的接收记录结构与退出码语义
// 保持不变。
//
// T025（本文件内，依赖 T024 归因）：核验规范、路由及技能变更对应的案例、影响范围
// 或可复核的无需立案理由（FR-027「规范类变更另须记录影响范围、执行修订的依据，
// 以及所关联的案例或无需新建案例的理由」）：
//   - 识别规范类变更：受控变更条目目标（location/id）或接收目标对象为规范/技能/
//     模板/路由类路径（docs/rules/、.agents/skills/、templates/、
//     docs/文章类型路由.md、docs/规范候选条文审查要点.md）时按规范类变更对待；
//   - 逐项核验：非待处理（pended）的规范类变更必须满足以下之一——
//       · 关联案例（caseRef）且上下文记录了影响范围（scope.impact），可选地经
//         evidence-attribution 重算归因以复核影响范围（attributionEvidence 提供时）；
//       · 记录可复核的无需立案理由（disposition=no-case 且 reason 非空）；
//    未达到时作为可见缺口（rule-change-no-rationale / rule-change-no-impact-scope /
//    rule-change-attribution-open），常规接收失败，须走例外；暂缓项保持待处理不阻断；
//   - 目标对象本身为规范类文件时同样须有逐项处置或影响范围，不能只靠范围声明通过。
// 现有 report/change 契约行为与输出字段保持不变；本模块仅通过 evidence-attribution
// 引入归因影响范围复核，不新增依赖。

import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

import { PROVENANCE_GAPS } from "./evidence-provenance.mjs";
import { attributeCase } from "./evidence-attribution.mjs";

/** 接收记录结构版本。 */
export const ACCEPTANCE_SCHEMA = "review-evidence-acceptance/v1";
/** 接收记录存放子目录（<root>/acceptance/）。 */
export const ACCEPTANCE_DIR = "acceptance";

/** 常规接收与例外接收的状态取值（T008 输出契约固化）。 */
export const ACCEPTANCE_STATUS = Object.freeze({
  accepted: "accepted",
  exceptionAccepted: "exception-accepted",
});

/** 接收对象种类：正式报告或受控变更。 */
export const ACCEPT_KINDS = Object.freeze(["report", "change"]);

/** 记录内稳定缺口码（sourceGaps；沿用 provenance 的稳定码并补充接收专用码）。 */
export const ACCEPTANCE_GAPS = Object.freeze({
  ...PROVENANCE_GAPS,
  auditScopeGap: "audit-scope-gap",
  unexplainedDiff: "unexplained-diff",
  outputPairing: "output-pairing-mismatch",
  reconciliationIncomplete: "reconciliation-incomplete",
  deferredNotPending: "deferred-not-pending",
  noCaseNoReason: "no-case-no-reason",
  duplicateNoCase: "duplicate-no-case",
  confirmationNoCase: "confirmation-no-case",
  // T025（FR-027）：规范类变更未关联案例且未记录可复核的无需立案理由。
  ruleChangeNoRationale: "rule-change-no-rationale",
  // T025（FR-027）：规范类变更已关联案例但未记录影响范围。
  ruleChangeNoImpactScope: "rule-change-no-impact-scope",
  // T025（FR-027）：规范类变更的归因影响范围无法复核（evidence-attribution 保持开放）。
  ruleChangeAttributionOpen: "rule-change-attribution-open",
});

/** 规范/技能/模板类路径（规范类变更判定口径，与 evidence-reconcile 一致）。 */
const RULE_PATH_RE =
  /^(docs\/rules\/|\.agents\/skills\/|templates\/|docs\/文章类型路由\.md|docs\/规范候选条文审查要点\.md)/i;

/** 本模块的输入、配置或结构错误。 */
export class AcceptanceError extends Error {
  constructor(message, options = {}) {
    super(message, { cause: options.cause });
    this.name = "AcceptanceError";
    this.code = options.code ?? "EVIDENCE_ACCEPTANCE";
    this.target = options.target;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 通用基元
// ─────────────────────────────────────────────────────────────────────────────

/** 计算字符串的 SHA-256（小写十六进制，与 evidence-store.versionOf 同口径）。 */
function sha256Hex(data) {
  return createHash("sha256").update(data).digest("hex");
}

/** 从对象中按候选键名取值（兼容大小写混用与空值）。 */
function pick(obj, keys) {
  if (obj === null || typeof obj !== "object") {
    return undefined;
  }
  for (const key of keys) {
    const value = obj[key];
    if (value !== undefined && value !== null) {
      return value;
    }
  }
  return undefined;
}

/** 读取 JSON 文件；解析失败抛错（BOM 剥离）。 */
async function readJsonFile(filePath) {
  const buffer = await fs.readFile(filePath);
  return { bytes: buffer, data: JSON.parse(buffer.toString("utf8").replace(/^\uFEFF/, "")) };
}

/** 归一化字符串列表：去空白、去空、去重、排序。 */
function normalizeList(value) {
  if (!Array.isArray(value)) {
    return [];
  }
  return [...new Set(value.map((entry) => String(entry ?? "").trim()).filter((entry) => entry !== ""))];
}

/**
 * 归一化 change 接收上下文的影响范围（scope.impact，T025，FR-027）。
 * 结构为 { documents[], affectedTypes[], description, attributionEvidence? }；
 * 任意字段缺失或非对象时回退为空结构，不抛错。attributionEvidence 为可选的
 * evidence-attribution 归因证据对象，用于重算影响范围以复核落点。
 */
function normalizeImpact(value) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return { documents: [], affectedTypes: [], description: "", attributionEvidence: null };
  }
  const evidence = pick(value, ["AttributionEvidence", "attributionEvidence"]);
  return {
    documents: normalizeList(pick(value, ["Documents", "documents"])),
    affectedTypes: normalizeList(pick(value, ["AffectedTypes", "affectedTypes"])),
    description: String(pick(value, ["Description", "description"]) ?? "").trim(),
    attributionEvidence:
      evidence !== null && typeof evidence === "object" && !Array.isArray(evidence)
        ? evidence
        : null,
  };
}

/**
 * 规范化 JSON 序列化：对象键排序、无多余空白。用于「同一输入」的语义身份，
 * 使同一逻辑内容的上下文/例外（无论文件缩进或键顺序差异）重复提交时复用已保存结果。
 */
function canonicalJson(value) {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
}

/** 目标对象引用归一化（用于同一对象比较）。 */
function normalizeObjectRef(value) {
  return String(value ?? "")
    .trim()
    .replace(/^\.\//, "")
    .replace(/\\/g, "/")
    .replace(/\/+$/, "");
}

/** 同目录临时文件 + 原子重命名：目标路径只出现完整内容。 */
async function atomicWrite(target, text) {
  await fs.mkdir(path.dirname(target), { recursive: true });
  const temporary = path.join(
    path.dirname(target),
    `.${path.basename(target)}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`
  );
  try {
    await fs.writeFile(temporary, Buffer.from(text, "utf8"));
    await fs.rename(temporary, target);
  } catch (failure) {
    try {
      await fs.unlink(temporary);
    } catch {
      // 临时文件可能尚未创建或已被清理。
    }
    throw failure;
  }
}

/** 读取已存在的接收记录；不存在或解析失败返回 null。 */
async function readRecord(recordPath) {
  try {
    const buffer = await fs.readFile(recordPath);
    return JSON.parse(buffer.toString("utf8").replace(/^\uFEFF/, ""));
  } catch {
    return null;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 上下文归一化
// ─────────────────────────────────────────────────────────────────────────────

/** 归一化 report 接收上下文（结构无效抛错）。 */
function normalizeReportContext(context, rawText) {
  const target = context.target ?? {};
  const scope = context.scope ?? {};
  const reconciliation = context.reconciliation ?? {};
  const items = Array.isArray(context.items) ? context.items : [];
  return {
    kind: "report",
    runId: String(pick(context, ["RunId", "runId"]) ?? "").trim(),
    target: {
      object: normalizeObjectRef(pick(target, ["Object", "object", "Document", "document"])),
      version: String(pick(target, ["Version", "version"]) ?? "").trim(),
    },
    scope: {
      declared: normalizeList(pick(scope, ["Declared", "declared"])),
      audited: normalizeList(pick(scope, ["Audited", "audited"])),
      pendingDocuments: normalizeList(pick(scope, ["PendingDocuments", "pendingDocuments"])),
    },
    reconciliation: {
      baselineVersion: String(
        pick(reconciliation, ["BaselineVersion", "baselineVersion"]) ?? ""
      ).trim(),
      candidateDigest: String(
        pick(reconciliation, ["CandidateDigest", "candidateDigest"]) ?? ""
      ).trim(),
      complete: pick(reconciliation, ["Complete", "complete"]) === true,
    },
    authorizedMaintainers: normalizeList(
      pick(context, ["AuthorizedMaintainers", "authorizedMaintainers"])
    ),
    models: {
      confirmed: normalizeList(pick(context.models ?? {}, ["Confirmed", "confirmed"])),
    },
    items: items
      .filter((item) => item !== null && typeof item === "object")
      .map((item) => ({
        itemId: String(pick(item, ["ItemId", "itemId"]) ?? "").trim(),
        humanReview: String(pick(item, ["HumanReview", "humanReview"]) ?? "").trim(),
        disposition: String(pick(item, ["Disposition", "disposition"]) ?? "").trim(),
        caseRef: pick(item, ["CaseRef", "caseRef"]) ?? null,
        pending: pick(item, ["Pending", "pending"]) === true,
        modelSource: {
          model: pick(item.modelSource ?? {}, ["Model", "model"]) ?? null,
          verified: pick(item.modelSource ?? {}, ["Verified", "verified"]) === true,
          status: String(pick(item.modelSource ?? {}, ["Status", "status"]) ?? "").trim(),
        },
      })),
    rawText,
  };
}

/** 归一化 change 接收上下文（结构无效抛错）。 */
function normalizeChangeContext(context, rawText) {
  const target = context.target ?? {};
  const baseline = context.baseline ?? {};
  const candidate = context.candidate ?? {};
  const scope = context.scope ?? {};
  const changes = Array.isArray(context.changes) ? context.changes : [];
  return {
    kind: "change",
    runId: String(pick(context, ["RunId", "runId"]) ?? "").trim(),
    target: {
      object: normalizeObjectRef(pick(target, ["Object", "object"])),
      version: String(pick(target, ["Version", "version"]) ?? "").trim(),
    },
    baseline: {
      version: String(pick(baseline, ["Version", "version"]) ?? "").trim(),
    },
    candidate: {
      version: String(pick(candidate, ["Version", "version"]) ?? "").trim(),
      digest: String(pick(candidate, ["Digest", "digest"]) ?? "").trim(),
    },
    scope: {
      declared: normalizeList(pick(scope, ["Declared", "declared"])),
      coveredByReview: pick(scope, ["CoveredByReview", "coveredByReview"]) === true,
      unexplainedDiff: normalizeList(pick(scope, ["UnexplainedDiff", "unexplainedDiff"])),
      impact: normalizeImpact(pick(scope, ["Impact", "impact"])),
    },
    authorizedMaintainers: normalizeList(
      pick(context, ["AuthorizedMaintainers", "authorizedMaintainers"])
    ),
    changes: changes
      .filter((entry) => entry !== null && typeof entry === "object")
      .map((entry) => ({
        id: String(pick(entry, ["Id", "id"]) ?? "").trim(),
        location: String(pick(entry, ["Location", "location"]) ?? "").trim(),
        type: String(pick(entry, ["Type", "type"]) ?? "").trim(),
        disposition: String(pick(entry, ["Disposition", "disposition"]) ?? "").trim(),
        reason: pick(entry, ["Reason", "reason"]) ?? null,
        caseRef: pick(entry, ["CaseRef", "caseRef"]) ?? null,
        pending: pick(entry, ["Pending", "pending"]) === true,
        note: pick(entry, ["Note", "note"]) ?? null,
      })),
    rawText,
  };
}

/** 归一化例外记录（结构无效抛错，见 validateExceptionRecord）。 */
function normalizeException(exception) {
  if (exception === null || typeof exception !== "object" || Array.isArray(exception)) {
    throw new AcceptanceError("例外记录必须是对象", { code: "EVIDENCE_ACCEPTANCE_EXCEPTION" });
  }
  const target = exception.target ?? {};
  const pending = Array.isArray(exception.pending) ? exception.pending : [];
  return {
    target: {
      object: normalizeObjectRef(pick(target, ["Object", "object"])),
      version: String(pick(target, ["Version", "version"]) ?? "").trim(),
      scope: normalizeList(pick(target, ["Scope", "scope"])),
    },
    requester: String(pick(exception, ["Requester", "requester"]) ?? "").trim(),
    approver: String(pick(exception, ["Approver", "approver"]) ?? "").trim(),
    approvedAt: String(pick(exception, ["ApprovedAt", "approvedAt"]) ?? "").trim(),
    reason: String(pick(exception, ["Reason", "reason"]) ?? "").trim(),
    pending: pending
      .filter((entry) => entry !== null && typeof entry === "object")
      .map((entry) => ({
        itemId: String(pick(entry, ["ItemId", "itemId"]) ?? "").trim(),
        responsible: String(pick(entry, ["Responsible", "responsible"]) ?? "").trim(),
        deadline: String(pick(entry, ["Deadline", "deadline"]) ?? "").trim(),
        note: String(pick(entry, ["Note", "note"]) ?? "").trim(),
      })),
    reVerification: Array.isArray(exception.reVerification) ? exception.reVerification : [],
  };
}

/** 值是否为可解析的时间（无效时间会使批准与逾期判定不可靠）。 */
function isValidDateTime(value) {
  if (typeof value !== "string" || value.trim() === "") {
    return false;
  }
  const parsed = new Date(value);
  return !Number.isNaN(parsed.getTime());
}

/**
 * 例外记录的结构校验（T018：项目既有授权例外记录的字段完整性校验入口）。
 * 按 FR-028 与 data-model.md「接收与例外记录」核对指定目标对象与版本、批准人、
 * 批准时间（须为有效时间）、放行理由、待补项及每项的责任人与期限（须为有效时间）。
 * 结构无效返回 { ok:false, problems }（输入/配置错误，退出码 2）；只校验结构与
 * 字段有效性，不校验授权与版本适用性（见 exceptionApplicability，放行级退出码 1）。
 */
export function validateExceptionRecord(exception) {
  try {
    const normalized = normalizeException(exception);
    const problems = [];
    if (normalized.target.object === "") {
      problems.push("例外缺少 target.object");
    }
    if (normalized.target.version === "") {
      problems.push("例外缺少 target.version（例外只对其指定版本生效）");
    }
    if (normalized.approver === "") {
      problems.push("例外缺少批准人 approver");
    }
    if (normalized.approvedAt === "") {
      problems.push("例外缺少批准时间 approvedAt");
    } else if (!isValidDateTime(normalized.approvedAt)) {
      problems.push("例外批准时间 approvedAt 不是有效时间");
    }
    if (normalized.reason === "") {
      problems.push("例外缺少放行理由 reason");
    }
    for (let index = 0; index < normalized.pending.length; index += 1) {
      const entry = normalized.pending[index];
      if (entry.itemId === "") {
        problems.push(`例外待补项[${index}] 缺少 itemId`);
      }
      if (entry.responsible === "") {
        problems.push(`例外待补项[${index}] 缺少补核责任人 responsible`);
      }
      if (entry.deadline === "") {
        problems.push(`例外待补项[${index}] 缺少期限 deadline`);
      } else if (!isValidDateTime(entry.deadline)) {
        problems.push(`例外待补项[${index}] 期限 deadline 不是有效时间`);
      }
    }
    return { ok: problems.length === 0, exception: normalized, problems };
  } catch (failure) {
    const message = failure instanceof Error ? failure.message : String(failure);
    return { ok: false, exception: null, problems: [`例外记录无效：${message}`] };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 版本绑定与逐项核验
// ─────────────────────────────────────────────────────────────────────────────

/** 目标对象是否可配对（候选文本包含对象引用或其 basename）。 */
function pairsWithTarget(candidateText, targetObject) {
  const text = String(candidateText ?? "");
  const normalized = normalizeObjectRef(targetObject);
  if (normalized === "") {
    return true;
  }
  if (text.includes(normalized)) {
    return true;
  }
  const base = normalized.split("/").pop();
  return base !== "" && text.includes(base);
}

/** 候选文本中出现的文档类引用（.md/.txt/.json/.mjs 等）。 */
const DOCUMENT_TOKEN_RE = /(?:^|[^\w])([A-Za-z0-9_\\/.-]+\.(?:md|txt|markdown|json|mjs|yaml|yml))(?=$|[^\w])/g;

/**
 * 输出配对判定：候选未引用目标对象时，仅当候选明确引用了另外的文档对象才判为
 * 不配对（防止把别的对象的产物当作本对象接收）。候选未命名任何文档对象时视为
 * 无法判定，不误报（接受脚本可能只给版本占位文本）。
 */
function outputPairingMismatch(candidateText, targetObject) {
  const text = String(candidateText ?? "");
  if (pairsWithTarget(text, targetObject)) {
    return null;
  }
  const target = normalizeObjectRef(targetObject);
  const targetBase = target.split("/").pop()?.toLowerCase() ?? "";
  const others = new Set();
  for (const match of text.matchAll(DOCUMENT_TOKEN_RE)) {
    const token = normalizeObjectRef(match[1]);
    const base = token.split("/").pop()?.toLowerCase() ?? "";
    if (token === target || (base !== "" && base === targetBase)) {
      continue;
    }
    others.add(token);
  }
  if (others.size === 0) {
    return null;
  }
  return `候选产物未引用目标对象 ${target}，却引用其他文档对象：${[...others].join("、")}（输出配对不符）`;
}

/**
 * 规范、路由及技能类变更的核验（T025，FR-027）。
 * 本组函数只读、确定性，供 assessChange 在逐项处置之后复核规范类变更是否映射到
 * 案例、影响范围或可复核的无需立案理由。
 */

/** 目标引用是否为规范/技能/模板/路由类路径。 */
function isRulePath(value) {
  return typeof value === "string" && value.trim() !== "" && RULE_PATH_RE.test(value.trim());
}

/** 影响范围是否可用（documents / affectedTypes / description 任一非空）。 */
function impactScopeUsable(impact) {
  if (impact === null || typeof impact !== "object") {
    return false;
  }
  return (
    Array.isArray(impact.documents) && impact.documents.length > 0
  ) || (
    Array.isArray(impact.affectedTypes) && impact.affectedTypes.length > 0
  ) || (
    typeof impact.description === "string" && impact.description.trim() !== ""
  );
}

/** 变更条目是否为规范类变更（按 location/id 或接收目标对象判定）。 */
function isRuleChangeEntry(entry, normalized) {
  if (isRulePath(entry.location)) {
    return true;
  }
  if (typeof entry.id === "string" && entry.id !== "" && isRulePath(entry.id)) {
    return true;
  }
  if (entry.location === "" && isRulePath(normalized.target.object)) {
    return true;
  }
  return false;
}

/**
 * 用 evidence-attribution（T024）重算归因影响范围：仅当上下文在 scope.impact 提供
 * 了 attributionEvidence 时执行。归因开放（缺判别输入/冲突未落实）或证据无法解析时
 * 返回 { ok:false }，由调用方作为影响范围无法复核的可见缺口；未提供证据时返回 null
 * （不额外判缺，仅依赖声明的 scope.impact）。
 */
function recomputeAttribution(scopeImpact, caseId) {
  const evidence = scopeImpact?.attributionEvidence ?? null;
  if (evidence === null || typeof evidence !== "object" || Array.isArray(evidence)) {
    return null;
  }
  try {
    const resolvedCaseId = String(evidence.caseId ?? caseId ?? "").trim();
    const decision = attributeCase({
      ...evidence,
      caseId: resolvedCaseId !== "" ? resolvedCaseId : "attribution",
    });
    if (decision.status === "open") {
      return {
        ok: false,
        reason: `归因开放（${(decision.openReasons ?? []).join("、") || "缺判别输入"}；缺项：${
          (decision.missingInfo ?? []).join("、") || "无"
        }）`,
      };
    }
    return { ok: true, landing: decision.landing ?? null, decision };
  } catch (failure) {
    return {
      ok: false,
      reason: `归因证据无法解析：${failure instanceof Error ? failure.message : String(failure)}`,
    };
  }
}

/**
 * 单条规范类变更的接收核验（T025，FR-027/FR-029）：
 *   - 已关联案例（caseRef）：必须记录影响范围（scope.impact）；提供 attributionEvidence
 *     时经 evidence-attribution 重算落点，归因开放视为影响范围无法复核的缺口；
 *   - disposition=no-case：必须给出可复核的无需立案理由（reason），可无案例；
 *   - 重复（duplicate）：须已关联案例（verifyDisposition 另行覆盖），此处提示；
 *   - 其余确认处置且无案例、无理由：作为可见缺口要求例外放行。
 * 待处理（pending）项不参与本核验（仍按待处理处理）。
 * @returns {{ok: boolean, gaps: string[], detail?: string}}
 */
function verifyRuleChangeMapping({ entry, scopeImpact }) {
  const caseRef = String(entry.caseRef ?? "").trim();
  const reason = typeof entry.reason === "string" ? entry.reason.trim() : "";
  const disposition = String(entry.disposition ?? "").trim();
  const label =
    entry.id !== "" ? entry.id : entry.location !== "" ? entry.location : "（未标注规范类变更）";
  if (caseRef !== "") {
    if (!impactScopeUsable(scopeImpact)) {
      return {
        ok: false,
        gaps: [ACCEPTANCE_GAPS.ruleChangeNoImpactScope],
        detail: `规范类变更 ${label} 已关联案例 ${caseRef}，但未记录影响范围（scope.impact.documents/affectedTypes/description）`,
      };
    }
    const recomputed = recomputeAttribution(scopeImpact, caseRef);
    if (recomputed && !recomputed.ok) {
      return {
        ok: false,
        gaps: [ACCEPTANCE_GAPS.ruleChangeAttributionOpen],
        detail: `规范类变更 ${label} 的归因影响范围无法复核：${recomputed.reason}`,
      };
    }
    return { ok: true, gaps: [], matched: "case" };
  }
  if (disposition === "no-case") {
    if (reason === "") {
      return {
        ok: false,
        gaps: [ACCEPTANCE_GAPS.ruleChangeNoRationale],
        detail: `规范类变更 ${label} 未关联案例且缺少可复核的无需立案理由（reason）`,
      };
    }
    return { ok: true, gaps: [], matched: "no-case" };
  }
  if (disposition === "duplicate") {
    return {
      ok: false,
      gaps: [ACCEPTANCE_GAPS.ruleChangeNoRationale],
      detail: `规范类变更 ${label} 标为重复但未关联已有记录或案例（caseRef）`,
    };
  }
  return {
    ok: false,
    gaps: [ACCEPTANCE_GAPS.ruleChangeNoRationale],
    detail: `规范类变更 ${label} 既未关联案例也未记录无需立案理由（disposition=${disposition}）`,
  };
}

/**
 * 单条处置的接收核验（T013 DISPOSITIONS 在接收侧的引用口径）：
 *   - 待处理（pending=true）：进入 pending 名单，不阻断接收；
 *   - 纯排版 / 无新案例（disposition=no-case）：必须有可复核理由（reason），
 *     单独标注不足以免除立案依据；
 *   - 重复 / 确认误报 / 确认漏报：必须关联已有记录或案例（caseRef）；
 *   - 暂缓（deferred）：必须保持待处理（pending=true），否则视为未正确处置。
 * 返回 { ok, pending, falsePositive, falseNegative, gaps }。
 */
function verifyDisposition(entry, where) {
  const result = { ok: true, pending: false, falsePositive: false, falseNegative: false, gaps: [] };
  const label = entry.id !== "" ? entry.id : entry.itemId !== "" ? entry.itemId : where;
  if (entry.pending) {
    result.pending = true;
    return result;
  }
  const disposition = String(entry.disposition ?? "").trim();
  const reason = typeof entry.reason === "string" ? entry.reason.trim() : "";
  switch (disposition) {
    case "no-case":
      if (reason === "") {
        result.ok = false;
        result.gaps.push(ACCEPTANCE_GAPS.noCaseNoReason);
        result.detail = `处置 ${label}：纯排版/无需立案缺少可复核理由（reason）`;
      }
      break;
    case "duplicate":
      if (!entry.caseRef) {
        result.ok = false;
        result.gaps.push(ACCEPTANCE_GAPS.duplicateNoCase);
        result.detail = `处置 ${label}：重复必须关联已有记录或案例（caseRef）`;
      }
      break;
    case "confirmed-false-positive":
      if (!entry.caseRef) {
        result.ok = false;
        result.gaps.push(ACCEPTANCE_GAPS.confirmationNoCase);
        result.detail = `处置 ${label}：确认误报必须关联案例（caseRef）`;
      } else {
        result.falsePositive = true;
      }
      break;
    case "confirmed-false-negative":
      if (!entry.caseRef) {
        result.ok = false;
        result.gaps.push(ACCEPTANCE_GAPS.confirmationNoCase);
        result.detail = `处置 ${label}：确认漏报必须关联案例（caseRef）`;
      } else {
        result.falseNegative = true;
      }
      break;
    case "deferred":
      result.ok = false;
      result.gaps.push(ACCEPTANCE_GAPS.deferredNotPending);
      result.detail = `处置 ${label}：暂缓必须保持待处理（pending=true）；标记暂缓却无待处理状态不能通过`;
      break;
    default:
      break;
  }
  return result;
}

/**
 * report 接收核验：版本绑定、对账起点、应审范围、逐项处置、模型来源与输出配对。
 * 返回 { hardBlockers, blockers, sourceGaps, pending, confirmedFalsePositives,
 *        confirmedFalseNegatives, confirmedModels }。
 */
function assessReport(normalized, candidateDigest, candidateText) {
  const hardBlockers = [];
  const blockers = [];
  const sourceGaps = [];
  const pending = [];
  const confirmedFalsePositives = [];
  const confirmedFalseNegatives = [];
  const confirmedModels = new Set();

  const { reconciliation, scope, target } = normalized;
  if (reconciliation.complete !== true) {
    sourceGaps.push(ACCEPTANCE_GAPS.reconciliationIncomplete);
    blockers.push("对账未完成（reconciliation.complete 非 true）：正式报告无法常规接收");
  }
  if (reconciliation.candidateDigest === "") {
    hardBlockers.push("缺少对账起点（reconciliation.candidateDigest 未声明候选摘要）");
  } else if (reconciliation.candidateDigest !== candidateDigest) {
    hardBlockers.push(
      `候选版本已变化：对账起点摘要 ${reconciliation.candidateDigest}，实际候选文件摘要 ${candidateDigest}；旧校验不能放行改后产物`
    );
  }

  // 应审范围：声明范围未被审阅覆盖或仍有待审文档 → 缺口。
  const audited = new Set(scope.audited.map(normalizeObjectRef));
  const pendingDocs = scope.pendingDocuments.map(normalizeObjectRef);
  if (pendingDocs.length > 0) {
    sourceGaps.push(ACCEPTANCE_GAPS.auditScopeGap);
    blockers.push(`应审范围有遗漏：待审文档 ${pendingDocs.join("、")} 未收到审阅结果`);
  }
  for (const document of scope.declared) {
    const normalizedDoc = normalizeObjectRef(document);
    if (!audited.has(normalizedDoc) && !pendingDocs.includes(normalizedDoc)) {
      sourceGaps.push(ACCEPTANCE_GAPS.auditScopeGap);
      blockers.push(`应审范围有遗漏：声明文档 ${document} 既未审阅也未标记待审`);
      break;
    }
  }

  // 逐项处置与模型来源。
  for (const item of normalized.items) {
    const where = item.itemId !== "" ? item.itemId : "（未标注条目标识）";
    const disposition = verifyDisposition(item, where);
    if (!disposition.ok) {
      blockers.push(disposition.detail);
      sourceGaps.push(...disposition.gaps);
    }
    if (disposition.pending) {
      pending.push(item);
    }
    if (disposition.falsePositive) {
      confirmedFalsePositives.push(item.itemId !== "" ? item.itemId : item.humanReview);
    }
    if (disposition.falseNegative) {
      confirmedFalseNegatives.push(item.itemId !== "" ? item.itemId : item.humanReview);
    }
    const model = String(item.modelSource.model ?? "").trim();
    const verified = item.modelSource.verified === true;
    if (model === "" || !verified) {
      sourceGaps.push(PROVENANCE_GAPS.unverified);
      blockers.push(`条目 ${where}：模型来源未核验/未知（缺口可见，正式接收须走例外）`);
    } else {
      confirmedModels.add(model);
    }
  }

  // 输出配对：候选报告应引用目标对象；只引用其他文档对象时判为不配对。
  const pairing = outputPairingMismatch(candidateText, target.object);
  if (pairing !== null) {
    sourceGaps.push(ACCEPTANCE_GAPS.outputPairing);
    blockers.push(pairing);
  }

  return {
    hardBlockers,
    blockers,
    sourceGaps: [...new Set(sourceGaps)],
    pending,
    confirmedFalsePositives: [...new Set(confirmedFalsePositives)],
    confirmedFalseNegatives: [...new Set(confirmedFalseNegatives)],
    confirmedModels: [...confirmedModels],
  };
}

/**
 * change 接收核验：版本绑定、范围覆盖、未解释差异与逐项处置。
 * 返回结构与 assessReport 相同。
 */
function assessChange(normalized, candidateDigest, candidateText) {
  const hardBlockers = [];
  const blockers = [];
  const sourceGaps = [];
  const pending = [];
  const confirmedFalsePositives = [];
  const confirmedFalseNegatives = [];

  const { candidate, scope, target } = normalized;
  if (candidate.digest === "") {
    hardBlockers.push("缺少候选版本摘要（candidate.digest 未声明）");
  } else if (candidate.digest !== candidateDigest) {
    hardBlockers.push(
      `候选版本已变化：上下文记录摘要 ${candidate.digest}，实际候选文件摘要 ${candidateDigest}；旧校验不能放行改后产物`
    );
  }
  if (scope.coveredByReview !== true) {
    sourceGaps.push(ACCEPTANCE_GAPS.reconciliationIncomplete);
    blockers.push("变更范围未被审阅覆盖（scope.coveredByReview 非 true）");
  }
  if (scope.unexplainedDiff.length > 0) {
    sourceGaps.push(ACCEPTANCE_GAPS.unexplainedDiff);
    blockers.push(
      `受控范围内存在未逐项处置的实际差异：${scope.unexplainedDiff.join("、")}`
    );
  }

  for (const entry of normalized.changes) {
    const where = entry.id !== "" ? entry.id : entry.location !== "" ? entry.location : "（未标注变更）";
    const disposition = verifyDisposition(entry, where);
    if (!disposition.ok) {
      blockers.push(disposition.detail);
      sourceGaps.push(...disposition.gaps);
    }
    if (disposition.pending) {
      pending.push(entry);
    }
    if (disposition.falsePositive) {
      confirmedFalsePositives.push(entry.id !== "" ? entry.id : where);
    }
    if (disposition.falseNegative) {
      confirmedFalseNegatives.push(entry.id !== "" ? entry.id : where);
    }
  }

  // T025（FR-027）：规范、路由及技能类变更须映射到案例、影响范围或可复核的无需立案理由。
  // 待处理（pending）项保持待处理不阻断；缺口成为可见 sourceGaps，常规接收失败须走例外。
  const scopeImpact = normalized.scope.impact ?? {};
  const normChangeEntries = normalized.changes.filter((entry) => isRuleChangeEntry(entry, normalized));
  for (const entry of normChangeEntries) {
    if (entry.pending) {
      continue;
    }
    const verdict = verifyRuleChangeMapping({ entry, scopeImpact });
    if (!verdict.ok) {
      blockers.push(verdict.detail);
      sourceGaps.push(...verdict.gaps);
    }
  }
  // 目标对象本身为规范/技能/路由/模板类文件时，须有逐项处置（案例/理由）或影响范围，
  // 不能仅凭范围声明绕过规范类变更的映射要求。
  if (isRulePath(normalized.target.object) && !impactScopeUsable(scopeImpact)) {
    const mapped = normChangeEntries.some(
      (entry) =>
        entry.pending ||
        String(entry.caseRef ?? "").trim() !== "" ||
        String(entry.reason ?? "").trim() !== ""
    );
    if (!mapped) {
      sourceGaps.push(ACCEPTANCE_GAPS.ruleChangeNoRationale);
      blockers.push(
        `规范类变更目标 ${normalized.target.object} 未记录影响范围，也未逐项关联案例或记录无需立案理由`
      );
    }
  }

  // 输出配对：候选变更应引用目标对象；只引用其他文档对象时判为不配对。
  const pairing = outputPairingMismatch(candidateText, target.object);
  if (pairing !== null) {
    sourceGaps.push(ACCEPTANCE_GAPS.outputPairing);
    blockers.push(pairing);
  }

  return {
    hardBlockers,
    blockers,
    sourceGaps: [...new Set(sourceGaps)],
    pending,
    confirmedFalsePositives: [...new Set(confirmedFalsePositives)],
    confirmedFalseNegatives: [...new Set(confirmedFalseNegatives)],
    confirmedModels: [],
  };
}

/**
 * 例外适用性核验（T018：项目既有授权例外渠道的放行级绑定）：批准人必须在项目
 * 授权维护者名单内，且例外只对其指定目标对象与精确版本生效；其他对象或版本
 * 不得沿用放行记录。字段完整性已由 validateExceptionRecord（退出码 2）保证。
 * 返回 { applicable: true } 或 { applicable: false, reason }（放行级，退出码 1）。
 */
function exceptionApplicability(exception, normalized) {
  const authorized = new Set(normalized.authorizedMaintainers);
  if (exception.approver === "" || !authorized.has(exception.approver)) {
    return {
      applicable: false,
      reason: `批准人 ${exception.approver || "（未标注）"} 不在项目授权维护者名单中`,
    };
  }
  const targetObject = normalized.target.object;
  if (normalizeObjectRef(exception.target.object) !== normalizeObjectRef(targetObject)) {
    return {
      applicable: false,
      reason: `例外目标对象 ${exception.target.object} 与本轮目标 ${targetObject} 不符`,
    };
  }
  const candidateVersion =
    normalized.kind === "report" ? normalized.target.version : normalized.candidate.version;
  if (exception.target.version !== candidateVersion) {
    return {
      applicable: false,
      reason: `例外只对版本 ${exception.target.version} 生效，本轮候选版本为 ${candidateVersion}；例外不得跨版本沿用`,
    };
  }
  return { applicable: true };
}

/**
 * 由例外待补项判定当前未解决的补核项与逾期状态。
 * 例外待补项与上下文变更按条目标识配对：变更已完成（pending=false）视为已补核。
 */
function unresolvedPending(exception, normalized) {
  const completed = new Set(
    (normalized.kind === "change" ? normalized.changes : normalized.items)
      .filter((entry) => entry.pending === false)
      .map((entry) => (entry.id !== "" ? entry.id : entry.itemId))
      .filter((value) => value !== "")
  );
  return exception.pending.filter((entry) => !completed.has(entry.itemId));
}

/** 待补项是否逾期（任一未解决待补项期限已过）。 */
function isOverdue(activePending, now) {
  return activePending.some((entry) => {
    if (entry.deadline === "") {
      return false;
    }
    const deadline = new Date(entry.deadline);
    return !Number.isNaN(deadline.getTime()) && deadline.getTime() < now.getTime();
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// 接收主流程
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 接收主入口：绑定候选内容摘要，重新核对实际候选文件、逐项处置、模型来源、
 * 输出配对与对账起点，写接收记录。
 *
 * @param {object} input
 * @param {string} input.root       证据根目录（接收记录写入 <root>/acceptance/）。
 * @param {string} input.kind       report | change。
 * @param {string} input.candidate  候选文件路径（report 为正式报告，change 为受控变更快照）。
 * @param {string|object} input.context 接收上下文：文件路径或已解析对象。
 * @param {string|object} [input.exception] 例外记录：文件路径或已解析对象（可选）。
 * @returns {Promise<{code: number, recordPath: (string|null), record: (object|null),
 *           reused: boolean, diagnostics: string[], summary: object}>}
 */
export async function acceptEvidence({ root, kind, candidate, context, exception } = {}) {
  const diagnostics = [];
  const fail = (code, extra) => ({
    code,
    recordPath: null,
    record: null,
    reused: false,
    diagnostics: [...diagnostics, ...extra],
    summary: { status: code === 2 ? "error" : "rejected" },
  });

  if (typeof root !== "string" || root.trim() === "") {
    return fail(2, ["参数错误：root 必须显式提供且非空"]);
  }
  if (!ACCEPT_KINDS.includes(kind)) {
    return fail(2, [`参数错误：kind 取值无效：${String(kind)}（允许 report / change）`]);
  }
  if (typeof candidate !== "string" || candidate.trim() === "") {
    return fail(2, ["参数错误：candidate 必须显式提供且非空"]);
  }
  const evidenceRoot = path.resolve(root.trim());

  // 候选文件：读取字节并计算实际摘要（版本绑定基础）。
  let candidateBytes;
  try {
    candidateBytes = await fs.readFile(path.resolve(candidate));
  } catch (failure) {
    return fail(2, [
      `无法读取候选文件：${candidate}（${failure instanceof Error ? failure.message : failure}）`,
    ]);
  }
  const candidateDigest = sha256Hex(candidateBytes);
  const candidateText = candidateBytes.toString("utf8").replace(/^\uFEFF/, "");

  // 上下文：路径或对象。原始文本参与输入身份（同一输入重复提交复用）。
  let contextRawText;
  let contextData;
  try {
    if (typeof context === "string" && context.trim() !== "") {
      const loaded = await readJsonFile(path.resolve(context));
      contextRawText = loaded.bytes.toString("utf8");
      contextData = loaded.data;
    } else if (context !== undefined && context !== null && typeof context === "object") {
      contextRawText = JSON.stringify(context);
      contextData = context;
    } else {
      return fail(2, ["参数错误：context 必须提供文件路径或对象"]);
    }
  } catch (failure) {
    return fail(2, [
      `无法读取或解析上下文：${failure instanceof Error ? failure.message : failure}`,
    ]);
  }

  // 例外：路径或对象（可选）。读取失败或结构无效 → 输入/配置错误（退出码 2）。
  let exceptionData = null;
  let exceptionProvided = false;
  let exceptionNormalized = null;
  if (
    exception !== undefined &&
    exception !== null &&
    (typeof exception === "string" ? exception.trim() !== "" : true)
  ) {
    try {
      if (typeof exception === "string") {
        const loaded = await readJsonFile(path.resolve(exception));
        exceptionData = loaded.data;
      } else if (typeof exception === "object") {
        exceptionData = exception;
      } else {
        return fail(2, ["参数错误：exception 必须提供文件路径或对象"]);
      }
      const validated = validateExceptionRecord(exceptionData);
      if (!validated.ok) {
        return fail(2, validated.problems.map((problem) => `例外无效：${problem}`));
      }
      exceptionNormalized = validated.exception;
      exceptionProvided = true;
    } catch (failure) {
      return fail(2, [
        `无法读取或解析例外记录：${failure instanceof Error ? failure.message : failure}`,
      ]);
    }
  }

  // 上下文结构归一化（fail 2 保留旧状态）。
  let normalized;
  try {
    if (kind === "report") {
      normalized = normalizeReportContext(contextData, contextRawText);
    } else {
      normalized = normalizeChangeContext(contextData, contextRawText);
    }
  } catch (failure) {
    return fail(2, [
      `上下文结构无效：${failure instanceof Error ? failure.message : failure}`,
    ]);
  }

  // 本输入身份：候选摘要 + 上下文规范内容 + 例外规范内容（同一输入重复提交时
  // 复用已保存结果；键顺序与缩进差异不影响同一性判定）。
  const inputIdentity = sha256Hex(
    JSON.stringify([
      kind,
      candidateDigest,
      canonicalJson(contextData),
      exceptionProvided ? canonicalJson(exceptionData) : "",
    ])
  );
  const recordDir = path.join(evidenceRoot, ACCEPTANCE_DIR);
  const recordPath = path.join(recordDir, `${candidateDigest}.json`);
  const existing = await readRecord(recordPath);
  if (existing && existing.inputIdentity === inputIdentity) {
    return {
      code: 0,
      recordPath,
      record: existing,
      reused: true,
      diagnostics: ["同一轮次、同一输入、同一证据重复提交：复用已保存的接收记录"],
      summary: { status: existing.status, reused: true },
    };
  }

  // 重新核验候选（每次接收都核对实际版本与逐项处置，拒绝旧校验放行改后产物）。
  const assessment =
    kind === "report"
      ? assessReport(normalized, candidateDigest, candidateText)
      : assessChange(normalized, candidateDigest, candidateText);

  const hardFailed = assessment.hardBlockers.length > 0;
  let softBlocked = assessment.blockers.length > 0 || assessment.sourceGaps.length > 0;
  if (normalized.kind === "report") {
    softBlocked = softBlocked || normalized.reconciliation.complete !== true;
  } else {
    softBlocked = softBlocked || normalized.scope.coveredByReview !== true;
  }

  // 例外适用性只在缺口需要放行或存在待补项时核验。
  const appliedException =
    exceptionProvided && exceptionNormalized ? exceptionApplicability(exceptionNormalized, normalized) : null;

  const activePending = exceptionNormalized ? unresolvedPending(exceptionNormalized, normalized) : [];
  const now = new Date();
  const overdue = isOverdue(activePending, now);
  const exceptionNeeded =
    softBlocked || activePending.length > 0 || assessment.sourceGaps.length > 0;

  if (hardFailed) {
    return fail(1, assessment.hardBlockers);
  }

  if (exceptionNeeded) {
    if (!exceptionProvided || !exceptionNormalized) {
      return fail(1, [
        ...assessment.blockers,
        ...(assessment.sourceGaps.length > 0
          ? [`来源/范围缺口可见但无例外批准：${assessment.sourceGaps.join("、")}`]
          : []),
      ]);
    }
    if (!appliedException || !appliedException.applicable) {
      return fail(1, [
        ...assessment.blockers,
        ...(appliedException ? [`例外未获适用：${appliedException.reason}`] : []),
        ...(assessment.sourceGaps.length > 0
          ? [`来源/范围缺口：${assessment.sourceGaps.join("、")}`]
          : []),
      ]);
    }
  }

  // 接收成功：常规接收或有效例外接收。已存在的例外记录在补核时保留原批准并追加历史。
  const isException =
    exceptionProvided &&
    exceptionNormalized !== null &&
    (softBlocked || assessment.sourceGaps.length > 0 || activePending.length > 0);

  const refreshedException = buildExceptionRecord({
    isException,
    existing,
    exceptionNormalized,
    activePending,
    now,
  });

  const record = {
    schema: ACCEPTANCE_SCHEMA,
    status: isException ? ACCEPTANCE_STATUS.exceptionAccepted : ACCEPTANCE_STATUS.accepted,
    reconciled: !isException,
    acceptedAt: now.toISOString(),
    inputIdentity,
    candidate: {
      digest: candidateDigest,
      version:
        normalized.kind === "report" ? normalized.target.version : normalized.candidate.version,
    },
    target: {
      object: normalized.target.object,
      version:
        normalized.kind === "report" ? normalized.target.version : normalized.candidate.version,
    },
    baseline: {
      version:
        normalized.kind === "report"
          ? normalized.reconciliation.baselineVersion
          : normalized.baseline.version,
    },
    scope:
      normalized.kind === "report"
        ? {
            declared: normalized.scope.declared,
            audited: normalized.scope.audited,
            pendingDocuments: normalized.scope.pendingDocuments,
          }
        : {
            declared: normalized.scope.declared,
            coveredByReview: normalized.scope.coveredByReview,
            unexplainedDiff: normalized.scope.unexplainedDiff,
            impact: normalized.scope.impact,
          },
    models: {
      confirmedCount: assessment.confirmedModels.length,
      confirmed: assessment.confirmedModels,
    },
    sourceGaps: [...new Set(assessment.sourceGaps)],
    pending: [...assessment.pending, ...activePending],
    confirmedFalsePositives: assessment.confirmedFalsePositives,
    confirmedFalseNegatives: assessment.confirmedFalseNegatives,
    overdue,
    exception: isException || refreshedException ? refreshedException : null,
  };

  // 落盘：原子写入接收记录；失败保留旧状态。
  try {
    await atomicWrite(recordPath, `${JSON.stringify(record, null, 2)}\n`);
  } catch (failure) {
    return fail(2, [
      `无法写入接收记录：${recordPath}（${failure instanceof Error ? failure.message : failure}）`,
    ]);
  }

  return {
    code: 0,
    recordPath,
    record,
    reused: false,
    diagnostics: [
      isException
        ? "接收为例外放行（对账未完成；补核历史与待办已记录）"
        : "候选已核对，本对象当前版本接收完成",
    ],
    summary: {
      status: record.status,
      reconciled: record.reconciled,
      digest: candidateDigest,
      sourceGaps: record.sourceGaps,
      pendingCount: record.pending.length,
      overdue,
    },
  };
}

/**
 * 组装接收记录中的例外字段。
 * 补核（已存在例外接收记录且再次提交同一候选）保留原批准字段（approver /
 * approvedAt / reason / requester / target / pending）并追加 reVerification 历史；
 * 首次例外接收直接采用批准的例外记录并保留其补核历史。
 */
function buildExceptionRecord({ isException, existing, exceptionNormalized, activePending, now }) {
  if (!isException) {
    if (existing && existing.exception && existing.status === ACCEPTANCE_STATUS.exceptionAccepted) {
      // 补核已完成：保留原批准字段与原待补范围，追加本次补核历史；overdue 由未解决
      // 待补项独立判定（activePending 为空 → false），不再因历史期限标记逾期。
      const history = Array.isArray(existing.exception.reVerification)
        ? [...existing.exception.reVerification]
        : [];
      const reviewer =
        exceptionNormalized && exceptionNormalized.requester !== ""
          ? exceptionNormalized.requester
          : existing.exception.requester || existing.exception.approver || null;
      history.push({
        reviewer,
        reviewedAt: now.toISOString(),
        result: activePending.length > 0 ? "pending" : "completed",
      });
      return {
        ...existing.exception,
        reVerification: history,
      };
    }
    return null;
  }
  if (!exceptionNormalized) {
    return null;
  }
  return {
    approver: exceptionNormalized.approver,
    approvedAt: exceptionNormalized.approvedAt,
    reason: exceptionNormalized.reason,
    requester: exceptionNormalized.requester,
    target: exceptionNormalized.target,
    pending: exceptionNormalized.pending.map((entry) => ({ ...entry })),
    reVerification: Array.isArray(exceptionNormalized.reVerification)
      ? [...exceptionNormalized.reVerification]
      : [],
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 结果格式化（供 T019 命令入口输出，不写文件）
// ─────────────────────────────────────────────────────────────────────────────

/** 把接收结果格式化为可定位的诊断文本。 */
export function formatAcceptanceResult(result) {
  if (result.code === 2) {
    return [
      `accept: ${result.diagnostics.join("；") || "输入/配置/执行错误"}`,
      "result: ERROR（2）",
    ].join("\n");
  }
  if (result.code === 1) {
    return [
      "accept: 无法常规接收（旧校验不能放行改后的产物，或缺口无有效例外放行）",
      ...result.diagnostics.map((line) => `  ${line}`),
      "result: REJECTED（1）",
    ].join("\n");
  }
  const status = result.record ? result.record.status : result.summary?.status ?? "unknown";
  const lines = [
    result.reused
      ? `accept: 同一输入重复提交，复用已保存记录（${status}）`
      : `accept: ${status === ACCEPTANCE_STATUS.exceptionAccepted ? "例外接收" : "常规接收"}（reconciled=${
          result.record ? result.record.reconciled : ""
        }）`,
  ];
  if (result.record) {
    lines.push(`  candidate.digest: ${result.record.candidate.digest}`);
    if (result.record.sourceGaps.length > 0) {
      lines.push(`  sourceGaps: ${result.record.sourceGaps.join("、")}`);
    }
    if (result.record.pending.length > 0) {
      lines.push(`  pending: ${result.record.pending.length} 项待补`);
    }
    if (result.record.overdue) {
      lines.push("  overdue: 存在已逾期的待补项");
    }
    if (result.record.exception) {
      lines.push(
        `  exception: approver=${result.record.exception.approver} approvedAt=${result.record.exception.approvedAt} reVerification=${result.record.exception.reVerification.length}`
      );
    }
  }
  lines.push(
    result.code === 0 ? "result: ACCEPTED（0）" : `result: FAIL（${result.code}）`
  );
  return lines.join("\n");
}
