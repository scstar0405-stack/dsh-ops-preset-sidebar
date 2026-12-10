# CHANGELOG

版本规则：`0.1.0-alpha.<N>`；转正去掉 `-alpha.<N>`。不使用 `rc` / `beta` 通道。

## 0.1.0-rc1

**首个候选发布版。功能、门控、隔离与自检全部收口，不再往里加新特性。**

### 里程碑特性

- **严格门控**：仅 `projectionValues.agentPreset === 'ops'` 的会话渲染；非 ops 会话不注册 UI、不订阅、不起表、不发请求。
- **纯只读遥测**：CPU（`os.cpus()` times 增量）、内存（`os.totalmem/freemem`）、磁盘（逐盘 `statfsSync`）、负载（Windows 标 N/A）；
  全程无 `child_process` / `spawn` / `exec` / 写盘 API。
- **面板**：三档阈值配色、环形缓冲、1m/5m/15m 多时间窗口 + 抽稀 + 峰值/突变高亮、磁盘逐挂载点曲线、
  CPU/内存/磁盘**持续**高占用告警（连续 N 点才触发）。
- **胶囊摘要**：`OPS · CPU 11% · MEM 32% · C: 65%`，三项同源同一快照，缺数降级 `N/A`，
  圆点取三项最差档（避免「CPU 绿、磁盘红」的误导）。
- **隔离**：所有类名 `dsh-ops-sb-` 前缀；不写 `localStorage`/`indexedDB`/磁盘；不注册全局快捷键；不抢焦点。
- **失败可见**：客户端半把异常回传宿主信标（`phase`/`hint`），并用错误边界把故障限制在胶囊自身。

### 基线指标（0.1.0-rc1 实测）

| 项目 | 结果 |
| --- | --- |
| 自检 `tools/ops-sidebar-verify.ps1 -WithOpsVerify` | **252/252 PASS** |
| 03word 基线 `<dsh-ops-preset 仓库>\tools\ops-verify.ps1` | **536/536 PASS** |
| 冷备归档 | `plugins-desktop-<时间戳>.zip`（33.85 MB） |
| 冷备 SHA256 | `A3B6D33FC5BFD36AE86861FC52BE6CC0CFDB05F1CA04D83D3AA66F65A2AECC99` |
| 静态撞名体检 `probe-shadow` | ok（无「函数声明被同层 var 覆盖」） |
| 胶囊读数行为探针 `probe-pill` | 14/14 用例通过 |

### 新增：一键安装 / 卸载

- `tools/install-sidebar.ps1`（UTF-8 with BOM）：幂等写入 `cordis.patch.yml` 的 `- id: ops-sidebar` 挂载块；
  已挂载且路径一致时输出 **NOOP** 且不写文件；每次改动前留 `.bak.<stamp>` 备份；`-Remove` 可卸载。
- 退出码：`0`=无需改动、`10`=已改动、`2`=前置校验失败 —— 便于脚本编排。

### 边界与未做项

- 不并入 `<repo>`，仍为独立伴生子插件（单一加载渠道，不做 bundle + insert 双挂）。
- 折叠状态、窗口选择、DPI 适配等跨会话记忆**有意不做**（需要落盘，与「零持久化」红线冲突）。
- 后续新需求从 `0.1.1-alpha.1` 起迭代。

## 0.1.0-alpha.27

**胶囊摘要读数：不点开面板也能看到 CPU · 内存 · C: 盘。**

- **胶囊文本**：从「OPS + 单一 CPU 数字」扩展为 `OPS · CPU 11% · MEM 32% · C: 65%`。
  - 三项都取自**同一份** `api/state` 快照（`liveView.data`），零新增请求、零新增定时器、零新增端点；
  - 新增 `mountUsedPercent(data, letter)`：按盘符在 `disks.mounts[]` 里找 `usedPercent`，盘符大小写不敏感；
  - 新增 `pillPercent(value)`：整数百分比，缺数返回 `N/A`（**不伪装成 0%**）；
