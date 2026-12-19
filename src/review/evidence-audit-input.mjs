import { OUTPUT_AUDIT_INPUT_NAME, OUTPUT_CONTEXT_NAME, readOutputFile } from "./evidence-store.mjs";

export const AUDIT_RECORD_HEADING = "## 执行记录";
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

function runtimeModelOf(contextData) {
  return typeof contextData?.models?.runtime?.model === "string"
    ? contextData.models.runtime.model.trim()
    : "";
}

function runtimeThinkingOf(contextData) {
  return typeof contextData?.models?.runtime?.thinking === "string"
    ? contextData.models.runtime.thinking.trim()
    : "";
}

function demoItemIdOf(contextData) {
  return typeof contextData?.fixture?.demoItemId === "string"
    ? contextData.fixture.demoItemId.trim()
    : "";
}

function reviewCommitOf(contextData) {
  return contextData?.reviewCommit ?? contextData?.target?.auditedVersion?.commit ?? "";
}

function renderItemRegistry(items) {
  const lines = ["### 条目登记", "", "| 条目标识 | 模型来源 | 思考强度 |", "| --- | --- | --- |"];
  for (const entry of items) {
    lines.push(
      `| \`${entry.itemId || "无"}\` | ${entry.modelSource || "无"} | ${entry.thinking || "无"} |`
    );
  }
  return lines;
}

function fieldLabelOf(line) {
  const match = String(line ?? "")
    .trim()
    .match(FIELD_RE);
  return match ? match[1].trim() : "";
}

function upsertField(sectionLines, label, value, { overwrite = true } = {}) {
  const nextLine = fieldLine(label, value);
  const index = sectionLines.findIndex((line) => fieldLabelOf(line) === label);
  if (index >= 0) {
    if (overwrite) {
      sectionLines[index] = nextLine;
    }
    return;
  }
  let insertAt = sectionLines.length;
  for (let cursor = 0; cursor < sectionLines.length; cursor += 1) {
    if (/^###\s+/u.test(sectionLines[cursor].trim())) {
      insertAt = cursor;
      break;
    }
  }
  while (insertAt > 0 && sectionLines[insertAt - 1].trim() === "") {
    insertAt -= 1;
  }
  sectionLines.splice(insertAt, 0, nextLine);
}

function replaceItemRegistry(sectionLines, items) {
  const start = sectionLines.findIndex((line) => line.trim() === "### 条目登记");
  if (start >= 0) {
    let end = sectionLines.length;
    for (let index = start + 1; index < sectionLines.length; index += 1) {
      if (/^###\s+/u.test(sectionLines[index].trim())) {
        end = index;
        break;
      }
    }
    sectionLines.splice(start, end - start);
  }
  if (items.length === 0) {
    return;
  }
  while (sectionLines.length > 0 && sectionLines[sectionLines.length - 1].trim() === "") {
    sectionLines.pop();
  }
  sectionLines.push("", ...renderItemRegistry(items));
}

function dropSection(lines, heading) {
  const start = lines.findIndex((line) => line.trim() === heading);
  if (start < 0) {
    return lines;
  }
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (/^##\s+/u.test(lines[index])) {
      end = index;
      break;
    }
  }
  const next = [...lines.slice(0, start), ...lines.slice(end)];
  while (next.length > 0 && next[next.length - 1].trim() === "") {
    next.pop();
  }
  return next;
}

export function renderAuditContextSection(contextData) {
  const items = itemsFromContext(contextData);
  const runtimeThinking = runtimeThinkingOf(contextData);
  const demoItemId = demoItemIdOf(contextData);
  const lines = [
    AUDIT_RECORD_HEADING,
    "",
    fieldLine("项目根目录", contextData?.repoRoot ?? ""),
    fieldLine("复核 SHA", reviewCommitOf(contextData)),
    fieldLine("工作稿格式版本", contextData?.workFormatVersion ?? ""),
    fieldLine("模型来源", runtimeModelOf(contextData)),
  ];
  if (runtimeThinking !== "") {
    lines.push(fieldLine("思考强度", runtimeThinking));
  }
  if (demoItemId !== "") {
    lines.push(fieldLine("演示条目标识", demoItemId));
  }
  if (items.length > 0) {
    lines.push("", ...renderItemRegistry(items));
  }
  lines.push("");
  return lines.join("\n");
}

function defaultAuditInput() {
  return ["# 审阅报告汇总", "", "- 结论：详见 [batch/work.md](batch/work.md)。", ""].join("\n");
}

export function mergeAuditInputContext(existingText, contextData) {
  const source =
    typeof existingText === "string" && existingText.trim() !== ""
      ? existingText.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n")
      : defaultAuditInput();
  const lines = dropSection(source.split("\n"), AUDIT_CONTEXT_HEADING);
  const items = itemsFromContext(contextData);
  const runtimeModel = runtimeModelOf(contextData);
  const runtimeThinking = runtimeThinkingOf(contextData);
  const demoItemId = demoItemIdOf(contextData);
  const start = lines.findIndex((line) => line.trim() === AUDIT_RECORD_HEADING);
  if (start < 0) {
    return `${lines.join("\n").trimEnd()}\n\n${renderAuditContextSection(contextData)}`;
  }
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (/^##\s+/u.test(lines[index])) {
      end = index;
      break;
    }
  }
  const sectionLines = lines.slice(start + 1, end);
  if (contextData?.repoRoot) {
    upsertField(sectionLines, "项目根目录", contextData.repoRoot, { overwrite: false });
  }
  upsertField(sectionLines, "复核 SHA", reviewCommitOf(contextData));
  upsertField(sectionLines, "工作稿格式版本", contextData?.workFormatVersion ?? "");
  if (runtimeModel !== "") {
    upsertField(sectionLines, "模型来源", runtimeModel, { overwrite: false });
  }
  if (runtimeThinking !== "") {
    upsertField(sectionLines, "思考强度", runtimeThinking, { overwrite: false });
  }
  if (demoItemId !== "") {
    upsertField(sectionLines, "演示条目标识", demoItemId);
  }
  replaceItemRegistry(sectionLines, items);
  const next = [...lines.slice(0, start + 1), ...sectionLines, ...lines.slice(end)];
  return `${next.join("\n").trimEnd()}\n`;
}

function contextSectionBody(text) {
  const recordBody = sectionBody(text, AUDIT_RECORD_HEADING);
  const legacyBody = sectionBody(text, AUDIT_CONTEXT_HEADING);
  if (recordBody !== null) {
    const recordFields = parseLabeledFields(recordBody);
    if ((recordFields.get("复核 SHA") ?? "") !== "") {
      return recordBody;
    }
  }
  if (legacyBody !== null) {
    return legacyBody;
  }
  return recordBody;
}

export function parseAuditInputContext(text) {
  const body = contextSectionBody(text);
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
  const repoRoot = fields.get("项目根目录") || fields.get("仓库根") || "";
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
