export const ITEM_HEADER_RE = /^C[0-9]+\.\s/;

export const ITEM_TITLE_SEVERITY_RE = /^(C[0-9]+\.\s*)P[01]\s*—\s*/u;

export const FIELD_LINE_RE = /^- ([^\s：:]+)[：:] ?(.*)$/;

export const PLACEHOLDER_RE = /\/\*[\s\S]*?\*\//;

export const PLACEHOLDER_COMMENT_RE = /\/\*[\s\S]*?\*\//g;

export const REVIEW_PLACEHOLDER = "/*确认缺陷｜确认误报｜确认漏报｜证据不足｜范围外*/";

export const REASON_PLACEHOLDER = "/*改写、移除、补充、判为重复或暂缓时说明原因；保留原项可留空*/";

export const CANONICAL_FIELDS = Object.freeze(["位置", "判定依据", "判定证据", "修订建议"]);

export const LEGACY_ITEM_FIELDS = Object.freeze(["审阅条目标识", "模型来源"]);

export const HUMAN_FIELDS = Object.freeze(["人工复核", "人工说明"]);

export const DRAFT_FIELDS = Object.freeze([
  ...CANONICAL_FIELDS,
  ...LEGACY_ITEM_FIELDS,
  ...HUMAN_FIELDS,
]);

export const REVIEW_VALUES = Object.freeze([
  "确认缺陷",
  "确认误报",
  "确认漏报",
  "证据不足",
  "范围外",
]);

const REVIEW_VALUE_SET = new Set(REVIEW_VALUES);

const FIELD_INDENT = "   ";

export const NOTE_REQUIRING_ACTIONS = Object.freeze([
  "rewrite",
  "remove",
  "supplement",
  "duplicate",
  "defer",
]);

export const BASIS_SOURCE_RE = /^(\S+)\s+(R[0-9]+|无编号)$/;

export class EvidenceMarkdownError extends Error {
  constructor(message, options = {}) {
    super(message, { cause: options.cause });
    this.name = "EvidenceMarkdownError";
    this.code = options.code ?? "EVIDENCE_MARKDOWN";
    this.target = options.target;
  }
}

export function detectEol(text) {
  const raw = String(text ?? "");
  if (raw.includes("\r\n")) {
    return "\r\n";
  }
  if (raw.includes("\r")) {
    return "\r";
  }
  return "\n";
}