- **圆点取最差档**：新增 `worstLevel()`，CPU/内存/磁盘三项里任一项进 warn/crit，圆点就跟着变色。
  之前只看 CPU —— 会出现「CPU 绿、磁盘 96% 却仍是绿灯」的误导。
- **`title` 全文**：窄屏被 CSS 截断时，悬停仍能看到 `CPU 11.1% · 内存 31.5% · C: 64.7%` 的完整精度值。
- **窄屏策略（纯 CSS）**：`@media (max-width:900px)` 隐藏 `CPU/MEM/C:` 标签，只留 `11% · 32% · 65%`，
  不靠 JS 测宽度，也不引入 ResizeObserver。
- **降级路径**：`disks.available!==true`、无该盘符、`usedPercent` 非有限值 → 该项显示 `N/A`，其余两项照常。
- **自检**：`ops-sidebar-verify.ps1 -WithOpsVerify` **249/249 PASS**（含 03word `536/536`）。
  - 新增 7 条 A 批次断言（同源快照 / 无新端点 / N/A 降级 / 最差档 / title 全文 / 窄屏 CSS / 样式前缀）；
  - 新增行为探针 `tools/probe-pill.mjs`：把 `pillPercent` / `mountUsedPercent` / `worstLevel` 从 bundle 里抠出来真跑
    **14 例**（含 `0` 不被当缺数、`available:false`、缺盘符、全缺数不误报 warn），避免只靠字符串断言。
- **工程债清理**：版本一致性断言改为动态比对 `$ver`（唯一来源 `package.json`）——
  之前每升一版要改 4 处硬编码，这是第 3 次踩到，已消除。
- 版本 `0.1.0-alpha.26` → `0.1.0-alpha.27`。
## 0.1.0-alpha.26

**修复：点开 OPS 胶囊后面板与胶囊一起消失（`diskSeries is not a function`）。**

- **根因**：alpha.25 在面板里加磁盘告警循环时写了 `var diskSeries = diskSeriesList[i]`，
  与面板内既有的 `function diskSeries(mount)` **同名**。`var` 赋值在运行时把函数覆盖成对象，
  于是磁盘 sparkline 那行 `diskSeries(mount)` 抛 `TypeError: diskSeries is not a function`；
  异常冒到外壳错误边界，整个胶囊子树被卸载 —— 表现就是「点一下就没了」。
- **修复**：循环变量改名 `diskSeriesEntry`（`lib/client.js` 磁盘告警段），
  函数 `diskSeries(mount)` 保持原名与原语义，磁盘告警与磁盘曲线互不干扰。
- **防复发**：新增静态探针 `tools/probe-shadow.mjs` —— 按缩进档扫描 `function NAME(` 与
  `var NAME =` 是否撞名，输出 `{ ok, shadows[] }`；自检里作为独立断言运行（`P1.6 静态：…`）。
  该探针已自验证：对「同层 var 覆盖同名函数」的样本返回 `ok:false`，对本 bundle 返回 `ok:true`。
- **自检**：`ops-sidebar-verify.ps1` **242/242 PASS**，含 03word `536/536` 基线；
  新增 2 条 P1.6 断言（变量名回归 + 撞名静态体检）。
- 版本 `0.1.0-alpha.25` → `0.1.0-alpha.26`（package / index / telemetry / client 四处同步）。
## 0.1.0-alpha.25

**P1.5：内存与磁盘加入持续占用告警，判定逻辑收口成通用函数。**

- **通用判定 `sustainedRun(values, ats, threshold, samples, maxGapMs)`**：把 alpha.24 里 CPU 专用的
  IIFE 抽成模块级函数，CPU / 内存 / 每个挂载点共用一套规则 ——
  连续 `samples` 个采样都 ≥ 阈值才算命中；非有限值（`null`/`NaN`）**直接断档**，
  绝不把缺口当 0 或当高点；相邻采样间隔 > `maxGapMs` 同样断档。
  返回最近一次命中的 `{ samples, seconds, peak }`，无命中返回 `null`。
