// src/review/evidence-markdown.mjs — T010（规范迭代案例与证据留存）正体条目与附加字段的定向解析和增补。
//
// 本模块为固定格式审阅 Markdown 提供定向解析、工作稿增补与人工字段规则，供后续
// 采集（T012）、对账（T013）、生成（T015）与后置校验（T016）复用。纯计算模块：
// 不访问文件系统、不引入新依赖，仅使用 Node 标准库。
//
// 契约依据（specs/003-retain-case-evidence/）：
//   - contracts/review-markdown.md「原报告与附加字段」表：原有四字段、标题与编号
//     初始由 Agent 生成、工具从原稿复制；工作稿及新定稿省略标题内旧严重度，保留
//     原报告编号与四个问题字段；原文证据中的 P0/P1 原样保留。
//   - 同一契约「占位与校验规则」：必填人工字段仍是 /*…*/、空白或缺失 → 该项待
//     填写；保留原项时说明可留空；实质改写、移除、补充、重复或暂缓且说明未填 →
//     说明必填；原报告正文、原文引述或围栏代码中的 /*…*/ 原样保留，不作为待填字段。
//   - data-model.md「问题项」：历史严重度随原稿快照保存，工作稿与新报告省略该字段。
//   - research.md「占位解析与保真」：按行与 Markdown 结构扫描，限定位置、缩进、
//     字段名及管辖条目，跳过围栏代码；保留源字节，产物按插入位置增补字段。
//
// 原始快照本身不由本模块改写：原稿字节的保存由 evidence-store 承担，工作稿落盘由
// 后续命令体（T012）承担；本模块只读地解析输入并确定性地产出增补后的文本与结构化
// 结果。换行风格（LF/CRLF）按输入识别，增补沿用输入风格。

// ─────────────────────────────────────────────────────────────────────────────
// 结构常量与模式
// ─────────────────────────────────────────────────────────────────────────────

/** 正体条目标题模式：C 加数字加句点（如 `C2. `），用于条目边界识别。 */
export const ITEM_HEADER_RE = /^C[0-9]+\.\s/;

/** 标题内历史严重度模式：`C2. P1 — 问题简述`；替换为 `$1` 即省略严重度。 */
export const ITEM_TITLE_SEVERITY_RE = /^(C[0-9]+\.\s*)P[01]\s*—\s*/u;

/** 字段行模式：`- 字段名：取值`（英文冒号亦接受）。 */
export const FIELD_LINE_RE = /^- ([^\s：:]+)[：:] ?(.*)$/;

/** 单个斜杠星注释（无 /g，供 .test 使用）。 */
export const PLACEHOLDER_RE = /\/\*[\s\S]*?\*\//;

/** 斜杠星注释收集（带 /g，仅供 matchAll 使用）。 */
export const PLACEHOLDER_COMMENT_RE = /\/\*[\s\S]*?\*\//g;

/** 人工复核的必填占位：固定列出允许取值，提示人工替换。 */
export const REVIEW_PLACEHOLDER = "/*确认缺陷｜确认误报｜确认漏报｜证据不足｜范围外*/";

/** 人工说明的填写占位：提示改写、移除、补充、重复或暂缓时必须说明原因。 */
export const REASON_PLACEHOLDER = "/*改写、移除、补充、判为重复或暂缓时说明原因；保留原项可留空*/";

/** 原报告四个问题字段（工具从原稿复制，人人可按原格式更正或补充）。 */
export const CANONICAL_FIELDS = Object.freeze(["位置", "判定依据", "判定证据", "修订建议"]);

/** 工具维护的附加字段：条目标识关联快照，显示编号变动后仍可追溯。 */
export const TOOL_FIELDS = Object.freeze(["审阅条目标识", "模型来源"]);

/** 人工维护的两个附加字段：复核取值与条件必填的说明。 */
export const HUMAN_FIELDS = Object.freeze(["人工复核", "人工说明"]);

/** 工作稿允许的全部字段名（附加字段增补后参与解析）。 */
export const DRAFT_FIELDS = Object.freeze([...CANONICAL_FIELDS, ...TOOL_FIELDS, ...HUMAN_FIELDS]);

/** 人工复核允许的五个固定取值。误报与漏报只由该字段判定。 */
export const REVIEW_VALUES = Object.freeze([
  "确认缺陷",
  "确认误报",
  "确认漏报",
  "证据不足",
  "范围外",
]);