function normalizeLines(text) {
  return String(text ?? "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .split("\n");
}

export function itemNumberFromRef(ref) {
  const match = String(ref ?? "").match(/^C([0-9]+)\.\s/);
  return match ? `C${match[1]}` : null;
}

export function severityOfTitle(title) {
  const match = String(title ?? "").match(/^C[0-9]+\.\s*(P[01])\s*—\s*/u);
  return match ? match[1] : null;
}

export function stripSeverityTitle(title) {
  return String(title ?? "").replace(ITEM_TITLE_SEVERITY_RE, "$1");
}

export function joined(fieldLines) {
  return Array.isArray(fieldLines) ? fieldLines.join("\n") : "";
}

export function fieldValue(item, label) {
  return joined(item && item.fields ? item.fields[label] : undefined);
}

export function itemIdOf(item) {
  return String(item?.number ?? "").trim();
}

export function canonicalFieldsOf(item) {
  const result = {};
  for (const label of CANONICAL_FIELDS) {
    result[label] = fieldValue(item, label);
  }
  return result;
}

function scanNormalizedLines(lines) {
  const result = {
    items: [],
    fenceBlocks: [],
    fenceComments: [],
    ordinaryComments: [],
    lineCount: lines.length,
  };
  let inFence = false;
  let fenceLines = [];
  let current = null;
  let lastField = null;
  const finalizeItem = (endLine) => {
    if (current) {
      current.endLine = endLine;
      result.items.push(current);
      current = null;
      lastField = null;
    }
  };
  const collectComments = (text, bucket) => {
    for (const match of String(text).matchAll(PLACEHOLDER_COMMENT_RE)) {
      bucket.push({ comment: match[0] });
    }
  };

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const trimmed = line.trim();
    if (trimmed.startsWith("```")) {
      if (inFence) {
        result.fenceBlocks.push(fenceLines.join("\n"));
      } else {
        fenceLines = [];
      }
      inFence = !inFence;
      continue;
    }
    if (inFence) {
      fenceLines.push(line);
      collectComments(trimmed, result.fenceComments);
      continue;
    }
    if (ITEM_HEADER_RE.test(trimmed)) {
      finalizeItem(index - 1);
      current = {
        ref: trimmed,
        number: itemNumberFromRef(trimmed),
        severity: severityOfTitle(trimmed),
        startLine: index,
        endLine: index,
        fields: {},
        fieldOrder: [],
        duplicateLabels: [],
        omittedFieldLines: [],
      };
      lastField = null;
      continue;
    }
    if (!current) {
      collectComments(trimmed, result.ordinaryComments);
      continue;
    }
    current.endLine = index;
    const field = trimmed.match(FIELD_LINE_RE);
    if (field && DRAFT_FIELDS.includes(field[1])) {
      lastField = field[1];
      if (LEGACY_ITEM_FIELDS.includes(lastField)) {
        current.omittedFieldLines.push(index);
      }
      if (!Object.prototype.hasOwnProperty.call(current.fields, lastField)) {
        current.fields[lastField] = [];
        current.fieldOrder.push(lastField);
      } else {
        current.duplicateLabels.push(lastField);
      }
      current.fields[lastField].push(field[2]);
      if (!HUMAN_FIELDS.includes(field[1])) {
        collectComments(field[2], result.ordinaryComments);
      }
      continue;
    }
    if (lastField) {
      current.fields[lastField].push(line);
      if (LEGACY_ITEM_FIELDS.includes(lastField)) {
        current.omittedFieldLines.push(index);
      }
      collectComments(line, result.ordinaryComments);
      continue;
    }
    collectComments(trimmed, result.ordinaryComments);
  }
  finalizeItem(lines.length - 1);
  return result;
}

export function scanReviewMarkdown(text) {
  if (typeof text !== "string") {
    throw new EvidenceMarkdownError("审阅 Markdown 必须是字符串", {
      code: "EVIDENCE_MARKDOWN_INVALID_INPUT",
      target: text,
    });
  }
  const raw = String(text);
  const eol = detectEol(raw);
  const scanned = scanNormalizedLines(normalizeLines(raw));
  return {
    eol,
    newlineStyle: eol === "\r\n" ? "CRLF" : eol === "\r" ? "CR" : "LF",
    ...scanned,
  };
}

function attachedFieldLines() {
  return [
    `${FIELD_INDENT}- 人工复核：${REVIEW_PLACEHOLDER}`,
    `${FIELD_INDENT}- 人工说明：${REASON_PLACEHOLDER}`,
  ];
}

export function buildWorkingDraft(originalText) {
  const raw = String(originalText ?? "");
  const eol = detectEol(raw);
  const lines = normalizeLines(raw);
  if (lines.at(-1) === "") {
    lines.pop();
  }
  const scanned = scanNormalizedLines(lines);
  if (scanned.items.length === 0) {
    return {
      eol,
      items: [],
      addedFieldCount: 0,
      lf: lines.join("\n").concat("\n"),
      crlf: lines.join("\r\n").concat("\r\n"),
      text: lines.join(eol).concat(eol),
    };
  }

  const out = [];
  let cursor = 0;
  let addedFieldCount = 0;
  for (let index = 0; index < scanned.items.length; index += 1) {
    const item = scanned.items[index];
    out.push(...lines.slice(cursor, item.startLine));
    out.push(stripSeverityTitle(lines[item.startLine]));
    let contentEndLine = item.endLine;
    while (contentEndLine > item.startLine && lines[contentEndLine].trim() === "") {
      contentEndLine -= 1;
    }
    const content = lines
      .slice(item.startLine + 1, contentEndLine + 1)
      .filter((_, offset) => !item.omittedFieldLines.includes(item.startLine + 1 + offset));
    out.push(...content);
    const attached = attachedFieldLines();
    out.push(...attached);
    addedFieldCount += attached.length;
    cursor = contentEndLine + 1;
  }
  out.push(...lines.slice(cursor));

  const lf = out.join("\n").concat("\n");
  const crlf = out.join("\r\n").concat("\r\n");
  return {
    eol,
    items: scanned.items,
    addedFieldCount,
    lf,
    crlf,
    text: out.join(eol).concat(eol),
  };
}