- **阈值**：CPU `90%`（不变）、内存 `95%`、磁盘 `95%`；次数统一 `3`、断档间隔统一 `15s`。
  内存/磁盘没有沿用 90%，是因为这两类占用天然高、抖动小，90% 会常态报警。
- **磁盘逐挂载点判定**：`series.disks[]` 每个 `{ mount, values }` 独立跑一遍，
  某盘采不到（缺口为 `null`）时该盘自动断档，不会误报。
- **面板展示**：告警容器仍然是单个 `role="status"` 节点，内部按行渲染；
  最多同时显示 `ALERT_MAX_ROWS = 3` 行，超出的折成「还有 N 条同类告警」；
  完全无命中时整个容器为 `null`，不占位、不抢焦点。
- **零额外开销**：告警只读已到达的快照，`/api/state` 仍是唯一请求入口（`STATE_URL` 仅 1 处使用）、
  定时器数量不变（仍是共享 feed 的 1 个 + 在场心跳 1 个）、不写任何存储。
- **自检**：新增 8 条 P1.5 断言（通用函数收口、非有限值断档、内存/磁盘复用序列、
  3 行上限与折叠、样式前缀、请求入口唯一、版本一致），`ops-sidebar-verify.ps1` **240/240 PASS**。
- 版本 `0.1.0-alpha.24` → `0.1.0-alpha.25`（package / index / telemetry / client 四处同步）。
## 0.1.0-alpha.24

**P1：1m / 5m 基线对比叠画 + 持续高负载告警。**

- **对比基线（宿主）**：`/api/state` 新增 `compare=1m,5m` 参数（白名单化：最多 3 个、每个 ≤8 字符）。
  `telemetry.js` 用 `windowCurve()` / `compareCurves()` 在**同一份环形缓冲**里多切几条窗口曲线，
  回包 `series.compare = [{ window, windowMs, count, spanMs, at[], cpu[] }]`。
  不额外采样、不额外请求、不写盘。
- **对比基线（页面）**：面板时间窗按钮条尾部加「对比」开关（`aria-pressed`，组件态、不落盘）。
  开启后 Sparkline 在**同一 svg**里叠画 1m / 5m 两条淡色虚线，纵轴共用主序列的 `lo/hi`，
  横轴按真实时间戳换算 —— 两条线可以直接比高低，不会因为各自归一化而失真。
  与当前窗口相同的那条自动剔除；样本不足 2 点直接不画。
- **持续高负载告警**：连续 ≥3 个采样都 ≥90% 才触发（相邻采样间隔 >15s 视为断档重算），
  单点尖峰（`jumps` 标记）不算。命中时面板顶部出 `role="status"` 红色告警条，
  文案带「生效采样数 + 持续时长」；未命中渲染 `null`，不占位。
- **阈值点**：`SUSTAINED_ALERT_PERCENT = 90`、`SUSTAINED_ALERT_SAMPLES = 3`、
  `SUSTAINED_ALERT_MAX_GAP_MS = 15000`，与 sparkline 的 `crit` 分级（≥90）对齐。
- **自检**：新增 9 条 P1 断言（基线复用缓冲、参数白名单、叠画共用纵轴、
  阈值/断档、告警条 `null` 分支、样式前缀、版本一致），`ops-sidebar-verify.ps1` **232/232 PASS**。
- 版本 `0.1.0-alpha.23` → `0.1.0-alpha.24`（package / index / telemetry / client 四处同步）。
## 0.1.0-alpha.23

**P0 补齐：15m 真覆盖 + 抽稀对齐 + 胶囊内嵌读数。**

- **450 点环形缓冲**：`SERIES_LIMIT` 180 → 450（450 × 2s = 15 分钟），15m 窗口不再显示「未满」；
  仍是纯内存、不落盘、进程退出即清空。
- **抽稀上限 60**：`DEFAULT_MAX_POINTS` 90 → 60，与 60 单位宽的 sparkline 1:1 对齐，
  一格一点，峰值 / 突变标记不再与格线错位。