/** REVIEW_VALUES 的集合形态，供 O(1) 校验。 */
const REVIEW_VALUE_SET = new Set(REVIEW_VALUES);

/** 增补字段行的统一缩进（与模板及契约示例一致）。 */
const FIELD_INDENT = "   ";

/** 人工处置动作中要求填写说明的集合（保留原项不在其中）。 */
export const NOTE_REQUIRING_ACTIONS = Object.freeze([
  "rewrite",
  "remove",
  "supplement",
  "duplicate",
  "defer",
]);

/**
 * 判定依据来源行：相对路径或文件名，后接条文编号或「无编号」。
 * 与 templates/template.md「判定依据」写法一致。
 */
export const BASIS_SOURCE_RE = /^(\S+)\s+(R[0-9]+|无编号)$/;

/** 本模块的输入或结构错误。 */
export class EvidenceMarkdownError extends Error {
  constructor(message, options = {}) {
    super(message, { cause: options.cause });
    this.name = "EvidenceMarkdownError";
    this.code = options.code ?? "EVIDENCE_MARKDOWN";
    this.target = options.target;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 文本与标题基元
// ─────────────────────────────────────────────────────────────────────────────

/** 识别输入的换行风格：优先 CRLF，其次 CR，否则 LF。 */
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

/** 把输入规范化为 LF 文本（供行扫描使用），保留每行内容本身。 */
function normalizeLines(text) {
  return String(text ?? "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .split("\n");
}

/** 从条目标题或引用中取出显示编号（如 `C2`）；不符合形态返回 null。 */
export function itemNumberFromRef(ref) {
  const match = String(ref ?? "").match(/^C([0-9]+)\.\s/);
  return match ? `C${match[1]}` : null;
}

/** 从历史条目标题中取出严重度（`P0`/`P1`）；无严重度返回 null。 */
export function severityOfTitle(title) {
  const match = String(title ?? "").match(/^C[0-9]+\.\s*(P[01])\s*—\s*/u);
  return match ? match[1] : null;
}

/**
 * 省略条目标题内的旧严重度，保留编号与问题简述。
 * `C2. P1 — 问题简述` → `C2. 问题简述`；无严重度的标题原样返回。
 */
export function stripSeverityTitle(title) {
  return String(title ?? "").replace(ITEM_TITLE_SEVERITY_RE, "$1");
}

/** 把字段取值行序列拼为单串（与契约参考的 joined 口径一致）。 */
export function joined(fieldLines) {
  return Array.isArray(fieldLines) ? fieldLines.join("\n") : "";
}

/** 取条目某字段的拼接取值；字段缺失时返回空串。 */
export function fieldValue(item, label) {
  return joined(item && item.fields ? item.fields[label] : undefined);
}

/** 取条目的四个原问题字段（未命中字段留空），供对账与内容摘要使用。 */
export function canonicalFieldsOf(item) {
  const result = {};
  for (const label of CANONICAL_FIELDS) {
    result[label] = fieldValue(item, label);
  }
  return result;
}

// ─────────────────────────────────────────────────────────────────────────────
// 定向扫描
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 对规范化行数组做定向扫描：跳过围栏代码，按目标条目标题切分，仅在条目内以
 * 已知字段名识别字段行，其余字段值或正文中的斜杠星注释归入普通或围栏注释，
 * 不作为待填字段。
 *
 * 换行风格由调用方另行识别；本函数只处理已规范化的行数组，行号与输入一致。
 * 返回结构与 contracts/review-markdown.md 及 tests/test-review-evidence.mjs 的
 * 契约参考扫描一致，并保留行号、编号与严重度等追加元数据。
 */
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
        modelSourceLines: [],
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
      if (lastField === "模型来源") {
        current.modelSourceLines.push(index);
      }
      if (!Object.prototype.hasOwnProperty.call(current.fields, lastField)) {
        current.fields[lastField] = [];
        current.fieldOrder.push(lastField);
      } else {
        current.duplicateLabels.push(lastField);
      }
      current.fields[lastField].push(field[2]);
      // 人工复核/人工说明取值行的 /*…*/ 是占位字段；其余字段值里的 /*…*/ 是原样正文。
      if (!HUMAN_FIELDS.includes(field[1])) {
        collectComments(field[2], result.ordinaryComments);
      }
      continue;
    }
    if (lastField) {
      current.fields[lastField].push(line);
      collectComments(line, result.ordinaryComments);
      continue;
    }
    collectComments(trimmed, result.ordinaryComments);
  }
  finalizeItem(lines.length - 1);
  return result;
}

