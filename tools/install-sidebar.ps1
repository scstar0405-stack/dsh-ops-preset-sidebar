#Requires -Version 5.1
<#
.SYNOPSIS
    dsh-ops-preset/sidebar 的幂等安装 / 卸载脚本。

.DESCRIPTION
    只做一件事：把「本插件挂到 profile 的 loader 配置里」这个动作变成可重复执行、且重复执行不产生副作用。

    设计约束（与插件本身的红线一致）：
      1. 不碰宿主源码（apps\desktop-host、apps\desktop 一律不动）；
      2. 不改 profile 的 package.json 依赖表 —— 本插件用 file: URL 直挂，走 loader，不需要装包；
      3. 改动前必留时间戳备份（.bak.<stamp>），任何一步失败都能原样退回；
      4. 幂等：已在目标配置时输出 NOOP 并 exit 0，不写文件、不动 mtime。

.PARAMETER ProfileDir
    DSH profile 目录。默认 %USERPROFILE%\.dsh\profiles\desktop。

.PARAMETER PluginDir
    插件根目录。默认取本脚本所在目录的上一级（即 05word）。

.PARAMETER Remove
    卸载：把 ops-sidebar 的 insert 块从 cordis.patch.yml 里摘掉（同样幂等）。

.EXAMPLE
    powershell -ExecutionPolicy Bypass -File tools\install-sidebar.ps1
    powershell -ExecutionPolicy Bypass -File tools\install-sidebar.ps1 -Remove
#>
[CmdletBinding()]
param(
    [string]$ProfileDir = '',
    [string]$PluginDir = '',
    [switch]$Remove
)

# -File 调用时 param 默认值里的 $PSScriptRoot 尚未可靠可用，统一在体内兜底
if ([string]::IsNullOrWhiteSpace($ProfileDir)) { $ProfileDir = Join-Path $env:USERPROFILE '.dsh\profiles\desktop' }
if ([string]::IsNullOrWhiteSpace($PluginDir)) { $PluginDir = Split-Path -Parent $PSScriptRoot }

$ErrorActionPreference = 'Stop'
$EntryId = 'ops-sidebar'
$ExitOk = 0
$ExitChanged = 10
$ExitInvalid = 2

function Write-Step([string]$Text) { Write-Host "  $Text" }
function Write-Head([string]$Text) { Write-Host ""; Write-Host "== $Text" }

# ---------------------------------------------------------------- 1. 源与目标
Write-Head '1/4 检查插件源与 profile'

if (-not (Test-Path -LiteralPath $PluginDir)) { Write-Host "FAIL 插件目录不存在：$PluginDir"; exit $ExitInvalid }
$indexPath = Join-Path $PluginDir 'index.js'
$clientPath = Join-Path $PluginDir 'lib\client.js'
$pkgPath = Join-Path $PluginDir 'package.json'
foreach ($p in @($indexPath, $clientPath, $pkgPath)) {
    if (-not (Test-Path -LiteralPath $p)) { Write-Host "FAIL 缺少必需文件：$p"; exit $ExitInvalid }
}
$pkg = [IO.File]::ReadAllText($pkgPath, [Text.Encoding]::UTF8) | ConvertFrom-Json
Write-Step "插件：$($pkg.name)  $($pkg.version)"
Write-Step "目录：$PluginDir"

if (-not (Test-Path -LiteralPath $ProfileDir)) { Write-Host "FAIL profile 不存在：$ProfileDir"; exit $ExitInvalid }
$ymlPath = Join-Path $ProfileDir 'cordis.patch.yml'
if (-not (Test-Path -LiteralPath $ymlPath)) { Write-Host "FAIL 缺少 cordis.patch.yml：$ymlPath"; exit $ExitInvalid }
Write-Step "profile：$ProfileDir"

# 用正斜杠的 file: URL —— 与当前已验证通过的挂载形式保持一致
$mountUrl = 'file:///' + ($indexPath -replace '\\', '/')
$mountBlock = @(
    '- insert:'
    "    - id: $EntryId"
    "      name: '$mountUrl'"
)

# ---------------------------------------------------------------- 2. 读取现状
Write-Head '2/4 读取现状'

$raw = [IO.File]::ReadAllText($ymlPath, [Text.Encoding]::UTF8)
$hasCrlf = $raw.Contains("`r`n")
$nl = if ($hasCrlf) { "`r`n" } else { "`n" }
$lines = [Collections.ArrayList]::new()
foreach ($line in ($raw -split "`r?`n")) { [void]$lines.Add($line) }

$idPattern = '^\s*-\s*id:\s*' + [regex]::Escape($EntryId) + '\s*$'
$entryIndexes = @()
for ($i = 0; $i -lt $lines.Count; $i += 1) {
    if ($lines[$i] -match $idPattern) { $entryIndexes += $i }
}
$mounted = $entryIndexes.Count -gt 0
Write-Step ("当前挂载：{0}" -f $(if ($mounted) { "已存在（行 $($entryIndexes -join ', ')）" } else { '未挂载' }))