- **胶囊内嵌 CPU 读数**：`OPS` 旁直接显示 `15.6%`；`N/A` 时省略（不显示占位符），
  阈值沿用 `levelOf`（≥90% 红点 / ≥75% 黄点），陈旧值降透明度并在 tooltip 标注「最近一次有效采样」。
- **单一请求流**：胶囊与面板订阅同一个内存快照源（`liveFeed` + `useLiveFeed`），
  共用同一个 3s 定时器与同一个响应式 `view`；非 `ops` 会话 `enabled=false`，
  不订阅、不起表、不发请求 —— 内嵌读数**没有新增任何请求**。
- 版本：`0.1.0-alpha.23`；自检 223/223 PASS；`<dsh-ops-preset 仓库>\tools\ops-verify.ps1` 536 项全通过。

## 0.1.0-alpha.22

修 alpha.21 的致命副作用：点 `5m` / `15m` 胶囊整个消失（切走会话再回来又出现）。

- **根因**：`OpsPanel` 里「负载」段写了 `var load = data.load`。`var` 是函数作用域，
  这行把上面取数用的 `load`（`react.useCallback` 的返回值）**覆盖成了负载数据对象**；
  于是 `useEffect(..., [load])` 在窗口/会话变化时重跑 `load()`，抛 `load is not a function`，
  被 Error Boundary 捕获后 `return null` —— 胶囊和面板一起从槽里静默消失（不报错、不留痕，只有信标 hint）。
  首次展开时 `data === null`，那行不执行，所以「能打开面板」；一旦切过窗口就必挂。
- **改法**：重命名为 `loadInfo`，并在代码里留注释说明命名禁用（`load`、`setView`、`alive` 等）。
- **自检加固**：新增「无变量遮蔽」检查——扫 `var <name> = data.<name>` 形式的声明，
  命中回调名黑名单（`load` / `setView` / `setWindowKey` / `alive` / `seq` / `failures` 等）即 FAIL，
  防止同类事故复发。
- 版本：`0.1.0-alpha.22`；自检 218/218 PASS；`<dsh-ops-preset 仓库>\tools\ops-verify.ps1` 536 项全通过。
- 客户端 bundle 有改动，**需要整页重载**。
## 0.1.0-alpha.21

第二批增强（多时间窗口 + 突变/峰值高亮）：让「趋势」能看不同时间尺度，也能一眼分出尖峰和慢升。

- **180 点环形缓冲**：`SERIES_LIMIT` 60 → 180（180 × 2s ≈ 6 分钟）。仍是纯内存、不落盘、进程退出即清空。
- **多时间窗口 `1m / 5m / 15m`**：`/api/state` 支持 `?window=1m|5m|15m`；
  在 `lib/telemetry.js` 里先按**真实时间戳** `at` 切窗口（不是截数组尾巴），
  再等步长抽稀到最多 90 点，且**每个桶强制保留 CPU 最高点**，避免尖峰被抽没。
  非法 window 值退化为 `all`，alpha.20 的老调用行为不变。
- **覆盖度如实回报**：回包新增 `spanMs` / `coverage.requestedMs` / `coverage.full`；
  面板写「覆盖 3m10s / 15m（缓冲上限 15m 未满，样本不足）」，
  让「看起来平坦」和「其实没采到」能区分开 —— 15m 窗口在 6 分钟缓冲下会如实标不足。
- **窗口切换控件**：面板顶部 `1m / 5m / 15m` 三档分段按钮，**组件态**（`react.useState`），
  不写 `localStorage`；切换即带 `window` 重新取数，轮询继续沿用当前窗口。
- **峰值标记**：窗口内最大有效值画紫点（`.dsh-ops-sb-mk--peak`），图下写
  `峰值 22.3%（13:41:05）`；并列时取更早的那个，避免「峰值永远在右边界」的假象。
