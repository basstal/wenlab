import path from "node:path";
import { fieldValue, isUnfilledPlaceholder, noteSignalsAction } from "./evidence-markdown.mjs";

function stripLineRangeSuffix(value) {
  return String(value ?? "")
    .replace(/(?:#\d+|:\d+(?:\s*[-–—]\s*\d+)?)\s*$/u, "")
    .trim();
}

function normalizeDocumentCandidate(value, repoRoot) {
  let raw = String(value ?? "").trim();
  if (raw.startsWith("[") && raw.endsWith("]")) {
    raw = raw.slice(1, -1).trim();
  }
  raw = stripLineRangeSuffix(raw);
  if (/^file:/i.test(raw)) {
    raw = raw.replace(/^file:\/\//i, "").replace(/^\/(?=[A-Za-z]:\/)/, "");
  }
  if (raw === "") {
    return null;
  }
  const normalized = raw.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
  if (normalized === "") {
    return null;
  }
  if (/^[A-Za-z]:\//.test(normalized) || normalized.startsWith("/")) {
    let absolute = normalized;
    if (absolute.startsWith("/") && /^\/[A-Za-z]:\//.test(absolute)) {
      absolute = absolute.slice(1);
    }
    const relative = path.relative(repoRoot, absolute).split(path.sep).join("/");
    if (relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative)) {
      return relative;
    }
    const base = normalized.split("/").pop();
    return base && base !== "" ? base : null;
  }
  return normalized;
}

export function extractDocumentPath(locationText, repoRoot) {
  const candidates = [];
  const pushCandidate = (value) => {
    const text = String(value ?? "").trim();
    if (text !== "" && !candidates.includes(text)) {
      candidates.push(text);
    }
  };
  for (const rawLine of String(locationText ?? "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "") {
      continue;
    }
    const link = line.match(/\[([^\]]+)\]\(([^)]+)\)/);
    if (link) {
      pushCandidate(link[1]);
      pushCandidate(link[2]);
    } else {
      pushCandidate(line);
    }
  }
  for (const candidate of candidates) {
    const resolved = normalizeDocumentCandidate(candidate, repoRoot);
    if (resolved) {
      return resolved;
    }
  }
  return null;
}

export function isRequiredRevision(review, note) {
  const signal = isUnfilledPlaceholder(note) ? null : noteSignalsAction(note);
  return (
    (review === "确认缺陷" || review === "确认漏报") &&
    signal !== "defer" &&
    signal !== "duplicate" &&
    !/排版/.test(note)
  );
}

export function isTrackedMarkdownDocument(document, tracked) {
  return (
    typeof document === "string" &&
    document !== "" &&
    !path.isAbsolute(document) &&
    /\.markdown$|\.md$/iu.test(document) &&
    !document.split("/").some((part) => part === "." || part === "..") &&
    tracked.has(document)
  );
}

function linkTextPath(locationLine) {
  const line = String(locationLine ?? "").trim();
  const link = line.match(/\[([^\]]+)\]\(([^)]+)\)/);
  const raw = link ? link[1] : line;
  return stripLineRangeSuffix(raw).replace(/\\/g, "/").replace(/^\.\//, "");
}

export function locationDocuments(locations, repoRoot) {
  return [
    ...new Set(
      String(locations ?? "")
        .split(/\r?\n/)
        .map((line) => extractDocumentPath(line, repoRoot))
        .filter(Boolean)
    ),
  ];
}

export function locationDocumentIssues({ draftItem, repoRoot, tracked } = {}) {
  const issues = [];
  const ref = draftItem?.ref ?? null;
  const line = (draftItem?.startLine ?? 0) + 1;
  const locations = fieldValue(draftItem, "位置");
  const documents = [];

  for (const rawLine of String(locations ?? "").split(/\r?\n/)) {
    const text = rawLine.trim();
    if (text === "") {
      continue;
    }
    const resolved = extractDocumentPath(text, repoRoot);
    const writtenPath = linkTextPath(text);
    if (!resolved || writtenPath !== resolved || !isTrackedMarkdownDocument(resolved, tracked)) {
      issues.push({
        code: "LOCATION_DOCUMENT_INVALID",
        ref,
        field: "位置",
        line,
        detail: `位置链接文字须为复核版本中已跟踪 Markdown 的仓库相对路径：${text}`,
      });
      continue;
    }
    documents.push(resolved);
  }

  if (
    isRequiredRevision(fieldValue(draftItem, "人工复核"), fieldValue(draftItem, "人工说明")) &&
    documents.length === 0
  ) {
    issues.push({
      code: "REQUIRED_DOCUMENT_MISSING",
      ref,
      field: "位置",
      line,
      detail: "必改项缺少可修订的目标文档",
    });
  }

  return { issues, documents: [...new Set(documents)] };
}
