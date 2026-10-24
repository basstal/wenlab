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

    $none = Invoke-Case -Name 'none' -ExpectedExit 1
    if ((Get-Status $none.Summary 'rumdl') -ne 'FAIL' -or (Get-Status $none.Summary 'lychee-local') -ne 'FAIL') { throw 'Without a project config, MD036 and the missing link must fail.' }
    if ($none.Summary.ProjectConfig.Found) { throw 'No project config should be reported as found.' }
    if ($none.Diagnosis.Contains('MD057')) { throw 'MD057 is disabled; the missing link is reported by lychee only.' }
    Write-Host 'PASS: without .wenlab/docs-audit.json the default rules apply'

    [IO.File]::WriteAllText($config, '{ "rumdl": { "disable": ["MD036"] }, "lychee": { "exclude": ["/src/"] } }', $utf8)
    $configured = Invoke-Case -Name 'configured' -ExpectedExit 0
    if (-not $configured.Summary.ProjectConfig.Found -or @($configured.Summary.ProjectConfig.RumdlDisable) -notcontains 'MD036') { throw 'Project config was not recorded in the summary.' }
    if (-not $configured.Diagnosis.Contains('MD036') -or -not $configured.Diagnosis.Contains('/src/')) { throw 'Diagnosis does not list the project overrides.' }
    Write-Host 'PASS: .wenlab/docs-audit.json disables rumdl rules and excludes link patterns'

    $index = 0
    foreach ($bad in @('{ "rumdl": { "disable": ["NOPE"] } }', '{ "prettier": {} }', '{ "lychee": { "exclude": ["("] } }', '{ not json')) {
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