- **突变标记**：相邻有效点的差值 ≥ `max(2.5 个百分点, 窗口振幅 × 35%)` 视为一次突变，
  红点标出（`.dsh-ops-sb-mk--jump`），最多留最显著的 3 处，图下写
  `突变 2 处（最大 +7.8）`。非有限值（`N/A`）跳过；时间戳缺失 / 回退 /
  间隔 < 400ms 或 > 15s 的相邻对不参与判断（抽稀后间隔本来就会变大，回退说明时钟被改过）。
- **克制原则**：磁盘迷你折线不画标记（26px 高、一行内画上去只剩噪点）。
- 自检：`tools/ops-sidebar-verify.ps1` **214/214 PASS**（新增 9.8 节 31 项静态 + 6 项动态，
  探针灌 200 点验证窗口切分 / 抽稀 / 峰值保留）；`<dsh-ops-preset 仓库>\tools\ops-verify.ps1` 536 项全通过。
- 客户端 bundle 有改动，**需要整页重载**（`location.reload()` 或重启窗口）。
## 0.1.0-alpha.20

第一批增强（A1/A2/B1/B2/D1/D2）：把「趋势」从摆设变成能看的趋势，把「崩溃」限制在自己身上。

- **A1 时间轴按真实时间戳映射**：sparkline 横轴改为 `x = (at[i] - at[0]) / (at[n-1] - at[0]) * 60`，
  不再按下标等距摆点。采样间隔抖动（面板 3s 轮询 + 宿主 2s 常驻采样混流）时，
  按下标画会把不等间隔说成等间隔，横轴在撒谎。时间戳缺失 / 长度不齐 / 分母为 0 /
  单点数据一律回退下标映射，异常时间戳夹在 0..1，不抛错。
- **A2 宿主侧按需常驻采样器**：`index.js` 新增 `SAMPLER_MS = 2000` 与 `ensureSampler()`，
  仅当 `presence` 里真存在 ops 会话时起表，`opsCount` 归零立即 `stopSampler()`；
  已存在定时器不重建（防重复）；`unref()` 不挡进程退出；卸载时清表。
  面板收起后历史仍延续（心跳由胶囊维持），会话切走后 45s TTL 自然停表 —— 「无 ops 在场不空转」。
- **B1 磁盘迷你 sparkline**：复用 `series.disks[].values`，每块盘右侧画 26px（`viewBox 60×16`）
  迷你折线，一行内 `盘符 + 曲线 + 数值`；序列对不上时走空态 `—`。
- **B2 阈值分档配色**：sparkline 不再恒绿，按窗口末端值对齐条形阈值
  （`≥90%` 红 `crit`、`≥75%` 黄 `warn`、其余正常色），挂在 `svg[data-level]` 上，
  无有效值时走空态不染色。
- **D1 Error Boundary**：新增 `class OpsBoundary extends react.Component`（`getDerivedStateFromError`），
  包住槽注册的渲染结果。组件抛异常时只让自己从槽里静默消失（`return null`），
  不拖垮同槽的 `agent-preset` 等其它按钮；错误写进信标 `hint`（`boundary: ...`）。
- **D2 槽契约固化**：`tools/check-client-contract.mjs` 增加
  ① `standardProps`（`sessionId`/`useSessions`/`t`）必须透传的断言（alpha.13 的 `propKeys:""` 事故回归）；
  ② 边界语义断言（初始 `failed=false`、放行 children、捕获后 `null`）；
  ③ bundle 形状断言（`xOf`/`data-level`/`variant inline`/`POLL_MS`/`PRESENCE_INTERVAL_MS`、无 localStorage 写、无全局 keydown）；
  桩里补 `react.Component` 基类，解包循环支持 class 组件。
- 自检：`tools/ops-sidebar-verify.ps1` 183/183 PASS（新增 9.7 节 27 项）；`<dsh-ops-preset 仓库>\tools\ops-verify.ps1` 536 项全通过。
- 客户端 bundle 有改动，**需要整页重载**（`location.reload()` 或重启窗口），`F5` 之外的重建流程不走 HMR。
## 0.1.0-alpha.19

