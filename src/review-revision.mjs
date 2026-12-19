import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { locateWorktreeRoot } from "./core/git-worktree.mjs";
import { readOutputPointer } from "./review/evidence-batch.mjs";
import { fieldValue, scanReviewMarkdown } from "./review/evidence-markdown.mjs";
import { extractDocumentPath, isRequiredRevision } from "./review/evidence-reconcile.mjs";
import { readBatchContext } from "./review/evidence-audit-input.mjs";
import {
  OUTPUT_MANUAL_EDITS_NAME,
  OUTPUT_REVISION_BASELINE_NAME,
  OUTPUT_WORK_NAME,
  readOutputFile,
  versionOf,
  writeOutputFile,
} from "./review/evidence-store.mjs";
import { formatValidateResult, validateWorkingDraft } from "./review/evidence-workflow.mjs";

const DIFF_OPTIONS = [
  "--no-ext-diff",
  "--no-textconv",
  "--no-color",
  "--no-renames",
  "--binary",
  "--full-index",
  "--src-prefix=a/",
  "--dst-prefix=b/",
];

function git(root, args, { index, input } = {}) {
  try {
    return execFileSync("git", ["--literal-pathspecs", ...args], {
      cwd: root,
      env: index ? { ...process.env, GIT_INDEX_FILE: index } : process.env,
      input,
      stdio: ["pipe", "pipe", "pipe"],
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (error) {
    throw new Error(
      `git ${args[0]} 失败：${error.stderr?.toString("utf8").trim() || error.message}`,
      {
        cause: error,
      }
    );
  }
}

function listPaths(root, args) {
  return git(root, args).toString("utf8").split("\0").filter(Boolean);
}

function revisionItems(work, root) {
  return scanReviewMarkdown(work.toString("utf8").replace(/^\uFEFF/, ""))
    .items.filter((item) =>
      isRequiredRevision(fieldValue(item, "人工复核"), fieldValue(item, "人工说明"))
    )
    .map((item) => {
      const locations = fieldValue(item, "位置");
      const documents = [
        ...new Set(
          locations
            .split(/\r?\n/)
            .map((line) => extractDocumentPath(line, root))
            .filter(Boolean)
        ),
      ];
      if (documents.length === 0) {
        throw new Error(`必改项缺少目标文档：${item.ref}`);
      }
      return { itemId: fieldValue(item, "审阅条目标识"), title: item.ref, documents };
    });
}

function assertTrackedDocuments(root, tree, documents) {
  if (documents.length === 0) {
    return;
  }
  const tracked = new Set(
    listPaths(root, ["ls-tree", "-z", tree, "--", ...documents])
      .filter((entry) => /^100(?:644|755) blob /u.test(entry))
      .map((entry) => entry.slice(entry.indexOf("\t") + 1))
  );
  for (const document of documents) {
    if (
      path.isAbsolute(document) ||
      !/\.markdown$|\.md$/iu.test(document) ||
      document.split("/").some((part) => part === "." || part === "..") ||
      !tracked.has(document)
    ) {
      throw new Error(`目标须为已跟踪的普通 Markdown 文件：${document}`);
    }
  }
}

async function withIndex(root, outputDir, parent, action) {
  const directory = await fs.mkdtemp(path.join(outputDir, "batch", "revision-index-"));
  const index = path.join(directory, "index");
  try {
    git(root, ["read-tree", parent], { index });
    return await action(index);
  } finally {
    await fs.rm(index, { force: true });
    await fs.rmdir(directory);
  }
}

function writeTree(root, index) {
  return git(root, ["write-tree"], { index }).toString("utf8").trim();
}

function applyPatch(root, index, patch, options = []) {
  if (patch.length > 0) {
    git(root, ["apply", "--cached", "--binary", "--whitespace=nowarn", ...options, "-"], {
      index,
      input: patch,
    });
  }
}

function worktreeTree(root, index, documents) {
  if (documents.length > 0) {
    git(root, ["add", "-A", "--", ...documents], { index });
  }
  const tree = writeTree(root, index);
  assertTrackedDocuments(root, tree, documents);
  return tree;
}

function diff(root, before, after, documents, options = []) {
  return documents.length === 0
    ? Buffer.alloc(0)
    : git(root, ["diff", ...DIFF_OPTIONS, ...options, before, after, "--", ...documents]);
}

function changedPaths(root, before, after) {
  return listPaths(root, ["diff", "--no-renames", "--name-only", "-z", before, after, "--"]);
}

function checkRequired(items, changed) {
  for (const item of items) {
    if (!changed.includes(item.documents[0])) {
      throw new Error(`必改项的首个目标文档没有差异：${item.title}（${item.documents[0]}）`);
    }
  }
}

async function requiredOutput(outputDir, name) {
  const bytes = await readOutputFile({ outputDir, name });
  if (bytes === null) {
    throw new Error(`批次产物缺失：${name}`);
  }
  return bytes;
}

async function runRevision(command, commit) {
  const { root } = await locateWorktreeRoot(process.cwd());
  if (!root) {
    throw new Error("请在被审 Git 工作树内运行修订证据命令");
  }
  const pointer = await readOutputPointer(root);
  if (!pointer.ok) {
    throw new Error(pointer.reason);
  }
  const { outputDir } = pointer;
  const checked = await validateWorkingDraft({ startDirectory: root });
  if (checked.exitCode !== 0) {
    throw new Error(formatValidateResult(checked));
  }
  const work = await requiredOutput(outputDir, OUTPUT_WORK_NAME);
  if (versionOf(work) !== checked.digest) {
    throw new Error("工作稿在校验期间发生变化，请重跑");
  }
  const items = revisionItems(work, root);
  const documents = [...new Set(items.flatMap((item) => item.documents))];
  const head = git(root, ["rev-parse", "HEAD"]).toString("utf8").trim();
  const contextData = await readBatchContext(outputDir);
  const reviewCommit = String(
    contextData?.reviewCommit || contextData?.target?.auditedVersion?.commit || ""
  ).trim();
  const resolvedParent = git(root, ["rev-parse", reviewCommit || "HEAD"])
    .toString("utf8")
    .trim();
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(resolvedParent)) {
    throw new Error("审阅上下文缺少可解析的复核 SHA");
  }
  const plan = { parent: resolvedParent, workDigest: checked.digest, items };
  const save = (name, data) => writeOutputFile({ outputDir, name, data });

  if (command !== "verify" && head !== plan.parent) {
    throw new Error("当前 HEAD 已偏离复核 SHA，请核对批次");
  }
  assertTrackedDocuments(root, plan.parent, documents);

  if (command === "start") {
    if (
      documents.length > 0 &&
      git(root, ["status", "--porcelain=v1", "--untracked-files=all", "--", ...documents]).length >
        0
    ) {
      throw new Error("目标文档已有未提交修改，无法区分原有改动和本轮修订");
    }
    if ((await readOutputFile({ outputDir, name: OUTPUT_REVISION_BASELINE_NAME })) !== null) {
      throw new Error("修订基线已冻结，请进入人工确认阶段");
    }
    return { outputDir, ...plan, documents };
  }

  return withIndex(root, outputDir, plan.parent, async (index) => {
    if (command === "baseline") {
      const tree = worktreeTree(root, index, documents);
      const changed = changedPaths(root, plan.parent, tree);
      checkRequired(items, changed);
      const result = await save(
        OUTPUT_REVISION_BASELINE_NAME,
        diff(root, plan.parent, tree, documents)
      );
      return { outputDir, baseline: result.path, documents: changed };
    }

    applyPatch(root, index, await requiredOutput(outputDir, OUTPUT_REVISION_BASELINE_NAME));
    const baselineTree = writeTree(root, index);
    if (command === "compare") {
      const tree = worktreeTree(root, index, documents);
      const changed = changedPaths(root, plan.parent, tree);
      const manual = await save(
        OUTPUT_MANUAL_EDITS_NAME,
        diff(root, baselineTree, tree, documents, ["--unified=0"])
      );
      return {
        outputDir,
        parent: plan.parent,
        manualDiff: manual.path,
        manualDocuments: changedPaths(root, baselineTree, tree),
        documents: changed,
        missingRequired: items.filter((item) => !changed.includes(item.documents[0])),
        items,
      };
    }

    applyPatch(root, index, await requiredOutput(outputDir, OUTPUT_MANUAL_EDITS_NAME), [
      "--unidiff-zero",
    ]);
    const confirmedTree = writeTree(root, index);
    const parents = git(root, ["rev-list", "--parents", "-n", "1", commit])
      .toString("utf8")
      .trim()
      .split(" ");
    checkRequired(items, changedPaths(root, plan.parent, confirmedTree));
    if (
      head !== commit ||
      parents.length !== 2 ||
      parents[1] !== plan.parent ||
      changedPaths(root, confirmedTree, commit).length > 0 ||
      items.length === 0
    ) {
      throw new Error("提交与人工确认版本不一致，或不是基于复核 SHA 的单父提交");
    }
    return { outputDir, commit };
  });
}

const [command, commit, ...extra] = process.argv.slice(2);
try {
  if (
    extra.length > 0 ||
    (!["start", "baseline", "compare"].includes(command) && command !== "verify") ||
    (command === "verify"
      ? !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(commit ?? "")
      : commit !== undefined)
  ) {
    throw new Error(
      "用法：node src/review-revision.mjs <start|baseline|compare|verify> [verify 所需完整提交 SHA]"
    );
  }
  console.log(JSON.stringify(await runRevision(command, commit), null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