/**
 * 定向解析审阅 Markdown（原稿或工作稿）的结构。
 *
 * 返回：
 *   - eol / newlineStyle：输入的换行风格；
 *   - items：条目数组，每项含 ref（标题行）、number（C 编号）、severity（历史
 *     严重度，无则 null）、startLine/endLine（0 起行号）、fields（字段名 → 取值
 *     行数组）、fieldOrder（字段出现顺序）、duplicateLabels（重复字段名）；
 *   - fenceBlocks / fenceComments / ordinaryComments：围栏与正文中的斜杠星注释，
 *     全部不作为待填字段；
 *   - lineCount：规范化行数。
 *
 * 兼容 LF、CRLF 与 CR 输入；只读，不修改原文本。
 */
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

// ─────────────────────────────────────────────────────────────────────────────
// 工作稿增补
// ─────────────────────────────────────────────────────────────────────────────

/** 把 runId 规整为可用于标识文件名的形态。 */
function sanitizeRunToken(runId) {
  const cleaned = String(runId ?? "run").replace(/[^A-Za-z0-9._-]+/g, "-") || "run";
  return cleaned;
}

/** 为单个条目生成附加字段行（工具字段与两个人工字段）。 */
function attachedFieldLines(meta, number, index, includeLegacyModelSource) {
  const itemId =
    meta && meta.itemId && String(meta.itemId).trim() !== ""
      ? String(meta.itemId).trim()
      : `AUDIT-${meta && meta.runId ? sanitizeRunToken(meta.runId) : "run"}/${number ?? `C${index + 1}`}`;
  return [
    `${FIELD_INDENT}- 审阅条目标识：${itemId}`,
    ...(includeLegacyModelSource ? [`${FIELD_INDENT}- 模型来源：${meta.modelSource ?? ""}`] : []),
    `${FIELD_INDENT}- 人工复核：${REVIEW_PLACEHOLDER}`,
    `${FIELD_INDENT}- 人工说明：${REASON_PLACEHOLDER}`,
  ];
}

/**
 * 从原报告生成工作稿（增补）：保留原条目标题编号与四个问题字段，标题省略旧
 * 严重度后追加工具字段与两个人工字段（含斜杠星占位提示）。历史严重度仍保留在
 * 原稿（scanReviewMarkdown 的 severity 与原始文本），此处只改变工作稿形态。
 *
 * @param {string} originalText 原报告文本（LF/CRLF 皆可）。
 * @param {object} [options]
 * @param {Array<{itemId: string, modelSource?: string}>} [options.items]
 *        按条目出现顺序与每个条目对齐的附加字段取值；缺项回退到默认值。
 * @param {boolean} [options.includeLegacyModelSource] 重放旧批次时保留条目模型来源。
 * @param {string} [options.runId] 未在 items 中给出条目标识时的兜底 runId。
 * @returns {{eol: string, items: object[], addedFieldCount: number, lf: string,
 *            crlf: string, text: string}}
 */
export function buildWorkingDraft(originalText, options = {}) {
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
    const meta = (options && Array.isArray(options.items) ? options.items[index] : null) ?? {};
    out.push(...lines.slice(cursor, item.startLine));
    out.push(stripSeverityTitle(lines[item.startLine]));
    // 条目正文到最后一个非空行为止：条目间的空行分隔符保留在附加字段之后，
    // 使附加字段紧跟条目正文，不越过空行、不吞并条目间布局。
    let contentEndLine = item.endLine;
    while (contentEndLine > item.startLine && lines[contentEndLine].trim() === "") {
      contentEndLine -= 1;
    }
    const content = lines.slice(item.startLine + 1, contentEndLine + 1);
    out.push(
      ...(options.includeLegacyModelSource
        ? content
        : content.filter(
            (_, offset) => !item.modelSourceLines.includes(item.startLine + 1 + offset)
          ))
    );
    const attached = attachedFieldLines(
      { ...meta, runId: meta.runId ?? options?.runId },
      item.number,
      index,
      options.includeLegacyModelSource
    );
    out.push(...attached);
    addedFieldCount += attached.length;
    // 条目间/尾部的空行分隔符保留在附加字段之后、下一条目或文档末尾之前。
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

// ─────────────────────────────────────────────────────────────────────────────
// 人工字段规则
// ─────────────────────────────────────────────────────────────────────────────

/** 人工复核取值是否在允许枚举内。 */
export function isValidReviewValue(value) {
  return REVIEW_VALUE_SET.has(String(value ?? "").trim());
}

/** 必填字段是否仍是占位（含斜杠星占位）或空白/缺失。 */
export function isUnfilledPlaceholder(value) {
  const text = String(value ?? "").trim();
  return text === "" || PLACEHOLDER_RE.test(text);
}

/**
 * 链接文字及旧位置文本中的行号标记，例如 `AGENTS.md:84-140` 或 `doc:12`。
 */
const LINE_RANGE_TOKEN_RE = /:\d+(?:[ \t]*[-–—][ \t]*\d+)?(?=[)\]]|[ \t]*$)/gm;

