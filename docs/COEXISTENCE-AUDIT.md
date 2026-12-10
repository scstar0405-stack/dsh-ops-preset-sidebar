# `dsh-ops-preset/sidebar` 共存边界审计与架构定稿（Spike S1）

> 通用化说明：本文是作者本机的一次只读审计记录，其中的盘符路径、profile 内容与进程/端口快照均为**历史现场**，
> 仅作冲突判定的证据，不代表仓库要求；复现时按自己机器的 `<DSH_HOME>` / `<运行时根>` 替换。

- 审计时间：2026-12-10
- 目标宿主：DeepSeek Harness `0.2.2-rc.5`（Web GUI http://127.0.0.1:10964）
- 审计对象（只读）：`<DSH_HOME>\profiles\desktop\node_modules\dsh-better-sidebar`（`0.33.0`）、
  `dsh-ops-preset`（`0.1.1-alpha.8`）、`billion-context`、`dsh-purge`、`dsh-whale-widget`，
  以及 DSH checkout `<DSH 安装目录>\resources\app\dsh\` 的客户端 loader 源码。
- 结论口径：先给「会不会冲突」，再给「怎么避让」，最后给「本 Spike 的形态取舍」。

---

## 0. 结论摘要（先看这一段）

1. **`dsh-better-sidebar` 不会和新插件抢同一个扩展点**——它占的是「右侧栏 pane / 会话头部 / 设置页 / 全屏 overlay」四类槽位；
   本 Spike 不注册任何槽位，改走「宿主半 + `tapIndex` 注入」通道，两者在**挂载点**上零交集。
2. **唯一的真实冲突面是「全局 CSS 变量」与「视觉占地」**：`dsh-better-sidebar` 会往
   `document.documentElement` 写一个全局变量 `--dsh-sidebar-height`。新插件**禁止**复用该变量、禁止写 `documentElement`，
   并且用 Shadow DOM + `position: fixed` 浮层，从而既不改它的变量，也不被它的样式穿透。
3. **`dsh-ops-preset/sidebar` 这个名字在包管理器侧是不合法的**（实测 pnpm 11.28.5：
   `ERR_PNPM_BAD_PACKAGE_JSON: Invalid name: "dsh-ops-preset/sidebar"`），在 loader 侧也不构成客户端 row
   （`exactPackageSpecifier()` 对含 `/` 的非 scope 名返回 `undefined`）。因此它**只能以 file URL 行挂载**，
   并且**永远不会有 React 客户端半边**——这是包名硬约束的直接后果，不是实现偷懒。
4. 因为 `package.json` 不许写 `exports`，而客户端 bundle 的唯一入口是 `exports["./client"]`，
   页面侧的合法通道只剩一条：宿主半 `webServer.tapIndex()` 注入一个同源自绘脚本（`dsh-whale-widget` 在本机就是这么做的，已验证可行）。
5. `ops` 门控：客户端侧读 `projectionValues.agentPreset`，宿主侧读 `ctx.sessions.list()[i].header.agentPreset`；
   本 Spike 把判定放在**宿主半**（页面只读 `gate.active`），非 `ops` 时页面脚本**一个节点都不建、一个定时器都不起**。

---

## 1. 维度一：宿主挂载点 / Slot / 扩展入口

### 1.1 `dsh-better-sidebar` 占用了什么

| 槽位 | 位置 | 用途 |
| --- | --- | --- |
| `conversation.session.header.utilities` | `client.js` 内 `HEADER_ENTRY_ID`，order 20 | 会话头部右侧一组按钮 |
| `shell.overlay` | 同上 id / order | 全屏遮罩层（引用面板、抽屉等） |
| `sidebar.right.tab.guide` | 注册于 `sidebar.right.pane.tab` 之前 | 右侧栏空态引导 |
| `sidebar.right.pane.tab` + `sidebar.right.pane.tab.title` | `key: id`，`inject` 收 `sessionId` | 右侧栏标签页本体 |
| `settings.section` + `settings.section.icon` | — | 设置页独立分区 |

宿主半 `lib/index.js` 另注册 `/sidebar/api*` 路由，并通过 `exports["./client/service"]` 对外暴露 service
（供其他插件往里注册 tab / viewer）。

### 1.2 两个侧边栏会不会互相挤压

- `dsh-better-sidebar` 的宽度由**它自己的 pane 容器**决定，并对 `documentElement` 写 `--dsh-sidebar-height`
  供内部浮层做高度对齐（`client.js` 内唯一一处 `setProperty`）。
- 本 Spike **不注册槽位**，因此不会向右侧栏 pane 里插入第二个 tab 组、不会产生「双 tab 头」，
  也不会参与该 pane 的宽度计算。
- 本 Spike 的面板是 `position: fixed` 浮层（右下角小胶囊），**不占文档流**、不改变任何容器尺寸，
  且在折叠态只有一颗 30px 胶囊。视觉上可能与右侧栏 pane 底部重叠——这是 S1 已知且可接受的取舍，
  见 §7「已知边界」。

### 1.3 结论

挂载点维度**无冲突**。唯一需要纪律的是：新插件**不注册** `sidebar.right.pane.tab` 等槽位，
避免与 `dsh-better-sidebar` 的 `key`/`order` 争位（它的 `key` 是自己生成的 id，撞名概率低，
但「同一 pane 出现两套 tab 组」本身就是布局事故）。

---

## 2. 维度二：全局样式与 CSS 命名空间

### 2.1 `dsh-better-sidebar` 的样式面

- 走 **CSS Modules 打包进 bundle**，样式在 `factory()` 内用 `document.createElement("style")` 注入（约 20 处）。
  类名经过 bundler 哈希，**不会**与他人撞名。
- 对全局**只有一处写入**：`document.documentElement.style.setProperty("--dsh-sidebar-height", height + "px")`。
- 因此它的样式污染面 = `--dsh-sidebar-height` 这一个全局变量 + 它自己注入的 `<style>` 元素。

### 2.2 本 Spike 的隔离策略（三层）

1. **Shadow DOM**：`host.attachShadow({ mode: 'open' })`，面板全部节点与 `<style>` 都活在影子树里，
   宿主页面的选择器（含 `dsh-better-sidebar` 注入的全局样式）**进不去**，反向也出不来。
2. **类名前缀**：影子树内的类名统一 `dsh-ops-sb-` 前缀（`PREFIX` 常量），根节点 id 固定 `dsh-ops-sb-root`，
   即使将来迁出 Shadow DOM 也不会与他人撞名。
3. **零全局写入**：不写 `document.documentElement`、不写任何 CSS 变量、不 `appendChild` 到非自有容器之外，
   与 `dsh-better-sidebar` 的 `--dsh-sidebar-height` **完全不发生关系**（自检脚本对此有断言）。

### 2.3 结论

样式维度**无冲突**，且隔离手段是「结构性」的（影子树），不是靠命名约定赌概率。

---

## 3. 维度三：状态存储与配置键

### 3.1 `dsh-better-sidebar` 的键位（已核对）

- `dsh-sidebar:v1`、`dsh-sidebar:v1:<sessionId>`（会话态）
- `dsh-sidebar:v1:redaction`、`dsh-sidebar:v1:native-sidechat-bindings`、`dsh-sidebar:v1:sidechat-thread`
- `dsh-better-sidebar:quote-refs`、`dsh-better-sidebar:draft:<sessionId>::<path>`
- `dsh-better-sidebar:bottom-toggle`、`dsh-better-sidebar:files`、`dsh-better-sidebar:terminal-bottom`、
  `dsh-better-sidebar:context-diagnostics`
- `dsh-sidebar:refresh-files`（跨插件广播用的自定义事件名）

### 3.2 本 Spike 的键位策略

- **S1 零存储**：不写 `localStorage` / `sessionStorage` / `indexedDB` / cookie。折叠态是内存态，刷新即回默认。
- **预留命名空间**：`dsh-ops-sidebar:v1:*`。S2 若要记忆折叠态/宽度，只允许落在这个前缀下，
  并与 `dsh-sidebar:v1:*`、`dsh-better-sidebar:*` 保持零交集。
- profile 配置键：本 Spike **不声明** `dsh.bundle`、不写 `cordis.patch.yml` 之外的任何 profile 键，
  挂载只用一个独立的 `id: ops-sidebar` 行。

### 3.3 结论

存储维度**无冲突**（S1 根本不写）。

---

## 4. 维度四：快捷键、事件监听与路由/面板拦截

### 4.1 `dsh-better-sidebar` 的监听面（已核对）

- `document.addEventListener("keydown" | "keyup", handler, true)`（capture 阶段，多处：`client.js` 内 4 处注册点）
- `window` 级 keydown、link-intercept、IME guard、提及解析、引用 chip 等。

它在 **capture 阶段**抢键盘，意味着：任何后来者在 `document` 上加同键监听，都可能被它先吃掉；
反过来，若本插件也在 capture 阶段挂全局键，就会影响它的快捷键判定。

### 4.2 本 Spike 的纪律

- **零全局键盘监听**（自检断言：`panel.js` 内不得出现 `keydown|keyup|keypress`）。
- 只在自己的按钮上挂 `click`；不 `preventDefault`、不 `stopPropagation`。
- **路由前缀隔离**：`/dsh-ops-sidebar/panel.js`、`/dsh-ops-sidebar/api/state`，
  与 `dsh-better-sidebar` 的 `/sidebar/api*` 在字符串层面就不同前缀（自检断言：不得出现 `'/sidebar` 前缀）。
  这点很关键——`dsh-better-sidebar` 自己的 patch 注释写过「双挂载会 duplicate prefix route 导致整棵插件树启动失败」，
  说明该宿主对**重复注册同一前缀路由**是硬失败而非警告。
