#Requires -Version 5.1
<#
.SYNOPSIS
    dsh-ops-preset/sidebar 静态自检（Spike S1，宿主半 + 客户端胶囊）。

.DESCRIPTION
    只读自检：不修改任何文件，不触碰生产 profile。
    覆盖：包身份与 exports 契约、版本规则、.ps1 BOM、宿主半只读契约、
    客户端 bundle 形态与斜杠包名兼容、ops 门控（双端同源判据）、
    样式前缀隔离、静默契约（无存储/无布局变量/无全局键盘/无焦点抢占）。

.PARAMETER Root
    插件根目录，默认脚本上一级。

.PARAMETER NodePath
    node 可执行文件；缺省自动探测（PATH -> DSH 运行时）。

.PARAMETER WithOpsVerify
    额外跑 dsh-ops-preset 仓库的 tools\ops-verify.ps1，确认 536/536 未被破坏。

.PARAMETER OpsPresetRoot
    dsh-ops-preset 仓库根（可选）。缺省依次用 $env:DSH_OPS_PRESET_ROOT、同级 ..\03word。
#>
[CmdletBinding()]
param(
    [string]$Root,
    [string]$NodePath,
    [string]$OpsPresetRoot,
    [switch]$WithOpsVerify
)

if (-not $Root) {
    $here = $PSScriptRoot
    if (-not $here) { $here = Split-Path -Parent $MyInvocation.MyCommand.Path }
    $Root = Split-Path -Parent $here
}

$ErrorActionPreference = 'Stop'
$script:pass = 0
$script:fail = 0
$script:failures = New-Object System.Collections.Generic.List[string]

function Check {
    param([string]$Name, [bool]$Condition, [string]$Detail)
    if ($Condition) {
        $script:pass++
        Write-Host ("PASS  " + $Name)
    }
    else {
        $script:fail++
        $script:failures.Add($Name + $(if ($Detail) { " -> " + $Detail } else { '' }))
        Write-Host ("FAIL  " + $Name + $(if ($Detail) { "  -> " + $Detail } else { '' })) -ForegroundColor Red
    }
}

function Read-Text([string]$Path) {
    [System.IO.File]::ReadAllText($Path, [System.Text.UTF8Encoding]::new($false))
}

function Get-CodeOnly([string]$Text) {
    # 去掉注释后再做「禁止出现某 API」类断言：注释里写禁令是文档，不是违规代码。
    $stripped = [regex]::Replace($Text, '/\*[\s\S]*?\*/', '')
    $stripped = [regex]::Replace($stripped, '(?m)^\s*//.*$', '')
    return $stripped
}

function Test-Utf8Bom([string]$Path) {
    $bytes = [System.IO.File]::ReadAllBytes($Path)
    if ($bytes.Length -lt 3) { return $false }
    return ($bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF)
}

# ---------- 0. 路径与 node ----------
Write-Host ''
Write-Host ('== 自检 dsh-ops-preset/sidebar : ' + $Root)
Check '插件根目录存在' (Test-Path -LiteralPath $Root -PathType Container) $Root

if (-not $NodePath) {
    $cmd = Get-Command node -ErrorAction SilentlyContinue
    if ($cmd) { $NodePath = $cmd.Source }
    else {
        # 不写死任何本机目录：按常见 DSH 布局探测 node；都没有就让检查项报 FAIL 并提示传 -NodePath
        $nodeCandidates = @()
        if ($env:USERPROFILE) { $nodeCandidates += (Join-Path $env:USERPROFILE '.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe') }
        if ($env:DSH_HOME) { $nodeCandidates += (Join-Path $env:DSH_HOME 'dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe') }
        if ($env:DSH_ROOT) { $nodeCandidates += (Join-Path $env:DSH_ROOT 'resources\runtime\primary-runtime\dependencies\node\bin\node.exe') }
        foreach ($candidate in $nodeCandidates) {
            if (Test-Path -LiteralPath $candidate) { $NodePath = $candidate; break }
        }
    }
}
$hasNode = [bool]($NodePath -and (Test-Path -LiteralPath $NodePath))
Check 'node 可执行文件可用（门控/语法用例需要）' $hasNode $NodePath

# ---------- 1. 包身份与 exports 契约 ----------
$pkgPath = Join-Path $Root 'package.json'
Check 'package.json 存在' (Test-Path -LiteralPath $pkgPath)
$pkg = $null
if (Test-Path -LiteralPath $pkgPath) { $pkg = (Read-Text $pkgPath) | ConvertFrom-Json }
# 版本号唯一来源：断言一律比对 $ver，不再硬编码某个 alpha.N
$ver = if ($null -ne $pkg -and $pkg.version) { [string]$pkg.version } else { '' }

if ($pkg) {
    Check 'package.json name = dsh-ops-preset/sidebar' ($pkg.name -eq 'dsh-ops-preset/sidebar') $pkg.name
    Check 'package.json 版本符合 0.1.0-alpha.<N> / 0.1.0-rc<N>' (
        ($pkg.version -match '^0\.1\.0-alpha\.[1-9][0-9]*$') -or ($pkg.version -match '^0\.1\.0-rc[1-9][0-9]*$')
    ) $pkg.version
    Check 'package.json type = module' ($pkg.type -eq 'module') $pkg.type
    Check 'package.json main = index.js' ($pkg.main -eq 'index.js') $pkg.main
    Check 'package.json exports["."] = ./index.js' ($pkg.exports -and $pkg.exports.'.' -eq './index.js')
    Check 'package.json exports["./client"] = ./lib/client.js' ($pkg.exports -and $pkg.exports.'./client' -eq './lib/client.js')
    Check 'package.json 声明 dsh.client.platform = web' (
        $null -ne $pkg.dsh -and $null -ne $pkg.dsh.client -and $pkg.dsh.client.platform -eq 'web'
    )
    Check 'dsh.client 不声明 inject（避免等待不存在的 graph row）' (
        $null -eq $pkg.dsh.client.inject -and $null -eq $pkg.dsh.client.external
    )
    Check 'package.json files 覆盖 lib/docs/tools' (
        ($pkg.files -contains 'lib') -and ($pkg.files -contains 'docs') -and ($pkg.files -contains 'tools')
    )
    Check 'package.json 声明 engines.dsh 区间' ($null -ne $pkg.engines -and [bool]$pkg.engines.dsh)
}

# ---------- 2. 文件清单 ----------
foreach ($rel in @('index.js', 'lib\gate.js', 'lib\telemetry.js', 'lib\client.js', 'cordis.patch.yml', 'README.md', 'CHANGELOG.md', 'docs\COEXISTENCE-AUDIT.md', 'tools\ops-sidebar-verify.ps1')) {
    Check ('文件存在：' + $rel) (Test-Path -LiteralPath (Join-Path $Root $rel))
}
Check '旧的 lib\panel.js 已移除（alpha.1 tapIndex 手法弃用）' (-not (Test-Path -LiteralPath (Join-Path $Root 'lib\panel.js')))

# ---------- 3. 版本一致性 ----------
$indexText = ''
$telemetryText = ''
$clientText = ''
if (Test-Path -LiteralPath (Join-Path $Root 'index.js')) { $indexText = Read-Text (Join-Path $Root 'index.js') }
if (Test-Path -LiteralPath (Join-Path $Root 'lib\telemetry.js')) { $telemetryText = Read-Text (Join-Path $Root 'lib\telemetry.js') }
if (Test-Path -LiteralPath (Join-Path $Root 'lib\client.js')) { $clientText = Read-Text (Join-Path $Root 'lib\client.js') }

if ($pkg) {
    $version = [string]$pkg.version
    Check 'index.js version 与 package.json 一致' ($indexText.Contains("export const version = '" + $version + "'"))
    Check 'lib/telemetry.js PLUGIN_VERSION 与 package.json 一致' ($telemetryText.Contains("PLUGIN_VERSION = '" + $version + "'"))
}

