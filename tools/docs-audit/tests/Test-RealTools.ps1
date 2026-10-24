#requires -Version 7.2
# Uses installed CLIs, the real repository scope, and a loopback HTTP server.
# No installation, external downloads or document fixes.
$ErrorActionPreference = 'Stop'
$module = Import-Module (Join-Path $PSScriptRoot '../DocsAudit.psm1') -Force -PassThru
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../..'))
$config = Join-Path $root '.wenlab'
$tool = Split-Path $PSScriptRoot
$work = Join-Path $root ".tmp/docs-audit/real-tests/$([guid]::NewGuid().ToString('N'))"
[void][IO.Directory]::CreateDirectory($work)
$before = @{}
Get-ChildItem (Join-Path $root 'docs') -Recurse -File | ForEach-Object { $before[$_.FullName] = (Get-FileHash -LiteralPath $_.FullName).Hash }

function Invoke-Real {
    param([string]$Name, [string[]]$CliArguments, [int]$ExpectedExit)
    $result = & $module {
        param($name,$cliArguments)
        if ($name -in @('cspell','prettier')) {
            $tool = Get-NpmAuditTool $name $(if($name -eq 'cspell'){'10.3.6'}else{'3.9.9'})
            Invoke-AuditProcess $tool.Executable ($tool.Prefix + $cliArguments) 30
        } else { Invoke-AuditProcess (Get-AuditExecutable $name) $cliArguments 30 }
    } $Name $CliArguments
    if ($result.TimedOut -or $result.ExitCode -ne $ExpectedExit) { throw "$Name expected $ExpectedExit, got $($result.ExitCode): $($result.Stdout) $($result.Stderr)" }
    return $result
}

# A real PASS through all seven RemoteGate checks establishes the positive path.
$pass = Invoke-DocsAudit -Gate RemoteGate -Path tools/docs-audit/tests/fixtures -ReportDirectory .tmp/docs-audit/real-tests/pass
if ($pass -ne 0) { throw 'Real RemoteGate positive fixture did not pass.' }

$badTerms = Join-Path $work 'terms.md'
Set-Content -LiteralPath $badTerms -Value "# Terms`n`nGithub NodeJS Powershell Typescript Javascript`n" -NoNewline -Encoding utf8
$vale = Invoke-Real vale @('--config',(Join-Path $config '.vale.ini'),'--output=JSON','--',$badTerms) 1
$alerts = $vale.Stdout | ConvertFrom-Json -AsHashtable
$termAlerts = @($alerts.Values | ForEach-Object { $_ } | Where-Object { $_.Check -eq 'Wenlab.Terms' })
if ($termAlerts.Count -ne 5) { throw "Vale did not report each of the five brand misspellings: $($termAlerts.Count)." }
# Context-dependent Chinese words are left to semantic review; correct brands and commands pass.
$goodTerms = Join-Path $work 'terms-ok.md'
Set-Content -LiteralPath $goodTerms -Value "# Terms`n`n台风登陆，登陆作战。产品字段名为「帐户」。GitHub、Node.js、PowerShell、TypeScript 和 JavaScript 写法正确，``powershell.exe`` 是命令。`n" -NoNewline -Encoding utf8
[void](Invoke-Real vale @('--config',(Join-Path $config '.vale.ini'),'--output=JSON','--',$goodTerms) 0)
Write-Host 'PASS: real Vale keeps the five brand rules and no longer flags context-dependent Chinese words'

# Vale finds absolute path forms in frontmatter, prose, links, images, code and code blocks.
$pathDoc = Join-Path $work 'paths.md'
$pathText = @'
---
source: C:\front\matter.md
---

# Paths

正文 C:\Users\name\a.md 结束。
正斜线 D:/Projects/x 结束。
[链接](C:/docs/a.md)
![图](D:\img\a.png)
[ref]: C:\ref\a.md
行内 `C:\Windows\System32` 代码。
文件 file:///C:/a.md 结束。
共享 \\server\share\a.md 结束。
Unix /etc/example.conf 结束。
[根相对](/docs/guide.md)
中文（C:\cn\a）、“D:\cn\b”、：/etc/cn、　C:\fw\a。

