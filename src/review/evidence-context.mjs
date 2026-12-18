// src/review/evidence-context.mjs
//
// T004（规范迭代案例与证据留存）——审阅证据上下文。
//
// 本模块不在内部重新实现工作树定位或审阅上下文：
//   - 项目根、工作树判定与路径边界重用 src/core/git-worktree.mjs
//     （locateWorktreeRoot / effectiveRoot / assertInsideWorktree）；
//   - 文档范围、文章类型路由与实际 L1/L2、项目 L3 逐篇结果重用
//     src/context/get-audit-context.mjs（getAuditContext）。
//
// 本模块负责收集并保存一份可复核快照：
//   1. 项目根、文档范围、目标版本（工作树提交与分支、被审文档摘要）；
//   2. 文章类型路由与实际命中的 L1–L3；
//   3. 当次会话约束（由调用方提供，来源一并记录）；
//   4. 快照原子写入证据根目录的 contexts/ 下，并返回文件摘要。
//
// 任何无法取得的上下文都显式写入 UnavailableContext 并给出原因，
// 不编造取值。无新增 npm 依赖：仅使用 Node 标准库与本仓库已有模块。

import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { getAuditContext } from "../context/get-audit-context.mjs";
import {
  assertInsideWorktree,
  effectiveRoot,
  locateWorktreeRoot,
} from "../core/git-worktree.mjs";
import {
  isPathInside,
  pathExists,
  repoRoot,
  runProcessReal,
  sha256File,
} from "../core/audit-runtime.mjs";

const SNAPSHOT_SCHEMA = "reviewable-evidence-context/v1";

