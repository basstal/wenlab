#requires -Version 7.2
# Real CLI regression: CSpell always uses the wenlab dictionary, adds the project's
# .wenlab/dictionary.txt when present, and appends -Dictionary without replacing either.
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot '../DocsAudit.psm1') -Force
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../..'))
$id = [guid]::NewGuid().ToString('N')
$temp = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
$project = Join-Path $temp "wenlab-audit-dictionary-$id"
$output = Join-Path $root ".tmp/docs-audit/dictionary-tests/$id"
$toolDictionary = [IO.Path]::GetFullPath((Join-Path $root '.wenlab/dictionary.txt'))
$toolHash = (Get-FileHash -LiteralPath $toolDictionary).Hash
$utf8 = [Text.UTF8Encoding]::new($false)
$projectDictionary = Join-Path $project '.wenlab/dictionary.txt'
$extraDictionary = Join-Path $project 'config/words.txt'

function Invoke-Case {
    param([string]$Name, [int]$ExpectedExit, [bool]$ExpectWarning, [string]$Dictionary)
    $code = Invoke-DocsAudit -Gate LocalGate -Path (Join-Path $project 'docs') -ReportDirectory (Join-Path $output $Name) -Dictionary $Dictionary
    $summaryFile = Get-ChildItem -LiteralPath (Join-Path $output $Name) -Filter summary.json -Recurse | Select-Object -First 1
    $summary = Get-Content -LiteralPath $summaryFile.FullName -Raw | ConvertFrom-Json
    $diagnosis = Get-Content -LiteralPath (Join-Path $summaryFile.DirectoryName 'diagnosis.md') -Raw
    if ($code -ne $ExpectedExit) { throw "$Name expected exit $ExpectedExit, got $code." }
    $warned = @($summary.Warnings | Where-Object { $_ -like '项目词典不存在*' }).Count -eq 1
    if ($warned -ne $ExpectWarning) { throw "$Name expected missing-dictionary warning=$ExpectWarning." }
    if ($ExpectWarning -and -not $diagnosis.Contains('项目词典不存在')) { throw "$Name diagnosis omits the warning." }
    if (-not $diagnosis.Contains("wenlab 词典（兜底）：``$toolDictionary``")) { throw "$Name diagnosis omits the wenlab dictionary." }
    # Settings and warnings are listed right before the GUI command, or before the rerun command without a GUI.
    $section = $diagnosis.IndexOf('## 配置与警告')
    $gui = $diagnosis.IndexOf('## 打开 GUI 全量规则比对')
    $next = if ($gui -ge 0) { $gui } else { $diagnosis.IndexOf('## 重新运行') }
    if ($section -lt 0 -or $section -gt $next -or $diagnosis.IndexOf('## 定位与修复建议') -gt $section) { throw "$Name diagnosis does not place settings and warnings before the GUI section." }
    return @{ Summary = $summary; Diagnosis = $diagnosis }
}