```text
C:\block\a.md
```

网址 https://example.com/a/b，[锚点](#paths)，相对 guide.md 与 ../assets/a.png，比例 1/2，and/or，//cdn.example/x，<b>粗</b>。
开关 运行 `tool /help`、/setup，/p:Configuration=Release 与 /quiet。
带扩展名 /index.html 与多段 /v2/api 仍报。

<!-- vale Wenlab.AbsolutePaths = NO -->
例外 C:\excepted\a.md 结束。
<!-- vale Wenlab.AbsolutePaths = YES -->
例外之后 C:\after\a.md 结束。
同行 <!-- vale Wenlab.AbsolutePaths = NO -->`D:\skip\a`<!-- vale Wenlab.AbsolutePaths = YES --> 之后 C:\same\line.md 结束。

| 路径 | 说明 |
| --- | --- |
| C:\cell\x.md | /etc/y |
'@
[IO.File]::WriteAllText($pathDoc, $pathText.Replace("`r`n", "`n") + "`n")
$pathVale = Invoke-Real vale @('--config',(Join-Path $config '.vale.ini'),'--output=JSON','--',$pathDoc) 1
$pathAlerts = @(($pathVale.Stdout | ConvertFrom-Json -AsHashtable).Values | ForEach-Object { $_ } | Where-Object { $_.Check -eq 'Wenlab.AbsolutePaths' })
$pathLines = $pathText.Replace("`r`n", "`n").Split("`n")
$expectedLines = @(for ($i = 0; $i -lt $pathLines.Count; $i++) { if ($pathLines[$i] -match '[A-Za-z]:[\\/]|file://|\\\\server|/etc|/docs|/index\.html' -and $pathLines[$i] -notmatch '^(例外|网址|开关) ') { $i + 1 } })
$actualLines = @($pathAlerts | ForEach-Object { [int]$_.Line } | Sort-Object -Unique)
if (Compare-Object $expectedLines $actualLines) { throw "Absolute path alerts on unexpected lines: expected $($expectedLines -join ','), got $($actualLines -join ',')." }
$cjkLine = [array]::IndexOf($pathLines, ($pathLines | Where-Object { $_ -like '中文（*' })) + 1
if (@($pathAlerts | Where-Object { $_.Line -eq $cjkLine }).Count -ne 4) { throw 'Paths next to Chinese punctuation or a full-width space were not all reported.' }
$extLine = [array]::IndexOf($pathLines, ($pathLines | Where-Object { $_ -like '带扩展名 *' })) + 1
if ((@($pathAlerts | Where-Object { $_.Line -eq $extLine } | ForEach-Object Match) -join ',') -ne '/index.html,/v2/api') { throw 'A slash path with an extension or several segments must still be reported.' }
$sameLine = @($pathAlerts | Where-Object { $_.Line -eq $pathLines.Count - 4 } | ForEach-Object Match)
$cellLine = @($pathAlerts | Where-Object { $_.Line -eq $pathLines.Count } | ForEach-Object Match)
if (($sameLine -join ',') -ne 'C:\same\line.md' -or ($cellLine -join ',') -ne 'C:\cell\x.md,/etc/y') { throw "An inline exception or table cell boundary is wrong: $($sameLine -join ',') / $($cellLine -join ',')" }
Write-Host 'PASS: real Vale reports absolute paths, skips URLs and relative paths, and honours a local exception'