- 不注册 `webserver/index-inject` 以外的任何宿主事件；不拦截、不改写别人的注入表。

### 4.3 结论

事件/路由维度**无冲突**，前提是守住「不碰键盘、不碰别人的路径前缀」。

---

## 5. 维度五：`ops` 门控与共存策略

### 5.1 两个门控数据源

| 侧 | 来源 | 证据 |
| --- | --- | --- |
| 客户端 | `session summary.projectionValues.agentPreset` | `@deepseek-ai/dsh-client-ui-agent-preset/src/client/index.ts:219` |
| 宿主 | `ctx.sessions.list()[i].header.agentPreset` | `@deepseek-ai/dsh-session/src/types.ts:135`、`index.ts:1144/1455/1463` |

`projectionValues.agentPreset` 是**客户端投影**；本 Spike 没有客户端插件上下文（原因见 §6），
所以门控判定统一放在宿主半，页面脚本只消费宿主给出的 `gate.active`。这样判定只有一处，不会出现两侧不一致。

### 5.2 门控语义（`lib/gate.js`）

- `mode: 'session'`：页面自报会话 id（`?session=` 或 `#/s/<id>`）时，**严格按该会话**判定。
  别处存在 ops 会话**不得**点亮当前会话的 UI。
- `mode: 'any'`：拿不到会话 id 时退化为「是否存在 ops 会话」。这是 S1 的兜底语义，已在文档与代码注释中显式标注。
- 失败一律沉默：`SessionStore.list()` 抛错 → 空列表 → `active:false`；`fetch` 失败 → 不建节点、不重试轰炸。

