import fs from "node:fs/promises";
import path from "node:path";
import {
  discoverAuditScope,
  getAuditFileBatches,
  invokeDocsAudit,
} from "../src/core/docs-audit.mjs";
import {
  createRuntime,
  defaultResolveExecutable,
  runProcessReal,
} from "../src/core/audit-runtime.mjs";
import { getLineWrapFindings } from "../src/core/line-wrap.mjs";
import {
  assert,
  assertEqual,
  cleanupTempProject,
  createTempProject,
  initGit,
  latestSummary,
  repoRoot,
  run,
  testReportPath,
  writeFile,
} from "./test-support.mjs";

const valeAlert = {
  Check: "Wenlab.Terms",
  Message: "simulated term alert",
  Severity: "error",
  Line: 3,
  Span: [1, 6],
  Match: "Github",
};

function createHarness(scenario) {
  const calls = [];
  let valeCalls = 0;
  const runtimeOptions = {
    async resolveExecutable(name) {
      if (name === "git") {
        return await defaultResolveExecutable("git");
      }
      if (scenario === "missing" && name === "vale") {
        throw new Error("Simulated missing vale");
      }
      return `mock-${name}`;
    },
    async getNpmTool(packageName, version) {
      return { command: `mock-${packageName}`, prefix: [], version };
    },
    async runProcess({ command, args, timeoutSeconds, cwd }) {
      if (!command.startsWith("mock-")) {
        return await runProcessReal({ command, args, timeoutSeconds, cwd });
      }
      const tool = command.slice(5);
      if (args.includes("--version")) {
        const versions = {
          autocorrect: "AutoCorrect 2.16.3",
          rumdl: "rumdl 0.3.0",
          vale: "vale version v3.24.0",
          lychee: "lychee 0.24.2",
        };
        return {
          exitCode: 0,
          stdout: versions[tool] ?? `${tool} mock-version`,
          stderr: "",
          timedOut: false,
        };
      }
      calls.push({ Tool: tool, Arguments: args, TimeoutSeconds: timeoutSeconds });
      const response = { exitCode: 0, stdout: "", stderr: "", timedOut: false };
      if (tool === "rumdl") {
        response.stdout = "[]";
      }
      if (tool === "autocorrect") {
        response.stdout = '{"count":0,"messages":[]}';
      }
      if (tool === "vale") {
        valeCalls += 1;
        response.stdout = "{}";
        if (scenario === "valeFileError" && valeCalls === 1) {
          response.exitCode = 2;
          response.stderr = JSON.stringify({
            Line: 1,
            Path: args.at(-1),
            Text: "yaml: simulated frontmatter error",
            Code: "E201",
            Span: 1,
          });
        } else if (
          (scenario === "valeFileError" && valeCalls === 2) ||
          (scenario === "valeAlerts" && valeCalls === 1)
        ) {
          response.exitCode = 1;
          response.stdout = JSON.stringify({ [args.at(-1)]: [valeAlert] });
        }
      }
      if ((scenario === "quality" || scenario === "reviewAndQuality") && tool === "cspell") {
        response.exitCode = 1;
      }
      if (scenario === "runtime" && tool === "prettier") {
        response.exitCode = 2;
      }
      if (scenario === "timeout" && tool === "cspell") {
        response.timedOut = true;
      }
      if (scenario === "launchError" && tool === "cspell") {
        throw new Error("Simulated process start failure");
      }
      if (scenario === "precedence" && tool === "cspell") {
        response.exitCode = 1;
      }
      if (scenario === "precedence" && tool === "prettier") {
        response.exitCode = 2;
      }

      if (tool === "prettier" && args.some((argument) => argument.endsWith("check-markdown.mjs"))) {
        const requestPath = args.at(-1);
        if (response.exitCode === 0) {
          const request = JSON.parse(await fs.readFile(requestPath, "utf8"));
          response.stdout = JSON.stringify(
            request.Files.map((file) => ({
              File: file.File,
              Status: "PASS",
              Error: "",
              DurationMs: 0.1,
            }))
          );
        }
      }
      if (tool === "lychee") {
        const outputIndex = args.indexOf("--output");
        const outputPath = args[outputIndex + 1];
        const report = { error_map: {} };
        const online = !args.includes("--offline");
        if (
          [
            "review403",
            "review429",
            "reviewTimeout",
            "reviewAndQuality",
            "broken404",
            "localBroken",
          ].includes(scenario) &&
          (online || scenario === "localBroken")
        ) {
          const code =
            scenario === "review403" || scenario === "reviewAndQuality"
              ? 403
              : scenario === "review429"
                ? 429
                : scenario === "broken404"
                  ? 404
                  : null;
          const url =
            scenario === "localBroken" ? "file:///missing.md" : "https://example.invalid/resource";
          const mapName = scenario === "reviewTimeout" ? "timeout_map" : "error_map";
          report[mapName] = {
            "docs/通用写作规范.md": [{ url, status: { code, text: "simulated response" } }],
          };
          response.exitCode = 2;
        }
        await fs.writeFile(
          outputPath,
          scenario === "badJson" ? "{bad json" : JSON.stringify(report),
          "utf8"
        );
      }
      return response;
    },
  };
  return {
    calls,
    runtimeOptions,
    reviewFactory: async () => ({ Status: "NOT_GENERATED_FOR_MOCKS" }),
  };
}