/** 递归按键名排序的确定性序列化，供快照摘要校验使用。 */
function canonicalJson(value) {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    const keys = Object.keys(value).sort();
    return `{${keys
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function sha256Text(value) {
  return createHash("sha256").update(value).digest("hex");
}

function sanitizeRunId(runId) {
  return String(runId ?? "default").replace(/[^A-Za-z0-9._-]+/g, "-") || "default";
}

/** 把调用方提供的当次约束规整为字符串数组。 */
function normalizeConstraints(sessionConstraints) {
  if (sessionConstraints === undefined || sessionConstraints === null) {
    return [];
  }
  if (typeof sessionConstraints === "string") {
    const trimmed = sessionConstraints.trim();
    return trimmed.length > 0 ? [trimmed] : [];
  }
  if (Array.isArray(sessionConstraints)) {
    return sessionConstraints
      .map((item) => (typeof item === "string" ? item.trim() : ""))
      .filter((item) => item.length > 0);
  }
  return [];
}

/**
 * 获取目标版本：项目工作树的当前提交与分支。
 * 不在 Git 工作树内或 git 命令失败时返回 unavailable，并记录原因。
 */
async function captureTargetVersion(located, projectRoot, gap) {
  const result = { Commit: null, Branch: null, Availability: "unavailable", Reason: null };
  if (!located.inGit) {
    result.Reason = "文档范围不在 Git 工作树内，没有可固定的仓库版本";
    gap("TargetVersion", result.Reason);
    return result;
  }
  let failure = null;
  const head = await runProcessReal({
    command: located.git,
    args: ["-C", projectRoot, "rev-parse", "HEAD"],
    cwd: projectRoot,
    timeoutSeconds: 30,
  });
  if (head.exitCode !== 0 || head.timedOut) {
    failure =
      `git rev-parse HEAD 失败（exit ${head.exitCode}${head.timedOut ? ", timed out" : ""}）：` +
      String(head.stderr ?? "").trim();
  } else {
    result.Commit = String(head.stdout ?? "").trim().split(/\r?\n/)[0] || null;
  }
  const branch = await runProcessReal({
    command: located.git,
    args: ["-C", projectRoot, "rev-parse", "--abbrev-ref", "HEAD"],
    cwd: projectRoot,
    timeoutSeconds: 30,
  });
  if (branch.exitCode !== 0 || branch.timedOut) {
    failure =
      failure ??
      `git rev-parse --abbrev-ref HEAD 失败（exit ${branch.exitCode}` +
        `${branch.timedOut ? ", timed out" : ""}）：${String(branch.stderr ?? "").trim()}`;
  } else {
    result.Branch = String(branch.stdout ?? "").trim().split(/\r?\n/)[0] || null;
  }
  if (result.Commit) {
    result.Availability = "available";
  } else {
    result.Reason = failure ?? "无法取得当前提交";
    gap("TargetVersion", result.Reason);
  }
  return result;
}

/**
 * 收集审阅证据上下文并生成可复核快照。
 *
 * @param {object} options
 * @param {string} [options.scopePath] 文档范围（文件或目录）。与 documentPath 二选一。
 * @param {string} [options.documentPath] 单个目标文档绝对路径。与 scopePath 二选一。
 * @param {string} [options.articleType] 可选文章类型，用于解析文章类型路由。
 * @param {string} options.evidenceRoot 项目配置的持久证据根目录（必须已存在）。
 * @param {string} [options.runId] 审阅轮次标识，用于快照命名与追溯。
 * @param {string|string[]} [options.sessionConstraints] 当次会话约束。
 * @param {string} [options.sessionConstraintSource] 当次约束来源说明。
 * @param {string} [options.wenlabRoot] wenlab 仓库根（默认本仓库）。
 * @returns {Promise<{snapshot: object, unavailable: Array<{Field:string,Reason:string}>, saved: null}>}
 */
export async function collectEvidenceContext({
  scopePath,
  documentPath,
  articleType,
  evidenceRoot,
  runId = "default",
  sessionConstraints,
  sessionConstraintSource = null,
  wenlabRoot = repoRoot,
} = {}) {
  const scopeInput = documentPath ?? scopePath;
  if (scopeInput === undefined || scopeInput === null || String(scopeInput).trim() === "") {
    throw new Error("evidence-context: 需要 scopePath 或 documentPath 作为文档范围");
  }
  const resolvedScope = path.resolve(String(scopeInput));
  if (!(await pathExists(resolvedScope))) {
    throw new Error(`evidence-context: 文档范围不存在: ${resolvedScope}`);
  }
  const scopeIsFile = await pathExists(resolvedScope, "file");
  const scopeDirectory = scopeIsFile ? path.dirname(resolvedScope) : resolvedScope;

  const evidenceRootResolved = path.resolve(String(evidenceRoot ?? ""));
  if (!(await pathExists(evidenceRootResolved, "directory"))) {
    throw new Error(`evidence-context: 证据根目录不存在: ${evidenceRootResolved}`);
  }

  // 1) 重用 git-worktree：定位项目根并校验文档范围在根内。
  const located = await locateWorktreeRoot(scopeDirectory);
  const projectRoot = effectiveRoot(scopeDirectory, located);
  assertInsideWorktree(resolvedScope, projectRoot);

  const unavailable = [];
  const gap = (field, reason) => {
    unavailable.push({ Field: field, Reason: String(reason) });
  };

  // 2) 目标版本：工作树当前提交与分支；失败时显式记录 unavailable。
  const targetVersion = await captureTargetVersion(located, projectRoot, gap);

  // 3) 重用 get-audit-context：文档范围、路由与项目 L3。
  //    审计上下文失败时保留 git-worktree 已取得的字段，其余记为 unavailable。
  let auditContext = null;
  try {
    if (documentPath !== undefined && documentPath !== null && String(documentPath).trim() !== "") {
      auditContext = await getAuditContext({
        documentPath: resolvedScope,
        articleType,
        wenlabRoot: path.resolve(wenlabRoot),
      });
    } else {
      auditContext = await getAuditContext({
        scopePath: resolvedScope,
        articleType,
        wenlabRoot: path.resolve(wenlabRoot),
      });
    }
  } catch (failure) {
    const reason = failure instanceof Error ? failure.message : String(failure);
    gap("AuditContext", `getAuditContext 失败：${reason}`);
  }

  const base = auditContext ?? {};
  const scope = {
    ScopePath: resolvedScope,
    ScopeKind: scopeIsFile ? "file" : "directory",
    DocumentPath: resolvedScope,
    ProjectRoot: projectRoot,
    InGit: located.inGit,
    FileListRule: base.FileListRule ?? null,
    ExcludePatterns: Array.isArray(base.ExcludePatterns) ? [...base.ExcludePatterns] : [],
    MarkdownCount: base.MarkdownCount ?? null,
  };

  const articleTypeInput = articleType && String(articleType).trim() ? String(articleType).trim() : null;
  const routes = {
    ArticleType: articleTypeInput,
    ArticleTypeGuide: base.ArticleTypeGuide ?? null,
    L1: Array.isArray(base.Specifications?.L1) ? [...base.Specifications.L1] : [],
    L2: base.Specifications?.L2 ?? null,
    Availability: "available",
    Reason: null,
  };
  if (!auditContext) {
    routes.Availability = "unavailable";
    routes.Reason = "审阅上下文不可用，无法解析文章类型路由";
  } else if (!articleTypeInput) {
    routes.Availability = "unavailable";
    routes.Reason = "未提供文章类型（articleType），路由未解析，L1/L2 为空";
  }
  if (routes.Availability === "unavailable") {
    gap("Routes", routes.Reason);
  }

  // 目标文档版本：对被审文档逐个保存路径与内容摘要。
  const targetDocuments = [];
  for (const relative of Array.isArray(base.MarkdownFiles) ? base.MarkdownFiles : []) {
    const baseRoot = base.ProjectRoot ?? projectRoot;
    const absolute = path.resolve(baseRoot, String(relative));
    const record = {
      Path: absolute,
      RelativePath: String(relative).split("/").join(path.sep),
      Sha256: null,
      Availability: "unavailable",
      Reason: null,
    };
    try {
      targetDocuments.push({ ...record, Sha256: await sha256File(absolute), Availability: "available" });
    } catch (failure) {
      record.Reason = failure instanceof Error ? failure.message : String(failure);
      targetDocuments.push(record);
      gap("TargetDocuments", `无法读取 ${absolute}：${record.Reason}`);
    }
  }
  if (!auditContext && targetDocuments.length === 0) {
    gap("TargetDocuments", "审阅上下文不可用，没有可定位的被审文档");
  }

  // 项目 L3 逐篇结果：matched 记为实际命中，其余记录状态与原因。
  const rawProjectL3 = Array.isArray(base.ProjectL3) ? base.ProjectL3 : [];
  const l3Hit = [];
  const l3NotHit = [];
  for (const entry of rawProjectL3) {
    const status = entry?.Status ?? "unknown";
    if (status === "matched" && entry.SpecificationPath) {
      l3Hit.push({
        Path: entry.Path ?? null,
        DocumentPath: entry.DocumentPath ?? null,
        SpecificationPath: entry.SpecificationPath,
      });
      continue;
    }
    let reason = String(status);
    if (status === "matched") {
      reason = "matched 但缺 SpecificationPath";
    } else if (entry?.Diagnostic) {
      reason = `${status}: ${entry.Diagnostic.Field}/${entry.Diagnostic.Reason}`;
    }
    l3NotHit.push({ Path: entry?.Path ?? null, Status: status, Reason: reason });
    if (status === "error" || status === "unknown") {
      gap("L3", `${entry?.Path ?? "<unknown>"} 的项目 L3 无法核对：${reason}`);
    }
  }
  if (!auditContext && rawProjectL3.length === 0) {
    gap("L3", "审阅上下文不可用，无法取得项目 L3 逐篇结果");
  }

  // 当次会话约束：调用方未提供时显式记录缺口。
  const constraints = normalizeConstraints(sessionConstraints);
  if (constraints.length === 0) {
    gap("SessionConstraints", "调用方未提供当次会话约束（sessionConstraints 为空）");
  }

  const snapshotBase = {
    $schema: SNAPSHOT_SCHEMA,
    RunId: String(runId),
    CollectedAt: new Date().toISOString(),
    CollectedBy: {
      Tool: "review-evidence",
      Component: "evidence-context",
      Node: process.version,
      Platform: process.platform,
    },
    Project: {
      ProjectRoot: projectRoot,
      InGit: located.inGit,
      GitCommand: located.git,
      WenlabRoot: path.resolve(wenlabRoot),
      EvidenceRoot: evidenceRootResolved,
      EvidenceRootInsideProject: isPathInside(projectRoot, evidenceRootResolved),
    },
    TargetVersion: targetVersion,
    Scope: scope,
    TargetDocuments: targetDocuments,
    Routes: routes,
    Specifications: {
      L1Hit: [...routes.L1],
      L2Hit: routes.L2,
      L3Hit: l3Hit,
      L3NotHit: l3NotHit,
    },
    ProjectL3: rawProjectL3,
    SessionConstraints: {
      Source: sessionConstraintSource ?? null,
      Constraints: constraints,
    },
  };
  const snapshot = {
    ...snapshotBase,
    SnapshotSha256: sha256Text(canonicalJson({ ...snapshotBase, UnavailableContext: unavailable })),
    UnavailableContext: unavailable,
  };
  return { snapshot, unavailable, saved: null };
}

/**
 * 把可复核快照原子写入证据根目录的 contexts/ 下。
 * @param {object} snapshot collectEvidenceContext 返回的快照。
 * @param {string} evidenceRoot 证据根目录（必须已存在）。
 * @returns {Promise<{Path: string, Sha256: string, Directory: string}>}
 */
export async function saveEvidenceContextSnapshot(snapshot, evidenceRoot) {
  const evidenceRootResolved = path.resolve(String(evidenceRoot ?? ""));
  if (!(await pathExists(evidenceRootResolved, "directory"))) {
    throw new Error(`evidence-context: 证据根目录不存在: ${evidenceRootResolved}`);
  }
  const contextDir = path.join(evidenceRootResolved, "contexts");
  await fs.mkdir(contextDir, { recursive: true });
  const target = path.join(contextDir, `${sanitizeRunId(snapshot?.RunId)}-evidence-context.json`);
  const temp = `${target}.${randomUUID()}.tmp`;
  await fs.writeFile(temp, `${JSON.stringify(snapshot, null, 2)}\n`, "utf8");
  await fs.rename(temp, target);
  return { Path: target, Sha256: await sha256File(target), Directory: contextDir };
}

/** 收集并保存可复核快照，返回快照、缺口与保存结果。 */
export async function collectAndSaveEvidenceContext(options) {
  const { snapshot, unavailable } = await collectEvidenceContext(options);
  const saved = await saveEvidenceContextSnapshot(snapshot, options.evidenceRoot);
  return { snapshot, unavailable, saved };
}

/**
 * 校验快照完整性：重算 SnapshotSha256 是否与内容一致。
 * @param {object} snapshot 待校验快照。
 * @returns {{Valid: boolean, ExpectedSha256: string, ComputedSha256: string}}
 */
export function verifyEvidenceContextSnapshot(snapshot) {
  const { SnapshotSha256, ...rest } = snapshot ?? {};
  const computed = sha256Text(canonicalJson(rest));
  return {
    Valid: Boolean(SnapshotSha256) && computed === SnapshotSha256,
    ExpectedSha256: SnapshotSha256 ?? null,
    ComputedSha256: computed,
  };
}