# MD057 is disabled: rumdl ignores link targets; missing local files are left to lychee and root-relative links to Vale.
$linkRoot = Join-Path $work 'links'
[void][IO.Directory]::CreateDirectory((Join-Path $linkRoot 'docs'))
[void][IO.Directory]::CreateDirectory((Join-Path $linkRoot 'assets'))
[IO.File]::WriteAllText((Join-Path $linkRoot 'docs/guide.md'), "# Guide`n")
[IO.File]::WriteAllText((Join-Path $linkRoot 'assets/a.png'), 'png')
$linkDoc = Join-Path $linkRoot 'docs/links.md'
[IO.File]::WriteAllText($linkDoc, "# Links`n`n- [ok](guide.md)`n- ![img](../assets/a.png)`n- [missing](missing.md)`n- [case](Guide.md)`n- [root](/docs/guide.md)`n- [web](https://example.com/a)`n- [anchor](#links)`n")
$linkCheck = Invoke-Real rumdl @('check','--config',(Join-Path $config 'rumdl.toml'),'--no-code-block-tools','--no-cache','--deny-config-warnings','--fail-on','any','--output-format','json','--',$linkDoc) 0
if (@($linkCheck.Stdout | ConvertFrom-Json | Where-Object rule -eq 'MD057').Count) { throw 'MD057 must stay disabled.' }
$rootOnly = Join-Path $work 'root-link'
[void][IO.Directory]::CreateDirectory($rootOnly)
[IO.File]::WriteAllText((Join-Path $rootOnly 'root.md'), "# Root`n`nSee [guide](/docs/guide.md).`n")
$rootExit = Invoke-DocsAudit -Gate LocalGate -Path $rootOnly -ReportDirectory (Join-Path $work 'root-link-local')
$rootReport = Get-ChildItem -LiteralPath (Join-Path $work 'root-link-local') -Filter diagnosis.md -Recurse | Select-Object -First 1
$rootDiagnosis = Get-Content -LiteralPath $rootReport.FullName -Raw
if ($rootExit -ne 1 -or -not $rootDiagnosis.Contains('Wenlab.AbsolutePaths') -or $rootDiagnosis.Contains('MD057')) { throw 'A root-relative link must fail LocalGate through the Vale path rule, not MD057.' }
Write-Host 'PASS: MD057 is disabled and root-relative links still fail LocalGate through Vale'