# ---------- 4. 宿主半：只读契约与路由隔离 ----------
$indexCode = Get-CodeOnly $indexText
Check '宿主半 URL 前缀专属 /dsh-ops-sidebar' ($indexText.Contains("const URL_PREFIX = '/dsh-ops-sidebar'"))
Check '宿主半只注册 3 个端点（state + report + 诊断 graph）' (
    ([regex]::Matches($indexCode, "path:\s*URL_PREFIX\s*\+")).Count -eq 3 -and
    $indexCode.Contains("'/api/state'") -and $indexCode.Contains("'/api/graph'") -and
    $indexCode.Contains("'/api/report'")
)
Check '探针走合法扩展点 tapIndex 且只注入自检脚本' (
    $indexCode.Contains('webServer.tapIndex(') -and
    $indexCode.Contains('__DSH_OPS_PROBE__') -and
    (-not ($indexCode -match 'innerHTML|document\.write'))
)
Check '探针可经 DSH_OPS_SIDEBAR_PROBE=0 关闭' ($indexCode.Contains("process.env.DSH_OPS_SIDEBAR_PROBE !== '0'"))
Check '探针上报只落内存（bootReport 无写盘 API）' (
    $indexCode.Contains('bootReport') -and (-not ($indexCode -match 'writeFile|appendFile|createWriteStream'))
)
Check '宿主半仅接受 GET' ($indexCode.Contains("req.method !== 'GET'"))
Check '宿主半回环校验（不出网卡）' ($indexCode.Contains('isLoopback(req)'))
Check '宿主半无 child_process / exec / spawn' (-not ($indexCode -match 'child_process|execSync|\bspawn\('))
Check '宿主半无写盘 API（只读红线）' (-not ($indexCode -match 'writeFile|appendFile|mkdir|rmSync|renameSync|createWriteStream'))
Check '宿主半无 eval / Function 构造' (-not ($indexCode -match '\beval\(|new Function\('))
Check '宿主半提供只读诊断接口 /api/graph' ($indexCode.Contains("/api/graph"))
Check '诊断只用只读 API（graph/clientPath/table）' (
    ($indexCode.Contains('registry.graph')) -and ($indexCode.Contains('registry.clientPath')) -and ($indexCode.Contains('registry.table'))
)

Check 'telemetry 只读：无 child_process / spawn' (-not ((Get-CodeOnly $telemetryText) -match 'child_process|\bspawn\(|execSync'))
Check 'telemetry 只读：无写盘 API' (-not ((Get-CodeOnly $telemetryText) -match 'writeFile|appendFile|mkdir|rmSync|renameSync'))
Check 'telemetry 用 statfsSync 做容量探测' ($telemetryText.Contains('statfsSync'))

$telemetryCode = Get-CodeOnly $telemetryText
Check 'telemetry CPU 采样有节流阈值（MIN_SAMPLE_INTERVAL_MS）' (
    $telemetryText.Contains('const MIN_SAMPLE_INTERVAL_MS = 750')
)
Check 'telemetry CPU 使用率取自 os.cpus() times 增量' (
    $telemetryText.Contains('function readCpuTimes') -and
    $telemetryText.Contains('times.idle') -and
    $telemetryText.Contains('function percentOf')
)
Check 'telemetry CPU 首次无基线时返回 null 并说明（不编 0）' (
    $telemetryText.Contains('CPU 使用率需要两次相邻采样')
)
Check 'telemetry CPU 缓存复用（高频请求不重复采样）' (
    $telemetryText.Contains('cpuCache') -and $telemetryText.Contains('cached: true')
)
Check 'telemetry 内存取 totalmem/freemem 且标注 Windows 口径' (
    $telemetryText.Contains('os.totalmem()') -and $telemetryText.Contains('os.freemem()') -and
    $telemetryText.Contains('standby cache')
)
Check 'telemetry 内存给出 usedBytes/usedPercent（客户端不再自算）' (
    $telemetryText.Contains('usedBytes:') -and $telemetryText.Contains('usedPercent:')
)
Check 'telemetry 磁盘逐挂载 statfs 且记录跳过项' (
    $telemetryText.Contains('MAX_MOUNTS') -and $telemetryText.Contains('skippedCount') -and
    $telemetryText.Contains('MOUNT_CANDIDATES')
)
Check 'telemetry 磁盘使用率按 df 口径（used/(used+avail)）' (
    $telemetryText.Contains('availBytes') -and $telemetryText.Contains('denominator')
)
Check 'telemetry 负载在 win32 标 N/A（不给假 0）' (
    $telemetryText.Contains('Windows 内核不提供 Unix load average') -and
    $telemetryText.Contains('platformSupports')
)
Check 'telemetry 三个板块各自 try/catch 兜底' (
    ([regex]::Matches($telemetryCode, '采样失败：')).Count -ge 3
)
Check 'telemetry 无定时器（不空转轮询）' (
    -not ($telemetryCode -match 'setInterval|setTimeout')
)
Check 'telemetry 无网络调用' (
    -not ($telemetryCode -match "\bfetch\(|node:http|node:https|\baxios\b")
)
Check 'telemetry 不读文件内容（只用 statfs 容量元数据）' (
    -not ($telemetryCode -match 'readFile|readdir|createReadStream|openSync')
)

Check 'gate 的 OPS_PRESET_ID = ops' ($(if (Test-Path -LiteralPath (Join-Path $Root 'lib\gate.js')) { (Read-Text (Join-Path $Root 'lib\gate.js')).Contains("OPS_PRESET_ID = 'ops'") } else { $false }))

# ---------- 5. 客户端 bundle 形态（斜杠包名兼容） ----------
Check 'client 通过 window.__ModuleLoader__.load 自注册' ($clientText.Contains('window.__ModuleLoader__.load({'))
Check 'client bundle id = dsh-ops-preset/sidebar' ($clientText.Contains("id: 'dsh-ops-preset/sidebar'"))
if ($pkg) {
    Check 'client CLIENT_VERSION 与 package.json 一致（信标可确认页面加载的是新包）' (
        $clientText.Contains("var CLIENT_VERSION = '" + [string]$pkg.version + "'")
    )
}
Check '宿主半记录信标里的 clientVersion' ($indexText.Contains('clientVersion:'))Check 'client 导出 apply 与 inject' ($clientText.Contains('exports.apply = apply') -and $clientText.Contains('exports.inject = inject'))
Check 'client 无 chunk 子资源（单文件，斜杠包名只走 combo query）' (-not ($clientText -match '__vitePreload|import\('))
Check 'client 只 require 静态表模块' (
    -not ($clientText -match "require\('(?!react|react-dom|react/jsx-runtime)[^']+'\)")
)
Check 'client 注入样式表幂等（data-plugin-css 去重）' ($clientText.Contains('data-plugin-css'))
Check 'client 样式前缀统一 dsh-ops-sb-' (
    ($clientText.Contains('.dsh-ops-sb-root')) -and
    (-not ($clientText -match '\.dsh-(?!ops-sb-)[a-z-]+\{'))
)
Check 'client 不覆写全局 CSS 变量（不碰 --dsh-sidebar-height）' (
    -not ((Get-CodeOnly $clientText) -match 'documentElement|dsh-sidebar-height|setProperty')
)
Check 'client 无 localStorage / sessionStorage / indexedDB 写入' (
    -not ((Get-CodeOnly $clientText) -match 'localStorage|sessionStorage|indexedDB|document\.cookie')
)
Check 'client 无全局 keydown 监听' (-not ((Get-CodeOnly $clientText) -match 'addEventListener\(.keydown'))
Check 'client 不抢焦点（无 .focus()）' (-not ((Get-CodeOnly $clientText) -match '\.focus\('))