### 5.3 与 `dsh-better-sidebar` 的共存铁律

1. 非 `ops` 会话：**零 DOM、零定时器、零全局监听、零存储写入**。页面脚本在门控不通过时直接 `return`。
2. 会话从 `ops` 切走：下一轮轮询发现 `gate.active !== true` 即 `unmount()`，恢复静默。
3. 绝不读写 `dsh-better-sidebar` 的 DOM/类名/localStorage 键来推断状态（这也是 `dsh-doc` 的明文禁令）。
4. 不做「第二次应用根」：面板是叠加在 `body` 上的一个浮层容器，不替换 app 根、不复制 DSH 布局。

---

## 6. 包名与 loader / 包管理器兼容矩阵（实测）

| 场景 | 结果 | 证据 |
| --- | --- | --- |
| `pnpm` 作为依赖安装 `name: "dsh-ops-preset/sidebar"` | ❌ `ERR_PNPM_BAD_PACKAGE_JSON: Invalid name: "dsh-ops-preset/sidebar"` | pnpm `11.28.5` 实测（`_scratch_pkgname` 探针） |
| loader row `name: 'dsh-ops-preset/sidebar'` | ❌ 不是包根 specifier：`exactPackageSpecifier()` 对含 `/` 的非 `@scope` 名返回 `undefined` | `dsh-client-modules/src/client/manifest.ts:199-205` |
| loader row 解析到客户端 bundle | ❌ 唯一入口是 `exports["./client"]`（`clientExportOf`） | `dsh-client-modules/src/index.ts:203-214`、`906-909` |
| 声明 `dsh.client` 但不写 `exports` | ❌ 直接抛 `declares dsh.client but exports no "./client" bundle` | 同上 |
| loader row `name: 'file:///<PLUGIN_DIR>/index.js'` | ✅ 可解析：pathLike 分支走 `nearestPackage()` 找祖先 `package.json` | `dsh-client-modules/src/index.ts:933-935` |
| 子路径插件（`my-plugins/search` 形态） | ⚠ 不是包、从不读 `package.json`，只能挂 `./<dir>/locale/*.json` 与 `./<dir>/icon` | `dsh-doc/references/host-plugin.md:52` |

