#requires -Version 7.2
# Real CLI regression: arbitrary scopes, repeated runs, immutable previews.
$ErrorActionPreference='Stop'
$module=Import-Module (Join-Path $PSScriptRoot '../DocsAudit.psm1') -Force -PassThru
$root=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../..'))
$id=[guid]::NewGuid().ToString('N')
$fixture=Join-Path $PSScriptRoot ".review-case-$id"
$output=".tmp/docs-audit/review-tests/$id"
$temp=[IO.Path]::GetFullPath([IO.Path]::GetTempPath())
$external=Join-Path $temp "wenlab-audit-external-$id"
$plain=Join-Path $temp "wenlab-audit-plain-$id"
[void][IO.Directory]::CreateDirectory((Join-Path $fixture '中文 子目录'))
[void][IO.Directory]::CreateDirectory((Join-Path $external 'notes/中文 子目录'))
[void][IO.Directory]::CreateDirectory($plain)
try {
    $doc="# Root`n`nThis documentation uses GitHub.`n"
    [IO.File]::WriteAllText((Join-Path $fixture 'root.md'),$doc,[Text.UTF8Encoding]::new($false))
    [IO.File]::WriteAllText((Join-Path $fixture '中文 子目录/child.md'),$doc,[Text.UTF8Encoding]::new($false))
    & git init -q -- $external
    if($LASTEXITCODE -ne 0){throw 'git init failed.'}
    [IO.File]::WriteAllText((Join-Path $external '.gitignore'),"ignored.md`nnotes/ignored-note.md`nnode_modules/`n",[Text.UTF8Encoding]::new($false))
    # The repository root follows Git ignore rules; a subdirectory scope collects every Markdown except dependencies.
    foreach($name in @('readme.md','notes/中文 子目录/child.md','ignored.md','notes/ignored-note.md','node_modules/pkg/README.md','notes/node_modules/pkg/README.md')){[void][IO.Directory]::CreateDirectory((Split-Path (Join-Path $external $name)));[IO.File]::WriteAllText((Join-Path $external $name),$doc,[Text.UTF8Encoding]::new($false))}
    [IO.File]::WriteAllText((Join-Path $plain 'plain.md'),$doc,[Text.UTF8Encoding]::new($false))
    $cases=@(
        @{Gate='G1';Scope=$fixture;Count=2;Root=$root},
        @{Gate='G2';Scope=(Join-Path $fixture '中文 子目录');Count=1;Root=$root},
        @{Gate='G3';Scope=(Join-Path $fixture 'root.md');Count=1;Root=$root},
        @{Gate='G2';Scope=$external;Count=2;Root=$external;Mode='git';Must=@('readme.md');MustNot=@('ignored.md','notes/ignored-note.md','node_modules/pkg/README.md')},
        @{Gate='G1';Scope=(Join-Path $external 'notes');Count=2;Root=$external;Mode='recursive';Must=@('notes/ignored-note.md');MustNot=@('notes/node_modules/pkg/README.md')},
        @{Gate='G1';Scope=(Join-Path $external 'notes/中文 子目录/child.md');Count=1;Root=$external},
        @{Gate='G1';Scope=$fixture;Count=2;Root=$root}
    )
    $seen=@()
    $lastRun=$null
    foreach($case in $cases){
        $exitCode=Invoke-DocsAudit -Gate $case.Gate -Path $case.Scope -ReportDirectory $output -TimeoutSeconds 120 -Profiler
        if($exitCode -ne 0){throw "Expected PASS for $($case.Gate): $exitCode"}
        $run=Get-ChildItem (Join-Path $root "$output/$($case.Gate)") -Directory | Sort-Object LastWriteTime -Descending | Select-Object -First 1
        if($run.FullName -in $seen){throw 'A run overwrote earlier output.'}
        $seen+=$run.FullName
        $summary=Get-Content (Join-Path $run.FullName 'summary.json') -Raw | ConvertFrom-Json
        $manifest=Get-Content (Join-Path $run.FullName 'comparison.json') -Raw | ConvertFrom-Json
        if($manifest.Files.Count -ne $case.Count -or $summary.Review.Status -ne 'READY'){throw 'Review inventory mismatch.'}
        if($summary.Root.TrimEnd('\','/') -ne $case.Root.TrimEnd('\','/')){throw "Unexpected document root: $($summary.Root)"}
        if($case.Mode -and $summary.ScanMode -ne $case.Mode){throw "Expected scan mode $($case.Mode), got $($summary.ScanMode)."}
        foreach($name in @($case.Must)){if($name -and $name -notin $summary.Files){throw "Missing from the audit inventory: $name"}}
        foreach($name in @($case.MustNot)){if($name -and $name -in $summary.Files){throw "Unexpected in the audit inventory: $name"}}
        $expectedFilter=if(Test-Path -LiteralPath $case.Scope -PathType Leaf){[IO.Path]::GetFileName($case.Scope)}else{'*.md'}
        if($manifest.NameFilters -cne $expectedFilter){throw "Unexpected name filter: $($manifest.NameFilters)"}
        foreach($name in @('diagnosis.md','Open-Comparison.ps1','comparison.json','repair-preview')){if(-not(Test-Path (Join-Path $run.FullName $name))){throw "Missing $name"}}
        $diagnosis=Get-Content -LiteralPath (Join-Path $run.FullName 'diagnosis.md') -Raw
        foreach($toolName in $summary.Results.Tool){if($diagnosis -notmatch [regex]::Escape("### $toolName")){throw "Missing diagnosis section for $toolName."}}
        if($diagnosis.Contains('## 修复预览与 GUI 对比') -or $diagnosis.Contains('| 文件 | 预览状态 | 内容变化 |')){throw 'Diagnosis repeats the GUI preview inventory.'}
        $launcherPath=[IO.Path]::GetFullPath((Join-Path $run.FullName 'Open-Comparison.ps1')).Replace("'", "''")
        $expectedCommand="pwsh -NoProfile -File '$launcherPath'"
        if(-not $diagnosis.Contains($expectedCommand)){throw 'Diagnosis must include the full comparison command.'}
        $gatePath=(Join-Path $root "tools/docs-audit/$($case.Gate).ps1").Replace("'", "''")
        $scopePath=[IO.Path]::GetFullPath($case.Scope).Replace("'", "''")
        $reportPath=[IO.Path]::GetFullPath((Join-Path $root $output)).Replace("'", "''")
        $expectedGateCommand="pwsh -NoProfile -File '$gatePath' -Path '$scopePath' -ReportDirectory '$reportPath' -TimeoutSeconds 120 -Profiler"
        if(-not $diagnosis.Replace("`r`n","`n").TrimEnd().EndsWith($expectedGateCommand+"`n"+'```')){throw 'Diagnosis must end with the full Gate command.'}
        if(@($summary.Profile.Calls | Where-Object Phase -eq 'preview').Count -ne $case.Count){throw 'Preview call timing coverage mismatch.'}
        if(@($summary.Profile.Calls | Where-Object Phase -eq 'preview-batch').Count -ne 1){throw 'Previews must share one Node process.'}
        if(-not @($summary.Profile.Calls | Where-Object Phase -eq 'node-version').Count){throw 'Missing Node version call timing.'}
        & (Join-Path $run.FullName 'Open-Comparison.ps1') -CheckOnly
        foreach($item in $manifest.Files){if($item.SourceSha256 -ne $item.PreviewSha256){throw 'A canonical fixture was unexpectedly changed.'}}
        $lastRun=$run.FullName
        Write-Host "PASS: $($case.Gate), scope=$($case.Scope), files=$($case.Count)"
    }
    $quotedSummary=Get-Content (Join-Path $lastRun 'summary.json') -Raw | ConvertFrom-Json -AsHashtable
    $quotedSummary.Root=Join-Path $temp "audit external 'quoted'"
    $quotedSummary.Scope=$quotedSummary.Root
    # Legacy/compact manifests omit these optional fields; report generation must still work.
    foreach($item in $quotedSummary.Review.Files){$item.Remove('TextChanged');$item.Remove('CrLfCount')}
    $quotedRun=Join-Path $root "$output/quoted/G1/run"
    [void][IO.Directory]::CreateDirectory($quotedRun)
    & $module { param($summary,$run) Write-AuditDiagnosis -Summary $summary -Run $run } $quotedSummary $quotedRun
    $quotedDiagnosis=Get-Content (Join-Path $quotedRun 'diagnosis.md') -Raw
    if(-not $quotedDiagnosis.Contains("-Path '$($quotedSummary.Scope.Replace("'", "''"))'")){throw 'Rerun command does not quote the external path.'}
    $commandBlock=($quotedDiagnosis -split '```powershell')[-1] -replace '```\s*$',''
    $parseErrors=$null
    [void][Management.Automation.Language.Parser]::ParseInput($commandBlock,[ref]$null,[ref]$parseErrors)
    if($parseErrors.Count){throw 'Rerun command has invalid PowerShell syntax.'}
    Write-Host 'PASS: rerun command quotes external paths'
    $diagnosisCase=Get-Content (Join-Path $lastRun 'summary.json') -Raw | ConvertFrom-Json -AsHashtable
    [void]$diagnosisCase.Remove('Profile')
    $diagnosisCase.Results=@(
        @{Tool='autocorrect';Status='FAIL';Version='2.16.3';Message='';Log='autocorrect.log';Findings=@(@{File='auto.md';Line=3;Column=1;Old='中文GitHub';New='中文 GitHub'})},
        @{Tool='rumdl';Status='FAIL';Version='0.3.0';Message='';Log='rumdl.log';Findings=@(@{file='structure.md';line=4;column=1;rule='MD001';message='Heading levels should increase by one'})},
        @{Tool='cspell';Status='FAIL';Version='10.3.6';Message='';Log='cspell.log';Findings=@(@{File='spell.md';Line=2;Column=3;Word='spelinggg'})},
        @{Tool='prettier';Status='FAIL';Version='3.9.9';Message='';Log='prettier.log';Findings=@(@{File='format.md';Status='FAIL';Message=''})},
        @{Tool='vale';Status='ERROR';Version='3.24.0';Message='Partial coverage';Log='vale.log';Findings=@(@{file='terms.md';line=3;column=1;rule='Wenlab.Terms';message='Use GitHub'});FileErrors=@(@{File='broken.md';Message='Invalid YAML'})},
        @{Tool='lychee-local';Status='FAIL';Version='0.24.2';Message='';Log='lychee-local.log';Findings=@(@{Source='local.md';Url='file:///missing.md';Category='FAIL';Status=@{code=$null;text='Missing file'}})},
        @{Tool='lychee-online';Status='REVIEW';Version='0.24.2';Message='';Log='lychee-online.log';Findings=@(@{Source='online.md';Url='https://example.invalid/test';Category='REVIEW';Status=@{code=403;text='Forbidden'}})}
    )
    $diagnosisRun=Join-Path $root "$output/diagnosis/G3/run"
    [void][IO.Directory]::CreateDirectory($diagnosisRun)
    & $module {param($s,$r) Write-AuditDiagnosis -Summary $s -Run $r} $diagnosisCase $diagnosisRun
    $diagnosisText=Get-Content (Join-Path $diagnosisRun 'diagnosis.md') -Raw
    foreach($expected in @('auto.md:3:1','中文 GitHub','structure.md:4:1','MD001','spell.md:2:3','spelinggg','format.md','terms.md:3:1','Use GitHub','broken.md','Invalid YAML','local.md','file:///missing.md','online.md','https://example.invalid/test','403','REVIEW')){if(-not $diagnosisText.Contains($expected)){throw "Missing diagnosis evidence: $expected"}}
    Write-Host 'PASS: every check renders locations and repair or review guidance'
    $source=Join-Path $fixture 'root.md'
    Add-Content -LiteralPath $source -Value 'Changed.'
    $rejected=$false
    try { & (Join-Path $lastRun 'Open-Comparison.ps1') -CheckOnly } catch { $rejected=$_.Exception.Message -match '原文已变化' }
    if(-not $rejected){throw 'Stale preview was accepted.'}
    Write-Host 'PASS: edited source rejected before opening GUI'
    $exitCode=Invoke-DocsAudit -Gate G1 -Path $plain -ReportDirectory $output
    $plainRun=Get-ChildItem (Join-Path $root "$output/G1") -Directory | Sort-Object LastWriteTime -Descending | Select-Object -First 1
    $plainSummary=Get-Content (Join-Path $plainRun.FullName 'summary.json') -Raw | ConvertFrom-Json
    if($exitCode -ne 0 -or $plainSummary.Root.TrimEnd('\','/') -ne $plain.TrimEnd('\','/') -or @($plainSummary.Files).Count -ne 1){throw "A non-Git directory must be audited with itself as the project root: $exitCode"}
    Write-Host 'PASS: non-Git directory audited with itself as the project root'
    [void][IO.Directory]::CreateDirectory((Join-Path $external 'bad'))
    [IO.File]::WriteAllText((Join-Path $external 'bad/typo.md'),"# Typo`n`nThisss izzz spelinggg.`n",[Text.UTF8Encoding]::new($false))
    $exitCode=Invoke-DocsAudit -Gate G1 -Path (Join-Path $external 'bad') -ReportDirectory $output
    $run=Get-ChildItem (Join-Path $root "$output/G1") -Directory | Sort-Object LastWriteTime -Descending | Select-Object -First 1
    $summary=Get-Content (Join-Path $run.FullName 'summary.json') -Raw | ConvertFrom-Json
    if($exitCode -ne 1 -or ($summary.Results | Where-Object Tool -eq 'cspell').Status -ne 'FAIL'){throw "External spelling error was not detected: $exitCode"}
    Write-Host 'PASS: external Git scope is actually checked'
    $guardScope=Join-Path $external 'guard'
    [void][IO.Directory]::CreateDirectory($guardScope)
    $guardSource=Join-Path $guardScope 'unstable.md'
    $guardEditorConfig=Join-Path $guardScope '.editorconfig'
    [IO.File]::WriteAllText($guardEditorConfig,"root = true`n`n[*]`nmax_line_length = 80`n")
    [IO.File]::WriteAllText($guardSource,"# Test`n`n- item`n      text`n        ![[a.png]]`n- item`n")
    [IO.File]::WriteAllText((Join-Path $guardScope 'stable.md'),$doc)
    $guardHash=(Get-FileHash -LiteralPath $guardSource).Hash
    foreach($gate in @('G1','G2','G3')){
        $exitCode=Invoke-DocsAudit -Gate $gate -Path $guardScope -ReportDirectory $output
        $guardRun=Get-ChildItem (Join-Path $root "$output/$gate") -Directory | Sort-Object LastWriteTime -Descending | Select-Object -First 1
        $guardSummary=Get-Content (Join-Path $guardRun.FullName 'summary.json') -Raw | ConvertFrom-Json
        if($exitCode -ne 2 -or $guardSummary.Review.UnstableFiles.Count -ne 1){throw "$gate did not reject the unstable format."}
        $entry=$guardSummary.Review.UnstableFiles[0]
        if($entry.SourceSha256 -ne $entry.PreviewSha256 -or (Get-FileHash $guardSource).Hash -ne $guardHash){throw 'Unstable preview did not retain the source bytes.'}
        foreach($candidate in @($entry.Stability.Y,$entry.Stability.Z)){if(-not(Test-Path (Join-Path $guardRun.FullName $candidate))){throw 'Missing y/z diagnostic evidence.'}}
        $guardDiagnosis=Get-Content (Join-Path $guardRun.FullName 'diagnosis.md') -Raw
        if(-not $guardDiagnosis.Contains('## 格式不稳定文件清单（y 与 z 不同）') -or -not $guardDiagnosis.Contains('UNSTABLE_FORMAT')){throw 'Missing isolated unstable-file list.'}
        & (Join-Path $guardRun.FullName 'Open-Comparison.ps1') -CheckOnly
    }
    Write-Host 'PASS: G1/G2/G3 isolate unstable files and preserve y/z evidence'
    [IO.File]::WriteAllText($guardEditorConfig,"root = true`n`n[*]`nmax_line_length = 81`n")
    $configurationRejected=$false
    try { & (Join-Path $guardRun.FullName 'Open-Comparison.ps1') -CheckOnly } catch {$configurationRejected=$_.Exception.Message -match '配置或插件已变化'}
    if(-not $configurationRejected){throw 'A preview made with a modified EditorConfig was accepted.'}
    Write-Host 'PASS: stale configuration fingerprint rejected before GUI'
} finally {
    foreach($directory in @($external,$plain)){
        $resolved=[IO.Path]::GetFullPath($directory)
        if(-not $resolved.StartsWith($temp) -or [IO.Path]::GetFileName($resolved) -notmatch "^wenlab-audit-(external|plain)-$id$"){throw 'Unsafe test cleanup path.'}
        if(Test-Path -LiteralPath $resolved){Remove-Item -LiteralPath $resolved -Recurse -Force}
    }
    # Verify exact deletion target remains our freshly created test directory.
    $resolved=[IO.Path]::GetFullPath($fixture)
    $expected=Join-Path ([IO.Path]::GetFullPath($PSScriptRoot)) ".review-case-$id"
    if($resolved -ne $expected -or -not $resolved.StartsWith([IO.Path]::GetFullPath($PSScriptRoot)+[IO.Path]::DirectorySeparatorChar)){throw 'Unsafe test cleanup path.'}
    Remove-Item -LiteralPath $resolved -Recurse -Force
}
