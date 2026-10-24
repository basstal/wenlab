#requires -Version 7.2
[CmdletBinding()]
param([string]$Path = 'docs', [string]$ReportDirectory = '.tmp/docs-audit', [ValidateRange(1,3600)][int]$TimeoutSeconds = 180, [switch]$Profiler, [string]$Dictionary)
# An explicit relative -Path is relative to the caller's working directory; the default stays on this repository's docs.
if ($PSBoundParameters.ContainsKey('Path') -and -not [IO.Path]::IsPathRooted($Path)) { $Path = [IO.Path]::GetFullPath((Join-Path (Get-Location -PSProvider FileSystem).ProviderPath $Path)) }
Import-Module (Join-Path $PSScriptRoot 'DocsAudit.psm1') -Force
exit (Invoke-DocsAudit -Gate RemoteGate -Path $Path -ReportDirectory $ReportDirectory -TimeoutSeconds $TimeoutSeconds -Profiler:$Profiler -Dictionary $Dictionary)
