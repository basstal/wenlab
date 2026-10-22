#requires -Version 7.2
[CmdletBinding()]
param(
    [string]$RunDirectory = $PSScriptRoot,
    [string]$BeyondComparePath,
    [switch]$CheckOnly
)
$ErrorActionPreference = 'Stop'
$run = (Resolve-Path -LiteralPath $RunDirectory).Path
$manifestPath = Join-Path $run 'comparison.json'
$manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
if (-not $BeyondComparePath) { $BeyondComparePath = $env:BEYOND_COMPARE_EXE }
if (-not $BeyondComparePath) { $BeyondComparePath = $manifest.BeyondCompareExecutable }
if (-not $BeyondComparePath -or -not (Test-Path -LiteralPath $BeyondComparePath -PathType Leaf)) {
    throw '未找到 Beyond Compare，请通过 -BeyondComparePath 或 BEYOND_COMPARE_EXE 指定已有 BCompare.exe。'
}
$original = $manifest.OriginalDirectory
$preview = Join-Path $run 'repair-preview'
foreach ($directory in @($original,$preview)) {
    if (-not (Test-Path -LiteralPath $directory -PathType Container)) { throw "目录不存在：$directory" }
}
# Never silently compare an old preview against subsequently edited sources.
$checkedConfiguration=@{}
foreach ($file in $manifest.Files) {
    $source = Join-Path $original $file.RelativePath
    $copy = Join-Path $preview $file.RelativePath
    if ((Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash -ne $file.SourceSha256) { throw "原文已变化，请重新执行 Gate：$source" }
    if ((Get-FileHash -LiteralPath $copy -Algorithm SHA256).Hash -ne $file.PreviewSha256) { throw "预览已变化，请重新执行 Gate：$copy" }
    if($file.PSObject.Properties['Configuration'] -and $file.Configuration){
        foreach($dependency in $file.Configuration.Files){
            if(-not $checkedConfiguration.ContainsKey($dependency.Path)){
                if(-not(Test-Path -LiteralPath $dependency.Path -PathType Leaf)){throw "配置文件已变化，请重新执行 Gate：$($dependency.Path)"}
                $checkedConfiguration[$dependency.Path]=(Get-FileHash -LiteralPath $dependency.Path -Algorithm SHA256).Hash
            }
            if($checkedConfiguration[$dependency.Path] -ne $dependency.Sha256){throw "配置或插件已变化，请重新执行 Gate：$($dependency.Path)"}
        }
    }
}
Write-Host "原始目录：$original"
Write-Host "修复预览：$preview"
$isolated=@($manifest.Files | Where-Object {$_.PreviewStatus -in @('UNSTABLE_FORMAT','CONFIGURATION_MISMATCH','UNCHANGED_FORMAT_ERROR')})
if($isolated.Count){Write-Warning "$($isolated.Count) 篇预览已隔离并保留原文副本；请查看 diagnosis.md 的独立清单，GUI 无差异不代表通过。"}
if ($CheckOnly) { return }

# Import only this run's named Folder Compare session. No global defaults,
# file formats, copy/sync commands, HTML reports or comparison logs.
$xml = [xml]::new()
[void]$xml.AppendChild($xml.CreateXmlDeclaration('1.0','utf-8',$null))
$sessions = $xml.CreateElement('BCSessions')
$sessions.SetAttribute('Version','1'); $sessions.SetAttribute('MinVersion','1')
[void]$xml.AppendChild($sessions)
$session = $xml.CreateElement('TDirCompareSession')
$session.SetAttribute('Value',$manifest.SessionName)
[void]$sessions.AppendChild($session)
$filters = $xml.CreateElement('Filters'); [void]$session.AppendChild($filters)
$setting=$xml.CreateElement('NameFilter');$setting.SetAttribute('Value',$manifest.NameFilters);[void]$filters.AppendChild($setting)
$rules = $xml.CreateElement('Rules'); [void]$session.AppendChild($rules)
foreach ($name in @('UseContentComparison','ExpandAllOnLoad')) {
    $setting=$xml.CreateElement($name); $setting.SetAttribute('Value','True'); [void]$rules.AppendChild($setting)
}
# In the BC4 session schema an omitted ContentCompareKind restores the native
# rules-based default (not a user's new-session defaults). Explicitly forbid
# skipping files whose quick tests match; GUI round-trip verified on 4.3.4.
$setting=$xml.CreateElement('ContentCompareSkipSame');$setting.SetAttribute('Value','False');[void]$rules.AppendChild($setting)
$specs = $xml.CreateElement('Specs'); [void]$session.AppendChild($specs)
foreach ($entry in @(@{Name='Left';Value=$original},@{Name='Right';Value=$preview})) {
    $element=$xml.CreateElement($entry.Name);$element.SetAttribute('Value',$entry.Value);[void]$specs.AppendChild($element)
}
# "Only Compare Files" hides folders without files that pass the name filter.
$state = $xml.CreateElement('State'); [void]$session.AppendChild($state)
$setting=$xml.CreateElement('DirHandling');$setting.SetAttribute('Value','dirCompareFilesOnly');[void]$state.AppendChild($setting)
$package = Join-Path $run 'comparison.bcpkg'
# Overwrite only our own generated package; never edit BCSessions.xml directly.
$archive=[IO.Compression.ZipArchive]::new([IO.File]::Open($package,[IO.FileMode]::Create),[IO.Compression.ZipArchiveMode]::Create)
try {
    $entry=$archive.CreateEntry('BCSessions.xml')
    $stream=$entry.Open()
    try { $bytes=[Text.UTF8Encoding]::new($false).GetBytes($xml.OuterXml);$stream.Write($bytes,0,$bytes.Length) } finally {$stream.Dispose()}
} finally {$archive.Dispose()}

$importInfo=[Diagnostics.ProcessStartInfo]::new()
$importInfo.FileName=$BeyondComparePath
$importInfo.UseShellExecute=$false
$importInfo.CreateNoWindow=$true
$importInfo.ArgumentList.Add('/silent')
$importInfo.ArgumentList.Add($package)
$process=[Diagnostics.Process]::Start($importInfo)
try {
    if (-not $process.WaitForExit(15000)) { throw 'Beyond Compare 导入会话超时。' }
    if ($process.ExitCode -ne 0) { throw "导入会话失败：$($process.ExitCode)" }
} finally {$process.Dispose()}

$info=[Diagnostics.ProcessStartInfo]::new()
$info.FileName=$BeyondComparePath
$info.UseShellExecute=$false
$info.CreateNoWindow=$false
$info.ArgumentList.Add('/expandall')
$info.ArgumentList.Add("/filters=$($manifest.NameFilters)")
$info.ArgumentList.Add($manifest.SessionName)
$process=[Diagnostics.Process]::Start($info)
if ($null -eq $process) { throw 'Beyond Compare 启动失败。' }
$process.Dispose()
