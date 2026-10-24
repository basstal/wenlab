# Private functions loaded by DocsAudit.psm1.
function ConvertTo-AuditCodeSpan {
    param([AllowEmptyString()][string]$Text)
    $length=1
    foreach($match in [regex]::Matches($Text,'`+')){$length=[Math]::Max($length,$match.Length+1)}
    $delimiter='`'*$length
    return $delimiter+' '+$Text.Replace("`r",'').Replace("`n",' ')+' '+$delimiter
}

function New-AuditReviewArtifacts {
    param($Summary,[string]$Run,[string]$Scope,[int]$TimeoutSeconds)
    $original = if (Test-Path -LiteralPath $Scope -PathType Leaf) { Split-Path $Scope } else { $Scope }
    $preview = Join-Path $Run 'repair-preview'
    [void][IO.Directory]::CreateDirectory($preview)
    $files = @()
    $plan = @()
    $expected=@{}
    foreach($result in $Summary.Results){if($result.Tool -eq 'prettier' -and $result.Contains('ConfigurationRecords')){foreach($item in $result.ConfigurationRecords){$expected[$item.File]=$item.Configuration.Fingerprint}}}
    $formatter = Get-NpmAuditTool prettier '3.9.9'
    foreach ($file in $Summary.Files) {
        $source = Join-Path $Summary.Root $file
        $relative = [IO.Path]::GetRelativePath($original,$source)
        if ($relative -eq '..' -or $relative.StartsWith('../') -or $relative.StartsWith('..\') -or [IO.Path]::IsPathRooted($relative)) { throw "Preview path outside scope: $file" }
        $target = Join-Path $preview $relative
        [void][IO.Directory]::CreateDirectory((Split-Path $target))
        $sourceHash = (Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash
        $plan+=@{File=$file;Source=$source;Target=$target;RelativePath=$relative;SourceSha256=$sourceHash;ExpectedFingerprint=$expected[$file]}
    }
    $requestPath=Join-Path $Run 'prettier-preview-request.json'
    @{PreviewRoot=$preview;Config=(Join-Path $script:ConfigRoot '.prettierrc.json');IgnorePath=(Join-Path $script:ConfigRoot '.prettierignore');Files=$plan} | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $requestPath -Encoding utf8
    $batchTimeout=$TimeoutSeconds*$plan.Count
    $formatted=Invoke-ProfiledAuditProcess $formatter.Executable @((Join-Path $PSScriptRoot 'Format-Previews.mjs'),$requestPath) $batchTimeout $Summary.Root -Tool 'prettier' -Phase 'preview-batch' -Files $Summary.Files
    $formatted.Stderr | Set-Content -LiteralPath (Join-Path $Run 'prettier-preview.log') -Encoding utf8
    if($formatted.TimedOut -or $formatted.ExitCode -ne 0){throw "Preview batch failed (exit $($formatted.ExitCode), timeout $($formatted.TimedOut)); see prettier-preview.log."}
    $formatted.Stdout | Set-Content -LiteralPath (Join-Path $Run 'prettier-preview.json') -Encoding utf8
    $records=@($formatted.Stdout | ConvertFrom-Json)
    if($records.Count -ne $plan.Count){throw 'Preview batch returned an incomplete file inventory.'}
    for($index=0;$index -lt $plan.Count;$index++){
        $entry=$plan[$index];$record=$records[$index]
        if($record.File -cne $entry.File -or $record.PreviewStatus -notin @('FORMATTED','UNCHANGED_FORMAT_ERROR','UNSTABLE_FORMAT','CONFIGURATION_MISMATCH')){throw 'Invalid preview batch result.'}
        if ((Get-FileHash -LiteralPath $entry.Source -Algorithm SHA256).Hash -ne $entry.SourceSha256) { throw "Source changed during preview: $($entry.File)" }
        $previewHash=(Get-FileHash -LiteralPath $entry.Target -Algorithm SHA256).Hash
        $files += @{File=$entry.File;RelativePath=$entry.RelativePath;SourceSha256=$entry.SourceSha256;PreviewSha256=$previewHash;PreviewStatus=$record.PreviewStatus;Changed=($entry.SourceSha256 -ne $previewHash);Configuration=$record.Configuration;SecondPassPerformed=$record.SecondPassPerformed;Stability=$record.Stability;Error=$record.Error}
        if($null -ne $script:ProfileCalls){$script:ProfileCalls.Add([pscustomobject]@{Tool='prettier';Phase='preview';File=$entry.File;Files=@($entry.File);Executable='Prettier API';DurationMs=$record.DurationMs;ExitCode=$(if($record.PreviewStatus -eq 'FORMATTED'){0}else{2});TimedOut=$false;Error=$record.Error})}
    }
    $config=Get-Content -LiteralPath (Join-Path $script:ConfigRoot 'beyond-compare.json') -Raw | ConvertFrom-Json
    $nameFilters=if(Test-Path -LiteralPath $Scope -PathType Leaf){[IO.Path]::GetFileName($Scope)}else{'*.md'}
    $manifest=[ordered]@{Version=1;Gate=$Summary.Gate;OriginalDirectory=$original;NameFilters=$nameFilters;SessionName="wenlab-audit-$($Summary.Gate)-$([guid]::NewGuid().ToString('N').Substring(0,12))";BeyondCompareExecutable=$config.executable;Files=$files}
    $manifest | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath (Join-Path $Run 'comparison.json') -Encoding utf8
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'Open-Comparison.ps1') -Destination (Join-Path $Run 'Open-Comparison.ps1')
    return @{Status='READY';Report='diagnosis.md';Preview='repair-preview';Manifest='comparison.json';Launcher='Open-Comparison.ps1';Files=$files;UnstableFiles=@($files | Where-Object PreviewStatus -eq 'UNSTABLE_FORMAT');RejectedFiles=@($files | Where-Object PreviewStatus -ne 'FORMATTED')}
}

function Add-AuditConfigurationSection {
    param($Summary,[Collections.Generic.List[string]]$Lines)
    $Lines.Add('');$Lines.Add('## 配置与警告');$Lines.Add('')
    $Lines.Add('### 警告');$Lines.Add('')
    if($Summary.Contains('Warnings') -and $Summary.Warnings.Count){foreach($warning in $Summary.Warnings){$Lines.Add("- $warning")}}else{$Lines.Add('无。')}
    $Lines.Add('');$Lines.Add('### 应用的配置');$Lines.Add('')
    if($Summary.Root){
        $Lines.Add("- 项目根目录：``$($Summary.Root)``")
        $Lines.Add("- 项目级配置目录：``$([IO.Path]::Combine($Summary.Root,'.wenlab'))``")
    }
    if($Summary.Contains('ScanMode') -and $Summary.ScanMode){
        $Lines.Add($(if($Summary.ScanMode -eq 'git'){'- 文件清单：范围是 Git 仓库根目录，按 Git 规则收集已跟踪及未被忽略的 Markdown，跳过名为 archive 的目录（不区分大小写）。'}else{'- 文件清单：递归收集范围内的所有 Markdown（包括被 Git 忽略的文件），跳过 `.git`、`node_modules`、名为 archive 的目录（不区分大小写）和报告输出目录。'}))
    }
    if($Summary.Contains('Dictionary') -and $Summary.Dictionary -and $Summary.Dictionary.Contains('Base')){
        $Lines.Add('- CSpell 词典：')
        $Lines.Add("  - wenlab 词典（兜底）：``$($Summary.Dictionary.Base)``")
        if($Summary.Dictionary.Contains('ProjectIsBase') -and $Summary.Dictionary.ProjectIsBase){$Lines.Add('  - 项目词典：与 wenlab 词典相同（审计 wenlab 自身）')}
        elseif($Summary.Dictionary.Project){$Lines.Add("  - 项目词典：``$($Summary.Dictionary.Project)``$(if(-not $Summary.Dictionary.ProjectFound){'（不存在，未使用）'})")}
        if($Summary.Dictionary.Extra){$Lines.Add("  - 附加词典（-Dictionary）：``$($Summary.Dictionary.Extra)``")}
    }
    if($Summary.Contains('ProjectConfig') -and $Summary.ProjectConfig){
        if($Summary.ProjectConfig.Found){
            $Lines.Add("- 项目审计配置：``$($Summary.ProjectConfig.Path)``")
            $disabled=if($Summary.ProjectConfig.RumdlDisable.Count){($Summary.ProjectConfig.RumdlDisable -join '、')}else{'无'}
            $Lines.Add("  - rumdl 额外关闭的规则：$disabled")
            if($Summary.ProjectConfig.LycheeExclude.Count){
                $Lines.Add('  - lychee 排除的链接（正则）：')
                foreach($pattern in $Summary.ProjectConfig.LycheeExclude){$Lines.Add("    - ``$pattern``")}
            } else { $Lines.Add('  - lychee 排除的链接：无') }
            $valeDisabled=if($Summary.ProjectConfig.Contains('ValeDisable') -and $Summary.ProjectConfig.ValeDisable.Count){($Summary.ProjectConfig.ValeDisable -join '、')}else{'无'}
            $Lines.Add("  - Vale 关闭的规则：$valeDisabled")
            $Lines.Add("  - 文件名检查：$(if($Summary.ProjectConfig.Contains('FileNames') -and $Summary.ProjectConfig.FileNames){'已启用'}else{'未启用'})")
        } else { $Lines.Add("- 项目审计配置：未提供（``$($Summary.ProjectConfig.Path)`` 不存在），使用默认规则。") }
    }
    if($Summary.Contains('Review') -and $Summary.Review.Contains('UnstableFiles')){
        $Lines.Add('- Prettier：检查与预览统一启用 EditorConfig，并对比配置指纹。逐文件有效选项、配置与本地插件的 SHA256 指纹见 [prettier-check.json](prettier-check.json)、[prettier-preview.json](prettier-preview.json) 和 [comparison.json](comparison.json)。')
    }
    $Lines.Add("- 各工具的基础配置：``$([IO.Path]::GetFullPath($script:ConfigRoot))``")
}

function Write-AuditDiagnosis {
    param($Summary,[string]$Run)
    $lines=[Collections.Generic.List[string]]::new()
    $gateTitle=if($Summary.Contains('GateName') -and $Summary.GateName){"$($Summary.GateName)（$($Summary.Gate)）"}else{"$($Summary.Gate) "}
    $lines.Add("# ${gateTitle}Markdown 诊断与修复建议")
    $lines.Add('')
    $lines.Add("检查时间（UTC）：$($Summary.TimestampUtc)。范围：``$($Summary.Scope)``，共 $($Summary.Files.Count) 篇。结果：**$($Summary.Status)**，退出码 $($Summary.ExitCode)。")
    $lines.Add('')
    $lines.Add('| 检查 | 版本 | 状态 | 详细证据 |')
    $lines.Add('| --- | --- | --- | --- |')
    foreach($result in $Summary.Results) {
        $version=if($result.Contains('Version')){$result.Version}else{'—'}
        $log=if($result.Contains('Log')){"[$($result.Tool).log]($($result.Log))"}else{'见 summary.json'}
        $lines.Add("| $($result.Tool) | $version | $($result.Status) | $log |")
    }
    foreach($result in $Summary.Results){
        if($result.Message){$lines.Add('');$lines.Add("执行说明（$($result.Tool)）：$($result.Message)")}
    }
    if($Summary.Contains('Review') -and $Summary.Review.Contains('UnstableFiles')){
        $lines.Add('');$lines.Add('## 格式不稳定文件清单（y 与 z 不同）');$lines.Add('')
        $lines.Add('y = F(原文)，z = F(y)。以下文件不提供自动修复，repair-preview 中保留原文副本；GUI 中没有差异不代表已通过。y、z 仅用于诊断，不能当作安全修复应用。')
        if($Summary.Review.UnstableFiles.Count){
            $lines.Add('');$lines.Add('| 文件 | 状态 | 候选 y | 再次格式化 z |');$lines.Add('| --- | --- | --- | --- |')
            foreach($file in $Summary.Review.UnstableFiles){$lines.Add("| $($file.File) | UNSTABLE_FORMAT | [查看 y]($($file.Stability.Y)) | [查看 z]($($file.Stability.Z)) |")}
        }else{$lines.Add('');$lines.Add('无。')}
        $otherRejected=@($Summary.Review.RejectedFiles | Where-Object PreviewStatus -ne 'UNSTABLE_FORMAT')
        if($otherRejected.Count){
            $lines.Add('');$lines.Add('### 其他被隔离的预览');$lines.Add('')
            foreach($file in $otherRejected){$lines.Add("- ``$($file.File)`` **$($file.PreviewStatus)**：$($file.Error)")}
        }
    }
    if($Summary.Contains('Profile') -and $Summary.Profile.Enabled){
        $lines.Add('');$lines.Add('## 耗时统计');$lines.Add('')
        $lines.Add(('审计及审阅包总耗时：{0:F3} 秒；其中审阅包生成：{1:F3} 秒。' -f ($Summary.Profile.DurationMs/1000),($Summary.Profile.ReviewArtifactsMs/1000)))
        $checksMs=0.0
        foreach($result in $Summary.Results){if($result.Contains('DurationMs')){$checksMs+=$result.DurationMs}}
        $otherMs=$Summary.Profile.DurationMs-$checksMs-$Summary.Profile.ReviewArtifactsMs
        $lines.Add('');$lines.Add(('耗时核对：检测合计 {0:F3} 秒 + 审阅包生成 {1:F3} 秒 + 其他编排耗时 {2:F3} 秒 = 总计 {3:F3} 秒。其他编排包括范围扫描、检查前后哈希核对、控制台输出及汇总准备。' -f ($checksMs/1000),($Summary.Profile.ReviewArtifactsMs/1000),($otherMs/1000),($Summary.Profile.DurationMs/1000)))
        $lines.Add('');$lines.Add('以下为墙钟耗时。工具总耗时包含版本探测、逐文件检查与编排开销；审阅包耗时包含预览调用，不能重复相加。总耗时不含最终报告序列化和落盘。')
        $lines.Add('');$lines.Add('| 检查 | 总耗时（秒） |');$lines.Add('| --- | ---: |')
        foreach($result in $Summary.Results){if($result.Contains('DurationMs')){$lines.Add(('| {0} | {1:F3} |' -f $result.Tool,($result.DurationMs/1000)))}}
        $lines.Add('');$lines.Add('| 工具 | 内部调用 | 次数 | 合计（秒） | 平均（毫秒） | 最小（毫秒） | 最大（毫秒） |')
        $lines.Add('| --- | --- | ---: | ---: | ---: | ---: | ---: |')
        foreach($stat in $Summary.Profile.Statistics){$lines.Add(('| {0} | {1} | {2} | {3:F3} | {4:F3} | {5:F3} | {6:F3} |' -f $stat.Tool,$stat.Phase,$stat.Count,($stat.TotalMs/1000),$stat.AverageMs,$stat.MinMs,$stat.MaxMs))}
        $lines.Add('');$lines.Add('内部调用：`git-root` 为定位项目根目录，`git-scan`（范围是仓库根目录时）或 `file-scan`（其他范围）为收集文件清单，`node-version` / `version` 为版本探测，`check` 为逐文件或清单检测（各次文件清单见 profile.json 的 Files），`check-api` 为 Prettier 检查进程内逐文件耗时，`preview-batch` 为整个预览进程，`preview` 为其内部逐文件 API 与读写耗时。check-api 包含在 Prettier 的 check 中，preview 包含在 preview-batch 中，不能重复相加。失败、超时及启动异常的调用同样计时；批次退出码不代表每篇文档的结果。')
        $lines.Add('');$lines.Add('完整逐次调用耗时、文件、退出码和异常见 [profile.json](profile.json)，汇总同时保存于 [summary.json](summary.json)。')
    }
    $lines.Add('');$lines.Add('## 定位与修复建议');$lines.Add('')
    $names=@{filenames='文件名';autocorrect='AutoCorrect';rumdl='rumdl';cspell='CSpell';prettier='Prettier';vale='Vale';'lychee-local'='lychee-local';'lychee-online'='lychee-online'}
    foreach($result in $Summary.Results){
        $name=if($names.ContainsKey($result.Tool)){$names[$result.Tool]}else{$result.Tool}
        $lines.Add('');$lines.Add("### $name");$lines.Add('')
        $findings=@(if($result.Contains('Findings')){$result.Findings})
        $logPath=if($result.Contains('Log')){Join-Path $Run $result.Log}else{$null}
        if(-not $findings.Count -and $result.Status -ne 'PASS' -and $logPath -and (Test-Path -LiteralPath $logPath)){
            if($result.Tool -eq 'autocorrect'){$findings=@(Get-AutoCorrectFindings (Get-Content -LiteralPath $logPath -Raw))}
            if($result.Tool -eq 'cspell'){$findings=@(Get-CSpellFindings (Get-Content -LiteralPath $logPath -Raw))}
        }
        if($result.Status -eq 'PASS' -and -not $findings.Count){$lines.Add('通过，未发现问题。');continue}
        $hasDetails=$false
        switch($result.Tool){
            'filenames' {
                if($findings.Count){$lines.Add('文件名只能使用字母、数字、中文和连词线，单词之间用连词线分隔，不含空格、点和下划线。重命名后同步更新指向它的链接。');$lines.Add('')}
                foreach($finding in $findings){$lines.Add("- $(ConvertTo-AuditCodeSpan $finding.File)：$(@($finding.Problems) -join '；')")}
                $hasDetails=$findings.Count -gt 0
            }
            'autocorrect' {
                if($findings.Count){$lines.Add('核对以下混排空格或标点建议；确认符合原文含义后应用，再重跑 Gate。Prettier 预览不包含这些修改。');$lines.Add('')}
                foreach($finding in $findings){
                    $location=ConvertTo-AuditCodeSpan "$($finding.File):$($finding.Line):$($finding.Column)"
                    $old=ConvertTo-AuditCodeSpan $finding.Old;$new=ConvertTo-AuditCodeSpan $finding.New
                    $lines.Add("- $location 原文：$old；建议：$new")
                }
                $hasDetails=$findings.Count -gt 0
            }
            'cspell' {
                if($findings.Count){$lines.Add('逐项核对未知词：拼写错误修改原文，确为专有名词才加入词典，不批量接受未知词。');$lines.Add('')}
                foreach($finding in $findings){$lines.Add("- $(ConvertTo-AuditCodeSpan "$($finding.File):$($finding.Line):$($finding.Column)") 未识别词：$(ConvertTo-AuditCodeSpan $finding.Word)")}
                $hasDetails=$findings.Count -gt 0
            }
            'rumdl' {
                if($findings.Count){$lines.Add('按具体规则核对标题层级、列表、空行、链接或围栏结构；涉及文档含义的调整需人工确认。');$lines.Add('')}
                foreach($finding in $findings){$lines.Add("- $(ConvertTo-AuditCodeSpan "$($finding.file):$($finding.line):$($finding.column)") **$($finding.rule)**：$($finding.message)")}
                $hasDetails=$findings.Count -gt 0
            }
            'prettier' {
                foreach($finding in $findings){$lines.Add("- $(ConvertTo-AuditCodeSpan $finding.File) **$($finding.Status)**：$(if($finding.Status -eq 'FAIL'){'格式与当前配置不一致，请审阅稳定修复预览。被隔离文件应先处理上方异常清单，不能应用 y、z 诊断副本。'}else{$finding.Message})")}
                $hasDetails=$findings.Count -gt 0
            }
            'vale' {
                foreach($finding in $findings){$lines.Add("- $(ConvertTo-AuditCodeSpan "$($finding.file):$($finding.line):$($finding.column)") **$($finding.rule)**：$($finding.message)")}
                $hasDetails=$findings.Count -gt 0
                if($result.Contains('FileErrors')){
                    foreach($fileError in $result.FileErrors){$lines.Add("- $(ConvertTo-AuditCodeSpan $fileError.File) **执行错误**：$($fileError.Message)；先修复该文件的解析或执行问题，再重跑 Vale。");$hasDetails=$true}
                }
            }
            {$_ -in @('lychee-local','lychee-online')} {
                foreach($finding in $findings){
                    $status=ConvertTo-AuditCodeSpan ($finding.Status | ConvertTo-Json -Compress -Depth 8)
                    $advice=if($finding.Category -eq 'REVIEW'){'人工复核权限、限流、证书、网络或超时原因，不能将结果视为通过。'}elseif($finding.Url -match '^https?://'){'核对目标是否删除或迁移，修正 URL 后重跑链接检查。'}else{'核对目标文件、相对路径及锚点，修正链接后重跑离线检查。'}
                    $lines.Add("- $(ConvertTo-AuditCodeSpan $finding.Source) → $(ConvertTo-AuditCodeSpan $finding.Url) **$($finding.Category)**，状态：$status；建议：$advice")
                }
                $hasDetails=$findings.Count -gt 0
            }
        }
        if($result.Message){$lines.Add('');$lines.Add("执行说明：$($result.Message)")}
        if(-not $hasDetails){$lines.Add("状态为 $($result.Status)，未获得可解析的问题位置。请先核对原始日志与执行说明，不能视为通过。")}
        if($result.Contains('Log')){$lines.Add('');$lines.Add("原始证据：[$($result.Log)]($($result.Log))。")}
    }
    if(-not $Summary.Contains('Review') -or $Summary.Review.Status -ne 'READY') {
        $lines.Add('');$lines.Add('预览未生成，请先解决依赖或预览生成故障，再执行 Gate。')
    }
    $archiveListed=$Summary.Contains('ArchiveLinks') -and @($Summary.ArchiveLinks).Count
    # "None" is only stated when the scan actually ran; an audit that failed earlier omits the section.
    $archiveScanned=$Summary.Contains('ArchiveLinksScanned') -and $Summary.ArchiveLinksScanned
    if($archiveListed -or $archiveScanned){
        $lines.Add('');$lines.Add('## 对归档文档的链接引用');$lines.Add('')
        if($archiveListed){
            $lines.Add('以下链接指向名为 archive 的目录（不区分大小写）下的归档文档。仅供核对，不影响检查结果。');$lines.Add('')
            foreach($link in $Summary.ArchiveLinks){$lines.Add("- $(ConvertTo-AuditCodeSpan "$($link.File):$($link.Line):$($link.Column)") → $(ConvertTo-AuditCodeSpan $link.Target)")}
        }else{$lines.Add('本次文档中没有指向归档文档的链接。')}
    }
    Add-AuditConfigurationSection -Summary $Summary -Lines $lines
    if($Summary.Contains('Review') -and $Summary.Review.Status -eq 'READY') {
        $launcherPath=[IO.Path]::GetFullPath((Join-Path $Run $Summary.Review.Launcher)).Replace("'", "''")
        $lines.Add('');$lines.Add('## 打开 GUI 全量规则比对');$lines.Add('')
        $lines.Add('```powershell')
        $lines.Add("pwsh -NoProfile -File '$launcherPath'")
        $lines.Add('```')
    }
    $toolRoot=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
    $gatePath=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot "$($Summary.Gate).ps1")).Replace("'", "''")
    # Relative scopes resolve against this repository, never against an external document root.
    $scopePath=if([IO.Path]::IsPathRooted($Summary.Scope)){[IO.Path]::GetFullPath($Summary.Scope)}else{[IO.Path]::GetFullPath((Join-Path $toolRoot $Summary.Scope))}
    $scopePath=$scopePath.Replace("'", "''")
    $reportPath=[IO.Path]::GetFullPath((Join-Path $Run '../..')).Replace("'", "''")
    $lines.Add('');$lines.Add("## 重新运行 $($Summary.Gate) 审计");$lines.Add('')
    $lines.Add('```powershell')
    $rerunOptions=''
    if($Summary.Contains('Invocation')){
        if($Summary.Invocation.TimeoutSeconds -ne 180){$rerunOptions+=" -TimeoutSeconds $($Summary.Invocation.TimeoutSeconds)"}
        if($Summary.Invocation.Profiler){$rerunOptions+=' -Profiler'}
        if($Summary.Contains('Dictionary') -and $Summary.Dictionary -and $Summary.Dictionary.Contains('Extra') -and $Summary.Dictionary.Extra){$rerunOptions+=" -Dictionary '$($Summary.Dictionary.Extra.Replace("'", "''"))'"}
    }
    $lines.Add("pwsh -NoProfile -File '$gatePath' -Path '$scopePath' -ReportDirectory '$reportPath'$rerunOptions")
    $lines.Add('```')
    $lines | Set-Content -LiteralPath (Join-Path $Run 'diagnosis.md') -Encoding utf8
}
