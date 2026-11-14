// src/core/line-wrap.mjs
// 段落行机械拆行检查。
// 找出超过最大宽度的段落行（非表格、非嵌入内容段），在句读、空格或中文字符边界
// 机械拆成不超过最大宽度的多行，输出拆行建议。拆行位置确定性强、可复现，
// 不拆分行内代码、Markdown 链接、裸 URL 与英文单词/标识符等不可拆分片段。

export const LINE_WRAP_DEFAULT_MAX_WIDTH = 100;

// 句子句读：断点优先放在其后
const SENTENCE_FINAL = new Set(["。", "！", "？", "!", "?"]);
const CLAUSE = new Set(["；", "，", "、", "：", ";", ",", ":"]);
const CLOSING = new Set(["）", "】", "》", "」", "』", ")", "]", "}", " ", "\t"]);
const CJK = /^[\u3400-\u4DBF\u4E00-\u9FFF]$/u;

const ATOM_PATTERNS = [
  // 行内代码跨段
  { re: /`{1,}[^`\n]*`{1,}/g, type: "code" },
  // 图片或 Markdown 链接 [label](url)、[label][ref]
  { re: /!?\[[^\]]*\]\([^)\n]*\)/g, type: "link" },
  { re: /!?\[[^\]]*\]\[[^\]]*\]/g, type: "link" },
  // 裸 URL
  { re: /https?:\/\/[^\s），。；：、！？）】》」』]+/g, type: "url" },
  // 英文单词/标识符/路径片段（含数字、点、下划线、连字符、斜杠、#、%、+、-）
  { re: /[A-Za-z0-9_][A-Za-z0-9_./#%+~-]*/g, type: "word" },
];

function codePointLength(text) {
  let count = 0;
  // eslint-disable-next-line no-unused-vars
  for (const _ of text) {
    count += 1;
  }
  return count;
}

function collectAtomSpans(text) {
  const spans = [];
  for (const { re, type } of ATOM_PATTERNS) {
    re.lastIndex = 0;
    for (const match of text.matchAll(re)) {
      const start16 = match.index;
      const before = Array.from(text.slice(0, start16)).length;
      const length = Array.from(match[0]).length;
      spans.push({ start: before, end: before + length, type });
    }
  }
  // 去掉完全包含在更短片段中的重叠项（例如位于链接或 URL 内部的英文单词）
  spans.sort((left, right) => left.start - right.start || right.end - left.end);
  const kept = [];
  for (const span of spans) {
    if (kept.some((other) => other.start <= span.start && span.end <= other.end)) {
      continue;
    }
    if (span.end <= span.start) {
      continue;
    }
    kept.push(span);
  }
  return kept;
}

function isInsideAtom(spans, position) {
  for (const span of spans) {
    if (span.start < position && position < span.end) {
      return true;
    }
    if (span.start >= position) {
      return false;
    }
  }
  return false;
}

// 计算断点在 position（下一行起始处）处的质量：数字越小越优先；0 表示不可断
function breakQuality(chars, spans, position) {
  if (position <= 0 || position >= chars.length) {
    return 0;
  }
  if (isInsideAtom(spans, position)) {
    return 0;
  }
  const previous = chars[position - 1];
  const next = chars[position];
  if (SENTENCE_FINAL.has(previous)) {
    return 1;
  }
  if (CLAUSE.has(previous)) {
    return 2;
  }
  if (CLOSING.has(previous)) {
    return 3;
  }
  if (CJK.test(previous) && CJK.test(next)) {
    return 4;
  }
  return 0;
}

// 机械拆行：把 content 拆成若干行片段，每行（含续行前缀）不超过 maxWidth。
// 返回 { chunks, oversize, note }。oversize 表示存在不可拆分的原子片段导致某行仍超宽。
function wrapContent(content, maxWidth, continuationPrefix) {
  const prefixLength = continuationPrefix.length;
  const budget = () => Math.max(1, maxWidth - prefixLength);
  const chars = Array.from(content);
  const spans = collectAtomSpans(content);
  const chunks = [];
  let position = 0;
  let oversize = false;
  let note = "";
  while (position < chars.length) {
    const lineLimit = budget();
    const remaining = chars.length - position;
    if (remaining <= lineLimit) {
      const tail = chars.slice(position).join("");
      if (tail.trim()) {
        chunks.push(tail);
      }
      position = chars.length;
      break;
    }
    const end = position + lineLimit;
    // 在 (position, end] 内收集可断点，按质量取最优，同质量取最后
    let bestPosition = -1;
    let bestQuality = Infinity;
    for (let candidate = position + 1; candidate <= end; candidate += 1) {
      const quality = breakQuality(chars, spans, candidate);
      if (quality === 0) {
        continue;
      }
      if (quality < bestQuality || (quality === bestQuality && candidate > bestPosition)) {
        bestQuality = quality;
        bestPosition = candidate;
      }
    }
    if (bestPosition > -1) {
      chunks.push(chars.slice(position, bestPosition).join("").trimEnd());
      position = bestPosition;
      continue;
    }
    // 窗口内没有可断点：处理被窗口切断的原子，或硬断
    const crossing = spans.find(
      (span) => span.start < end && span.end > end && span.end > position
    );
    if (crossing) {
      if (crossing.start > position) {
        // 在原子之前断开，让原子整体换到下一行
        chunks.push(chars.slice(position, crossing.start).join("").trimEnd());
        position = crossing.start;
      } else {
        // 原子从行首开始且自身超过可用宽度：整体保留，记为超宽
        if (crossing.end > chars.length) {
          chunks.push(chars.slice(position).join("").trimEnd());
          position = chars.length;
        } else {
          chunks.push(chars.slice(position, crossing.end).join("").trimEnd());
          position = crossing.end;
        }
        oversize = true;
        note = note || "存在不可拆分的超长链接、行内代码或英文片段";
      }
      continue;
    }
    // 没有任何断点：在窗口末尾硬断
    chunks.push(chars.slice(position, end).join("").trimEnd());
    position = end;
  }
  return { chunks, oversize, note };
}

// 解析行首结构前缀：缩进、引用符号与列表标记；返回首个标志与续行标志。
function extractPrefix(raw) {
  const indent = /^(\s*)/.exec(raw)[1];
  let rest = raw.slice(indent.length);
  let quoteSymbols = "";
  let quoteCount = 0;
  const quoteMatch = /^(?:>[ \t]*)+/.exec(rest);
  if (quoteMatch) {
    quoteSymbols = quoteMatch[0];
    quoteCount = (quoteSymbols.match(/>/g) || []).length;
    rest = rest.slice(quoteSymbols.length);
  }
  let marker = "";
  const markerMatch = /^(?:[-+*] |\d{1,9}[.)、] )/.exec(rest);
  if (markerMatch) {
    marker = markerMatch[0];
    rest = rest.slice(marker.length);
  }
  let continuationPrefix = indent;
  if (quoteCount) {
    continuationPrefix = `${indent}${"> ".repeat(quoteCount)}`;
    if (marker) {
      continuationPrefix += " ".repeat(marker.length);
    }
  } else if (marker) {
    continuationPrefix = `${indent}${" ".repeat(marker.length)}`;
  }
  return { firstPrefix: indent + quoteSymbols + marker, continuationPrefix, content: rest };
}

// 找出内容中的超长段落行，返回查找结果数组。
export function getLineWrapFindings(content, options = {}) {
  const maxWidth = options.maxWidth ?? LINE_WRAP_DEFAULT_MAX_WIDTH;
  if (!Number.isInteger(maxWidth) || maxWidth < 1) {
    throw new Error(`lineWrap.maxWidth must be a positive integer, got ${maxWidth}.`);
  }
  const lines = content.split(/\r?\n/);
  const findings = [];
  let frontmatter = false;
  let fence = null;
  let htmlBlock = false;
  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index];
    const trimmed = raw.trim();
    if (!frontmatter && index === 0 && trimmed === "---") {
      frontmatter = true;
      continue;
    }
    if (frontmatter) {
      if (trimmed === "---") {
        frontmatter = false;
      }
      continue;
    }
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})/.exec(raw);
    if (fenceMatch) {
      const character = fenceMatch[1][0];
      if (fence === null) {
        fence = character;
      } else if (fence === character) {
        fence = null;
      }
      continue;
    }
    if (fence) {
      continue;
    }
    if (htmlBlock) {
      if (!trimmed) {
        htmlBlock = false;
      }
      continue;
    }
    if (/^<[A-Za-z!/]/.test(raw) && !/^<[^>]*>\s*$/.test(trimmed)) {
      htmlBlock = true;
      continue;
    }
    if (!trimmed) {
      continue;
    }
    if (/^#{1,6}\s/.test(raw)) {
      continue;
    }
    if (/^\s{0,3}\|.*\|\s*$/.test(raw)) {
      continue;
    }
    if (/^ {0,3}\[[^\]]+\]:\s/.test(raw)) {
      continue;
    }
    if (/^ {0,3}(?:-{3,}|\*{3,})\s*$/.test(raw)) {
      continue;
    }
    // 缩进代码块（4 空格或制表符开头、且不是列表项）
    if (/^(?: {4,}|\t)/.test(raw) && !/^\s*(?:[-+*] |\d{1,9}[.)、] )/.test(raw)) {
      continue;
    }

    const { firstPrefix, continuationPrefix, content: body } = extractPrefix(raw);
    if (!body) {
      continue;
    }
    const total = firstPrefix.length + codePointLength(body);
    if (total <= maxWidth) {
      continue;
    }

    const { chunks, oversize, note } = wrapContent(body, maxWidth, continuationPrefix);
    const outputLines = [];
    chunks.forEach((chunk, chunkIndex) => {
      outputLines.push(
        chunkIndex === 0 ? `${firstPrefix}${chunk}` : `${continuationPrefix}${chunk}`
      );
    });
    findings.push({
      Line: index + 1,
      Column: firstPrefix.length + 1,
      Old: raw,
      New: outputLines.join("\n"),
      Fixable: !oversize,
      Note: note,
    });
  }
  return findings;
}
