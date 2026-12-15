// src/context/article-type-routes.mjs
//
// 文章类型路由解析模块（T003，多篇 L1 路由）。
//
// 数据来源：`docs/文章类型路由.md` 中标题为 `# L1` 与 `# L2` 的 Markdown 表格。
// 只解析紧跟在 `# L1` 与 `# L2` 标题后的第一张表；`# L2` 下方的判定示例表会被忽略。
//
// L1 单元格规则（严格遵守 FR-001，被测试固定，勿改）：
// - 先去首尾空白；整格为「无」→ 返回空数组 `[]`。
// - 否则按行拆分：支持表格内换行标签 `<br>` / `<br/>` / `<br />`（大小写不敏感）
//   与真实换行 `\r?\n`。
// - 拆分后的每一段（去首尾空白）不得为空：末尾多余 `<br>` 或空白项视为非法。
// - 每一段必须且仅必须是单个完整的 Markdown 链接 `[文本](目标)`，
//   整行匹配 `^\[[^\]]+\]\(([^)\s]+)\)$`，链接目标不可为空；
//   拒绝逗号/顿号串联、无序列表符号（`- ` / `* ` / `+ ` 前缀）、「无」与链接混写、
//   以及非链接纯文本。
// - 拆分后任何一段为「无」即构成「无」与链接混写，整个单元格非法。
//
// L2 单元格规则：整格为「无」→ 返回 `null`；否则必须恰好是单个完整的 Markdown 链接，
// 否则抛出包含文章类型名称与原因的错误。
//
// 链接目标解析规则：相对链接目标以路由文件所在目录（`path.dirname(routeFilePath)`，
// 即 `docs/`）为基准用 `path.resolve` 解析为绝对路径；目标若含 `#anchor` 片段，
// 先截去片段再解析文件路径（返回值为文件绝对路径）；目标为 `http://`、`https://`
// 等非本地 URI 时判为非法并报错。自上而下的声明顺序在 `l1Paths` 中保留。
//
// 文章类型匹配规则（被测试固定，勿改）：
// - 每行「文章类型」列原文（去首尾空白）作为整行键，同时把该行按中文顿号「、」
//   拆分后的每一个去空白别名作为别名键（例如「项目计划、项目设计文档」的别名键为
//   「项目计划」与「项目设计文档」）。
// - 查找输入 `articleType` 先去首尾空白且必须非空；按精确字符串相等匹配整行键或任一
//   别名键，命中最先出现的行。
// - 未命中任何行时抛出包含该输入与失败原因的错误。
// - 「# L1」与「# L2」表的行集合必须一一对应（键集合相等）；表内存在重复键、两表
//   无法对应、或合并后的匹配键发生冲突时均明确抛出错误。
//
// 错误消息约定（FR-019）：所有解析/查找/可读性错误必须包含受影响的文章类型名称与
// 清晰原因（例如非法单元格、链接混写、未知类型、目标不存在 does not exist、
// 目标不可读 not readable 等），供上层输出到 stderr。

import fs from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import path from "node:path";

/** 单个完整 Markdown 链接：`[文本](目标)`，目标不可含空格或 `)`，且不可为空。 */
const SINGLE_LINK = /^\[[^\]]+\]\(([^)\s]+)\)$/;

/** `# L1` 与 `# L2` 标题。 */
const L1_HEADING = /^#+\s*L1\s*$/;
const L2_HEADING = /^#+\s*L2\s*$/;

/** 创建带错误码的路由错误。 */
function routeError(code, message) {
  const error = new Error(message);
  error.code = code;
  error.RouteError = true;
  return error;
}

/** 该行「文章类型」列文本的匹配键集合：整行原文 + 顿号分隔的全部去空白别名。 */
function articleTypeMatchKeys(articleTypeText) {
  const aliases = articleTypeText
    .split("、")
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);
  return [articleTypeText, ...aliases];
}

/**
 * 把单个链接目标解析为绝对文件路径。
 * @param {string} target 链接目标（不含外层括号）。
 * @param {string} baseDirectory 路由文件所在目录（解析相对链接的基准）。
 * @param {string} articleType 当前行文章类型（用于错误消息）。
 * @param {string} layer "L1" 或 "L2"（用于错误消息）。
 */
