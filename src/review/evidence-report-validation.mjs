// src/review/evidence-report-validation.mjs — T012（003-retain-case-evidence，Phase 3 / US1）
// validate-report 对账留存后置校验。
//
// 本模块实现只读的 validate-report 校验（无路径参数）：从命令启动目录定位 git
// 仓库，读取 .wenlab/review-pointer.json 交接指针，只读校验指针所指输出目录
// batch/ 的对账留存是否仍绑定工作稿版本与对账 SHA，并确认 audit-input.md 与
// batch/original.md 仍是审阅技能写出的字节。失败时该轮不记为对账完成：已有
// reconcile.json 保留原字节，工作稿不打回。
//
// 契约依据（specs/003-retain-case-evidence/）：
//   - contracts/review-evidence-cli.md「validate-report」：无参数；只读校验
//     batch/ 里的对账留存是否绑定工作稿版本和 SHA，并确认 audit-input.md 与
//     original.md 仍是审阅技能写出的字节；失败时该轮不记为对账完成，已有
//     reconcile.json 保留，工作稿不打回。
//   - FR-033：对账留存绑定。batch/reconcile.json 里的 workDigest 必须等于当前
//     batch/work.md 的 versionOf，且 commit 是非空 SHA；originalDigest 必须等于
//     当前 batch/original.md 的 versionOf。digest 统一用 evidence-store 的
//     versionOf。任一绑定失败、文件被改写或对账留存缺失 → 退出码 1，诊断要能
//     定位，该轮不记为对账完成。
//
// 本命令对输出目录严格只读：不改写 audit-input.md、batch/original.md、
// batch/work.md，不删除、不覆盖 batch/reconcile.json，也不生成 report.md 或
// review-summary.md（compose 已随 T011 移除，本模块不再导入 evidence-compose）。
//
// 退出码语义（沿用 contracts/review-evidence-cli.md）：
//   0 = 对账留存绑定全部成立（工作稿版本、对账 SHA、原始快照与审阅过程汇报
//       都与对账当时的字节一致）；
//   1 = 指针不合约定、对账留存缺失或不可解析、任一绑定失败（workDigest /
//       commit / originalDigest）、audit-input.md 缺失或标题/链接不符，或
//       work.md / original.md 在调用后被改写；该轮不记为对账完成，已有的
//       reconcile.json 保留原字节，工作稿不打回；
//   2 = 目标不是 git 工作树，或读取输出目录/批次文件失败（如权限或路径错误）。

import fs from "node:fs/promises";
import path from "node:path";

import { readOutputPointer } from "./evidence-batch.mjs";
import {
  OUTPUT_AUDIT_INPUT_NAME,
  OUTPUT_ORIGINAL_NAME,
  OUTPUT_RECONCILE_NAME,
  OUTPUT_WORK_NAME,
  readOutputFile,
  versionOf,
} from "./evidence-store.mjs";
import { locateWorktreeRoot } from "../core/git-worktree.mjs";

/** 对账留存要求的 commit 形态：非空且为完整 SHA-1 十六进制（reconcile 落盘为 40 位小写）。 */
const FULL_SHA_RE = /^[0-9a-fA-F]{40}$/;

/** 审阅过程汇报必备标题关键词（contracts/review-evidence-cli.md「输出目录」）。 */
const AUDIT_INPUT_TITLE = "审阅报告汇总";

/** 审阅过程汇报必须链接的工作稿相对路径片段（相对输出目录）。 */
const WORK_LINK_FRAGMENT = "batch/work.md";

/** 描述读取/解析失败的可读文本。 */
function describe(failure) {
  return failure instanceof Error ? failure.message : String(failure);
}

/** 构造统一的失败结果（文件摘要为空，调用方按 code 映射退出码）。 */
function failure(exitCode, diagnostics, extra = {}) {
  return { code: exitCode, diagnostics: [...diagnostics], files: [], commitSha: null, ...extra };
}

/** 输出目录内固定产物在输出中的显示名（文件名本身，路径已含 batch/ 段）。 */
function displayName(relativeName) {
  return String(relativeName ?? "").split("/").pop() || relativeName;
}