const inventoryRuntime = createRuntime();
const inventory = await discoverAuditScope({
  scopePath: path.join(repoRoot, "docs"),
  reportRoot: testReportPath("inventory"),
  runtime: inventoryRuntime,
});
const expectedFiles = inventory.files.length;
assert(expectedFiles > 0, "Tests require Markdown documents in docs.");

const cases = [
  { Mode: "pass", Gate: "LocalGate", Code: 0, Status: "PASS", Count: 8 },
  { Mode: "pass", Gate: "RemoteGate", Code: 0, Status: "PASS", Count: 9 },
  { Mode: "quality", Gate: "LocalGate", Code: 1, Status: "FAIL", Count: 8 },
  { Mode: "runtime", Gate: "LocalGate", Code: 2, Status: "ERROR", Count: 8 },
  { Mode: "timeout", Gate: "LocalGate", Code: 2, Status: "ERROR", Count: 8 },
  { Mode: "precedence", Gate: "LocalGate", Code: 2, Status: "ERROR", Count: 8 },
  { Mode: "missing", Gate: "LocalGate", Code: 2, Status: "ERROR", Count: 8 },
  { Mode: "review403", Gate: "RemoteGate", Code: 3, Status: "REVIEW", Count: 9 },
  { Mode: "review429", Gate: "RemoteGate", Code: 3, Status: "REVIEW", Count: 9 },
  { Mode: "reviewTimeout", Gate: "RemoteGate", Code: 3, Status: "REVIEW", Count: 9 },
  { Mode: "reviewAndQuality", Gate: "RemoteGate", Code: 1, Status: "FAIL", Count: 9 },
  { Mode: "broken404", Gate: "RemoteGate", Code: 1, Status: "FAIL", Count: 9 },
  { Mode: "localBroken", Gate: "LocalGate", Code: 1, Status: "FAIL", Count: 8 },
  { Mode: "badJson", Gate: "LocalGate", Code: 2, Status: "ERROR", Count: 8 },
  { Mode: "valeFileError", Gate: "LocalGate", Code: 2, Status: "ERROR", Count: 8 },
  { Mode: "valeAlerts", Gate: "LocalGate", Code: 1, Status: "FAIL", Count: 8 },
];

