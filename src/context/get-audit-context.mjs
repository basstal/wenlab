#!/usr/bin/env node
import { realpath } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { discoverAuditScope } from "../core/docs-audit.mjs";
import { createRuntime, pathExists, repoRoot } from "../core/audit-runtime.mjs";
import { evaluateProjectL3, findNearestExistingParent } from "./project-l3.mjs";
import {
  ARTICLE_TYPE_ROUTES_FILE,
  ARTICLE_TYPE_RULES_FILE,
  classifyArticleTypeByFileName,
  loadAlignedArticleTypeTables,
  matchArticleTypeRoute,
  toProjectRelativePath,
} from "./article-type-routes.mjs";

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

function tablePaths(wenlabRoot) {
  return {
    rulesFilePath: path.join(wenlabRoot, "docs", ARTICLE_TYPE_RULES_FILE),
    routeFilePath: path.join(wenlabRoot, "docs", ARTICLE_TYPE_ROUTES_FILE),
  };
}

async function assertTablesExist(wenlabRoot) {
  const { rulesFilePath, routeFilePath } = tablePaths(wenlabRoot);
  if (!(await pathExists(routeFilePath, "file"))) {
    throw new Error(
      `article type route file (docs/${ARTICLE_TYPE_ROUTES_FILE}) not found under ${wenlabRoot}; pass -WenlabRoot.`
    );
  }
  if (!(await pathExists(rulesFilePath, "file"))) {
    throw new Error(
      `article type rules file (docs/${ARTICLE_TYPE_RULES_FILE}) not found under ${wenlabRoot}; pass -WenlabRoot.`
    );
  }
  return { rulesFilePath, routeFilePath };
}

function mergeSpecifications({ routeSpecifications, routeFiles, l3Entry, wenlabRoot }) {
  const specifications = [...routeSpecifications];
  const specificationFiles = [...routeFiles];
  if (l3Entry?.Status === "matched" && l3Entry.SpecificationPath) {
    const relative =
      l3Entry.ProjectRoot !== null
        ? toProjectRelativePath(l3Entry.ProjectRoot, l3Entry.SpecificationPath)
        : toProjectRelativePath(wenlabRoot, l3Entry.SpecificationPath);
    if (relative) {
      specifications.push(relative);
      specificationFiles.push(l3Entry.SpecificationPath);
    }
  }
  return { specifications, specificationFiles };
}

async function resolveDocumentRoute({ documentPath, explicitType, tables, l3Entry, wenlabRoot }) {
  let articleType = null;
  let source;
  let needsSemanticType = false;
  if (typeof explicitType === "string" && explicitType.trim() !== "") {
    articleType = matchArticleTypeRoute(tables.routes, explicitType.trim()).articleType;
    source = "explicit";
  } else if (documentPath) {
    const classified = classifyArticleTypeByFileName(documentPath, tables.rules);
    articleType = classified.articleType;
    source = classified.source;
    needsSemanticType = classified.needsSemanticType;
  } else {
    needsSemanticType = true;
    source = "fallback";
  }

  let routeSpecifications = [];
  let routeFiles = [];
  if (articleType) {
    const route = matchArticleTypeRoute(tables.routes, articleType);
    routeSpecifications = [...route.specifications];
    routeFiles = [...route.specificationFiles];
    for (const filePath of routeFiles) {
      try {
        await realpath(filePath);
      } catch {
        throw new Error(
          `文章类型「${articleType}」的规范目标不存在或不可读 (does not exist): ${filePath}`
        );
      }
    }
  }

  const merged = mergeSpecifications({
    routeSpecifications,
    routeFiles,
    l3Entry,
    wenlabRoot,
  });
  return {
    ArticleType: articleType,
    ArticleTypeSource: source,
    NeedsSemanticType: needsSemanticType,
    Specifications: merged.specifications,
    SpecificationFiles: merged.specificationFiles,
  };
}

