param([switch] $NoBrowser)

$ErrorActionPreference = 'Stop'
$appDir = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))

function Test-LocalListener([int] $PortNumber) {
    $client = [Net.Sockets.TcpClient]::new()
    try {
        $client.Connect([Net.IPAddress]::Loopback, $PortNumber)
        return $true
    } catch [Net.Sockets.SocketException] {
        if ($_.Exception.GetBaseException().SocketErrorCode -eq 'ConnectionRefused') { return $false }
        throw
    } finally {
        $client.Dispose()
    }
}

function Confirm-Editor([string] $BaseUrl) {
    # Older running versions have no instance ID. Check the owner API first, then
    # prove the server is reading this checkout using a one-time public file.
    Add-Type -AssemblyName System.Net.Http
    $handler = [Net.Http.HttpClientHandler]::new()
    $handler.UseProxy = $false
    $handler.AllowAutoRedirect = $false
    $http = [Net.Http.HttpClient]::new($handler)
    $http.Timeout = [TimeSpan]::FromSeconds(5)
    $http.MaxResponseContentBufferSize = 8MB
    $conflict = "无法在 $BaseUrl 确认此目录的 Quillmere 服务。请检查占用端口的程序，或设置其他 PORT 后重试。"
    try {
        try {
            $projects = $http.GetStringAsync($BaseUrl + 'api/projects').GetAwaiter().GetResult() | ConvertFrom-Json
        } catch { throw $conflict }
        if ($projects.defaultId -cne 'research-notes' -or $projects.projects -isnot [array]) { throw $conflict }

        $name = 'quillmere-launch-' + [Guid]::NewGuid().ToString('N') + '.txt'
        $challenge = [Guid]::NewGuid().ToString('N')
        $probe = Join-Path (Join-Path $appDir 'public') $name
        $file = [IO.File]::Open($probe, 'CreateNew', 'Write', 'None')
        try {
            try {
                $bytes = [Text.Encoding]::ASCII.GetBytes($challenge)
                $file.Write($bytes, 0, $bytes.Length)
            } finally { $file.Dispose() }
            try {
                $answer = $http.GetStringAsync($BaseUrl + $name).GetAwaiter().GetResult()
            } catch { throw $conflict }
            if ($answer -cne $challenge) { throw $conflict }
        } finally { [IO.File]::Delete($probe) }
    } finally { $http.Dispose() }
}

function Start-EditorService([int] $PortNumber) {
    $runtimeDir = Join-Path $appDir 'runtime'
    $bundled = [IO.File]::Exists((Join-Path $appDir 'portable.json')) -or [IO.Directory]::Exists($runtimeDir)
    $extractAgain = '请将下载的 Quillmere Windows ZIP 完整解压到可写文件夹，再双击 Quillmere.cmd。'
    if ($bundled) {
        $nodePath = Join-Path $runtimeDir 'node.exe'
        if (![IO.File]::Exists($nodePath)) { throw "缺少内置运行环境 runtime\node.exe。$extractAgain" }
        if (!$env:LATEX_STUDIO_DATA) {
            $profileData = $env:LOCALAPPDATA
            if (!$profileData) { $profileData = [Environment]::GetFolderPath('LocalApplicationData') }
            $env:LATEX_STUDIO_DATA = Join-Path $profileData 'Quillmere\data'
        }
    } else {
        $node = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if (!$node) { throw '请安装 Node.js 22.13 或更高版本并添加到 PATH，然后重新双击 Quillmere。' }
        $nodePath = $node.Source
        $version = & $nodePath -p 'process.versions.node'
        if ($LASTEXITCODE -ne 0 -or [Version]($version -split '-')[0] -lt [Version]'22.13.0') {
            throw "当前 Node.js 版本为 $version。请升级至 22.13 或更高版本，然后重新双击 Quillmere。"
        }
    }

    $modules = Join-Path $appDir 'node_modules'
    if (![IO.Directory]::Exists($modules)) {
        if ($bundled) { throw "缺少内置依赖目录 node_modules。$extractAgain" }
        $npm = Get-Command npm.cmd -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if (!$npm) { throw '首次启动需要 npm。请安装包含 npm 的 Node.js，然后重新双击 Quillmere。' }
        $install = Start-Process -FilePath $npm.Source -ArgumentList 'ci --omit=optional --ignore-scripts --no-audit --no-fund' -WorkingDirectory $appDir -WindowStyle Hidden -Wait -PassThru
        if ($install.ExitCode -ne 0) {
            throw "依赖安装失败。请检查网络，在 $appDir 中运行 npm.cmd install --omit=optional 后重试。"
        }
    }
    $manifest = Get-Content -LiteralPath (Join-Path $appDir 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    foreach ($dependency in $manifest.dependencies.PSObject.Properties.Name) {
        if (![IO.File]::Exists((Join-Path $modules "$dependency/package.json"))) {
            if ($bundled) { throw "缺少内置依赖 $dependency。$extractAgain" }
            throw "缺少依赖 $dependency。请在 $appDir 中运行 npm.cmd install --omit=optional 后重试。"
        }
    }

    $env:PORT = [string]$PortNumber
    $server = Start-Process -FilePath $nodePath -ArgumentList 'server.mjs' -WorkingDirectory $appDir -WindowStyle Hidden -PassThru
    try {
        $timer = [Diagnostics.Stopwatch]::StartNew()
        do {
            if ($server.HasExited) {
                if ($bundled) { throw "内置服务已退出（退出码 $($server.ExitCode)）。请确认数据目录 $env:LATEX_STUDIO_DATA 可写。$extractAgain" }
                throw "服务已退出（退出码 $($server.ExitCode)）。请在 $appDir 中运行 npm.cmd start 查看启动错误。"
            }
            if (Test-LocalListener $PortNumber) { return }
            Start-Sleep -Milliseconds 150
        } while ($timer.Elapsed.TotalSeconds -lt 30)
        throw "服务启动超过 30 秒。请稍后重新双击 Quillmere。"
    } finally { $server.Dispose() }
}

try {
    $portNumber = 4317
    if ($env:PORT -and (!([int]::TryParse($env:PORT, [ref]$portNumber)) -or $portNumber -lt 1 -or $portNumber -gt 65535)) {
        throw 'PORT 必须是 1 到 65535 之间的整数。'
    }
    $url = "http://127.0.0.1:$portNumber/"
    $mutex = [Threading.Mutex]::new($false, "Local\Quillmere.start.$portNumber")
    $acquired = $false
    try {
        try { $acquired = $mutex.WaitOne([TimeSpan]::FromMinutes(5)) }
        catch [Threading.AbandonedMutexException] { $acquired = $true }
        if (!$acquired) { throw '另一项启动操作仍在进行中，请等待片刻后重新打开 Quillmere。' }
        if (!(Test-LocalListener $portNumber)) { Start-EditorService $portNumber }
        Confirm-Editor $url
    } finally {
        if ($acquired) { $mutex.ReleaseMutex() }
        $mutex.Dispose()
    }
    if ($NoBrowser) { Write-Output $url }
    else { Start-Process -FilePath $url }
} catch {
    $message = $_.Exception.Message
    if ($NoBrowser) { [Console]::Error.WriteLine($message) }
    else {
        Add-Type -AssemblyName System.Windows.Forms
        [void][Windows.Forms.MessageBox]::Show($message, 'Quillmere', 'OK', 'Error')
    }
    exit 1
}
