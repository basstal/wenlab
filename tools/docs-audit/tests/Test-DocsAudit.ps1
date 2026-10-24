#requires -Version 7.2
# Contract tests use the real docs/Git scope and mock unavailable CLI responses.
# They do not install tools or make network requests.
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot '../DocsAudit.psm1') -Force
$module = Get-Module DocsAudit
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../..'))
# Archive directories (any case) inside the scope are not audited.
$expectedFiles = @(Get-ChildItem -LiteralPath (Join-Path $root 'docs') -Recurse -File -Force | Where-Object { $_.Extension -in @('.md','.markdown') -and 'archive' -notin @([IO.Path]::GetRelativePath((Join-Path $root 'docs'), $_.DirectoryName).Split([char[]]@('\','/'))) }).Count
if (-not $expectedFiles) { throw 'Tests require Markdown documents in docs.' }
& $module {
    $script:CheckCalls=@()
    # Defined at this level so the mock below stays within the Nexus Guard nesting limit.
    $script:ValeAlert = @{ Check = 'Wenlab.Terms'; Message = 'simulated term alert'; Severity = 'error'; Line = 3; Span = 1,6; Match = 'Github' }
    $script:RealProcess = ${function:Invoke-AuditProcess}
    function script:New-AuditReviewArtifacts { return @{Status='NOT_GENERATED_FOR_MOCKS'} }
    function script:Get-AuditExecutable {
        param([string]$Name)
        if ($Name -eq 'git') { return (Get-Command git -CommandType Application | Select-Object -First 1).Source }
        if ($script:Scenario -eq 'missing' -and $Name -eq 'vale') { throw 'Simulated missing vale' }
        return "mock-$Name"
    }
    function script:Get-NpmAuditTool {
        param([string]$Package,[string]$Version)
        return @{ Executable = "mock-$Package"; Prefix = @(); Version = $Version }
    }
    function script:Invoke-AuditProcess {
        param([string]$Executable,[string[]]$Arguments,[int]$TimeoutSeconds,[string]$WorkingDirectory=$script:Root)
        if ($Executable -notlike 'mock-*') { return (& $script:RealProcess $Executable $Arguments $TimeoutSeconds $WorkingDirectory) }
        $tool = $Executable.Substring(5)
        $response = @{ ExitCode = 0; Stdout = ''; Stderr = ''; TimedOut = $false }
        if ($tool -eq 'rumdl') { $response.Stdout = '[]' }
        if ($tool -eq 'autocorrect') { $response.Stdout = '{"count":0,"messages":[]}' }
        if ('--version' -in $Arguments) {
            $response.Stdout = switch ($tool) { 'autocorrect' {'AutoCorrect 2.16.3'}; 'rumdl' {'rumdl 0.3.0'}; 'vale' {'vale version v3.24.0'}; 'lychee' {'lychee 0.24.2'}; default {"$tool mock-version"} }
            return $response
        }
        $script:CheckCalls+=@{Tool=$tool;Arguments=$Arguments;TimeoutSeconds=$TimeoutSeconds}
        switch ($script:Scenario) {
            'quality' { if ($tool -eq 'cspell') { $response.ExitCode = 1 } }
            'runtime' { if ($tool -eq 'prettier') { $response.ExitCode = 2 } }
            'timeout' { if ($tool -eq 'cspell') { $response.TimedOut = $true } }
            'launchError' { if ($tool -eq 'cspell') { throw 'Simulated process start failure' } }
            'precedence' {
                if ($tool -eq 'cspell') { $response.ExitCode = 1 }
                if ($tool -eq 'prettier') { $response.ExitCode = 2 }
            }
        }
        if($tool -eq 'prettier' -and [IO.Path]::GetFileName($Arguments[0]) -eq 'Check-Markdown.mjs' -and $response.ExitCode -eq 0){
            $request=Get-Content -LiteralPath $Arguments[-1] -Raw | ConvertFrom-Json
            $response.Stdout=ConvertTo-Json -InputObject @($request.Files | ForEach-Object {@{File=$_.File;Status='PASS';Error='';DurationMs=0.1}}) -Compress
        }
        if ($tool -eq 'vale') {
            $response.Stdout = '{}'
            $target = $Arguments[-1]
            $valeCall = @($script:CheckCalls | Where-Object Tool -eq 'vale').Count
            if ($script:Scenario -eq 'valeFileError' -and $valeCall -eq 1) {
                $response.ExitCode = 2
                $response.Stderr = @{ Line = 1; Path = $target; Text = 'yaml: simulated frontmatter error'; Code = 'E201'; Span = 1 } | ConvertTo-Json -Compress
            }
            if ($script:Scenario -in @('valeFileError','valeAlerts') -and $valeCall -eq 2) {
                $response.ExitCode = 1
                $response.Stdout = @{ $target = ,$script:ValeAlert } | ConvertTo-Json -Depth 5 -Compress
            }
        }
        if ($tool -eq 'lychee') {
            $outputIndex = [Array]::IndexOf($Arguments, '--output')
            $outputFile = $Arguments[$outputIndex + 1]
            $report = @{ error_map = @{} }
            $online = '--offline' -notin $Arguments
            if ($script:Scenario -in @('review403','review429','reviewTimeout','broken404','localBroken') -and ($online -or $script:Scenario -eq 'localBroken')) {
                $code = switch ($script:Scenario) { 'review403' {403}; 'review429' {429}; 'broken404' {404}; default {$null} }
                $url = if ($script:Scenario -eq 'localBroken') { 'file:///missing.md' } else { 'https://example.invalid/resource' }
                $mapName = if ($script:Scenario -eq 'reviewTimeout') { 'timeout_map' } else { 'error_map' }
                if (-not $report.ContainsKey($mapName)) { $report[$mapName] = @{} }
                $status = @{ code = $code; text = 'simulated response' }
                $report[$mapName]['docs/通用写作规范.md'] = ,@{ url = $url; status = $status }
                $response.ExitCode = 2
            }
            if ($script:Scenario -eq 'badJson') { Set-Content -LiteralPath $outputFile -Value '{bad json' }
            else { $report | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $outputFile }
        }
        return $response
    }
}

# Count includes the file name check, which runs by default.
$cases = @(
    @{ Mode='pass'; Gate='LocalGate'; Code=0; Status='PASS'; Count=7 },
    @{ Mode='pass'; Gate='RemoteGate'; Code=0; Status='PASS'; Count=8 },
    @{ Mode='quality'; Gate='LocalGate'; Code=1; Status='FAIL'; Count=7 },
    @{ Mode='runtime'; Gate='LocalGate'; Code=2; Status='ERROR'; Count=7 },
    @{ Mode='timeout'; Gate='LocalGate'; Code=2; Status='ERROR'; Count=7 },
    @{ Mode='precedence'; Gate='LocalGate'; Code=2; Status='ERROR'; Count=7 },
    @{ Mode='missing'; Gate='LocalGate'; Code=2; Status='ERROR'; Count=7 },
    @{ Mode='review403'; Gate='RemoteGate'; Code=1; Status='REVIEW'; Count=8 },
    @{ Mode='review429'; Gate='RemoteGate'; Code=1; Status='REVIEW'; Count=8 },
    @{ Mode='reviewTimeout'; Gate='RemoteGate'; Code=1; Status='REVIEW'; Count=8 },
    @{ Mode='broken404'; Gate='RemoteGate'; Code=1; Status='FAIL'; Count=8 },
    @{ Mode='localBroken'; Gate='LocalGate'; Code=1; Status='FAIL'; Count=7 },
    @{ Mode='badJson'; Gate='LocalGate'; Code=2; Status='ERROR'; Count=7 },
    @{ Mode='valeFileError'; Gate='LocalGate'; Code=2; Status='ERROR'; Count=7 },
    @{ Mode='valeAlerts'; Gate='LocalGate'; Code=1; Status='FAIL'; Count=7 }
)
foreach ($case in $cases) {
    & $module { param($mode) $script:Scenario = $mode; $script:CheckCalls=@() } $case.Mode
    $destination = ".tmp/docs-audit/tests/$($case.Mode)-$($case.Gate)"
    $code = Invoke-DocsAudit -Gate $case.Gate -Path docs -ReportDirectory $destination
    $reportFile = Get-ChildItem -LiteralPath (Join-Path $root $destination) -Filter summary.json -Recurse | Sort-Object LastWriteTime -Descending | Select-Object -First 1
    $report = Get-Content -LiteralPath $reportFile.FullName -Raw | ConvertFrom-Json
    if($report.PSObject.Properties['Profile'] -or (Test-Path (Join-Path $reportFile.DirectoryName 'profile.json'))){throw 'Profiler output appeared without -Profiler.'}
    $diagnosis=Get-Content -LiteralPath (Join-Path $reportFile.DirectoryName 'diagnosis.md') -Raw
    $tableRows=[regex]::Match($diagnosis,'(?m)^\| 检查[^\r\n]*\r?\n(?:\|[^\r\n]*\r?\n)+').Value
    if(($tableRows -split '\r?\n' | Where-Object {$_ -match '^\| '}).Count -ne $report.Results.Count+2){throw 'Tool summary table was interrupted by execution notes.'}
    if ($code -ne $case.Code -or $report.Status -ne $case.Status -or $report.Results.Count -ne $case.Count -or $report.Files.Count -ne $expectedFiles) {
        throw "FAILED $($case.Mode)/$($case.Gate): code=$code status=$($report.Status) checks=$($report.Results.Count) files=$($report.Files.Count)"
    }
    if($case.Mode -eq 'pass'){
        foreach($name in @('cspell','prettier')){
            $calls=@(& $module {param($name) $script:CheckCalls | Where-Object Tool -eq $name} $name)
            if($calls.Count -ne 1){throw "$name should check this scope in one batch, got $($calls.Count) processes."}
            if($name -eq 'cspell'){
                $listIndex=[Array]::IndexOf($calls[0].Arguments,'--file-list')
                if($listIndex -lt 0){throw 'CSpell must use a file-list input.'}
                $inputFiles=@(Get-Content -LiteralPath $calls[0].Arguments[$listIndex+1])
            }else{
                $requestPath=$calls[0].Arguments[-1]
                if([IO.Path]::GetFileName($calls[0].Arguments[0]) -ne 'Check-Markdown.mjs'){throw 'Prettier must use the local API helper.'}
                $inputFiles=@((Get-Content -LiteralPath $requestPath -Raw | ConvertFrom-Json).Files)
            }
            if($inputFiles.Count -ne $expectedFiles){throw "$name input manifest omitted files."}
            if($calls[0].TimeoutSeconds -ne 180*$expectedFiles){throw "$name batch timeout does not preserve the input budget."}
        }
        $linkCalls=@(& $module {$script:CheckCalls | Where-Object Tool -eq 'lychee'})
        foreach($call in $linkCalls){
            $listIndex=[Array]::IndexOf($call.Arguments,'--files-from')
            if($listIndex -lt 0 -or @(Get-Content -LiteralPath $call.Arguments[$listIndex+1]).Count -ne $expectedFiles){throw 'lychee file-list omitted scope files.'}
        }
    }
    if($case.Mode -like 'vale*'){
        $valeCalls=@(& $module {$script:CheckCalls | Where-Object Tool -eq 'vale'})
        if($valeCalls.Count -ne $expectedFiles){throw "Vale stopped before checking every file: $($valeCalls.Count)/$expectedFiles."}
        $vale=$report.Results | Where-Object Tool -eq 'vale'
        $expectedErrors=if($case.Mode -eq 'valeFileError'){1}else{0}
        if(@($vale.FileErrors).Count -ne $expectedErrors -or @($vale.Findings).Count -ne 1){throw 'Vale file errors or findings were not collected.'}
        if(-not $diagnosis.Contains('simulated term alert') -or ($expectedErrors -and -not $diagnosis.Contains('yaml: simulated frontmatter error'))){throw 'Vale results are missing from diagnosis.'}
    }
    Write-Host "TEST PASS: $($case.Mode)/$($case.Gate)"
}
& $module {
    $names=@(1..260 | ForEach-Object {"中文 path/$_ document.md"})
    $groups=@(Get-AuditFileBatches -Files $names -Root $script:Root)
    $flattened=@($groups | ForEach-Object {$_.Files})
    if(($flattened -join '|') -cne ($names -join '|') -or @($groups | Where-Object {$_.Files.Count -gt 128}).Count){throw 'Batch splitting lost, duplicated, reordered files or exceeded the file limit.'}
    $smallGroups=@(Get-AuditFileBatches -Files $names -Root $script:Root -MaxCharacters 1600)
    if($smallGroups.Count -le $groups.Count){throw 'Command-line character budget was ignored.'}
}
# Profiling must cover subprocess calls, including failures, without changing Gate status.
foreach($mode in @('pass','runtime','timeout','missing','launchError')) {
    & $module {param($mode) $script:Scenario=$mode} $mode
    $destination=".tmp/docs-audit/tests/profile-$mode"
    $code=Invoke-DocsAudit -Gate LocalGate -Path docs -ReportDirectory $destination -Profiler
    $reportFile=Get-ChildItem (Join-Path $root $destination) -Filter summary.json -Recurse | Sort-Object LastWriteTime -Descending | Select-Object -First 1
    $profileReport=Get-Content $reportFile.FullName -Raw | ConvertFrom-Json
    if(-not $profileReport.Profile.Enabled -or $profileReport.Profile.DurationMs -le 0 -or -not $profileReport.Profile.Calls.Count){throw 'Missing profiler timing data.'}
    if(@($profileReport.Results | Where-Object {$null -eq $_.DurationMs -or $_.DurationMs -lt 0}).Count){throw 'Missing tool duration.'}
    if(-not(Test-Path (Join-Path $reportFile.DirectoryName 'profile.json'))){throw 'Missing detailed profiler report.'}
    if(-not @($profileReport.Profile.Calls | Where-Object Phase -eq 'check').Count){throw 'Missing per-file call timings.'}
    if($mode -eq 'timeout' -and -not @($profileReport.Profile.Calls | Where-Object TimedOut).Count){throw 'Timeout timing was lost.'}
    if($mode -eq 'launchError' -and -not @($profileReport.Profile.Calls | Where-Object Error -eq 'Simulated process start failure').Count){throw 'Process start failure timing was lost.'}
    $diagnosis=Get-Content (Join-Path $reportFile.DirectoryName 'diagnosis.md') -Raw
    if(-not $diagnosis.Contains('## 耗时统计') -or -not $diagnosis.Contains('-Profiler')){throw 'Missing timing summary or profiler rerun flag.'}
    if(-not $diagnosis.Contains('其他编排耗时')){throw 'Timing report does not reconcile tool checks, preview generation, and total duration.'}
    if($code -ne $(if($mode -eq 'pass'){0}else{2})){throw 'Profiler changed Gate exit status.'}
}
$code=Invoke-DocsAudit -Gate LocalGate -Path docs -ReportDirectory .tmp/docs-audit/tests/profile-reset
$resetReport=Get-ChildItem (Join-Path $root '.tmp/docs-audit/tests/profile-reset') -Filter summary.json -Recurse | Sort-Object LastWriteTime -Descending | Select-Object -First 1 | Get-Content -Raw | ConvertFrom-Json
if($resetReport.PSObject.Properties['Profile']){throw 'Profiler state leaked into a later non-profiled run.'}
# Selection must fail closed for an empty scope.
$code = Invoke-DocsAudit -Gate LocalGate -Path 'docs/does-not-exist' -ReportDirectory .tmp/docs-audit/tests/empty
if ($code -ne 2) { throw 'Empty scope did not return ERROR.' }
Write-Host "All $($cases.Count + 1) contract scenarios passed. CLI responses were simulated; this is not real six-tool acceptance."