function resolveLinkTarget(target, baseDirectory, articleType, layer) {
  const filePart = target.split("#")[0];
  if (filePart.length === 0) {
    throw routeError(
      "ERR_ROUTE_NON_LOCAL_TARGET",
      `文章类型「${articleType}」的 ${layer} 链接目标「${target}」无法解析为文件路径：目标缺失文件部分`
    );
  }
  if (!/^[a-zA-Z]:[\\/]/.test(filePart) && !filePart.startsWith("/") && /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(filePart)) {
    throw routeError(
      "ERR_ROUTE_NON_LOCAL_TARGET",
      `文章类型「${articleType}」的 ${layer} 链接目标「${target}」不是本地文件路径（相对链接需相对 ${baseDirectory} 解析）`
    );
  }
  return path.resolve(baseDirectory, filePart);
}

/**
 * 解析单个 L1 单元格（FR-001）。
 * @returns {string[]} 有序的 L1 绝对路径数组；整格「无」返回空数组。
 */
function parseL1Cell(cellRaw, articleType, baseDirectory) {
  const trimmed = cellRaw.trim();
  if (trimmed === "无") {
    return [];
  }
  const parts = trimmed
    .replace(/<\s*br\s*\/?\s*>/gi, "\n")
    .split(/\r?\n/)
    .map((segment) => segment.trim());
  const emptyIndex = parts.findIndex((part) => part === "");
  if (emptyIndex >= 0) {
    throw routeError(
      "ERR_ROUTE_INVALID_L1_CELL",
      `文章类型「${articleType}」的 L1 单元格包含空条目（第 ${emptyIndex + 1} 段）：` +
        `单元格内每个条目必须是完整的 Markdown 链接，不允许空行或多余 <br>`
    );
  }
  const noneIndex = parts.findIndex((part) => part === "无");
  if (noneIndex >= 0) {
    throw routeError(
      "ERR_ROUTE_INVALID_L1_CELL",
      `文章类型「${articleType}」的 L1 单元格把「无」与链接/其他条目混写：` +
        `「无」只能作为整个单元格单独出现，不能与 Markdown 链接并列`
    );
  }
  return parts.map((part) => {
    const match = SINGLE_LINK.exec(part);
    if (!match) {
      throw routeError(
        "ERR_ROUTE_INVALID_L1_CELL",
        `文章类型「${articleType}」的 L1 单元格存在非法条目「${part}」：` +
          `每行必须且仅是一个完整的 Markdown 链接 [文本](目标)，` +
          `不允许逗号/顿号串联、无序列表符号（- /* /+ 前缀）、「无」与链接混写或非链接纯文本`
      );
    }
    return resolveLinkTarget(match[1], baseDirectory, articleType, "L1");
  });
}

/**
 * 解析单个 L2 单元格。
 * @returns {string|null} L2 绝对路径；整格「无」返回 `null`。
 */
function parseL2Cell(cellRaw, articleType, baseDirectory) {
  const trimmed = cellRaw.trim();
  if (trimmed === "无") {
    return null;
  }
  const match = SINGLE_LINK.exec(trimmed);
  if (!match) {
    throw routeError(
      "ERR_ROUTE_INVALID_L2_CELL",
      `文章类型「${articleType}」的 L2 单元格「${trimmed}」非法：` +
        `必须为「无」或恰好一个完整的 Markdown 链接 [文本](目标)`
    );
  }
  return resolveLinkTarget(match[1], baseDirectory, articleType, "L2");
}

/** 按行号查找标题；找不到返回 -1。 */
function findHeadingIndex(lines, headingPattern) {
  for (let index = 0; index < lines.length; index += 1) {
    if (headingPattern.test(lines[index])) {
      return index;
    }
  }
  return -1;
}

