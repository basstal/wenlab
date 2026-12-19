// src/review/evidence-audit-input.mjs — 审阅报告汇总中的可解析上下文。
//
// audit-input.md 同时给人阅读范围与结论，并给工具读取复核 SHA、仓库根、
// 模型来源、审阅文档和条目登记。capture 把 --context 与复核 SHA 写入
// 「## 审阅上下文」。旧批次若仍有 batch/context.json，读取方可回退。

import { OUTPUT_AUDIT_INPUT_NAME, OUTPUT_CONTEXT_NAME, readOutputFile } from "./evidence-store.mjs";

export const AUDIT_CONTEXT_HEADING = "## 审阅上下文";

const FIELD_RE = /^-\s+([^：:]+)[：:]\s*(.*)$/u;

function stripTicks(value) {
  const text = String(value ?? "").trim();
  const match = text.match(/^`([^`]*)`$/u);
  return match ? match[1].trim() : text;
}

function fieldLine(label, value) {
  const text = String(value ?? "").trim();
  return `- ${label}：${text === "" ? "无" : text.includes("`") ? text : `\`${text}\``}`;
}

function splitTableRow(line) {
  const trimmed = String(line ?? "").trim();
  if (!trimmed.startsWith("|")) {
    return null;
  }
  return trimmed
    .replace(/^\|/u, "")
    .replace(/\|$/u, "")
    .split("|")
    .map((cell) => stripTicks(cell));
}

function isSeparatorRow(cells) {
  return cells.every((cell) => /^:?-{3,}:?$/u.test(cell.replace(/\s+/g, "")));
}

function sectionBody(text, heading) {
  const lines = String(text ?? "")
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .split("\n");
  const start = lines.findIndex((line) => line.trim() === heading);
  if (start < 0) {
    return null;
  }
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (/^##\s+/u.test(lines[index])) {
      end = index;
      break;
    }
  }
  return lines.slice(start + 1, end);
}

function parseLabeledFields(lines) {
  const fields = new Map();
  for (const line of lines) {
    const match = line.trim().match(FIELD_RE);
    if (match) {
      fields.set(match[1].trim(), stripTicks(match[2]));
    }
  }
  return fields;
}

function parseTable(lines) {
  const rows = [];
  let headers = null;
  for (const line of lines) {
    const cells = splitTableRow(line);
    if (cells === null) {
      continue;
    }
    if (headers === null) {
      headers = cells;
      continue;
    }
    if (isSeparatorRow(cells)) {
      continue;
    }
    const row = {};
    headers.forEach((header, index) => {
      row[header] = cells[index] ?? "";
    });
    rows.push(row);
  }
  return rows;
}

function documentsFromContext(contextData) {
  const documents = [];
  const push = (entry) => {
    if (typeof entry === "string" && entry.trim() !== "") {
      documents.push({ document: entry.trim().replace(/\\/g, "/") });
      return;
    }
    if (entry !== null && typeof entry === "object" && typeof entry.document === "string") {
      documents.push({
        document: entry.document.trim().replace(/\\/g, "/"),
        articleType: entry.articleType ?? "",
        L1: Array.isArray(entry.L1) ? entry.L1 : entry.L1 ? [entry.L1] : [],
        L2: entry.L2 ?? "",
        L3: entry.L3 ?? "",
      });
    }
  };
  if (Array.isArray(contextData?.documents)) {
    for (const entry of contextData.documents) {
      push(entry);
    }
  }
  if (typeof contextData?.target?.document === "string") {
    push(contextData.target.document);
  }
  const seen = new Set();
  return documents.filter((entry) => {
    if (entry.document === "" || seen.has(entry.document)) {
      return false;
    }
    seen.add(entry.document);
    return true;
  });
}

function itemsFromContext(contextData) {
  if (!Array.isArray(contextData?.items)) {
    return [];
  }
  return contextData.items
    .filter((entry) => entry !== null && typeof entry === "object")
    .map((entry) => ({
      itemId: typeof entry.itemId === "string" ? entry.itemId.trim() : "",
      modelSource: typeof entry.modelSource === "string" ? entry.modelSource.trim() : "",
      thinking: typeof entry.thinking === "string" ? entry.thinking.trim() : "",
    }));
}

/** 把上下文对象写成 audit-input.md 中的「## 审阅上下文」节。 */
export function renderAuditContextSection(contextData) {
  const documents = documentsFromContext(contextData);
  const items = itemsFromContext(contextData);
  const runtimeModel =
    typeof contextData?.models?.runtime?.model === "string"
      ? contextData.models.runtime.model.trim()
      : "";
  const runtimeThinking =
    typeof contextData?.models?.runtime?.thinking === "string"
      ? contextData.models.runtime.thinking.trim()
      : "";
  const demoItemId =
    typeof contextData?.fixture?.demoItemId === "string"
      ? contextData.fixture.demoItemId.trim()
      : "";
  const lines = [
    AUDIT_CONTEXT_HEADING,
    "",
    fieldLine("仓库根", contextData?.repoRoot ?? ""),
    fieldLine(
      "复核 SHA",
      contextData?.reviewCommit ?? contextData?.target?.auditedVersion?.commit ?? ""
    ),
    fieldLine("工作稿格式版本", contextData?.workFormatVersion ?? ""),
    fieldLine("模型来源", runtimeModel),
    fieldLine("思考强度", runtimeThinking),
    fieldLine("演示条目标识", demoItemId),
    "",
    "### 审阅文档",
    "",
    "| 文档 | 文章类型 | L1 | L2 | L3 |",
    "| --- | --- | --- | --- | --- |",
  ];
  if (documents.length === 0) {
    lines.push("| 无 | 无 | 无 | 无 | 无 |");
  } else {
    for (const entry of documents) {
      const l1 = Array.isArray(entry.L1) && entry.L1.length > 0 ? entry.L1.join("、") : "无";
      lines.push(
        `| \`${entry.document}\` | ${entry.articleType || "无"} | ${l1} | ${entry.L2 || "无"} | ${
          entry.L3 || "无"
        } |`
      );
    }
  }
  lines.push("", "### 条目登记", "", "| 条目标识 | 模型来源 | 思考强度 |", "| --- | --- | --- |");
  if (items.length === 0) {
    lines.push("| 无 | 无 | 无 |");
  } else {
    for (const entry of items) {
      lines.push(
        `| \`${entry.itemId || "无"}\` | ${entry.modelSource || "无"} | ${entry.thinking || "无"} |`
      );
    }
  }
  lines.push("");
  return lines.join("\n");
}