修 sparkline「看起来是一条直线」：纵轴改为按数据窗口自适应。

- 根因：alpha.18 用固定 0–100 纵轴画 26px 高的折线，CPU 在 12%–22% 之间波动时
  只占纵向 10%，肉眼看就是一条贴在底部的直线，等于没画。
- 改法：取本次序列的 `min/max`，上下各留 `max(1.5, range*0.18)` 的边距得到窗口
  `[lo, hi]`（夹在 0–100），把点映射到窗口内；窗口极窄时强制至少 2 个百分点。
- 防误读：图下加小字 `12.3%–22.3% · 9/60 点（纵轴自适应 10.8%–23.8%）`，
  明确这是放大视图，不是绝对值曲线；曲线下加 12% 透明度面积填充，贴底虚线做基线。
- 结构修正：sparkline 外层包 `div.dsh-ops-sb-sparkwrap`，不再把 `<svg>` 直接塞进 `<dl>`。
- 自检 156 项（新增 4 项：自适应窗口、图下窗口标注、面积填充、wrapper 结构），全通过。
## 0.1.0-alpha.18

P1 趋势与交互：把面板从「一次快照」升级为「一小段历史 + 可键盘操作」，仍然纯只读、纯内存。

- **60 点内存环形缓冲**：`lib/telemetry.js` 新增 `SERIES_LIMIT = 60` 与模块级 `series`，
  只在**算出新 CPU 使用率**时入队（缓存复用的请求不入队，避免把同一次采样画成平线），
  超出上限 `shift()` 丢最旧。`collectState()` 回包新增 `series`：
  `{ limit, count, at[], cpu[], mem[], disks[{mount, values[]}], note }`。
  **只驻留内存**，不落盘、不写文件，进程重启即清空。
- **迷你 sparkline**：面板 CPU / 内存各画一条 `60×24` SVG 折线（`viewBox="0 0 60 24"`，
  `preserveAspectRatio="none"`），`null` 点断线不补 0；点数不足 2 个显示
  「趋势采样中（需 ≥2 点）」空态，不画假线。
- **每核热力条**：把已有的 `cpu.cores[]` 渲染成一格一核的小方块，透明度按使用率
  （`0.18 + pct/100*0.82`），`title` 给出核序号与百分比；无核数据时整行不渲染。
- **修正门控计数口径**：客户端在 ops 会话里每 15s 上报一次 `{ source:'presence', sessionId, preset }`
  （页面隐藏时跳过、可见时补发一次、卸载即停表；**非 ops 会话完全静默**，不起定时器不发请求）。
  宿主用内存 `Map` + 45s TTL 维护在场表，`/api/state` 新增 `presence`：
  `{ ttlMs, total, opsCount, presets, sessions[] }`，只回 id 与计数、不回标题。
  面板门控区因此能同时显示「宿主初值」与「客户端在场」两个数，不再只有一个可能为 0 的旧值。
- **面板内键盘**：`<section>` 加 `tabIndex=-1` 与 `onKeyDown`，在面板内任意控件聚焦时
  `Esc` 关闭面板；按钮加 `:focus-visible` 焦点环，沿用原生 Tab 顺序。
  **不注册任何全局 keydown、不调用 `.focus()`**，不抢焦点。
- 自检 152 项（新增 P1 静态 22 项 + 动态 7 项，含"灌 70 点仍为 60"与序列等长断言），全通过；
  `<dsh-ops-preset 仓库>\tools\ops-verify.ps1` 保持 536/536。
## 0.1.0-alpha.17

面板位置与可操作性。

- **落点跟随胶囊**：新增 `readAnchor()`，读 `getBoundingClientRect()` 把面板贴在胶囊
  正下方右对齐（`top = rect.bottom + 8`，`right = innerWidth - rect.right`），
  不再固定写死 `top:64px` 压住会话头；拿不到矩形时退回 `top:92px / right:16px`。
  只读测量，不改任何布局。