# ---------- 6. ops 门控（双端同源判据） ----------
Check 'client 门控读 projectionValues.agentPreset' ($clientText.Contains('values.agentPreset'))
Check 'client 定义 OPS_PRESET_ID = ops' ($clientText.Contains("var OPS_PRESET_ID = 'ops'"))
Check 'client 非 ops 直接 return null（不渲染任何 DOM）' ($clientText.Contains('if (preset !== OPS_PRESET_ID) return null'))
Check 'client 挂载点为会话头 list 槽（非 single）' ($clientText.Contains("PILL_SLOT = 'conversation.session.header.utilities'"))
Check 'client 通过 useSessions hook 订阅会话快照（框架提升）' ($clientText.Contains('props.useSessions'))
Check 'client 槽注册形状对齐宿主（不注册 inject，靠 standardProps）' (
    (-not ($clientText.Contains('hooks: { sessions'))) -and $clientText.Contains('standardProps')
)
Check 'client 槽声明 registrant' ($clientText.Contains("registrant: 'dsh-ops-preset/sidebar'"))
Check 'client 只 GET 同源快照接口' ($clientText.Contains('STATE_URL = ' + "'/dsh-ops-sidebar/api/state'"))
Check 'client 请求带 credentials= same-origin' ($clientText.Contains("credentials: 'same-origin'"))
$clientCode = Get-CodeOnly $clientText
Check 'client 刷新间隔 POLL_MS = 3000' ($clientText.Contains('var POLL_MS = 3000'))
Check 'client 轮询只存在于展开生命周期（含 clearInterval 清理）' (
    ($clientCode -match 'setInterval\(') -and ($clientCode -match 'clearInterval\(') -and
    ($clientCode -match 'return function \(\) \{')
)
Check 'client 页面隐藏时跳过采样' ($clientCode.Contains('document.hidden'))
Check 'client 连续失败即停表（liveFeed.failures 达阈值即跳过）' (
    $clientCode.Contains('MAX_CONSECUTIVE_FAILURES') -and
    $clientCode.Contains('liveFeed.failures >= MAX_CONSECUTIVE_FAILURES')
)
Check 'client 单次请求带 4s 超时与 abort' (
    $clientCode.Contains('AbortController') -and $clientCode.Contains('.abort()')
)
Check 'client 刷新失败保留上次有效数据（stale 标记）' (
    $clientCode.Contains('stale: liveFeed.view.data !== null') -and $clientCode.Contains('数据陈旧')
)
Check 'client 面板底色不透明（不透明覆盖正文，无穿透）' (
    $clientText.Contains('background-color:#fff') -and
    $clientCode.Contains('function readSurface') -and
    $clientCode.Contains('backgroundColor: surface.background')
)
Check 'client 表面色只读 computedStyle（不写全局样式）' (
    $clientCode.Contains('getComputedStyle(document.body)') -and
    (-not ($clientCode -match 'documentElement|setProperty'))
)
Check 'client 面板跟随胶囊定位（getBoundingClientRect，只读）' (
    $clientCode.Contains('function readAnchor') -and
    $clientCode.Contains('getBoundingClientRect') -and
    $clientCode.Contains('props.anchorEl')
)
Check 'client 动作条吸底（面板再长也够得着按钮）' ($clientText.Contains('position:sticky'))
Check 'client 指标缺失统一显示 N/A' ($clientText.Contains("return 'N/A'"))
Check 'client 卸载后不再回写（seq 守卫 + 退订停表）' (
    $clientCode.Contains('if (liveFeed.seq !== mine) return') -and
    $clientCode.Contains('liveFeed.listeners.splice(at, 1)')
)

# ---------- 7. 挂载模板 ----------
$patchPath = Join-Path $Root 'cordis.patch.yml'
if (Test-Path -LiteralPath $patchPath) {
    $patchText = Read-Text $patchPath
    Check 'cordis.patch.yml 提供 ops-sidebar insert 行' ($patchText -match 'id:\s*ops-sidebar')
    Check 'cordis.patch.yml 用 file:/// 模板指向 index.js（不含本机绝对路径）' (
        ($patchText -match "name:\s*'file:///") -and
        ($patchText -match 'index\.js') -and
        (-not ($patchText -match '[A-Za-z]:/(Users|DSH)/|H:/DSH'))
    )
}

# ---------- 8. .ps1 编码（UTF-8 with BOM） ----------
foreach ($rel in @('tools\ops-sidebar-verify.ps1')) {
    $path = Join-Path $Root $rel
    if (Test-Path -LiteralPath $path) {
        Check ('UTF-8 BOM：' + $rel) (Test-Utf8Bom $path)
    }
}

# ---------- 9. 动态用例：门控三态 ----------
if ($hasNode -and (Test-Path -LiteralPath (Join-Path $Root 'lib\gate.js'))) {
    $gateUrl = ([System.Uri](Join-Path $Root 'lib\gate.js')).AbsoluteUri
    $probe = @'
import { evaluateGate, toRecords } from '__GATE__';
const records = toRecords([
  { id: 'a', header: { agentPreset: 'ops' } },
  { id: 'b', header: { agentPreset: 'standard' } },
  { id: 'c', header: {} },
  {},
]);
const out = {
  count: records.length,
  opsOnOps: evaluateGate(records, 'a'),
  opsOnStandard: evaluateGate(records, 'b'),
  opsOnUnknown: evaluateGate(records, 'zzz'),
  anyMode: evaluateGate(records, undefined),
  emptySession: evaluateGate([], 'a'),
};
console.log(JSON.stringify(out));
'@.Replace('__GATE__', $gateUrl)

    $probeFile = Join-Path ([System.IO.Path]::GetTempPath()) ('ops-sidebar-gate-' + [guid]::NewGuid().ToString('N') + '.mjs')
    try {
        [System.IO.File]::WriteAllText($probeFile, $probe, [System.Text.UTF8Encoding]::new($false))
        $raw = & $NodePath $probeFile 2>&1
        $json = $null
        try { $json = ($raw -join "`n") | ConvertFrom-Json } catch { $json = $null }
        Check '动态：toRecords 过滤无 id 项' ($null -ne $json -and $json.count -eq 3)
        Check '动态：ops 会话门控为 true' ($null -ne $json -and $json.opsOnOps.active -eq $true -and $json.opsOnOps.mode -eq 'session')
        Check '动态：standard 会话门控为 false' ($null -ne $json -and $json.opsOnStandard.active -eq $false -and $json.opsOnStandard.known -eq $true)
        Check '动态：未知会话 known=false 且静默' ($null -ne $json -and $json.opsOnUnknown.active -eq $false -and $json.opsOnUnknown.known -eq $false)
        Check '动态：无 sessionId 时退化为 any 模式' ($null -ne $json -and $json.anyMode.active -eq $true -and $json.anyMode.mode -eq 'any')
        Check '动态：空列表时门控关闭' ($null -ne $json -and $json.emptySession.active -eq $false)
    }
    finally {
        Remove-Item -LiteralPath $probeFile -Force -ErrorAction SilentlyContinue
    }
}

# ---------- 9.4 动态用例：真实只读遥测（CPU / 内存 / 磁盘 / 负载） ----------
if ($hasNode -and (Test-Path -LiteralPath (Join-Path $Root 'lib\telemetry.js'))) {
    $telUrl = ([System.Uri](Join-Path $Root 'lib\telemetry.js')).AbsoluteUri
    $probe = @'
import { collectState } from '__TEL__';
const sessions = { list: () => [
  { id: 'a', header: { agentPreset: 'ops' } },
  { id: 'b', header: { agentPreset: 'standard' } },
] };
const first = collectState({ sessions, sessionId: 'a' });
await new Promise((r) => setTimeout(r, 900));
const second = collectState({ sessions, sessionId: 'a' });
const pct = (v) => v === null || (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100);
console.log(JSON.stringify({
  stage: second.plugin.stage,
  readonly: second.plugin.readonly,
  isoOk: /^\d{4}-\d{2}-\d{2}T/.test(String(second.observedAt)),
  firstPercent: first.cpu.percent,
  secondPercentOk: pct(second.cpu.percent),
  coresOk: Array.isArray(second.cpu.cores) && second.cpu.cores.length <= 32,
  coreValueOk: second.cpu.cores.every(pct),
  modelOk: typeof second.cpu.model === 'string' && second.cpu.model.length > 0,
  memOk: pct(second.memory.usedPercent),
  memBytesOk: typeof second.memory.totalBytes === 'number' && second.memory.usedBytes <= second.memory.totalBytes,
  memNoteOk: typeof second.memory.note === 'string',
  disksOk: Array.isArray(second.disks.mounts),
  diskCount: second.disks.mounts.length,
  diskPctOk: second.disks.mounts.every((m) => pct(m.usedPercent)),
  diskBytesOk: second.disks.mounts.every((m) => typeof m.totalBytes === 'number' && m.totalBytes > 0),
  loadOk: typeof second.load.available === 'boolean',
  loadWindowsNa: process.platform !== 'win32' || (second.load.available === false && second.load.values === null && String(second.load.note).length > 0),
  gateOk: second.gate.active === true && second.gate.mode === 'session',
  standardGate: collectState({ sessions, sessionId: 'b' }).gate.active === false,
  emptyGate: collectState({ sessions: undefined, sessionId: 'a' }).gate.active === false,
  throttleMs: second.plugin.sampling.minIntervalMs,
}));
'@.Replace('__TEL__', $telUrl)

    $probeFile = Join-Path ([System.IO.Path]::GetTempPath()) ('ops-sidebar-tel-' + [guid]::NewGuid().ToString('N') + '.mjs')
    try {
        [System.IO.File]::WriteAllText($probeFile, $probe, [System.Text.UTF8Encoding]::new($false))
        $raw = & $NodePath $probeFile 2>&1
        $tel = $null
        try { $tel = ($raw -join "`n") | ConvertFrom-Json } catch { $tel = $null }
        if ($null -eq $tel) { Write-Host (($raw -join ' ') -replace '\s+', ' ') -ForegroundColor DarkYellow }
        Check '动态遥测：返回 stage = S2' ($null -ne $tel -and $tel.stage -eq 'S2')
        Check '动态遥测：readonly 标记为 true' ($null -ne $tel -and $tel.readonly -eq $true)
        Check '动态遥测：observedAt 为 ISO 时间' ($null -ne $tel -and $tel.isoOk -eq $true)
        Check '动态遥测：首次请求 CPU 无基线返回 null' ($null -ne $tel -and $null -eq $tel.firstPercent)
        Check '动态遥测：第二次 CPU 使用率 0–100' ($null -ne $tel -and $tel.secondPercentOk -eq $true)
        Check '动态遥测：每核百分比数组合法（≤32 核）' (
            $null -ne $tel -and $tel.coresOk -eq $true -and $tel.coreValueOk -eq $true
        )
        Check '动态遥测：CPU 型号非空' ($null -ne $tel -and $tel.modelOk -eq $true)
        Check '动态遥测：内存使用率 0–100' ($null -ne $tel -and $tel.memOk -eq $true)
        Check '动态遥测：内存 used ≤ total' ($null -ne $tel -and $tel.memBytesOk -eq $true)
        Check '动态遥测：磁盘挂载点数组非空' ($null -ne $tel -and $tel.disksOk -eq $true -and $tel.diskCount -ge 1) ('count=' + $(if ($null -ne $tel) { $tel.diskCount } else { 'n/a' }))
        Check '动态遥测：每个挂载点使用率 0–100' ($null -ne $tel -and $tel.diskPctOk -eq $true)
        Check '动态遥测：每个挂载点容量为正数' ($null -ne $tel -and $tel.diskBytesOk -eq $true)
        Check '动态遥测：Windows 负载标 N/A 且带说明' ($null -ne $tel -and $tel.loadWindowsNa -eq $true)
        Check '动态遥测：ops 会话门控仍为 true' ($null -ne $tel -and $tel.gateOk -eq $true)
        Check '动态遥测：standard 会话门控为 false' ($null -ne $tel -and $tel.standardGate -eq $true)
        Check '动态遥测：sessions 缺席时门控关闭（不抛错）' ($null -ne $tel -and $tel.emptyGate -eq $true)
        Check '动态遥测：采样节流阈值 750ms' ($null -ne $tel -and $tel.throttleMs -eq 750)
    }
    finally {
        Remove-Item -LiteralPath $probeFile -Force -ErrorAction SilentlyContinue
    }
}