/** 提取标题后出现的第一张表格（连续以 `|` 开头的行）。 */
function extractFirstTableLines(lines, headingIndex) {
  for (let index = headingIndex + 1; index < lines.length; index += 1) {
    const line = lines[index].trim();
    if (line.startsWith("|")) {
      const block = [];
      let cursor = index;
      while (cursor < lines.length && lines[cursor].trim().startsWith("|")) {
        block.push(lines[cursor]);
        cursor += 1;
      }
      return block;
    }
  }
  return null;
}

/** 把表格行拆成单元格；去除首尾管道符，逐格去空白。 */
function splitTableRow(line) {
  const trimmed = line.trim();
  const body = trimmed.startsWith("|") ? trimmed.slice(1) : trimmed;
  const withoutTrailing = body.endsWith("|") ? body.slice(0, -1) : body;
  return withoutTrailing.split("|").map((cell) => cell.trim());
}

/** 解析表格块，返回 `{ raw, cells }` 行列表（已剔除分隔行）。 */
function parseTableRows(block, tableName) {
  const rows = [];
  for (let index = 0; index < block.length; index += 1) {
    const cells = splitTableRow(block[index]);
    if (index === 1 && cells.length >= 1 && cells.every((cell) => /^:?-+:?$/.test(cell))) {
      continue;
    }
    rows.push({ raw: block[index], cells });
  }
  return rows;
}

/** 校验表格数据行结构，返回 `{ articleType, cell }` 列表（第一行为表头，跳过）。 */
function parseDataTable(rows, tableName) {
  const data = [];
  for (const row of rows.slice(1)) {
    if (row.cells.length < 2) {
      throw routeError(
        "ERR_ROUTE_PARSE",
        `「${tableName}」表存在列数不足的行：${row.raw}`
      );
    }
    const articleType = row.cells[0].trim();
    if (articleType.length === 0) {
      throw routeError(
        "ERR_ROUTE_PARSE",
        `「${tableName}」表存在「文章类型」为空的行：${row.raw}`
      );
    }
    data.push({ articleType, cell: row.cells[1].trim() });
  }
  return data;
}

/** 表内不得出现重复的文章类型键。 */
function assertNoDuplicateKeys(rows, tableName) {
  const seen = new Set();
  for (const row of rows) {
    if (seen.has(row.articleType)) {
      throw routeError(
        "ERR_ROUTE_DUPLICATE_KEY",
        `「${tableName}」表存在重复的文章类型「${row.articleType}」`
      );
    }
    seen.add(row.articleType);
  }
}

/** 「# L1」与「# L2」表的行集合必须一一对应。 */
function assertCorrespondence(l1Rows, l2Rows) {
  const l1Set = new Set(l1Rows.map((row) => row.articleType));
  const l2Set = new Set(l2Rows.map((row) => row.articleType));
  for (const typeName of l1Set) {
    if (!l2Set.has(typeName)) {
      throw routeError(
        "ERR_ROUTE_NO_CORRESPONDENCE",
        `文章类型路由的「# L1」与「# L2」表无法对应：类型「${typeName}」只在 L1 表出现，L2 表缺少该行`
      );
    }
  }
  for (const typeName of l2Set) {
    if (!l1Set.has(typeName)) {
      throw routeError(
        "ERR_ROUTE_NO_CORRESPONDENCE",
        `文章类型路由的「# L1」与「# L2」表无法对应：类型「${typeName}」只在 L2 表出现，L1 表缺少该行`
      );
    }
  }
}

/** 合并后的匹配键不得被两个不同的文章类型行共享（歧义检查）。 */
function assertNoMatchingKeyCollisions(routes) {
  const owner = new Map();
  for (const route of routes) {
    for (const key of articleTypeMatchKeys(route.articleType)) {
      const existing = owner.get(key);
      if (existing !== undefined && existing !== route.articleType) {
        throw routeError(
          "ERR_ROUTE_DUPLICATE_KEY",
          `文章类型路由存在重复匹配键「${key}」：同时属于「${existing}」与「${route.articleType}」`
        );
      }
      owner.set(key, route.articleType);
    }
  }
}

