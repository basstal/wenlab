#!/usr/bin/env node
import { realpath } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { discoverAuditScope } from "../core/docs-audit.mjs";
import { createRuntime, pathExists, repoRoot } from "../core/audit-runtime.mjs";

function parse(argv) {
  const options = { Path: null, WenlabRoot: repoRoot, Help: false };
  const names = new Map([
    ["path", "Path"],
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

export async function getAuditContext({ scopePath, wenlabRoot = repoRoot }) {
  const rulesDirectory = path.join(wenlabRoot, "docs", "rules");
  const l1Path = path.join(rulesDirectory, "l1", "通用写作规范.md");
  const l3Path = path.join(rulesDirectory, "l3", "wenlab项目文档约定.md");
  if (!(await pathExists(l1Path, "file"))) {
    throw new Error(
      `wenlab L1 writing specification not found under ${rulesDirectory}; pass -WenlabRoot.`
    );
  }
  const l3Project = (await pathExists(l3Path, "file")) ? l3Path : null;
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
  return {
    Scope: scope,
    ProjectRoot: discovered.docRoot,
    InGit: discovered.inGit,
    FileListRule: isFile ? "file" : discovered.scanMode,
    ExcludePatterns: discovered.effectiveExcludes,
    ArticleTypeGuide: path.join(wenlabRoot, "docs", "文章类型路由.md"),
    Specifications: {
      L1: l1Path,
      L3Project: l3Project,
    },
    UsesWenlabProjectConvention: sameDirectory(wenlabReal, projectReal),
    MarkdownCount: discovered.files.length,
    MarkdownFiles: discovered.files,
  };
}

async function main() {
  const options = parse(process.argv.slice(2));
  if (options.Help || !options.Path) {
    console.log(
      "Usage: node get-audit-context.mjs -Path <file-or-directory> [-WenlabRoot <directory>]"
    );
    return options.Help ? 0 : 2;
  }
  const result = await getAuditContext({
    scopePath: options.Path,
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
