#requires -Version 7.2
[CmdletBinding()]
param([string]$Path = 'docs', [string]$ReportDirectory = '.tmp/docs-audit', [ValidateRange(1,3600)][int]$TimeoutSeconds = 180, [switch]$Profiler, [string]$Dictionary)
Import-Module (Join-Path $PSScriptRoot 'DocsAudit.psm1') -Force
exit (Invoke-DocsAudit -Gate RemoteGate -Path $Path -ReportDirectory $ReportDirectory -TimeoutSeconds $TimeoutSeconds -Profiler:$Profiler -Dictionary $Dictionary)
