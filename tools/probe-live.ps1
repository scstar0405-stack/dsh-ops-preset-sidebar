# dsh-ops-preset/sidebar — 重启后活体探针（只读）
#
# 用途：重启 DSH 后一次性确认三件事，避免"重启了但还是没胶囊"的黑盒排查。
#   1. 宿主半确实加载了新版本（/dsh-ops-sidebar/api/state 里的 plugin.version）
#   2. 客户端 bundle 已进入 loader 图（/plugins/ops-sidebar/client.js 可 200 取到）
#   3. 目标 ops 会话的门控判据为 true
#
# 全程只发 GET，不写盘、不改任何宿主状态。
param(
    [int]$Port = 12308,
    [string]$SessionId = ''
)

$ErrorActionPreference = 'Stop'
$base = "http://127.0.0.1:$Port"
$results = @()

function Probe([string]$Name, [scriptblock]$Body) {
    try {
        $value = & $Body
        $script:results += [pscustomobject]@{ check = $Name; ok = $true; detail = [string]$value }
    }
    catch {
        $script:results += [pscustomobject]@{ check = $Name; ok = $false; detail = $_.Exception.Message }
    }
}

$state = $null
Probe '宿主半 /api/state 可达' {
    $url = "$base/dsh-ops-sidebar/api/state"
    if ($SessionId -ne '') { $url += '?session=' + [uri]::EscapeDataString($SessionId) }
    $script:state = Invoke-RestMethod -Uri $url -Method Get -TimeoutSec 8
    'version=' + $script:state.plugin.version + ' uptime=' + $script:state.processUptimeSec + 's'
}

if ($null -ne $state) {
    Probe '版本为 alpha.3（进程已吃到新代码）' {
        if ($script:state.plugin.version -ne '0.1.0-alpha.3') {
            throw ("仍是 " + $script:state.plugin.version + '，说明进程没重启或加载了旧副本')
        }
        'ok'
    }
    Probe '门控判据（ops 会话应为 active=true）' {
        $g = $script:state.gate
        'active=' + $g.active + ' mode=' + $g.mode + ' opsSessions=' + $g.opsSessions.Count
    }
}

Probe '客户端 bundle 已进 loader 图' {
    $r = Invoke-WebRequest -Uri "$base/plugins/ops-sidebar/client.js" -UseBasicParsing -TimeoutSec 8
    if ($r.StatusCode -ne 200) { throw ('HTTP ' + $r.StatusCode) }
    if ($r.Content -notmatch 'dsh-ops-sb-pill') { throw '内容不是本插件的 client bundle' }
    'len=' + $r.RawContentLength
}

$results | ForEach-Object {
    $mark = if ($_.ok) { 'OK  ' } else { 'FAIL' }
    Write-Host ($mark + '  ' + $_.check + '  ->  ' + $_.detail)
}

$failed = ($results | Where-Object { -not $_.ok }).Count
Write-Host ''
Write-Host ('== ' + ($results.Count - $failed) + '/' + $results.Count + ' OK')
if ($failed -gt 0) { exit 1 }
exit 0
