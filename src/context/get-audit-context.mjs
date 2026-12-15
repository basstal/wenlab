#!/usr/bin/env node
import { realpath } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { discoverAuditScope } from "../core/docs-audit.mjs";
import { createRuntime, pathExists, repoRoot } from "../core/audit-runtime.mjs";
import { evaluateProjectL3, findNearestExistingParent } from "./project-l3.mjs";
import { resolveArticleTypeSpecifications } from "./article-type-routes.mjs";

function parse(argv) {
  const options = {
    Path: null,
    DocumentPath: null,
    ArticleType: null,
    WenlabRoot: repoRoot,
    Help: false,
  };
  const names = new Map([
    ["path", "Path"],
    ["documentpath", "DocumentPath"],
    ["document-path", "DocumentPath"],
    ["articletype", "ArticleType"],
    ["article-type", "ArticleType"],
    ["wenlabroot", "WenlabRoot"],
    ["wenlab-root", "WenlabRoot"],
    ["help", "Help"],
    ["h", "Help"],
  ]);
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    const equal = token.indexOf("=");
    const raw = equal >= 0 ? token.slice(0, equal) : token;
    const key = names.get(raw.replace(/^--?/, "").toLowerCase());
    if (!key) {
      throw new Error(`Unknown option: ${raw}`);
    }
    if (key === "Help") {
      options.Help = true;
      continue;
    }
    const value = equal >= 0 ? token.slice(equal + 1) : argv[++index];
    if (value === undefined) {
      throw new Error(`Option ${raw} requires a value.`);
    }
    options[key] = value;
  }
  return options;
}

function sameDirectory(left, right) {
  const a = path.resolve(left);
  const b = path.resolve(right);
  if (process.platform === "win32") {
    return a.toLowerCase() === b.toLowerCase();
  }
  return a === b;
}

function toProjectL3Entry(entry) {
  return {
    Path: entry.path,
    DocumentPath: entry.documentPath,
    ProjectRoot: entry.projectRoot,
    ConfigPath: entry.configPath,
    Status: entry.status,
    SpecificationPath: entry.specificationPath,
    Diagnostic: entry.diagnostic,
  };
}

async function buildSingleDocumentContext({ documentPath, wenlabRoot, specifications }) {
  const resolved = path.isAbsolute(documentPath)
    ? path.resolve(documentPath)
    : path.resolve(process.cwd(), documentPath);
  const contextRoot = await findNearestExistingParent(resolved);
  const entries = await evaluateProjectL3({
    documentPaths: [resolved],
    contextRoot,
    git: "git",
  });
  const entry = entries[0];
  const targetRoot = entry.projectRoot ?? contextRoot;
  const [wenlabReal, projectReal] = await Promise.all([realpath(wenlabRoot), realpath(targetRoot)]);
  return {
    Scope: resolved,
    DocumentPath: resolved,
    ProjectRoot: entry.projectRoot,
    InGit: entry.projectRoot !== null,
    FileListRule: "file",
    ExcludePatterns: [],
    ArticleTypeGuide: path.join(wenlabRoot, "docs", "文章类型路由.md"),
    Specifications: specifications,
    UsesWenlabProjectConvention: sameDirectory(wenlabReal, projectReal),
    MarkdownCount: 1,
    MarkdownFiles: [entry.path],
    ProjectL3: [toProjectL3Entry(entry)],
  };
}

/**
 * 解析上下文规格（Specifications）契约。
 *
 * 未提供 `articleType` 时返回 `{ L1: [], L2: null }`，不再硬编码单篇《通用写作规范》。
 * 提供 `articleType`（去首尾空白后必须非空）时调用文章类型路由解析器，把结果写入
 * `L1`（有序绝对路径数组）与 `L2`（绝对路径或 `null`）。路由文件缺失、类型未知、
 * 单元格非法或目标规范缺失/不可读时，抛出的错误必须包含文章类型与原因（由
 * `resolveArticleTypeSpecifications` 保证），由上层以非零退出码输出到 stderr。
 *
 * @param {string} articleTypeGuide ArticleTypeGuide 绝对路径。
 * @param {string|undefined|null} articleType 用户提供的文章类型；`null`/`undefined` 视为未提供。
 * @returns {Promise<{L1: string[], L2: string|null}>}
 */