for (const testCase of cases) {
  const harness = createHarness(testCase.Mode);
  const reportDirectory = testReportPath(`${testCase.Mode}-${testCase.Gate}`);
  const code = await invokeDocsAudit(
    {
      gate: testCase.Gate,
      path: "docs",
      reportDirectory,
    },
    harness
  );
  const report = await latestSummary(path.join(reportDirectory, testCase.Gate));
  if (Object.hasOwn(report.summary, "Profile")) {
    throw new Error("Profiler output appeared without -Profiler.");
  }
  if (
    code !== testCase.Code ||
    report.summary.Status !== testCase.Status ||
    report.summary.Results.length !== testCase.Count ||
    report.summary.Files.length !== expectedFiles
  ) {
    throw new Error(
      `FAILED ${testCase.Mode}/${testCase.Gate}: code=${code} status=${report.summary.Status} checks=${report.summary.Results.length} files=${report.summary.Files.length}`
    );
  }
  if (testCase.Mode === "pass") {
    for (const name of ["cspell", "prettier"]) {
      const calls = harness.calls.filter((call) => call.Tool === name);
      assertEqual(calls.length, 1, `${name} should check this scope in one batch`);
      if (name === "cspell") {
        const listIndex = calls[0].Arguments.indexOf("--file-list");
        assert(listIndex >= 0, "CSpell must use a file-list input.");
        const files = (await fs.readFile(calls[0].Arguments[listIndex + 1], "utf8"))
          .trim()
          .split(/\r?\n/);
        assertEqual(files.length, expectedFiles, "CSpell input manifest omitted files.");
      } else {
        assert(
          calls[0].Arguments.some((argument) => argument.endsWith("check-markdown.mjs")),
          "Prettier must use the local API helper."
        );
        const request = JSON.parse(await fs.readFile(calls[0].Arguments.at(-1), "utf8"));
        assertEqual(request.Files.length, expectedFiles, "Prettier input manifest omitted files.");
      }
      assertEqual(
        calls[0].TimeoutSeconds,
        180 * expectedFiles,
        `${name} batch timeout does not preserve the input budget`
      );
    }
    for (const call of harness.calls.filter((entry) => entry.Tool === "lychee")) {
      const listIndex = call.Arguments.indexOf("--files-from");
      const files = (await fs.readFile(call.Arguments[listIndex + 1], "utf8"))
        .trim()
        .split(/\r?\n/);
      assertEqual(files.length, expectedFiles, "lychee file-list omitted scope files.");
    }
  }
  if (testCase.Mode.startsWith("vale")) {
    const valeCalls = harness.calls.filter((call) => call.Tool === "vale");
    assertEqual(valeCalls.length, expectedFiles, "Vale stopped before checking every file");
    const vale = report.summary.Results.find((result) => result.Tool === "vale");
    assertEqual(
      (vale.FileErrors ?? []).length,
      testCase.Mode === "valeFileError" ? 1 : 0,
      "Vale file errors were not collected"
    );
    assertEqual((vale.Findings ?? []).length, 1, "Vale findings were not collected");
    assert(
      report.diagnosis.includes("simulated term alert"),
      "Vale finding is missing from diagnosis."
    );
    if (testCase.Mode === "valeFileError") {
      assert(
        report.diagnosis.includes("yaml: simulated frontmatter error"),
        "Vale file error is missing from diagnosis."
      );
    }
  }
  console.log(`TEST PASS: ${testCase.Mode}/${testCase.Gate}`);
}

const names = Array.from({ length: 260 }, (_, index) => `中文 path/${index} document.md`);
const groups = getAuditFileBatches(names, repoRoot);
assertEqual(
  groups.flatMap((group) => group.Files).join("|"),
  names.join("|"),
  "Batch splitting changed order"
);
assert(
  groups.every((group) => group.Files.length <= 128),
  "Batch splitting exceeded the file limit."
);
const smallGroups = getAuditFileBatches(names, repoRoot, { maxCharacters: 1600 });
assert(smallGroups.length > groups.length, "Command-line character budget was ignored.");

