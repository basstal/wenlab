import fs from "node:fs/promises";
import path from "node:path";
import { getAuditFileNameProblems, invokeDocsAudit } from "../src/core/docs-audit.mjs";
import {
  assert,
  assertEqual,
  cleanupTempProject,
  createTempProject,
  initGit,
  latestSummary,
  repoRoot,
  run,
  writeFile,
} from "./test-support.mjs";

const { project, id } = await createTempProject("wenlab-audit-config");
const output = path.join(repoRoot, ".tmp", "docs-audit", "node-tests", "config", id);
const configPath = path.join(project, ".wenlab", "docs-audit.json");

async function invokeCase(name, scope = path.join(project, "docs")) {
  const code = await invokeDocsAudit({
    gate: "LocalGate",
    path: scope,
    reportDirectory: path.join(output, name),
  });
  const reportRoot = path.join(output, name, "LocalGate");
  return { code, ...(await latestSummary(reportRoot)) };
}

function getStatus(summary, tool) {
  return summary.Results.find((result) => result.Tool === tool)?.Status;
}

try {
  for (const name of [
    "AGENT_RULES.md",
    "User_Guide.md",
    "中文_说明.markdown",
    "_draft_.md",
    "a__b-c.md",
  ]) {
    assertEqual(getAuditFileNameProblems(name).length, 0, `Underscores should be allowed: ${name}`);
  }
  for (const name of [
    "a_.b.md",
    "a_ b.md",
    "a_&b.md",
    "-a_b.md",
    "a_b-.md",
    "a_--b.md",
    "a_b.MD",
  ]) {
    assert(
      getAuditFileNameProblems(name).length > 0,
      `Other file name restrictions must still apply: ${name}`
    );
  }
  console.log("PASS: underscores are allowed while other file name restrictions remain enforced");

  await fs.mkdir(path.join(project, "docs"), { recursive: true });
  await fs.mkdir(path.join(project, ".wenlab"), { recursive: true });
  await initGit(project);
  await writeFile(path.join(project, ".wenlab", "dictionary.txt"), "Readme\nKeep\nNothing\n");
  await writeFile(
    path.join(project, "docs", "readme.md"),
    "# 1. Readme\n\n**Overview**\n\nSee [the code](../src/app.cs).\n"
  );
  await writeFile(path.join(project, "docs", "zh.md"), '# 1. 说明\n\n核心是"友好"。\n');
  await writeFile(path.join(project, "docs", "archive", "old.md"), "# 1. Old\n\nNothing here.\n");

  const none = await invokeCase("none");
  assertEqual(none.code, 1, "Default rules should fail the sample project");
  assertEqual(getStatus(none.summary, "rumdl"), "FAIL", "MD036 should fail without overrides");
  assertEqual(getStatus(none.summary, "lychee-local"), "FAIL", "Missing link should fail");
  assertEqual(getStatus(none.summary, "vale"), "FAIL", "Half-width quotes should fail");
  assert(!none.summary.ProjectConfig.Found, "No project config should be reported as found.");
  assert(!none.diagnosis.includes("MD057"), "MD057 is disabled and must not be reported.");
  assertEqual(getStatus(none.summary, "filenames"), "PASS", "Default file name check should pass.");
  assert(
    none.summary.Files.includes("docs/archive/old.md"),
    "archive must be audited when exclude does not list it"
  );
  console.log("PASS: without .wenlab/docs-audit.json the default rules apply");
  console.log("PASS: archive is audited unless the project exclude list names it");

  const defaultContext = await run(process.execPath, [
    path.join(repoRoot, "src", "context", "get-audit-context.mjs"),
    "-Path",
    path.join(project, "docs"),
  ]);
  assertEqual(defaultContext.code, 0, `Default audit context failed: ${defaultContext.stderr}`);
  const defaultContextJson = JSON.parse(defaultContext.stdout);
  assert(
    defaultContextJson.MarkdownFiles.includes("docs/archive/old.md"),
    "Audit context must include archive when exclude is absent"
  );
  assertEqual(
    defaultContextJson.ExcludePatterns.length,
    0,
    "Audit context must not add a default exclusion"
  );
  assertEqual(
    path.basename(defaultContextJson.Specifications.L1),
    "通用写作规范.md",
    "Audit context must point L1 at the general writing specification"
  );
  assertEqual(
    defaultContextJson.Specifications.L3Project,
    null,
    "Audit context must not require a repository L3 specification"
  );
  assertEqual(
    defaultContextJson.UsesWenlabProjectConvention,
    false,
    "A separate project must not inherit the wenlab project convention"
  );
  const wenlabContext = await run(process.execPath, [
    path.join(repoRoot, "src", "context", "get-audit-context.mjs"),
    "-Path",
    path.join(repoRoot, "docs", "文章类型路由.md"),
  ]);
  assertEqual(wenlabContext.code, 0, `Wenlab audit context failed: ${wenlabContext.stderr}`);
  const wenlabContextJson = JSON.parse(wenlabContext.stdout);
  assertEqual(
    wenlabContextJson.UsesWenlabProjectConvention,
    true,
    "Documents in the wenlab repository must use the wenlab project convention"
  );
  assertEqual(
    wenlabContextJson.Specifications.L3Project,
    null,
    "Archived project convention must not block wenlab audit context"
  );
  assert(
    wenlabContextJson.MarkdownFiles.length > 0,
    "Wenlab context must list markdown files without an L3 specification"
  );
  const syntheticRoot = path.join(project, "synthetic-wenlab");
  const missingSpec = await run(process.execPath, [
    path.join(repoRoot, "src", "context", "get-audit-context.mjs"),
    "-Path",
    path.join(project, "docs"),
    "-WenlabRoot",
    syntheticRoot,
  ]);
  assertEqual(missingSpec.code, 2, "Missing L1 specification should fail");
  assert(
    missingSpec.stderr.includes("pass -WenlabRoot"),
    "Missing L1 should tell the caller to pass -WenlabRoot"
  );
  await writeFile(
    path.join(syntheticRoot, "docs", "rules", "l1", "通用写作规范.md"),
    "# 规范\n\n- **必须**：保留语义。\n"
  );
  const l1Only = await run(process.execPath, [
    path.join(repoRoot, "src", "context", "get-audit-context.mjs"),
    "-Path",
    path.join(project, "docs"),
    "-WenlabRoot",
    syntheticRoot,
  ]);
  assertEqual(l1Only.code, 0, `L1 without L3 should succeed: ${l1Only.stderr}`);
  const l1OnlyJson = JSON.parse(l1Only.stdout);
  assertEqual(l1OnlyJson.Specifications.L3Project, null, "Missing L3 file should be null");
  assert(
    l1OnlyJson.MarkdownFiles.includes("docs/readme.md"),
    "Context must still list markdown files when L3 is absent"
  );
  await writeFile(
    path.join(syntheticRoot, "docs", "rules", "l3", "wenlab项目文档约定.md"),
    "# 约定\n\n- **必须**：任务约束只在当次生效。\n"
  );
  const withL3 = await run(process.execPath, [
    path.join(repoRoot, "src", "context", "get-audit-context.mjs"),
    "-Path",
    path.join(project, "docs"),
    "-WenlabRoot",
    syntheticRoot,
  ]);
  assertEqual(withL3.code, 0, `Existing L3 file should still load: ${withL3.stderr}`);
  assertEqual(
    path.basename(JSON.parse(withL3.stdout).Specifications.L3Project),
    "wenlab项目文档约定.md",
    "Existing L3 file should be reported"
  );
  console.log("PASS: audit context has no built-in archive exclusion");

  const overrides = {
    rumdl: { disable: ["MD036"] },
    lychee: { exclude: ["/src/"] },
    vale: { disable: ["Wenlab.Quotes"] },
  };
  await writeFile(configPath, JSON.stringify(overrides));
  const configured = await invokeCase("configured");
  assertEqual(configured.code, 0, "Overrides should allow the sample project");
  assert(configured.summary.ProjectConfig.Found, "Project config should be reported as found.");
  assert(
    configured.summary.ProjectConfig.RumdlDisable.includes("MD036"),
    "MD036 override was lost."
  );
  assert(
    configured.summary.ProjectConfig.ValeDisable.includes("Wenlab.Quotes"),
    "Vale override was lost."
  );
  assert(configured.diagnosis.includes("MD036"), "Diagnosis omits the MD036 override.");
  assert(configured.diagnosis.includes("/src/"), "Diagnosis omits the lychee exclusion.");
  assert(configured.diagnosis.includes("Wenlab.Quotes"), "Diagnosis omits the Vale override.");
  console.log("PASS: .wenlab/docs-audit.json applies rumdl, lychee and Vale overrides");

  const badNames = [
    "docs/中文 名.md",
    "docs/说明（草稿）.md",
    "docs/a&b.md",
    "docs/AGENTS.md-编写规范.md",
  ];
  const goodNames = [
    "docs/CHANGELOG.md",
    "docs/中文-Guide.md",
    "docs/AGENTS-md-编写规范.md",
    "docs/User_Guide.md",
    "docs/AGENT_RULES.md",
  ];
  for (const name of [...badNames, ...goodNames]) {
    await writeFile(path.join(project, name), "# 1. Notes\n\nNone.\n");
  }
  try {
    const named = await invokeCase("filenames");
    assertEqual(named.code, 1, "Bad file names should fail");
    const nameResult = named.summary.Results.find((result) => result.Tool === "filenames");
    const reported = nameResult.Findings.map((finding) => finding.File).sort();
    assertEqual(reported.join(","), [...badNames].sort().join(","), "File name check mismatch");
    for (const name of badNames) {
      assert(named.diagnosis.includes(name), `Diagnosis omits ${name}.`);
    }
    await writeFile(configPath, JSON.stringify({ ...overrides, fileNames: { enabled: false } }));
    const off = await invokeCase("filenames-off");
    assertEqual(off.code, 0, "Disabling file name checks should pass the sample");
    assert(
      !off.summary.Results.some((result) => result.Tool === "filenames"),
      "fileNames.enabled false should skip the check."
    );
    assert(
      off.diagnosis.includes("文件名检查：未启用"),
      "Diagnosis should show file names disabled."
    );
  } finally {
    for (const name of [...badNames, ...goodNames]) {
      await fs.rm(path.join(project, name), { force: true });
    }
  }
  console.log("PASS: the file name check runs by default and can be disabled");

  const longLineDoc = path.join(project, "docs", "long-line.md");
  const longParagraph =
    "这是一个用于验证机械拆行检查的段落行样例，它整体超过一百个字符必须在句读处被拆开，这句用于触发拆行检查的失败路径，只有足够长才会被报告。".repeat(
      2
    );
  await writeFile(longLineDoc, `# 1. 长行样例\n\n${longParagraph}\n`);
  try {
    await writeFile(configPath, JSON.stringify({ ...overrides }));
    const overflow = await invokeCase("linewrap-overflow");
    assertEqual(overflow.code, 1, "Over-long paragraph line should fail the Gate");
    const wrapResult = overflow.summary.Results.find((result) => result.Tool === "linewrap");
    assertEqual(wrapResult.Status, "FAIL", "linewrap should fail on the over-long paragraph");
    assert(wrapResult.Findings.length > 0, "linewrap should report the over-long paragraph");
    assert(
      wrapResult.Findings.every((finding) => finding.Fixable),
      "Sample paragraph must be mechanically fixable"
    );
    assert(overflow.diagnosis.includes("### 拆行"), "Diagnosis should list the line wrap section.");
    assert(
      overflow.diagnosis.includes("原文与建议拆行"),
      "Diagnosis should include the wrapped suggestion."
    );

    await writeFile(configPath, JSON.stringify({ ...overrides, lineWrap: { enabled: false } }));
    const disabled = await invokeCase("linewrap-disabled");
    assertEqual(disabled.code, 0, "Disabling lineWrap should pass the sample");
    assert(
      !disabled.summary.Results.some((result) => result.Tool === "linewrap"),
      "lineWrap.enabled false should skip the check."
    );
    assert(
      disabled.diagnosis.includes("段落行拆行检查：未启用"),
      "Diagnosis should show the line wrap check disabled."
    );

    await writeFile(configPath, JSON.stringify({ ...overrides, lineWrap: { maxWidth: 200 } }));
    const widened = await invokeCase("linewrap-widened");
    assertEqual(widened.code, 0, "A larger maxWidth should pass the sample");
    assertEqual(
      getStatus(widened.summary, "linewrap"),
      "PASS",
      "linewrap should pass with maxWidth 200"
    );

    await writeFile(configPath, JSON.stringify({ ...overrides, lineWrap: { maxWidth: 60 } }));
    const narrowed = await invokeCase("linewrap-narrowed");
    assertEqual(narrowed.code, 1, "A smaller maxWidth should fail the sample");
    const narrowResult = narrowed.summary.Results.find((result) => result.Tool === "linewrap");
    assertEqual(narrowResult.Status, "FAIL", "linewrap should fail with maxWidth 60");
    assertEqual(
      narrowed.summary.ProjectConfig.LineWrap.MaxWidth,
      60,
      "MaxWidth override was lost."
    );
  } finally {
    await fs.rm(longLineDoc, { force: true });
  }
  console.log("PASS: the line wrap check runs by default, can be disabled and honors maxWidth");

  const exclusionRoot = path.join(project, "docs", "exclusions");
  await writeFile(path.join(exclusionRoot, "keep.md"), "# 1. Keep\n\nNothing here.\n");
  await writeFile(path.join(exclusionRoot, "archive", "old.md"), "# 1. Old\n\nNothing here.\n");
  await writeFile(
    path.join(exclusionRoot, "private", "secret.md"),
    "# 1. Secret\n\nNothing here.\n"
  );
  await writeFile(
    path.join(exclusionRoot, "drafts-a", "draft.md"),
    "# 1. Draft\n\nNothing here.\n"
  );
  await writeFile(
    path.join(exclusionRoot, "notes", "ignored.tmp.md"),
    "# 1. Ignored\n\nNothing here.\n"
  );
  await writeFile(
    path.join(exclusionRoot, "path", "to", "ignored.md"),
    "# 1. Ignored\n\nNothing here.\n"
  );
  await writeFile(
    path.join(exclusionRoot, "path", "to", "keep.md"),
    "# 1. Keep\n\nNothing here.\n"
  );
  await writeFile(
    path.join(exclusionRoot, "generated", "inside.md"),
    "# 1. Generated\n\nNothing here.\n"
  );
  await writeFile(
    configPath,
    JSON.stringify({
      exclude: [
        "archive",
        "private",
        "drafts-*",
        "**/*.tmp.md",
        "docs/exclusions/path/to/ignored.md",
        "docs/exclusions/generated",
      ],
    })
  );
  const excluded = await invokeCase("excluded", exclusionRoot);
  assertEqual(excluded.code, 0, "Excluded sample should pass");
  assertEqual(
    excluded.summary.Files.join(","),
    "docs/exclusions/keep.md,docs/exclusions/path/to/keep.md",
    "Exclude name, path and wildcard rules did not filter the expected files"
  );
  assert(excluded.diagnosis.includes("drafts-*"), "Diagnosis omits configured exclusions.");
  console.log("PASS: exclude entries support names, paths, * and **");

  const directArchive = await invokeCase("direct-archive", path.join(exclusionRoot, "archive"));
  assertEqual(directArchive.code, 0, "Direct archive scope should be audited");
  assertEqual(
    directArchive.summary.Files.join(","),
    "docs/exclusions/archive/old.md",
    "Direct archive scope must override the inherited archive exclusion"
  );
  console.log("PASS: an explicitly selected archive directory is still audited");

  const context = await run(process.execPath, [
    path.join(repoRoot, "src", "context", "get-audit-context.mjs"),
    "-Path",
    exclusionRoot,
  ]);
  assertEqual(context.code, 0, `Audit context failed: ${context.stderr}`);
  const contextJson = JSON.parse(context.stdout);
  assertEqual(
    contextJson.MarkdownFiles.join(","),
    "docs/exclusions/keep.md,docs/exclusions/path/to/keep.md",
    "Audit context did not apply the project exclusions"
  );
  assertEqual(
    contextJson.ExcludePatterns.join(","),
    "archive,private,drafts-*,**/*.tmp.md,docs/exclusions/path/to/ignored.md,docs/exclusions/generated",
    "Audit context did not report the effective exclusions"
  );
  console.log("PASS: audit context applies the same exclusions as the Gate");

  const linkedSource = path.join(output, "linked-source");
  const linkType = process.platform === "win32" ? "junction" : "dir";
  await fs.symlink(path.join(repoRoot, "src"), linkedSource, linkType);
  try {
    const linkedScript = path.join(linkedSource, "context", "get-audit-context.mjs");
    const linkedContext = await run(process.execPath, [linkedScript, "-Path", exclusionRoot]);
    assertEqual(linkedContext.code, 0, `Linked audit context failed: ${linkedContext.stderr}`);
    assert(
      linkedContext.stdout.trim(),
      "Linked audit context must output JSON instead of silently succeeding."
    );
    assertEqual(
      JSON.stringify(JSON.parse(linkedContext.stdout)),
      JSON.stringify(contextJson),
      "Linked and direct audit context results must match"
    );

    const linkedHelp = await run(process.execPath, [linkedScript, "--help"]);
    assertEqual(linkedHelp.code, 0, `Linked help failed: ${linkedHelp.stderr}`);
    assert(linkedHelp.stdout.includes("Usage:"), "Linked help must print usage.");

    const linkedMissing = await run(process.execPath, [
      linkedScript,
      "-Path",
      path.join(output, "missing"),
    ]);
    assertEqual(linkedMissing.code, 2, "Linked CLI must report a missing scope as an error");
    assert(
      linkedMissing.stderr.includes("Path not found:"),
      "Linked CLI must explain the missing scope."
    );
  } finally {
    await fs.unlink(linkedSource);
  }
  console.log(
    `PASS: audit context CLI works through a directory ${linkType === "junction" ? "junction" : "symlink"}`
  );

  const archiveLinkRoot = path.join(project, "docs", "archive-links");
  await writeFile(
    path.join(archiveLinkRoot, "current.md"),
    "# 1. Current\n\nSee [old](history/old.md) and [older](archive/older.md).\n"
  );
  await writeFile(path.join(archiveLinkRoot, "history", "old.md"), "# 1. Old\n\nNothing here.\n");
  await writeFile(
    path.join(archiveLinkRoot, "archive", "older.md"),
    "# 1. Older\n\nNothing here.\n"
  );
  const archiveExclude = ["history", "archive"];
  const linkTargets = (summary) => summary.ArchiveLinks.map((link) => link.Target).join(",");

  await writeFile(configPath, JSON.stringify({ exclude: archiveExclude }));
  const unnamedArchive = await invokeCase("archive-links-unnamed", archiveLinkRoot);
  assertEqual(unnamedArchive.code, 0, "Unnamed archive link sample should pass");
  assert(
    unnamedArchive.summary.ProjectConfig.ArchiveLinks.Enabled,
    "Archive links should default to enabled."
  );
  assertEqual(unnamedArchive.summary.ArchiveLinks.length, 0, "No archive name must not list links");
  assert(!unnamedArchive.summary.ArchiveLinksScanned, "No archive name must not scan links.");
  assert(
    unnamedArchive.diagnosis.includes("未指定 `archiveLinks.directoryNames`"),
    "Diagnosis should say no archive directory name is configured."
  );
  console.log("PASS: archive links are not identified without archiveLinks.directoryNames");

  await writeFile(
    configPath,
    JSON.stringify({ exclude: archiveExclude, archiveLinks: { directoryNames: ["History"] } })
  );
  const namedArchive = await invokeCase("archive-links-named", archiveLinkRoot);
  assertEqual(namedArchive.code, 0, "Named archive link sample should pass");
  assertEqual(
    linkTargets(namedArchive.summary),
    "history/old.md",
    "Configured archive directory name"
  );
  assert(
    namedArchive.diagnosis.includes("history/old.md"),
    "Diagnosis omits the configured archive link."
  );
  assert(
    namedArchive.diagnosis.includes("History"),
    "Diagnosis omits the configured archive name."
  );
  console.log("PASS: archiveLinks.directoryNames selects the archive directories");

  await writeFile(
    configPath,
    JSON.stringify({
      exclude: archiveExclude,
      archiveLinks: { enabled: false, directoryNames: ["history"] },
    })
  );
  const offArchive = await invokeCase("archive-links-off", archiveLinkRoot);
  assertEqual(offArchive.code, 0, "Disabled archive link sample should pass");
  assertEqual(
    offArchive.summary.ArchiveLinks.length,
    0,
    "Disabled archive check must not list links"
  );
  assert(!offArchive.summary.ArchiveLinksScanned, "Disabled archive check must not scan links.");
  assert(
    offArchive.diagnosis.includes("归档链接检查：未启用"),
    "Diagnosis should show archive links disabled."
  );
  assertEqual(
    offArchive.summary.Files.join(","),
    "docs/archive-links/current.md",
    "Disabling the archive link check must not change exclude rules"
  );
  console.log("PASS: archiveLinks.enabled false skips the scan without changing exclude rules");
  await fs.rm(archiveLinkRoot, { recursive: true, force: true });

  const invalidConfigs = [
    '{ "rumdl": { "disable": ["NOPE"] } }',
    '{ "prettier": {} }',
    '{ "lychee": { "exclude": ["("] } }',
    "{ not json",
    '{ "vale": { "disable": ["Wenlab.Nope"] } }',
    '{ "vale": { "disable": ["MD036"] } }',
    '{ "fileNames": { "enabled": "yes" } }',
    '{ "fileNames": { "other": true } }',
    '{ "archiveLinks": { "enabled": "yes" } }',
    '{ "archiveLinks": { "other": true } }',
    '{ "archiveLinks": { "directoryNames": "archive" } }',
    '{ "archiveLinks": { "directoryNames": [] } }',
    '{ "archiveLinks": { "directoryNames": ["docs/archive"] } }',
    '{ "archiveLinks": { "directoryNames": [".."] } }',
    '{ "lineWrap": { "enabled": "yes" } }',
    '{ "lineWrap": { "maxWidth": 0 } }',
    '{ "lineWrap": { "maxWidth": "100" } }',
    '{ "lineWrap": { "other": true } }',
    '{ "exclude": "archive" }',
    '{ "exclude": [""] }',
    '{ "exclude": ["C:/outside"] }',
    '{ "exclude": ["docs/../outside"] }',
  ];
  for (let index = 0; index < invalidConfigs.length; index += 1) {
    await writeFile(configPath, invalidConfigs[index]);
    const invalid = await invokeCase(`invalid-${index + 1}`);
    assertEqual(invalid.code, 2, `Invalid config did not fail closed: ${invalidConfigs[index]}`);
    const orchestrator = invalid.summary.Results.find((result) => result.Tool === "orchestrator");
    assert(
      orchestrator?.Message?.includes("project audit config"),
      `Invalid config message is missing: ${invalidConfigs[index]}`
    );
  }
  console.log("PASS: invalid .wenlab/docs-audit.json values return ERROR");
} finally {
  await cleanupTempProject(project, "wenlab-audit-config", id);
}

console.log("Project config tests PASS.");