/**
 * validate-report：只读校验对账留存绑定（无路径参数）。
 *
 * 步骤：
 *   1. 从命令启动目录用 locateWorktreeRoot 定位目标 git 仓库（不是 git 工作树 →
 *      退出码 2，不回落到其他仓库）；
 *   2. 读取该仓库 .wenlab/review-pointer.json 交接指针（指针不合约定 → 退出码 1，
 *      严格只读）；
 *   3. 读取指针所指输出目录 batch/reconcile.json（缺失或不可解析 → 退出码 1，
 *      该轮不记为对账完成），核对对账留存绑定：
 *        - workDigest 必须等于当前 batch/work.md 的 versionOf；
 *        - commit 必须是非空 SHA（完整 SHA-1 十六进制）；
 *        - originalDigest 必须等于当前 batch/original.md 的 versionOf；
 *        - digest 统一用 evidence-store 的 versionOf；
 *   4. 确认 audit-input.md 仍在输出目录根，标题含「审阅报告汇总」并链接
 *      batch/work.md；本命令不得改写它（本命令对输出目录只读）。
 *
 * 任一绑定失败、文件被改写或对账留存缺失 → 退出码 1，诊断可定位到文件；
 * 该轮不记为对账完成（已有 reconcile.json 保留原字节，工作稿不打回）。
 * 绑定全部成立 → 退出码 0。
 *
 * @param {object} [input]
 * @param {string} [input.startDirectory] 命令启动目录（默认 process.cwd()）。
 * @returns {Promise<{code: number, diagnostics: string[],
 *           files: Array<{name: string, path: string, digest: string}>,
 *           commitSha: (string|null)}>}
 *   diagnostics 每条可定位到文件（并在适用时给出摘要、字段或产物）；
 *   files 为本次读取并核对过字节的产物清单与当前 SHA-256 摘要；
 *   commitSha 为对账留存记录的 commit（缺失或非 SHA 时为 null）。
 */
