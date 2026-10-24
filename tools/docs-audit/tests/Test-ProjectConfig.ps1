#requires -Version 7.2
# Real CLI regression: an audited project's .wenlab/docs-audit.json can disable rumdl rules and
# exclude link patterns; an invalid file fails closed.
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot '../DocsAudit.psm1') -Force
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../..'))
$id = [guid]::NewGuid().ToString('N')
$temp = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
$project = Join-Path $temp "wenlab-audit-config-$id"
$output = Join-Path $root ".tmp/docs-audit/config-tests/$id"
$utf8 = [Text.UTF8Encoding]::new($false)
$config = Join-Path $project '.wenlab/docs-audit.json'

function Invoke-Case {
    param([string]$Name, [int]$ExpectedExit)
    $code = Invoke-DocsAudit -Gate LocalGate -Path (Join-Path $project 'docs') -ReportDirectory (Join-Path $output $Name)
    $summaryFile = Get-ChildItem -LiteralPath (Join-Path $output $Name) -Filter summary.json -Recurse | Select-Object -First 1
    if ($code -ne $ExpectedExit) { throw "$Name expected exit $ExpectedExit, got $code." }
    return @{
        Summary = (Get-Content -LiteralPath $summaryFile.FullName -Raw | ConvertFrom-Json)
        Diagnosis = (Get-Content -LiteralPath (Join-Path $summaryFile.DirectoryName 'diagnosis.md') -Raw)
    }
}

function Get-Status($Summary, [string]$Tool) { return ($Summary.Results | Where-Object Tool -eq $Tool).Status }

[void][IO.Directory]::CreateDirectory((Join-Path $project 'docs'))
[void][IO.Directory]::CreateDirectory((Join-Path $project '.wenlab'))
try {
    & git init -q -- $project
    if ($LASTEXITCODE -ne 0) { throw 'git init failed.' }
    [IO.File]::WriteAllText((Join-Path $project '.wenlab/dictionary.txt'), "Readme`n", $utf8)
    # MD036 (bold paragraph used as a heading) and a link into a source tree that is not present.
    [IO.File]::WriteAllText((Join-Path $project 'docs/readme.md'), "# Readme`n`n**Overview**`n`nSee [the code](../src/app.cs).`n", $utf8)
    # Half-width quotes in Chinese text fail the Vale rule Wenlab.Quotes.
    [IO.File]::WriteAllText((Join-Path $project 'docs/zh.md'), "# 说明`n`n核心是`"友好`"。`n", $utf8)

    $none = Invoke-Case -Name 'none' -ExpectedExit 1
    if ((Get-Status $none.Summary 'rumdl') -ne 'FAIL' -or (Get-Status $none.Summary 'lychee-local') -ne 'FAIL' -or (Get-Status $none.Summary 'vale') -ne 'FAIL') { throw 'Without a project config, MD036, the missing link and the quotes must fail.' }
    if ($none.Summary.ProjectConfig.Found) { throw 'No project config should be reported as found.' }
    if ($none.Diagnosis.Contains('MD057')) { throw 'MD057 is disabled; the missing link is reported by lychee only.' }
    if ((Get-Status $none.Summary 'filenames') -ne 'PASS') { throw 'The file name check must run by default and accept readme.md and zh.md.' }
    Write-Host 'PASS: without .wenlab/docs-audit.json the default rules apply'

    $overrides = '"rumdl": { "disable": ["MD036"] }, "lychee": { "exclude": ["/src/"] }, "vale": { "disable": ["Wenlab.Quotes"] }'
    [IO.File]::WriteAllText($config, "{ $overrides }", $utf8)
    $configured = Invoke-Case -Name 'configured' -ExpectedExit 0
    if (-not $configured.Summary.ProjectConfig.Found -or @($configured.Summary.ProjectConfig.RumdlDisable) -notcontains 'MD036' -or @($configured.Summary.ProjectConfig.ValeDisable) -notcontains 'Wenlab.Quotes') { throw 'Project config was not recorded in the summary.' }
    if (-not $configured.Diagnosis.Contains('MD036') -or -not $configured.Diagnosis.Contains('/src/') -or -not $configured.Diagnosis.Contains('Wenlab.Quotes')) { throw 'Diagnosis does not list the project overrides.' }
    Write-Host 'PASS: .wenlab/docs-audit.json disables rumdl and Vale rules and excludes link patterns'

    # File names (on by default): letters of either case, digits, Chinese and hyphens; no spaces, dots,
    # underscores, other non-ASCII characters or other ASCII symbols.
    $badNames = @('docs/User_Guide.md', 'docs/中文 名.md', 'docs/说明（草稿）.md', 'docs/a&b.md', 'docs/AGENTS.md-编写规范.md')
    $goodNames = @('docs/CHANGELOG.md', 'docs/中文-Guide.md', 'docs/AGENTS-md-编写规范.md')
    foreach ($name in $badNames + $goodNames) { [IO.File]::WriteAllText((Join-Path $project $name), "# Notes`n`nNone.`n", $utf8) }
    try {
        $named = Invoke-Case -Name 'filenames' -ExpectedExit 1
        $nameResult = $named.Summary.Results | Where-Object Tool -eq 'filenames'
        $reported = @($nameResult.Findings | ForEach-Object File | Sort-Object)
        if ($nameResult.Status -ne 'FAIL' -or ($reported -join ',') -ne (($badNames | Sort-Object) -join ',')) { throw "File name check mismatch: $($nameResult | ConvertTo-Json -Depth 5)" }
        foreach ($name in $badNames) { if (-not $named.Diagnosis.Contains($name)) { throw "Diagnosis does not list $name." } }
        [IO.File]::WriteAllText($config, "{ $overrides, `"fileNames`": { `"enabled`": false } }", $utf8)
        $off = Invoke-Case -Name 'filenames-off' -ExpectedExit 0
        if (@($off.Summary.Results | Where-Object Tool -eq 'filenames').Count -or -not $off.Diagnosis.Contains('文件名检查：未启用')) { throw 'fileNames.enabled false must skip the check.' }
    } finally { foreach ($name in $badNames + $goodNames) { Remove-Item -LiteralPath (Join-Path $project $name) -Force } }
    Write-Host 'PASS: the file name check runs by default and .wenlab/docs-audit.json can turn it off'

    $index = 0
    foreach ($bad in @('{ "rumdl": { "disable": ["NOPE"] } }', '{ "prettier": {} }', '{ "lychee": { "exclude": ["("] } }', '{ not json', '{ "vale": { "disable": ["Wenlab.Nope"] } }', '{ "vale": { "disable": ["MD036"] } }', '{ "fileNames": { "enabled": "yes" } }', '{ "fileNames": { "other": true } }')) {
        $index++
        [IO.File]::WriteAllText($config, $bad, $utf8)
        $invalid = Invoke-Case -Name "invalid-$index" -ExpectedExit 2
        if (-not (@($invalid.Summary.Results | Where-Object Tool -eq 'orchestrator').Message -match 'project audit config')) { throw "Invalid config did not fail closed: $bad" }
    }
    Write-Host 'PASS: invalid .wenlab/docs-audit.json returns ERROR'
} finally {
    $resolved = [IO.Path]::GetFullPath($project)
    if (-not $resolved.StartsWith($temp) -or [IO.Path]::GetFileName($resolved) -ne "wenlab-audit-config-$id") { throw 'Unsafe test cleanup path.' }
    if (Test-Path -LiteralPath $resolved) { Remove-Item -LiteralPath $resolved -Recurse -Force }
}
Write-Host 'Project config tests PASS.'