**结论**：包名 `dsh-ops-preset/sidebar` 在本 Spike 里是**逻辑身份**（`package.json.name` + 插件 `export name`），
**不是解析入口**。挂载必须用 file URL 行；也因此**永远不会有客户端半边**。

---

## 7. 架构定稿

### 7.1 目录结构（最小可运行）

```
<PLUGIN_DIR>\
├─ package.json                 # name=dsh-ops-preset/sidebar, 0.1.0-alpha.1, 无 exports
├─ index.js                     # 宿主半：路由 + tapIndex 注入 + scoped.effect 清理
├─ lib\
│  ├─ gate.js                   # 纯函数门控（evaluateGate / toRecords），无 I/O
│  ├─ telemetry.js              # 只读快照采集（node:os + statfsSync），无写、无 exec
│  └─ panel.js                  # 页面半：Shadow DOM 浮层，非 ops 时零节点
├─ cordis.patch.yml             # 挂载模板（file URL 行），不自动应用
├─ docs\COEXISTENCE-AUDIT.md    # 本文件
├─ README.md
├─ CHANGELOG.md
└─ tools\ops-sidebar-verify.ps1 # UTF-8 with BOM 自检（静态 + 动态用例）
```

### 7.2 数据流

```
浏览器 → GET /dsh-ops-sidebar/api/state[?session=<id>]
        → 宿主半 collectState() → sessionStore.list() → header.agentPreset
        → { plugin, gate, host, sessions }（只读、无隐私标题）
浏览器 ← JSON；gate.active !== true → 页面不建任何节点
```

### 7.3 只读红线的落地方式

- 只读手段：`node:os` 全字段、`fs.statfsSync`（容量）、`process.uptime()`、`SessionStore.list()`。
- 禁止清单（自检脚本逐条断言）：`child_process`、`fs.write*`、`mkdir/rm/rename`、全局键盘监听、
  `documentElement` 写入、`localStorage` 写入、`focus()`、`--dsh-sidebar-height`。
- 路由侧：仅回环（`127.0.0.1` / `::1` / `::ffff:127.0.0.1`）可访问，非回环 403；只接受 `GET`（面板资源允许 `HEAD`）。

### 7.4 已知边界（S1 明确不解决）

1. **拿不到「当前会话 id」时的门控粒度**：退化为 `any`。升级路径：S2 若允许 `exports["./client"]`，
   直接用 `ctx.sessions` 客户端服务拿 active session，门控即为精确到会话。
2. **视觉占地**：折叠胶囊固定在右下角，可能与 `dsh-better-sidebar` 的右侧栏底部区域重叠。
   S2 若允许客户端半边，应迁到 `sidebar.right.pane.tab` 槽位（与它并列成 tab，而不是叠加浮层）。
3. **无法作为 pnpm 依赖**：升级/回滚靠 `<PLUGIN_DIR>` 目录本身 + file URL 行，不靠 lockfile。
4. **`tapIndex` 是全局变换**：注入的 `<script>` 在**每个**页面加载时都会请求一次
   （同源、defer、~9KB）；门控不通过时这一次请求之后立即结束，无后续动作。

### 7.5 S2 迁移触发条件

一旦「不写 exports」这条红线解除，迁移路径为：`package.json.exports = { "./client": "./lib/client.js" }`
+ `dsh.client = { platform: "web", inject: [...] }`，把 `panel.js` 的渲染逻辑搬进 React 组件，
注册到 `sidebar.right.pane.tab`，用 `cfg.sessions` 做会话级门控。届时 `lib/gate.js` 可原样复用
（它的输入就是 `{id, agentPreset}` 记录）。

## 8. 运行期实证记录（S1 达成）