[void][IO.Directory]::CreateDirectory((Join-Path $project 'docs'))
[void][IO.Directory]::CreateDirectory((Join-Path $project 'config'))
try {
    & git init -q -- $project
    if ($LASTEXITCODE -ne 0) { throw 'git init failed.' }
    # rumdl is only in the wenlab dictionary; the other two words only in project/extra dictionaries.
    [IO.File]::WriteAllText((Join-Path $project 'docs/readme.md'), "# Readme`n`nThe rumdl check accepts Zyxwvutq and Qwvbnmlk.`n", $utf8)

    $none = Invoke-Case -Name 'none' -ExpectedExit 1 -ExpectWarning $true
    $cspell = $none.Summary.Results | Where-Object Tool -eq 'cspell'
    # Six tool checks plus the default file name check.
    if ($cspell.Status -ne 'FAIL' -or @($none.Summary.Results).Count -ne 7) { throw 'Missing project dictionary must warn and continue with every LocalGate check.' }
    Write-Host 'PASS: missing project dictionary warns and the audit continues'

    [IO.File]::WriteAllText($extraDictionary, "Zyxwvutq`nQwvbnmlk`n", $utf8)
    [void](Invoke-Case -Name 'extra-only' -ExpectedExit 0 -ExpectWarning $true -Dictionary 'config/words.txt')
    Write-Host 'PASS: -Dictionary is added even without a project dictionary; the warning remains'

    [void][IO.Directory]::CreateDirectory((Split-Path $projectDictionary))
    [IO.File]::WriteAllText($projectDictionary, "Zyxwvutq`nQwvbnmlk`n", $utf8)
    $default = Invoke-Case -Name 'project' -ExpectedExit 0 -ExpectWarning $false
    if (-not $default.Diagnosis.Contains("项目词典：``$projectDictionary``")) { throw 'Diagnosis does not show the project dictionary.' }
    Write-Host 'PASS: .wenlab/dictionary.txt is used by default with the wenlab dictionary'

    [IO.File]::WriteAllText($projectDictionary, "Zyxwvutq`n", $utf8)
    [IO.File]::WriteAllText($extraDictionary, "Qwvbnmlk`n", $utf8)
    $projectHash = (Get-FileHash -LiteralPath $projectDictionary).Hash
    $both = Invoke-Case -Name 'both' -ExpectedExit 0 -ExpectWarning $false -Dictionary 'config/words.txt'
    $expectedExtra = [IO.Path]::GetFullPath($extraDictionary)
    if ($both.Summary.Dictionary.Extra -ne $expectedExtra) { throw "Relative -Dictionary did not resolve against the project root: $($both.Summary.Dictionary.Extra)" }
    if (-not $both.Diagnosis.Contains("-Dictionary '$expectedExtra'")) { throw 'Rerun command omits -Dictionary.' }
    if ((Get-FileHash -LiteralPath $projectDictionary).Hash -ne $projectHash) { throw 'Audit modified the project dictionary.' }
    Write-Host 'PASS: -Dictionary is appended without replacing the project or wenlab dictionaries'

    $missing = Invoke-Case -Name 'missing' -ExpectedExit 2 -ExpectWarning $false -Dictionary 'config/absent.txt'
    if (-not (@($missing.Summary.Results | Where-Object Tool -eq 'orchestrator').Message -match 'Dictionary not found')) { throw 'Missing -Dictionary did not fail closed.' }
    Write-Host 'PASS: missing -Dictionary file returns ERROR'

    $self = Invoke-DocsAudit -Gate LocalGate -Path (Join-Path $root 'tools/docs-audit/tests/fixtures') -ReportDirectory (Join-Path $output 'self')
    $selfSummary = Get-ChildItem -LiteralPath (Join-Path $output 'self') -Filter summary.json -Recurse | Select-Object -First 1 | Get-Content -Raw | ConvertFrom-Json
    if ($self -ne 0 -or @($selfSummary.Warnings).Count -or -not $selfSummary.Dictionary.ProjectIsBase) { throw 'Auditing wenlab itself must use .wenlab/dictionary.txt as both fallback and project dictionary without a warning.' }
    Write-Host 'PASS: wenlab self-audit uses .wenlab/dictionary.txt once and does not warn'

    if ((Get-FileHash -LiteralPath $toolDictionary).Hash -ne $toolHash) { throw 'Audit modified the wenlab dictionary.' }
} finally {
    $resolved = [IO.Path]::GetFullPath($project)
    if (-not $resolved.StartsWith($temp) -or [IO.Path]::GetFileName($resolved) -ne "wenlab-audit-dictionary-$id") { throw 'Unsafe test cleanup path.' }
    if (Test-Path -LiteralPath $resolved) { Remove-Item -LiteralPath $resolved -Recurse -Force }
}
Write-Host 'Project dictionary tests PASS.'