# ---------- 9.5 客户端契约（真实槽形状 + ops 门控） ----------
if ($hasNode) {
    $contract = Join-Path $Root 'tools\check-client-contract.mjs'
    if (Test-Path -LiteralPath $contract) {
        $contractOut = & $NodePath $contract 2>&1
        $contractJson = ($contractOut -join "`n") | ConvertFrom-Json
        Check '客户端契约：bundle 自注册 + 槽形状 + ops 门控' ($LASTEXITCODE -eq 0 -and $contractJson.ok -eq $true) (($contractOut -join ' ') -replace '\s+', ' ')
    }
    else {
        Check '客户端契约脚本存在' $false $contract
    }
}

# ---------- 9.6 P1：环形缓冲 / 在场心跳 / sparkline / 热力条 / 面板内键盘 ----------
$telemetrySrc = [IO.File]::ReadAllText((Join-Path $Root 'lib\telemetry.js'), [Text.Encoding]::UTF8)
$indexSrc = [IO.File]::ReadAllText((Join-Path $Root 'index.js'), [Text.Encoding]::UTF8)
$clientSrc = [IO.File]::ReadAllText((Join-Path $Root 'lib\client.js'), [Text.Encoding]::UTF8)
$installSrc = [IO.File]::ReadAllText((Join-Path $Root 'tools\install-sidebar.ps1'), [Text.Encoding]::UTF8)
$installCode = (([regex]::Replace($installSrc, '(?s)<#.*?#>', '') -split "`n") | Where-Object { $_ -notmatch '^\s*#' }) -join "`n"

Check 'P1 环形缓冲：SERIES_LIMIT 固定为 450（15m 满覆盖）' ($telemetrySrc.Contains('const SERIES_LIMIT = 450'))
Check 'P1 环形缓冲：超出上限丢最旧（shift）' ($telemetrySrc.Contains('while (series.length > SERIES_LIMIT) series.shift()'))
Check 'P1 环形缓冲：缓存复用的请求不入队' ($telemetrySrc.Contains('if (cpu.cached !== true) pushSeries('))
Check 'P1 环形缓冲：快照随 collectState 返回（带窗口参数 + compare 基线）' (
    $telemetrySrc.Contains('series: seriesSnapshot({ window: windowKey, maxPoints, nowMs, compare })')
)
Check 'P1 环形缓冲：纯内存（无 writeFile / appendFile）' (
    -not ($telemetrySrc -match '(writeFileSync|writeFile|appendFileSync|appendFile|createWriteStream)\s*\(')
)
Check 'P1 环形缓冲：缺失点用 null 而非补 0' ($telemetrySrc.Contains('values.push(hit ? hit.percent : null)'))

Check 'P1 在场表：TTL 45s' ($indexSrc.Contains('const PRESENCE_TTL_MS = 45000'))
Check 'P1 在场表：纯内存 Map + 过期清理' (
    $indexSrc.Contains('const presence = new Map()') -and $indexSrc.Contains('function prunePresence(')
)
Check 'P1 在场表：/api/report 受理 presence 上报' ($indexSrc.Contains("body.source === 'presence'"))
Check 'P1 在场表：/api/state 附带 presence' ($indexSrc.Contains('snapshot.presence = describePresence()'))
Check 'P1 在场表：只回 id 与计数（不回标题）' (
    $indexSrc.Contains('return { ttlMs: PRESENCE_TTL_MS, total: presence.size, opsCount, presets, sessions }')
)

Check 'P1 sparkline：60×26 视窗（迷你变体 60×16）' (
    $clientSrc.Contains('function Sparkline') -and
    $clientSrc.Contains("viewBox: compact ? '0 0 60 16' : '0 0 60 26'")
)
Check 'P1 sparkline：点数不足给空态文案' ($clientSrc.Contains('趋势采样中（需 ≥2 点）'))
Check 'P1 sparkline：null 断线不补 0' ($clientSrc.Contains('if (current.length > 0) segments.push(current.slice())'))
Check 'P1 sparkline：纵轴按数据窗口自适应' (
    $clientSrc.Contains('var pad = Math.max(1.5, (max - min) * 0.18)') -and
    $clientSrc.Contains('var y = H - ((value - lo) / (hi - lo)) * H')
)
Check 'P1 sparkline：窗口与点数写在图下（防误导）' (
    $clientSrc.Contains('点（纵轴自适应 ') -and $clientSrc.Contains("className: 'dsh-ops-sb-sparkmeta'")
)
Check 'P1 sparkline：曲线下带淡填充（面积 path）' (
    $clientSrc.Contains("jsx('path', { d: areaPath }") -and
    $clientSrc.Contains('.dsh-ops-sb-spark path{fill:rgba(46,160,67,.12);stroke:none}')
)
Check 'P1 sparkline：外层包 div（不直接塞进 dl）' ($clientSrc.Contains("className: 'dsh-ops-sb-sparkwrap'"))
Check 'P1 热力条：每核一格' (
    $clientSrc.Contains('function Cores') -and $clientSrc.Contains("className: 'dsh-ops-sb-core'")
)
Check 'P1 热力条：颜色浓度按使用率' ($clientSrc.Contains('0.18 + Math.max(0, Math.min(100, value)) / 100 * 0.82'))
Check 'P1 样式隔离：新增类名仍走 dsh-ops-sb- 前缀' (
    $clientSrc.Contains("'.dsh-ops-sb-spark{") -and $clientSrc.Contains("'.dsh-ops-sb-cores{") -and $clientSrc.Contains("'.dsh-ops-sb-core{")
)

Check 'P1 在场心跳：15s 一次' ($clientSrc.Contains('var PRESENCE_INTERVAL_MS = 15000'))
Check 'P1 在场心跳：仅 ops 起表（非 ops 直接 return）' (
    $clientSrc.Contains('if (preset !== OPS_PRESET_ID) return undefined')
)
Check 'P1 在场心跳：页面隐藏时跳过' ($clientSrc.Contains("document.hidden === true) return"))
Check 'P1 在场心跳：可见时补发一次' ($clientSrc.Contains("addEventListener('visibilitychange', onVisible)"))
Check 'P1 在场心跳：卸载即停表' ($clientSrc.Contains('clearInterval(timer)'))