# 找 insert: 行号（用于判断是不是本插件的 insert 块）
$insertBefore = -1
if ($mounted) {
    for ($i = $entryIndexes[0] - 1; $i -ge 0; $i -= 1) {
        if ($lines[$i] -match '^\s*-\s*insert:\s*$') { $insertBefore = $i; break }
        if ($lines[$i] -match '^\s*-\s*id:') { break }
    }
    Write-Step ("所属 insert 块行：{0}" -f $(if ($insertBefore -ge 0) { $insertBefore } else { '未识别（可能为平铺写法）' }))
}

# ---------------------------------------------------------------- 3. 卸载分支
if ($Remove) {
    Write-Head '3/4 卸载'
    if (-not $mounted) {
        Write-Step '已经是未挂载状态，无需改动（NOOP）'
        exit $ExitOk
    }
    $backup = "$ymlPath.bak.$(Get-Date -Format 'yyyyMMdd-HHmmss')"
    Copy-Item -LiteralPath $ymlPath -Destination $backup -Force
    Write-Step "备份：$backup"

    $start = $entryIndexes[0]
    $end = $start
    # 连带摘掉插入块（- insert: 及其下 2 行），否则会留下空的 insert: 段
    if ($insertBefore -ge 0 -and ($start - $insertBefore) -le 2) {
        $start = $insertBefore
        $end = $entryIndexes[0] + 1
        while ($end -lt $lines.Count -and $lines[$end] -match '^\s{4,}-\s+id:') { $end += 1 }
        $end -= 1
    }
    for ($i = $end; $i -ge $start; $i -= 1) { $lines.RemoveAt($i) }

    $out = (@($lines) -join $nl)
    [IO.File]::WriteAllText($ymlPath, $out, (New-Object Text.UTF8Encoding($false)))
    Write-Step "已移除 $EntryId 挂载块"
    Write-Step '下一步：重启 DSH 使 loader 生效'
    exit $ExitChanged
}

# ---------------------------------------------------------------- 4. 安装分支
Write-Head '3/4 安装'

if ($mounted -and $null -ne $insertBefore) {
    $currentName = ''
    for ($i = $entryIndexes[0]; $i -lt [Math]::Min($entryIndexes[0] + 3, $lines.Count); $i += 1) {
        if ($lines[$i] -match "^\s*name:\s*'?(?<n>[^']+)'?\s*$") { $currentName = $Matches['n']; break }
    }
    if ($currentName -eq $mountUrl) {
        Write-Step "已是目标配置，无需改动（NOOP）"
        Write-Step "  $EntryId → $mountUrl"
        exit $ExitOk
    }
    Write-Step "已挂载但路径不同：$currentName"
    Write-Step "  → 修正为：$mountUrl"
    for ($i = $entryIndexes[0]; $i -lt [Math]::Min($entryIndexes[0] + 3, $lines.Count); $i += 1) {
        if ($lines[$i] -match "^\s*name:") { $lines[$i] = "      name: '$mountUrl'"; break }
    }
}
elseif ($mounted) {
    Write-Step '已存在 ops-sidebar 条目，但无法识别其块结构 —— 不做自动改写'
    Write-Step '请人工确认 cordis.patch.yml 后重试'
    exit $ExitInvalid
}
else {
    # 追加在文件末尾：不改动任何既有条目，冲突面最小
    while ($lines.Count -gt 0 -and [string]::IsNullOrWhiteSpace($lines[$lines.Count - 1])) {
        $lines.RemoveAt($lines.Count - 1)
    }
    [void]$lines.Add('')
    foreach ($item in $mountBlock) { [void]$lines.Add($item) }
    Write-Step "追加挂载块：$EntryId → $mountUrl"
}

$backup = "$ymlPath.bak.$(Get-Date -Format 'yyyyMMdd-HHmmss')"
Copy-Item -LiteralPath $ymlPath -Destination $backup -Force
Write-Step "备份：$backup"

$out = (@($lines) -join $nl)
if (-not $out.EndsWith($nl)) { $out += $nl }
[IO.File]::WriteAllText($ymlPath, $out, (New-Object Text.UTF8Encoding($false)))

# ---------------------------------------------------------------- 5. 结果
Write-Head '4/4 结果'
$after = [IO.File]::ReadAllText($ymlPath, [Text.Encoding]::UTF8)
$okCount = ([regex]::Matches($after, $idPattern, 'Multiline')).Count
Write-Step "写入后 $EntryId 条目数：$okCount（应为 1，避免多源双挂）"
Write-Step '下一步：'
Write-Step '  1) 重启 DSH（宿主半改动才生效）'
Write-Step '  2) 浏览器整页重载（客户端 bundle 才生效，F5 不够）'
Write-Step '  3) 自检：powershell -File tools\ops-sidebar-verify.ps1 -WithOpsVerify'
exit $ExitChanged
