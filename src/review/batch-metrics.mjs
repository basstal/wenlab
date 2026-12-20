import path from "node:path";
import { parseAuditInputContext } from "./evidence-audit-input.mjs";
import {
  BASIS_SOURCE_RE,
  REVIEW_VALUES,
  fieldValue,
  isUnfilledPlaceholder,
  isValidReviewValue,
  scanReviewMarkdown,
} from "./evidence-markdown.mjs";
import { OUTPUT_AUDIT_INPUT_NAME, OUTPUT_WORK_NAME, readOutputFile } from "./evidence-store.mjs";

export const REVIEW_COUNT_KEYS = Object.freeze([...REVIEW_VALUES, "未填写", "取值无效"]);

function normalizeNewlines(text) {
  return String(text ?? "")
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n");
}

function headingIndex(lines, heading) {
  return lines.findIndex((line) => line.trim() === heading);
}

function sectionLines(lines, heading, headingPattern) {
  const start = headingIndex(lines, heading);
  if (start < 0) {
    return [];
  }
  const body = [];
  for (let index = start + 1; index < lines.length; index += 1) {
    if (headingPattern.test(lines[index])) {
      break;
    }
    body.push(lines[index]);
  }
  return body;
}

function bulletItems(lines) {
  return lines
    .map((line) => line.trim())
    .filter((line) => line.startsWith("- "))
    .map((line) => line.slice(2).trim());
}

function firstSentence(text) {
  const value = String(text ?? "").trim();
  const match = value.match(/^(.+?)。/);
  return match ? match[1] : value;
}

function openingBullet(lines, prefix) {
  const line = lines.find((entry) => entry.trim().startsWith(`- ${prefix}`));
  return line ? line.trim().slice(2).trim() : "";
}