export async function validateReport({ startDirectory = process.cwd() } = {}) {
  const diagnostics = [];
  const files = [];

  // 1) 目标 git 仓库：只从命令启动目录定位，不回落、不做祖先探测。
  const start = path.resolve(String(startDirectory ?? process.cwd()));
  const located = await locateWorktreeRoot(start);
  if (!located.inGit || !located.root) {
    return failure(2, [
      `目标不是 git 工作树：${start}（validate-report 只从命令启动目录定位 git 仓库，不回落到其他仓库）`,
    ]);
  }
  const repoRoot = located.root;

  // 2) 交接指针：读取并校验 .wenlab/review-pointer.json（严格只读）。
  const pointer = await readOutputPointer(repoRoot);
  if (!pointer.ok) {
    return failure(pointer.exitCode, [pointer.reason], { pointerCode: pointer.code });
  }
  const outputDir = pointer.outputDir;
  const reconcilePath = path.join(outputDir, OUTPUT_RECONCILE_NAME);
  const workPath = path.join(outputDir, OUTPUT_WORK_NAME);
  const originalPath = path.join(outputDir, OUTPUT_ORIGINAL_NAME);
  const auditPath = path.join(outputDir, OUTPUT_AUDIT_INPUT_NAME);

  // 3) 对账留存：batch/reconcile.json 必须存在且可解析（缺失/损坏 → 退出码 1，
  //    该轮不记为对账完成；已有 reconcile.json 的字节保持调用前的内容）。
  let reconcileBytes;
  try {
    reconcileBytes = await readOutputFile({ outputDir, name: OUTPUT_RECONCILE_NAME });
  } catch (readFailure) {
    return failure(2, [
      `无法读取对账留存 reconcile.json：${reconcilePath}（${describe(readFailure)}）`,
    ]);
  }
  if (reconcileBytes === null) {
    return failure(1, [
      `对账留存缺失：${reconcilePath} 不存在（须先完成对账）`,
      "该轮不记为对账完成：已有 reconcile.json 保留，工作稿不打回（work.md 保持原样）",
    ]);
  }
  files.push({ name: displayName(OUTPUT_RECONCILE_NAME), path: reconcilePath, digest: versionOf(reconcileBytes) });
  let reconcile;
  try {
    reconcile = JSON.parse(reconcileBytes.toString("utf8").replace(/^\uFEFF/, ""));
  } catch (parseFailure) {
    return failure(1, [
      `对账留存无法解析：${reconcilePath}（${describe(parseFailure)}）`,
      "该轮不记为对账完成：已有 reconcile.json 保留原字节，工作稿不打回（work.md 保持原样）",
    ]);
  }
  if (reconcile === null || typeof reconcile !== "object" || Array.isArray(reconcile)) {
    return failure(1, [
      `对账留存结构无效：${reconcilePath}`,
      "该轮不记为对账完成：已有 reconcile.json 保留原字节，工作稿不打回（work.md 保持原样）",
    ]);
  }
  const commitSha =
    typeof reconcile.commit === "string" && reconcile.commit.trim() !== ""
      ? reconcile.commit.trim()
      : "";

  // 4) 工作稿 batch/work.md：读取当前字节并与对账留存记录的 workDigest 绑定。
  let workBytes;
  try {
    workBytes = await readOutputFile({ outputDir, name: OUTPUT_WORK_NAME });
  } catch (readFailure) {
    return failure(2, [
      `无法读取工作稿 work.md：${workPath}（${describe(readFailure)}）`,
    ]);
  }
  if (workBytes === null) {
    diagnostics.push(
      `文件改写：${workPath} 缺失，无法与对账留存绑定（对账当时的工作稿摘要 ${
        typeof reconcile.workDigest === "string" && reconcile.workDigest.trim() !== ""
          ? reconcile.workDigest.trim()
          : "（对账留存未记录 workDigest）"
      }）`
    );
  } else {
    const workDigest = versionOf(workBytes);
    files.push({ name: displayName(OUTPUT_WORK_NAME), path: workPath, digest: workDigest });
    if (typeof reconcile.workDigest !== "string" || reconcile.workDigest.trim() === "") {
      diagnostics.push(
        `对账留存缺少 workDigest：${reconcilePath}（无法与当前工作稿绑定）`
      );
    } else if (reconcile.workDigest.trim() !== workDigest) {
      diagnostics.push(
        `对账留存绑定失败：${reconcilePath} 记录的 workDigest ${reconcile.workDigest.trim()} 与当前 batch/work.md 摘要 ${workDigest} 不一致（工作稿在调用后被改写）`
      );
    }
  }

  // 5) 原始快照 batch/original.md：读取当前字节并与对账留存记录的 originalDigest
  //    绑定，确认它仍是审阅技能写出的字节。
  let originalBytes;
  try {
    originalBytes = await readOutputFile({ outputDir, name: OUTPUT_ORIGINAL_NAME });
  } catch (readFailure) {
    return failure(2, [
      `无法读取批次原始稿 original.md：${originalPath}（${describe(readFailure)}）`,
    ]);
  }
  if (originalBytes === null) {
    diagnostics.push(
      `文件改写：${originalPath} 缺失，无法与对账留存绑定（对账当时的原始快照摘要 ${
        typeof reconcile.originalDigest === "string" && reconcile.originalDigest.trim() !== ""
          ? reconcile.originalDigest.trim()
          : "（对账留存未记录 originalDigest）"
      }）`
    );
  } else {
    const originalDigest = versionOf(originalBytes);
    files.push({ name: displayName(OUTPUT_ORIGINAL_NAME), path: originalPath, digest: originalDigest });
    if (typeof reconcile.originalDigest !== "string" || reconcile.originalDigest.trim() === "") {
      diagnostics.push(
        `对账留存缺少 originalDigest：${reconcilePath}（无法与当前原始快照绑定）`
      );
    } else if (reconcile.originalDigest.trim() !== originalDigest) {
      diagnostics.push(
        `对账留存绑定失败：${reconcilePath} 记录的 originalDigest ${reconcile.originalDigest.trim()} 与当前 batch/original.md 摘要 ${originalDigest} 不一致（原始快照在调用后被改写）`
      );
    }
  }

  // 6) 对账 SHA：commit 必须是非空 SHA（完整 SHA-1 十六进制）。
  if (commitSha === "") {
    diagnostics.push(
      `对账留存缺少 commit SHA：${reconcilePath}（对账留存须绑定工作稿版本与非空 SHA）`
    );
  } else if (!FULL_SHA_RE.test(commitSha)) {
    diagnostics.push(
      `对账留存 commit 不是有效 SHA：${reconcilePath}（${commitSha}）`
    );
  }

  // 7) 审阅过程汇报 audit-input.md：必须仍在输出目录根，标题含「审阅报告汇总」并
  //    链接 batch/work.md。本命令不得改写它（本命令对输出目录只读）。
  let auditBytes;
  try {
    auditBytes = await readOutputFile({ outputDir, name: OUTPUT_AUDIT_INPUT_NAME });
  } catch (readFailure) {
    return failure(2, [
      `无法读取审阅过程汇报 audit-input.md：${auditPath}（${describe(readFailure)}）`,
    ]);
  }
  if (auditBytes === null) {
    diagnostics.push(
      `文件改写：${auditPath} 缺失（audit-input.md 必须仍在输出目录根）`
    );
  } else {
    files.push({ name: displayName(OUTPUT_AUDIT_INPUT_NAME), path: auditPath, digest: versionOf(auditBytes) });
    const auditText = auditBytes.toString("utf8").replace(/^\uFEFF/, "");
    const firstHeading =
      auditText.split(/\r?\n/).find((line) => /^#{1,6}\s+/.test(line)) ?? "";
    if (!firstHeading.includes(AUDIT_INPUT_TITLE)) {
      diagnostics.push(
        `文件：${auditPath} 标题不符：audit-input.md 应以含「${AUDIT_INPUT_TITLE}」的标题开头（当前首标题 ${JSON.stringify(firstHeading || "（无标题）")}）`
      );
    }
    if (!auditText.includes(WORK_LINK_FRAGMENT)) {
      diagnostics.push(
        `文件：${auditPath} 未链接 ${WORK_LINK_FRAGMENT}（审阅过程汇报须链接工作稿）`
      );
    }
  }

  // 8) 结论：任一绑定失败、文件被改写或对账留存缺失都使本轮不记为对账完成。
  if (diagnostics.length > 0) {
    diagnostics.push(
      "该轮不记为对账完成：已有 reconcile.json 保留原字节，工作稿不打回（work.md 保持原样）"
    );
  }
  return {
    code: diagnostics.length > 0 ? 1 : 0,
    diagnostics,
    files,
    commitSha: commitSha === "" ? null : commitSha,
  };
}