### 8.1 槽 prop 契约（实测，别再踩）

`conversation.session.header.utilities` 是 `kind: list` / `scope: session` 的槽，
宿主渲染处为 `renderSlot('conversation.session.header.utilities', {})`，
owner props 是空对象；组件要用的 `sessionId` / `useSessions` / `t` /
`renderFactorySlot` 全部由框架以 **standardProps** 合并进注册回调的**第一个入参**。

因此注册回调必须透传：

```js
slots.register({ name: PILL_SLOT, id: 'ops-pill', order: 50, registrant: PKG }, function (slotProps) {
  return jsx(OpsPill, slotProps !== null && typeof slotProps === 'object' ? slotProps : {})
})
```

写成 `function () { return jsx(OpsPill, {}) }` 会丢弃全部 props，组件拿到空对象，
门控取不到 `useSessions` 就静默 `return null` —— 现象是"槽注册成功、`renders` 永远 0、
控制台无任何报错"，极难定位。`pill-props` 信标（`propKeys` / `hasUseSessions`）
就是为这类静默失败准备的自证手段，保留。

### 8.2 客户端改动必须重载页面

客户端 bundle 的 URL 带 `rev`，且随文件内容变化。改了 `lib/client.js` 后：

1. 宿主半重载（禁/启 `include:ops-sidebar`）让 graph 里的 `rev` 翻新；
2. **页面必须重载**（DevTools Console 执行 `location.reload()`，或新建窗口），
   否则 renderer 仍持旧 boot 图，跑的还是上一版 bundle。

`F5` 在桌面宿主里没有绑定 reload，按了无效。判断页面是否真的重载过：
`/dsh-ops-sidebar/api/graph` 的 `probeStats.taps`（`tapIndex` 命中数）与
`/api/report` 的 `boot.bundle.at` 时间戳。

### 8.3 宿主导出形态的一处坑

`SessionStore.list()` 的 `session.header.agentPreset` 只是**建会话时的初值**；
切换预设后只有投影（`session_projcache/sessions/session-*.json` 里的
`agentPreset: { ver, seq, val }`）会更新。所以宿主侧 `/api/state` 的 `presets`
统计可能与实际不符——门控裁决权在客户端投影，宿主统计仅作诊断，
已加 `source: "session-store.header"` 标注。

### 8.4 达成回执

```
boot.bundle = { phase: "pill-first-render", loaded: true, registered: true,
                renders: 1, preset: "ops",
                slot: "conversation.session.header.utilities" }
```

ops 会话（`agentPreset = ops`）头部右侧出现 `OPS` 胶囊；standard 会话下
该组件不渲染任何 DOM（`renders` 不增长）。
## 9. S2：真实遥测接入后的边界复核（alpha.15）

| 维度 | 结论 |
| --- | --- |
| 宿主挂载点 | 不变：仅 `conversation.session.header.utilities` 一个 list 槽 + 3 个只读同源端点；`dsh-better-sidebar` 的侧栏/折叠/宽度逻辑完全不受影响 |
| 全局样式 | 仍全部 `dsh-ops-sb-` 前缀，只读 `--dsw-*` 变量做回退，不写 `documentElement`、不碰 `--dsh-sidebar-height` |
| 存储键 | 零占用：轮询状态只在组件内存，不落 `localStorage`/`indexedDB` |
| 快捷键 / 事件 | 无全局 `keydown`；新增的只有组件自身的 `setInterval` 与 `visibilitychange` 读取（`document.hidden`），随展开生命周期创建/清理 |
| 读取成本 | CPU 采样 750ms 节流并复用缓存；页面隐藏或面板收起时不采样；磁盘逐盘 `statfsSync` 只取容量元数据（微秒级），最多 12 个挂载点 |
| 门控 | 未变：`projectionValues.agentPreset === 'ops'`，非 ops 会话零 DOM 零定时器 |

失败降级：四个板块各自 `try/catch`，单项失败只让该板块显示 `N/A`；页面侧保留上一次有效采样并标注「数据陈旧」。

## 9. P1 运行期约束（alpha.18）

