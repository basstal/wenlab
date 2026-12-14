import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { getCSpellFindings, getLinkFindings, invokeDocsAudit } from "../src/core/docs-audit.mjs";
import {
  createRuntime,
  defaultResolveExecutable,
  readJson,
  runProcessReal,
  writeJson,
} from "../src/core/audit-runtime.mjs";
import { getLineWrapFindings } from "../src/core/line-wrap.mjs";
import {
  assert,
  assertEqual,
  cleanupTempProject,
  createTempProject,
  latestSummary,
  repoRoot,
  run,
  testReportPath,
  writeFile,
} from "./test-support.mjs";

const configRoot = path.join(repoRoot, ".wenlab");
const runtime = createRuntime();
const vale = await defaultResolveExecutable("vale");
const rumdl = await defaultResolveExecutable("rumdl");
const autocorrect = await defaultResolveExecutable("autocorrect");
const lychee = await defaultResolveExecutable("lychee");
const cspell = await runtime.getNpmTool("cspell", "10.3.6");

async function invoke(command, args, cwd, timeoutSeconds = 30) {
  return await runProcessReal({ command, args, cwd, timeoutSeconds });
}

function flattenVale(report) {
  return Object.values(report ?? {}).flat();
}

const dependencies = await run(
  process.execPath,
  [path.join(repoRoot, "src", "environment", "check-dependencies.mjs")],
  { cwd: repoRoot }
);
assertEqual(dependencies.code, 0, `Dependency check failed: ${dependencies.stderr}`);
console.log("PASS: Node.js, Git, npm dependencies and native tools are available");

const fixtureReport = testReportPath("real-fixtures");
const fixtureCode = await invokeDocsAudit({
  gate: "RemoteGate",
  path: path.join(repoRoot, "tests", "fixtures", "pass.md"),
  reportDirectory: fixtureReport,
});
assertEqual(fixtureCode, 0, "Real RemoteGate fixture pass failed");
console.log("PASS: real Local/Remote Gate checks the fixture scope");