# Vale must keep checking after a per-document runtime error and report both kinds of results.
$valeCase = Join-Path $PSScriptRoot ".vale-case-$([guid]::NewGuid().ToString('N'))"
[void][IO.Directory]::CreateDirectory($valeCase)
try {
    [IO.File]::WriteAllText((Join-Path $valeCase 'a-frontmatter.md'), "---`nkey: [unclosed`n---`n`n# Broken`n")
    [IO.File]::WriteAllText((Join-Path $valeCase 'b-terms.markdown'), "# Terms`n`nGithub`n")
    [IO.File]::WriteAllText((Join-Path $valeCase 'c-ok.md'), "# OK`n`nGitHub`n")
    [IO.File]::WriteAllText((Join-Path $valeCase 'c-path.md'), "# Path`n`nSee C:\abs\a.md.`n")
    $valeRun = Join-Path $work 'vale-gate'
    [void](Invoke-DocsAudit -Gate LocalGate -Path $valeCase -ReportDirectory $valeRun)
    $valeSummaryFile = Get-ChildItem -LiteralPath $valeRun -Filter summary.json -Recurse | Select-Object -First 1
    $valeResult = (Get-Content -LiteralPath $valeSummaryFile.FullName -Raw | ConvertFrom-Json).Results | Where-Object Tool -eq 'vale'
    if ($valeResult.Status -ne 'ERROR' -or @($valeResult.ExitCodes).Count -ne 4) { throw "Vale did not check all four documents: $($valeResult | ConvertTo-Json -Depth 6)" }
    if (@($valeResult.FileErrors).Count -ne 1 -or -not $valeResult.FileErrors[0].File.EndsWith('a-frontmatter.md')) { throw 'Vale frontmatter error was not attributed to its document.' }
    $termFindings = @($valeResult.Findings | Where-Object { $_.file.EndsWith('b-terms.markdown') })
    if ($termFindings.Count -ne 1 -or $termFindings[0].message -ne "请将 'Github' 写为 'GitHub'。") { throw "Vale .markdown finding missing or message reversed: $($valeResult.Findings | ConvertTo-Json -Depth 4)" }
    $valeDiagnosis = Get-Content -LiteralPath (Join-Path $valeSummaryFile.DirectoryName 'diagnosis.md') -Raw
    if (-not $valeDiagnosis.Contains('a-frontmatter.md') -or -not $valeDiagnosis.Contains('b-terms.markdown:3:1') -or -not $valeDiagnosis.Contains('c-path.md:3:5')) { throw 'Vale results are missing from diagnosis.' }
    if (@($valeResult.Findings | Where-Object { $_.file.EndsWith('c-path.md') -and $_.rule -eq 'Wenlab.AbsolutePaths' }).Count -ne 1) { throw 'Vale path finding after a broken document was not collected.' }
    $autoSource=Join-Path $valeCase 'd-autocorrect.md'
    [IO.File]::WriteAllText($autoSource,"# Test`n`n中文GitHub。`n")
    $autoRun=Join-Path $work 'autocorrect-only'
    $autoExit=Invoke-DocsAudit -Gate LocalGate -Path $autoSource -ReportDirectory $autoRun
    $autoReport=Get-ChildItem $autoRun -Filter summary.json -Recurse | Select-Object -First 1
    $autoSummary=Get-Content $autoReport.FullName -Raw | ConvertFrom-Json
    $autoResult=$autoSummary.Results | Where-Object Tool -eq autocorrect
    if($autoExit -ne 1 -or $autoResult.Findings.Count -ne 1){throw 'AutoCorrect-only failure has no structured diagnostic.'}
    $autoDiagnosis=Get-Content (Join-Path $autoReport.DirectoryName 'diagnosis.md') -Raw
    if(-not $autoDiagnosis.Contains('d-autocorrect.md:3:') -or -not $autoDiagnosis.Contains('中文GitHub。') -or -not $autoDiagnosis.Contains('中文 GitHub。')){throw 'AutoCorrect location or replacement is missing from diagnosis.'}
    $legacyAuto=Invoke-Real autocorrect @('--lint','--strict','--config',(Join-Path $config '.autocorrectrc'),'--',$autoSource) 1
    $legacyFindings=@(& $module {param($text) Get-AutoCorrectFindings $text} $legacyAuto.Stdout)
    if($legacyFindings.Count -ne 1 -or $legacyFindings[0].New -ne '中文 GitHub。'){throw 'Historical colored AutoCorrect diffs were not parsed.'}
} finally { Remove-Item -LiteralPath $valeCase -Recurse -Force }
Write-Host 'PASS: real Vale continues after a document error and reports every finding'

$badStructure = Join-Path $work 'structure.md'
Set-Content -LiteralPath $badStructure -Value "# Test`n`n### Level`n`n```````ncode`n```````n" -NoNewline -Encoding utf8
$rumdl = Invoke-Real rumdl @('check','--config',(Join-Path $config 'rumdl.toml'),'--no-code-block-tools','--no-cache','--deny-config-warnings','--output-format','json','--',$badStructure) 1
$diagnostics = @($rumdl.Stdout | ConvertFrom-Json)
if ('MD001' -notin $diagnostics.rule -or 'MD040' -notin $diagnostics.rule) { throw 'rumdl did not detect heading skip and missing code language.' }
Write-Host 'PASS: real rumdl heading and code language rules'

$badSpell = Join-Path $work 'spelling.md'
Set-Content -LiteralPath $badSpell -Value "# Test`n`nThisss izzz spelinggg.`n" -NoNewline -Encoding utf8
[void](Invoke-Real cspell @('lint','--config',(Join-Path $config 'cspell.json'),'--no-progress','--no-summary','--',$badSpell) 1)
$badFormat = Join-Path $work 'formatting.md'
Set-Content -LiteralPath $badFormat -Value "# Test`n`n-   text`n" -NoNewline -Encoding utf8
[void](Invoke-Real prettier @('--check','--config',(Join-Path $config '.prettierrc.json'),'--ignore-path',(Join-Path $config '.prettierignore'),'--',$badFormat) 1)
Write-Host 'PASS: real CSpell and Prettier failure exits'

