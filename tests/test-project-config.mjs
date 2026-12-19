import fs from "node:fs/promises";
import path from "node:path";
import { getAuditFileNameProblems, invokeDocsAudit } from "../src/core/docs-audit.mjs";
import { stringify } from "yaml";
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
const configPath = path.join(project, ".wenlab", "docs-audit.yaml");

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
  console.log("PASS: without .wenlab/docs-audit.yaml the default rules apply");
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
  assert(
    Array.isArray(defaultContextJson.Specifications.L1) &&
      defaultContextJson.Specifications.L1.length === 0,
    "Without -ArticleType the audit context must report an empty L1 array"
  );
  assertEqual(
    defaultContextJson.Specifications.L2,
    null,
    "Without -ArticleType the audit context must report a null L2"
  );
  assert(
    !Object.hasOwn(defaultContextJson.Specifications, "L3Project"),
    "The fixed Specifications.L3Project field must be removed from the audit context"
  );
  assert(
    Array.isArray(defaultContextJson.ProjectL3) &&
      defaultContextJson.ProjectL3.length === defaultContextJson.MarkdownFiles.length,
    "Audit context must report one project L3 result per reviewed document"
  );
  for (let index = 0; index < defaultContextJson.MarkdownFiles.length; index += 1) {
    const file = defaultContextJson.MarkdownFiles[index];
    const entry = defaultContextJson.ProjectL3[index];
    assertEqual(entry.Path, file, "Project L3 path must match the review list path");
    assertEqual(
      entry.DocumentPath.toLowerCase(),
      path.join(project, file).toLowerCase(),
      "Project L3 must associate the absolute document path with the review list"
    );
    assertEqual(
      entry.ProjectRoot.toLowerCase(),
      path.resolve(project).toLowerCase(),
      "ProjectRoot must be the document's Git work tree root"
    );
    assertEqual(
      entry.ConfigPath.toLowerCase(),
      path.join(project, ".wenlab", "l3.yaml").toLowerCase(),
      "ConfigPath must name the L3 config lookup path"
    );
    assertEqual(
      entry.Status,
      "not-configured",
      "A repository without .wenlab/l3.yaml must leave its documents not configured"
    );
    assertEqual(entry.SpecificationPath, null, "No specification applies when not configured");
    assertEqual(entry.Diagnostic, null, "Not configured must not carry a diagnostic");
  }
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
    wenlabContextJson.ProjectL3[0]?.Status,
    "unmatched",
    "T017 起 wenlab 仓库已启用项目 L3（.wenlab/l3.yaml 含 specification 与 include）；docs/文章类型路由.md 不在 include 模式内，Status 应为 unmatched"
  );
  assertEqual(
    wenlabContextJson.ProjectL3[0]?.SpecificationPath,
    null,
    "Unmatched documents must have no L3 specification (SpecificationPath stays null)"
  );
  assert(
    !Object.hasOwn(wenlabContextJson.Specifications, "L3Project"),
    "Wenlab audit context must not carry the removed L3Project field"
  );
  assertEqual(
    wenlabContextJson.ProjectL3[0]?.DocumentPath.toLowerCase(),
    path.join(repoRoot, "docs", "文章类型路由.md").toLowerCase(),
    "A file-scoped context must associate the single document absolute path"
  );
  assert(
    wenlabContextJson.MarkdownFiles.length > 0,
    "Wenlab context must list markdown files without an L3 specification"
  );
  const syntheticRoot = path.join(project, "synthetic-wenlab");
  const missingRoute = await run(process.execPath, [
    path.join(repoRoot, "src", "context", "get-audit-context.mjs"),
    "-Path",
    path.join(project, "docs"),
    "-WenlabRoot",
    syntheticRoot,
  ]);
  assertEqual(
    missingRoute.code,
    2,
    "A -WenlabRoot without docs/文章类型路由.md should fail closed"
  );
  assert(
    missingRoute.stderr.includes("pass -WenlabRoot"),
    "A missing article type route must tell the caller to pass -WenlabRoot"
  );
  await writeFile(
    path.join(syntheticRoot, "docs", "文章类型路由.md"),
    [
      "# 文章类型路由",
      "",
      "# L1",
      "",
      "| 文章类型 | L1 规范 |",
      "| --- | --- |",
      "| README.md | [通用写作规范](rules/l1/通用写作规范.md) |",
      "",
      "# L2",
      "",
      "| 文章类型 | L2 规范 |",
      "| --- | --- |",
      "| README.md | 无 |",
      "",
    ].join("\n")
  );
  await writeFile(
    path.join(syntheticRoot, "docs", "rules", "l1", "通用写作规范.md"),
    "# 规范\n\n- **必须**：保留语义。\n"
  );
  const noType = await run(process.execPath, [
    path.join(repoRoot, "src", "context", "get-audit-context.mjs"),
    "-Path",
    path.join(project, "docs"),
    "-WenlabRoot",
    syntheticRoot,
  ]);
  assertEqual(
    noType.code,
    0,
    `A synthetic -WenlabRoot without -ArticleType should succeed: ${noType.stderr}`
  );
  const noTypeJson = JSON.parse(noType.stdout);
  assert(
    Array.isArray(noTypeJson.Specifications.L1) && noTypeJson.Specifications.L1.length === 0,
    "Without -ArticleType the audit context must report an empty L1 array"
  );
  assertEqual(noTypeJson.Specifications.L2, null, "Without -ArticleType L2 must be null");
  assert(
    !Object.hasOwn(noTypeJson.Specifications, "L3Project"),
    "An L1-only context must not leave the removed L3Project field"
  );
  assert(
    Array.isArray(noTypeJson.ProjectL3) &&
      noTypeJson.ProjectL3.length === noTypeJson.MarkdownFiles.length,
    "L1-only context must still report one project L3 result per document"
  );
  assert(
    noTypeJson.MarkdownFiles.includes("docs/readme.md"),
    "Context must still list markdown files when no L3 pointer exists"
  );
  console.log("PASS: audit context has no built-in archive exclusion");

  // ---- Project L3 context regression (T010) ----

  const contextCli = path.join(repoRoot, "src", "context", "get-audit-context.mjs");
  const runContext = async (args) => await run(process.execPath, [contextCli, ...args]);
  const findByPath = (json, relative) => json.ProjectL3.find((entry) => entry.Path === relative);
  const writeL3 = (root, data) =>
    writeFile(
      path.join(root, ".wenlab", "l3.yaml"),
      typeof data === "string" ? data : stringify(data)
    );

  // Two repositories with the same relative paths but independent L3 pointers.
  const { project: l3A, id: l3AId } = await createTempProject("wenlab-l3-project-a");
  const { project: l3B, id: l3BId } = await createTempProject("wenlab-l3-project-b");
  try {
    for (const root of [l3A, l3B]) {
      await fs.mkdir(path.join(root, "docs", "posts"), { recursive: true });
      await initGit(root);
      await writeFile(path.join(root, "docs", "posts", "example.md"), "# 1. Example\n\nNone.\n");
      await writeFile(path.join(root, "docs", "other.md"), "# 1. Other\n\nNone.\n");
      await writeFile(path.join(root, "docs", "writing-rules.md"), "# 写作规范\n\nNone.\n");
      await writeL3(root, {
        specification: "docs/writing-rules.md",
        include: ["docs/posts/**/*.md"],
      });
    }
    const isolationA = JSON.parse((await runContext(["-Path", path.join(l3A, "docs")])).stdout);
    const isolationB = JSON.parse((await runContext(["-Path", path.join(l3B, "docs")])).stdout);
    const aExample = findByPath(isolationA, "docs/posts/example.md");
    const bExample = findByPath(isolationB, "docs/posts/example.md");
    assertEqual(aExample.Status, "matched", "A matching document must report matched");
    assertEqual(
      aExample.SpecificationPath.toLowerCase(),
      path.join(l3A, "docs", "writing-rules.md").toLowerCase(),
      "Repository A documents must use repository A's specification"
    );
    assertEqual(
      bExample.SpecificationPath.toLowerCase(),
      path.join(l3B, "docs", "writing-rules.md").toLowerCase(),
      "Repository B documents must use repository B's specification"
    );
    assert(
      aExample.SpecificationPath !== bExample.SpecificationPath,
      "Two repositories must not share a specification path"
    );
    assertEqual(
      findByPath(isolationA, "docs/other.md").Status,
      "unmatched",
      "A non-matching document must be unmatched"
    );
    assertEqual(
      findByPath(isolationA, "docs/writing-rules.md").Status,
      "unmatched",
      "The specification itself is unmatched unless a pattern names it"
    );
    assertEqual(
      aExample.DocumentPath.toLowerCase(),
      path.join(l3A, "docs", "posts", "example.md").toLowerCase(),
      "Cross-repository review must associate the reviewed document's absolute path"
    );
    console.log(
      "PASS: project L3 is isolated per repository and honours the matched/unmatched split"
    );

    // Several overlapping patterns must still yield one result per document.
    await writeL3(l3B, {
      specification: "docs/writing-rules.md",
      include: ["docs/posts/**/*.md", "docs/**/example.md", "docs/**/posts/*.md"],
    });
    const multiHit = JSON.parse((await runContext(["-Path", path.join(l3B, "docs")])).stdout);
    assertEqual(
      multiHit.ProjectL3.filter((entry) => entry.Path === "docs/posts/example.md").length,
      1,
      "A document must be reported exactly once even when several patterns match"
    );
    assertEqual(
      findByPath(multiHit, "docs/posts/example.md").Status,
      "matched",
      "A multi-pattern hit must remain matched"
    );
    assertEqual(
      findByPath(multiHit, "docs/posts/example.md").SpecificationPath.toLowerCase(),
      path.join(l3B, "docs", "writing-rules.md").toLowerCase(),
      "A multi-pattern hit must still reference the single specification"
    );
    console.log("PASS: overlapping patterns report one match and one specification per document");

    // A planned document whose parent directories do not exist yet.
    const plannedNew = path.join(l3B, "docs", "posts", "new", "page.md");
    const singleNew = JSON.parse((await runContext(["-DocumentPath", plannedNew])).stdout);
    assertEqual(singleNew.ProjectL3.length, 1, "A single-document entry must have one result");
    const newEntry = singleNew.ProjectL3[0];
    assertEqual(
      newEntry.Status,
      "matched",
      "A planned file under a matching pattern must be matched"
    );
    assertEqual(
      newEntry.DocumentPath.toLowerCase(),
      plannedNew.toLowerCase(),
      "The planned file's absolute path must be reported"
    );
    assertEqual(
      newEntry.Path,
      "docs/posts/new/page.md",
      "The planned file must use a repository-relative path"
    );
    assertEqual(
      newEntry.ProjectRoot.toLowerCase(),
      path.resolve(l3B).toLowerCase(),
      "A planned file must resolve to the Git work tree found from its nearest existing parent"
    );
    assertEqual(
      newEntry.SpecificationPath.toLowerCase(),
      path.join(l3B, "docs", "writing-rules.md").toLowerCase(),
      "A planned file must reference the specification from the very start"
    );
    assertEqual(
      singleNew.MarkdownFiles.join(","),
      "docs/posts/new/page.md",
      "A single-document entry lists its planned path"
    );
    console.log(
      "PASS: -DocumentPath routes a not-yet-created file to the planned repository context"
    );

    const plannedOther = path.join(l3B, "docs", "other-new.md");
    const singleOther = JSON.parse((await runContext(["-DocumentPath", plannedOther])).stdout);
    assertEqual(
      singleOther.ProjectL3[0].Status,
      "unmatched",
      "A planned file outside every pattern must be unmatched"
    );
    const bothFlags = await runContext([
      "-Path",
      path.join(l3B, "docs"),
      "-DocumentPath",
      plannedNew,
    ]);
    assertEqual(bothFlags.code, 2, "-Path and -DocumentPath must be mutually exclusive");
    assert(
      bothFlags.stderr.includes("mutually exclusive"),
      "Mutually exclusive options must be called out"
    );
    console.log(
      "PASS: -Path and -DocumentPath are mutually exclusive and unmatched plans stay unmatched"
    );

    // Pattern matching rules: case-insensitive * and full-segment **, dot-prefixed hidden segments.
    const hiddenChecks = [
      {
        patterns: ["docs/POSTS/*.MD"],
        target: "docs/posts/example.md",
        status: "matched",
        expect: "case-insensitive matching",
      },
      {
        patterns: ["docs/posts/*.md"],
        target: "docs/posts/.draft.md",
        status: "unmatched",
        expect: "a bare * must not match a hidden file",
      },
      {
        patterns: ["docs/posts/.*.md"],
        target: "docs/posts/.draft.md",
        status: "matched",
        expect: "an explicit dot must match a hidden file",
      },
      {
        patterns: ["docs/**/*.md"],
        target: "docs/visible/note.md",
        status: "matched",
        expect: "** must cross ordinary directories",
      },
      {
        patterns: ["docs/**/*.md"],
        target: "docs/.hidden-dir/note.md",
        status: "unmatched",
        expect: "** must not cross a hidden directory without an explicit dot",
      },
      {
        patterns: ["docs/**/.*/note.md"],
        target: "docs/.hidden-dir/note.md",
        status: "matched",
        expect: "an explicit dotted segment must reach a hidden directory",
      },
    ];
    for (const probe of hiddenChecks) {
      await writeL3(l3B, { specification: "docs/writing-rules.md", include: probe.patterns });
      const probeJson = JSON.parse(
        (await runContext(["-DocumentPath", path.join(l3B, probe.target)])).stdout
      );
      assertEqual(probeJson.ProjectL3[0].Status, probe.status, probe.expect);
    }
    console.log("PASS: * and ** are case-insensitive and hidden segments need an explicit dot");

    // An empty mapping counts as not configured.
    await writeL3(l3B, "{}");
    const emptyL3 = JSON.parse((await runContext(["-Path", path.join(l3B, "docs")])).stdout);
    assertEqual(
      emptyL3.ProjectL3.length,
      emptyL3.MarkdownFiles.length,
      "An empty L3 mapping still reports one result per document"
    );
    for (const entry of emptyL3.ProjectL3) {
      assertEqual(entry.Status, "not-configured", "An empty L3 mapping must be not configured");
      assertEqual(
        entry.SpecificationPath,
        null,
        "No specification applies for an empty L3 mapping"
      );
      assertEqual(entry.Diagnostic, null, "Not configured from an empty mapping has no diagnostic");
    }
    console.log("PASS: an empty .wenlab/l3.yaml mapping leaves every document not configured");

    // Invalid pointers must mark every document of the repository as error.
    const invalidPointerConfigs = [
      { name: "unknown-key", source: { unexpected: true } },
      { name: "spec-not-string", source: { specification: 42, include: ["docs/**/*.md"] } },
      {
        name: "include-not-array",
        source: { specification: "docs/writing-rules.md", include: "docs" },
      },
      { name: "include-empty", source: { specification: "docs/writing-rules.md", include: [] } },
      { name: "missing-include", source: { specification: "docs/writing-rules.md" } },
      { name: "missing-specification", source: { include: ["docs/**/*.md"] } },
      {
        name: "spec-absolute",
        source: { specification: "/docs/writing-rules.md", include: ["docs/**/*.md"] },
      },
      {
        name: "spec-drive",
        source: { specification: "C:/docs/writing-rules.md", include: ["docs/**/*.md"] },
      },
      {
        name: "spec-parent-jump",
        source: { specification: "../docs/writing-rules.md", include: ["docs/**/*.md"] },
      },
      {
        name: "spec-empty-segment",
        source: { specification: "docs//writing-rules.md", include: ["docs/**/*.md"] },
      },
      {
        name: "spec-glob",
        source: { specification: "docs/writing-rules?.md", include: ["docs/**/*.md"] },
      },
      {
        name: "include-absolute",
        source: { specification: "docs/writing-rules.md", include: ["/docs/**/*.md"] },
      },
      {
        name: "include-parent-jump",
        source: { specification: "docs/writing-rules.md", include: ["docs/../*.md"] },
      },
      {
        name: "include-empty-segment",
        source: { specification: "docs/writing-rules.md", include: ["docs//*.md"] },
      },
      {
        name: "include-embedded-doublestar",
        source: { specification: "docs/writing-rules.md", include: ["docs/a**.md"] },
      },
      {
        name: "include-question",
        source: { specification: "docs/writing-rules.md", include: ["docs/a?b.md"] },
      },
      {
        name: "include-brackets",
        source: { specification: "docs/writing-rules.md", include: ["docs/[ab].md"] },
      },
      {
        name: "include-braces",
        source: { specification: "docs/writing-rules.md", include: ["docs/{a,b}.md"] },
      },
      {
        name: "include-non-string",
        source: { specification: "docs/writing-rules.md", include: [5] },
      },
      {
        name: "yaml-multi-document",
        source: "---\nspecification: docs/writing-rules.md\n---\ninclude:\n  - docs/**/*.md\n",
      },
    ];
    for (const invalido of invalidPointerConfigs) {
      await writeL3(l3B, invalido.source);
      const invalidJson = JSON.parse((await runContext(["-Path", path.join(l3B, "docs")])).stdout);
      assertEqual(
        invalidJson.ProjectL3.length,
        invalidJson.MarkdownFiles.length,
        `Invalid L3 pointer ${invalido.name} must still report one result per document`
      );
      for (const entry of invalidJson.ProjectL3) {
        assertEqual(
          entry.Status,
          "error",
          `Invalid L3 pointer ${invalido.name} must mark every affected document as error`
        );
        assert(entry.Diagnostic, `Invalid L3 pointer ${invalido.name} must carry a diagnostic`);
        assertEqual(
          entry.ConfigPath.toLowerCase(),
          path.join(l3B, ".wenlab", "l3.yaml").toLowerCase(),
          `Invalid L3 pointer ${invalido.name} must name the config lookup path`
        );
        assert(
          entry.Diagnostic.Reason,
          `Invalid L3 pointer ${invalido.name} must explain the reason`
        );
      }
    }
    console.log("PASS: invalid L3 pointers report per-document errors with diagnostics");

    // A readable specification is only required for matched documents.
    await writeL3(l3B, {
      specification: "docs/does-not-exist.md",
      include: ["docs/posts/**/*.md"],
    });
    const missingSpecStatus = JSON.parse(
      (await runContext(["-Path", path.join(l3B, "docs")])).stdout
    );
    const missingSpecHit = findByPath(missingSpecStatus, "docs/posts/example.md");
    assertEqual(
      missingSpecHit.Status,
      "error",
      "A matched document needs its specification to be readable"
    );
    assertEqual(
      missingSpecHit.Diagnostic.Field,
      "specification",
      "A missing specification must be diagnosed by field"
    );
    assert(
      missingSpecHit.Diagnostic.Reason.includes("does not exist"),
      "A missing specification must say the file does not exist"
    );
    assertEqual(
      findByPath(missingSpecStatus, "docs/other.md").Status,
      "unmatched",
      "Unmatched documents must stay unmatched even when the specification is missing"
    );
    console.log("PASS: a missing specification affects only matched documents");

    // A specification that resolves outside the repository via a junction is out of bounds.
    const outsideContents = path.join(output, "l3-junction-outside");
    await fs.mkdir(outsideContents, { recursive: true });
    await writeFile(path.join(outsideContents, "spec.md"), "# 规范\n\nNone.\n");
    await fs.symlink(
      outsideContents,
      path.join(l3B, "specs"),
      process.platform === "win32" ? "junction" : "dir"
    );
    try {
      await writeL3(l3B, {
        specification: "specs/spec.md",
        include: ["docs/posts/**/*.md"],
      });
      const outOfBounds = JSON.parse((await runContext(["-Path", path.join(l3B, "docs")])).stdout);
      assertEqual(
        findByPath(outOfBounds, "docs/posts/example.md").Status,
        "error",
        "A specification resolving outside the repository must be an error"
      );
      assert(
        findByPath(outOfBounds, "docs/posts/example.md").Diagnostic.Reason.includes("outside"),
        "An out-of-bounds specification must state the boundary problem"
      );
      assertEqual(
        findByPath(outOfBounds, "docs/writing-rules.md").Status,
        "unmatched",
        "Unmatched documents stay unmatched when the matched specification is out of bounds"
      );
    } finally {
      await fs.unlink(path.join(l3B, "specs"));
    }
    console.log(
      "PASS: a specification escaping the repository through a junction is out of bounds"
    );
  } finally {
    await cleanupTempProject(l3A, "wenlab-l3-project-a", l3AId);
    await cleanupTempProject(l3B, "wenlab-l3-project-b", l3BId);
  }

  // A nested Git work tree inside a recursive scope uses its own pointer.
  const { project: outerRepo, id: outerId } = await createTempProject("wenlab-l3-outer");
  try {
    await fs.mkdir(path.join(outerRepo, "docs", "blog"), { recursive: true });
    await initGit(outerRepo);
    await initGit(path.join(outerRepo, "docs", "blog"));
    await writeFile(path.join(outerRepo, "docs", "top.md"), "# 1. Top\n\nNone.\n");
    await writeFile(path.join(outerRepo, "docs", "blog", "post.md"), "# 1. Post\n\nNone.\n");
    await writeFile(path.join(outerRepo, "docs", "spec-outer.md"), "# 规范\n\nNone.\n");
    await writeFile(path.join(outerRepo, "docs", "blog", "spec-inner.md"), "# 规范\n\nNone.\n");
    await writeL3(outerRepo, {
      specification: "docs/spec-outer.md",
      include: ["docs/**/*.md"],
    });
    await writeL3(path.join(outerRepo, "docs", "blog"), {
      specification: "spec-inner.md",
      include: ["**/*.md"],
    });
    const nested = JSON.parse((await runContext(["-Path", path.join(outerRepo, "docs")])).stdout);
    assert(
      nested.MarkdownFiles.includes("docs/blog/post.md"),
      "A recursive scope must enumerate the nested work tree files"
    );
    const outerTop = findByPath(nested, "docs/top.md");
    assertEqual(outerTop.Status, "matched", "An outer document must match the outer pointer");
    assertEqual(
      outerTop.ProjectRoot.toLowerCase(),
      path.resolve(outerRepo).toLowerCase(),
      "An outer document must use the outer work tree root"
    );
    assertEqual(
      outerTop.SpecificationPath.toLowerCase(),
      path.join(outerRepo, "docs", "spec-outer.md").toLowerCase(),
      "An outer document must use the outer specification"
    );
    const findDoc = (json, absolute) =>
      json.ProjectL3.find((entry) => entry.DocumentPath.toLowerCase() === absolute.toLowerCase());
    const innerPost = findDoc(nested, path.join(outerRepo, "docs", "blog", "post.md"));
    assertEqual(
      innerPost.Path,
      "post.md",
      "A nested work tree document must use a path relative to its own work tree"
    );
    assertEqual(
      innerPost.Status,
      "matched",
      "A nested work tree document must match its own pointer"
    );
    assertEqual(
      innerPost.ProjectRoot.toLowerCase(),
      path.resolve(outerRepo, "docs", "blog").toLowerCase(),
      "A nested work tree document must use the nested work tree root"
    );
    assertEqual(
      innerPost.SpecificationPath.toLowerCase(),
      path.join(outerRepo, "docs", "blog", "spec-inner.md").toLowerCase(),
      "A nested work tree document must use the nested specification"
    );
    assertEqual(
      innerPost.DocumentPath.toLowerCase(),
      path.join(outerRepo, "docs", "blog", "post.md").toLowerCase(),
      "A nested work tree document must keep its absolute review-list path"
    );
    console.log("PASS: a nested work tree inside a recursive scope uses its own L3 pointer");
  } finally {
    await cleanupTempProject(outerRepo, "wenlab-l3-outer", outerId);
  }

  // A repository whose .wenlab directory is a junction to an outside directory.
  const { project: junctionRepo, id: junctionId } = await createTempProject(
    "wenlab-l3-config-junction"
  );
  const junctionContents = path.join(output, "l3-config-junction-outside");
  try {
    await fs.mkdir(path.join(junctionRepo, "docs"), { recursive: true });
    await initGit(junctionRepo);
    await writeFile(path.join(junctionRepo, "docs", "note.md"), "# 1. Note\n\nNone.\n");
    await fs.mkdir(junctionContents, { recursive: true });
    await writeFile(
      path.join(junctionContents, "l3.yaml"),
      stringify({ specification: "docs/note.md", include: ["docs/**/*.md"] })
    );
    await fs.symlink(
      junctionContents,
      path.join(junctionRepo, ".wenlab"),
      process.platform === "win32" ? "junction" : "dir"
    );
    const junctionJson = JSON.parse(
      (await runContext(["-Path", path.join(junctionRepo, "docs")])).stdout
    );
    assertEqual(
      junctionJson.ProjectL3[0].Status,
      "error",
      "A configuration resolving outside the repository must be an error"
    );
    assertEqual(
      junctionJson.ProjectL3[0].Diagnostic.Path.toLowerCase(),
      path.join(junctionRepo, ".wenlab", "l3.yaml").toLowerCase(),
      "The configuration diagnostic must name the lookup path"
    );
    assertEqual(
      junctionJson.ProjectL3[0].Diagnostic.Field,
      "config",
      "A configuration boundary problem must be diagnosed as a config error"
    );
    console.log("PASS: an L3 config escaping the repository through a junction is out of bounds");
  } finally {
    await cleanupTempProject(junctionRepo, "wenlab-l3-config-junction", junctionId);
  }

  // Without a Git work tree there is no L3 configuration source.
  const { project: plainRepo, id: plainId } = await createTempProject("wenlab-l3-plain");
  try {
    await fs.mkdir(path.join(plainRepo, "notes"), { recursive: true });
    const plainDoc = path.join(plainRepo, "notes", "draft.md");
    const plainJson = JSON.parse((await runContext(["-DocumentPath", plainDoc])).stdout);
    assertEqual(
      plainJson.ProjectL3[0].Status,
      "not-configured",
      "No Git work tree means no L3 configuration"
    );
    assertEqual(
      plainJson.ProjectL3[0].ProjectRoot,
      null,
      "No Git work tree must report a null project root"
    );
    assertEqual(
      plainJson.ProjectL3[0].ConfigPath,
      null,
      "No Git work tree must report a null config path"
    );
    assertEqual(
      plainJson.ProjectL3[0].Path,
      "draft.md",
      "No Git work tree must use the context root for Path"
    );
  } finally {
    await cleanupTempProject(plainRepo, "wenlab-l3-plain", plainId);
  }
  console.log("PASS: project L3 context regression scenarios");

  // ---- Multi-L1 routing context regression (T002) ----
  // Synthetic wenlab roots live under the routeProject temp directory and are
  // removed by the inner finally; they never touch src/ or docs/.

  const multiL1Rules = "# 规范\n\n- **必须**：保留语义。\n";
  const { project: routeProject, id: routeId } = await createTempProject("wenlab-multi-l1-routes");
  try {
    const writeRouteDoc = (root, route) =>
      writeFile(path.join(root, "docs", "文章类型路由.md"), route);
    const routeContext = (root, args) => runContext(["-WenlabRoot", root, ...args]);
    const expectedAbs = (root, ...segments) => path.join(root, "docs", ...segments).toLowerCase();

    // Scenario A: a fully valid route with multi-L1, single-L1, zero-L1 and
    // L1-only rows so each -ArticleType lookup can succeed.
    const scenarioA = path.join(routeProject, "scenario-a");
    const scenarioADocs = path.join(scenarioA, "docs");
    await writeFile(
      path.join(scenarioADocs, "rules", "l1", "通用写作规范.md"),
      multiL1Rules
    );
    await writeFile(
      path.join(scenarioADocs, "rules", "l1", "当前有效文档写作规范.md"),
      multiL1Rules
    );
    await writeFile(
      path.join(scenarioADocs, "rules", "l2", "READMEmd写作规范.md"),
      multiL1Rules
    );
    await writeFile(
      path.join(scenarioADocs, "rules", "l2", "剪藏写作规范.md"),
      multiL1Rules
    );
    await writeFile(path.join(scenarioA, "样例.md"), "# 1. 样例\n\nNone.\n");
    await writeFile(path.join(scenarioA, "剪藏样例.md"), "# 1. 剪藏样例\n\nNone.\n");
    await writeRouteDoc(
      scenarioA,
      [
        "# 文章类型路由",
        "",
        "# L1",
        "",
        "| 文章类型 | L1 规范 |",
        "| --- | --- |",
        "| README.md | [通用写作规范](rules/l1/通用写作规范.md)<br>[当前有效文档写作规范](rules/l1/当前有效文档写作规范.md) |",
        "| 剪藏 | [通用写作规范](rules/l1/通用写作规范.md) |",
        "| SKILL.md、Agent Skill | 无 |",
        "| 项目计划、项目设计文档 | 无 |",
        "| 投资分析 | [通用写作规范](rules/l1/通用写作规范.md) |",
        "",
        "# L2",
        "",
        "| 文章类型 | L2 规范 |",
        "| --- | --- |",
        "| README.md | [README.md 写作规范](rules/l2/READMEmd写作规范.md) |",
        "| 剪藏 | [剪藏写作规范](rules/l2/剪藏写作规范.md) |",
        "| SKILL.md、Agent Skill | 无 |",
        "| 项目计划、项目设计文档 | 无 |",
        "| 投资分析 | 无 |",
        "",
      ].join("\n")
    );

    const readme = await routeContext(scenarioA, [
      "-Path",
      scenarioADocs,
      "-ArticleType",
      "README.md",
    ]);
    assertEqual(readme.code, 0, `README multi-L1 context failed: ${readme.stderr}`);
    const readmeJson = JSON.parse(readme.stdout);
    assert(
      Array.isArray(readmeJson.Specifications.L1) && readmeJson.Specifications.L1.length === 2,
      "README.md must resolve to a two-element L1 array"
    );
    assertEqual(
      readmeJson.Specifications.L1.map((entry) => entry.toLowerCase()).join("|"),
      [
        expectedAbs(scenarioA, "rules", "l1", "通用写作规范.md"),
        expectedAbs(scenarioA, "rules", "l1", "当前有效文档写作规范.md"),
      ].join("|"),
      "L1 array must preserve the top-to-bottom route declaration order"
    );
    assertEqual(
      readmeJson.Specifications.L2.toLowerCase(),
      expectedAbs(scenarioA, "rules", "l2", "READMEmd写作规范.md"),
      "README.md must resolve its L2 specification"
    );
    console.log(
      "PASS: a two-link L1 cell resolves to an ordered absolute path array with its L2"
    );

    const clip = await routeContext(scenarioA, [
      "-DocumentPath",
      path.join(scenarioA, "剪藏样例.md"),
      "-ArticleType",
      "剪藏",
    ]);
    assertEqual(clip.code, 0, `剪藏 single-L1 context failed: ${clip.stderr}`);
    const clipJson = JSON.parse(clip.stdout);
    assertEqual(
      clipJson.Specifications.L1.map((entry) => entry.toLowerCase()).join("|"),
      expectedAbs(scenarioA, "rules", "l1", "通用写作规范.md"),
      "剪藏 must resolve to a single-element L1 array holding the general specification"
    );
    assertEqual(
      clipJson.Specifications.L2.toLowerCase(),
      expectedAbs(scenarioA, "rules", "l2", "剪藏写作规范.md"),
      "剪藏 must resolve its L2 specification"
    );
    console.log("PASS: a single-link L1 cell resolves to a one-element array via -DocumentPath");

    for (const typeName of ["项目计划、项目设计文档", "项目计划", "Agent Skill"]) {
      const noneCase = await routeContext(scenarioA, [
        "-DocumentPath",
        path.join(scenarioA, "样例.md"),
        "-ArticleType",
        typeName,
      ]);
      assertEqual(noneCase.code, 0, `${typeName} zero-L1 context failed: ${noneCase.stderr}`);
      const noneJson = JSON.parse(noneCase.stdout);
      assert(
        Array.isArray(noneJson.Specifications.L1) && noneJson.Specifications.L1.length === 0,
        `${typeName} must resolve to an empty L1 array`
      );
      assertEqual(noneJson.Specifications.L2, null, `${typeName} must resolve to a null L2`);
    }
    console.log("PASS: zero-L1 article types match by full row and by 顿号-separated alias");

    const l1OnlyCase = await routeContext(scenarioA, [
      "-Path",
      scenarioADocs,
      "-ArticleType",
      "投资分析",
    ]);
    assertEqual(l1OnlyCase.code, 0, `投资分析 L1-only context failed: ${l1OnlyCase.stderr}`);
    const l1OnlyJson = JSON.parse(l1OnlyCase.stdout);
    assertEqual(
      l1OnlyJson.Specifications.L1.map((entry) => entry.toLowerCase()).join("|"),
      expectedAbs(scenarioA, "rules", "l1", "通用写作规范.md"),
      "投资分析 must resolve its single L1 when the route has no L2"
    );
    assertEqual(
      l1OnlyJson.Specifications.L2,
      null,
      "投资分析 must report a null L2 when the route declares none"
    );
    console.log("PASS: a route with L1 but no L2 resolves L1 and reports a null L2");

    const unknown = await routeContext(scenarioA, [
      "-DocumentPath",
      path.join(scenarioA, "样例.md"),
      "-ArticleType",
      "不存在的类型",
    ]);
    assertEqual(unknown.code, 2, "An unknown -ArticleType must fail closed");
    assert(
      unknown.stderr.includes("不存在的类型"),
      "An unknown -ArticleType error must name the unknown type"
    );
    console.log("PASS: an unknown -ArticleType exits non-zero and names the unknown type");

    // Invalid L1 cells must fail closed per FR-001 instead of falling back.
    const invalidCells = [
      {
        id: "comma-ideographic",
        name: "顿号串联",
        type: "技术踩坑",
        cell: "[a](rules/l1/a.md)、[b](rules/l1/b.md)",
      },
      {
        id: "comma-ascii",
        name: "逗号串联",
        type: "运维实践与实践记录",
        cell: "[a](rules/l1/a.md), [b](rules/l1/b.md)",
      },
      {
        id: "list-prefix",
        name: "无序列表符号",
        type: "游戏攻略、游戏内容实录",
        cell: "- [a](rules/l1/a.md)",
      },
      {
        id: "none-mixed",
        name: "「无」与链接混写",
        type: "工具说明",
        cell: "无<br>[a](rules/l1/a.md)",
      },
      {
        id: "plain-text",
        name: "纯文本",
        type: "参数留档与状态快照",
        cell: "通用写作规范",
      },
    ];
    for (const invalid of invalidCells) {
      const root = path.join(routeProject, `scenario-invalid-${invalid.id}`);
      await writeFile(path.join(root, "docs", "rules", "l1", "a.md"), multiL1Rules);
      await writeFile(path.join(root, "docs", "rules", "l1", "b.md"), multiL1Rules);
      await writeFile(path.join(root, "样例.md"), "# 1. 样例\n\nNone.\n");
      await writeRouteDoc(
        root,
        [
          "# 文章类型路由",
          "",
          "# L1",
          "",
          "| 文章类型 | L1 规范 |",
          "| --- | --- |",
          `| ${invalid.type} | ${invalid.cell} |`,
          "",
          "# L2",
          "",
          "| 文章类型 | L2 规范 |",
          "| --- | --- |",
          `| ${invalid.type} | 无 |`,
          "",
        ].join("\n")
      );
      const invalidCase = await routeContext(root, [
        "-DocumentPath",
        path.join(root, "样例.md"),
        "-ArticleType",
        invalid.type,
      ]);
      assertEqual(invalidCase.code, 2, `${invalid.name} L1 cell must fail closed`);
      assert(
        invalidCase.stderr.includes(invalid.type),
        `${invalid.name} L1 cell error must name the article type`
      );
      console.log(`PASS: an invalid L1 cell (${invalid.name}) exits non-zero without fallback`);
    }

    // Unreadable or missing specification targets must fail closed with type and reason.
    const missingTargets = [
      {
        id: "missing-l1",
        name: "missing L1 target",
        type: "译文",
        l1: "[译文写作规范](rules/l1/不存在的规范.md)",
        l2: "无",
        needGeneral: false,
      },
      {
        id: "missing-l2",
        name: "missing L2 target",
        type: "排查记录",
        l1: "[通用写作规范](rules/l1/通用写作规范.md)",
        l2: "[网格写作规范](rules/l2/不存在的规范.md)",
        needGeneral: true,
      },
    ];
    for (const missing of missingTargets) {
      const root = path.join(routeProject, `scenario-missing-${missing.id}`);
      if (missing.needGeneral) {
        await writeFile(
          path.join(root, "docs", "rules", "l1", "通用写作规范.md"),
          multiL1Rules
        );
      }
      await writeFile(path.join(root, "样例.md"), "# 1. 样例\n\nNone.\n");
      await writeRouteDoc(
        root,
        [
          "# 文章类型路由",
          "",
          "# L1",
          "",
          "| 文章类型 | L1 规范 |",
          "| --- | --- |",
          `| ${missing.type} | ${missing.l1} |`,
          "",
          "# L2",
          "",
          "| 文章类型 | L2 规范 |",
          "| --- | --- |",
          `| ${missing.type} | ${missing.l2} |`,
          "",
        ].join("\n")
      );
      const missingCase = await routeContext(root, [
        "-DocumentPath",
        path.join(root, "样例.md"),
        "-ArticleType",
        missing.type,
      ]);
      assertEqual(missingCase.code, 2, `${missing.name} must fail closed`);
      assert(
        missingCase.stderr.includes(missing.type),
        `${missing.name} error must name the article type`
      );
      assert(
        /does not exist|not found|不存在|缺失|不可读/i.test(missingCase.stderr),
        `${missing.name} error must explain the failure reason`
      );
      console.log(`PASS: a ${missing.name} fails non-zero with the type and reason`);
    }
  } finally {
    await cleanupTempProject(routeProject, "wenlab-multi-l1-routes", routeId);
  }

  await writeFile(configPath, "{}\n");
  const emptyYaml = await invokeCase("empty-yaml");
  assertEqual(emptyYaml.code, 1, "An empty YAML config must keep the default rules");
  assert(emptyYaml.summary.ProjectConfig.Found, "An empty YAML file must be reported as found.");
  assertEqual(emptyYaml.summary.ProjectConfig.Exclude.length, 0, "Exclude default must apply.");
  assertEqual(
    emptyYaml.summary.ProjectConfig.RumdlDisable.length,
    0,
    "rumdl.disable default must apply."
  );
  assertEqual(
    emptyYaml.summary.ProjectConfig.LycheeExclude.length,
    0,
    "lychee.exclude default must apply."
  );
  assertEqual(
    emptyYaml.summary.ProjectConfig.ValeDisable.length,
    0,
    "vale.disable default must apply."
  );
  assertEqual(
    emptyYaml.summary.ProjectConfig.FileNames,
    true,
    "fileNames.enabled default must apply."
  );
  assertEqual(
    emptyYaml.summary.ProjectConfig.LineWrap.MaxWidth,
    100,
    "lineWrap.maxWidth default must apply."
  );
  assertEqual(
    emptyYaml.summary.ProjectConfig.ArchiveLinks.DirectoryNames.length,
    0,
    "archiveLinks.directoryNames default must apply."
  );
  console.log("PASS: an empty YAML config keeps the defaults and is still reported as found");

  const overrides = {
    rumdl: { disable: ["MD036"] },
    lychee: { exclude: ["/src/"] },
    vale: { disable: ["Wenlab.Quotes"] },
  };
  await writeFile(configPath, stringify(overrides));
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
  console.log("PASS: .wenlab/docs-audit.yaml applies rumdl, lychee and Vale overrides");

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
    await writeFile(configPath, stringify({ ...overrides, fileNames: { enabled: false } }));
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
    await writeFile(configPath, stringify({ ...overrides }));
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

    await writeFile(configPath, stringify({ ...overrides, lineWrap: { enabled: false } }));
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

    await writeFile(configPath, stringify({ ...overrides, lineWrap: { maxWidth: 200 } }));
    const widened = await invokeCase("linewrap-widened");
    assertEqual(widened.code, 0, "A larger maxWidth should pass the sample");
    assertEqual(
      getStatus(widened.summary, "linewrap"),
      "PASS",
      "linewrap should pass with maxWidth 200"
    );

    await writeFile(configPath, stringify({ ...overrides, lineWrap: { maxWidth: 60 } }));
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
    stringify({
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

  await writeFile(configPath, stringify({ exclude: archiveExclude }));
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
    stringify({ exclude: archiveExclude, archiveLinks: { directoryNames: ["History"] } })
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
    stringify({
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
    "rumdl:\n  disable:\n    - NOPE",
    "prettier: {}",
    "lychee:\n  exclude:\n    - (",
    "exclude: [docs",
    "vale:\n  disable:\n    - Wenlab.Nope",
    "vale:\n  disable:\n    - MD036",
    'fileNames:\n  enabled: "yes"',
    "fileNames:\n  other: true",
    'archiveLinks:\n  enabled: "yes"',
    "archiveLinks:\n  other: true",
    "archiveLinks:\n  directoryNames: archive",
    "archiveLinks:\n  directoryNames: []",
    "archiveLinks:\n  directoryNames:\n    - docs/archive",
    "archiveLinks:\n  directoryNames:\n    - ..",
    'lineWrap:\n  enabled: "yes"',
    "lineWrap:\n  maxWidth: 0",
    'lineWrap:\n  maxWidth: "100"',
    "lineWrap:\n  other: true",
    "exclude: archive",
    "exclude:\n  - ''",
    "exclude:\n  - C:/outside",
    "exclude:\n  - docs/../outside",
    "exclude:\n  - docs\nexclude:\n  - specs",
    "exclude: !wenlab\n  - docs",
    "exclude:\n  - &name docs\n  - *name",
    "---\nexclude:\n  - docs\n---\nexclude:\n  - specs\n",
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
  console.log("PASS: invalid .wenlab/docs-audit.yaml values return ERROR");

  const { project: legacyProject, id: legacyId } = await createTempProject("wenlab-legacy-config");
  const legacyJsonConfig = path.join(legacyProject, ".wenlab", "docs-audit.json");
  const legacyYamlConfig = path.join(legacyProject, ".wenlab", "docs-audit.yaml");
  try {
    await fs.mkdir(path.join(legacyProject, "docs"), { recursive: true });
    await fs.mkdir(path.join(legacyProject, ".wenlab"), { recursive: true });
    await initGit(legacyProject);
    await writeFile(
      path.join(legacyProject, "docs", "readme.md"),
      "# 1. Readme\n\n**Overview**\n\nSee [the code](../src/app.cs).\n"
    );

    await writeFile(legacyJsonConfig, JSON.stringify({ exclude: ["docs"] }));
    const legacyOnly = await invokeCase("legacy-json-only", path.join(legacyProject, "docs"));
    assertEqual(legacyOnly.code, 1, "A lone legacy JSON config must not change the default rules");
    assert(
      !legacyOnly.summary.ProjectConfig.Found,
      "A lone legacy JSON config must not be reported as found."
    );
    assert(
      legacyOnly.summary.Files.some((file) => file === "docs/readme.md"),
      "The legacy JSON exclude list must not filter the sample project."
    );
    console.log("PASS: a lone legacy JSON config is ignored and the default rules apply");

    await writeFile(legacyJsonConfig, "{ not json");
    const legacyInvalid = await invokeCase("legacy-json-invalid", path.join(legacyProject, "docs"));
    assertEqual(
      legacyInvalid.code,
      1,
      "Invalid legacy JSON content must not change the audit result"
    );
    assert(
      !legacyInvalid.summary.ProjectConfig.Found,
      "Invalid legacy JSON content must not be reported as found."
    );
    console.log("PASS: invalid legacy JSON content is ignored");

    await writeFile(
      legacyYamlConfig,
      stringify({
        rumdl: { disable: ["MD036"] },
        lychee: { exclude: ["/src/"] },
        vale: { disable: ["Wenlab.Quotes"] },
      })
    );
    const legacyBoth = await invokeCase("legacy-json-and-yaml", path.join(legacyProject, "docs"));
    assertEqual(legacyBoth.code, 0, "The YAML config should take effect beside legacy JSON");
    assert(legacyBoth.summary.ProjectConfig.Found, "The YAML config should be reported as found.");
    assert(
      legacyBoth.summary.ProjectConfig.RumdlDisable.includes("MD036"),
      "The YAML override beside legacy JSON was lost."
    );
    assertEqual(legacyBoth.code, 0, "Invalid legacy JSON content must not affect the YAML result");
    console.log("PASS: YAML takes effect beside an invalid legacy JSON file");
  } finally {
    await cleanupTempProject(legacyProject, "wenlab-legacy-config", legacyId);
  }
} finally {
  await cleanupTempProject(project, "wenlab-audit-config", id);
}

console.log("Project config tests PASS.");