/** 文件 URL 末尾用于跳转的单个行号，例如 `file:///D:/repo/AGENTS.md#84`。 */
const FILE_URL_LINE_FRAGMENT_RE = /(file:\/\/\/[^\r\n<>]*?)#\d+(?=[)>]|[ \t]*$)/gim;

/**
 * 比较两份「位置」时忽略显示行号和 URL 的跳转行号，保留文件路径等其余内容。
 */
function positionDiffersOnlyInLineNumbers(a, b) {
  const strip = (value) =>
    String(value ?? "")
      .replace(FILE_URL_LINE_FRAGMENT_RE, "$1")
      .replace(LINE_RANGE_TOKEN_RE, "");
  return strip(a) === strip(b);
}

/**
 * 判定条目处置动作：
 *   - keep       ：原条目保留且四个原字段未变（保留原项，说明可留空）；
 *   - rewrite    ：四个原字段被实质改写（说明必填）；
 *   - remove     ：原条目整块去除（说明必填；直接删除未补说明记为待核对）；
 *   - supplement ：新增条目（说明必填）；
 *   - uncertain  ：输入缺失，无法判定。
 *
 * 重复与暂缓通常经由人工说明表达（见 noteSignalsAction），二者同样要求说明。
 * 「位置」字段仅显示行号或跳转行号变化时仍视为保留原项。
 */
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

/** 从人工说明文本识别其表达的处置信号：「暂缓」或「重复」，否则 null。 */
export function noteSignalsAction(noteValue) {
  const text = String(noteValue ?? "");
  if (text.includes("暂缓")) {
    return "defer";
  }
  if (text.includes("重复")) {
    return "duplicate";
  }
  return null;
}

/** 该处置动作是否要求填写人工说明。 */
export function requiresExplanation(action) {
  return typeof action === "string" && NOTE_REQUIRING_ACTIONS.includes(action);
}

/**
 * 校验单条目的附加字段，返回可定位问题清单。
 *
 * 问题码契约（与 contracts/review-markdown.md「占位与校验规则」一致）：
 *   PLACEHOLDER_UNFILLED   必填人工复核占位未替换/缺失（该项待填写）。
 *   INVALID_REVIEW_ENUM    人工复核取值不在允许枚举内。
 *   EXPLANATION_REQUIRED   实质改写（或移除/补充/重复/暂缓）且说明未填/仍是占位。
 *   MISSING_ITEM_ID        已登记条目标识缺失（registeredItemIds 提供时检查）。
 *   UNKNOWN_ITEM_ID        条目标识不在登记集合内（registeredItemIds 提供时检查）。
 *   GENERATED_FIELD_CHANGED 工具字段被人工改写（originalItem 提供时检查）。
 *   SOURCE_VERSION_MISMATCH 运行模型来源声明已核验但无待核验说明。
 *   BASIS_CLAUSE_ID_MISSING 判定依据来源行未带条文编号或「无编号」。
 *   BASIS_CLAUSE_TEXT_MISSING 判定依据来源行之后缺少条文原文。
 *
 * @param {object} input
 * @param {object} input.draftItem 待校验的工作稿条目。
 * @param {object} [input.originalItem] 对应原条目（缺省时保留原项比较）。
 * @param {Set<string>|null} [input.registeredItemIds] 已登记条目标识集合。
 * @returns {{issues: Array<{code: string, ref: string, field: string|null, detail: string}>,
 *            action: string}}
 */