/**
 * 从 Markdown 文本解析文章类型路由（`# L1` 与 `# L2` 表）。
 * 只做结构与语法校验（含相对链接解析），不校验目标文件是否可读。
 *
 * @param {string} markdown 路由文件文本内容。
 * @param {string} routeFilePath 路由文件的路径（相对链接以 `path.dirname` 为基准解析）。
 * @returns {Array<{articleType: string, l1Paths: string[], l2Path: string|null}>}
 *   按表格声明顺序排列的路由项。
 */
export function parseArticleTypeRoutesFromMarkdown(markdown, routeFilePath) {
  if (typeof markdown !== "string") {
    throw routeError("ERR_ROUTE_PARSE", "解析文章类型路由需要 markdown 字符串");
  }
  if (typeof routeFilePath !== "string" || routeFilePath.length === 0) {
    throw routeError("ERR_ROUTE_PARSE", "解析文章类型路由需要 routeFilePath 路径");
  }
  const absoluteRouteFile = path.resolve(routeFilePath);
  const baseDirectory = path.dirname(absoluteRouteFile);
  const lines = markdown.split(/\r?\n/);

  const l1Heading = findHeadingIndex(lines, L1_HEADING);
  const l2Heading = findHeadingIndex(lines, L2_HEADING);
  if (l1Heading < 0) {
    throw routeError("ERR_ROUTE_PARSE", "文章类型路由中未找到「# L1」标题");
  }
  if (l2Heading < 0) {
    throw routeError("ERR_ROUTE_PARSE", "文章类型路由中未找到「# L2」标题");
  }

  const l1Block = extractFirstTableLines(lines, l1Heading);
  const l2Block = extractFirstTableLines(lines, l2Heading);
  if (!l1Block) {
    throw routeError("ERR_ROUTE_PARSE", "「# L1」标题后未找到 Markdown 表格");
  }
  if (!l2Block) {
    throw routeError("ERR_ROUTE_PARSE", "「# L2」标题后未找到 Markdown 表格");
  }

  const l1Data = parseDataTable(parseTableRows(l1Block, "L1"), "L1");
  const l2Data = parseDataTable(parseTableRows(l2Block, "L2"), "L2");

  assertNoDuplicateKeys(l1Data, "L1");
  assertNoDuplicateKeys(l2Data, "L2");
  assertCorrespondence(l1Data, l2Data);

  const l2ByType = new Map(l2Data.map((row) => [row.articleType, row.cell]));
  const routes = l1Data.map((row) => {
    const l1Paths = parseL1Cell(row.cell, row.articleType, baseDirectory);
    const l2Path = parseL2Cell(l2ByType.get(row.articleType), row.articleType, baseDirectory);
    return { articleType: row.articleType, l1Paths, l2Path };
  });

  assertNoMatchingKeyCollisions(routes);
  return routes;
}

/**
 * 读取并解析路由文件。
 * @param {string} routeFilePath 路由文件路径。
 * @returns {Promise<Array<{articleType: string, l1Paths: string[], l2Path: string|null}>>}
 */
export async function loadArticleTypeRoutes(routeFilePath) {
  if (typeof routeFilePath !== "string" || routeFilePath.length === 0) {
    throw routeError("ERR_ROUTE_PARSE", "读取文章类型路由需要 routeFilePath 路径");
  }
  const absoluteRouteFile = path.resolve(routeFilePath);
  let markdown;
  try {
    markdown = await fs.readFile(absoluteRouteFile, "utf8");
  } catch (failure) {
    if (failure && failure.code === "ENOENT") {
      throw routeError(
        "ERR_ROUTE_FILE_NOT_READABLE",
        `文章类型路由文件不存在 (does not exist): ${absoluteRouteFile}`
      );
    }
    if (failure && failure.code === "EACCES") {
      throw routeError(
        "ERR_ROUTE_FILE_NOT_READABLE",
        `文章类型路由文件不可读 (not readable): ${absoluteRouteFile}`
      );
    }
    throw routeError(
      "ERR_ROUTE_FILE_NOT_READABLE",
      `文章类型路由文件读取失败: ${absoluteRouteFile} (${failure.message})`
    );
  }
  return parseArticleTypeRoutesFromMarkdown(markdown, absoluteRouteFile);
}

