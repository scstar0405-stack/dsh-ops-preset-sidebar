# dsh-ops-preset/sidebar

[![release](https://img.shields.io/github/v/release/scstar0405-stack/dsh-ops-preset-sidebar?include_prereleases&label=release)](https://github.com/scstar0405-stack/dsh-ops-preset-sidebar/releases)
[![changelog](https://img.shields.io/badge/changelog-CHANGELOG.md-lightgrey)](CHANGELOG.md)
[![license](https://img.shields.io/badge/license-MIT-green)](https://github.com/scstar0405-stack/dsh-ops-preset/blob/main/LICENSE)
[![platform](https://img.shields.io/badge/platform-DSH%20web-4B32C3)](#)
[![read-only](https://img.shields.io/badge/panel-read--only-2ea44f)](#)

面向 `dsh-ops-preset`（`ops` 模式）的伴生侧边栏子插件，**Spike S1/S2**。
只做一件事：在 `ops` 会话里给一块**纯只读**的实时状态面板（CPU / 内存 / 磁盘 / 负载 + 会话与门控）；非 `ops` 会话完全静默。

- 版本：`0.1.0-rc1`（规则 `0.1.0-alpha.<N>`，转正时去掉后缀）
- 形态：宿主半（cordis 插件，`index.js`）+ 客户端 bundle（`lib/client.js`，经 `exports["./client"]` 由 loader 加载）
- 挂载点：`conversation.session.header.utilities`（会话头右侧 list 槽，multi-provider 安全）
- 冲突审计与架构依据：[docs/COEXISTENCE-AUDIT.md](docs/COEXISTENCE-AUDIT.md)

## 它是可选的

- 主预设 `dsh-ops-preset` 单独安装即具备全部运维能力；本胶囊只做可视化，不参与技能注册、闸门判定与工具面；
- `dsh-move` 便携版**不需要**装胶囊，装主预设即可完整使用；
- 只走一条加载渠道：file URL 行（本仓库）。**不要**再把它做成 bundle + insert 双挂——同一插件两个来源会重复挂载。

## 数据从哪来（全部只读）

| 指标 | 来源 | 口径 / 说明 |
| --- | --- | --- |
| CPU 使用率 | `os.cpus()` 的 `times` 增量 | `busy / total`，750ms 节流；首次无基线返回 `N/A`（需两次采样），不编 0 |
| 每核使用率 | 同上，按核算 | 最多 32 核 |
| 内存 | `os.totalmem()` / `os.freemem()` | `used = total - free`；Windows 的 `freemem` 不含 standby cache，"已用"会高于任务管理器的"使用中"，已在面板注明 |
| 宿主进程内存 | `process.memoryUsage()` | RSS / heap，仅本进程 |
| 磁盘 | `fs.statfsSync` 逐挂载点 | `win32` 按盘符 `A:\`–`Z:\`；使用率按 `df` 口径 `used/(used+avail)`；无介质盘符计入 `skipped`，最多报 12 个 |
| 负载 | `os.loadavg()` | Windows 内核无 load average，恒返回 `[0,0,0]` → 标 `N/A` + 说明，不给假 0；POSIX 正常 |
| 运行时长 / 开机时间 | `os.uptime()` | 只读 |
| 会话 / 门控 | `SessionStore.list()` + 客户端 `useSessions` | 只输出会话数与 preset 分布，不取标题等隐私字段 |

红线：不引 `child_process`、不执行任何命令、不写盘、不写 `localStorage`/`cookie`、不改全局 CSS 变量、不抢焦点。

## 门控（唯一激活条件）

```text
sessions.byId[sessionId].projectionValues.agentPreset === 'ops'
```

与宿主 `@deepseek-ai/dsh-client-ui-agent-preset` 的 `AgentPresetLabel` 取数方式一致；
非 `ops` 会话直接 `return null`——不渲染任何 DOM、不起定时器、不注册监听。

> 注意：宿主 `SessionStore.list()` 里的 `header.agentPreset` 只是**建会话初值**，
> 切过预设的会话只有投影（`projectionValues` / `projections.agentPreset.val`）会更新。
> 所以门控以客户端投影为准，宿主侧快照只作参考。

## 多时间窗口与高亮（alpha.21）

- **缓冲 450 点**：`SERIES_LIMIT = 450`（450 × 2s ≈ 15 分钟），纯内存、不落盘；15m 窗口可满覆盖。
- **`1m / 5m / 15m`**：`GET /dsh-ops-sidebar/api/state?window=5m`，按真实时间戳 `at` 切窗口，
  超 60 点则等步长抽稀（与 60 单位宽视窗 1:1，一格一点）但**每桶保留 CPU 最高点**；
  非法值退化为 `all`（兼容 alpha.20 调用）。
- **覆盖度**：回包 `spanMs` 与 `coverage.full`；面板显示「覆盖 3m10s / 15m（缓冲上限 15m 未满，样本不足）」。
- **峰值**：窗口内最大有效值 → 紫点 + `峰值 22.3%（13:41:05）`。
- **突变**：相邻差值 ≥ `max(2.5, 振幅×35%)` → 红点，最多 3 处，图下 `突变 2 处（最大 +7.8）`。
  跳过 `N/A`；时间戳缺失/回退/间隔 <400ms 或 >15s 的相邻对不参与。
- **切换控件**：面板顶部三档分段按钮，组件态（不写 `localStorage`），切换即重取。
- **自检**：223/223 PASS（含灌 200 点的动态探针）。

## 获取

```powershell
# 本仓库（侧边栏胶囊，独立仓库）
git clone https://github.com/scstar0405-stack/dsh-ops-preset-sidebar.git
cd dsh-ops-preset-sidebar

# 配套主预设（独立仓库，ops 模式与运维能力的来源）
git clone https://github.com/scstar0405-stack/dsh-ops-preset.git
```

两仓**独立克隆**，不使用 submodule：主预设单独安装即具备全部运维能力，胶囊只是可选的可视化件；本仓库也不应被嵌进主预设仓库当子模块 —— 同一插件两个加载来源会重复挂载。

## 安装 / 卸载 / 恢复（0.1.0-rc1）

插件用 `file:` URL 直挂 loader，**不需要**装进 profile 的依赖表，也不改任何宿主源码。

### 一键安装（幂等）

在本仓库根目录执行（脚本按自身位置解析插件目录，也支持 `-PluginDir` / `-ProfileDir` 显式指定）：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tools\install-sidebar.ps1

# 非默认 profile 时：
powershell -NoProfile -ExecutionPolicy Bypass -File tools\install-sidebar.ps1 -ProfileDir '<DSH_HOME>\profiles\<profile>'
```

- 已挂载且路径一致 → 输出 `NOOP`，**不写文件**（不会重复插入，也不会多源双挂）；
- 未挂载 → 在 `cordis.patch.yml` 末尾追加：

```yaml
- insert:
    - id: ops-sidebar
      name: 'file:///<PLUGIN_DIR>/index.js'   # 正斜杠；install-sidebar.ps1 会自动填好
```

- 每次真正改动前自动备份为 `cordis.patch.yml.bak.<yyyyMMdd-HHmmss>`；
- 退出码：`0` 无需改动 / `10` 已改动 / `2` 前置校验失败。

### 卸载

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tools\install-sidebar.ps1 -Remove
```

### 生效步骤（缺一不可）

1. **重启 DSH** —— 宿主半（`index.js` / `lib/telemetry.js`）改动只在进程重载后生效；
2. **浏览器整页重载**（`location.reload()`）—— 客户端 bundle 有独立 rev，`F5` 不够；
3. 自检：`powershell -File tools\ops-sidebar-verify.ps1 -WithOpsVerify`。

### 整机冷备与回滚（可选）

作者本机在收口前做过一次 profile 整包冷备（`profiles-desktop-<时间戳>.zip` + 同名 `.sha256.txt`）。**归档与校验清单不入库**（见 `.gitignore`），只作本机回滚保险。通用回滚方式：

1. 停掉 DSH；
2. 把 profile 目录改名留档（例如 `desktop.bak-<时间戳>`）；
3. 解压备份回 `<DSH_HOME>\profiles\<profile>`；
4. 重启 DSH，再核对 `cordis.patch.yml` 里的 `ops-sidebar` 行仍指向你要的那份插件目录。

> 解压出来的 `node_modules` 里可能有指向原机器路径的 junction/symlink：不影响本机加载，但搬机器时要重装 profile 依赖。

## 胶囊摘要读数（alpha.27）

- 胶囊本体在 `OPS` 旁直接显示三项摘要：`CPU 11% · MEM 32% · C: 65%`，**不展开面板也能看**；
  每项独立降级，缺数为 `N/A`（**不会伪装成 0%**），不整段省略也不留空占位。
- `title` 带完整精度：`CPU 11.1% · 内存 31.5% · C: 64.7% · 只读采样`；
  窄屏（`max-width:900px`）由纯 CSS 隐藏 `CPU/MEM/C:` 标签、只留 `11% · 32% · 65%`，不引入 JS 测宽。
- **圆点取最差档**：三项里任一项进 `warn`/`crit`，圆点即变色 —— 避免「CPU 绿、磁盘 96% 仍显示绿灯」。
- **单一请求流**：胶囊与面板订阅同一个内存快照源（`liveFeed` + `useLiveFeed`），
  共用同一个 3s 定时器与同一份 `view`；谁先挂载谁触发首取，全部卸载才停表 ——
  三项读数**不新增任何请求、端点或存储**。
- **门控不变**：非 `ops` 会话传 `enabled=false`，钩子内直接返回，不订阅、不起表、不发请求。
- **陈旧保护**：拉取失败时保留上一次有效值并降透明度（`is-stale`），tooltip 标注「最近一次有效采样」；
  连续 3 次失败停表，等用户手动「立即刷新」。

## 趋势与鲁棒性（alpha.20）

- **60 点内存环形缓冲**：`lib/telemetry.js` 只在算出**新** CPU 使用率时入队（缓存复用的请求不入队），
  超出上限丢最旧；回包 `series = { limit, count, at[], cpu[], mem[], disks[{mount, values[]}], note }`，
  **只驻留内存**，进程重启即清空。
- **时间轴按 `at` 映射**：横轴用真实时间戳比例（`(at[i]-at[0])/(at[n-1]-at[0])*60`），
  采样间隔抖动时不会把不等间隔画成等间隔；单点 / 缺时间戳 / 分母为 0 回退下标映射。
- **宿主按需常驻采样**：`presence.opsCount > 0` 时按 2s 采样（`unref`，不挡进程退出），
  归零立即停表 —— 面板收起也有历史，没有 `ops` 在场就一点不跑。
- **磁盘迷你 sparkline**：每块盘右侧 26px（`viewBox 60×16`）折线，序列对不上走空态 `—`。
- **阈值配色**：折线按窗口末端值分档（`≥90%` 红 / `≥75%` 黄 / 其余正常色），挂在 `svg[data-level]`。
- **错误边界**：`OpsBoundary`（`getDerivedStateFromError`）包住槽渲染结果，自己抛错只让自己消失，
  不拖垮同槽的 `agent-preset` 等按钮；错误写进信标 `hint`。
## 刷新契约（S2）

- 只在面板**展开**时轮询，间隔 3s；
- 收起 / 组件卸载 / 标签页隐藏 → 立即停表；
- 连续失败 3 次停表，避免后端挂掉时无限请求；
- 单次请求 4s `AbortController` 超时；
- 失败保留上一次有效采样，标「数据陈旧 · HH:MM:SS」；从未成功过则整块显示 `N/A`。

## 自检

```powershell
# 静态 + 动态用例（门控 / 遥测真数据 / 客户端刷新契约）
powershell -NoProfile -ExecutionPolicy Bypass -File tools\ops-sidebar-verify.ps1

# 额外复核 dsh-ops-preset 的 536 项基线（默认找同级 ..\03word）
powershell -NoProfile -ExecutionPolicy Bypass -File tools\ops-sidebar-verify.ps1 -WithOpsVerify
# 主预设不在同级时显式指定
powershell -NoProfile -ExecutionPolicy Bypass -File tools\ops-sidebar-verify.ps1 -WithOpsVerify -OpsPresetRoot <dsh-ops-preset 仓库根>
```

`-NodePath` 缺省自动探测（PATH → `%USERPROFILE%\.dsh\...` → `$env:DSH_HOME` → `$env:DSH_ROOT`），都没有就显式传 `-NodePath`。

脚本只读，不改任何文件；所有 `.ps1` 必须 UTF-8 with BOM（自检会断言）。

## 挂载（需人工确认，不自动应用）

本包**不能**作为 pnpm 依赖安装（pnpm 会拒绝含 `/` 的包名），只能以 file URL 行挂载：

1. 备份：`Copy-Item <DSH_HOME>\profiles\<profile>\cordis.patch.yml .\cordis.patch.yml.bak-<时间戳>`
2. 在 `cordis.patch.yml` 末尾追加（模板见本仓库 `cordis.patch.yml`，`<PLUGIN_DIR>` 换成本仓库绝对路径）：

```yaml
- id: ops-sidebar
  name: 'file:///<PLUGIN_DIR>/index.js'
```

3. 重启 DSH（冷启动验证）。
4. 回滚：删掉这两行、恢复 `.bak`、重启。

> `id` 必须是独立的 `ops-sidebar`，不要复用 `better-sidebar`；row 名对不上会 import 失败并连带拖垮插件树。

## 改完客户端 bundle 要整页重载

loader 对已加载的 bundle 有缓存（`comboUrl` 带 rev，同 rev 直接命中 `previousBatchResponses`）。
改了 `lib/client.js` 后，仅按 `F5` 或热替换不一定生效：**在页面执行 `location.reload()` 做一次整页重载**，
再从 `/dsh-ops-sidebar/api/report` 看 `boot.bundle.phase` 是否更新。

## 版本规则

`0.1.0-alpha.<N>` 迭代；转正形态 `0.1.0`（或 `0.2.0`）。不使用 `rc` / `beta` 通道。

## 许可

本仓库以 MIT 发布，许可全文见主预设仓库的 [`LICENSE`](https://github.com/scstar0405-stack/dsh-ops-preset/blob/main/LICENSE)（两仓独立、同一许可证，不通过 submodule 关联）。
