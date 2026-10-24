#requires -Version 7.2
# Read-only. Prints the audit context of a directory or Markdown file as JSON: project root,
# file-list rule (same rules as the wenlab Gate), Markdown inventory, project type and the
# writing specifications that apply.
param(
    [Parameter(Mandatory)][string]$Path,
    [string]$WenlabRoot = 'D:\Documents\GitRepositories\wenlab'
)
$ErrorActionPreference = 'Stop'

$scope = [IO.Path]::GetFullPath($Path)
if (-not (Test-Path -LiteralPath $scope)) { throw "Path not found: $scope" }
$specs = Join-Path $WenlabRoot 'docs'
if (-not (Test-Path -LiteralPath (Join-Path $specs '通用写作规范.md'))) { throw "wenlab writing specifications not found under $specs; pass -WenlabRoot." }

$isFile = Test-Path -LiteralPath $scope -PathType Leaf
$scopeDirectory = if ($isFile) { Split-Path $scope } else { $scope }
$top = & git -C $scopeDirectory rev-parse --show-toplevel 2>$null
$inGit = ($LASTEXITCODE -eq 0) -and [bool]$top
$root = if ($inGit) { [IO.Path]::GetFullPath(($top | Select-Object -First 1).Trim()) } else { $scopeDirectory }
$isRepositoryRoot = $inGit -and -not $isFile -and ($scope.TrimEnd('\', '/') -eq $root.TrimEnd('\', '/'))
# Directories named archive (any case) below the scope hold archived documents and are not audited.
$skipped = @('.git', 'node_modules', 'archive')
# Gate never audits its own report output; the skill writes reports below this directory.
$reportRoot = [IO.Path]::GetFullPath((Join-Path $WenlabRoot '.tmp/docs-audit')).TrimEnd('\', '/') + [IO.Path]::DirectorySeparatorChar
function Test-Report([string]$FullName) { return $FullName.StartsWith($reportRoot, [StringComparison]::OrdinalIgnoreCase) }

function Test-Skipped([string]$FullName, [string]$Base) {
    $parts = $FullName.Substring($Base.Length).Split([char[]]@('\', '/'), [StringSplitOptions]::RemoveEmptyEntries)
    return [bool]($parts | Where-Object { $_ -in $skipped })
}

if ($isFile) {
    $rule = 'file'
    $files = @($scope)
} elseif ($isRepositoryRoot) {
    $rule = 'git'
    $listed = & git -C $root -c core.quotepath=false ls-files --cached --others --exclude-standard
    $files = @($listed | Where-Object { $_ -match '\.(md|markdown)$' -and 'archive' -notin @($_.Split('/') | Select-Object -SkipLast 1) } | ForEach-Object { [IO.Path]::GetFullPath((Join-Path $root $_)) } | Where-Object { -not (Test-Report $_) })
} else {
    $rule = 'recursive'
    $found = Get-ChildItem -LiteralPath $scope -Recurse -File -Force -Include *.md, *.markdown -ErrorAction SilentlyContinue
    $files = @($found | Where-Object { -not (Test-Skipped $_.FullName $scope) -and -not (Test-Report $_.FullName) } | ForEach-Object FullName)
}

# Engineering markers within the project root and two directory levels below it.
$markerNames = @('package.json', 'pyproject.toml', 'setup.py', 'requirements.txt', 'go.mod', 'Cargo.toml', 'pom.xml',
    'build.gradle', 'build.gradle.kts', 'CMakeLists.txt', 'Makefile', 'composer.json', 'Gemfile', 'project.godot', 'ProjectVersion.txt')
$markerPatterns = @('*.sln', '*.csproj', '*.uproject')
$candidates = Get-ChildItem -LiteralPath $root -Recurse -Depth 2 -File -Force -ErrorAction SilentlyContinue
function Test-Marker([IO.FileInfo]$File) {
    if ($File.Name -in $markerNames) { return $true }
    foreach ($pattern in $markerPatterns) { if ($File.Name -like $pattern) { return $true } }
    return $false
}
$evidence = @($candidates | Where-Object { -not (Test-Skipped $_.FullName $root) -and (Test-Marker $_) } |
    Select-Object -First 10 | ForEach-Object { [IO.Path]::GetRelativePath($root, $_.FullName).Replace('\', '/') })
$engineering = $evidence.Count -gt 0

$applied = @(Join-Path $specs '通用写作规范.md')
if ($engineering) { $applied += Join-Path $specs '当前状态文档写作规范.md' }

[ordered]@{
    Scope            = $scope
    ProjectRoot      = $root
    InGit            = $inGit
    FileListRule     = $rule
    ProjectType      = $(if ($engineering) { 'engineering' } else { 'general' })
    ProjectEvidence  = $evidence
    Specifications   = $applied
    QualityLayers    = Join-Path $specs 'agent写作备忘.md'
    SemanticChecklist = Join-Path $specs '中文技术写作语义审校清单.md'
    MarkdownCount    = $files.Count
    MarkdownFiles    = @($files | Sort-Object -Unique | ForEach-Object { [IO.Path]::GetRelativePath($root, $_).Replace('\', '/') })
} | ConvertTo-Json -Depth 4