/**
 * 按文章类型在已解析的路由中查找。
 * 匹配规则见模块顶部注释：整行原文或顿号分隔别名，精确匹配。
 *
 * @param {Array<{articleType: string, l1Paths: string[], l2Path: string|null}>} routes
 * @param {string} articleType 查找输入（去首尾空白、非空）。
 * @returns {{articleType: string, l1Paths: string[], l2Path: string|null}}
 * @throws 未命中时抛出包含输入与原因的错误。
 */
export function matchArticleTypeRoute(routes, articleType) {
  if (!Array.isArray(routes)) {
    throw routeError("ERR_ROUTE_PARSE", "matchArticleTypeRoute 需要已解析的路由数组");
  }
  const input = typeof articleType === "string" ? articleType.trim() : "";
  if (input.length === 0) {
    throw routeError(
      "ERR_ROUTE_UNKNOWN_ARTICLE_TYPE",
      "文章类型为空，无法在路由中查找（匹配规则：整行原文或顿号分隔别名）"
    );
  }
  for (const route of routes) {
    if (articleTypeMatchKeys(route.articleType).includes(input)) {
      return route;
    }
  }
  throw routeError(
    "ERR_ROUTE_UNKNOWN_ARTICLE_TYPE",
    `文章类型路由中找不到「${input}」对应的行：请核对 docs/文章类型路由.md 的「文章类型」列` +
      `（支持整行原文或顿号分隔别名，去首尾空白后精确匹配）`
  );
}

/**
 * 校验单个规范目标文件存在且可读。
 * @param {string} filePath 规范文件绝对路径。
 * @param {string} articleType 受影响文章类型（用于错误消息）。
 * @param {string} layer "L1" 或 "L2"。
 */
async function assertReadableFile(filePath, articleType, layer) {
  try {
    await fs.access(filePath, fsConstants.R_OK);
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) {
      throw routeError(
        "ERR_ROUTE_TARGET_MISSING",
        `文章类型「${articleType}」的 ${layer} 规范目标不是文件: ${filePath}`
      );
    }
  } catch (failure) {
    if (failure && failure.code === "ENOENT") {
      throw routeError(
        "ERR_ROUTE_TARGET_MISSING",
        `文章类型「${articleType}」的 ${layer} 规范目标文件不存在 (does not exist): ${filePath}`
      );
    }
    if (failure && failure.code === "EACCES") {
      throw routeError(
        "ERR_ROUTE_TARGET_MISSING",
        `文章类型「${articleType}」的 ${layer} 规范目标不可读 (not readable): ${filePath}`
      );
    }
    if (failure && failure.RouteError) {
      throw failure;
    }
    throw routeError(
      "ERR_ROUTE_TARGET_MISSING",
      `文章类型「${articleType}」的 ${layer} 规范目标无法校验 (${failure.message}): ${filePath}`
    );
  }
}

/**
 * 按文章类型解析其路由规格（L1 列表与 L2），可选校验目标文件可读。
 *
 * @param {{routeFilePath: string, articleType: string, verifyReadable?: boolean}} options
 * @returns {Promise<{articleType: string, l1Paths: string[], l2Path: string|null}>}
 * @throws 路由文件缺失/不可读、表格非法、类型未知、目标缺失/不可读时抛出
 *   包含文章类型名称与原因的错误。
 */
export async function resolveArticleTypeSpecifications({ routeFilePath, articleType, verifyReadable = true } = {}) {
  if (!routeFilePath) {
    throw routeError("ERR_ROUTE_PARSE", "resolveArticleTypeSpecifications 需要 routeFilePath");
  }
  const routes = await loadArticleTypeRoutes(routeFilePath);
  const route = matchArticleTypeRoute(routes, articleType);
  if (verifyReadable) {
    for (const l1Path of route.l1Paths) {
      await assertReadableFile(l1Path, route.articleType, "L1");
    }
    if (route.l2Path) {
      await assertReadableFile(route.l2Path, route.articleType, "L2");
    }
  }
  return { articleType: route.articleType, l1Paths: [...route.l1Paths], l2Path: route.l2Path };
}
