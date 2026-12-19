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

const FULL_SHA_RE = /^[0-9a-fA-F]{40}$/;

const AUDIT_INPUT_TITLE = "审阅报告汇总";

const WORK_LINK_FRAGMENT = "batch/work.md";

function describe(failure) {
  return failure instanceof Error ? failure.message : String(failure);
}

function failure(exitCode, diagnostics, extra = {}) {
  return { code: exitCode, diagnostics: [...diagnostics], files: [], commitSha: null, ...extra };
}

function displayName(relativeName) {
  return (
    String(relativeName ?? "")
      .split("/")
      .pop() || relativeName
  );
}

export async function validateReport({ startDirectory = process.cwd() } = {}) {
  const diagnostics = [];
  const files = [];

  const start = path.resolve(String(startDirectory ?? process.cwd()));
  const located = await locateWorktreeRoot(start);
  if (!located.inGit || !located.root) {
    return failure(2, [
      `目标不是 git 工作树：${start}（validate-report 只从命令启动目录定位 git 仓库，不回落到其他仓库）`,
    ]);
  }
  const repoRoot = located.root;

  const pointer = await readOutputPointer(repoRoot);
  if (!pointer.ok) {
    return failure(pointer.exitCode, [pointer.reason], { pointerCode: pointer.code });
  }
  const outputDir = pointer.outputDir;
  const reconcilePath = path.join(outputDir, OUTPUT_RECONCILE_NAME);
  const workPath = path.join(outputDir, OUTPUT_WORK_NAME);
  const originalPath = path.join(outputDir, OUTPUT_ORIGINAL_NAME);
  const auditPath = path.join(outputDir, OUTPUT_AUDIT_INPUT_NAME);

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
  files.push({
    name: displayName(OUTPUT_RECONCILE_NAME),
    path: reconcilePath,
    digest: versionOf(reconcileBytes),
  });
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

  let workBytes;
  try {
    workBytes = await readOutputFile({ outputDir, name: OUTPUT_WORK_NAME });
  } catch (readFailure) {
    return failure(2, [`无法读取工作稿 work.md：${workPath}（${describe(readFailure)}）`]);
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
      diagnostics.push(`对账留存缺少 workDigest：${reconcilePath}（无法与当前工作稿绑定）`);
    } else if (reconcile.workDigest.trim() !== workDigest) {
      diagnostics.push(
        `对账留存绑定失败：${reconcilePath} 记录的 workDigest ${reconcile.workDigest.trim()} 与当前 batch/work.md 摘要 ${workDigest} 不一致（工作稿在调用后被改写）`
      );
    }
  }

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
    files.push({
      name: displayName(OUTPUT_ORIGINAL_NAME),
      path: originalPath,
      digest: originalDigest,
    });
    if (typeof reconcile.originalDigest !== "string" || reconcile.originalDigest.trim() === "") {
      diagnostics.push(`对账留存缺少 originalDigest：${reconcilePath}（无法与当前原始快照绑定）`);
    } else if (reconcile.originalDigest.trim() !== originalDigest) {
      diagnostics.push(
        `对账留存绑定失败：${reconcilePath} 记录的 originalDigest ${reconcile.originalDigest.trim()} 与当前 batch/original.md 摘要 ${originalDigest} 不一致（原始快照在调用后被改写）`
      );
    }
  }

  if (commitSha === "") {
    diagnostics.push(
      `对账留存缺少 commit SHA：${reconcilePath}（对账留存须绑定工作稿版本与非空 SHA）`
    );
  } else if (!FULL_SHA_RE.test(commitSha)) {
    diagnostics.push(`对账留存 commit 不是有效 SHA：${reconcilePath}（${commitSha}）`);
  }

  let auditBytes;
  try {
    auditBytes = await readOutputFile({ outputDir, name: OUTPUT_AUDIT_INPUT_NAME });
  } catch (readFailure) {
    return failure(2, [
      `无法读取审阅过程汇报 audit-input.md：${auditPath}（${describe(readFailure)}）`,
    ]);
  }
  if (auditBytes === null) {
    diagnostics.push(`文件改写：${auditPath} 缺失（audit-input.md 必须仍在输出目录根）`);
  } else {
    files.push({
      name: displayName(OUTPUT_AUDIT_INPUT_NAME),
      path: auditPath,
      digest: versionOf(auditBytes),
    });
    const auditText = auditBytes.toString("utf8").replace(/^\uFEFF/, "");
    const firstHeading = auditText.split(/\r?\n/).find((line) => /^#{1,6}\s+/.test(line)) ?? "";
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