const { project, id } = await createTempProject("wenlab-audit-real-tools");
try {
  await fs.mkdir(path.join(project, "docs"), { recursive: true });
  const badTerms = path.join(project, "terms-bad.md");
  await writeFile(badTerms, "# 1. Terms\n\nGithub NodeJS Powershell Typescript Javascript\n");
  const badTermsResult = await invoke(
    vale,
    ["--config", path.join(configRoot, ".vale.ini"), "--output=JSON", "--", badTerms],
    project
  );
  assertEqual(badTermsResult.exitCode, 1, "Vale should reject the five wrong brand spellings");
  const termAlerts = flattenVale(JSON.parse(badTermsResult.stdout));
  assertEqual(termAlerts.length, 5, "Vale should report all five brand spellings");
  assert(
    termAlerts.every((alert) => alert.Check === "Wenlab.Terms"),
    "Vale brand findings must use Wenlab.Terms"
  );

  const goodTerms = path.join(project, "terms-good.md");
  await writeFile(
    goodTerms,
    "# 1. Terms\n\n台风登陆，登陆作战。产品字段名为「帐户」。GitHub、Node.js、PowerShell、TypeScript 和 JavaScript 写法正确，`powershell.exe` 是命令。\n"
  );
  const goodTermsResult = await invoke(
    vale,
    ["--config", path.join(configRoot, ".vale.ini"), "--output=JSON", "--", goodTerms],
    project
  );
  assertEqual(
    goodTermsResult.exitCode,
    0,
    "Vale should accept correct brands and contextual Chinese"
  );
  console.log("PASS: real Vale applies brand rules without over-correcting Chinese words");

  // Numbers inside link addresses are identifiers, not quantities: the
  // ThousandsSeparator rule must never report or reformat them, so a format
  // pass cannot turn DOI digits like 037401 into 037,401.
  const thousandsDocument = path.join(project, "thousands-separator.md");
  await writeFile(
    thousandsDocument,
    [
      "# 1. 数值与链接",
      "",
      "正文数量 1234567 应加千分位。",
      "",
      "<https://doi.org/10.1161/CIRCULATIONAHA.118.037401> 链接内数字不加千分位。",
      "",
      "<https://doi.org/10.1056/NEJMoa2,105,675> 是链接内被误加千分位的写法，也不报告。",
      "",
      "PMID 30882235，端口 65535。",
      "",
    ].join("\n")
  );
  const thousandsResult = await invoke(
    vale,
    ["--config", path.join(configRoot, ".vale.ini"), "--output=JSON", "--", thousandsDocument],
    project
  );
  assertEqual(
    thousandsResult.exitCode,
    1,
    "Vale should report plain-text integers over four digits"
  );
  const thousandsAlerts = flattenVale(JSON.parse(thousandsResult.stdout));
  assertEqual(thousandsAlerts.length, 3, "Vale should report only the three plain-text integers");
  assert(
    thousandsAlerts.every((alert) => alert.Check === "Wenlab.ThousandsSeparator"),
    "Vale findings must use Wenlab.ThousandsSeparator"
  );
  assertEqual(
    JSON.stringify(thousandsAlerts.map((alert) => alert.Match).sort()),
    JSON.stringify(["1234567", "30882235", "65535"]),
    "Numbers inside link addresses must not be reported as thousands-separator candidates"
  );
  console.log("PASS: real Vale never reports numbers inside link addresses");

  const linksOnlyDocument = path.join(project, "thousands-links-only.md");
  await writeFile(
    linksOnlyDocument,
    [
      "# 1. 链接与已格式化数值",
      "",
      "正文总数为 2,345,678。",
      "",
      "<https://doi.org/10.1161/CIRCULATIONAHA.118.037401>",
      "",
      "<https://doi.org/10.1056/NEJMoa2,105,675>",
      "",
    ].join("\n")
  );
  const linksOnlyResult = await invoke(
    vale,
    ["--config", path.join(configRoot, ".vale.ini"), "--output=JSON", "--", linksOnlyDocument],
    project
  );
  assertEqual(
    linksOnlyResult.exitCode,
    0,
    "Vale should pass when numbers only appear inside link addresses or are already formatted"
  );
  console.log("PASS: real Vale passes numbers inside link addresses");
  // Half-width parentheses only need to become full-width when both of the
  // immediately adjacent characters are Han or full-width (a Chinese
  // annotation). Formulas, pure-English identifiers, LaTeX math delimiters
  // (`\(...\)`), inline code and Markdown link destinations keep half-width.
  const parenAnnotation = path.join(project, "parentheses-annotation.md");
  await writeFile(
    parenAnnotation,
    "# 1. 括号注释\n\n中文注释放回补(现状)才成立；纯数字阈值(93 只)也属于注释。句尾注释(见上)。\n"
  );
  const parenAnnotationAlerts = flattenVale(
    JSON.parse(
      (
        await invoke(
          vale,
          ["--config", path.join(configRoot, ".vale.ini"), "--output=JSON", "--", parenAnnotation],
          project
        )
      ).stdout
    )
  );
  assertEqual(
    parenAnnotationAlerts.length,
    5,
    "Vale should flag the five Chinese-annotation parentheses"
  );
  assert(
    parenAnnotationAlerts.every((alert) => alert.Check === "Wenlab.Parentheses"),
    "Vale annotation-parenthesis findings must use Wenlab.Parentheses"
  );
  assertEqual(
    JSON.stringify(parenAnnotationAlerts.map((alert) => alert.Match).sort()),
    JSON.stringify(["上)。", "只)也", "状)才", "补(现", "释(见"]),
    "Vale must flag half-width parentheses in Chinese annotation context"
  );

  const parenFormula = path.join(project, "parentheses-formula.md");
  await writeFile(
    parenFormula,
    [
      "# 1. 公式与英文内容",
      "",
      "恢复缓冲带：收盘站上 MA × (1 + b) 才回补；标识符 (MA) 与链接 [规范](docs/通用写作规范.md) 同样保留。",
      "",
      "每个事件日之前的开高低收统一乘以因子 \\(（前收盘 − 每份现金分红） ÷ 前收盘 ÷ 新旧份额比\\)，多个事件按时间累乘。",
      "",
    ].join("\n")
  );
  const parenFormulaAlerts = flattenVale(
    JSON.parse(
      (
        await invoke(
          vale,
          ["--config", path.join(configRoot, ".vale.ini"), "--output=JSON", "--", parenFormula],
          project
        )
      ).stdout
    )
  );
  assertEqual(
    parenFormulaAlerts.length,
    0,
    "Vale must not flag formulas, English identifiers, LaTeX delimiters, or link destinations"
  );
  console.log("PASS: real Vale keeps formulas and English parentheses half-width");
  // AbsolutePaths was removed from format-quality checks; absolute path
  // usage is now reviewed in the semantic content/editorial pass, not by Vale.
  const pathDocument = path.join(project, "paths.md");
  await writeFile(
    pathDocument,
    [
      "# 1. Paths",
      "",
      "See C:\\abs\\a.md and /docs/guide.md.",
      "",
      "A relative path such as guide.md is allowed.",
      "",
      "Use `C:\\inline\\a.md` in code.",
      "",
      "```text",
      "D:\\code\\a.md",
      "```",
      "",
    ].join("\n")
  );
  const pathResult = await invoke(
    vale,
    ["--config", path.join(configRoot, ".vale.ini"), "--output=JSON", "--", pathDocument],
    project
  );
  assertEqual(pathResult.exitCode, 0, "Vale should no longer report absolute paths");
  const pathAlerts = flattenVale(JSON.parse(pathResult.stdout));
  assertEqual(
    pathAlerts.filter((alert) => alert.Check === "Wenlab.AbsolutePaths").length,
    0,
    "AbsolutePaths rule must be gone from the Wenlab rule set"
  );
  console.log("PASS: absolute paths are no longer reported by the format-quality Gate");

  // AbsolutePaths removed from format quality: root-relative links no longer
  // fail through Vale. Their target existence is still checked by lychee.
  const rootLinkProject = path.join(project, "root-link");
  await writeFile(path.join(rootLinkProject, "docs", "guide.md"), "# 1. Guide\n\nText.\n");
  await writeFile(
    path.join(rootLinkProject, "root.md"),
    "# 1. Root\n\nSee [guide](/docs/guide.md).\n"
  );
  const rootLinkReport = testReportPath("root-link");
  const rootLinkCode = await invokeDocsAudit({
    gate: "LocalGate",
    path: rootLinkProject,
    reportDirectory: rootLinkReport,
  });
  assertEqual(rootLinkCode, 0, "Existing root-relative links pass LocalGate without Vale");
  await writeFile(
    path.join(rootLinkProject, "broken.md"),
    "# 1. Broken\n\nSee [absent](/docs/absent.md).\n"
  );
  const rootLinkReport2 = testReportPath("root-link-missing");
  const rootLinkCode2 = await invokeDocsAudit({
    gate: "LocalGate",
    path: rootLinkProject,
    reportDirectory: rootLinkReport2,
  });
  const rootLinkSummary2 = await latestSummary(path.join(rootLinkReport2, "LocalGate"));
  assertEqual(rootLinkCode2, 1, "Missing root-relative targets should fail LocalGate");
  assertEqual(
    rootLinkSummary2.summary.Results.find((result) => result.Tool === "lychee-local")?.Status,
    "FAIL",
    "Missing root-relative link targets must be reported by lychee"
  );
  const rootVale = rootLinkSummary2.summary.Results.find((result) => result.Tool === "vale");
  assert(
    (rootVale?.Findings ?? []).every((finding) => finding.Check !== "Wenlab.AbsolutePaths"),
    "Vale findings must not reference AbsolutePaths"
  );
  console.log("PASS: root-relative link targets are checked by lychee, not Vale");

  const valeCase = path.join(project, "vale-case");
  await writeFile(
    path.join(valeCase, "a-frontmatter.md"),
    "---\nkey: [unclosed\n---\n\n# Broken\n"
  );
  await writeFile(path.join(valeCase, "b-terms.markdown"), "# 1. Terms\n\nGithub\n");
  await writeFile(path.join(valeCase, "c-ok.md"), "# 1. OK\n\nGitHub\n");
  await writeFile(path.join(valeCase, "c-path.md"), "# 1. Path\n\nSee C:\\abs\\a.md.\n");
  const valeReport = testReportPath("vale-continuation");
  const valeCode = await invokeDocsAudit({
    gate: "LocalGate",
    path: valeCase,
    reportDirectory: valeReport,
  });
  const valeSummary = await latestSummary(path.join(valeReport, "LocalGate"));
  const valeResult = valeSummary.summary.Results.find((result) => result.Tool === "vale");
  assertEqual(valeCode, 2, "A Vale document error should make the Gate ERROR");
  assertEqual(valeResult.FileErrors.length, 1, "Vale should record the broken YAML document");
  assertEqual(
    valeResult.Findings.length,
    1,
    "Vale should continue and collect the later Terms finding"
  );
  assert(
    valeSummary.diagnosis.includes("yaml: error") ||
      valeSummary.diagnosis.includes("unexpected end of stream") ||
      valeSummary.diagnosis.includes("执行错误"),
    "Diagnosis should include the Vale document error"
  );
  console.log("PASS: real Vale continues after a document error and reports all findings");

  const structure = path.join(project, "structure.md");
  await writeFile(structure, "# Test\n\n### Level\n\n```\ncode\n```\n");
  const structureResult = await invoke(
    rumdl,
    [
      "check",
      "--config",
      path.join(configRoot, "rumdl.toml"),
      "--no-code-block-tools",
      "--no-cache",
      "--deny-config-warnings",
      "--fail-on",
      "any",
      "--output-format",
      "json",
      "--color",
      "never",
      "--",
      structure,
    ],
    project
  );
  assertEqual(structureResult.exitCode, 1, "rumdl should reject invalid structure");
  const structureRules = new Set(JSON.parse(structureResult.stdout).map((finding) => finding.rule));
  assert(structureRules.has("MD001"), "rumdl should report the heading jump.");
  assert(structureRules.has("MD040"), "rumdl should report the missing fence language.");

  const punctuatedHeadings = path.join(project, "heading-punctuation.md");
  await writeFile(
    punctuatedHeadings,
    [
      "# 标题",
      "",
      "## 句号。",
      "",
      "正文。",
      "",
      "## 逗号，",
      "",
      "正文。",
      "",
      "## 顿号、",
      "",
      "正文。",
      "",
      "## 分号；",
      "",
      "正文。",
      "",
      "## 冒号：",
      "",
      "正文。",
      "",
      "## 叹号！",
      "",
      "正文。",
      "",
      "## 问号？",
      "",
      "正文。",
      "",
    ].join("\n")
  );
  const headingResult = await invoke(
    rumdl,
    [
      "check",
      "--config",
      path.join(configRoot, "rumdl.toml"),
      "--no-code-block-tools",
      "--no-cache",
      "--deny-config-warnings",
      "--fail-on",
      "any",
      "--output-format",
      "json",
      "--color",
      "never",
      "--",
      punctuatedHeadings,
    ],
    project
  );
  assertEqual(headingResult.exitCode, 1, "rumdl should reject heading punctuation");
  const md026 = JSON.parse(headingResult.stdout).filter((finding) => finding.rule === "MD026");
  assertEqual(md026.length, 5, "MD026 should report five pause marks and allow ！ and ？");
  console.log("PASS: real rumdl reports structure and CJK heading punctuation");

  // MD025 and MD041 stay off: untitled lead paragraphs and multiple H1 sections
  // are allowed. Headings do not need a numeric prefix.
  const headingRulesGood = path.join(project, "heading-rules-good.md");
  await writeFile(
    headingRulesGood,
    [
      "这是一段位于第一个标题之前的无标题导语段落。",
      "",
      "# 核心诉求",
      "",
      "正文。",
      "",
      "# 新建/重写规范",
      "",
      "## 第一项",
      "",
      "### 细则一",
      "",
      "正文。",
      "",
      "### 细则二",
      "",
      "正文。",
      "",
      "## 第二项",
      "",
      "正文。",
      "",
      "# 审阅/修订规范",
      "",
      "正文。",
      "",
    ].join("\n")
  );
  const headingGoodCode = await invokeDocsAudit({
    gate: "LocalGate",
    path: headingRulesGood,
    reportDirectory: testReportPath("heading-rules-good"),
  });
  assertEqual(
    headingGoodCode,
    0,
    "Untitled lead paragraph and multiple H1s should pass LocalGate without numeric heading prefixes"
  );
  console.log(
    "PASS: untitled lead paragraphs and multiple H1s pass without numeric heading prefixes"
  );

  const compound = path.join(project, "compound.md");
  await writeFile(compound, "# 复合词\n\n氧化-还原反应。\n\n启动Windows系统。\n");
  const compoundResult = await invoke(
    autocorrect,
    [
      "--lint",
      "--strict",
      "--format",
      "json",
      "--config",
      path.join(configRoot, ".autocorrectrc"),
      "--",
      compound,
    ],
    project
  );
  const autoMessages = JSON.parse(compoundResult.stdout).messages;
  const autoLines = autoMessages.flatMap((message) => message.lines ?? []);
  assertEqual(autoLines.length, 1, "AutoCorrect should only add spacing around Windows");
  assert(
    autoLines[0].new.includes("启动 Windows 系统") && !autoLines[0].new.includes("氧化 - 还原"),
    "AutoCorrect should preserve compound-word hyphens"
  );
  console.log("PASS: real AutoCorrect preserves compound-word hyphens");

  const badSpell = path.join(project, "spell.md");
  await writeFile(badSpell, "# Test\n\nThisss izzz spelinggg.\n");
  const fileList = path.join(project, "spell-files.txt");
  await writeFile(fileList, `${badSpell}\n`);
  const spellResult = await invoke(
    cspell.command,
    [
      ...cspell.prefix,
      "lint",
      "--config",
      path.join(configRoot, "cspell.yaml"),
      "--no-progress",
      "--no-summary",
      "--file-list",
      fileList,
    ],
    project
  );
  assertEqual(spellResult.exitCode, 1, "CSpell should fail on unknown words");
  assertEqual(
    getCSpellFindings(`${spellResult.stdout}\n${spellResult.stderr}`).length,
    3,
    "CSpell should report all unknown words"
  );

  const badFormat = path.join(project, "format.md");
  await writeFile(badFormat, "# Test\n\n-   text\n");
  const checkRequest = path.join(project, "check-request.json");
  await writeJson(checkRequest, {
    Config: path.join(configRoot, ".prettierrc.yaml"),
    IgnorePath: path.join(configRoot, ".prettierignore"),
    Files: [{ File: "format.md", Source: badFormat }],
  });
  const checkResult = await invoke(
    process.execPath,
    [path.join(repoRoot, "src", "formatting", "check-markdown.mjs"), checkRequest],
    project
  );
  assertEqual(checkResult.exitCode, 1, "Prettier API should fail on inconsistent formatting");
  assertEqual(JSON.parse(checkResult.stdout)[0].Status, "FAIL", "Prettier API result was not FAIL");
  console.log("PASS: real CSpell and Prettier failure exits are preserved");

  const missingLocal = path.join(project, "missing-local.md");
  await writeFile(missingLocal, "# Links\n\n[Missing](missing.md)\n\n[Anchor](#absent)\n");
  const localList = path.join(project, "local-files.txt");
  await writeFile(localList, `${missingLocal}\n`);
  const localJson = path.join(project, "local-links.json");
  const localResult = await invoke(
    lychee,
    [
      "--config",
      path.join(configRoot, "lychee.toml"),
      "--no-progress",
      "--format",
      "json",
      "--include-fragments",
      "--root-dir",
      project,
      "--offline",
      "--output",
      localJson,
      "--files-from",
      localList,
    ],
    project
  );
  assertEqual(localResult.exitCode, 2, "lychee should fail missing local links");
  const localFindings = getLinkFindings(await readJson(localJson));
  assertEqual(localFindings.length, 2, "lychee should report the missing file and anchor");
  assert(
    localFindings.every((finding) => finding.Category === "FAIL"),
    "Local link failures must be FAIL"
  );
  console.log("PASS: real lychee reports missing local files and anchors");

  const sockets = new Set();
  const server = http.createServer((request, response) => {
    const status = Number(request.url.slice(1));
    if (request.url === "/timeout") {
      return;
    }
    response.writeHead(Number.isFinite(status) ? status : 500, { "content-type": "text/plain" });
    response.end("response");
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  try {
    const httpDoc = path.join(project, "http.md");
    const httpList = path.join(project, "http-files.txt");
    await writeFile(httpList, `${httpDoc}\n`);
    const cases = [
      [401, "REVIEW"],
      [403, "REVIEW"],
      [429, "REVIEW"],
      [500, "REVIEW"],
      [404, "FAIL"],
      [410, "FAIL"],
    ];
    for (const [status, expected] of cases) {
      await writeFile(httpDoc, `# Links\n\n[Test](http://127.0.0.1:${port}/${status})\n`);
      const outputPath = path.join(project, `http-${status}.json`);
      const result = await invoke(
        lychee,
        [
          "--config",
          path.join(configRoot, "lychee.toml"),
          "--no-progress",
          "--format",
          "json",
          "--include-fragments",
          "--root-dir",
          project,
          "--output",
          outputPath,
          "--files-from",
          httpList,
        ],
        project
      );
      assertEqual(result.exitCode, 2, `lychee should fail HTTP ${status}`);
      const findings = getLinkFindings(await readJson(outputPath));
      assertEqual(findings.length, 1, `lychee should report HTTP ${status}`);
      assertEqual(findings[0].Category, expected, `HTTP ${status} category`);
      console.log(`PASS: real HTTP ${status} -> ${expected}`);
    }

    await writeFile(httpDoc, `# Links\n\n[Test](http://127.0.0.1:${port}/timeout)\n`);
    const timeoutOutput = path.join(project, "http-timeout.json");
    const timeoutResult = await invoke(
      lychee,
      [
        "--config",
        path.join(configRoot, "lychee.toml"),
        "--no-progress",
        "--format",
        "json",
        "--include-fragments",
        "--root-dir",
        project,
        "--timeout",
        "1",
        "--max-retries",
        "0",
        "--output",
        timeoutOutput,
        "--files-from",
        httpList,
      ],
      project
    );
    assertEqual(timeoutResult.exitCode, 2, "lychee should fail a timed-out request");
    const timeoutFindings = getLinkFindings(await readJson(timeoutOutput));
    assertEqual(timeoutFindings.length, 1, "lychee should report the timeout");
    assertEqual(timeoutFindings[0].Category, "REVIEW", "Timeouts must be REVIEW");
    console.log("PASS: real HTTP timeout -> REVIEW");
  } finally {
    for (const socket of sockets) {
      socket.destroy();
    }
    await new Promise((resolve) => server.close(resolve));
  }
  // 段落行机械拆行：真实工具下，超长段落行经 LocalGate 拆行检查报 FAIL 并给出建议；
  // 表格行、代码块与已拆好的段落行不报。应用机械拆行建议后再次审计应通过。
  const wrapCase = path.join(project, "linewrap-case");
  await fs.mkdir(wrapCase, { recursive: true });
  const longText =
    "这是一个用于验证拆行检查的段落行，整体超过一百个字符时应在句读处断开成多行，并且每一行都不超过限制。这段文字只是测试样本，需要足够长才会被报告。".repeat(
      2
    );
  const wrapLong = path.join(wrapCase, "long.md");
  await writeFile(wrapLong, `# 1. 长行\n\n${longText}\n`);
  const wrapBlocks = path.join(wrapCase, "blocks.md");
  await writeFile(
    wrapBlocks,
    [
      "# 1. 块内容",
      "",
      "```text",
      "code line that is extremely long and must stay intact because fenced code is embedded content that the line wrap check skips",
      "```",
      "",
      "- 短列表行一。",
      "  短列表行二。",
      "",
    ].join("\n")
  );
  const wrapReport = testReportPath("linewrap-real");
  const wrapCode = await invokeDocsAudit({
    gate: "LocalGate",
    path: wrapCase,
    reportDirectory: wrapReport,
  });
  const wrapSummary = await latestSummary(path.join(wrapReport, "LocalGate"));
  assertEqual(wrapCode, 1, "Over-long paragraph should fail the real Gate");
  const wrapRealResult = wrapSummary.summary.Results.find((result) => result.Tool === "linewrap");
  assertEqual(wrapRealResult.Status, "FAIL", "Real Gate linewrap should be FAIL");
  assert(
    wrapRealResult.Findings.some((finding) => finding.File === "long.md" && finding.Fixable),
    "The long.md paragraph must be reported as fixable"
  );
  assert(
    !wrapRealResult.Findings.some((finding) => finding.File === "blocks.md"),
    "Fenced code must be excluded from line wrap"
  );
  assert(
    wrapSummary.diagnosis.includes("原文与建议拆行"),
    "Diagnosis should include the wrapped suggestion"
  );

  const wrapSource = await fs.readFile(wrapLong, "utf8");
  const wrapFindings = getLineWrapFindings(wrapSource, { maxWidth: 100 });
  assert(wrapFindings.length > 0 && wrapFindings[0].Fixable, "Long.md must have a fixable finding");
  const wrappedLines = wrapSource.split(/\r?\n/);
  for (const finding of [...wrapFindings].sort((a, b) => b.Line - a.Line)) {
    wrappedLines.splice(finding.Line - 1, 1, ...finding.New.split("\n"));
  }
  const wrappedContent = `${wrappedLines.join("\n").replace(/\n+$/, "")}\n`;
  await writeFile(wrapLong, wrappedContent);
  const afterReport = testReportPath("linewrap-real-after");
  const afterCode = await invokeDocsAudit({
    gate: "LocalGate",
    path: wrapCase,
    reportDirectory: afterReport,
  });
  const afterSummary = await latestSummary(path.join(afterReport, "LocalGate"));
  assertEqual(afterCode, 0, "Applying the mechanical wrap suggestions should make the Gate pass");
  assertEqual(
    afterSummary.summary.Results.find((result) => result.Tool === "linewrap")?.Status,
    "PASS",
    "linewrap should pass after applying the suggestions"
  );
  console.log("PASS: real Gate enforces mechanical line wrapping and passes after applying it");
} finally {
  await cleanupTempProject(project, "wenlab-audit-real-tools", id);
}

console.log("Real integration tests PASS.");
