import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {
  assert,
  assertEqual,
  cleanupTempProject,
  createTempProject,
  initGit,
  repoRoot,
  run,
  writeFile,
} from "./test-support.mjs";

const initCommand = path.join(repoRoot, "src", "init.mjs");
const initProducts = [".wenlab/l3.yaml", ".wenlab/docs-audit.yaml", ".wenlab/dictionary.txt"];
const initProductNames = initProducts.map((rel) => path.basename(rel));

function outputText(result) {
  return `${result.stdout}\n${result.stderr}`;
}

function normalized(text) {
  let value = String(text).replace(/\\+/g, "/");
  if (process.platform === "win32") {
    value = value.toLowerCase();
  }
  return value;
}

function mentions(text, fragment) {
  return normalized(text).includes(normalized(fragment));
}

async function fileExists(target) {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}

async function fileHash(target) {
  try {
    return createHash("sha256")
      .update(await fs.readFile(target))
      .digest("hex");
  } catch {
    return null;
  }
}

async function runInit(cwd) {
  return await run(process.execPath, [initCommand], { cwd });
}

const createdProjects = [];
async function makeProject(prefix) {
  const { project, id } = await createTempProject(prefix);
  createdProjects.push({ project, prefix, id });
  return project;
}

async function assertProductsCreated(project, result) {
  assertEqual(result.code, 0, `init must exit 0: ${outputText(result)}`);
  for (let index = 0; index < initProducts.length; index += 1) {
    const rel = initProducts[index];
    assert(
      await fileExists(path.join(project, ...rel.split("/"))),
      `init must create ${rel} at the worktree root`
    );
    assert(
      mentions(outputText(result), initProductNames[index]),
      `init output must reference the created or preserved file ${rel}`
    );
  }
}

async function captureHashes(project) {
  const hashes = {};
  for (const rel of initProducts) {
    hashes[rel] = await fileHash(path.join(project, ...rel.split("/")));
  }
  return hashes;
}

async function assertHashesUnchanged(project, previous) {
  for (const rel of initProducts) {
    assertEqual(
      await fileHash(path.join(project, ...rel.split("/"))),
      previous[rel],
      `re-run must not change ${rel}`
    );
  }
}

