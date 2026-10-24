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
    # Directories named archive (any case) inside the scope are skipped; archives/ is an ordinary directory.
    foreach($name in @('readme.md','notes/中文 子目录/child.md','ignored.md','notes/ignored-note.md','node_modules/pkg/README.md','notes/node_modules/pkg/README.md','Archive/old.md','notes/ARCHIVE/deep/x.md','notes/archives/kept.md')){[void][IO.Directory]::CreateDirectory((Split-Path (Join-Path $external $name)));[IO.File]::WriteAllText((Join-Path $external $name),$doc,[Text.UTF8Encoding]::new($false))}
    [IO.File]::WriteAllText((Join-Path $plain 'plain.md'),$doc,[Text.UTF8Encoding]::new($false))
    $cases=@(
        @{Gate='LocalGate';Scope=$fixture;Count=2;Root=$root},
        @{Gate='LocalGate';Scope=(Join-Path $fixture '中文 子目录');Count=1;Root=$root},
        @{Gate='RemoteGate';Scope=(Join-Path $fixture 'root.md');Count=1;Root=$root},
        @{Gate='LocalGate';Scope=$external;Count=3;Root=$external;Mode='git';Must=@('readme.md','notes/archives/kept.md');MustNot=@('ignored.md','notes/ignored-note.md','node_modules/pkg/README.md','Archive/old.md','notes/ARCHIVE/deep/x.md')},
        @{Gate='LocalGate';Scope=(Join-Path $external 'notes');Count=3;Root=$external;Mode='recursive';Must=@('notes/ignored-note.md','notes/archives/kept.md');MustNot=@('notes/node_modules/pkg/README.md','notes/ARCHIVE/deep/x.md')},
        @{Gate='LocalGate';Scope=(Join-Path $external 'notes/ARCHIVE');Count=1;Root=$external;Mode='recursive';Must=@('notes/ARCHIVE/deep/x.md')},
        @{Gate='LocalGate';Scope=(Join-Path $external 'Archive/old.md');Count=1;Root=$external},
        @{Gate='LocalGate';Scope=(Join-Path $external 'notes/中文 子目录/child.md');Count=1;Root=$external},
        @{Gate='LocalGate';Scope=$fixture;Count=2;Root=$root}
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
        $gateName=if($case.Gate -eq 'RemoteGate'){'远程格式质量阀门'}else{'本地格式质量阀门'}
        if(-not $diagnosis.StartsWith("# $gateName（$($case.Gate)）Markdown 诊断与修复建议")){throw "Diagnosis title must name the $($case.Gate) gate."}
        foreach($toolName in $summary.Results.Tool){$section=if($toolName -eq 'filenames'){'文件名'}else{$toolName};if($diagnosis -notmatch [regex]::Escape("### $section")){throw "Missing diagnosis section for $toolName."}}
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
    $quotedRun=Join-Path $root "$output/quoted/LocalGate/run"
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
    $diagnosisRun=Join-Path $root "$output/diagnosis/RemoteGate/run"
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
    $exitCode=Invoke-DocsAudit -Gate LocalGate -Path $plain -ReportDirectory $output
    $plainRun=Get-ChildItem (Join-Path $root "$output/LocalGate") -Directory | Sort-Object LastWriteTime -Descending | Select-Object -First 1
    $plainSummary=Get-Content (Join-Path $plainRun.FullName 'summary.json') -Raw | ConvertFrom-Json
    if($exitCode -ne 0 -or $plainSummary.Root.TrimEnd('\','/') -ne $plain.TrimEnd('\','/') -or @($plainSummary.Files).Count -ne 1){throw "A non-Git directory must be audited with itself as the project root: $exitCode"}
    Write-Host 'PASS: non-Git directory audited with itself as the project root'
    $plainDiagnosis=Get-Content (Join-Path $plainRun.FullName 'diagnosis.md') -Raw
    if(-not $plainDiagnosis.Contains('## 对归档文档的链接引用') -or -not $plainDiagnosis.Contains('本次文档中没有指向归档文档的链接。')){throw 'The archive link section must state explicitly that there are no such links.'}
    Write-Host 'PASS: the archive link section is present and states that there are none'
    # A relative -Path given on the command line resolves against the caller's working directory;
    # without -Path the gate still audits this repository's docs.
    $gateScript=Join-Path $root 'tools/docs-audit/LocalGate.ps1'
    foreach($case in @(@{Name='cwd';Arguments=@('-Path','.')},@{Name='default';Arguments=@()})){
        $caseOutput=Join-Path $root "$output/$($case.Name)"
        Push-Location -LiteralPath $plain
        try { & pwsh -NoProfile -File $gateScript @($case.Arguments) -ReportDirectory $caseOutput *> $null } finally { Pop-Location }
        $caseRun=Get-ChildItem (Join-Path $caseOutput 'LocalGate') -Directory | Sort-Object LastWriteTime -Descending | Select-Object -First 1
        $caseSummary=Get-Content (Join-Path $caseRun.FullName 'summary.json') -Raw | ConvertFrom-Json
        $caseManifest=Get-Content (Join-Path $caseRun.FullName 'comparison.json') -Raw | ConvertFrom-Json
        $expectedOriginal=if($case.Name -eq 'cwd'){$plain}else{Join-Path $root 'docs'}
        $expectedRoot=if($case.Name -eq 'cwd'){$plain}else{$root}
        if($caseSummary.Root.TrimEnd('\','/') -ne $expectedRoot.TrimEnd('\','/') -or $caseManifest.OriginalDirectory.TrimEnd('\','/') -ne $expectedOriginal.TrimEnd('\','/')){throw "Gate scope for '$($case.Name)' resolved to $($caseSummary.Root) / $($caseManifest.OriginalDirectory)."}
    }
    Write-Host 'PASS: relative -Path resolves against the working directory; the default scope stays on docs'
    # Links from current documents into archive directories are listed without changing the exit code; code is ignored.
    $links=Join-Path $plain 'links'
    foreach($name in @('archive/old.md','archive/with space.md','archives/kept.md')){[void][IO.Directory]::CreateDirectory((Split-Path (Join-Path $links $name)));[IO.File]::WriteAllText((Join-Path $links $name),"# Old`n",[Text.UTF8Encoding]::new($false))}
    [IO.File]::WriteAllBytes((Join-Path $links 'archive/p.png'),[byte[]](137,80,78,71))
    $linkDoc="# Current`n`n- [a](archive/old.md)`n- [b](Archive/old.md#old)`n- ![img](archive/p.png)`n- [ref link][ref]`n- [d](<archive/with space.md>)`n- [ok](archives/kept.md)`n- [web](https://example.com/archive/x)`n- ``[x](archive/old.md)```n`n``````text`n[y](archive/old.md)`n```````n`n[ref]: ./archive/old.md`n"
    [IO.File]::WriteAllText((Join-Path $links 'current.md'),$linkDoc,[Text.UTF8Encoding]::new($false))
    $exitCode=Invoke-DocsAudit -Gate LocalGate -Path $links -ReportDirectory $output
    $linkRun=Get-ChildItem (Join-Path $root "$output/LocalGate") -Directory | Sort-Object LastWriteTime -Descending | Select-Object -First 1
    $linkSummary=Get-Content (Join-Path $linkRun.FullName 'summary.json') -Raw | ConvertFrom-Json
    $listed=@($linkSummary.ArchiveLinks | ForEach-Object {"$($_.Line):$($_.Target)"}) -join '|'
    if($exitCode -ne 0 -or $listed -ne '3:archive/old.md|4:Archive/old.md#old|5:archive/p.png|7:archive/with space.md|16:./archive/old.md'){throw "Archive links were not listed exactly, or changed the exit code: $exitCode $listed"}
    $linkDiagnosis=Get-Content (Join-Path $linkRun.FullName 'diagnosis.md') -Raw
    if(-not $linkDiagnosis.Contains('## 对归档文档的链接引用') -or -not $linkDiagnosis.Contains('current.md:7:')){throw 'Archive links are missing from the diagnosis.'}
    Write-Host 'PASS: links into archive directories are reported without failing the gate'
    [void][IO.Directory]::CreateDirectory((Join-Path $external 'bad'))
    [IO.File]::WriteAllText((Join-Path $external 'bad/typo.md'),"# Typo`n`nThisss izzz spelinggg.`n",[Text.UTF8Encoding]::new($false))
    $exitCode=Invoke-DocsAudit -Gate LocalGate -Path (Join-Path $external 'bad') -ReportDirectory $output
    $run=Get-ChildItem (Join-Path $root "$output/LocalGate") -Directory | Sort-Object LastWriteTime -Descending | Select-Object -First 1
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
    foreach($gate in @('LocalGate','RemoteGate')){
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
    Write-Host 'PASS: LocalGate/RemoteGate isolate unstable files and preserve y/z evidence'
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