Check 'P1 键盘：Esc 关闭绑在面板 onKeyDown 上' (
    $clientSrc.Contains("event.key === 'Escape'") -and $clientSrc.Contains('if (typeof props.onClose === ''function'') props.onClose()')
)
Check 'P1 键盘：无全局 keydown 监听' (-not ($clientSrc -match "window\.addEventListener\(\s*['""]keydown"))
Check 'P1 键盘：不抢焦点（无 .focus( 调用）' (-not ($clientSrc -match '\.focus\('))
Check 'P1 键盘：面板聚焦环走 focus-visible' ($clientSrc.Contains('.dsh-ops-sb-btn:focus-visible'))
Check 'P1 版本号：四处一致' (
    ([IO.File]::ReadAllText((Join-Path $Root 'package.json'), [Text.Encoding]::UTF8)).Contains('"version": "' + $ver + '"') -and
    $indexSrc.Contains("export const version = '$ver'") -and
    $telemetrySrc.Contains("export const PLUGIN_VERSION = '$ver'") -and
    $clientSrc.Contains("var CLIENT_VERSION = '$ver'")
)

if ($hasNode) {
    $seriesProbe = Join-Path $Root 'tools\probe-series.mjs'
    if (Test-Path -LiteralPath $seriesProbe) {
        $seriesOut = & $NodePath $seriesProbe 2>&1
        $seriesJson = $null
        try { $seriesJson = ($seriesOut -join "`n") | ConvertFrom-Json } catch { $seriesJson = $null }
        Check 'P1 动态：环形缓冲上限 450（limit/bufferCount 均为 450）' (
            $LASTEXITCODE -eq 0 -and $null -ne $seriesJson -and $seriesJson.limit -eq 450 -and $seriesJson.bufferCount -le 450
        ) (($seriesOut -join ' ') -replace '\s+', ' ')
        Check 'P1 动态：采样点单调增长' ($null -ne $seriesJson -and $seriesJson.monotonic -eq $true)
        Check 'P1 动态：at/cpu/mem 三条序列等长' ($null -ne $seriesJson -and $seriesJson.aligned -eq $true)
        Check 'P1 动态：各挂载点序列与 count 等长（不错位）' ($null -ne $seriesJson -and $seriesJson.diskAligned -eq $true)
        Check 'P1 动态：cpu 序列只含有限数或 null' ($null -ne $seriesJson -and $seriesJson.numericCpu -eq $true)
        Check 'P1 动态：至少一个挂载点进入序列' ($null -ne $seriesJson -and $seriesJson.mounts -ge 1)
        Check 'P1 动态：序列带"仅内存"说明' ($null -ne $seriesJson -and $seriesJson.hasNote -eq $true)
    }
    else {
        Check 'P1 动态：probe-series.mjs 存在' $false $seriesProbe
    }
}
# ---------- 9.7 P2：时间轴映射 / 宿主常驻采样 / 磁盘 sparkline / 阈值配色 / 错误边界 / 槽契约 ----------
Check 'P2 时间轴：按 at 比例求 x（不是按下标硬排）' (
    $clientSrc.Contains('function xOf(index)') -and
    $clientSrc.Contains('var ratio = (stamp - ats[0]) / span')
)
Check 'P2 时间轴：分母为 0 / 单点 / 长度不齐时回退下标' (
    $clientSrc.Contains('if (total <= 1) return 0') -and
    $clientSrc.Contains('return (index / (total - 1)) * 60') -and
    $clientSrc.Contains('if (span > 0 && ats.length === total)')
)
Check 'P2 时间轴：比例夹在 0..1（异常时间戳不外溢）' ($clientSrc.Contains('Math.max(0, Math.min(1, ratio)) * 60'))
Check 'P2 时间轴：调用点带上 series.at' (([regex]::Matches($clientSrc, 'at: data\.series \? data\.series\.at : \[\]')).Count -ge 2 -and $clientSrc.Contains('at: props.at'))

Check 'P2 采样器：2s 周期常量' ($indexSrc.Contains('const SAMPLER_MS = 2000'))
Check 'P2 采样器：仅 ops 在场时起表' (
    $indexSrc.Contains('function countOpsPresence()') -and
    $indexSrc.Contains('if (countOpsPresence() > 0) {')
)
Check 'P2 采样器：归零立即停表' (
    $indexSrc.Contains('if (countOpsPresence() === 0) {') -and
    $indexSrc.Contains("prunePresence(Date.now())") -and
    $indexSrc.Contains('stopSampler()')
)
Check 'P2 采样器：防重复定时器（null 才新建）' ($indexSrc.Contains('if (samplerTimer === null) {'))
Check 'P2 采样器：unref，不挡住进程退出' ($indexSrc.Contains('typeof samplerTimer.unref === ' + "'" + 'function' + "'"))
Check 'P2 采样器：卸载时清表' (
    $indexSrc -match 'return \(\) => \{\s*stopSampler\(\)'
)
Check 'P2 采样器：只推内存序列、不写盘' (
    -not ($indexSrc -match '(writeFileSync|writeFile|appendFileSync|appendFile|createWriteStream)\s*\(')
)

Check 'P2 磁盘 sparkline：复用 series.disks 的 values' (
    $clientSrc.Contains('function diskSeries(mount)') -and
    $clientSrc.Contains('series: diskSeries(mounts[index]),')
)
Check 'P2 磁盘 sparkline：26px 迷你折线（viewBox 60×16）' (
    $clientSrc.Contains("viewBox: compact ? '0 0 60 16' : '0 0 60 26'") -and
    $clientSrc.Contains("variant === 'inline'")
)
Check 'P2 磁盘 sparkline：一行内 name + 曲线 + 数值' (
    $clientSrc.Contains("className: 'dsh-ops-sb-mountname'") -and
    $clientSrc.Contains("className: 'dsh-ops-sb-mountval'")
)

Check 'P2 阈值配色：≥90 红 / ≥75 黄 / 其余绿' (
    $clientSrc.Contains("var level = lastFinite >= 90 ? 'crit' : lastFinite >= 75 ? 'warn' : 'ok'")
)
Check 'P2 阈值配色：颜色挂在 svg 的 data-level 上' ($clientSrc.Contains("'data-level': level"))
Check 'P2 阈值配色：warn / crit 各自的样式规则' (
    $clientSrc.Contains('.dsh-ops-sb-spark[data-level="warn"] polyline{stroke:#d29922}') -and
    $clientSrc.Contains('.dsh-ops-sb-spark[data-level="crit"] polyline{stroke:#d1242f}')
)
Check 'P2 阈值配色：无有效值时走空态（不染色）' ($clientSrc.Contains("children: compact ? '—' : '趋势采样中（需 ≥2 点）'"))

Check 'P2 错误边界：class 组件继承 react.Component' ($clientSrc.Contains('class OpsBoundary extends react.Component'))
Check 'P2 错误边界：getDerivedStateFromError' ($clientSrc.Contains('static getDerivedStateFromError()'))
Check 'P2 错误边界：失败后返回 null（只牺牲自己）' ($clientSrc.Contains('if (this.state.failed === true) return null'))
Check 'P2 错误边界：包住槽注册的渲染结果' (
    $clientSrc.Contains('OpsBoundary,') -and $clientSrc.Contains("'boundary',")
)
Check 'P2 错误边界：异常写进信标 hint' ($clientSrc.Contains("TRACE.hint = 'boundary: '"))

$contractPath = Join-Path $Root 'tools\check-client-contract.mjs'
$contractSrc = if (Test-Path -LiteralPath $contractPath) { [IO.File]::ReadAllText($contractPath, [Text.Encoding]::UTF8) } else { '' }
Check 'P2 槽契约：断言 standardProps 透传' (
    $contractSrc.Contains('槽 props 契约（D2）') -and
    $contractSrc.Contains('sessionId 透传到胶囊') -and
    $contractSrc.Contains('useSessions 透传到胶囊')
)
Check 'P2 槽契约：桩里提供 react.Component 基类' ($contractSrc.Contains('class Component {'))
Check 'P2 槽契约：解包支持 class 组件' ($contractSrc.Contains('/^class[\s{]/'))