try {
  // 全新仓库：从根目录运行，全部产物创建并列出。
  const fresh = await makeProject("wenlab-init-fresh");
  await initGit(fresh);
  await assertProductsCreated(fresh, await runInit(fresh));
  const freshHashes = await captureHashes(fresh);
  console.log("PASS: init creates all products from the repository root");

  // 重跑哈希不变：第二次运行保留全部文件，输出仍列出产物。
  await assertProductsCreated(fresh, await runInit(fresh));
  await assertHashesUnchanged(fresh, freshHashes);
  console.log("PASS: re-running init from the root changes no product bytes");

  // 子目录运行：产物仍落在工作树根目录，重跑字节不变。
  const subdir = await makeProject("wenlab-init-subdir");
  await initGit(subdir);
  const nested = path.join(subdir, "docs", "posts");
  await fs.mkdir(nested, { recursive: true });
  await assertProductsCreated(subdir, await runInit(nested));
  assert(
    !(await fileExists(path.join(nested, ".wenlab"))),
    "init from a subdirectory must write products at the worktree root, not under the subdirectory"
  );
  const subdirHashes = await captureHashes(subdir);
  await assertProductsCreated(subdir, await runInit(nested));
  await assertHashesUnchanged(subdir, subdirHashes);
  console.log(
    "PASS: init from a subdirectory targets the worktree root and re-runs are byte-stable"
  );

  // 旧 JSON：原样保留，仍补齐缺失的 YAML 模板。
  const legacy = await makeProject("wenlab-init-legacy-json");
  await initGit(legacy);
  const legacyJsonPath = path.join(legacy, ".wenlab", "docs-audit.json");
  await writeFile(legacyJsonPath, '{"exclude":["docs"]}\n');
  const legacyJsonHash = await fileHash(legacyJsonPath);
  await assertProductsCreated(legacy, await runInit(legacy));
  assertEqual(
    await fileHash(legacyJsonPath),
    legacyJsonHash,
    "legacy JSON must be preserved byte-for-byte"
  );
  console.log("PASS: legacy JSON is preserved while the missing YAML products are completed");

  // 已有自定义文件：逐字节保留，只补齐缺失产物。
  const custom = await makeProject("wenlab-init-custom");
  await initGit(custom);
  const customDictPath = path.join(custom, ".wenlab", "dictionary.txt");
  const customYamlPath = path.join(custom, ".wenlab", "docs-audit.yaml");
  await writeFile(customDictPath, "CustomWordBeta\nCustomWordAlpha\n");
  await writeFile(customYamlPath, "exclude: [docs]\n");
  const customDictHash = await fileHash(customDictPath);
  const customYamlHash = await fileHash(customYamlPath);
  await assertProductsCreated(custom, await runInit(custom));
  assertEqual(
    await fileHash(customDictPath),
    customDictHash,
    "existing dictionary.txt must be preserved byte-for-byte"
  );
  assertEqual(
    await fileHash(customYamlPath),
    customYamlHash,
    "existing docs-audit.yaml must be preserved byte-for-byte"
  );
  console.log("PASS: existing custom products are preserved byte-for-byte");

  // 按需补齐：已有文件不变，只创建缺失产物。
  const incremental = await makeProject("wenlab-init-incremental");
  await initGit(incremental);
  const incL3Path = path.join(incremental, ".wenlab", "l3.yaml");
  const incDictPath = path.join(incremental, ".wenlab", "dictionary.txt");
  await writeFile(incL3Path, "{}  # 自定义 L3 指针\n");
  await writeFile(incDictPath, "AlreadyTagged\n");
  const incL3Hash = await fileHash(incL3Path);
  const incDictHash = await fileHash(incDictPath);
  await assertProductsCreated(incremental, await runInit(incremental));
  assertEqual(await fileHash(incL3Path), incL3Hash, "existing l3.yaml must be preserved");
  assertEqual(
    await fileHash(incDictPath),
    incDictHash,
    "existing dictionary.txt must be preserved"
  );
  assert(
    await fileExists(path.join(incremental, ".wenlab", "docs-audit.yaml")),
    "missing docs-audit.yaml must be created on demand"
  );
  console.log("PASS: init completes only the missing products and preserves the existing ones");

  // 无 Git 工作树：退出码非零并说明原因。
  const notGit = await makeProject("wenlab-init-not-git");
  const noGitResult = await runInit(notGit);
  assert(noGitResult.code !== 0, "init outside a Git work tree must exit non-zero");
  const noGitOutput = outputText(noGitResult);
  assert(noGitOutput.trim(), "init outside a Git work tree must explain the failure");
  assert(
    /git|工作树|仓库/i.test(noGitOutput),
    "init outside a Git work tree must mention the missing work tree"
  );
  console.log("PASS: init outside a Git work tree fails with an explanation");

  // 路径冲突：文件占用 .wenlab 位置时退出码非零、指出路径并保留该文件。
  const occupied = await makeProject("wenlab-init-occupied");
  await initGit(occupied);
  const occupiedPath = path.join(occupied, ".wenlab");
  await writeFile(occupiedPath, "plain file occupying .wenlab\n");
  const occupiedHash = await fileHash(occupiedPath);
  const occupiedResult = await runInit(occupied);
  assert(occupiedResult.code !== 0, "init must exit non-zero when a file occupies .wenlab");
  assert(
    mentions(outputText(occupiedResult), ".wenlab"),
    "init must identify the occupied .wenlab path in its failure output"
  );
  assertEqual(
    await fileHash(occupiedPath),
    occupiedHash,
    "the file occupying .wenlab must be preserved"
  );
  console.log("PASS: a file occupying .wenlab fails init, points at the path and stays untouched");

  // 部分失败后重跑：被占用的产物使运行非零，其余产物仍创建并列出，修复后重跑补齐。
  const partial = await makeProject("wenlab-init-partial");
  await initGit(partial);
  const partialYamlPath = path.join(partial, ".wenlab", "docs-audit.yaml");
  const partialDictPath = path.join(partial, ".wenlab", "dictionary.txt");
  await writeFile(path.join(partial, ".wenlab", "l3.yaml", "blocked.txt"), "occupied\n");
  const partialResult = await runInit(partial);
  assert(partialResult.code !== 0, "init must exit non-zero when a product path is blocked");
  assert(
    mentions(outputText(partialResult), "l3.yaml"),
    "init must identify the blocked product path in its failure output"
  );
  assert(
    await fileExists(partialYamlPath),
    "init must still complete the unblocked docs-audit.yaml"
  );
  assert(
    await fileExists(partialDictPath),
    "init must still complete the unblocked dictionary.txt"
  );
  const partialYamlHash = await fileHash(partialYamlPath);
  const partialDictHash = await fileHash(partialDictPath);
  assert(partialYamlHash && partialDictHash, "completed products must be readable after failure");
  const partialOutput = outputText(partialResult);
  assert(
    mentions(partialOutput, "docs-audit.yaml") && mentions(partialOutput, "dictionary.txt"),
    "init must list the products it completed before failing"
  );
  await fs.rm(path.join(partial, ".wenlab", "l3.yaml"), { recursive: true, force: true });
  await assertProductsCreated(partial, await runInit(partial));
  assert(
    await fileExists(path.join(partial, ".wenlab", "l3.yaml")),
    "re-run after removing the conflict must create the previously blocked product"
  );
  assertEqual(
    await fileHash(partialYamlPath),
    partialYamlHash,
    "re-run must preserve the already completed docs-audit.yaml"
  );
  assertEqual(
    await fileHash(partialDictPath),
    partialDictHash,
    "re-run must preserve the already completed dictionary.txt"
  );
  console.log(
    "PASS: a blocked product fails the run, completed products are listed, and a re-run finishes"
  );

  // 外部目录联接：.wenlab 指向仓库外目录时仍写入真实目标，重跑字节不变。
  const linkType = process.platform === "win32" ? "junction" : "dir";
  const linked = await makeProject("wenlab-init-linked");
  await initGit(linked);
  const linkTarget = await makeProject("wenlab-init-link-target");
  await fs.mkdir(linkTarget, { recursive: true });
  await fs.symlink(linkTarget, path.join(linked, ".wenlab"), linkType);
  await assertProductsCreated(linked, await runInit(linked));
  for (const rel of initProducts) {
    const name = rel.split("/").at(-1);
    // The junction maps <repo>/.wenlab to the external directory itself, so the
    // product lands directly at <linkTarget>/<name>. Reading it back through
    // the junction path must return the identical real-target bytes.
    assertEqual(
      await fileHash(path.join(linkTarget, name)),
      await fileHash(path.join(linked, ...rel.split("/"))),
      `products must be written through the external ${linkType} at ${rel}`
    );
  }
  const linkedHashes = await captureHashes(linked);
  await assertProductsCreated(linked, await runInit(linked));
  await assertHashesUnchanged(linked, linkedHashes);
  console.log(
    `PASS: init writes through an external directory ${linkType} and re-runs are byte-stable`
  );

  // 源模板为 wenlab 仓库 .wenlab/：新建产物必须与本仓库 .wenlab/ 同名源文件逐字节一致。
  const sourced = await makeProject("wenlab-init-wenlab-source");
  await initGit(sourced);
  await assertProductsCreated(sourced, await runInit(sourced));
  for (const rel of initProducts) {
    const name = rel.split("/").at(-1);
    const sourceHash = await fileHash(path.join(repoRoot, ".wenlab", name));
    assert(sourceHash, `wenlab .wenlab/${name} must exist and be readable as the init source`);
    assertEqual(
      await fileHash(path.join(sourced, ...rel.split("/"))),
      sourceHash,
      `init-created ${rel} must be byte-identical to the wenlab .wenlab/${name} source`
    );
  }
  console.log("PASS: init-created products are byte-identical to the wenlab .wenlab/ sources");

  // 源缺失硬失败：临时复制工具仓库的 src/、.wenlab/ 与 templates/，删掉 .wenlab/l3.yaml 后，
  // 用复制出的 init 初始化新仓库；必须非零退出、点名缺失源并要求先提供模板，且不得回退 templates/init/。
  const toolCopy = await makeProject("wenlab-init-tool-mini");
  await fs.cp(path.join(repoRoot, "src"), path.join(toolCopy, "src"), { recursive: true });
  await fs.cp(path.join(repoRoot, "templates"), path.join(toolCopy, "templates"), {
    recursive: true,
  });
  await fs.cp(path.join(repoRoot, ".wenlab"), path.join(toolCopy, ".wenlab"), { recursive: true });
  await fs.rm(path.join(toolCopy, ".wenlab", "l3.yaml"), { force: true });
  const missingSource = await makeProject("wenlab-init-missing-source");
  await initGit(missingSource);
  const missingResult = await run(process.execPath, [path.join(toolCopy, "src", "init.mjs")], {
    cwd: missingSource,
  });
  const missingOutput = outputText(missingResult);
  assert(
    missingResult.code !== 0,
    "init must exit non-zero when the .wenlab/l3.yaml source is missing"
  );
  assert(
    mentions(missingOutput, "初始化未完成"),
    "init output must state that initialization is incomplete"
  );
  assert(
    mentions(missingOutput, ".wenlab/l3.yaml"),
    "init output must name the missing .wenlab/l3.yaml source path"
  );
  assert(
    mentions(missingOutput, "提供"),
    "init output must require providing the missing template first"
  );
  assert(
    !(await fileExists(path.join(missingSource, ".wenlab", "l3.yaml"))),
    "init must not fall back to templates/init/ when the .wenlab source is missing"
  );
  console.log(
    "PASS: a missing .wenlab/ source hard-fails init without falling back to templates/init/"
  );
} finally {
  for (const { project, prefix, id } of createdProjects) {
    await cleanupTempProject(project, prefix, id);
  }
}

console.log("Init regression tests PASS.");