async function resolveSpecifications(articleTypeGuide, articleType) {
  if (articleType === undefined || articleType === null) {
    return { L1: [], L2: null };
  }
  if (typeof articleType !== "string" || articleType.trim().length === 0) {
    throw new Error(
      `-ArticleType 不能为空（收到「${String(articleType)}」）：请提供 docs/文章类型路由.md 中登记的文章类型或其顿号分隔别名。`
    );
  }
  const resolved = await resolveArticleTypeSpecifications({
    routeFilePath: articleTypeGuide,
    articleType: articleType.trim(),
    verifyReadable: true,
  });
  return { L1: [...resolved.l1Paths], L2: resolved.l2Path };
}

export async function getAuditContext({ scopePath, documentPath, articleType, wenlabRoot = repoRoot }) {
  const articleTypeGuide = path.join(wenlabRoot, "docs", "文章类型路由.md");
  if (!(await pathExists(articleTypeGuide, "file"))) {
    throw new Error(
      `article type route file (docs/文章类型路由.md) not found under ${wenlabRoot}; pass -WenlabRoot.`
    );
  }
  const specifications = await resolveSpecifications(articleTypeGuide, articleType);
  if (documentPath) {
    return await buildSingleDocumentContext({ documentPath, wenlabRoot, specifications });
  }
  const runtime = createRuntime();
  const reportRoot = path.join(repoRoot, ".tmp", "docs-audit");
  const scope = path.isAbsolute(scopePath)
    ? path.resolve(scopePath)
    : path.resolve(process.cwd(), scopePath);
  if (!(await pathExists(scope))) {
    throw new Error(`Path not found: ${scope}`);
  }
  const isFile = await pathExists(scope, "file");
  const discovered = await discoverAuditScope({
    scopePath: scope,
    reportRoot,
    runtime,
  });
  const [wenlabReal, projectReal] = await Promise.all([
    realpath(wenlabRoot),
    realpath(discovered.docRoot),
  ]);
  const projectL3 = await evaluateProjectL3({
    documentPaths: discovered.files.map((file) => path.join(discovered.docRoot, file)),
    contextRoot: discovered.docRoot,
    git: "git",
  });
  return {
    Scope: scope,
    ProjectRoot: discovered.docRoot,
    InGit: discovered.inGit,
    FileListRule: isFile ? "file" : discovered.scanMode,
    ExcludePatterns: discovered.effectiveExcludes,
    ArticleTypeGuide: path.join(wenlabRoot, "docs", "文章类型路由.md"),
    Specifications: specifications,
    UsesWenlabProjectConvention: sameDirectory(wenlabReal, projectReal),
    MarkdownCount: discovered.files.length,
    MarkdownFiles: discovered.files,
    ProjectL3: projectL3.map(toProjectL3Entry),
  };
}

async function main() {
  const options = parse(process.argv.slice(2));
  if (options.Help || (!options.Path && !options.DocumentPath)) {
    console.log(
      "Usage: node get-audit-context.mjs (-Path <file-or-directory> | -DocumentPath <markdown-file>) [-ArticleType <article-type>] [-WenlabRoot <directory>]"
    );
    return options.Help ? 0 : 2;
  }
  if (options.Path && options.DocumentPath) {
    console.error("[ERROR] -Path and -DocumentPath are mutually exclusive.");
    return 2;
  }
  const result = await getAuditContext({
    scopePath: options.Path ?? undefined,
    documentPath: options.DocumentPath ?? undefined,
    articleType: options.ArticleType ?? undefined,
    wenlabRoot: path.resolve(options.WenlabRoot),
  });
  console.log(JSON.stringify(result, null, 2));
  return 0;
}

const entryPath = process.argv[1] ? await realpath(process.argv[1]).catch(() => null) : null;
if (entryPath && entryPath === (await realpath(fileURLToPath(import.meta.url)))) {
  try {
    process.exitCode = await main();
  } catch (failure) {
    console.error(`[ERROR] ${failure instanceof Error ? failure.message : String(failure)}`);
    process.exitCode = 2;
  }
}