| 关注点 | 结论 |
| --- | --- |
| 趋势数据落点 | 只在 `lib/telemetry.js` 的模块级 `series` 数组里，上限 60 点；不写文件、不进 `localStorage` |
| 入队条件 | 仅当 `cpu.cached !== true`（即真的算出了新使用率），避免同一次采样被重复画点 |
| 序列对齐 | `at/cpu/mem` 与 `disks[].values` 长度恒等于 `count`，缺失点用 `null` 而不是 0 |
| 在场表 | 宿主内存 `Map` + `PRESENCE_TTL_MS = 45000`；只存 `{ preset, at }`，只回 id 与计数，不回标题 |
| 上报频率 | ops 会话每 15s 一次；页面隐藏跳过、可见补发、卸载停表；**非 ops 会话零请求** |
| 键盘 | 仅面板 `<section onKeyDown>` 处理 `Esc`，不动全局；无 `.focus()`，不抢焦点 |
| 样式 | 新增 `dsh-ops-sb-spark` / `-cores` / `-core` / `:focus-visible` 全部带前缀，不碰 `--dsh-sidebar-height` |

**与 `dsh-better-sidebar` 的交互**：两者都不注册全局键盘监听，也不抢占 `conversation.session.header.utilities`
的排他权（list 槽，双方各自一个 id）；本插件新增的计时器只在 ops 会话 + 面板展开/胶囊挂载时存在，
`better-sidebar` 的折叠状态、`localStorage` 键、CSS 变量均未被读写。
## 10. 运行期故障档案（alpha.23 → alpha.26）

这一节只记**真正在界面里炸过**的问题，以及现在拦住它们的机制。判断标准：有现场证据、能复现、修完有断言兜着。
不是"可能的风险"，是"已经发生过的事故"。

### 10.1 胶囊不渲染：`register` 的 render 回调丢掉了入参（alpha.23）

- **现场**：bundle 起来了（beacon `loaded/registered` 均 true），槽注册成功，但 `renders = 0`。
- **定位手段**：alpha.13 加了一次性 `pill-props` 自报，回传 `propKeys: ""`、`hasUseSessions: false`
  —— 组件收到的是**空 props**，门控读不到 `useSessions`，于是静默 `return null`，全程无报错。
- **根因**：`slots.register(options, render)` 的 render 首参是框架合成的 standardProps
  （`sessionId` / `useSessions` / `t` / `renderFactorySlot` 等）。原写法 `function () { return jsx(OpsPill, {}) }`
  把入参丢了。
- **修复**：`function (slotProps) { return jsx(OpsPill, slotProps ?? {}) }`，并保留
  `readPreset()` 兼容字符串与 `{ ver, seq, val }` 两种投影形态。
- **教训**：槽位组件"静默不渲染"时，先怀疑 props 没进来，而不是门控条件写错。
  `renders` 与 `registered` 必须分开计量 —— 注册成功不等于渲染成功。

### 10.2 点击胶囊即消失：变量名覆盖同名函数（alpha.25 → alpha.26）

- **现场**：点开胶囊后胶囊本身消失。beacon 回传 `phase: "boundary"`、
  `hint: "boundary: diskSeries is not a function"`、`renders = 3495`。
- **根因**：新增磁盘告警循环写了 `var diskSeries = diskSeriesList[i]`，与面板内既有的
  `function diskSeries(mount)` 同名；`var` 赋值在运行时把函数覆盖成对象，
  磁盘 sparkline 调 `diskSeries(mount)` 时抛 `TypeError`，异常冒到外壳错误边界，子树被卸载。
- **修复**：循环变量改名 `diskSeriesEntry`；函数保持原名原语义。
- **防复发**：`tools/probe-shadow.mjs` 按缩进档扫描 `function NAME(` 与同层 `var NAME =` 是否撞名，
  输出 `{ ok, shadows[] }`，作为独立断言接进自检。探针自身有反向样本自验
  （对"同层 var 覆盖同名函数"必须返回 `ok:false`），避免它变成永远通过的摆设。

### 10.3 由此固化的两条工程规则

1. **命名隔离**：`dsh-ops-sb-` 前缀管的是 CSS；JS 侧的隔离靠"变量名不得与同层函数名相同"，
   由 `probe-shadow.mjs` 机械检查，不靠自觉。
2. **错误可见**：客户端半必须把异常路径回传到宿主（beacon 的 `phase` / `hint`），
   否则"胶囊消失"这类症状在 DevTools 里翻半天也定位不到根因。
   探针本身也必须有独立入口，不能只活在被测量对象内部。