Check 'P2 版本号：四处一致' (
    ([IO.File]::ReadAllText((Join-Path $Root 'package.json'), [Text.Encoding]::UTF8)).Contains('"version": "' + $ver + '"') -and
    $indexSrc.Contains("export const version = '$ver'") -and
    $telemetrySrc.Contains("export const PLUGIN_VERSION = '$ver'") -and
    $clientSrc.Contains("var CLIENT_VERSION = '$ver'")
)
# ---------- 9.8 P3：多时间窗口（1m/5m/15m）+ 抽稀 + 峰值/突变高亮 ----------
Check 'P3 窗口：1m/5m/15m 预设齐备' (
    $telemetrySrc.Contains("'1m': 60 * 1000") -and
    $telemetrySrc.Contains("'5m': 5 * 60 * 1000") -and
    $telemetrySrc.Contains("'15m': 15 * 60 * 1000")
)
Check 'P3 窗口：按真实时间戳切（不是切数组尾巴）' (
    $telemetrySrc.Contains('const cut = windowMs > 0 ? nowMs - windowMs : 0') -and
    $telemetrySrc.Contains('all.filter(function (point) {') -and
    $telemetrySrc.Contains('return point.at >= cut')
)
Check 'P3 窗口：时间基准可注入（探针能控时钟）' ($telemetrySrc.Contains('Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now()'))
Check 'P3 窗口：非法参数退化为 all（兼容老调用）' (
    $telemetrySrc.Contains("const windowKey = windowMs > 0 ? requested : 'all'")
)
Check 'P3 窗口：回包带 spanMs / coverage.full' (
    $telemetrySrc.Contains('spanMs,') -and
    $telemetrySrc.Contains('full: requestedMs === null ? true : spanMs >= requestedMs * 0.9')
)
Check 'P3 抽稀：默认最多 60 点（与 60 单位视窗对齐）' ($telemetrySrc.Contains('const DEFAULT_MAX_POINTS = 60'))
Check 'P3 抽稀：每桶保留 CPU 最高点（尖峰不被抽没）' (
    $telemetrySrc.Contains('if (typeof candidate === ' + "'" + 'number' + "'" + ' && (typeof current !== ' + "'" + 'number' + "'" + ' || candidate > current)) {')
)
Check 'P3 抽稀：标记 downsampled' ($telemetrySrc.Contains('downsampled,'))

Check 'P3 接口：/api/state 受理 window 参数' (
    $indexSrc.Contains("function readWindowParam(req)") -and
    $indexSrc.Contains("readQueryParam(req, 'window', 8)") -and
    $indexSrc.Contains('window: readWindowParam(req),')
)
Check 'P3 接口：参数读取收敛到一个 helper（无重复解析）' (
    ([regex]::Matches($indexSrc, 'new URLSearchParams')).Count -eq 1
)

Check 'P3 客户端：三档时间窗常量' (
    $clientSrc.Contains('var WINDOW_OPTIONS = [') -and
    $clientSrc.Contains("key: '1m'") -and $clientSrc.Contains("key: '5m'") -and $clientSrc.Contains("key: '15m'")
)
Check 'P3 客户端：窗口是组件态（useState），不写 localStorage' (
    $clientSrc.Contains('var windowState = react.useState(DEFAULT_WINDOW)') -and
    -not ($clientSrc -match 'localStorage\s*\.\s*(setItem|removeItem|clear)')
)
Check 'P3 客户端：请求带 window 参数' ($clientSrc.Contains("'?window=' + encodeURIComponent(liveFeed.windowKey)"))
Check 'P3 客户端：切窗口即重取（依赖含 windowKey / compare）' ($clientSrc.Contains('[windowKey, sessionId, on, compare]'))
Check 'P3 客户端：切换按钮是 type=button（不触发 form 提交）' ($clientSrc.Contains("type: 'button',") -and $clientSrc.Contains("className: 'dsh-ops-sb-winbtn'"))
Check 'P3 客户端：覆盖不足如实标注' (
    $clientSrc.Contains('缓冲上限 ') -and $clientSrc.Contains('未满，样本不足')
)

Check 'P3 突变检测：非有限值跳过' (
    $clientSrc.Contains('function detectMarkers(values, ats)') -and
    $clientSrc.Contains("if (typeof value !== 'number' || !Number.isFinite(value)) continue")
)
Check 'P3 突变检测：时间戳缺失/回退/过密不参与' (
    $clientSrc.Contains('if (before.at === null || after.at === null) continue') -and
    $clientSrc.Contains('if (gap < JUMP_MIN_GAP_MS || gap > JUMP_MAX_GAP_MS) continue')
)
Check 'P3 突变检测：阈值 = max(2.5 点, 振幅×35%)' (
    $clientSrc.Contains('var threshold = Math.max(JUMP_MIN_PERCENT, (max - min) * JUMP_RANGE_RATIO)')
)
Check 'P3 突变检测：最多标 3 处（克制）' ($clientSrc.Contains('var top = jumps.slice(0, 3)'))
Check 'P3 峰值：取窗口内最大有效值' ($clientSrc.Contains('if (current.value > max) {'))
Check 'P3 高亮：峰值/突变点是独立 class（可被样式覆盖）' (
    $clientSrc.Contains("className: 'dsh-ops-sb-mk dsh-ops-sb-mk--peak'") -and
    $clientSrc.Contains("className: 'dsh-ops-sb-mk dsh-ops-sb-mk--jump'")
)
Check 'P3 高亮：迷你变体不画标记（磁盘行保持干净）' ($clientSrc.Contains('var markers = compact ? null : props.markers'))
Check 'P3 高亮：摘要写进图下 meta（峰值 + 突变次数/最大幅度）' (
    $clientSrc.Contains("' · 峰值 '") -and $clientSrc.Contains("' · 突变 '")
)
Check 'P3 高亮：标记样式仍走 dsh-ops-sb- 前缀' (
    $clientSrc.Contains('.dsh-ops-sb-mk--peak{') -and $clientSrc.Contains('.dsh-ops-sb-mk--jump{')
)

# 变量遮蔽：OpsPanel 里 `var load = data.load` 会把取数回调覆盖掉，导致切窗口时
# "load is not a function" 被 Error Boundary 静默吞掉（alpha.21 事故）。
$shadowHits = [regex]::Matches($clientSrc, 'var (\w+) = data\.\1')
$shadowBad = @()
foreach ($hit in $shadowHits) {
    $name = $hit.Groups[1].Value
    if (@('load', 'setView', 'setWindowKey', 'alive', 'seq', 'failures', 'load$') -contains $name) { $shadowBad += $name }
}
Check 'P3 无变量遮蔽：不覆盖取数回调名' ($shadowBad.Count -eq 0) ($shadowBad -join ',')
Check 'P3 无变量遮蔽：负载段用 loadInfo' (
    $clientSrc.Contains('var loadInfo = data.load') -and
    -not $clientSrc.Contains('var load = data.load')
)
$changelogSrc = [IO.File]::ReadAllText((Join-Path $Root 'CHANGELOG.md'), [Text.Encoding]::UTF8)
$readmeSrc = [IO.File]::ReadAllText((Join-Path $Root 'README.md'), [Text.Encoding]::UTF8)
Check 'P3 文档：CHANGELOG 有当前版本条目且提到窗口' (
    $changelogSrc.Contains('## ' + $ver) -and
    $changelogSrc.Contains('1m / 5m / 15m') -and
    $changelogSrc.Contains('峰值') -and $changelogSrc.Contains('突变')
)
Check 'P3 文档：README 版本与窗口说明同步' (
    $readmeSrc.Contains($ver) -and $readmeSrc.Contains('多时间窗口与高亮（alpha.21）')
)

