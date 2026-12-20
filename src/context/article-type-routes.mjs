import fs from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import path from "node:path";

export const ARTICLE_TYPE_RULES_FILE = "文章类型语义判定.csv";
export const ARTICLE_TYPE_ROUTES_FILE = "文章类型路由.csv";

const RULES_HEADERS = ["文档类型", "固定文件名", "判定说明"];
const ROUTE_TYPE_HEADER = "文档类型";
const ROUTE_L2_HEADER = "L2";
const L1_HEADER = /^L1_([1-9]\d*)$/;

function routeError(code, message) {
  const error = new Error(message);
  error.code = code;
  error.RouteError = true;
  return error;
}

function articleTypeMatchKeys(articleTypeText) {
  const aliases = articleTypeText
    .split("、")
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);
  return [articleTypeText, ...aliases];
}

function stripBom(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

export function parseCsv(text) {
  if (typeof text !== "string") {
    throw routeError("ERR_ROUTE_PARSE", "解析 CSV 需要字符串");
  }
  const source = stripBom(text).replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (inQuotes) {
      if (char === '"') {
        if (source[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"') {
      inQuotes = true;
      continue;
    }
    if (char === ",") {
      row.push(field);
      field = "";
      continue;
    }
    if (char === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      continue;
    }
    field += char;
  }
  if (inQuotes) {
    throw routeError("ERR_ROUTE_PARSE", "CSV 存在未闭合的引号");
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((entry) => entry.some((cell) => cell.trim() !== ""));
}

function requireFilePath(filePath, label) {
  if (typeof filePath !== "string" || filePath.length === 0) {
    throw routeError("ERR_ROUTE_PARSE", `读取${label}需要路径`);
  }
  return path.resolve(filePath);
}

async function readTextFile(filePath, label) {
  const absolute = requireFilePath(filePath, label);
  try {
    return { absolute, text: await fs.readFile(absolute, "utf8") };
  } catch (failure) {
    if (failure && failure.code === "ENOENT") {
      throw routeError(
        "ERR_ROUTE_FILE_NOT_READABLE",
        `${label}不存在 (does not exist): ${absolute}`
      );
    }
    if (failure && failure.code === "EACCES") {
      throw routeError("ERR_ROUTE_FILE_NOT_READABLE", `${label}不可读 (not readable): ${absolute}`);
    }
    throw routeError(
      "ERR_ROUTE_FILE_NOT_READABLE",
      `${label}读取失败: ${absolute} (${failure.message})`
    );
  }
}

function headerIndexMap(headers, required, label) {
  const map = new Map();
  for (let index = 0; index < headers.length; index += 1) {
    const name = headers[index].trim();
    if (name.length === 0) {
      throw routeError("ERR_ROUTE_PARSE", `${label}表头存在空列`);
    }
    if (map.has(name)) {
      throw routeError("ERR_ROUTE_PARSE", `${label}表头存在重复列「${name}」`);
    }
    map.set(name, index);
  }
  for (const name of required) {
    if (!map.has(name)) {
      throw routeError("ERR_ROUTE_PARSE", `${label}缺少表头「${name}」`);
    }
  }
  return map;
}

function cellAt(row, index) {
  return index < row.length ? String(row[index] ?? "").trim() : "";
}

function assertRelativeSpecPath(relativePath, articleType, columnName) {
  if (relativePath.length === 0) {
    return;
  }
  const posix = relativePath.split("\\").join("/");
  if (
    path.isAbsolute(relativePath) ||
    /^[A-Za-z]:[\\/]/.test(relativePath) ||
    posix.startsWith("/")
  ) {
    throw routeError(
      "ERR_ROUTE_NON_LOCAL_TARGET",
      `文章类型「${articleType}」的 ${columnName}「${relativePath}」必须是相对路径`
    );
  }
  const segments = posix.split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    throw routeError(
      "ERR_ROUTE_NON_LOCAL_TARGET",
      `文章类型「${articleType}」的 ${columnName}「${relativePath}」不是合法相对路径`
    );
  }
}

function resolveWenlabRelative(wenlabRoot, relativePath) {
  return path.resolve(wenlabRoot, ...relativePath.split("/"));
}

async function assertReadableFile(filePath, articleType, label) {
  try {
    await fs.access(filePath, fsConstants.R_OK);
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) {
      throw routeError(
        "ERR_ROUTE_TARGET_MISSING",
        `文章类型「${articleType}」的 ${label} 不是文件: ${filePath}`
      );
    }
  } catch (failure) {
    if (failure && failure.code === "ENOENT") {
      throw routeError(
        "ERR_ROUTE_TARGET_MISSING",
        `文章类型「${articleType}」的 ${label} 不存在 (does not exist): ${filePath}`
      );
    }
    if (failure && failure.code === "EACCES") {
      throw routeError(
        "ERR_ROUTE_TARGET_MISSING",
        `文章类型「${articleType}」的 ${label} 不可读 (not readable): ${filePath}`
      );
    }
    if (failure && failure.RouteError) {
      throw failure;
    }
    throw routeError(
      "ERR_ROUTE_TARGET_MISSING",
      `文章类型「${articleType}」的 ${label} 无法校验 (${failure.message}): ${filePath}`
    );
  }
}

function collectL1Headers(headers) {
  const numbered = [];
  for (const header of headers) {
    const match = L1_HEADER.exec(header.trim());
    if (match) {
      numbered.push({ name: header.trim(), order: Number(match[1]) });
    }
  }
  numbered.sort((left, right) => left.order - right.order);
  for (let index = 0; index < numbered.length; index += 1) {
    if (numbered[index].order !== index + 1) {
      throw routeError("ERR_ROUTE_PARSE", "文章类型路由的 L1 列必须从 L1_1 起连续编号");
    }
  }
  if (numbered.length === 0) {
    throw routeError("ERR_ROUTE_PARSE", "文章类型路由缺少 L1_1 列");
  }
  return numbered.map((entry) => entry.name);
}

export function parseArticleTypeRulesFromCsv(text) {
  const rows = parseCsv(text);
  if (rows.length === 0) {
    throw routeError("ERR_ROUTE_PARSE", "文章类型语义判定表为空");
  }
  const headers = rows[0].map((cell) => cell.trim());
  const indexes = headerIndexMap(headers, RULES_HEADERS, "文章类型语义判定");
  const rules = [];
  const seenTypes = new Set();
  const seenFiles = new Map();
  for (const row of rows.slice(1)) {
    const articleType = cellAt(row, indexes.get("文档类型"));
    const fileName = cellAt(row, indexes.get("固定文件名"));
    const description = cellAt(row, indexes.get("判定说明"));
    if (articleType.length === 0) {
      throw routeError("ERR_ROUTE_PARSE", "文章类型语义判定表存在「文档类型」为空的行");
    }
    if (description.length === 0) {
      throw routeError("ERR_ROUTE_PARSE", `文章类型「${articleType}」缺少判定说明`);
    }
    if (seenTypes.has(articleType)) {
      throw routeError(
        "ERR_ROUTE_DUPLICATE_KEY",
        `文章类型语义判定表存在重复的文档类型「${articleType}」`
      );
    }
    seenTypes.add(articleType);
    if (fileName.length > 0) {
      const key = fileName.toLowerCase();
      const existing = seenFiles.get(key);
      if (existing !== undefined) {
        throw routeError(
          "ERR_ROUTE_DUPLICATE_KEY",
          `固定文件名「${fileName}」同时属于「${existing}」与「${articleType}」`
        );
      }
      seenFiles.set(key, articleType);
    }
    rules.push({ articleType, fileName, description });
  }
  if (rules.length === 0) {
    throw routeError("ERR_ROUTE_PARSE", "文章类型语义判定表没有数据行");
  }
  assertNoMatchingKeyCollisions(rules);
  return rules;
}

export function parseArticleTypeRoutesFromCsv(text, wenlabRoot) {
  if (typeof wenlabRoot !== "string" || wenlabRoot.length === 0) {
    throw routeError("ERR_ROUTE_PARSE", "解析文章类型路由需要 wenlabRoot");
  }
  const rows = parseCsv(text);
  if (rows.length === 0) {
    throw routeError("ERR_ROUTE_PARSE", "文章类型路由表为空");
  }
  const headers = rows[0].map((cell) => cell.trim());
  headerIndexMap(headers, [ROUTE_TYPE_HEADER, ROUTE_L2_HEADER], "文章类型路由");
  const l1Headers = collectL1Headers(headers);
  const typeIndex = headers.indexOf(ROUTE_TYPE_HEADER);
  const l2Index = headers.indexOf(ROUTE_L2_HEADER);
  const l1Indexes = l1Headers.map((name) => headers.indexOf(name));
  const routes = [];
  const seenTypes = new Set();
  for (const row of rows.slice(1)) {
    const articleType = cellAt(row, typeIndex);
    if (articleType.length === 0) {
      throw routeError("ERR_ROUTE_PARSE", "文章类型路由表存在「文档类型」为空的行");
    }
    if (seenTypes.has(articleType)) {
      throw routeError(
        "ERR_ROUTE_DUPLICATE_KEY",
        `文章类型路由表存在重复的文档类型「${articleType}」`
      );
    }
    seenTypes.add(articleType);
    const l1Relatives = [];
    let seenEmptyL1 = false;
    for (let index = 0; index < l1Indexes.length; index += 1) {
      const relative = cellAt(row, l1Indexes[index]);
      if (relative.length === 0) {
        seenEmptyL1 = true;
        continue;
      }
      if (seenEmptyL1) {
        throw routeError(
          "ERR_ROUTE_INVALID_L1_CELL",
          `文章类型「${articleType}」的 ${l1Headers[index]} 之前存在空的 L1 列`
        );
      }
      assertRelativeSpecPath(relative, articleType, l1Headers[index]);
      l1Relatives.push(relative.split("\\").join("/"));
    }
    const l2RelativeRaw = cellAt(row, l2Index);
    assertRelativeSpecPath(l2RelativeRaw, articleType, ROUTE_L2_HEADER);
    const l2Relative = l2RelativeRaw.length === 0 ? null : l2RelativeRaw.split("\\").join("/");
    const specifications = [...l1Relatives];
    if (l2Relative) {
      specifications.push(l2Relative);
    }
    routes.push({
      articleType,
      l1Relatives,
      l2Relative,
      specifications,
      specificationFiles: specifications.map((relative) =>
        resolveWenlabRelative(wenlabRoot, relative)
      ),
    });
  }
  if (routes.length === 0) {
    throw routeError("ERR_ROUTE_PARSE", "文章类型路由表没有数据行");
  }
  assertNoMatchingKeyCollisions(routes);
  return routes;
}

function assertNoMatchingKeyCollisions(rows) {
  const owner = new Map();
  for (const row of rows) {
    for (const key of articleTypeMatchKeys(row.articleType)) {
      const existing = owner.get(key);
      if (existing !== undefined && existing !== row.articleType) {
        throw routeError(
          "ERR_ROUTE_DUPLICATE_KEY",
          `文档类型匹配键「${key}」同时属于「${existing}」与「${row.articleType}」`
        );
      }
      owner.set(key, row.articleType);
    }
  }
}

export function assertArticleTypeColumnsAlign(rules, routes) {
  const ruleTypes = rules.map((row) => row.articleType);
  const routeTypes = routes.map((row) => row.articleType);
  if (ruleTypes.length !== routeTypes.length) {
    throw routeError(
      "ERR_ROUTE_NO_CORRESPONDENCE",
      `语义判定表与路由表的文档类型数量不一致：${ruleTypes.length} 与 ${routeTypes.length}`
    );
  }
  for (let index = 0; index < ruleTypes.length; index += 1) {
    if (ruleTypes[index] !== routeTypes[index]) {
      throw routeError(
        "ERR_ROUTE_NO_CORRESPONDENCE",
        `语义判定表与路由表的文档类型列未对齐：第 ${index + 1} 行「${ruleTypes[index]}」与「${routeTypes[index]}」`
      );
    }
  }
}

export async function loadArticleTypeRules(rulesFilePath) {
  const { text } = await readTextFile(rulesFilePath, "文章类型语义判定表");
  return parseArticleTypeRulesFromCsv(text);
}

export async function loadArticleTypeRoutes(routeFilePath, wenlabRoot) {
  const absoluteRouteFile = requireFilePath(routeFilePath, "文章类型路由表");
  const root = wenlabRoot
    ? path.resolve(wenlabRoot)
    : path.dirname(path.dirname(absoluteRouteFile));
  const { text } = await readTextFile(absoluteRouteFile, "文章类型路由表");
  return parseArticleTypeRoutesFromCsv(text, root);
}

export async function loadAlignedArticleTypeTables({ rulesFilePath, routeFilePath, wenlabRoot }) {
  const rules = await loadArticleTypeRules(rulesFilePath);
  const routes = await loadArticleTypeRoutes(routeFilePath, wenlabRoot);
  assertArticleTypeColumnsAlign(rules, routes);
  return { rules, routes };
}

export function matchArticleTypeRoute(routes, articleType) {
  if (!Array.isArray(routes)) {
    throw routeError("ERR_ROUTE_PARSE", "matchArticleTypeRoute 需要已解析的路由数组");
  }
  const input = typeof articleType === "string" ? articleType.trim() : "";
  if (input.length === 0) {
    throw routeError("ERR_ROUTE_UNKNOWN_ARTICLE_TYPE", "文章类型为空，无法在路由中查找");
  }
  for (const route of routes) {
    if (articleTypeMatchKeys(route.articleType).includes(input)) {
      return route;
    }
  }
  throw routeError(
    "ERR_ROUTE_UNKNOWN_ARTICLE_TYPE",
    `文章类型路由中找不到「${input}」对应的行：请核对 docs/文章类型路由.csv 的「文档类型」列` +
      `（支持整行原文或顿号分隔别名，去首尾空白后精确匹配）`
  );
}

export function classifyArticleTypeByFileName(documentPath, rules) {
  if (!Array.isArray(rules)) {
    throw routeError("ERR_ROUTE_PARSE", "classifyArticleTypeByFileName 需要已解析的语义判定表");
  }
  const baseName = path.basename(String(documentPath ?? ""));
  if (baseName.length === 0) {
    return {
      articleType: null,
      source: "fallback",
      needsSemanticType: true,
      fileName: "",
    };
  }
  const matched = rules.find(
    (rule) => rule.fileName.length > 0 && rule.fileName.toLowerCase() === baseName.toLowerCase()
  );
  if (!matched) {
    return {
      articleType: null,
      source: "fallback",
      needsSemanticType: true,
      fileName: baseName,
    };
  }
  return {
    articleType: matched.articleType,
    source: "filename",
    needsSemanticType: false,
    fileName: baseName,
  };
}

export async function resolveArticleTypeSpecifications({
  routeFilePath,
  articleType,
  wenlabRoot,
  verifyReadable = true,
} = {}) {
  if (!routeFilePath) {
    throw routeError("ERR_ROUTE_PARSE", "resolveArticleTypeSpecifications 需要 routeFilePath");
  }
  const root = wenlabRoot
    ? path.resolve(wenlabRoot)
    : path.dirname(path.dirname(path.resolve(routeFilePath)));
  const routes = await loadArticleTypeRoutes(routeFilePath, root);
  const route = matchArticleTypeRoute(routes, articleType);
  if (verifyReadable) {
    for (const filePath of route.specificationFiles) {
      await assertReadableFile(filePath, route.articleType, "规范目标");
    }
  }
  return {
    articleType: route.articleType,
    specifications: [...route.specifications],
    specificationFiles: [...route.specificationFiles],
    l2Relative: route.l2Relative,
  };
}

export function toProjectRelativePath(projectRoot, absolutePath) {
  if (!projectRoot || !absolutePath) {
    return null;
  }
  return path.relative(projectRoot, absolutePath).split(path.sep).join("/");
}