function parseRecordFields(text) {
  const lines = normalizeNewlines(text).split("\n");
  const body = sectionLines(lines, "## 执行记录", /^##\s+/);
  const fields = new Map();
  for (const line of body) {
    const match = line.trim().match(/^-\s+([^：:]+)[：:]\s*(.*)$/u);
    if (!match) {
      continue;
    }
    const raw = match[2].trim();
    const ticked = raw.match(/^`([^`]*)`$/u);
    fields.set(match[1].trim(), ticked ? ticked[1].trim() : raw);
  }
  return fields;
}

function parseInteger(value) {
  const match = String(value ?? "").match(/-?\d+/);
  return match ? Number(match[0]) : null;
}

function documentFromBullet(text) {
  const match = String(text ?? "").match(/`([^`]+)`/);
  return match ? match[1] : String(text ?? "").trim();
}

export function parseAuditCompleteness(auditText) {
  const text = normalizeNewlines(auditText);
  const lines = text.split("\n");
  const fields = parseRecordFields(text);
  const context = parseAuditInputContext(text);
  const incomplete = bulletItems(sectionLines(lines, "### 未完成审校", /^#{2,3}\s+/)).map(
    (item) => ({
      document: documentFromBullet(item),
      detail: item,
    })
  );
  const excluded = bulletItems(sectionLines(lines, "### 已移出语义审阅", /^#{2,3}\s+/)).map(
    (item) => ({
      document: documentFromBullet(item),
      detail: item,
    })
  );
  const formatLine = openingBullet(lines, "格式质量");
  const contentLine = openingBullet(lines, "内容质量");
  return {
    collectedDocuments: parseInteger(fields.get("文档数量")),
    gateExitCode: parseInteger(fields.get("门禁退出码")),
    reviewCommit: context?.reviewCommit || fields.get("复核 SHA") || "",
    modelSource: fields.get("模型来源") || "",
    formatQuality: firstSentence(formatLine) || "未记录",
    formatSummary: formatLine,
    contentQuality: firstSentence(contentLine) || "未记录",
    contentSummary: contentLine,
    incompleteSemanticReview: incomplete,
    excludedFromSemanticReview: excluded,
  };
}

function emptyReviewCounts() {
  return Object.fromEntries(REVIEW_COUNT_KEYS.map((key) => [key, 0]));
}

function reviewKey(value) {
  if (isUnfilledPlaceholder(value)) {
    return "未填写";
  }
  const trimmed = String(value ?? "").trim();
  return isValidReviewValue(trimmed) ? trimmed : "取值无效";
}

function parseBasisSources(basisText) {
  const sources = [];
  const seen = new Set();
  for (const line of String(basisText ?? "").split("\n")) {
    const match = line.trim().match(BASIS_SOURCE_RE);
    if (!match) {
      continue;
    }
    const source = match[1].replaceAll("\\", "/");
    const rule = match[2];
    const key = `${source} ${rule}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    sources.push({ source, rule });
  }
  return sources;
}

function compareRule(left, right) {
  if (left === right) {
    return 0;
  }
  if (left === "无编号") {
    return 1;
  }
  if (right === "无编号") {
    return -1;
  }
  return Number(left.slice(1)) - Number(right.slice(1));
}

export function compareCitations(left, right) {
  const bySource = left.source.localeCompare(right.source, "en");
  if (bySource !== 0) {
    return bySource;
  }
  return compareRule(left.rule, right.rule);
}

function ratio(numerator, denominator) {
  if (!denominator) {
    return null;
  }
  return numerator / denominator;
}

export function collectWorkMetrics(workText) {
  const scanned = scanReviewMarkdown(workText);
  const counts = emptyReviewCounts();
  const citationMap = new Map();
  for (const item of scanned.items) {
    const review = reviewKey(fieldValue(item, "人工复核"));
    counts[review] += 1;
    for (const basis of parseBasisSources(fieldValue(item, "判定依据"))) {
      const key = `${basis.source} ${basis.rule}`;
      if (!citationMap.has(key)) {
        citationMap.set(key, {
          source: basis.source,
          rule: basis.rule,
          total: 0,
          byReview: emptyReviewCounts(),
        });
      }
      const row = citationMap.get(key);
      row.total += 1;
      row.byReview[review] += 1;
    }
  }
  const itemCount = scanned.items.length;
  const confirmed = counts["确认缺陷"];
  const falsePositive = counts["确认误报"];
  const judgedCount = confirmed + falsePositive;
  const inScopeCount = itemCount - counts["范围外"];
  return {
    itemCount,
    counts,
    inScopeCount,
    judgedCount,
    precisionAmongJudged: ratio(confirmed, judgedCount),
    falsePositiveRateAmongJudged: ratio(falsePositive, judgedCount),
    citations: [...citationMap.values()].sort(compareCitations),
  };
}

export async function collectBatchMetrics(outputDir) {
  const auditBytes = await readOutputFile({ outputDir, name: OUTPUT_AUDIT_INPUT_NAME });
  if (auditBytes === null) {
    const error = new Error(`缺少审阅报告汇总：${path.join(outputDir, OUTPUT_AUDIT_INPUT_NAME)}`);
    error.code = "METRICS_AUDIT_INPUT_MISSING";
    throw error;
  }
  const workBytes = await readOutputFile({ outputDir, name: OUTPUT_WORK_NAME });
  if (workBytes === null) {
    const error = new Error(`缺少内容质量工作稿：${path.join(outputDir, OUTPUT_WORK_NAME)}`);
    error.code = "METRICS_WORK_MISSING";
    throw error;
  }
  const completeness = parseAuditCompleteness(auditBytes.toString("utf8"));
  const work = collectWorkMetrics(workBytes.toString("utf8"));
  return {
    completeness,
    reviewDistribution: {
      itemCount: work.itemCount,
      counts: work.counts,
      inScopeCount: work.inScopeCount,
      judgedCount: work.judgedCount,
      precisionAmongJudged: work.precisionAmongJudged,
      falsePositiveRateAmongJudged: work.falsePositiveRateAmongJudged,
    },
    citations: work.citations,
    reviewFilled: work.counts["未填写"] === 0 && work.counts["取值无效"] === 0,
  };
}
