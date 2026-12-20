#!/usr/bin/env node
import fs, { realpath } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { repoRoot } from "../core/audit-runtime.mjs";
import { ARTICLE_TYPE_ROUTES_FILE, loadArticleTypeRoutes } from "./article-type-routes.mjs";

export const ROUTE_RULE_COUNT_THRESHOLD = 60;

const LIST_RULE = /^\s*[-*+]\s+`R(\d+)`/;
const TABLE_RULE = /^\|\s*`R(\d+)`\s*\|/;
const FENCE = /^\s*(```|~~~)/;

function countError(message) {
  const error = new Error(message);
  error.code = "ERR_ROUTE_RULE_COUNT";
  return error;
}

export function countNumberedRules(text) {
  if (typeof text !== "string") {
    throw countError("计数规范条文需要字符串");
  }
  const ids = new Set();
  let inFence = false;
  for (const line of text.split(/\r?\n/)) {
    if (FENCE.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) {
      continue;
    }
    const hit = LIST_RULE.exec(line) || TABLE_RULE.exec(line);
    if (hit) {
      ids.add(hit[1]);
    }
  }
  return ids.size;
}

async function readSpecification(wenlabRoot, relativePath) {
  const absolute = path.resolve(wenlabRoot, ...relativePath.split("/"));
  try {
    return await fs.readFile(absolute, "utf8");
  } catch (failure) {
    const reason = failure instanceof Error ? failure.message : String(failure);
    throw countError(`规范文件不可读: ${relativePath} (${reason})`);
  }
}

export async function countRouteRuleTotals({
  wenlabRoot = repoRoot,
  threshold = ROUTE_RULE_COUNT_THRESHOLD,
} = {}) {
  if (!Number.isInteger(threshold) || threshold < 0) {
    throw countError(`阈值必须是非负整数（收到「${String(threshold)}」）`);
  }
  const root = path.resolve(wenlabRoot);
  const routeFilePath = path.join(root, "docs", ARTICLE_TYPE_ROUTES_FILE);
  const routes = await loadArticleTypeRoutes(routeFilePath, root);
  const fileCounts = new Map();
  const types = [];
  for (const route of routes) {
    const files = [];
    let total = 0;
    for (const relative of route.specifications) {
      if (!fileCounts.has(relative)) {
        const text = await readSpecification(root, relative);
        fileCounts.set(relative, countNumberedRules(text));
      }
      const count = fileCounts.get(relative);
      files.push({ Path: relative, Count: count });
      total += count;
    }
    types.push({
      ArticleType: route.articleType,
      Total: total,
      Files: files,
    });
  }
  const exceededTypes = types.filter((entry) => entry.Total > threshold);
  return {
    Threshold: threshold,
    Exceeded: exceededTypes.length > 0,
    Types: types,
    ExceededTypes: exceededTypes.map((entry) => ({
      ArticleType: entry.ArticleType,
      Total: entry.Total,
    })),
  };
}

function parse(argv) {
  const options = {
    WenlabRoot: repoRoot,
    Threshold: ROUTE_RULE_COUNT_THRESHOLD,
    Help: false,
  };
  const names = new Map([
    ["wenlabroot", "WenlabRoot"],
    ["wenlab-root", "WenlabRoot"],
    ["threshold", "Threshold"],
    ["help", "Help"],
    ["h", "Help"],
  ]);
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    const equal = token.indexOf("=");
    const raw = equal >= 0 ? token.slice(0, equal) : token;
    const key = names.get(raw.replace(/^--?/, "").toLowerCase());
    if (!key) {
      throw countError(`Unknown option: ${raw}`);
    }
    if (key === "Help") {
      options.Help = true;
      continue;
    }
    const value = equal >= 0 ? token.slice(equal + 1) : argv[++index];
    if (value === undefined) {
      throw countError(`Option ${raw} requires a value.`);
    }
    if (key === "Threshold") {
      const parsed = Number(value);
      if (!Number.isInteger(parsed) || parsed < 0) {
        throw countError(`阈值必须是非负整数（收到「${value}」）`);
      }
      options.Threshold = parsed;
      continue;
    }
    options[key] = value;
  }
  return options;
}

async function main() {
  const options = parse(process.argv.slice(2));
  if (options.Help) {
    console.log(
      "Usage: node count-route-rules.mjs [-WenlabRoot <directory>] [-Threshold <non-negative-integer>]"
    );
    return 0;
  }
  const result = await countRouteRuleTotals({
    wenlabRoot: path.resolve(options.WenlabRoot),
    threshold: options.Threshold,
  });
  console.log(JSON.stringify(result, null, 2));
  if (result.Exceeded) {
    const lines = result.ExceededTypes.map((entry) => `${entry.ArticleType}: ${entry.Total}`);
    console.error(`[ERROR] 文章类型规范编号合计超过阈值 ${result.Threshold}：${lines.join("；")}`);
    return 1;
  }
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