- **动作条吸底**：`.dsh-ops-sb-actions` 改 `position:sticky; bottom:-12px`，
  面板内容再长也不会把「立即刷新 / 关闭」滚出视野。
- **门控区标注口径**：标题改为「门控 · 宿主视角」，并加说明——
  宿主 `list()` 只带建会话初值，切过预设的会话以客户端投影为准，故计数可能为 0。
- 自检 118 项（新增「面板跟随胶囊定位」「动作条吸底」），全通过。
## 0.1.0-alpha.16

修面板「文字穿透」：面板底色是半透明的，正文透过来和指标叠在一起。

- 根因：`--dsw-specific-menu` 在宿主里是半透明菜单底色，直接用作面板背景时
  页面正文会透上来（alpha.15 截图里 "active / mode" 与正文行叠在一起即此）。
- 改为**不透明表面**：`readSurface()` 只读 `getComputedStyle(document.body).backgroundColor`
  算亮度，浅色给 `#ffffff` / 深色给 `#1f1f24`，以内联 style 挂在面板节点上；
  不写 `documentElement`、不 `setProperty`、不碰任何全局变量。
- 面板底色兜底改为 `background-color:#fff`，阴影加深到 `.28`，加 1px 描边提升层次。
- 自检 115 项（新增「底色不透明」「表面色只读 computedStyle」两项），全通过。
## 0.1.0-alpha.15

面板从骨架升级为**真实只读遥测**（CPU / 内存 / 磁盘 / 负载），并补齐刷新与降级契约。