if ($hasNode) {
    $seriesProbe = Join-Path $Root 'tools\probe-series.mjs'
    if (Test-Path -LiteralPath $seriesProbe) {
        $seriesOut = & $NodePath $seriesProbe 2>&1
        $seriesJson = $null
        try { $seriesJson = ($seriesOut -join "`n") | ConvertFrom-Json } catch { $seriesJson = $null }
        Check 'P3 动态：窗口键回显 1m/5m/15m' (
            $null -ne $seriesJson -and ($seriesJson.windowKeys -join ',') -eq '1m,5m,15m'
        ) (($seriesOut -join ' ') -replace '\s+', ' ')
        Check 'P3 动态：1m 窗口只留最近 60s（≤61 点）' (
            $null -ne $seriesJson -and $seriesJson.oneMinuteCount -le 61 -and $seriesJson.oneMinuteCount -gt 1
        )
        Check 'P3 动态：15m 覆盖不足被如实标记' (
            $null -ne $seriesJson -and $seriesJson.fifteenMinuteNotFull -eq $true -and $seriesJson.fifteenMinuteSpanMs -gt 0
        )
        Check 'P3 动态：非法窗口退化为 all' (
            $null -ne $seriesJson -and $seriesJson.unknownWindowKey -eq 'all' -and $seriesJson.unknownCount -gt 1
        )
        Check 'P3 动态：maxPoints 抽稀生效且仍等长' (
            $null -ne $seriesJson -and $seriesJson.thinnedCount -eq 30 -and $seriesJson.thinnedDownsampled -eq $true -and $seriesJson.thinnedAligned -eq $true
        )
        Check 'P3 动态：抽稀保留窗口峰值' ($null -ne $seriesJson -and $seriesJson.peakPreserved -eq $true)
    }
    else {
        Check 'P3 动态：probe-series.mjs 存在' $false $seriesProbe
    }
}
# ---------- 10. 语法检查 ----------
if ($hasNode) {
    foreach ($rel in @('index.js', 'lib\client.js', 'lib\gate.js', 'lib\telemetry.js')) {
        $path = Join-Path $Root $rel
        if (-not (Test-Path -LiteralPath $path)) { continue }
        $output = & $NodePath --check $path 2>&1
        Check ('语法通过：' + $rel) ($LASTEXITCODE -eq 0) (($output -join ' ') -replace '\s+', ' ')
    }
}

# ---------- 10.5 P0：共享快照源与胶囊内嵌读数 ----------
Check 'P0 共享快照源：liveFeed 单例 + useLiveFeed 订阅钩子 + 空订阅停表' (
    $clientSrc.Contains('var liveFeed = {') -and
    $clientSrc.Contains('function useLiveFeed(windowKey, sessionId, enabled, compare)') -and
    $clientSrc.Contains('function feedEnsureTimer()') -and
    $clientSrc.Contains('if (liveFeed.listeners.length === 0) feedStopTimer()')
)
Check 'P0 单一请求流：面板不再自建轮询，改由 feed.pull 驱动' (
    (-not $clientSrc.Contains('failures.current')) -and
    (-not $clientSrc.Contains('alive.current')) -and
    $clientSrc.Contains('var load = feed.pull') -and
    $clientSrc.Contains('feed.pull()')
)
Check 'P0 胶囊静默门控：非 ops 传 enabled=false，钩子内提前返回' (
    $clientSrc.Contains('var feed = useLiveFeed(null, sessionId, preset === OPS_PRESET_ID)') -and
    $clientSrc.Contains('if (on !== true) return undefined')
)
Check 'A 胶囊摘要：三读数同源同一快照（CPU / MEM / C:）' (
    $clientSrc.Contains("className: 'dsh-ops-sb-pillsum'") -and
    $clientSrc.Contains("pillMetric('cpu', 'CPU', liveCpu)") -and
    $clientSrc.Contains("pillMetric('mem', 'MEM', liveMem)") -and
    $clientSrc.Contains("pillMetric('diskC', 'C:', liveDisk)") -and
    $clientSrc.Contains("mountUsedPercent(liveData, 'C')") -and
    (-not $clientSrc.Contains('setInterval(function () { feedPull')) 
)
Check 'A 胶囊摘要：不新增端点与请求流（仍只有既有 state 快照）' (
    (-not $clientSrc.Contains('/api/metrics')) -and
    (-not $clientSrc.Contains('/api/summary')) -and
    ([regex]::Matches($clientSrc, '/api/state').Count -eq 2)
)
Check 'A 胶囊摘要：缺数降级为 N/A 而非 0%' (
    $clientSrc.Contains('function pillPercent(value)') -and
    $clientSrc.Contains("return 'N/A'") -and
    $clientSrc.Contains("return Math.round(value) + '%'")
)
Check 'A 胶囊摘要：圆点取三读数最差档（worstLevel）' (
    $clientSrc.Contains('function worstLevel()') -and
    $clientSrc.Contains('var pillLevel = worstLevel(liveCpu, liveMem, liveDisk)') -and
    $clientSrc.Contains("'data-level': pillLevel")
)
Check 'A 胶囊摘要：title 含三读数全文（窄屏截断也能看全）' (
    $clientSrc.Contains("'CPU ' + percentText(liveCpu) + ' · 内存 ' + percentText(liveMem) + ' · C: ' + percentText(liveDisk)") -and
    $clientSrc.Contains('title: pillTitle')
)
Check 'A 胶囊摘要：窄屏隐藏标签只留数值（媒体查询，纯 CSS）' (
    $clientSrc.Contains('@media (max-width:900px){.dsh-ops-sb-pillmetlabel{display:none}')
)
Check 'A 胶囊摘要：样式仍守 dsh-ops-sb- 前缀' (
    $clientSrc.Contains('.dsh-ops-sb-pillsum{') -and
    $clientSrc.Contains('.dsh-ops-sb-pillmet{') -and
    $clientSrc.Contains('.dsh-ops-sb-pillmetlabel{') -and
    $clientSrc.Contains('.dsh-ops-sb-pillsep{')
)

if ($hasNode) {
    $pillProbe = Join-Path $Root 'tools\probe-pill.mjs'
    if (Test-Path -LiteralPath $pillProbe) {
        $pillOut = & $NodePath $pillProbe (Join-Path $Root 'lib\client.js') 2>&1
        $pillJson = $null
        try { $pillJson = ($pillOut -join "`n") | ConvertFrom-Json } catch { $pillJson = $null }
        Check 'A 行为探针：pillPercent / mountUsedPercent / worstLevel 全部用例通过' (
            $LASTEXITCODE -eq 0 -and $null -ne $pillJson -and $pillJson.ok -eq $true -and $pillJson.failed -eq 0
        ) ('failed=' + $(if ($null -ne $pillJson) { $pillJson.failed } else { 'parse-error' }))
    }
    else {
        Check 'A 行为探针：tools/probe-pill.mjs 存在' $false $pillProbe
    }
}
Check 'P0 读数不落存储：liveFeed 不写 localStorage / indexedDB' (
    (-not $clientSrc.Contains('localStorage.setItem')) -and
    (-not $clientSrc.Contains('indexedDB'))
)

# ---------- 10.6 P1：1m/5m 基线对比叠画 + 持续高负载告警 ----------
Check 'P1 对比基线：COMPARE_KEYS = 1m/5m，且经 liveFeed.compare 走同一次请求' (
    $clientSrc.Contains("var COMPARE_KEYS = ['1m', '5m']") -and
    $clientSrc.Contains('liveFeed.compare = nextCompare') -and
    $clientSrc.Contains("url += '&compare=' + encodeURIComponent(liveFeed.compare)") -and
    $clientSrc.Contains('[windowKey, sessionId, on, compare]')
)

Check 'P1 对比开关：面板组件态 + aria-pressed，不落盘' (
    $clientSrc.Contains('var compareState = react.useState(false)') -and
    $clientSrc.Contains("'aria-pressed': compareOn ? 'true' : 'false'") -and
    $clientSrc.Contains('setCompareOn(!compareOn)') -and
    (-not $clientSrc.Contains('localStorage.setItem')) -and
    (-not $clientSrc.Contains('localStorage.getItem'))
)

Check 'P1 宿主：compare 参数做白名单化（最多 3 个、每个 ≤8 字符）' (
    $indexSrc.Contains('function readCompareParam(req)') -and
    $indexSrc.Contains(".slice(0, typeof maxLength === 'number' ? maxLength : 128)") -and
    $indexSrc.Contains('keys.slice(0, 3)') -and
    $indexSrc.Contains('compare: readCompareParam(req)')
)

Check 'P1 telemetry：windowCurve/compareCurves 复用同一份缓冲，不额外采样' (
    $telemetrySrc.Contains('function windowCurve(key, nowMs, maxPoints)') -and
    $telemetrySrc.Contains('function compareCurves(list, nowMs, maxPoints)') -and
    $telemetrySrc.Contains('compare: compareCurves(opts.compare, nowMs, limit)') -and
    (-not $telemetrySrc.Contains('setInterval'))
)

Check 'P1 叠画：Sparkline overlays 走同一 lo/hi 纵轴、按时间戳换算 x' (
    $clientSrc.Contains('polylinesOverlay') -eq $false -and
    $clientSrc.Contains('var overlays = Array.isArray(props.overlays) ? props.overlays : []') -and
    $clientSrc.Contains("className: 'dsh-ops-sb-spark-overlay'") -and
    $clientSrc.Contains('(overlayStamp - ats[0]) / span') -and
    $clientSrc.Contains('].concat(overlayShapes).concat(shapes)')
)