async function buildSingleDocumentContext({ documentPath, wenlabRoot, explicitType, tables }) {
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
  const routed = await resolveDocumentRoute({
    documentPath: resolved,
    explicitType,
    tables,
    l3Entry: toProjectL3Entry(entry),
    wenlabRoot,
  });
  return {
    Scope: resolved,
    DocumentPath: resolved,
    ProjectRoot: entry.projectRoot,
    InGit: entry.projectRoot !== null,
    FileListRule: "file",
    ExcludePatterns: [],
    ArticleTypeGuide: tablePaths(wenlabRoot).routeFilePath,
    ArticleTypeRules: tablePaths(wenlabRoot).rulesFilePath,
    ArticleType: routed.ArticleType,
    ArticleTypeSource: routed.ArticleTypeSource,
    NeedsSemanticType: routed.NeedsSemanticType,
    Specifications: routed.Specifications,
    SpecificationFiles: routed.SpecificationFiles,
    UsesWenlabProjectConvention: sameDirectory(wenlabReal, projectReal),
    MarkdownCount: 1,
    MarkdownFiles: [entry.path],
    ProjectL3: [toProjectL3Entry(entry)],
    Documents: [
      {
        Path: entry.path,
        DocumentPath: resolved,
        ...routed,
        ProjectL3: toProjectL3Entry(entry),
      },
    ],
  };
}

export async function getAuditContext({
  scopePath,
  documentPath,
  articleType,
  wenlabRoot = repoRoot,
}) {
  const { rulesFilePath, routeFilePath } = await assertTablesExist(wenlabRoot);
  const tables = await loadAlignedArticleTypeTables({
    rulesFilePath,
    routeFilePath,
    wenlabRoot,
  });
  if (articleType !== undefined && articleType !== null) {
    if (typeof articleType !== "string" || articleType.trim().length === 0) {
      throw new Error(
        `-ArticleType 不能为空（收到「${String(articleType)}」）：请提供 docs/${ARTICLE_TYPE_ROUTES_FILE} 中登记的文档类型或其顿号分隔别名。`
      );
    }
  }
  const explicitType =
    typeof articleType === "string" && articleType.trim() !== "" ? articleType.trim() : null;

  if (documentPath) {
    return await buildSingleDocumentContext({
      documentPath,
      wenlabRoot,
      explicitType,
      tables,
    });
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
  if (isFile) {
    return await buildSingleDocumentContext({
      documentPath: scope,
      wenlabRoot,
      explicitType,
      tables,
    });
  }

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
  const documents = [];
  for (let index = 0; index < discovered.files.length; index += 1) {
    const relative = discovered.files[index];
    const absolute = path.join(discovered.docRoot, relative);
    const routed = await resolveDocumentRoute({
      documentPath: absolute,
      explicitType,
      tables,
      l3Entry: toProjectL3Entry(projectL3[index]),
      wenlabRoot,
    });
    documents.push({
      Path: relative,
      DocumentPath: absolute,
      ...routed,
      ProjectL3: toProjectL3Entry(projectL3[index]),
    });
  }

  let scoped;
  if (explicitType) {
    const route = matchArticleTypeRoute(tables.routes, explicitType);
    scoped = {
      ArticleType: route.articleType,
      ArticleTypeSource: "explicit",
      NeedsSemanticType: false,
      Specifications: [...route.specifications],
      SpecificationFiles: [...route.specificationFiles],
    };
  } else if (documents.length === 1) {
    scoped = documents[0];
  } else {
    scoped = {
      ArticleType: null,
      ArticleTypeSource: null,
      NeedsSemanticType: documents.some((entry) => entry.NeedsSemanticType),
      Specifications: [],
      SpecificationFiles: [],
    };
  }

  return {
    Scope: scope,
    ProjectRoot: discovered.docRoot,
    InGit: discovered.inGit,
    FileListRule: isFile ? "file" : discovered.scanMode,
    ExcludePatterns: discovered.effectiveExcludes,
    ArticleTypeGuide: routeFilePath,
    ArticleTypeRules: rulesFilePath,
    ArticleType: scoped.ArticleType,
    ArticleTypeSource: scoped.ArticleTypeSource,
    NeedsSemanticType: scoped.NeedsSemanticType,
    Specifications: scoped.Specifications,
    SpecificationFiles: scoped.SpecificationFiles,
    UsesWenlabProjectConvention: sameDirectory(wenlabReal, projectReal),
    MarkdownCount: discovered.files.length,
    MarkdownFiles: discovered.files,
    ProjectL3: projectL3.map(toProjectL3Entry),
    Documents: documents,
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