export function itemFieldIssues({ draftItem, originalItem, registeredItemIds = null } = {}) {
  const issues = [];
  const ref = draftItem?.ref ?? originalItem?.ref ?? null;
  const reviewValue = fieldValue(draftItem, "人工复核");
  const noteValue = fieldValue(draftItem, "人工说明");
  const itemIdValue = fieldValue(draftItem, "审阅条目标识");
  const modelSource = fieldValue(draftItem, "模型来源");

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
        field: "审阅条目标识",
        detail: "已登记条目标识缺失",
      });
    } else if (!registeredItemIds.has(itemIdValue)) {
      issues.push({
        code: "UNKNOWN_ITEM_ID",
        ref,
        field: "审阅条目标识",
        detail: `未登记的条目标识：${itemIdValue}`,
      });
    }
  }

  if (originalItem) {
    for (const label of TOOL_FIELDS) {
      if (fieldValue(draftItem, label) !== fieldValue(originalItem, label)) {
        issues.push({
          code: "GENERATED_FIELD_CHANGED",
          ref,
          field: label,
          detail: `生成字段被改写：${label}`,
        });
      }
    }
  }

  if (modelSource.includes("已核验") && !modelSource.includes("待核验")) {
    issues.push({
      code: "SOURCE_VERSION_MISMATCH",
      ref,
      field: "模型来源",
      detail: "运行模型来源未核验却声明已核验（来源版本不一致）",
    });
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

/**
 * 校验判定依据是否按来源行带条文编号，并在下一行写出条文原文。
 *
 * 每条依据占相邻两行：`相对路径 R编号`（未编号时写「无编号」），下一行是条文原文。
 * 缺编号、来源行与原文挤在同一行、或只有来源没有原文时，报告 BASIS_CLAUSE_ID_MISSING
 * 或 BASIS_CLAUSE_TEXT_MISSING。字段整体缺失由 MISSING_FIELD 覆盖。
 *
 * @param {object} [input]
 * @param {object} [input.draftItem] 待校验条目。
 * @returns {Array<{code: string, ref: string, field: string, detail: string}>}
 */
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

/**
 * 对照期望条目集合，报告整块被删除且无工作稿说明的条目（待核对）。
 * @param {object} [input]
 * @param {Array} [input.expectedItems] 期望（原稿/前一工作稿）条目列表（需含 ref）。
 * @param {Array} [input.draftItems] 工作稿条目列表（需含 ref）。
 * @returns {Array} ITEM_REMOVED_PENDING_REVIEW 问题清单。
 */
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

/**
 * 报告跨条目复制的条目标识（复制冲突 ID）。
 *
 * 同一工作稿中多个条目使用同一「审阅条目标识」时，ID 无法唯一对齐到登记基线，
 * 属于 contracts/review-markdown.md「占位与校验规则」中「复制冲突 ID」的确定性
 * 阻塞问题。仅字段缺失或未知的条目不在范围内（由 MISSING_ITEM_ID /
 * UNKNOWN_ITEM_ID 分别覆盖）。
 *
 * @param {object} [input]
 * @param {Array} [input.draftItems] 工作稿条目列表（需含 ref 与「审阅条目标识」字段）。
 * @returns {Array} DUPLICATE_ITEM_ID 问题清单。
 */
export function duplicateItemIdIssues({ draftItems = [] } = {}) {
  const issues = [];
  const byId = new Map();
  for (const item of draftItems ?? []) {
    const id = fieldValue(item, "审阅条目标识");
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
        field: "审阅条目标识",
        detail: `复制冲突 ID：${id} 同时用于 ${refs.length} 个条目（${refs.join("、")}）`,
      });
    }
  }
  return issues;
}

/**
 * 对整份工作稿对照期望文本做只读校验（契约「占位与校验规则」的完整可执行形态）。
 *
 * @param {object} input
 * @param {string} input.draftText 待校验的工作稿文本。
 * @param {string} [input.expectedText] 期望文本（通常是刚生成的工作稿）；给出时
 *        同时核对工具字段是否被改写。未给出时跳过 GENERATED_FIELD_CHANGED。
 * @param {Set<string>|null} [input.registeredItemIds] 已登记条目标识集合；
 *        null 表示不检查 ID 缺失/未知。
 * @returns {{issues: Array<{code: string, ref: string, field: string|null, detail: string}>,
 *            scanned: object}}
 */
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