Check 'P1 告警阈值：≥90% 连续 3 次采样才触发，间隔 >15s 视为断档' (
    $clientSrc.Contains('var SUSTAINED_ALERT_PERCENT = 90') -and
    $clientSrc.Contains('var SUSTAINED_ALERT_SAMPLES = 3') -and
    $clientSrc.Contains('var SUSTAINED_ALERT_MAX_GAP_MS = 15000') -and
    $clientSrc.Contains('thisAt - prevAt > maxGapMs') -and
    $clientSrc.Contains('SUSTAINED_ALERT_MAX_GAP_MS,')
)

Check 'P1 告警条：无命中渲染 null；有命中给 role=status 文案' (
    $clientSrc.Contains('alertRows.length === 0') -and
    $clientSrc.Contains("role: 'status'") -and
    $clientSrc.Contains("'⚠ 持续高负载：CPU ≥ '")
)

Check 'P1 样式：告警条与基线虚线均在 dsh-ops-sb- 前缀内' (
    $clientSrc.Contains('.dsh-ops-sb-alert{margin:4px 0 6px') -and
    $clientSrc.Contains('.dsh-ops-sb-spark .dsh-ops-sb-spark-overlay{')
)

Check 'P1 版本一致：package/index/telemetry/client 四处同版（动态比对）' (
    ([IO.File]::ReadAllText((Join-Path $Root 'package.json'), [Text.Encoding]::UTF8)).Contains('"version": "' + $ver + '"') -and
    $indexSrc.Contains("export const version = '$ver'") -and
    $telemetrySrc.Contains("export const PLUGIN_VERSION = '$ver'") -and
    $clientSrc.Contains("var CLIENT_VERSION = '$ver'")
)

# ---------- 10.7 P1.5：内存 / 磁盘持续占用告警 ----------
Check 'P1.5 通用判定：sustainedRun 收口 CPU/内存/磁盘，参数化阈值与次数' (
    $clientSrc.Contains('function sustainedRun(values, ats, threshold, samples, maxGapMs)') -and
    ([regex]::Matches($clientSrc, 'sustainedRun\(').Count -ge 4) -and
    $clientSrc.Contains('var need = typeof samples')
)

Check 'P1.5 通用判定：非有限值即断档（不把缺口当 0、不当高点）' (
    $clientSrc.Contains('Number.isFinite(value) && value >= threshold') -and
    $clientSrc.Contains('if (high !== true) {') -and
    $clientSrc.Contains('thisAt - prevAt > maxGapMs')
)

Check 'P1.5 内存告警：95% 阈值 + 复用 series.mem，不额外取数' (
    $clientSrc.Contains('var SUSTAINED_MEM_PERCENT = 95') -and
    $clientSrc.Contains('data.series.mem : [],') -and
    $clientSrc.Contains("'⚠ 内存持续高占用：≥ '")
)

Check 'P1.5 磁盘告警：逐挂载点独立判定，复用 series.disks' (
    $clientSrc.Contains('var SUSTAINED_DISK_PERCENT = 95') -and
    $clientSrc.Contains('Array.isArray(data.series.disks) ? data.series.disks : []') -and
    $clientSrc.Contains('var mountName = typeof diskSeriesEntry.mount') -and
    $clientSrc.Contains("'⚠ 磁盘 ' +")
)

Check 'P1.5 面板克制：最多 3 行 + 超出折成"还有 N 条"' (
    $clientSrc.Contains('var ALERT_MAX_ROWS = 3') -and
    $clientSrc.Contains('alertIndex < ALERT_MAX_ROWS') -and
    $clientSrc.Contains("String(alertLines.length - ALERT_MAX_ROWS) + ' 条同类告警'")
)

Check 'P1.5 样式：多行告警与"还有 N 条"都在 dsh-ops-sb- 前缀内' (
    $clientSrc.Contains('.dsh-ops-sb-alert__row + .dsh-ops-sb-alert__row{margin-top:2px}') -and
    $clientSrc.Contains('.dsh-ops-sb-alert__more{opacity:.72}')
)

Check 'P1.5 零额外开销：仍只有一个快照请求入口，无定时器/存储新增' (
    ([regex]::Matches($clientSrc, 'STATE_URL').Count -eq 2) -and
    ([regex]::Matches($clientSrc, 'setInterval\(').Count -eq 2) -and
    (-not $clientSrc.Contains('localStorage.setItem')) -and
    (-not $clientSrc.Contains('indexedDB'))
)

Check 'P1.5 版本一致：package/index/telemetry/client 四处同版（动态比对）' (
    ([IO.File]::ReadAllText((Join-Path $Root 'package.json'), [Text.Encoding]::UTF8)).Contains('"version": "' + $ver + '"') -and
    $indexSrc.Contains("export const version = '$ver'") -and
    $telemetrySrc.Contains("export const PLUGIN_VERSION = '$ver'") -and
    $clientSrc.Contains("var CLIENT_VERSION = '$ver'")
)

Check 'P1.6 修复回归：磁盘告警循环变量为 diskSeriesEntry（不再撞名 diskSeries 函数）' (
    $clientSrc.Contains('var diskSeriesEntry = diskSeriesList[diskAlertIndex]') -and
    (-not $clientSrc.Contains('var diskSeries =')) -and
    $clientSrc.Contains('function diskSeries(mount)')
)

if ($hasNode) {
    $shadowProbe = Join-Path $Root 'tools\probe-shadow.mjs'
    if (Test-Path -LiteralPath $shadowProbe) {
        $shadowOut = & $NodePath $shadowProbe (Join-Path $Root 'lib\client.js') 2>&1
        $shadowJson = $null
        try { $shadowJson = ($shadowOut -join "`n") | ConvertFrom-Json } catch { $shadowJson = $null }
        Check 'P1.6 静态：client bundle 无「函数声明被同层 var 覆盖」' (
            $LASTEXITCODE -eq 0 -and $null -ne $shadowJson -and $shadowJson.ok -eq $true
        ) (($shadowOut -join ' ') -replace '\s+', ' ')
    }
    else {
        Check 'P1.6 静态：probe-shadow.mjs 存在' $false $shadowProbe
    }
}

Check '安装脚本存在且为 UTF-8 with BOM（一键复现）' (
    (Test-Path -LiteralPath (Join-Path $Root 'tools\install-sidebar.ps1')) -and
    ([IO.File]::ReadAllBytes((Join-Path $Root 'tools\install-sidebar.ps1'))[0] -eq 0xEF)
)
Check '安装脚本幂等：按 ops-sidebar 条目判定，不重复插入' (
    $installSrc.Contains('$idPattern') -and
    $installSrc.Contains('NOOP') -and
    $installSrc.Contains('$EntryId = ''ops-sidebar''')
)
Check '安装脚本不碰宿主源码、不改 profile 依赖表（只看代码，不看注释）' (
    (-not ($installCode -match 'apps[\\/]desktop')) -and
    (-not ($installCode -match 'npm install|pnpm add|pnpm i ')) -and
    ($installCode.Contains('cordis.patch.yml'))
)
# ---------- 11. 可选：03word 基线 ----------
if ($WithOpsVerify) {
    # dsh-ops-preset 主仓库定位：-OpsPresetRoot → $env:DSH_OPS_PRESET_ROOT → 同级 ..\03word
    $opsVerify = ''
    foreach ($candidateRoot in @($OpsPresetRoot, $env:DSH_OPS_PRESET_ROOT, (Join-Path (Split-Path -Parent $Root) '03word'))) {
        if (-not $candidateRoot) { continue }
        $candidatePath = Join-Path $candidateRoot 'tools\ops-verify.ps1'
        if (Test-Path -LiteralPath $candidatePath) { $opsVerify = $candidatePath; break }
    }
    if ($opsVerify -and (Test-Path -LiteralPath $opsVerify)) {
        & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $opsVerify | Out-Null
        Check '03word ops-verify.ps1 通过（536/536 基线）' ($LASTEXITCODE -eq 0) ("exit " + $LASTEXITCODE)
    }
    else {
        Check '03word ops-verify.ps1 存在（-OpsPresetRoot / DSH_OPS_PRESET_ROOT / 同级 03word）' $false
    }
}

# ---------- 汇总 ----------
$total = $script:pass + $script:fail
Write-Host ''
Write-Host ('== 结果：' + $script:pass + '/' + $total + ' PASS，' + $script:fail + ' FAIL')
if ($script:fail -gt 0) {
    Write-Host '--- 失败明细 ---' -ForegroundColor Red
    foreach ($item in $script:failures) { Write-Host ('  * ' + $item) -ForegroundColor Red }
    exit 1
}
exit 0