$prettierArgs = @('--config',(Join-Path $config '.prettierrc.json'),'--ignore-path',(Join-Path $config '.prettierignore'))
$asterisk = Join-Path $work 'emphasis-asterisk.md'
Set-Content -LiteralPath $asterisk -Value "# Test`n`nText with *near* and （*括号内*）, plus **strong**.`n" -NoNewline -Encoding utf8
[void](Invoke-Real rumdl @('check','--config',(Join-Path $config 'rumdl.toml'),'--no-code-block-tools','--no-cache','--deny-config-warnings','--',$asterisk) 0)
[void](Invoke-Real prettier ($prettierArgs + @('--check','--',$asterisk)) 0)
$underscore = Join-Path $work 'emphasis-underscore.md'
Set-Content -LiteralPath $underscore -Value "# Test`n`nText with _near_ and _outer *inner*_ here.`n" -NoNewline -Encoding utf8
$formatted = (Invoke-Real prettier ($prettierArgs + @('--',$underscore)) 0).Stdout
if (-not $formatted.Contains('*near*')) { throw "Prettier did not print emphasis with asterisks: $formatted" }
if (-not $formatted.Contains('_outer *inner*_')) { throw "Prettier merged nested emphasis markers: $formatted" }
Write-Host 'PASS: real Prettier emphasis uses asterisks consistent with rumdl MD049'
$embedded = Join-Path $work 'embedded-code.md'
Set-Content -LiteralPath $embedded -Value "# Test`n`n``````md`n-   bad   list`n```````n`n``````json`n{`"a`":1}`n```````n" -NoNewline -Encoding utf8
[void](Invoke-Real prettier ($prettierArgs + @('--check','--',$embedded)) 0)
Write-Host 'PASS: real Prettier leaves code block content unformatted'
$crlf = Join-Path $work 'line-endings-crlf.md'
[IO.File]::WriteAllText($crlf, "# Test`r`n`r`n- item one`r`n- item two`r`n")
[void](Invoke-Real prettier ($prettierArgs + @('--check','--',$crlf)) 0)
$crlfOutput = (Invoke-Real prettier ($prettierArgs + @('--',$crlf)) 0).Stdout
if ($crlfOutput -cne [IO.File]::ReadAllText($crlf)) { throw 'Prettier output changed CRLF line endings.' }
Write-Host 'PASS: real Prettier neither checks nor rewrites CRLF line endings'

# Preview API batches must match the old CLI, preserve sources and continue after syntax errors.
$invalid=Join-Path $work 'invalid.json'
[IO.File]::WriteAllText($invalid,'{"value":')
$previewRoot=Join-Path $work 'batch-preview'
[void][IO.Directory]::CreateDirectory($previewRoot)
$previewInputs=@($asterisk,$underscore,$embedded,$crlf,$badFormat,$invalid,$badSpell)
$plan=@($previewInputs | ForEach-Object {@{File=[IO.Path]::GetFileName($_);Source=$_;Target=(Join-Path $previewRoot ([IO.Path]::GetFileName($_)))}})
$requestPath=Join-Path $work 'preview-request.json'
@{PreviewRoot=$previewRoot;Config=(Join-Path $config '.prettierrc.json');IgnorePath=(Join-Path $config '.prettierignore');Files=$plan} | ConvertTo-Json -Depth 8 | Set-Content $requestPath -Encoding utf8
$sourceHashes=@{}
foreach($entry in $plan){$sourceHashes[$entry.Source]=(Get-FileHash $entry.Source).Hash}
$batchOutput=& $module {param($helper,$request) $node=Get-AuditExecutable node;Invoke-AuditProcess $node @($helper,$request) 30} (Join-Path $tool 'Format-Previews.mjs') $requestPath
if($batchOutput.ExitCode -ne 0 -or $batchOutput.TimedOut){throw "Preview batch failed: $($batchOutput.Stderr)"}
$records=@($batchOutput.Stdout | ConvertFrom-Json)
if($records.Count -ne $plan.Count){throw 'Preview batch skipped files.'}
foreach($entry in $plan){
    if((Get-FileHash $entry.Source).Hash -ne $sourceHashes[$entry.Source]){throw 'Preview batch modified a source.'}
    $record=$records | Where-Object File -eq $entry.File
    if($entry.Source -eq $invalid){
        if($record.PreviewStatus -ne 'UNCHANGED_FORMAT_ERROR' -or (Get-FileHash $entry.Target).Hash -ne $sourceHashes[$entry.Source]){throw 'Invalid syntax did not retain the original preview.'}
    }else{
        $expected=(Invoke-Real prettier ($prettierArgs+@('--',$entry.Source)) 0).Stdout
        if($record.PreviewStatus -ne 'FORMATTED' -or [IO.File]::ReadAllText($entry.Target) -cne $expected){throw "Batch preview differs from the CLI for $($entry.File)."}
    }
}
$plan[0].Target=$plan[0].Source
@{PreviewRoot=$previewRoot;Config=(Join-Path $config '.prettierrc.json');IgnorePath=(Join-Path $config '.prettierignore');Files=$plan} | ConvertTo-Json -Depth 8 | Set-Content $requestPath -Encoding utf8
$rejected=& $module {param($helper,$request) Invoke-AuditProcess (Get-AuditExecutable node) @($helper,$request) 30} (Join-Path $tool 'Format-Previews.mjs') $requestPath
if($rejected.ExitCode -ne 2 -or (Get-FileHash $plan[0].Source).Hash -ne $sourceHashes[$plan[0].Source]){throw 'Preview worker accepted a source destination.'}
Write-Host 'PASS: batched preview parity, CRLF, syntax error continuation and source protection'

# Check API uses the same configuration and returns a result for every file, even after a parse error.
$checkRequest=Join-Path $work 'check-request.json'
@{Config=(Join-Path $config '.prettierrc.json');IgnorePath=(Join-Path $config '.prettierignore');Files=$plan} | ConvertTo-Json -Depth 8 | Set-Content $checkRequest -Encoding utf8
$checkOutput=& $module {param($helper,$request) Invoke-AuditProcess (Get-AuditExecutable node) @($helper,$request) 30} (Join-Path $tool 'Check-Markdown.mjs') $checkRequest
$checks=@($checkOutput.Stdout | ConvertFrom-Json)
if($checkOutput.ExitCode -ne 2 -or $checks.Count -ne $plan.Count){throw 'Check API did not preserve errors or file coverage.'}
foreach($entry in $plan){
    $record=$checks | Where-Object File -eq $entry.File
    $expected=if($entry.Source -eq $invalid){2}elseif($entry.Source -in @($underscore,$badFormat)){1}else{0}
    [void](Invoke-Real prettier ($prettierArgs+@('--check','--',$entry.Source)) $expected)
    $expectedStatus=if($expected -eq 2){'ERROR'}elseif($expected -eq 1){'FAIL'}else{'PASS'}
    if($record.Status -ne $expectedStatus -or (Get-FileHash $entry.Source).Hash -ne $sourceHashes[$entry.Source]){throw "Check API parity or source invariant failed for $($entry.File)."}
}
Write-Host 'PASS: read-only Prettier check API matches CLI including errors and CRLF'

# Both APIs must share EditorConfig and fingerprints; drifting output must never be offered as repair.
$guardDir=Join-Path $work 'stability'
[void][IO.Directory]::CreateDirectory($guardDir)
[IO.File]::WriteAllText((Join-Path $guardDir '.editorconfig'),"root = true`n`n[*]`nmax_line_length = 60`n")
$unstable=Join-Path $guardDir 'unstable.md'
[IO.File]::WriteAllText($unstable,"# Test`n`n- item`n      text`n        ![[a.png]]`n- item`n")
$guardPreview=Join-Path $guardDir 'preview'
[void][IO.Directory]::CreateDirectory($guardPreview)
$guardPlan=@(@{File='unstable.md';Source=$unstable;Target=(Join-Path $guardPreview 'unstable.md')},@{File='stable.md';Source=$asterisk;Target=(Join-Path $guardPreview 'stable.md')})
$guardRequest=Join-Path $guardDir 'request.json'
@{PreviewRoot=$guardPreview;Config=(Join-Path $config '.prettierrc.json');IgnorePath=(Join-Path $config '.prettierignore');Files=$guardPlan} | ConvertTo-Json -Depth 8 | Set-Content $guardRequest -Encoding utf8
$guardOutput=& $module {param($helper,$request) Invoke-AuditProcess (Get-AuditExecutable node) @($helper,$request) 30} (Join-Path $tool 'Format-Previews.mjs') $guardRequest
$guardRecords=@($guardOutput.Stdout | ConvertFrom-Json)
if($guardRecords[0].PreviewStatus -ne 'UNSTABLE_FORMAT' -or (Get-FileHash $guardPlan[0].Target).Hash -ne (Get-FileHash $unstable).Hash){throw 'Non-idempotent output was offered as a repair preview.'}
if($guardRecords[0].Configuration.Options.printWidth -ne 60 -or -not $guardRecords[0].SecondPassPerformed){throw 'Preview did not apply EditorConfig or verify the changed candidate.'}
if($guardRecords[1].SecondPassPerformed){throw 'Unchanged text was unnecessarily formatted twice.'}
$guardCheck=& $module {param($helper,$request) Invoke-AuditProcess (Get-AuditExecutable node) @($helper,$request) 30} (Join-Path $tool 'Check-Markdown.mjs') $guardRequest
$guardChecks=@($guardCheck.Stdout | ConvertFrom-Json)
if($guardChecks[0].Configuration.Fingerprint -ne $guardRecords[0].Configuration.Fingerprint){throw 'Check and preview resolved different effective configuration.'}
if(-not @($guardRecords[0].Configuration.Files | Where-Object {$_.Path -like '*prettier-plugin-asterisk-emphasis.mjs' -and $_.Sha256}).Count){throw 'Local plugin fingerprint is missing.'}
$guardPlan[0].ExpectedFingerprint='stale-fingerprint'
@{PreviewRoot=$guardPreview;Config=(Join-Path $config '.prettierrc.json');IgnorePath=(Join-Path $config '.prettierignore');Files=$guardPlan} | ConvertTo-Json -Depth 8 | Set-Content $guardRequest -Encoding utf8
$mismatch=& $module {param($helper,$request) Invoke-AuditProcess (Get-AuditExecutable node) @($helper,$request) 30} (Join-Path $tool 'Format-Previews.mjs') $guardRequest
if(@($mismatch.Stdout | ConvertFrom-Json)[0].PreviewStatus -ne 'CONFIGURATION_MISMATCH'){throw 'A stale check configuration was accepted for the preview.'}
Write-Host 'PASS: stability isolation, shared EditorConfig, plugin fingerprints and configuration drift rejection'

$badLocal = Join-Path $work 'local.md'
$localReportPath = Join-Path $work 'local.json'
Set-Content -LiteralPath $badLocal -Value "# Links`n`n[Missing](missing.md)`n`n[Anchor](#absent)`n" -Encoding utf8
[void](Invoke-Real lychee @('--config',(Join-Path $config 'lychee.toml'),'--offline','--include-fragments','--no-progress','--format','json','--output',$localReportPath,'--',$badLocal) 2)
$localReport = Get-Content -LiteralPath $localReportPath -Raw | ConvertFrom-Json -AsHashtable
$localFindings = @(& $module {param($report) Get-LinkFindings $report} $localReport)
if ($localFindings.Count -ne 2 -or @($localFindings | Where-Object Category -ne 'FAIL').Count) { throw 'Expected two real local file/fragment failures.' }
Write-Host 'PASS: real lychee missing local file and anchor'

