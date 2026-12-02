[CmdletBinding()]
param([switch] $Repair, [switch] $Interactive, [string] $BinDirectory)

$ErrorActionPreference = 'Stop'

# CAS 2.4, cas-sc.cls / cas-dc.cls, cas-common.sty and the standard natbib
# workflow. Both this tool and Quillmere's compiler use the same file ownership map.
$manifest = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'cas-packages.json') -Raw -Encoding UTF8 | ConvertFrom-Json

function Find-MissingPackages {
    $files = @('latex.ltx') + @($manifest | ForEach-Object { $_.files; if ($_.whenPresent) { $_.whenPresent } })
    $found = @{}
    $paths = & $lookup '--progname=xelatex' @files
    foreach ($located in $paths) {
        if ([IO.File]::Exists($located)) { $found[[IO.Path]::GetFileName($located)] = $true }
    }
    if (!$found.ContainsKey('latex.ltx')) { throw "当前 kpsewhich 找不到 LaTeX 内核 latex.ltx。请先在此发行版检查基础安装和文件索引：$bin" }
    foreach ($entry in $manifest) {
        if ($entry.whenPresent -and !$found.ContainsKey($entry.whenPresent)) { continue }
        $missing = @($entry.files | Where-Object { !$found.ContainsKey($_) })
        if ($missing.Count) {
            $package = if ($isMiktex -and $entry.miktex) { $entry.miktex } else { $entry.texlive }
            if ($package -notmatch '^[a-z0-9][a-z0-9-]*$') { throw '宏包归属清单损坏，请重新解压检查工具。' }
            Write-Host ("缺少 {0}  →  {1}" -f ($missing -join ', '), $package)
            $package
        }
    }
}

function Test-CasDocument([string] $class) {
    $source = @"
\documentclass[a4paper,fleqn]{$class}
\usepackage[numbers]{natbib}
\begin{document}
\shorttitle{Dependency check}\shortauthors{Quillmere}
\title[mode=title]{Quillmere dependency check}
\author[1]{Test Author}
\affiliation[1]{organization={Test Laboratory}}
\begin{abstract}CAS runtime check.\end{abstract}
\maketitle
\begin{tabular}{ll}\toprule\makecell{First\\Second}&Result\\\bottomrule\end{tabular}
\cite{sample}
\bibliographystyle{cas-model2-names}
\bibliography{probe}
\end{document}
"@
    [IO.File]::WriteAllText((Join-Path $work "$class.tex"), $source, [Text.Encoding]::ASCII)
    $texArgs = @('-no-shell-escape', '-halt-on-error', '-interaction=nonstopmode', '-file-line-error')
    $bibArgs = @()
    if ($isMiktex) { $texArgs += '--disable-installer'; $bibArgs += '--disable-installer' }
    foreach ($pass in 1..3) {
        & $engine @texArgs "$class.tex" | Out-Null
        if ($LASTEXITCODE -ne 0) {
            $log = Join-Path $work "$class.log"
            if (Test-Path -LiteralPath $log) {
                Get-Content -LiteralPath $log | Select-String -Pattern 'not found|Error:|^!' | Select-Object -First 5 | Out-Host
            }
            throw "$class 的 XeLaTeX 编译未通过。日志保存在 $work"
        }
        if ($pass -eq 1) {
            & $bibtex @bibArgs $class | Out-Null
            if ($LASTEXITCODE -ne 0) { throw "$class 的 BibTeX 编译未通过。日志保存在 $work" }
        }
    }
    if (!(Test-Path -LiteralPath "$class.pdf") -or
        !(Select-String -Quiet -LiteralPath "$class.bbl" -SimpleMatch '\bibitem') -or
        (Select-String -Quiet -LiteralPath "$class.log" -Pattern 'undefined citations|undefined references|Citation .* undefined')) {
        throw "$class 的 PDF 或文献引用未通过检查。日志保存在 $work"
    }
    Write-Host "$class 通过 XeLaTeX、BibTeX 和 PDF 检查。"
}

$savedPath = $env:PATH
$work = $null
$pushed = $false
$result = 1
try {
    if ($BinDirectory) { $engine = Join-Path (Resolve-Path -LiteralPath $BinDirectory).Path 'xelatex.exe' }
    else { $engine = (Get-Command xelatex.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source }
    $bin = Split-Path -Parent $engine
    $lookup = Join-Path $bin 'kpsewhich.exe'
    $bibtex = Join-Path $bin 'bibtex.exe'
    foreach ($program in @($engine, $lookup, $bibtex)) {
        if (![IO.File]::Exists($program)) { throw "工具缺失：$program。请检查该 TeX 发行版的安装和 PATH。" }
    }
    $env:PATH = "$bin;$savedPath"
    $work = [IO.Directory]::CreateDirectory((Join-Path ([IO.Path]::GetTempPath()) ('quillmere-cas-' + [Guid]::NewGuid().ToString('N')))).FullName
    Push-Location -LiteralPath $work
    $pushed = $true
    $version = @(& $engine --version)
    $isMiktex = $version[0] -match 'MiKTeX'
    if ($LASTEXITCODE -ne 0 -or (!$isMiktex -and $version[0] -notmatch 'TeX Live')) { throw "无法识别 $engine 的发行版。" }
    Write-Host "$($version[0])`n$engine`n正在核对 Elsevier CAS 单栏、双栏和参考文献依赖。"
    $missing = @(Find-MissingPackages)
    if ($missing.Count) {
        $manager = if ($isMiktex) { Join-Path $bin 'miktex.exe' } else { Join-Path $bin 'tlmgr.bat' }
        $installArgs = if ($isMiktex) { @('packages', 'install') } else { @('install', '--reinstall') }
        Write-Host "建议运行：& '$manager' $($installArgs -join ' ') $($missing -join ' ')"
        $install = $Repair
        if ($Interactive -and !$Repair) { $install = (Read-Host '现在用此发行版的包管理器安装上述包吗？[y/N]') -eq 'y' }
        if (!$install) { throw '尚有缺失依赖。安装后再次运行检查，即可验证实际排版。' }
        if (![IO.File]::Exists($manager)) { throw "找不到与 XeLaTeX 配套的包管理器 $manager" }
        & $manager @installArgs @missing | Out-Host
        if ($LASTEXITCODE -ne 0) { throw '安装未完成。请查看上方包管理器的镜像、发行年份或目录权限提示，再运行检查。' }
        $remaining = @(Find-MissingPackages)
        if ($remaining.Count) { throw "安装后仍未找到部分文件。请在上述发行版中验证或重装这些包：$($remaining -join ', ')" }
    }
    [IO.File]::WriteAllText((Join-Path $work 'probe.bib'), '@book{sample,author={A. Author},title={Runtime check},publisher={Press},year={2026}}', [Text.Encoding]::ASCII)
    Test-CasDocument 'cas-sc'
    Test-CasDocument 'cas-dc'
    $result = 0
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
} finally {
    if ($pushed) { Pop-Location }
    $env:PATH = $savedPath
    # On failure retain the generated TeX log if a document was compiled.
    if ($work -and ($result -eq 0 -or !(Test-Path -LiteralPath (Join-Path $work 'probe.bib')))) {
        # Only our fixed-name probe documents and their outputs live in this unique directory.
        $temp = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')
        $resolved = (Resolve-Path -LiteralPath $work).Path
        if ((Split-Path -Parent $resolved) -eq $temp -and (Split-Path -Leaf $resolved) -match '^quillmere-cas-[a-f0-9]{32}$') {
            Remove-Item -LiteralPath $resolved -Recurse -Force
        }
    }
}
exit $result