- 宿主半 `lib/telemetry.js` 重写（原文件早前被一次编码事故写成乱码，本次整份重建）：
  - **CPU**：`os.cpus()` 的 times 增量（`user+nice+sys+irq` / `idle`）算使用率，
    750ms 节流 + 模块级基线；首次无基线返回 `percent: null` 并附说明，
    不编 0；另给每核百分比（≤32 核）、型号、标称频率。
  - **内存**：`os.totalmem()` / `os.freemem()` 得 `usedBytes` / `usedPercent`，
    并给出宿主进程 RSS / heap；Windows 的 freemem 不含 standby cache，
    口径写进 `note`，不做假换算。
  - **磁盘**：`win32` 按盘符 `A:\`–`Z:\` 逐个 `statfsSync`（只取容量元数据，
    不列目录不读内容），使用率按 `df` 口径 `used / (used + avail)`；
    无介质盘符记进 `skipped`，最多报告 12 个挂载点。
  - **负载**：`os.loadavg()` 在 Windows 恒为 `[0,0,0]`，故 `available: false`
    + `values: null` + 说明，标 N/A 而非假 0；POSIX 正常返回 1/5/15m。
  - 四个板块各自 try/catch，单项失败只影响该板块，整体快照永不抛。
- 客户端面板改为渲染真实指标：使用率进度条（≥75% 黄、≥90% 红）、
  每盘「使用率 · 已用/总量」、内存与进程占用、负载 N/A 说明、开机时间与运行时长。
- 刷新契约：**只在面板展开时** 3s 轮询；收起 / 卸载 / 标签页隐藏即停表；
  连续失败 3 次停表；单次请求 4s `AbortController` 超时；
  失败保留上一次有效采样并标「数据陈旧 · HH:MM:SS」，无数据则显示 N/A。
- 自检 `tools/ops-sidebar-verify.ps1` 扩到 **114 项**（新增遥测真数据动态用例
  17 项 + 客户端刷新契约 8 项 + 遥测只读静态断言 13 项），全通过。
- `<dsh-ops-preset 仓库>\tools\ops-verify.ps1` 仍 536/536 通过。
## 0.1.0-alpha.14

修掉胶囊不渲染的最后一环：槽的渲染回调把 props 丢了。

- `conversation.session.header.utilities` 的注册回调原本写成
  `function () { return jsx(OpsPill, {}) }`，把框架传入的 standardProps
  （`sessionId`、`useSessions`、`t`、`renderFactorySlot` 等）整包丢弃，
  组件只拿到空对象，于是 `typeof props.useSessions !== 'function'` 成立
  并静默 `return null` —— `renders` 永远为 0，且看不到任何报错。
- 改为 `function (slotProps) { return jsx(OpsPill, slotProps ?? {}) }`，通传入参。
- 回执佐证：alpha.13 的 `pill-props` 自报为 `propKeys: "", hasUseSessions: false`
  （空 props）；alpha.14 后为 `phase: "pill-first-render", renders: 1, preset: "ops"`。

## 0.1.0-alpha.13

让门控对"投影值形状"和"会话 id 来源"都容错，并加一次性自报。

- `readPreset(values)`：同时认字符串与 `{ ver, seq, val }` 记录两种投影形态。
- `readSessionId(props)`：`sessionId` / `id` 都认。
- 取不到会话 id 时退化为「存在任一 ops 会话」（与宿主 gate 的 any 模式同义），
  仅用于探测；拿到 sessionId 后立刻回到严格单会话判定。
- 新增 `pill-props` 一次性信标：回传实际收到的 prop 名、有无 `useSessions`、
  拿到的 sessionId —— 把"为什么不渲染"变成可读事实。

## 0.1.0-alpha.12

- `/api/state` 的 `presets` 标注来源 `source: "session-store.header"`，并注明
  `SessionStore.list()` 只带建会话初值，切过预设的会话以客户端投影为准。
  这条纠正了先前"没有 ops 会话"的误判。

## 0.1.0-alpha.3

修复"ops 会话里看不到胶囊"的两个真因，并把客户端契约纳入自检。

- **真因一**：alpha.1/alpha.2 的 `package.json` 只有 `dsh.client.platform`，
  客户端 bundle 从未进入 loader 图 —— `resolveMeta()` 在
  `clientExportOf()` 取不到 `exports["./client"]` 时直接 throw，
  而 alpha.1 按"不写 exports"的约束连 `dsh.client` 都没声明，于是被静默跳过。
  现固定为：`"exports": { ".": "./index.js", "./client": "./lib/client.js" }`
  + `"dsh": { "manifestVersion": 1, "client": { "platform": "web" } }`。
  这是 loader 的硬要求，没有第二条等价路径（除退回 tapIndex 手插 DOM）。
- **真因二**：槽注册形状与宿主不一致。改为对齐
  `@deepseek-ai/dsh-client-ui-agent-preset`：
  `register({ name, id, order, registrant, inject: (sessionId) => ({ hooks: { sessions }, sessionId }) }, () => element)`，
  组件通过 props 拿到框架提升的 `useSessions` hook（不再自己 `useSyncExternalStore`）。
  缺少 hook 时静默返回 `null`，不抛错。
- 新增 `tools/check-client-contract.mjs`：用 vm 沙箱加载真实 `lib/client.js`，
  校验 bundle 自注册形态、槽 meta、`inject` 返回值、以及 ops 门控的 6 种反例
  （`standard` / `ptc` / `minimal` / `'ops '` / `'OPS'` / 缺失）全部渲染 `null`。
- 新增 `tools/probe-live.ps1`：重启后一条命令确认「宿主半版本 / bundle 已进图 / 门控判据」。
- 自检从 69 项扩到 72 项，仍全绿；03word 基线未触碰。

## 0.1.0-alpha.2

- 补齐客户端 bundle（`lib/client.js`，`window.__ModuleLoader__` 自注册、单文件无子资源），
  移除 alpha.1 的 `webServer.tapIndex` 手插脚本路线。
- `package.json` 增加 `dsh.client` 与 `exports["./client"]`，同时去掉
  `dsh.bundle.patch`（避免与 profile 手动 insert 双挂触发
  `client-modules: package ... resolves from multiple active Loader sources`）。

## 0.1.0-alpha.1

Spike S1 首个骨架（本地未挂载，未改生产 profile 依赖）。