# Start one bounded local helper. The server never binds to non-loopback IPs.
$serverInfo = [Diagnostics.ProcessStartInfo]::new()
$serverInfo.FileName = (Get-Command python -CommandType Application | Select-Object -First 1).Source
$serverInfo.ArgumentList.Add('-u')
$serverInfo.ArgumentList.Add((Join-Path $PSScriptRoot 'http_fixture.py'))
$serverInfo.UseShellExecute = $false
$serverInfo.CreateNoWindow = $true
$serverInfo.RedirectStandardOutput = $true
$serverInfo.RedirectStandardError = $true
$server = [Diagnostics.Process]::new()
$server.StartInfo = $serverInfo
try {
    [void]$server.Start()
    $portRead = $server.StandardOutput.ReadLineAsync()
    if (-not $portRead.Wait(5000)) { throw 'Loopback server startup timeout.' }
    $port = [int]$portRead.Result
    if ($port -le 0) { throw 'Loopback server did not return a port.' }
    foreach ($status in @('401','403','429','500','404','410','timeout')) {
        $source = Join-Path $work "http-$status.md"
        $jsonPath = Join-Path $work "http-$status.json"
        Set-Content -LiteralPath $source -Value "# Links`n`n[Test](http://127.0.0.1:$port/$status)`n" -Encoding utf8
        [void](Invoke-Real lychee @('--config',(Join-Path $config 'lychee.toml'),'--no-progress','--timeout','1','--max-retries','0','--format','json','--output',$jsonPath,'--',$source) 2)
        $report = Get-Content -LiteralPath $jsonPath -Raw | ConvertFrom-Json -AsHashtable
        $findings = @(& $module {param($report) Get-LinkFindings $report} $report)
        $expected = if ($status -in @('404','410')) {'FAIL'} else {'REVIEW'}
        if ($findings.Count -ne 1 -or $findings[0].Category -ne $expected) { throw "lychee $status was not classified as $expected" }
        if ($status -eq 'timeout' -and $findings[0].Map -ne 'timeout_map') { throw 'Expected real lychee timeout_map.' }
        $secondSource=Join-Path $work "http-$status-second.md"
        Copy-Item -LiteralPath $source -Destination $secondSource
        $inputList=Join-Path $work "http-$status-files.txt"
        [IO.File]::WriteAllLines($inputList,[string[]]@($source,$secondSource),[Text.UTF8Encoding]::new($false))
        $batchJson=Join-Path $work "http-$status-batch.json"
        [void](Invoke-Real lychee @('--config',(Join-Path $config 'lychee.toml'),'--no-progress','--timeout','1','--max-retries','0','--format','json','--output',$batchJson,'--files-from',$inputList) 2)
        $batchReport=Get-Content $batchJson -Raw | ConvertFrom-Json -AsHashtable
        $batchFindings=@(& $module {param($report) Get-LinkFindings $report} $batchReport)
        if($batchFindings.Count -ne 2 -or @($batchFindings | Where-Object Category -ne $expected).Count){throw "lychee file-list lost source attribution or status classification for $status."}
        Write-Host "PASS: real HTTP $status -> $expected"
    }
} finally {
    if (-not $server.HasExited) { $server.Kill($true); $server.WaitForExit() }
    $server.Dispose()
}
foreach ($file in $before.Keys) { if((Get-FileHash -LiteralPath $file).Hash -ne $before[$file]) {throw "Changed doc: $file"} }
Write-Host "Real integration tests PASS. Evidence: $work"