export function isValidReviewValue(value) {
  return REVIEW_VALUE_SET.has(String(value ?? "").trim());
}

export function isUnfilledPlaceholder(value) {
  const text = String(value ?? "").trim();
  return text === "" || PLACEHOLDER_RE.test(text);
}

const LINE_RANGE_TOKEN_RE = /:\d+(?:[ \t]*[-–—][ \t]*\d+)?(?=[)\]]|[ \t]*$)/gm;

const FILE_URL_LINE_FRAGMENT_RE = /(file:\/\/\/[^\r\n<>]*?)#\d+(?=[)>]|[ \t]*$)/gim;

function positionDiffersOnlyInLineNumbers(a, b) {
  const strip = (value) =>
    String(value ?? "")
      .replace(FILE_URL_LINE_FRAGMENT_RE, "$1")
      .replace(LINE_RANGE_TOKEN_RE, "");
  return strip(a) === strip(b);
}

export function classifyItemAction({ originalItem, draftItem } = {}) {
  if (originalItem && !draftItem) {
    return "remove";
  }
  if (!originalItem && draftItem) {
    return "supplement";
  }
  if (!originalItem || !draftItem) {
    return "uncertain";
  }
  for (const label of CANONICAL_FIELDS) {
    const originalValue = fieldValue(originalItem, label);
    const draftValue = fieldValue(draftItem, label);
    if (originalValue === draftValue) {
      continue;
    }
    if (label === "位置" && positionDiffersOnlyInLineNumbers(originalValue, draftValue)) {
      continue;
    }
    return "rewrite";
  }
  return "keep";
}

export function requiresExplanation(action) {
  return typeof action === "string" && NOTE_REQUIRING_ACTIONS.includes(action);
}

export function itemFieldIssues({ draftItem, originalItem, registeredItemIds = null } = {}) {
  const issues = [];
  const ref = draftItem?.ref ?? originalItem?.ref ?? null;
  const reviewValue = fieldValue(draftItem, "人工复核");
  const noteValue = fieldValue(draftItem, "人工说明");
  const itemIdValue = itemIdOf(draftItem);

  if (
    draftItem &&
    Array.isArray(draftItem.duplicateLabels) &&
    draftItem.duplicateLabels.length > 0
  ) {
    issues.push({
      code: "DUPLICATE_FIELD",
      ref,
      field: draftItem.duplicateLabels[0],
      detail: `重复字段：${draftItem.duplicateLabels.join("、")}`,
    });
  }

  if (isUnfilledPlaceholder(reviewValue)) {
    issues.push({
      code: "PLACEHOLDER_UNFILLED",
      ref,
      field: "人工复核",
      detail: "该项待填写（人工复核占位未替换或缺失）：可保存工作稿，阻止相应版本常规定稿",
    });
  } else if (!isValidReviewValue(reviewValue)) {
    issues.push({
      code: "INVALID_REVIEW_ENUM",
      ref,
      field: "人工复核",
      detail: `无效取值：${reviewValue}`,
    });
  }

  if (registeredItemIds instanceof Set) {
    if (itemIdValue === "") {
      issues.push({
        code: "MISSING_ITEM_ID",
        ref,
        field: "编号",
        detail: "问题条目标题缺少 C 编号",
      });
    } else if (!registeredItemIds.has(itemIdValue)) {
      issues.push({
        code: "UNKNOWN_ITEM_ID",
        ref,
        field: "编号",
        detail: `未登记的条目标识：${itemIdValue}`,
      });
    }
  }

  for (const label of LEGACY_ITEM_FIELDS) {
    if (fieldValue(draftItem, label) !== "" || draftItem?.fields?.[label]) {
      issues.push({
        code: "UNEXPECTED_ITEM_FIELD",
        ref,
        field: label,
        detail: `问题条目不再使用字段：${label}`,
      });
    }
  }

  const action = classifyItemAction({ originalItem, draftItem });
  if (requiresExplanation(action) && isUnfilledPlaceholder(noteValue)) {
    issues.push({
      code: "EXPLANATION_REQUIRED",
      ref,
      field: "人工说明",
      detail: "结论、依据、证据或建议被改写，或移除/补充/重复/暂缓而未填说明；说明变为必填",
    });
  }

  return { issues, action };
}

