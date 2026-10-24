#requires -Version 7.2
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$script:Root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
# Detection settings shared by every audit live in this repository's own .wenlab directory.
$script:ConfigRoot = Join-Path $script:Root '.wenlab'
. (Join-Path $PSScriptRoot 'ReviewArtifacts.ps1')
$script:ProfileCalls = $null

function Get-AutoCorrectFindings {
    param([string]$Text)
    $Text=[regex]::Replace($Text,'\x1B\[[0-?]*[ -/]*[@-~]','')
    $findings=@()
    if($Text.TrimStart().StartsWith('{')){
        $report=$Text | ConvertFrom-Json -AsHashtable
        if(-not $report.Contains('messages')){throw 'Unsupported AutoCorrect JSON: missing messages.'}
        foreach($message in $report.messages){
            if($message.error){throw "AutoCorrect execution error: $($message.error)"}
            foreach($line in $message.lines){$findings+=@{File=$message.filepath.Replace('\','/');Line=$line.l;Column=$line.c;Old=$line.old;New=$line.new;Severity=$line.severity}}
        }
    }else{
        # Read historical diff logs when regenerating an existing report.
        foreach($match in [regex]::Matches($Text,'(?m)^(?<file>[^\r\n]+):(?<line>\d+):(?<column>\d+)\r?\n-(?<old>[^\r\n]*)\r?\n\+(?<new>[^\r\n]*)')){
            $findings+=@{File=$match.Groups['file'].Value.Replace('\','/');Line=[int]$match.Groups['line'].Value;Column=[int]$match.Groups['column'].Value;Old=$match.Groups['old'].Value;New=$match.Groups['new'].Value;Severity=1}
        }
    }
    return $findings
}

function Get-CSpellFindings {
    param([string]$Text)
    $Text=[regex]::Replace($Text,'\x1B\[[0-?]*[ -/]*[@-~]','')
    foreach($match in [regex]::Matches($Text,'(?m)^(?<file>[^\r\n]+):(?<line>\d+):(?<column>\d+) - Unknown word \((?<word>[^\r\n]+)\)\r?$')){
        @{File=$match.Groups['file'].Value.Replace('\','/');Line=[int]$match.Groups['line'].Value;Column=[int]$match.Groups['column'].Value;Word=$match.Groups['word'].Value}
    }
}

function Invoke-ProfiledAuditProcess {
    param([string]$Executable,[string[]]$Arguments,[int]$TimeoutSeconds=180,[string]$WorkingDirectory=$script:Root,[string]$Tool,[string]$Phase,[string]$File='',[string[]]$Files=@())
    if($null -eq $script:ProfileCalls){return (Invoke-AuditProcess $Executable $Arguments $TimeoutSeconds $WorkingDirectory)}
    $timer=[Diagnostics.Stopwatch]::StartNew()
    $output=$null
    $errorMessage=''
    try { $output=Invoke-AuditProcess $Executable $Arguments $TimeoutSeconds $WorkingDirectory; return $output }
    catch { $errorMessage=$_.Exception.Message; throw }
    finally {
        $timer.Stop()
        $script:ProfileCalls.Add([pscustomobject][ordered]@{
            Tool=$Tool;Phase=$Phase;File=$File;Files=$Files;Executable=$Executable;DurationMs=$timer.Elapsed.TotalMilliseconds
            ExitCode=$(if($null -ne $output){$output.ExitCode}else{$null})
            TimedOut=$(if($null -ne $output){$output.TimedOut}else{$false});Error=$errorMessage
        })
    }
}

function Get-AuditFileBatches {
    param([string[]]$Files,[string]$Root,[int]$BaseCharacters=1024,[int]$MaxFiles=128,[int]$MaxCharacters=24000)
    $batch=[Collections.Generic.List[string]]::new()
    $characters=$BaseCharacters
    foreach($file in $Files){
        # Conservative allowance for Windows quoting, including doubled backslashes.
        $cost=2*(Join-Path $Root $file).Length+3
        if($cost+$BaseCharacters -gt $MaxCharacters){throw "Input path exceeds command-line budget: $file"}
        if($batch.Count -and ($batch.Count -ge $MaxFiles -or $characters+$cost -gt $MaxCharacters)){
            [pscustomobject]@{Files=$batch.ToArray()}
            $batch.Clear();$characters=$BaseCharacters
        }
        $batch.Add($file);$characters+=$cost
    }
    if($batch.Count){[pscustomobject]@{Files=$batch.ToArray()}}
}

function Invoke-AuditProcess {
    param([string]$Executable, [string[]]$Arguments, [int]$TimeoutSeconds = 180, [string]$WorkingDirectory = $script:Root)
    $info = [Diagnostics.ProcessStartInfo]::new()
    $info.FileName = $Executable
    $info.WorkingDirectory = $WorkingDirectory
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    $info.StandardOutputEncoding = [Text.UTF8Encoding]::new($false)
    $info.StandardErrorEncoding = [Text.UTF8Encoding]::new($false)
    $info.Environment['NO_COLOR'] = '1'
    foreach ($argument in $Arguments) { $info.ArgumentList.Add($argument) }
    $process = [Diagnostics.Process]::new()
    $process.StartInfo = $info
    try {
        [void]$process.Start()
        $stdout = $process.StandardOutput.ReadToEndAsync()
        $stderr = $process.StandardError.ReadToEndAsync()
        $timedOut = -not $process.WaitForExit($TimeoutSeconds * 1000)
        if ($timedOut) { $process.Kill($true); $process.WaitForExit() }
        return @{ ExitCode = $process.ExitCode; Stdout = $stdout.GetAwaiter().GetResult(); Stderr = $stderr.GetAwaiter().GetResult(); TimedOut = $timedOut }
    } finally { $process.Dispose() }
}

function Get-AuditExecutable {
    param([string]$Name)
    $local = Join-Path $script:Root ".tools/docs-audit/$Name.exe"
    if (Test-Path -LiteralPath $local -PathType Leaf) { return $local }
    $command = Get-Command $Name -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $command) { throw "Missing executable: $Name. See docs/Nexus-依赖与安装说明.md; automatic installation is disabled." }
    return $command.Source
}

function Get-NpmAuditTool {
    param([string]$Package, [string]$Version)
    $node = Get-AuditExecutable node
    $nodeVersion = Invoke-ProfiledAuditProcess $node @('--version') 15 -Tool $Package -Phase 'node-version'
    if ($nodeVersion.ExitCode -ne 0 -or [version]$nodeVersion.Stdout.Trim().TrimStart('v') -lt [version]'22.18.0') {
        throw 'Node.js >=22.18.0 is required.'
    }
    $folder = Join-Path $PSScriptRoot "node_modules/$Package"
    if (-not (Test-Path -LiteralPath (Join-Path $folder 'package.json'))) { throw "Missing $Package@$Version. See docs/Nexus-依赖与安装说明.md; automatic installation is disabled." }
    $metadata = Get-Content -LiteralPath (Join-Path $folder 'package.json') -Raw | ConvertFrom-Json
    if ($metadata.version -ne $Version) { throw "$Package requires $Version; found $($metadata.version)." }
    $bin = if ($metadata.bin -is [string]) { $metadata.bin } else { $metadata.bin.PSObject.Properties[$Package].Value }
    $entry = [IO.Path]::GetFullPath((Join-Path $folder $bin))
    if (-not $entry.StartsWith($folder + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) { throw "Invalid bin path: $Package" }
    if (-not (Test-Path -LiteralPath $entry -PathType Leaf)) { throw "Missing CLI: $entry" }
    return @{ Executable = $node; Prefix = @($entry); Version = $metadata.version }
}

function Get-LinkFindings {
    param($Report)
    if (-not $Report.Contains('error_map')) { throw 'Unsupported lychee JSON: missing error_map.' }
    $findings = @()
    foreach ($mapName in @('error_map','timeout_map')) {
      if (-not $Report.Contains($mapName)) { continue }
      foreach ($source in $Report[$mapName].Keys) {
        foreach ($link in $Report[$mapName][$source]) {
            if (-not $link.Contains('url') -or -not $link.Contains('status')) { throw 'Unsupported lychee link entry.' }
            $code = if ($link.status.Contains('code')) { $link.status.code } else { $null }
            $external = $link.url -match '^https?://'
            # Only 404/410 are definitive HTTP failures. Auth, throttling, timeout,
            # TLS, DNS, 5xx and other ambiguous results require human review.
            $category = if (-not $external -or ($mapName -ne 'timeout_map' -and $code -in @(404,410))) { 'FAIL' } else { 'REVIEW' }
            $findings += @{ Source = $source; Url = $link.url; Status = $link.status; Category = $category; Map = $mapName }
        }
      }
    }
    return $findings
}

function Get-ValeErrorText {
    param([string]$Stderr)
    $text = $Stderr.Trim()
    try {
        $parsed = $text | ConvertFrom-Json -ErrorAction Stop
        if ($parsed.PSObject.Properties['Text']) { return "$($parsed.Code) 第 $($parsed.Line) 行：$($parsed.Text)" }
    } catch {}
    if ($text.Length -gt 500) { $text = $text.Substring(0,500) + '…' }
    return $text
}

function Invoke-ValeAudit {
    param([string]$Executable,[string[]]$Arguments,[string[]]$Files,[string]$DocRoot,[int]$TimeoutSeconds,[string]$Log)
    # A runtime error in one document must not stop the remaining documents from being checked.
    $collected = @{ ExitCodes = @(); Batches = @(); Findings = @(); FileErrors = @() }
    foreach ($file in $Files) {
        $exitCode = $null
        try {
            $output = Invoke-ProfiledAuditProcess $Executable ($Arguments + @('--',(Join-Path $DocRoot $file))) $TimeoutSeconds $DocRoot -Tool 'vale' -Phase 'check' -File $file -Files @($file)
            $exitCode = $output.ExitCode
            $collected.ExitCodes += $output.ExitCode
            $collected.Batches += @{ Files = @($file); ExitCode = $output.ExitCode; TimedOut = $output.TimedOut; TimeoutSeconds = $TimeoutSeconds }
            Add-Content -LiteralPath $Log -Value "FILE: $file`nEXIT: $($output.ExitCode)`n$($output.Stdout)`n$($output.Stderr)" -Encoding utf8
            if ($output.TimedOut) { throw "检查超过 $TimeoutSeconds 秒仍未完成。" }
            if ($output.ExitCode -notin @(0,1)) { throw "退出码 $($output.ExitCode)：$(Get-ValeErrorText $output.Stderr)" }
            $report = $output.Stdout | ConvertFrom-Json -AsHashtable -ErrorAction Stop
            $alerts = @(foreach ($key in $report.Keys) { $report[$key] })
            if ($output.ExitCode -eq 1 -and -not $alerts.Count) { throw '退出码 1 但没有返回告警。' }
            if ($output.ExitCode -eq 0 -and $alerts.Count) { throw '退出码 0 却返回了告警。' }
            foreach ($alert in $alerts) {
                $collected.Findings += @{ file = $file; line = $alert.Line; column = $alert.Span[0]; rule = $alert.Check; severity = $alert.Severity; message = $alert.Message; match = $alert.Match }
            }
        } catch {
            $message = $_.Exception.Message
            $collected.FileErrors += @{ File = $file; ExitCode = $exitCode; Message = $message }
            Add-Content -LiteralPath $Log -Value "ERROR: $file`n$message" -Encoding utf8
        }
    }
    return $collected
}

function Read-ProjectAuditConfig {
    param([string]$Path)
    # Optional per-project overrides; an unreadable or unexpected file fails closed.
    $config = [ordered]@{ Path = $Path; Found = $false; RumdlDisable = @(); LycheeExclude = @(); ValeDisable = @(); FileNames = $true }
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return $config }
    $config.Found = $true
    try { $data = Get-Content -LiteralPath $Path -Raw -Encoding utf8 | ConvertFrom-Json -AsHashtable -ErrorAction Stop }
    catch { throw "Invalid project audit config ${Path}: not valid JSON." }
    if ($data -isnot [hashtable]) { throw "Invalid project audit config ${Path}: the top level must be an object." }
    foreach ($key in $data.Keys) {
        if ($key -notin @('rumdl','lychee','vale','fileNames')) { throw "Invalid project audit config ${Path}: unsupported key '$key'." }
        if ($data[$key] -isnot [hashtable]) { throw "Invalid project audit config ${Path}: '$key' must be an object." }
    }
    if ($data.ContainsKey('rumdl')) {
        foreach ($key in $data.rumdl.Keys) { if ($key -ne 'disable') { throw "Invalid project audit config ${Path}: unsupported key 'rumdl.$key'." } }
        foreach ($rule in @($data.rumdl.disable)) {
            if ($rule -isnot [string] -or $rule -notmatch '^MD\d{3}$') { throw "Invalid project audit config ${Path}: rumdl.disable entry '$rule' is not a rule such as MD036." }
            $config.RumdlDisable += $rule
        }
    }
    if ($data.ContainsKey('lychee')) {
        foreach ($key in $data.lychee.Keys) { if ($key -ne 'exclude') { throw "Invalid project audit config ${Path}: unsupported key 'lychee.$key'." } }
        foreach ($pattern in @($data.lychee.exclude)) {
            if ($pattern -isnot [string] -or -not $pattern) { throw "Invalid project audit config ${Path}: lychee.exclude entries must be non-empty strings." }
            try { [void][regex]::new($pattern) } catch { throw "Invalid project audit config ${Path}: lychee.exclude '$pattern' is not a valid regular expression." }
            $config.LycheeExclude += $pattern
        }
    }
    if ($data.ContainsKey('vale')) {
        foreach ($key in $data.vale.Keys) { if ($key -ne 'disable') { throw "Invalid project audit config ${Path}: unsupported key 'vale.$key'." } }
        foreach ($rule in @($data.vale.disable)) {
            if ($rule -isnot [string] -or $rule -cnotmatch '^Wenlab\.[A-Za-z]+$' -or -not (Test-Path -LiteralPath (Join-Path $script:ConfigRoot "styles/Wenlab/$($rule.Substring(7)).yml") -PathType Leaf)) {
                throw "Invalid project audit config ${Path}: vale.disable entry '$rule' is not a Wenlab Vale rule such as Wenlab.Quotes."
            }
            $config.ValeDisable += $rule
        }
    }
    if ($data.ContainsKey('fileNames')) {
        foreach ($key in $data.fileNames.Keys) { if ($key -ne 'enabled') { throw "Invalid project audit config ${Path}: unsupported key 'fileNames.$key'." } }
        if ($data.fileNames.ContainsKey('enabled')) {
            if ($data.fileNames.enabled -isnot [bool]) { throw "Invalid project audit config ${Path}: fileNames.enabled must be true or false." }
            $config.FileNames = $data.fileNames.enabled
        }
    }
    return $config
}

function Get-AuditFileNameProblems {
    param([string]$Name)
    # Letters of either case, digits, Chinese characters and hyphens; words are joined by hyphens.
    $han = '\p{IsCJKUnifiedIdeographs}\p{IsCJKUnifiedIdeographsExtensionA}'
    $stem = [IO.Path]::GetFileNameWithoutExtension($Name)
    $extension = [IO.Path]::GetExtension($Name)
    if ($stem -cmatch "^[A-Za-z0-9$han]+(?:-[A-Za-z0-9$han]+)*$" -and $extension -cmatch '^\.(?:md|markdown)$') { return @() }
    $problems = @()
    if ($Name -match '\s') { $problems += '含有空格，请改用连词线（-）' }
    if ($stem -match '_') { $problems += '含有下划线，请改用连词线（-）' }
    if ($stem -match '\.') { $problems += '文件名主体含有点（.），请改用连词线（-）' }
    if ($stem -match "[^\x00-\x7F$han]") { $problems += '含有中文以外的非 ASCII 字符，如全角标点' }
    if ($stem -match "[^A-Za-z0-9.\-_\s\x80-\uFFFF]") { $problems += '含有字母、数字、中文和连词线以外的符号' }
    if ($extension -cnotmatch '^\.(?:md|markdown)$') { $problems += '扩展名应为小写的 .md 或 .markdown' }
    if (-not $problems.Count) { $problems += '连词线不能出现在开头、结尾或连续出现' }
    return $problems
}

function Get-AuditMarkdownFiles {
    param([string]$Scope,[string]$DocRoot,[string]$ReportRoot)
    # Every Markdown file under the scope is audited, Git-ignored ones included; only Git metadata,
    # installed dependencies, archive directories (any case) and the report output are skipped.
    # Linked directories are not followed. -in compares case-insensitively.
    $skippedNames = @('.git','node_modules','archive')
    $reportBase = $ReportRoot.TrimEnd('\','/') + [IO.Path]::DirectorySeparatorChar
    $candidates = [Collections.Generic.List[string]]::new()
    if (Test-Path -LiteralPath $Scope -PathType Leaf) { $candidates.Add($Scope) }
    else {
        $pending = [Collections.Generic.Stack[string]]::new()
        $pending.Push($Scope)
        while ($pending.Count) {
            $directory = $pending.Pop()
            foreach ($child in [IO.Directory]::EnumerateDirectories($directory)) {
                $info = [IO.DirectoryInfo]::new($child)
                if ($info.Name -in $skippedNames -or ($info.Attributes -band [IO.FileAttributes]::ReparsePoint)) { continue }
                if (($info.FullName + [IO.Path]::DirectorySeparatorChar).StartsWith($reportBase,[StringComparison]::OrdinalIgnoreCase)) { continue }
                $pending.Push($info.FullName)
            }
            foreach ($file in [IO.Directory]::EnumerateFiles($directory)) { $candidates.Add($file) }
        }
    }
    $found = foreach ($file in $candidates) {
        $full = [IO.Path]::GetFullPath($file)
        if ([IO.Path]::GetExtension($full) -notin @('.md','.markdown') -or $full.StartsWith($reportBase,[StringComparison]::OrdinalIgnoreCase)) { continue }
        [IO.Path]::GetRelativePath($DocRoot,$full).Replace('\','/')
    }
    return @($found | Sort-Object -Unique)
}

function Get-AuditArchiveLinks {
    param([string[]]$Files,[string]$DocRoot)
    # Reports links from current documents into directories named archive (any case). Inline links,
    # images and reference definitions count; fenced code and inline code do not. "/" targets resolve
    # against the project root, as lychee does. Report only: the gate status is not affected.
    $pattern = '(?:!?\[[^\]]*\]\(\s*|^\s{0,3}\[[^\]]+\]:\s*)(?<target><[^>]*>|[^\s)]+)'
    $found = [Collections.Generic.List[object]]::new()
    foreach ($file in $Files) {
        if ('archive' -in @($file.Split('/') | Select-Object -SkipLast 1)) { continue }
        $full = Join-Path $DocRoot $file
        $lines = [IO.File]::ReadAllLines($full)
        $fence = $null
        for ($i = 0; $i -lt $lines.Count; $i++) {
            $marker = [regex]::Match($lines[$i], '^\s{0,3}(`{3,}|~{3,})')
            if ($marker.Success) {
                $char = $marker.Groups[1].Value[0]
                if (-not $fence) { $fence = $char } elseif ($char -eq $fence) { $fence = $null }
                continue
            }
            if ($fence) { continue }
            $masked = [regex]::Replace($lines[$i], '(`+).*?\1', { param($m) ' ' * $m.Length })
            foreach ($match in [regex]::Matches($masked, $pattern)) {
                $group = $match.Groups['target']
                $target = $group.Value.Trim('<','>')
                $path = $target.Split('#')[0].Split('?')[0]
                if (-not $path -or $path.StartsWith('//') -or $path -match '^[A-Za-z][A-Za-z0-9+.-]*:') { continue }
                $path = [Uri]::UnescapeDataString($path)
                $base = if ($path.StartsWith('/')) { $DocRoot } else { Split-Path $full }
                try { $resolved = [IO.Path]::GetFullPath((Join-Path $base $path.TrimStart('/'))) } catch { continue }
                $segments = [IO.Path]::GetRelativePath($DocRoot, $resolved).Split([char[]]@('\','/'))
                if ('archive' -in $segments) {
                    $found.Add([ordered]@{ File = $file; Line = $i + 1; Column = $group.Index + 1; Target = $target })
                }
            }
        }
    }
    return $found.ToArray()
}

function Invoke-DocsAudit {
    [CmdletBinding()]
    param([ValidateSet('LocalGate','RemoteGate')][string]$Gate, [string]$Path = 'docs', [string]$ReportDirectory = '.tmp/docs-audit', [int]$TimeoutSeconds = 180, [switch]$Profiler, [string]$Dictionary)
    $script:ProfileCalls=$null
    $dictionaryInfo = [ordered]@{ Base = [IO.Path]::GetFullPath((Join-Path $script:Root '.wenlab/dictionary.txt')); Project = $null; ProjectFound = $false; ProjectIsBase = $false; Extra = $null }
    $scanMode = $null
    $projectConfig = $null
    $warnings = [Collections.Generic.List[string]]::new()
    if($Profiler){$script:ProfileCalls=[Collections.Generic.List[object]]::new()}
    $auditTimer=[Diagnostics.Stopwatch]::StartNew()
    $results = [Collections.Generic.List[object]]::new()
    $files = @()
    $archiveLinks = @()
    $archiveScanned = $false
    $docRoot = $null
    $reportRoot = if ([IO.Path]::IsPathRooted($ReportDirectory)) { [IO.Path]::GetFullPath($ReportDirectory) } else { [IO.Path]::GetFullPath((Join-Path $script:Root $ReportDirectory)) }
    $run = Join-Path $reportRoot "$Gate/$([DateTime]::UtcNow.ToString('yyyyMMddTHHmmssfffZ'))-$([guid]::NewGuid().ToString('N').Substring(0,8))"
    try {
        $scope = if ([IO.Path]::IsPathRooted($Path)) { [IO.Path]::GetFullPath($Path) } else { [IO.Path]::GetFullPath((Join-Path $script:Root $Path)) }
        # Reports must never overwrite input documents.
        if ([IO.Path]::GetExtension($run) -in @('.md','.markdown')) { throw 'Invalid report directory.' }
        [void][IO.Directory]::CreateDirectory($run)
        if (-not (Test-Path -LiteralPath $scope)) { throw "Path not found: $scope" }
        $git = Get-AuditExecutable git
        # The project root is the scope's Git work tree root, or the scope directory itself outside Git.
        $scopeDirectory = if (Test-Path -LiteralPath $scope -PathType Leaf) { Split-Path $scope } else { $scope }
        $top = Invoke-ProfiledAuditProcess $git @('-C',$scopeDirectory,'rev-parse','--show-toplevel') 30 -Tool 'orchestrator' -Phase 'git-root'
        $inGit = $top.ExitCode -eq 0 -and -not $top.TimedOut -and [bool]$top.Stdout.Trim()
        $docRoot = if ($inGit) { [IO.Path]::GetFullPath($top.Stdout.Trim()) } else { [IO.Path]::GetFullPath($scopeDirectory) }
        # Only a scope that is the repository root itself follows Git ignore rules.
        $scanMode = if ($inGit -and (Test-Path -LiteralPath $scope -PathType Container) -and [IO.Path]::GetFullPath($scope).TrimEnd('\','/') -eq $docRoot.TrimEnd('\','/')) { 'git' } else { 'recursive' }
        $relative = [IO.Path]::GetRelativePath($docRoot, $scope).Replace('\','/')
        if ($relative -eq '..' -or $relative.StartsWith('../') -or [IO.Path]::IsPathRooted($relative)) { throw "Path is outside its Git work tree: $scope" }
        # Project-specific CSpell words live in the audited project, not in this tool.
        # All project-level audit settings live in <project root>/.wenlab/.
        $settingsDirectory = [IO.Path]::GetFullPath((Join-Path $docRoot '.wenlab'))
        $dictionaryInfo.Project = Join-Path $settingsDirectory 'dictionary.txt'
        $dictionaryInfo.ProjectFound = Test-Path -LiteralPath $dictionaryInfo.Project -PathType Leaf
        # Auditing wenlab itself: the project dictionary is the fallback dictionary already loaded by cspell.json.
        $dictionaryInfo.ProjectIsBase = $dictionaryInfo.Project -eq $dictionaryInfo.Base
        if (-not $dictionaryInfo.ProjectFound) {
            $warnings.Add("项目词典不存在：$($dictionaryInfo.Project)；本次 CSpell 只使用 wenlab 词典$(if($Dictionary){'和 -Dictionary 附加的词典'})。")
        }
        if ($Dictionary) {
            $candidate = if ([IO.Path]::IsPathRooted($Dictionary)) { [IO.Path]::GetFullPath($Dictionary) } else { [IO.Path]::GetFullPath((Join-Path $docRoot $Dictionary)) }
            if (-not (Test-Path -LiteralPath $candidate -PathType Leaf)) { throw "Dictionary not found: $candidate" }
            $dictionaryInfo.Extra = $candidate
        }
        $projectConfig = Read-ProjectAuditConfig (Join-Path $settingsDirectory 'docs-audit.json')
        if ($scanMode -eq 'git') {
            $scan = Invoke-ProfiledAuditProcess $git @('-C',$docRoot,'ls-files','-z','--cached','--others','--exclude-standard') 30 -Tool 'orchestrator' -Phase 'git-scan'
            if ($scan.ExitCode -ne 0 -or $scan.TimedOut) { throw "Git scan failed: $($scan.Stderr)" }
            $reportBase = $reportRoot.TrimEnd('\','/') + [IO.Path]::DirectorySeparatorChar
            $files = @($scan.Stdout.Split([char]0, [StringSplitOptions]::RemoveEmptyEntries) | Where-Object {
                [IO.Path]::GetExtension($_) -in @('.md','.markdown') -and 'archive' -notin @($_.Split('/') | Select-Object -SkipLast 1) -and -not [IO.Path]::GetFullPath((Join-Path $docRoot $_)).StartsWith($reportBase,[StringComparison]::OrdinalIgnoreCase)
            } | Sort-Object -Unique)
        } else {
            $scanTimer = [Diagnostics.Stopwatch]::StartNew()
            $files = @(Get-AuditMarkdownFiles -Scope $scope -DocRoot $docRoot -ReportRoot $reportRoot)
            $scanTimer.Stop()
            if ($null -ne $script:ProfileCalls) { $script:ProfileCalls.Add([pscustomobject][ordered]@{ Tool='orchestrator'; Phase='file-scan'; File=''; Files=@(); Executable='filesystem'; DurationMs=$scanTimer.Elapsed.TotalMilliseconds; ExitCode=0; TimedOut=$false; Error='' }) }
        }
        if (-not $files.Count) { throw "No Markdown files under $Path." }
        foreach ($file in $files) { if (-not (Test-Path -LiteralPath (Join-Path $docRoot $file) -PathType Leaf)) { throw "Missing input file: $file" } }
        $before = @{}
        foreach ($file in $files) { $before[$file] = (Get-FileHash -LiteralPath (Join-Path $docRoot $file) -Algorithm SHA256).Hash }
        $archiveLinks = @(Get-AuditArchiveLinks -Files $files -DocRoot $docRoot)
        $archiveScanned = $true
        $inputList=Join-Path $run 'input-files.txt'
        [IO.File]::WriteAllLines($inputList,[string[]]@($files | ForEach-Object {Join-Path $docRoot $_}),[Text.UTF8Encoding]::new($false))
        if ($projectConfig.FileNames) {
            $nameTimer = [Diagnostics.Stopwatch]::StartNew()
            $nameResult = [ordered]@{ Tool = 'filenames'; Status = 'PASS'; Version = '内置'; ExitCodes = @(); Batches = @(); Message = ''; Findings = @() }
            foreach ($file in $files) {
                $problems = @(Get-AuditFileNameProblems ([IO.Path]::GetFileName($file)))
                if ($problems.Count) { $nameResult.Findings += @{ File = $file; Problems = $problems } }
            }
            if ($nameResult.Findings.Count) { $nameResult.Status = 'FAIL' }
            $nameTimer.Stop()
            if ($Profiler) { $nameResult.DurationMs = $nameTimer.Elapsed.TotalMilliseconds }
            $results.Add($nameResult)
            Write-Host "[$($nameResult.Status)] filenames"
        }
        $checks = @('autocorrect','rumdl','cspell','prettier','vale','lychee-local')
        if ($Gate -eq 'RemoteGate') { $checks += 'lychee-online' }
        foreach ($check in $checks) {
            $checkTimer=[Diagnostics.Stopwatch]::StartNew()
            $result = [ordered]@{ Tool = $check; Status = 'ERROR'; Version = $null; ExitCodes = @(); Batches = @(); Message = ''; Findings = @(); Log = "$check.log" }
            $log = Join-Path $run $result.Log
            try {
                $prefix = @()
                $qualityExit = 1
                switch ($check) {
                    'autocorrect' {
                        $exe = Get-AuditExecutable autocorrect
                        $config = Join-Path $script:ConfigRoot '.autocorrectrc'
                        $arguments = @('--lint','--strict','--format','json','--config',$config)
                    }
                    'rumdl' {
                        $exe = Get-AuditExecutable rumdl
                        $config = Join-Path $script:ConfigRoot 'rumdl.toml'
                        $arguments = @('check','--config',$config,'--no-code-block-tools','--no-cache','--deny-config-warnings','--fail-on','any','--output-format','json','--color','never')
                        if ($projectConfig.RumdlDisable.Count) { $arguments += @('--extend-disable', ($projectConfig.RumdlDisable -join ',')) }
                    }
                    'cspell' {
                        $tool = Get-NpmAuditTool $check '10.3.6'; $exe = $tool.Executable; $prefix = $tool.Prefix
                        $config = Join-Path $script:ConfigRoot 'cspell.json'
                        # cspell.json always loads the wenlab dictionary; project and extra dictionaries are added on top.
                        $definitions = @()
                        if ($dictionaryInfo.ProjectFound -and -not $dictionaryInfo.ProjectIsBase) { $definitions += @{ name = 'project'; path = $dictionaryInfo.Project; addWords = $true } }
                        if ($dictionaryInfo.Extra) { $definitions += @{ name = 'extra'; path = $dictionaryInfo.Extra } }
                        if ($definitions.Count) {
                            $runConfig = Join-Path $run 'cspell-config.json'
                            @{ version = '0.2'; import = @($config); dictionaryDefinitions = $definitions; dictionaries = @($definitions | ForEach-Object { $_.name }) } | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $runConfig -Encoding utf8
                            $config = $runConfig
                        }
                        $arguments = @('lint','--config',$config,'--no-progress','--no-summary')
                    }
                    'prettier' {
                        $tool = Get-NpmAuditTool $check '3.9.9'; $exe = $tool.Executable; $prefix = $tool.Prefix
                        $config = Join-Path $script:ConfigRoot '.prettierrc.json'
                        $arguments = @('--check','--config',$config,'--ignore-path',(Join-Path $script:ConfigRoot '.prettierignore'))
                    }
                    'vale' {
                        $exe = Get-AuditExecutable vale
                        $config = Join-Path $script:ConfigRoot '.vale.ini'
                        if ($projectConfig.ValeDisable.Count) {
                            # Run-specific copy: absolute StylesPath, and rule switches appended to the last
                            # section of .vale.ini, which is the Markdown glob.
                            $baseText = Get-Content -LiteralPath $config -Raw -Encoding utf8
                            $runText = [regex]::Replace($baseText, '(?m)^StylesPath\s*=\s*(.+?)\s*$', { param($m) 'StylesPath = ' + [IO.Path]::GetFullPath((Join-Path $script:ConfigRoot $m.Groups[1].Value)).Replace('\','/') })
                            $runText = $runText.TrimEnd() + "`n" + (($projectConfig.ValeDisable | ForEach-Object { "$_ = NO" }) -join "`n") + "`n"
                            $config = Join-Path $run 'vale.ini'
                            [IO.File]::WriteAllText($config, $runText, [Text.UTF8Encoding]::new($false))
                        }
                        $arguments = @('--config',$config,'--output=JSON')
                    }
                    default {
                        $exe = Get-AuditExecutable lychee
                        $config = Join-Path $script:ConfigRoot 'lychee.toml'
                        $arguments = @('--config',$config,'--no-progress','--format','json','--include-fragments','--root-dir',$docRoot)
                        if ($check -eq 'lychee-local') { $arguments += '--offline' }
                        foreach ($pattern in $projectConfig.LycheeExclude) { $arguments += @('--exclude', $pattern) }
                        $qualityExit = 2
                    }
                }
                if (-not (Test-Path -LiteralPath $config -PathType Leaf)) { throw "Missing config: $config" }
                $version = Invoke-ProfiledAuditProcess $exe ($prefix + @('--version')) 15 -Tool $check -Phase 'version'
                if ($version.ExitCode -ne 0 -or $version.TimedOut) { throw "Version probe failed: $($version.Stderr)" }
                $result.Version = $version.Stdout.Trim()
                if ($check -eq 'autocorrect' -and $result.Version -ne 'AutoCorrect 2.16.3') { throw 'AutoCorrect 2.16.3 is required.' }
                if ($check -eq 'rumdl' -and $result.Version -ne 'rumdl 0.3.0') { throw 'rumdl 0.3.0 is required.' }
                if ($check -eq 'vale' -and $result.Version -ne 'vale version v3.24.0') { throw 'Vale 3.24.0 is required.' }
                if ($check -like 'lychee-*' -and $result.Version -ne 'lychee 0.24.2') { throw 'lychee 0.24.2 is required.' }
                if($check -eq 'prettier'){
                    $requestPath=Join-Path $run 'prettier-check-request.json'
                    @{Config=$config;IgnorePath=(Join-Path $script:ConfigRoot '.prettierignore');Files=@($files | ForEach-Object {@{File=$_;Source=(Join-Path $docRoot $_)}})} | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $requestPath -Encoding utf8
                    $prefix=@((Join-Path $PSScriptRoot 'Check-Markdown.mjs'))
                    $arguments=@($requestPath)
                }
                $result.Status = 'PASS'
                if ($check -eq 'vale') {
                    $vale = Invoke-ValeAudit -Executable $exe -Arguments $arguments -Files $files -DocRoot $docRoot -TimeoutSeconds $TimeoutSeconds -Log $log
                    $result.ExitCodes = $vale.ExitCodes; $result.Batches = $vale.Batches; $result.Findings = $vale.Findings; $result.FileErrors = $vale.FileErrors
                    if ($vale.FileErrors.Count) { $result.Status = 'ERROR'; $result.Message = "Vale 未能完成 $($vale.FileErrors.Count)/$($files.Count) 篇文档的检查，其余文档已检查完毕；详见 diagnosis.md。" }
                    elseif ($vale.Findings.Count) { $result.Status = 'FAIL' }
                }
                $index = 0
                $batches=if($check -eq 'vale'){@()}elseif($check -in @('cspell','prettier','lychee-local','lychee-online')){
                    @([pscustomobject]@{Files=$files})
                }else{@($files | ForEach-Object {[pscustomobject]@{Files=@($_)}})}
                foreach ($batch in $batches) {
                    $index++
                    $batchFiles=@($batch.Files)
                    $file=if($batchFiles.Count -eq 1){$batchFiles[0]}else{"batch $index ($($batchFiles.Count) files)"}
                    $fileArguments = $arguments
                    $jsonFile = Join-Path $run "$check-$index.json"
                    if ($check -like 'lychee-*') { $fileArguments += @('--output',$jsonFile) }
                    if($check -eq 'cspell'){$fileArguments+=@('--file-list',$inputList)}
                    elseif($check -like 'lychee-*'){$fileArguments+=@('--files-from',$inputList)}
                    elseif($check -ne 'prettier'){$fileArguments += @('--')+@($batchFiles | ForEach-Object {Join-Path $docRoot $_})}
                    $batchTimeout=[int][Math]::Min([Math]::Floor([int]::MaxValue/1000.0),[double]$TimeoutSeconds*$batchFiles.Count)
                    # AutoCorrect panics on files outside its working directory.
                    $output = Invoke-ProfiledAuditProcess $exe ($prefix + $fileArguments) $batchTimeout $docRoot -Tool $check -Phase 'check' -File $file -Files $batchFiles
                    $result.ExitCodes += $output.ExitCode
                    $result.Batches+=@{Files=$batchFiles;ExitCode=$output.ExitCode;TimedOut=$output.TimedOut;TimeoutSeconds=$batchTimeout}
                    Add-Content -LiteralPath $log -Value "FILE: $file`nFILES: $($batchFiles | ConvertTo-Json -Compress -AsArray)`nEXIT: $($output.ExitCode)`n$($output.Stdout)`n$($output.Stderr)" -Encoding utf8
                    if ($output.TimedOut) { throw "Tool exceeded $batchTimeout seconds for $file." }
                    if($check -eq 'prettier'){
                        $records=@($output.Stdout | ConvertFrom-Json)
                        $result.ConfigurationRecords=@()
                        if($records.Count -ne $batchFiles.Count){throw 'Prettier API returned an incomplete inventory.'}
                        for($recordIndex=0;$recordIndex -lt $records.Count;$recordIndex++){
                            $record=$records[$recordIndex]
                            if($record.PSObject.Properties['Configuration'] -and $record.Configuration){$result.ConfigurationRecords+=@{File=$record.File;Configuration=$record.Configuration}}
                            if($record.File -cne $batchFiles[$recordIndex] -or $record.Status -notin @('PASS','FAIL','ERROR')){throw 'Invalid Prettier API result.'}
                            if($record.Status -ne 'PASS'){$result.Findings+=@{File=$record.File;Status=$record.Status;Message=$record.Error}}
                            if($Profiler){$script:ProfileCalls.Add([pscustomobject]@{Tool='prettier';Phase='check-api';File=$record.File;Files=@($record.File);Executable='Prettier API';DurationMs=$record.DurationMs;ExitCode=$(if($record.Status -eq 'ERROR'){2}elseif($record.Status -eq 'FAIL'){1}else{0});TimedOut=$false;Error=$record.Error})}
                        }
                        $expectedExit=if(@($records | Where-Object Status -eq 'ERROR').Count){2}elseif(@($records | Where-Object Status -eq 'FAIL').Count){1}else{0}
                        if($output.ExitCode -ne $expectedExit){throw 'Inconsistent Prettier API exit code and results.'}
                        $output.Stdout | Set-Content -LiteralPath (Join-Path $run 'prettier-check.json') -Encoding utf8
                    }
                    if ($output.ExitCode -notin @(0,$qualityExit)) { throw "Unexpected tool exit $($output.ExitCode) for $file; see log." }
                    if($check -eq 'autocorrect'){
                        $diagnostics=@(Get-AutoCorrectFindings $output.Stdout)
                        if($output.ExitCode -eq 1 -and -not $diagnostics.Count){throw 'AutoCorrect failed without supported diagnostic entries; see log.'}
                        $result.Findings+=$diagnostics
                        # AutoCorrect 2.16.3 JSON mode exits 0 even with findings; strict Gate status follows diagnostics.
                        if($diagnostics.Count){$result.Status='FAIL'}
                    }
                    if($check -eq 'cspell'){$result.Findings+=@(Get-CSpellFindings ($output.Stdout+"`n"+$output.Stderr))}
                    if ($check -eq 'rumdl') {
                        $diagnostics = @($output.Stdout | ConvertFrom-Json)
                        $result.Findings += $diagnostics
                    }
                    if ($check -like 'lychee-*') {
                        $json = Get-Content -LiteralPath $jsonFile -Raw | ConvertFrom-Json -AsHashtable
                        $findings = @(Get-LinkFindings $json)
                        if ($output.ExitCode -eq $qualityExit -and -not $findings.Count) { throw 'lychee failed but returned no supported error entries.' }
                        if ($output.ExitCode -eq 0 -and $findings.Count) { throw 'Inconsistent lychee report: exit 0 with error entries.' }
                        $result.Findings += $findings
                        if (@($findings | Where-Object Category -eq 'FAIL').Count) { $result.Status = 'FAIL' }
                        elseif ($findings.Count -and $result.Status -eq 'PASS') { $result.Status = 'REVIEW' }
                    } elseif ($output.ExitCode -eq $qualityExit) { $result.Status = 'FAIL' }
                }
            } catch {
                $result.Status = 'ERROR'
                $result.Message = $_.Exception.Message
                Add-Content -LiteralPath $log -Value $result.Message -Encoding utf8
            }
            $checkTimer.Stop()
            if($Profiler){$result.DurationMs=$checkTimer.Elapsed.TotalMilliseconds}
            $results.Add($result)
            $timing=if($Profiler){' ({0:F3} s)' -f ($result.DurationMs/1000)}else{''}
            Write-Host "[$($result.Status)] $check$timing $($result.Message)"
        }
        foreach ($file in $files) {
            if ((Get-FileHash -LiteralPath (Join-Path $docRoot $file) -Algorithm SHA256).Hash -ne $before[$file]) { throw "Read-only invariant violated: $file" }
        }
    } catch {
        $results.Add(@{ Tool = 'orchestrator'; Status = 'ERROR'; Message = $_.Exception.Message })
        Write-Host "[ERROR] $($_.Exception.Message)"
    }
    $statuses = @($results | ForEach-Object { $_.Status })
    $exitCode = if ('ERROR' -in $statuses) { 2 } elseif ('FAIL' -in $statuses -or 'REVIEW' -in $statuses) { 1 } else { 0 }
    $summary = [ordered]@{
        Gate = $Gate; GateName = $(if ($Gate -eq 'RemoteGate') {'远程格式质量阀门'} else {'本地格式质量阀门'}); Status = $(if ($exitCode -eq 2) {'ERROR'} elseif ('FAIL' -in $statuses) {'FAIL'} elseif ('REVIEW' -in $statuses) {'REVIEW'} else {'PASS'})
        ExitCode = $exitCode; TimestampUtc = [DateTime]::UtcNow.ToString('o'); Root = $docRoot
        Scope = $Path; ScanMode = $scanMode; Files = $files; Results = $results.ToArray(); Dictionary = $dictionaryInfo; ProjectConfig = $projectConfig; Warnings = $warnings.ToArray(); ArchiveLinks = $archiveLinks; ArchiveLinksScanned = $archiveScanned
        Invocation = @{ TimeoutSeconds=$TimeoutSeconds; Profiler=[bool]$Profiler; Dictionary=$Dictionary }
        NotVerified = @('中文错别字与语病','跨文档语义一致性与重复','Obsidian/MDX 等扩展语法') + $(if ($Gate -ne 'RemoteGate') { @('外部 URL 可达性') } else { @() })
    }
    try {
        [void][IO.Directory]::CreateDirectory($run)
        $reviewTimer=[Diagnostics.Stopwatch]::StartNew()
        if ($files.Count -gt 0) {
            try {
                $summary.Review = New-AuditReviewArtifacts -Summary $summary -Run $run -Scope $scope -TimeoutSeconds $TimeoutSeconds
                if($summary.Review.Contains('RejectedFiles') -and $summary.Review.RejectedFiles.Count){
                    $summary.Status='ERROR';$summary.ExitCode=2;$exitCode=2
                    $formatResult=$summary.Results | Where-Object Tool -eq 'prettier'
                    $formatResult.Status='ERROR'
                    $formatResult.Message="$($summary.Review.RejectedFiles.Count) 篇预览被隔离（格式不稳定、配置不一致或格式化错误）；原文副本已保留，详见报告独立清单。"
                    Write-Host "[ERROR] $($formatResult.Message)"
                }
            }
            catch {
                $summary.Review = @{ Status='ERROR';Message=$_.Exception.Message }
                $summary.Status='ERROR';$summary.ExitCode=2;$exitCode=2
                Write-Host "[ERROR] Review artifacts: $($_.Exception.Message)"
            }
        }
        $reviewTimer.Stop()
        if($Profiler){
            $auditTimer.Stop()
            $statistics=@($script:ProfileCalls | Group-Object Tool,Phase | ForEach-Object {
                $durations=$_.Group | Measure-Object DurationMs -Sum -Minimum -Maximum -Average
                [ordered]@{Tool=$_.Group[0].Tool;Phase=$_.Group[0].Phase;Count=$_.Count;TotalMs=$durations.Sum;MinMs=$durations.Minimum;MaxMs=$durations.Maximum;AverageMs=$durations.Average}
            })
            $summary.Profile=[ordered]@{Enabled=$true;DurationMs=$auditTimer.Elapsed.TotalMilliseconds;ReviewArtifactsMs=$reviewTimer.Elapsed.TotalMilliseconds;Statistics=$statistics;Calls=$script:ProfileCalls.ToArray();Note='Wall-clock milliseconds; tool totals include subprocess time and orchestration. Review overlaps preview calls. Final report serialization and disk writes are excluded.'}
            $summary.Profile | ConvertTo-Json -Depth 15 | Set-Content -LiteralPath (Join-Path $run 'profile.json') -Encoding utf8
            Write-Host ('[PROFILE] total {0:F3} s; review artifacts {1:F3} s' -f ($summary.Profile.DurationMs/1000),($summary.Profile.ReviewArtifactsMs/1000))
            foreach($stat in $statistics){Write-Host ('[PROFILE] {0}/{1}: {2} calls, total {3:F3} s, avg {4:F3} ms, max {5:F3} ms' -f $stat.Tool,$stat.Phase,$stat.Count,($stat.TotalMs/1000),$stat.AverageMs,$stat.MaxMs)}
        }
        $summary | ConvertTo-Json -Depth 30 | Set-Content -LiteralPath (Join-Path $run 'summary.json') -Encoding utf8
        Write-AuditDiagnosis -Summary $summary -Run $run
        Write-Host "$Gate $($summary.Status): $($files.Count) files"
        foreach ($warning in $summary.Warnings) { Write-Host "[WARN] $warning" }
        if ($archiveLinks.Count) {
            Write-Host "[INFO] $($archiveLinks.Count) 处链接指向 archive 目录下的归档文档（不影响结果），清单见 diagnosis.md 的「对归档文档的链接引用」一节。"
            if ($exitCode -eq 0) { Write-Host ([IO.Path]::GetFullPath((Join-Path $run 'diagnosis.md'))) }
        }
        if ($exitCode -ne 0) {
            Write-Host '诊断与修复建议：'
            Write-Host ([IO.Path]::GetFullPath((Join-Path $run 'diagnosis.md')))
        }
        if ($exitCode -ne 0 -and $summary.Contains('Review') -and $summary.Review.Status -eq 'READY') {
            $launcherPath = [IO.Path]::GetFullPath((Join-Path $run $summary.Review.Launcher)).Replace("'", "''")
            Write-Host '打开 GUI 全量规则比对：'
            Write-Host "pwsh -NoProfile -File '$launcherPath'"
        }
    } catch { Write-Host "[ERROR] Cannot write report: $($_.Exception.Message)"; return 2 }
    return $exitCode
}

Export-ModuleMember -Function Invoke-DocsAudit
