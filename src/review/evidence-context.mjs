import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { getAuditContext } from "../context/get-audit-context.mjs";
import { assertInsideWorktree, effectiveRoot, locateWorktreeRoot } from "../core/git-worktree.mjs";
import {
  isPathInside,
  pathExists,
  repoRoot,
  runProcessReal,
  sha256File,
} from "../core/audit-runtime.mjs";

const SNAPSHOT_SCHEMA = "reviewable-evidence-context/v1";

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
    result.Commit =
      String(head.stdout ?? "")
        .trim()
        .split(/\r?\n/)[0] || null;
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
    result.Branch =
      String(branch.stdout ?? "")
        .trim()
        .split(/\r?\n/)[0] || null;
  }
  if (result.Commit) {
    result.Availability = "available";
  } else {
    result.Reason = failure ?? "无法取得当前提交";
    gap("TargetVersion", result.Reason);
  }
  return result;
}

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

  const located = await locateWorktreeRoot(scopeDirectory);
  const projectRoot = effectiveRoot(scopeDirectory, located);
  assertInsideWorktree(resolvedScope, projectRoot);

  const unavailable = [];
  const gap = (field, reason) => {
    unavailable.push({ Field: field, Reason: String(reason) });
  };

  const targetVersion = await captureTargetVersion(located, projectRoot, gap);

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

  const articleTypeInput =
    articleType && String(articleType).trim() ? String(articleType).trim() : null;
  const resolvedType =
    (typeof base.ArticleType === "string" && base.ArticleType.trim()) || articleTypeInput;
  const routes = {
    ArticleType: resolvedType,
    ArticleTypeGuide: base.ArticleTypeGuide ?? null,
    ArticleTypeSource: base.ArticleTypeSource ?? null,
    NeedsSemanticType: base.NeedsSemanticType === true,
    Specifications: Array.isArray(base.Specifications) ? [...base.Specifications] : [],
    Availability: "available",
    Reason: null,
  };
  if (!auditContext) {
    routes.Availability = "unavailable";
    routes.Reason = "审阅上下文不可用，无法解析文章类型路由";
  } else if (!resolvedType) {
    routes.Availability = "unavailable";
    routes.Reason = "文章类型尚未判定，路由未解析";
  }
  if (routes.Availability === "unavailable") {
    gap("Routes", routes.Reason);
  }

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
      targetDocuments.push({
        ...record,
        Sha256: await sha256File(absolute),
        Availability: "available",
      });
    } catch (failure) {
      record.Reason = failure instanceof Error ? failure.message : String(failure);
      targetDocuments.push(record);
      gap("TargetDocuments", `无法读取 ${absolute}：${record.Reason}`);
    }
  }
  if (!auditContext && targetDocuments.length === 0) {
    gap("TargetDocuments", "审阅上下文不可用，没有可定位的被审文档");
  }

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
      Paths: [...routes.Specifications],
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

export async function collectAndSaveEvidenceContext(options) {
  const { snapshot, unavailable } = await collectEvidenceContext(options);
  const saved = await saveEvidenceContextSnapshot(snapshot, options.evidenceRoot);
  return { snapshot, unavailable, saved };
}

export function verifyEvidenceContextSnapshot(snapshot) {
  const { SnapshotSha256, ...rest } = snapshot ?? {};
  const computed = sha256Text(canonicalJson(rest));
  return {
    Valid: Boolean(SnapshotSha256) && computed === SnapshotSha256,
    ExpectedSha256: SnapshotSha256 ?? null,
    ComputedSha256: computed,
  };
}