export function basisClauseIssues({ draftItem } = {}) {
  const issues = [];
  const ref = draftItem?.ref ?? null;
  const rawLines = draftItem?.fields?.["判定依据"];
  if (!Array.isArray(rawLines)) {
    return issues;
  }
  const lines = rawLines.map((line) => String(line ?? "").trim()).filter((line) => line !== "");
  if (lines.length === 0) {
    return issues;
  }

  let index = 0;
  let citations = 0;
  while (index < lines.length) {
    const source = lines[index];
    if (!BASIS_SOURCE_RE.test(source)) {
      issues.push({
        code: "BASIS_CLAUSE_ID_MISSING",
        ref,
        field: "判定依据",
        detail: `判定依据来源行必须带条文编号或「无编号」：${source}`,
      });
      index += 1;
      continue;
    }
    citations += 1;
    index += 1;
    if (index >= lines.length || BASIS_SOURCE_RE.test(lines[index])) {
      issues.push({
        code: "BASIS_CLAUSE_TEXT_MISSING",
        ref,
        field: "判定依据",
        detail: `判定依据缺少条文原文：${source}`,
      });
      continue;
    }
    index += 1;
  }

  if (citations === 0 && issues.length === 0) {
    issues.push({
      code: "BASIS_CLAUSE_ID_MISSING",
      ref,
      field: "判定依据",
      detail: "判定依据必须至少包含一条带来源和条文编号的依据",
    });
  }
  return issues;
}

export function removedItemIssues({ expectedItems = [], draftItems = [] } = {}) {
  const issues = [];
  const presentRefs = new Set((draftItems ?? []).map((item) => item?.ref));
  for (const item of expectedItems ?? []) {
    if (item && !presentRefs.has(item.ref)) {
      issues.push({
        code: "ITEM_REMOVED_PENDING_REVIEW",
        ref: item.ref,
        field: null,
        detail: "条目整块被删除且未在工作稿中记录移除意图，记录为待核对",
      });
    }
  }
  return issues;
}

export function duplicateItemIdIssues({ draftItems = [] } = {}) {
  const issues = [];
  const byId = new Map();
  for (const item of draftItems ?? []) {
    const id = itemIdOf(item);
    if (id === "") {
      continue;
    }
    const refs = byId.get(id) ?? [];
    refs.push(item.ref);
    byId.set(id, refs);
  }
  for (const [id, refs] of byId) {
    if (refs.length > 1) {
      issues.push({
        code: "DUPLICATE_ITEM_ID",
        ref: refs[0],
        field: "编号",
        detail: `复制冲突 ID：${id} 同时用于 ${refs.length} 个条目（${refs.join("、")}）`,
      });
    }
  }
  return issues;
}

export function draftIssues({ draftText, expectedText, registeredItemIds = null } = {}) {
  const scanned = scanReviewMarkdown(draftText);
  const expectedItems = new Map();
  if (typeof expectedText === "string") {
    for (const item of scanReviewMarkdown(expectedText).items) {
      expectedItems.set(item.ref, item);
    }
  }
  const issues = [];
  for (const draftItem of scanned.items) {
    const expected = expectedItems.get(draftItem.ref) ?? null;
    const check = itemFieldIssues({
      draftItem,
      originalItem: expected,
      registeredItemIds,
    });
    issues.push(...check.issues);
    issues.push(...basisClauseIssues({ draftItem }));
  }
  issues.push(
    ...removedItemIssues({
      expectedItems: [...expectedItems.values()],
      draftItems: scanned.items,
    })
  );
  return { issues, scanned };
}