function defaultAuditInput() {
  return ["# 审阅报告汇总", "", "- 结论：详见 [batch/work.md](batch/work.md)。", ""].join("\n");
}

/** 把上下文写入已有汇总；没有汇总时生成带标题和工作稿链接的最小文本。 */
export function mergeAuditInputContext(existingText, contextData) {
  const section = renderAuditContextSection(contextData);
  const source =
    typeof existingText === "string" && existingText.trim() !== ""
      ? existingText.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n")
      : defaultAuditInput();
  const lines = source.split("\n");
  const start = lines.findIndex((line) => line.trim() === AUDIT_CONTEXT_HEADING);
  if (start < 0) {
    return `${source.trimEnd()}\n\n${section}`;
  }
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (/^##\s+/u.test(lines[index])) {
      end = index;
      break;
    }
  }
  const next = [
    ...lines.slice(0, start),
    ...section.trimEnd().split("\n"),
    "",
    ...lines.slice(end),
  ];
  return `${next.join("\n").trimEnd()}\n`;
}

/** 从 audit-input.md 还原工具使用的上下文对象；缺少「## 审阅上下文」时返回 null。 */
export function parseAuditInputContext(text) {
  const body = sectionBody(text, AUDIT_CONTEXT_HEADING);
  if (body === null) {
    return null;
  }
  const fields = parseLabeledFields(body);
  const documentsHeading = body.findIndex((line) => line.trim() === "### 审阅文档");
  const itemsHeading = body.findIndex((line) => line.trim() === "### 条目登记");
  const documentLines =
    documentsHeading >= 0
      ? body.slice(documentsHeading + 1, itemsHeading >= 0 ? itemsHeading : body.length)
      : [];
  const itemLines = itemsHeading >= 0 ? body.slice(itemsHeading + 1) : [];
  const documents = parseTable(documentLines)
    .filter((row) => row["文档"] && row["文档"] !== "无")
    .map((row) => ({
      document: row["文档"],
      articleType: row["文章类型"] === "无" ? "" : row["文章类型"],
      L1:
        !row.L1 || row.L1 === "无"
          ? []
          : row.L1.split("、")
              .map((entry) => entry.trim())
              .filter(Boolean),
      L2: !row.L2 || row.L2 === "无" ? null : row.L2,
      L3: !row.L3 || row.L3 === "无" ? null : row.L3,
    }));
  const items = parseTable(itemLines)
    .filter((row) => row["条目标识"] && row["条目标识"] !== "无")
    .map((row) => ({
      itemId: row["条目标识"],
      modelSource: row["模型来源"] === "无" ? "" : row["模型来源"],
      thinking: row["思考强度"] === "无" ? "" : row["思考强度"],
    }));
  const reviewCommit = fields.get("复核 SHA") ?? "";
  const repoRoot = fields.get("仓库根") ?? "";
  const workFormatVersionRaw = fields.get("工作稿格式版本") ?? "";
  const runtimeModel = fields.get("模型来源") ?? "";
  const runtimeThinking = fields.get("思考强度") ?? "";
  const demoItemId = fields.get("演示条目标识") ?? "";
  const context = {
    repoRoot,
    reviewCommit,
    documents,
    items,
    models: {
      runtime: {
        model: runtimeModel === "无" ? "" : runtimeModel,
        thinking: runtimeThinking === "无" ? "" : runtimeThinking,
      },
    },
  };
  if (workFormatVersionRaw !== "" && workFormatVersionRaw !== "无") {
    const parsed = Number(workFormatVersionRaw);
    context.workFormatVersion = Number.isFinite(parsed) ? parsed : workFormatVersionRaw;
  }
  if (demoItemId !== "" && demoItemId !== "无") {
    context.fixture = { demoItemId };
  }
  if (documents.length === 1) {
    context.target = {
      document: documents[0].document,
      auditedVersion:
        reviewCommit === "" || reviewCommit === "无" ? undefined : { commit: reviewCommit },
    };
  } else if (reviewCommit !== "" && reviewCommit !== "无") {
    context.target = { auditedVersion: { commit: reviewCommit } };
  }
  return context;
}

/**
 * 读取批次上下文：优先 audit-input.md 的「## 审阅上下文」，
 * 旧批次没有该节时回退 batch/context.json。
 */
export async function readBatchContext(outputDir) {
  const auditBytes = await readOutputFile({ outputDir, name: OUTPUT_AUDIT_INPUT_NAME });
  if (auditBytes !== null) {
    const parsed = parseAuditInputContext(auditBytes.toString("utf8"));
    if (
      parsed !== null &&
      (parsed.reviewCommit || parsed.repoRoot || parsed.documents.length > 0)
    ) {
      return parsed;
    }
  }
  try {
    const contextBytes = await readOutputFile({ outputDir, name: OUTPUT_CONTEXT_NAME });
    if (contextBytes === null) {
      return null;
    }
    const parsed = JSON.parse(contextBytes.toString("utf8").replace(/^\uFEFF/, ""));
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}