for (const mode of ["pass", "runtime", "timeout", "missing", "launchError"]) {
  const harness = createHarness(mode);
  const reportDirectory = testReportPath(`profile-${mode}`);
  const code = await invokeDocsAudit(
    {
      gate: "LocalGate",
      path: "docs",
      reportDirectory,
      profiler: true,
    },
    harness
  );
  const report = await latestSummary(path.join(reportDirectory, "LocalGate"));
  assert(report.summary.Profile?.Enabled, "Missing profiler timing data.");
  assert(report.summary.Profile.DurationMs > 0, "Profiler total duration must be positive.");
  assert(report.summary.Profile.Calls.length > 0, "Profiler recorded no calls.");
  assert(
    report.summary.Results.every(
      (result) => typeof result.DurationMs === "number" && result.DurationMs >= 0
    ),
    "Missing tool duration."
  );
  assert(
    report.summary.Profile.Calls.some((call) => call.Phase === "check"),
    "Missing per-file call timings."
  );
  if (mode === "timeout") {
    assert(
      report.summary.Profile.Calls.some((call) => call.TimedOut),
      "Timeout timing was lost."
    );
  }
  if (mode === "launchError") {
    assert(
      report.summary.Profile.Calls.some((call) => call.Error === "Simulated process start failure"),
      "Process start failure timing was lost."
    );
  }
  assert(report.diagnosis.includes("## 耗时统计"), "Missing timing summary.");
  assert(report.diagnosis.includes("-Profiler"), "Missing profiler rerun flag.");
  assert(report.diagnosis.includes("其他编排耗时"), "Timing report does not reconcile durations.");
  assertEqual(code, mode === "pass" ? 0 : 2, "Profiler changed Gate exit status");
}

const resetHarness = createHarness("pass");
const resetReportDirectory = testReportPath("profile-reset");
await invokeDocsAudit(
  { gate: "LocalGate", path: "docs", reportDirectory: resetReportDirectory },
  resetHarness
);
const resetReport = await latestSummary(path.join(resetReportDirectory, "LocalGate"));
assert(!Object.hasOwn(resetReport.summary, "Profile"), "Profiler state leaked into a later run.");

const emptyReportDirectory = testReportPath("empty");
const emptyCode = await invokeDocsAudit({
  gate: "LocalGate",
  path: "docs/does-not-exist",
  reportDirectory: emptyReportDirectory,
});
assertEqual(emptyCode, 2, "Empty scope did not return ERROR");

console.log(
  `All ${cases.length} contract scenarios passed. CLI responses were simulated; this is not real six-tool acceptance.`
);
// ---- 段落行机械拆行检查（getLineWrapFindings）单元测试 ----
{
  const text =
    "这是一个用于验证拆行检查的长段落行，它整体超过一百个字符，应当在句读处断开成多行并且每行都不超过限制。这段文字只是测试样本，需要足够长才会触发检查。".repeat(
      2
    );
  const findings = getLineWrapFindings(text, { maxWidth: 100 });
  assertEqual(findings.length, 1, "Over-long paragraph line must be reported");
  assert(findings[0].Fixable, "Punctuation-wrapped line must be fixable");
  const lineLengths = findings[0].New.split("\n").map((line) => Array.from(line).length);
  assert(
    lineLengths.every((length) => length <= 100),
    `Wrapped lines exceed the width: ${lineLengths.join(",")}`
  );
  assert(findings[0].Old.includes("长段落行"), "Finding must keep the original line");
  assert(findings[0].Column >= 1, "Finding must carry a column");
  assertEqual(
    getLineWrapFindings("短段落，长度合适。\n", { maxWidth: 100 }).length,
    0,
    "Short paragraph must not be reported"
  );
  console.log("PASS: linewrap reports and wraps over-long paragraph lines within the width");
}
{
  const sample = [
    "---",
    '"字段": "这一行在 frontmatter 里虽然很长很长很长很长很长很长很长很长很长很长很长但不应被拆行检查处理"',
    "---",
    "# 标题，这一行标题非常非常长但是没有关系因为它不会被拆行检查处理",
    "",
    "| 表格列一 | 表格列二很长很长很长很长很长很长很长很长很长很长很长很长很长很长 |",
    "| --- | --- |",
    "",
    "```text",
    "code line that is extremely long and should never be wrapped because it is inside a fenced code block and must stay intact no matter what happens",
    "```",
    "",
    "[参考]: https://example.org/very/long/path/that/should/not/be/wrapped/at/all/at/any/point",
    "",
    "> 这一行以引用前缀开头但内容不够长，不应触发拆行。",
    "正常段落，长度合适。",
  ].join("\n");
  assertEqual(
    getLineWrapFindings(sample, { maxWidth: 100 }).length,
    0,
    "Tables, code, headings, frontmatter and link definitions must be excluded"
  );
  console.log("PASS: linewrap excludes tables, code, headings, frontmatter and link definitions");
}
{
  const text =
    "介绍 `ashare_quant_lab/downloader.py` 模块的用法，以及 [文档](https://example.org/a/b/c/d/e/f/g/h) 的说明。后面还有普通文本用来把这一行撑到超过一百个字符的上限，从而触发拆行检查，但上面出现的行内代码与链接必须作为一个整体保留不被打断。";
  const findings = getLineWrapFindings(text, { maxWidth: 100 });
  assert(findings.length > 0 && findings[0].Fixable, "Atoms sample must be reported and fixable");
  assert(
    findings[0].New.includes("`ashare_quant_lab/downloader.py`"),
    "Inline code must not be split"
  );
  assert(
    findings[0].New.includes("[文档](https://example.org/a/b/c/d/e/f/g/h)"),
    "Markdown link must not be split"
  );
  for (const line of findings[0].New.split("\n")) {
    assert(Array.from(line).length <= 100, "Atom-protected wrap line exceeds width");
  }
  console.log("PASS: linewrap keeps inline code and markdown links intact");
}
{
  const url = `https://example.org/${"x".repeat(140)}`;
  const findings = getLineWrapFindings(`参考 ${url} 的资料。`, { maxWidth: 100 });
  assertEqual(findings.length, 1, "Over-long URL line must be reported");
  assertEqual(findings[0].Fixable, false, "Over-long URL cannot be mechanically fixed");
  assert(findings[0].New.includes(url), "The long URL must stay intact in the suggestion");
  console.log("PASS: linewrap marks an over-long URL line as unfixable but keeps it intact");
}
{
  const text =
    "- 这是一个需要拆行的列表项内容，它整体超过一百个字符，应当在句读处拆开并且续行使用两个空格缩进以维持列表结构不被破坏，这一句确实太长了所以会被检查并给出建议。".repeat(
      2
    );
  const findings = getLineWrapFindings(text, { maxWidth: 100 });
  assert(findings.length > 0 && findings[0].Fixable, "List item should be wrapped");
  const lines = findings[0].New.split("\n");
  assert(lines[1].startsWith("  "), "List item continuation must keep two-space indent");
  assert(
    lines.every((line) => Array.from(line).length <= 100),
    "List wrap lines exceed width"
  );
  console.log("PASS: linewrap keeps the list-item continuation indent");
}
{
  const text =
    "1. 这是需要拆行的有序列表项，其内容整体超过一百个字符，应当在句读处拆开并且续行按标记宽度使用三个空格缩进以对齐内容，这一句确实太长了所以会被检查并给出建议。".repeat(
      2
    );
  const findings = getLineWrapFindings(text, { maxWidth: 100 });
  assert(findings.length > 0 && findings[0].Fixable, "Ordered list item should be wrapped");
  const lines = findings[0].New.split("\n");
  assert(lines[1].startsWith("   "), "Ordered list continuation must indent three spaces");
  console.log("PASS: linewrap keeps the ordered-list continuation indent");
}
{
  const text =
    "> 这是引用块内需要拆行的长文本，其内容整体超过一百个字符，应当在句读处拆开并且续行保留引用标记以免破坏引用块的语法，这一句确实太长了所以会被检查并给出建议。".repeat(
      2
    );
  const findings = getLineWrapFindings(text, { maxWidth: 100 });
  assert(findings.length > 0 && findings[0].Fixable, "Blockquote text should be wrapped");
  const lines = findings[0].New.split("\n");
  assert(lines[1].startsWith("> "), "Blockquote continuation must keep the quote marker");
  assert(
    lines.every((line) => Array.from(line).length <= 100),
    "Quote wrap lines exceed width"
  );
  console.log("PASS: linewrap keeps the blockquote marker on continuation lines");
}
{
  let threw = false;
  try {
    getLineWrapFindings("短文本。\n", { maxWidth: 0 });
  } catch {
    threw = true;
  }
  assert(threw, "maxWidth 0 must throw");
  console.log("PASS: linewrap rejects an invalid maxWidth");
}
{
  const { project, id } = await createTempProject("wenlab-audit-deleted-index");
  try {
    await initGit(project);
    await writeFile(path.join(project, ".gitignore"), "忽略.md\n");
    await writeFile(path.join(project, "保留.md"), "# 保留\n\n正文。\n");
    await writeFile(path.join(project, "已删除规范.md"), "# 已删除\n\n正文。\n");
    const added = await run("git", [
      "-C",
      project,
      "add",
      "--",
      ".gitignore",
      "保留.md",
      "已删除规范.md",
    ]);
    assertEqual(added.code, 0, `git add failed: ${added.stderr}`);
    const committed = await run("git", [
      "-C",
      project,
      "-c",
      "user.name=wenlab-test",
      "-c",
      "user.email=wenlab-test@example.com",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-q",
      "-m",
      "seed",
    ]);
    assertEqual(committed.code, 0, `git commit failed: ${committed.stderr}`);
    await fs.rm(path.join(project, "已删除规范.md"));
    await writeFile(path.join(project, "新增.md"), "# 新增\n\n正文。\n");
    await writeFile(path.join(project, "忽略.md"), "# 忽略\n\n正文。\n");

    const discovered = await discoverAuditScope({
      scopePath: project,
      reportRoot: testReportPath("deleted-index-scope"),
      runtime: createRuntime(),
    });
    assertEqual(discovered.scanMode, "git", "Repository root must use the Git file list");
    assertEqual(
      [...discovered.files].sort().join("\n"),
      ["保留.md", "新增.md"].sort().join("\n"),
      "Deleted index entries must stay out of the file list, and ignored files must stay excluded"
    );

    const harness = createHarness("pass");
    const reportDirectory = testReportPath("deleted-index-gate");
    const code = await invokeDocsAudit(
      {
        gate: "LocalGate",
        path: project,
        reportDirectory,
      },
      harness
    );
    const report = await latestSummary(path.join(reportDirectory, "LocalGate"));
    assertEqual(code, 0, `Deleted index file must not fail the gate: ${report.diagnosis}`);
    assertEqual(
      [...report.summary.Files].sort().join("\n"),
      ["保留.md", "新增.md"].sort().join("\n"),
      "Gate file list included a deleted or ignored file"
    );
    assert(
      !report.diagnosis.includes("Missing input file"),
      "Diagnosis still reports a missing deleted file"
    );
    assert(
      report.diagnosis.includes("工作区中已经删除、索引中尚未移除的文件不进入文件清单。"),
      "Diagnosis must state that deleted index files are omitted"
    );
    console.log("PASS: deleted files still listed by Git are omitted from the repository scan");
  } finally {
    await cleanupTempProject(project, "wenlab-audit-deleted-index", id);
  }
}
