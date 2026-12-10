/**
 * dsh-ops-preset/sidebar — 客户端半边（client bundle）。
 *
 * 形态：单文件、`window.__ModuleLoader__.load` 自注册，无任何 chunk 子资源。
 * 因此 `/plugins` combo 路由只用到 query 串（`comboReference` 去前导斜杠），
 * 包名里的 `/` 不会进入 path 段 —— 这是斜杠包名能被 loader 接受的前提，
 * 详见 docs/COEXISTENCE-AUDIT.md 第 6 节。
 *
 * 门控（唯一激活条件，零副作用）：
 *   sessions 快照 -> byId[sessionId].projectionValues.agentPreset === 'ops'
 * 数据源与宿主 `dsh-client-ui-agent-preset` 的 AgentPresetLabel 完全一致；
 * 非 ops 会话直接 `return null`，不渲染任何 DOM、不注册监听、不抢焦点。
 *
 * 刷新策略（S2）：
 *   - 只有面板**展开**时才轮询，间隔 3s；
 *   - 面板收起 / 组件卸载 / 标签页隐藏时立刻停表，绝不空转；
 *   - 单次请求失败不抛异常，保留上一次有效采样并标注"数据陈旧"。
 *
 * 只读契约：页面侧只 GET 同源的 /dsh-ops-sidebar/api/state，
 * 不写 localStorage、不改任何宿主状态。
 */
;(function () {
  if (typeof window === 'undefined' || window.__ModuleLoader__ === undefined) return

  window.__ModuleLoader__.load({
    id: 'dsh-ops-preset/sidebar',
    factory: function (require) {
      var module = { exports: {} }
      var exports = module.exports

      // 载入面包屑：DevTools 里 `window.__DSH_OPS_SIDEBAR__` 可一眼看出 bundle 是否真的被加载。
      var TRACE = (window.__DSH_OPS_SIDEBAR__ = { loaded: true, registered: false, renders: 0, probed: false, hint: '' })
      try {
        console.debug('[dsh-ops-sidebar] bundle loaded')
      } catch (error) {
        /* 控制台不可用 */
      }

      /**
       * 载入自检信标：把「bundle 真的执行了 / 槽真的注册了 / 胶囊真的渲染了」
       * 回传给宿主半的只读上报槽（复用 /api/report，不新增端点、不写盘）。
       * 任何异常都必须静默 —— 信标绝不能影响渲染。
       */
      function beacon(phase, extra) {
        try {
          var body = {
            source: 'bundle',
            phase: phase,
            loaded: true,
            registered: TRACE.registered === true,
            renders: TRACE.renders,
            hint: TRACE.hint || '',
            slot: PILL_SLOT,
            clientVersion: CLIENT_VERSION,
            path: (typeof location !== 'undefined' && location ? location.pathname : '') || '',
          }
          if (extra && typeof extra === 'object') {
            for (var key in extra) {
              if (Object.prototype.hasOwnProperty.call(extra, key)) body[key] = extra[key]
            }
          }
          if (typeof fetch !== 'function') return
          fetch('/dsh-ops-sidebar/api/report', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            credentials: 'same-origin',
            cache: 'no-store',
            body: JSON.stringify(body),
          }).catch(function () {
            /* 上报失败不影响功能 */
          })
        } catch (error) {
          /* 同上 */
        }
      }


      /**
       * 在场上报：告诉宿主「我现在这个会话是 ops」。
       * 只发 sessionId 与 preset，不发标题、不发内容；失败静默。
       */
      function sendPresence(sessionId, preset) {
        try {
          if (typeof fetch !== 'function') return
          fetch('/dsh-ops-sidebar/api/report', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            credentials: 'same-origin',
            cache: 'no-store',
            body: JSON.stringify({
              source: 'presence',
              sessionId: typeof sessionId === 'string' ? sessionId : '',
              preset: typeof preset === 'string' ? preset : '',
            }),
          }).catch(function () {
            /* 上报失败不影响渲染 */
          })
        } catch (error) {
          /* 同上 */
        }
      }

      beacon('bundle')

      var react = require('react')
      var jsxRuntime = require('react/jsx-runtime')
      var reactDom = require('react-dom')

      var jsx = jsxRuntime.jsx
      var jsxs = jsxRuntime.jsxs
      var Fragment = react.Fragment

      /** 客户端 bundle 版本（与 package.json 对齐，供信标自报，便于确认页面加载的是新包）。 */
      var CLIENT_VERSION = '0.1.0-rc1'
      /** 视为 ops 的 preset id（与服务端 lib/gate.js 的 OPS_PRESET_ID 一致）。 */
      var OPS_PRESET_ID = 'ops'
      /** 挂载点：会话头右侧的 list 槽（multi-provider 安全，非 single）。 */
      var PILL_SLOT = 'conversation.session.header.utilities'
      /** 服务端只读快照。 */
      var STATE_URL = '/dsh-ops-sidebar/api/state'
      /** 样式表标签 id（幂等注入）。 */
      var CSS_TAG_ID = 'dsh-ops-preset/sidebar/pill.css'
      /** 面板展开时的刷新间隔（毫秒）；收起即停。 */
      var POLL_MS = 3000
      /** 连续失败多少轮后停止自动刷新（防止后端挂掉时无限请求）。 */
      // 单次抓取超时（与面板共享同一条请求流）。
      var FETCH_TIMEOUT_MS = 4000
      var MAX_CONSECUTIVE_FAILURES = 3
      /** 对比模式的基线窗口（固定两条，够看"瞬时 vs 缓慢"，不做可配置）。 */
      var COMPARE_KEYS = ['1m', '5m']
      /** 持续高负载判定：连续 N 个采样都 ≥ 阈值才算，单点尖峰不算。 */
      var SUSTAINED_ALERT_PERCENT = 90
      var SUSTAINED_ALERT_SAMPLES = 3
      var SUSTAINED_ALERT_MAX_GAP_MS = 15000
      /** 内存/磁盘比 CPU 更"粘"：阈值更高，但同样是连续采样才算，避免一次抖动就报。 */
      var SUSTAINED_MEM_PERCENT = 95
      var SUSTAINED_DISK_PERCENT = 95
      /** 面板最多同时挂几条告警；超出的折成一行"还有 N 条"，不铺满屏。 */
      var ALERT_MAX_ROWS = 3
      /** 在场心跳间隔（毫秒）：仅在 ops 会话里跑，页面隐藏时不发。 */
      var PRESENCE_INTERVAL_MS = 15000

      var CSS = [
        '.dsh-ops-sb-root{display:inline-flex;align-items:center;position:relative;flex:none}',
        '.dsh-ops-sb-pill{display:inline-flex;align-items:center;gap:6px;height:22px;padding:0 9px;border-radius:999px;',
        'border:1px solid var(--dsw-alias-border-l2,#e3e3ea);background:var(--dsw-alias-interactive-bg-hover,#f4f4f7);',
        'color:var(--dsw-alias-label-secondary,#5b5b66);font:500 11px/1 var(--dsw-font-family,system-ui);',
        'letter-spacing:.02em;cursor:pointer;white-space:nowrap}',
        '.dsh-ops-sb-pill[aria-expanded="true"]{background:var(--dsw-alias-interactive-bg-hover-solid,#e9e9f2);',
        'color:var(--dsw-alias-label-primary,#1f1f27)}',
        '.dsh-ops-sb-dot{width:6px;height:6px;border-radius:50%;background:#2ea043;flex:none}',
        '.dsh-ops-sb-dot[data-level="warn"]{background:#d29922}',
        '.dsh-ops-sb-dot[data-level="crit"]{background:#d1242f}',
        '.dsh-ops-sb-pillval{font-variant-numeric:tabular-nums;opacity:.8;letter-spacing:0}',
        '.dsh-ops-sb-pillval.is-stale{opacity:.4}',
        '.dsh-ops-sb-pillsum{display:inline-flex;align-items:center;gap:4px;min-width:0;overflow:hidden;white-space:nowrap}',
        '.dsh-ops-sb-pillsum.is-stale{opacity:.45}',
        '.dsh-ops-sb-pillmet{display:inline-flex;align-items:center;gap:2px}',
        '.dsh-ops-sb-pillmetlabel{opacity:.6}',
        '.dsh-ops-sb-pillsep{opacity:.32}',
        '@media (max-width:900px){.dsh-ops-sb-pillmetlabel{display:none}.dsh-ops-sb-pillsep{opacity:.5}}',
        '.dsh-ops-sb-panel{position:fixed;top:92px;right:16px;z-index:1200;width:300px;box-sizing:border-box;',
        'padding:12px;border-radius:12px;background-color:#fff;',
        'color:var(--dsw-alias-label-secondary,#5b5b66);box-shadow:0 10px 28px rgba(0,0,0,.28);',
        'font:400 12px/1.55 var(--dsw-font-family,system-ui);max-height:70vh;overflow:auto}',
        '.dsh-ops-sb-head{display:flex;align-items:center;gap:8px;margin-bottom:8px;',
        'color:var(--dsw-alias-label-primary,#1f1f27);font-weight:600}',
        '.dsh-ops-sb-tag{margin-left:auto;font-size:10px;font-weight:500;padding:1px 6px;border-radius:999px;',
        'background:rgba(46,160,67,.14);color:#1a7f37}',
        '.dsh-ops-sb-row{display:flex;justify-content:space-between;gap:12px;padding:2px 0}',
        '.dsh-ops-sb-row>dt{color:var(--dsw-alias-label-tertiary,#8b8b96);margin:0}',
        '.dsh-ops-sb-row>dd{margin:0;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-primary,#1f1f27)}',
        '.dsh-ops-sb-sec{margin:10px 0 2px;font-size:10px;letter-spacing:.08em;text-transform:uppercase;',
        'color:var(--dsw-alias-label-tertiary,#8b8b96)}',
        '.dsh-ops-sb-bar{height:4px;border-radius:2px;background:rgba(0,0,0,.08);overflow:hidden;margin:3px 0 5px}',
        '.dsh-ops-sb-bar>i{display:block;height:100%;border-radius:2px;background:#2ea043;transition:width .25s ease}',
        '.dsh-ops-sb-bar[data-level="warn"]>i{background:#d29922}',
        '.dsh-ops-sb-bar[data-level="crit"]>i{background:#d1242f}',
        '.dsh-ops-sb-mount{display:flex;align-items:center;justify-content:space-between;gap:8px;font-variant-numeric:tabular-nums}',
        '.dsh-ops-sb-na{color:var(--dsw-alias-label-tertiary,#8b8b96);font-style:normal}',
        '.dsh-ops-sb-note{margin-top:4px;font-size:10px;line-height:1.45;color:var(--dsw-alias-label-tertiary,#8b8b96)}',
        '.dsh-ops-sb-actions{display:flex;gap:8px;margin-top:10px;position:sticky;bottom:-12px;padding:8px 0 4px;background:inherit}',
        '.dsh-ops-sb-btn{flex:1;height:26px;border-radius:8px;cursor:pointer;',
        'border:1px solid var(--dsw-alias-border-l2,#e3e3ea);background:transparent;',
        'color:inherit;font:500 12px/1 inherit}',
        '.dsh-ops-sb-btn:hover{background:var(--dsw-alias-interactive-bg-hover,#f4f4f7)}',
        '.dsh-ops-sb-err{margin-top:8px;color:#d1242f;font-size:11px}',
        '.dsh-ops-sb-stale{color:#9a6700}',
        '.dsh-ops-sb-sparkwrap{position:relative;margin:3px 0 4px}',
        '.dsh-ops-sb-spark{display:block;width:100%;height:26px;overflow:visible}',
        '.dsh-ops-sb-mk{stroke:none}',
        '.dsh-ops-sb-mk--peak{fill:#a371f7}',
        '.dsh-ops-sb-mk--jump{fill:#d1242f;opacity:.9}',
        '.dsh-ops-sb-winrow{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin:2px 0 6px;font-size:11px;opacity:.85}',
        '.dsh-ops-sb-winlabel{opacity:.75}',
        '.dsh-ops-sb-winbtns{display:inline-flex;border:1px solid rgba(127,127,127,.35);border-radius:5px;overflow:hidden}',
        '.dsh-ops-sb-winbtn{appearance:none;border:0;background:transparent;color:inherit;font:inherit;padding:1px 7px;cursor:pointer}',
        '.dsh-ops-sb-winbtn.is-active{background:rgba(46,160,67,.18);font-weight:600}',
        '.dsh-ops-sb-wincover{opacity:.7}',
        '.dsh-ops-sb-winbtn--cmp{margin-left:1px;border-left:1px solid rgba(127,127,127,.35)}',
        '.dsh-ops-sb-alert{margin:4px 0 6px;padding:4px 7px;border-radius:4px;font-size:11px;line-height:1.45;',
        'border:1px solid rgba(210,36,47,.45);background:rgba(210,36,47,.1);color:#d1242f}',
        '.dsh-ops-sb-alert__row + .dsh-ops-sb-alert__row{margin-top:2px}',
        '.dsh-ops-sb-alert__more{opacity:.72}',
        '.dsh-ops-sb-spark .dsh-ops-sb-spark-overlay{fill:none;stroke:rgba(127,127,127,.6);stroke-width:.9;',
        'stroke-dasharray:3 2;vector-effect:non-scaling-stroke;opacity:.8}',
        '.dsh-ops-sb-spark path{fill:rgba(46,160,67,.12);stroke:none}',
        '.dsh-ops-sb-spark polyline{fill:none;stroke:#2ea043;stroke-width:1.4;vector-effect:non-scaling-stroke;',
        'stroke-linejoin:round;stroke-linecap:round}',
        '.dsh-ops-sb-spark .dsh-ops-sb-spark-base{stroke:rgba(127,127,127,.35);stroke-width:.5;stroke-dasharray:2 2}',
        '.dsh-ops-sb-spark--mini{height:16px}',
        '.dsh-ops-sb-sparkwrap--inline{flex:1 1 auto;min-width:36px;max-width:110px;margin:0}',
        '.dsh-ops-sb-spark[data-level="warn"] polyline{stroke:#d29922}',
        '.dsh-ops-sb-spark[data-level="warn"] path{fill:rgba(210,153,34,.14)}',
        '.dsh-ops-sb-spark[data-level="crit"] polyline{stroke:#d1242f}',
        '.dsh-ops-sb-spark[data-level="crit"] path{fill:rgba(209,36,47,.14)}',
        '.dsh-ops-sb-mountname{min-width:28px;white-space:nowrap}',
        '.dsh-ops-sb-mountval{white-space:nowrap;font-variant-numeric:tabular-nums}',
        '.dsh-ops-sb-sparkmeta{display:flex;justify-content:flex-end;font-size:10px;font-variant-numeric:tabular-nums;',
        'color:var(--dsw-alias-label-tertiary,#8b8b96);margin-top:1px;line-height:1.3}',
        '.dsh-ops-sb-spark-empty{height:26px;display:flex;align-items:center;margin:2px 0 4px;font-size:10px;',
        'color:var(--dsw-alias-label-tertiary,#8b8b96)}',
        '.dsh-ops-sb-cores{display:flex;flex-wrap:wrap;gap:2px;margin:4px 0 6px}',
        '.dsh-ops-sb-core{width:9px;height:9px;border-radius:2px;background:#2ea043;opacity:.9}',
        '.dsh-ops-sb-btn:focus-visible,.dsh-ops-sb-pill:focus-visible{outline:2px solid #2f80ed;outline-offset:2px}',
        '.dsh-ops-sb-panel:focus{outline:none}',
      ].join('')

      /** 幂等注入样式：同一文档里只挂一次，且带专属 data-plugin 便于排查。 */
      function installCss() {
        if (typeof document === 'undefined') return
        var selector = 'style[data-plugin-css="' + CSS_TAG_ID + '"]'
        if (document.querySelector(selector) !== null) return
        var tag = document.createElement('style')
        tag.dataset.plugin = 'dsh-ops-preset/sidebar'
        tag.dataset.pluginCss = CSS_TAG_ID
        tag.textContent = CSS
        document.head.appendChild(tag)
      }

      /**
       * 面板底色：宿主菜单变量是半透明的（会透出正文，见 alpha.15 截图），
       * 这里按宿主 body 的实际底色算一个不透明表面色，只读 computedStyle，不写全局样式。
       */
      function readSurface() {
        var light = { background: '#ffffff', color: '#1f1f27', border: 'rgba(0,0,0,.14)' }
        try {
          if (typeof getComputedStyle !== 'function' || typeof document === 'undefined' || !document.body) return light
          var raw = getComputedStyle(document.body).backgroundColor || ''
          var match = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(raw)
          if (match === null) return light
          var r = Number(match[1])
          var g = Number(match[2])
          var b = Number(match[3])
          var luma = (0.299 * r + 0.587 * g + 0.114 * b) / 255
          if (luma < 0.45) return { background: '#1f1f24', color: '#ececf1', border: 'rgba(255,255,255,.16)' }
          return light
        } catch (error) {
          return light
        }
      }
      /**
       * 面板落点：读胶囊按钮的实测矩形，贴着它右对齐向下展开；
       * 拿不到矩形就退回 CSS 默认的 top:92px / right:16px。
       * 只用 getBoundingClientRect（只读），不改任何布局。
       */
      function readAnchor(element) {
        var fallback = { top: 92, right: 16 }
        try {
          if (!element || typeof element.getBoundingClientRect !== 'function') return fallback
          var rect = element.getBoundingClientRect()
          if (rect === null || typeof rect !== 'object') return fallback
          var viewportRight = typeof window !== 'undefined' && window.innerWidth ? window.innerWidth : 0
          var top = Math.round(rect.bottom + 8)
          var right = viewportRight > 0 ? Math.max(8, Math.round(viewportRight - rect.right)) : 16
          if (!Number.isFinite(top) || !Number.isFinite(right)) return fallback
          return { top: top, right: right }
        } catch (error) {
          return fallback
        }
      }
      function bytesText(value) {
        if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return 'N/A'
        var units = ['B', 'K', 'M', 'G', 'T']
        var n = value
        var i = 0
        while (n >= 1024 && i < units.length - 1) {
          n = n / 1024
          i += 1
        }
        return (i === 0 ? String(Math.round(n)) : n.toFixed(1)) + units[i]
      }

      function percentText(value) {
        if (typeof value !== 'number' || !Number.isFinite(value)) return 'N/A'
        return value.toFixed(1) + '%'
      }

      function clockText(ms) {
        if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return 'N/A'
        try {
          return new Date(ms).toLocaleTimeString('zh-CN', { hour12: false })
        } catch (error) {
          return 'N/A'
        }
      }

      function durationText(seconds) {
        if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return 'N/A'
        var total = Math.round(seconds)
        var days = Math.floor(total / 86400)
        var hours = Math.floor((total % 86400) / 3600)
        var minutes = Math.floor((total % 3600) / 60)
        if (days > 0) return days + 'd ' + hours + 'h'
        if (hours > 0) return hours + 'h ' + minutes + 'm'
        return minutes + 'm'
      }


      /** 胶囊用的紧凑百分比：整数，缺数据仍走 N/A 而非 0%。 */
      function pillPercent(value) {
        if (typeof value !== 'number' || !Number.isFinite(value)) return 'N/A'
        return Math.round(value) + '%'
      }

      /**
       * 从快照里取某个盘符的使用率（胶囊与面板共用同一降级口径）。
       * 盘符缺失、disk.available=false、usedPercent 非有限值，一律返回 null → 显示 N/A。
       */
      function mountUsedPercent(data, letter) {
        if (data === null || typeof data !== 'object') return null
        var disks = data.disks
        if (disks === null || typeof disks !== 'object' || disks.available !== true) return null
        var mounts = disks.mounts
        if (!Array.isArray(mounts)) return null
        var prefix = String(letter).toUpperCase() + ':'
        for (var index = 0; index < mounts.length; index += 1) {
          var entry = mounts[index]
          if (entry === null || typeof entry !== 'object') continue
          var mountName = typeof entry.mount === 'string' ? entry.mount.toUpperCase() : ''
          if (mountName.indexOf(prefix) === 0 && Number.isFinite(entry.usedPercent)) return entry.usedPercent
        }
        return null
      }

      /** 多个读数的最高告警档：胶囊圆点用「最差的一项」着色，避免 CPU 绿而磁盘红却显示绿灯。 */
      function worstLevel() {
        var rank = { ok: 0, warn: 1, crit: 2 }
        var worst = 'ok'
        for (var index = 0; index < arguments.length; index += 1) {
          var level = levelOf(arguments[index])
          if (rank[level] > rank[worst]) worst = level
        }
        return worst
      }

      /** 胶囊里的单项读数：标签 + 数值；窄屏由 CSS 隐藏标签，只留数值。 */
      function pillMetric(key, label, value) {
        return jsxs(
          'span',
          {
            className: 'dsh-ops-sb-pillmet',
            children: [
              jsx('span', { className: 'dsh-ops-sb-pillmetlabel', children: label }),
              jsx('span', { className: 'dsh-ops-sb-pillmetval', children: pillPercent(value) }),
            ],
          },
          'met-' + key,
        )
      }

      function levelOf(percent) {
        if (typeof percent !== 'number' || !Number.isFinite(percent)) return 'ok'
        if (percent >= 90) return 'crit'
        if (percent >= 75) return 'warn'
        return 'ok'
      }

      function Row(props) {
        return jsxs('div', {
          className: 'dsh-ops-sb-row',
          children: [jsx('dt', { children: props.label }), jsx('dd', { children: props.value })],
        })
      }

      function Bar(props) {
        var percent = typeof props.percent === 'number' && Number.isFinite(props.percent) ? props.percent : null
        if (percent === null) {
          return jsx('div', { className: 'dsh-ops-sb-bar', children: jsx('i', { style: { width: '0%' } }) })
        }
        var width = Math.max(0, Math.min(100, percent))
        return jsx('div', {
          className: 'dsh-ops-sb-bar',
          'data-level': levelOf(percent),
          children: jsx('i', { style: { width: width.toFixed(1) + '%' } }),
        })
      }

      /** 时间窗口选项：1m / 5m / 15m。纯组件态，不写 localStorage。 */
      var WINDOW_OPTIONS = [
        { key: '1m', label: '1m', ms: 60 * 1000 },
        { key: '5m', label: '5m', ms: 5 * 60 * 1000 },
        { key: '15m', label: '15m', ms: 15 * 60 * 1000 },
      ]

      /** 默认窗口。 */
      var DEFAULT_WINDOW = '1m'

      /** 突变判定下限：相邻两点至少要差这么多百分点才算"跳"。 */
      var JUMP_MIN_PERCENT = 2.5

      /** 突变判定相对阈值：差值达到窗口振幅的这个比例也算跳。 */
      var JUMP_RANGE_RATIO = 0.35

      /** 相邻两点的时间间隔超出这个区间就不参与突变判断（丢包 / 回退 / 过密）。 */
      var JUMP_MIN_GAP_MS = 400
      var JUMP_MAX_GAP_MS = 15000

      /** `HH:MM:SS`（本地时区），只用来做标记的时间提示。 */
      function clockText(stamp) {
        if (typeof stamp !== 'number' || !Number.isFinite(stamp)) return '--:--:--'
        try {
          var date = new Date(stamp)
          return (
            String(date.getHours()).padStart(2, '0') +
            ':' +
            String(date.getMinutes()).padStart(2, '0') +
            ':' +
            String(date.getSeconds()).padStart(2, '0')
          )
        } catch (error) {
          return '--:--:--'
        }
      }

      /** 把毫秒说成人话：42s / 3m10s / 15m。 */
      function durationText(ms) {
        if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return '0s'
        var seconds = Math.round(ms / 1000)
        if (seconds < 60) return String(seconds) + 's'
        var minutes = Math.floor(seconds / 60)
        var rest = seconds % 60
        return rest === 0 ? String(minutes) + 'm' : String(minutes) + 'm' + String(rest) + 's'
      }

      /**
       * 窗口内找峰值与突变点。
       *
       * 保守原则：宁少不滥。
       *   - 非有限值（N/A）直接跳过；
       *   - 时间戳缺失 / 回退 / 间隔 <400ms 或 >15s 的相邻对**不参与**突变判断
         （抽稀后间隔本来就会变大，回退说明时钟被改过）；
       *   - 突变阈值 = max(2.5 个百分点, 窗口振幅 × 35%)，且只留最显著的 3 处；
       *   - 峰值是窗口内最大有效值（并列取更早的那个，避免"峰值在右边界"的假象）。
       */
      /**
       * 通用"连续越线"判定：连续 samples 个采样都 ≥ threshold 才算命中。
       * - 非有限值（null / undefined / NaN）直接断档，绝不把缺口当 0 或当高点；
       * - 相邻采样间隔 > maxGapMs 视为断档（页面隐藏、采样器停摆都会留下这种空洞）；
       * - 只看"最近一次"命中：返回 { samples, seconds, peak }，无命中返回 null。
       */
      function sustainedRun(values, ats, threshold, samples, maxGapMs) {
        if (!Array.isArray(values) || values.length === 0) return null
        var list = Array.isArray(ats) ? ats : []
        var runStart = -1
        var runCount = 0
        var hit = null
        var need = typeof samples === 'number' && samples > 0 ? samples : 1
        for (var index = 0; index < values.length; index += 1) {
          var value = values[index]
          var high = typeof value === 'number' && Number.isFinite(value) && value >= threshold
          if (high !== true) {
            runStart = -1
            runCount = 0
            continue
          }
          var continuous = runStart >= 0
          if (continuous && index > 0) {
            var prevAt = list[index - 1]
            var thisAt = list[index]
            if (typeof prevAt === 'number' && typeof thisAt === 'number' && thisAt - prevAt > maxGapMs) {
              continuous = false
            }
          }
          if (continuous !== true) {
            runStart = index
            runCount = 1
          } else {
            runCount += 1
          }
          if (runCount >= need) {
            var startAt = list[runStart]
            var endAt = list[index]
            var seconds =
              typeof startAt === 'number' && typeof endAt === 'number' && endAt >= startAt
                ? Math.round((endAt - startAt) / 1000)
                : null
            hit = { samples: runCount, seconds: seconds, peak: value }
          }
        }
        return hit
      }

      function detectMarkers(values, ats) {
        var points = []
        var length = Array.isArray(values) ? values.length : 0
        for (var index = 0; index < length; index += 1) {
          var value = values[index]
          if (typeof value !== 'number' || !Number.isFinite(value)) continue
          var stamp = Array.isArray(ats) ? ats[index] : undefined
          points.push({ index: index, value: value, at: typeof stamp === 'number' && Number.isFinite(stamp) ? stamp : null })
        }
        if (points.length < 2) return { peak: null, jumps: [], maxJump: null, threshold: 0 }

        var min = points[0].value
        var max = points[0].value
        var peak = points[0]
        for (var cursor = 1; cursor < points.length; cursor += 1) {
          var current = points[cursor]
          if (current.value > max) {
            max = current.value
            peak = current
          }
          if (current.value < min) min = current.value
        }

        var threshold = Math.max(JUMP_MIN_PERCENT, (max - min) * JUMP_RANGE_RATIO)
        var jumps = []
        for (var pair = 1; pair < points.length; pair += 1) {
          var before = points[pair - 1]
          var after = points[pair]
          if (before.at === null || after.at === null) continue
          var gap = after.at - before.at
          if (gap < JUMP_MIN_GAP_MS || gap > JUMP_MAX_GAP_MS) continue
          var delta = after.value - before.value
          if (Math.abs(delta) < threshold) continue
          jumps.push({ index: after.index, from: before.index, value: after.value, delta: delta, at: after.at })
        }
        jumps.sort(function (left, right) {
          return Math.abs(right.delta) - Math.abs(left.delta)
        })
        var top = jumps.slice(0, 3)
        top.sort(function (left, right) {
          return left.index - right.index
        })
        return { peak: peak, jumps: top, maxJump: jumps.length > 0 ? jumps[0] : null, threshold: threshold }
      }
      /**
       * 迷你折线：横轴按**真实时间戳**比例映射，纵轴按本次数据窗口自适应。
       *
       *   x = (at[i] - at[0]) / (at[n-1] - at[0]) * 60
       *
       * 采样间隔抖动（面板 3s 轮询 + 宿主 2s 常驻采样混在一起）时，按下标排会把
       * 不等间隔的点画成等间隔，横轴就在说谎；按时间映射才对得上"什么时候高过"。
       * 时间戳缺失、长度不齐、分母为 0 时退回下标映射，不抛错。
       *
       * 纵轴固定 0–100 会把 12%–22% 的波动压成直线，故按数据窗口自适应，
       * 并把窗口写在图下小字里，避免被误读成绝对值曲线。
       * 颜色按窗口末端值与条形阈值对齐：≥90% 红、≥75% 黄、其余绿。
       */
      function Sparkline(props) {
        var values = Array.isArray(props.values) ? props.values : []
        var ats = Array.isArray(props.at) ? props.at : []
        var compact = props.variant === 'inline'
        var finite = []
        for (var i = 0; i < values.length; i += 1) {
          if (typeof values[i] === 'number' && Number.isFinite(values[i])) finite.push(values[i])
        }
        if (finite.length < 2) {
          return jsx('div', {
            className: compact ? 'dsh-ops-sb-spark-empty dsh-ops-sb-spark-empty--inline' : 'dsh-ops-sb-spark-empty',
            children: compact ? '—' : '趋势采样中（需 ≥2 点）',
          })
        }

        var min = Math.min.apply(null, finite)
        var max = Math.max.apply(null, finite)
        var pad = Math.max(1.5, (max - min) * 0.18)
        var lo = Math.max(0, Math.min(100, min - pad))
        var hi = Math.max(0, Math.min(100, max + pad))
        if (hi - lo < 2) hi = Math.min(100, lo + 2)

        var H = compact ? 16 : 26
        var total = values.length
        var span = 0
        if (ats.length === total) {
          var first = ats[0]
          var last = ats[total - 1]
          if (typeof first === 'number' && typeof last === 'number' && Number.isFinite(first) && Number.isFinite(last)) {
            span = last - first
          }
        }

        function xOf(index) {
          if (total <= 1) return 0
          if (span > 0 && ats.length === total) {
            var stamp = ats[index]
            if (typeof stamp === 'number' && Number.isFinite(stamp)) {
              var ratio = (stamp - ats[0]) / span
              return Math.max(0, Math.min(1, ratio)) * 60
            }
          }
          return (index / (total - 1)) * 60
        }

        /** 对比基线：用主序列的时间域换算 x，纵轴共用 lo/hi，两条线可直接比高低。 */
        var overlayShapes = []
        var overlays = Array.isArray(props.overlays) ? props.overlays : []
        for (var overlayIndex = 0; overlayIndex < overlays.length; overlayIndex += 1) {
          var overlay = overlays[overlayIndex]
          if (overlay === null || typeof overlay !== 'object') continue
          var overlayAt = Array.isArray(overlay.at) ? overlay.at : []
          var overlayCpu = Array.isArray(overlay.cpu) ? overlay.cpu : []
          if (overlayCpu.length < 2) continue
          var overlayPoints = []
          for (var overlayPoint = 0; overlayPoint < overlayCpu.length; overlayPoint += 1) {
            var overlayValue = overlayCpu[overlayPoint]
            if (typeof overlayValue !== 'number' || !Number.isFinite(overlayValue)) continue
            var overlayStamp = overlayAt.length === overlayCpu.length ? overlayAt[overlayPoint] : null
            var overlayX = null
            if (typeof overlayStamp === 'number' && Number.isFinite(overlayStamp) && span > 0 && ats.length === total) {
              overlayX = Math.max(0, Math.min(1, (overlayStamp - ats[0]) / span)) * 60
            }
            if (overlayX === null) continue
            overlayPoints.push([overlayX, yAt(overlayValue)])
          }
          if (overlayPoints.length < 2) continue
          overlayShapes.push(
            jsx(
              'polyline',
              {
                className: 'dsh-ops-sb-spark-overlay',
                points: overlayPoints
                  .map(function (point) {
                    return point[0].toFixed(2) + ',' + point[1].toFixed(2)
                  })
                  .join(' '),
              },
              'overlay' + String(overlayIndex),
            ),
          )
        }

        function yAt(value) {
          return H - ((value - lo) / (hi - lo)) * H
        }

        var segments = []
        var current = []
        for (var index = 0; index < total; index += 1) {
          var value = values[index]
          if (typeof value !== 'number' || !Number.isFinite(value)) {
            if (current.length > 0) segments.push(current.slice())
            current = []
            continue
          }
          var y = H - ((value - lo) / (hi - lo)) * H
          current.push([xOf(index), Math.max(0, Math.min(H, y))])
        }
        if (current.length > 0) segments.push(current.slice())

        var shapes = []
        for (var s = 0; s < segments.length; s += 1) {
          var pts = segments[s]
          if (pts.length < 2) continue
          var linePoints = pts
            .map(function (point) {
              return point[0].toFixed(2) + ',' + point[1].toFixed(2)
            })
            .join(' ')
          var areaPath =
            'M' +
            pts[0][0].toFixed(2) +
            ',' +
            H +
            ' ' +
            pts
              .map(function (point) {
                return 'L' + point[0].toFixed(2) + ',' + point[1].toFixed(2)
              })
              .join(' ') +
            ' L' +
            pts[pts.length - 1][0].toFixed(2) +
            ',' +
            H +
            ' Z'
          shapes.push(jsx('path', { d: areaPath }, 'area' + String(s)))
          shapes.push(jsx('polyline', { points: linePoints }, 'line' + String(s)))
        }

        var lastFinite = finite[finite.length - 1]
        var level = lastFinite >= 90 ? 'crit' : lastFinite >= 75 ? 'warn' : 'ok'

        function yOf(value) {
          return H - ((value - lo) / (hi - lo)) * H
        }

        // 峰值 / 突变标记：迷你变体不画（磁盘行空间太小，画上去只剩噪点）
        var markers = compact ? null : props.markers || null
        if (markers !== null && markers !== undefined) {
          if (markers.peak !== null && markers.peak !== undefined && Number.isFinite(markers.peak.value)) {
            shapes.push(
              jsx(
                'circle',
                {
                  className: 'dsh-ops-sb-mk dsh-ops-sb-mk--peak',
                  cx: xOf(markers.peak.index).toFixed(2),
                  cy: Math.max(0, Math.min(H, yOf(markers.peak.value))).toFixed(2),
                  r: 1.7,
                },
                'mk-peak',
              ),
            )
          }
          var jumpList = Array.isArray(markers.jumps) ? markers.jumps : []
          for (var jumpIndex = 0; jumpIndex < jumpList.length; jumpIndex += 1) {
            var jump = jumpList[jumpIndex]
            if (jump === null || !Number.isFinite(jump.value)) continue
            shapes.push(
              jsx(
                'circle',
                {
                  className: 'dsh-ops-sb-mk dsh-ops-sb-mk--jump',
                  cx: xOf(jump.index).toFixed(2),
                  cy: Math.max(0, Math.min(H, yOf(jump.value))).toFixed(2),
                  r: 1.1,
                },
                'mk-jump' + String(jumpIndex),
              ),
            )
          }
        }

        var svg = jsxs(
          'svg',
          {
            className: compact ? 'dsh-ops-sb-spark dsh-ops-sb-spark--mini' : 'dsh-ops-sb-spark',
            viewBox: compact ? '0 0 60 16' : '0 0 60 26',
            preserveAspectRatio: 'none',
            'data-level': level,
            'aria-hidden': 'true',
            children: [
              jsx(
                'line',
                { className: 'dsh-ops-sb-spark-base', x1: 0, y1: H - 0.5, x2: 60, y2: H - 0.5 },
                'base',
              ),
            ].concat(overlayShapes).concat(shapes),
          },
          'svg',
        )

        if (compact) {
          return jsx('div', { className: 'dsh-ops-sb-sparkwrap dsh-ops-sb-sparkwrap--inline', children: svg })
        }

        var meta =
          percentText(min) +
          '–' +
          percentText(max) +
          ' · ' +
          String(finite.length) +
          '/' +
          String(total) +
          ' 点（纵轴自适应 ' +
          percentText(lo) +
          '–' +
          percentText(hi) +
          '）' +
          (markers === null || markers === undefined
            ? ''
            : (markers.peak !== null && markers.peak !== undefined
                ? ' · 峰值 ' + percentText(markers.peak.value) + '（' + clockText(markers.peak.at) + '）'
                : '') +
              (Array.isArray(markers.jumps) && markers.jumps.length > 0
                ? ' · 突变 ' +
                  String(markers.jumps.length) +
                  ' 处（最大 ' +
                  (markers.maxJump.delta > 0 ? '+' : '') +
                  String(Math.round(markers.maxJump.delta * 10) / 10) +
                  '）'
                : ''))

        return jsxs('div', {
          className: 'dsh-ops-sb-sparkwrap',
          children: [svg, jsx('div', { className: 'dsh-ops-sb-sparkmeta', children: meta }, 'meta')],
        })
      }
      /** 每核热力条：一格一个核，颜色浓度按使用率。 */
      function Cores(props) {
        var cores = Array.isArray(props.cores) ? props.cores : []
        if (cores.length === 0) return null
        var cells = []
        for (var index = 0; index < cores.length; index += 1) {
          var value = cores[index]
          var has = typeof value === 'number' && Number.isFinite(value)
          var alpha = has ? 0.18 + Math.max(0, Math.min(100, value)) / 100 * 0.82 : 0.1
          cells.push(
            jsx(
              'span',
              {
                className: 'dsh-ops-sb-core',
                style: { opacity: String(Math.round(alpha * 100) / 100) },
                title: 'core ' + String(index) + ' · ' + (has ? percentText(value) : 'N/A'),
              },
              'c' + String(index),
            ),
          )
        }
        return jsx('div', { className: 'dsh-ops-sb-cores', children: cells })
      }

      /** 磁盘行：单盘一行，容量与使用率都给。 */
      function MountRow(props) {
        var mount = props.mount || {}
        var name = typeof mount.mount === 'string' ? mount.mount : 'N/A'
        return jsxs(Fragment, {
          children: [
            jsxs('div', {
              className: 'dsh-ops-sb-mount',
              children: [
                jsx('span', { className: 'dsh-ops-sb-mountname', children: name }),
                jsx(Sparkline, { values: props.series, at: props.at, variant: 'inline' }),
                jsx('span', {
                  className: 'dsh-ops-sb-mountval',
                  children:
                    percentText(mount.usedPercent) +
                    ' · ' +
                    bytesText(mount.usedBytes) +
                    '/' +
                    bytesText(mount.totalBytes),
                }),
              ],
            }),
            jsx(Bar, { percent: mount.usedPercent }),
          ],
        })
      }

      /**
       * 只读面板。
       * 展开期间按 POLL_MS 轮询同源快照；收起、卸载、页面隐藏都会停表。
       * 失败时保留上一次有效数据，并标注数据陈旧时间。
       */
      /**
       * 共享只读快照源：胶囊与面板订阅同一份数据、共用同一个定时器，
       * 因此胶囊内嵌读数不会引入新的请求流（红线：只读 + 不新增请求）。
       */
      var liveFeed = {
        view: { phase: 'idle', data: null, error: null, fetchedAt: 0, stale: false },
        windowKey: DEFAULT_WINDOW,
        compare: '',
        sessionId: '',
        timer: null,
        seq: 0,
        failures: 0,
        listeners: [],
      }

      function feedNotify() {
        var snapshot = liveFeed.listeners.slice()
        for (var index = 0; index < snapshot.length; index += 1) {
          try {
            snapshot[index]()
          } catch (error) {
            /* 单个订阅者异常不能影响其它订阅者 */
          }
        }
      }

      function feedPull() {
        liveFeed.seq += 1
        var mine = liveFeed.seq
        var previous = liveFeed.view
        liveFeed.view = {
          phase: previous.data === null ? 'loading' : 'refreshing',
          data: previous.data,
          error: previous.error,
          fetchedAt: previous.fetchedAt,
          stale: previous.stale,
        }
        feedNotify()
        var url = STATE_URL + '?window=' + encodeURIComponent(liveFeed.windowKey)
        if (typeof liveFeed.sessionId === 'string' && liveFeed.sessionId.length > 0) {
          url += '&session=' + encodeURIComponent(liveFeed.sessionId)
        }
        if (typeof liveFeed.compare === 'string' && liveFeed.compare.length > 0) {
          url += '&compare=' + encodeURIComponent(liveFeed.compare)
        }
        var controller = typeof AbortController === 'function' ? new AbortController() : null
        var timer = setTimeout(function () {
          if (controller !== null) controller.abort()
        }, FETCH_TIMEOUT_MS)
        var options = { credentials: 'same-origin', headers: { accept: 'application/json' }, cache: 'no-store' }
        if (controller !== null) options.signal = controller.signal
        fetch(url, options)
          .then(function (response) {
            if (!response.ok) throw new Error('HTTP ' + String(response.status))
            return response.json()
          })
          .then(function (data) {
            clearTimeout(timer)
            if (liveFeed.seq !== mine) return
            liveFeed.failures = 0
            liveFeed.view = { phase: 'ready', data: data, error: null, fetchedAt: Date.now(), stale: false }
            feedNotify()
          })
          .catch(function (error) {
            clearTimeout(timer)
            if (liveFeed.seq !== mine) return
            liveFeed.failures += 1
            var message = String((error && (error.message || error.name)) || 'unknown')
            liveFeed.view = {
              phase: 'failed',
              data: liveFeed.view.data,
              error: message,
              fetchedAt: liveFeed.view.fetchedAt,
              stale: liveFeed.view.data !== null,
            }
            feedNotify()
          })
      }

      function feedEnsureTimer() {
        if (liveFeed.timer !== null) return
        liveFeed.timer = setInterval(function () {
          if (typeof document !== 'undefined' && document.hidden === true) return
          if (liveFeed.failures >= MAX_CONSECUTIVE_FAILURES) return
          feedPull()
        }, POLL_MS)
      }

      function feedStopTimer() {
        if (liveFeed.timer === null) return
        clearInterval(liveFeed.timer)
        liveFeed.timer = null
      }

      /**
       * 订阅共享快照。enabled === false 时完全静默：不订阅、不起表、不发请求
       * （非 ops 会话的胶囊走这条分支）。windowKey 为 null 表示沿用当前窗口。
       */
      function useLiveFeed(windowKey, sessionId, enabled, compare) {
        var tick = react.useState(0)
        var bump = tick[1]
        var on = enabled !== false
        react.useEffect(
          function () {
            if (on !== true) return undefined
            function listener() {
              bump(function (n) {
                return n + 1
              })
            }
            liveFeed.listeners.push(listener)
            if (typeof sessionId === 'string' && sessionId.length > 0) liveFeed.sessionId = sessionId
            var switched = typeof windowKey === 'string' && windowKey.length > 0 && windowKey !== liveFeed.windowKey
            if (switched) liveFeed.windowKey = windowKey
            var nextCompare = typeof compare === 'string' ? compare : ''
            var compareChanged = nextCompare !== liveFeed.compare
            if (compareChanged) liveFeed.compare = nextCompare
            if (switched || compareChanged || liveFeed.view.phase === 'idle') feedPull()
            feedEnsureTimer()
            return function () {
              var at = liveFeed.listeners.indexOf(listener)
              if (at >= 0) liveFeed.listeners.splice(at, 1)
              if (liveFeed.listeners.length === 0) feedStopTimer()
            }
          },
          [windowKey, sessionId, on, compare],
        )
        return { view: liveFeed.view, pull: feedPull }
      }


      function OpsPanel(props) {
        var sessionId = props.sessionId
        // 时间窗口：组件态，切走就回到默认；不写 localStorage（红线）
        var windowState = react.useState(DEFAULT_WINDOW)
        var windowKey = windowState[0]
        var setWindowKey = windowState[1]
        // 对比基线开关：组件态，不落盘（红线）；开着时同一次请求多带 compare 参数。
        var compareState = react.useState(false)
        var compareOn = compareState[0] === true
        var setCompareOn = compareState[1]
        // 单一请求流：面板与胶囊订阅同一个快照源，切窗口只是换参数重取。
        var feed = useLiveFeed(windowKey, sessionId, true, compareOn ? COMPARE_KEYS.join(',') : '')
        var view = feed.view
        var load = feed.pull

        var data = view.data
        var sections = []

        // 时间窗切换条 + 覆盖说明：让"看起来平坦"和"其实没采到"能被区分开。
        var coverage = data !== null && data.series ? data.series.coverage : null
        var windowButtons = []
        for (var windowIndex = 0; windowIndex < WINDOW_OPTIONS.length; windowIndex += 1) {
          var option = WINDOW_OPTIONS[windowIndex]
          var activeOption = option.key === windowKey
          windowButtons.push(
            jsx(
              'button',
              {
                type: 'button',
                className: 'dsh-ops-sb-winbtn' + (activeOption ? ' is-active' : ''),
                'aria-pressed': activeOption ? 'true' : 'false',
                title: '只看最近 ' + option.label + ' 的采样',
                onClick: (function (key) {
                  return function () {
                    setWindowKey(key)
                  }
                })(option.key),
                children: option.label,
              },
              'win-' + option.key,
            ),
          )
        }

        windowButtons.push(
          jsx(
            'button',
            {
              type: 'button',
              className: 'dsh-ops-sb-winbtn dsh-ops-sb-winbtn--cmp' + (compareOn ? ' is-active' : ''),
              'aria-pressed': compareOn ? 'true' : 'false',
              title: '叠画 1m / 5m 基线（同一次请求切出，不额外采样）',
              onClick: function () {
                setCompareOn(!compareOn)
              },
              children: '对比',
            },
            'win-compare',
          ),
        )

        var coverageNote = (function () {
          if (data === null || !data.series) return null
          var seriesData = data.series
          if (seriesData.count < 2) return null
          var span = typeof seriesData.spanMs === 'number' ? seriesData.spanMs : 0
          var requested = seriesData.coverage ? seriesData.coverage.requestedMs : null
          if (requested === null || requested === undefined) return null
          if (seriesData.coverage.full === true) return '覆盖 ' + durationText(span) + ' / ' + windowKey
          return '覆盖 ' + durationText(span) + ' / ' + windowKey + '（缓冲上限 ' + durationText(requested) + ' 未满，样本不足）'
        })()

        var cpuMarkers = detectMarkers(
          data !== null && data.series ? data.series.cpu : [],
          data !== null && data.series ? data.series.at : [],
        )
        var memMarkers = detectMarkers(
          data !== null && data.series ? data.series.mem : [],
          data !== null && data.series ? data.series.at : [],
        )

        /** 对比基线：同一份缓冲切出来的额外窗口（已排除与当前窗口相同的那条）。 */
        var baselineOverlays = []
        if (compareOn && data !== null && data.series && Array.isArray(data.series.compare)) {
          for (var baselineIndex = 0; baselineIndex < data.series.compare.length; baselineIndex += 1) {
            var curve = data.series.compare[baselineIndex]
            if (curve === null || typeof curve !== 'object') continue
            if (curve.window === windowKey) continue
            if (!Array.isArray(curve.at) || !Array.isArray(curve.cpu)) continue
            if (curve.cpu.length < 2) continue
            baselineOverlays.push({ at: curve.at, cpu: curve.cpu, window: curve.window })
          }
        }

        /**
         * 持续高负载：连续 ≥3 个采样都 ≥90% 才算（相邻采样间隔超 15s 视为断档，重新计数）。
         * 单点尖峰不触发 —— 这是"持续"与"瞬时"的分界线。
         */
        var seriesCpu = data !== null && data.series ? data.series.cpu : []
        var seriesAts = data !== null && data.series ? data.series.at : []
        var sustained = sustainedRun(
          seriesCpu,
          seriesAts,
          SUSTAINED_ALERT_PERCENT,
          SUSTAINED_ALERT_SAMPLES,
          SUSTAINED_ALERT_MAX_GAP_MS,
        )

        /** 告警行：CPU / 内存 / 各挂载点，统一格式，互相不遮蔽。 */
        var alertLines = []
        if (sustained !== null) {
          alertLines.push(
            '⚠ 持续高负载：CPU ≥ ' +
              String(SUSTAINED_ALERT_PERCENT) +
              '% 连续 ' +
              String(sustained.samples) +
              ' 次采样' +
              (sustained.seconds === null ? '' : '（约 ' + durationText(sustained.seconds * 1000) + '）'),
          )
        }
        var sustainedMem = sustainedRun(
          data !== null && data.series ? data.series.mem : [],
          seriesAts,
          SUSTAINED_MEM_PERCENT,
          SUSTAINED_ALERT_SAMPLES,
          SUSTAINED_ALERT_MAX_GAP_MS,
        )
        if (sustainedMem !== null) {
          alertLines.push(
            '⚠ 内存持续高占用：≥ ' +
              String(SUSTAINED_MEM_PERCENT) +
              '% 连续 ' +
              String(sustainedMem.samples) +
              ' 次采样' +
              (sustainedMem.seconds === null ? '' : '（约 ' + durationText(sustainedMem.seconds * 1000) + '）'),
          )
        }
        /** 磁盘：每个挂载点独立判定，缺口（采不到该盘）同样断档。 */
        var diskSeriesList =
          data !== null && data.series && Array.isArray(data.series.disks) ? data.series.disks : []
        for (var diskAlertIndex = 0; diskAlertIndex < diskSeriesList.length; diskAlertIndex += 1) {
          var diskSeriesEntry = diskSeriesList[diskAlertIndex]
          if (diskSeriesEntry === null || typeof diskSeriesEntry !== 'object') continue
          var mountName = typeof diskSeriesEntry.mount === 'string' ? diskSeriesEntry.mount : ''
          var diskRun = sustainedRun(
            diskSeriesEntry.values,
            seriesAts,
            SUSTAINED_DISK_PERCENT,
            SUSTAINED_ALERT_SAMPLES,
            SUSTAINED_ALERT_MAX_GAP_MS,
          )
          if (diskRun === null) continue
          alertLines.push(
            '⚠ 磁盘 ' +
              mountName +
              ' 持续高占用：≥ ' +
              String(SUSTAINED_DISK_PERCENT) +
              '% 连续 ' +
              String(diskRun.samples) +
              ' 次采样' +
              (diskRun.seconds === null ? '' : '（约 ' + durationText(diskRun.seconds * 1000) + '）'),
          )
        }

        var alertRows = []
        for (var alertIndex = 0; alertIndex < alertLines.length && alertIndex < ALERT_MAX_ROWS; alertIndex += 1) {
          alertRows.push(
            jsx('div', { className: 'dsh-ops-sb-alert__row', children: alertLines[alertIndex] }, 'alert-' + alertIndex),
          )
        }
        if (alertLines.length > ALERT_MAX_ROWS) {
          alertRows.push(
            jsx(
              'div',
              {
                className: 'dsh-ops-sb-alert__row dsh-ops-sb-alert__more',
                children: '还有 ' + String(alertLines.length - ALERT_MAX_ROWS) + ' 条同类告警',
              },
              'alert-more',
            ),
          )
        }

        var alertBar =
          alertRows.length === 0
            ? null
            : jsx('div', { className: 'dsh-ops-sb-alert', role: 'status', children: alertRows })

        if (data !== null && data.gate) {
          var gate = data.gate
          sections.push(
            jsx('dt', { className: 'dsh-ops-sb-sec', children: '门控 · 宿主视角' }, 'ops'),
            jsxs(
              Fragment,
              {
                children: [
                  jsx(Row, { label: 'active / mode', value: (gate.active === true ? 'true' : 'false') + ' / ' + String(gate.mode) }),
                  jsx(Row, { label: 'ops 会话', value: String(Array.isArray(gate.opsSessions) ? gate.opsSessions.length : 0) }),
                  jsx(Row, {
                    label: '客户端在场 ops',
                    value: data.presence ? String(data.presence.opsCount) + ' / ' + String(data.presence.total) : 'N/A',
                  }),
                  jsx('div', {
                    className: 'dsh-ops-sb-note',
                    children: data.presence
                      ? '左为宿主初值，右为页面每 15s 上报的在场会话（TTL ' + String(Math.round(data.presence.ttlMs / 1000)) + 's）'
                      : '宿主 list() 只带建会话初值；切过预设的会话以客户端投影为准',
                  }),
                ],
              },
              'ops-rows',
            ),
          )
        }

        if (data !== null && data.cpu) {
          var cpu = data.cpu
          var hasCpu = typeof cpu.percent === 'number' && Number.isFinite(cpu.percent)
          sections.push(
            jsx('dt', { className: 'dsh-ops-sb-sec', children: 'CPU' }, 'cpu'),
            jsx(
              Sparkline,
              {
                values: data.series ? data.series.cpu : [],
                at: data.series ? data.series.at : [],
                markers: cpuMarkers,
                overlays: baselineOverlays,
              },
              'cpu-spark',
            ),
            hasCpu ? jsx(Bar, { percent: cpu.percent }, 'cpu-bar') : null,
            jsxs(
              Fragment,
              {
                children: [
                  jsx(Row, {
                    label: '使用率',
                    value: hasCpu ? percentText(cpu.percent) + (cpu.cached === true ? ' (缓存)' : '') : 'N/A',
                  }),
                  jsx(Row, { label: '核心 / 频率', value: String(cpu.count === null ? 'N/A' : cpu.count) + ' / ' + (cpu.speedMHz === null ? 'N/A' : String(cpu.speedMHz) + ' MHz') }),
                  jsx(Row, { label: '型号', value: cpu.model === null ? 'N/A' : String(cpu.model) }),
                  jsx(Cores, { cores: cpu.cores }),
                  hasCpu ? null : jsx('div', { className: 'dsh-ops-sb-note', children: cpu.note === '' || cpu.note === null ? '暂无采样' : String(cpu.note) }),
                ],
              },
              'cpu-rows',
            ),
          )
        }

        if (data !== null && data.memory) {
          var memory = data.memory
          sections.push(
            jsx('dt', { className: 'dsh-ops-sb-sec', children: '内存' }, 'mem'),
            jsx(Sparkline, { values: data.series ? data.series.mem : [], at: data.series ? data.series.at : [], markers: memMarkers }, 'mem-spark'),
            jsx(Bar, { percent: memory.usedPercent }, 'mem-bar'),
            jsxs(
              Fragment,
              {
                children: [
                  jsx(Row, { label: '已用 / 总量', value: bytesText(memory.usedBytes) + ' / ' + bytesText(memory.totalBytes) }),
                  jsx(Row, { label: '使用率', value: percentText(memory.usedPercent) }),
                  jsx(Row, {
                    label: '宿主进程 RSS',
                    value: memory.process ? bytesText(memory.process.rssBytes) : 'N/A',
                  }),
                ],
              },
              'mem-rows',
            ),
            memory.note === '' || memory.note === null
              ? null
              : jsx('div', { className: 'dsh-ops-sb-note', children: String(memory.note) }),
          )
        }

        /** 取某个挂载点的历史序列（对不上就返回空数组，让 sparkline 走空态）。 */
        function diskSeries(mount) {
          var name = mount !== null && typeof mount === 'object' && typeof mount.mount === 'string' ? mount.mount : ''
          var list =
            data !== null && data.series !== null && data.series !== undefined && Array.isArray(data.series.disks)
              ? data.series.disks
              : []
          for (var index = 0; index < list.length; index += 1) {
            if (list[index] !== null && typeof list[index] === 'object' && list[index].mount === name) {
              return Array.isArray(list[index].values) ? list[index].values : []
            }
          }
          return []
        }
        if (data !== null && data.disks) {
          var disks = data.disks
          var mounts = Array.isArray(disks.mounts) ? disks.mounts : []
          var children = [jsx('dt', { className: 'dsh-ops-sb-sec', children: '磁盘' }, 'disk')]
          if (mounts.length === 0) {
            children.push(jsx('div', { className: 'dsh-ops-sb-na', children: 'N/A（未取到任何挂载点）' }, 'disk-na'))
          } else {
            for (var index = 0; index < mounts.length; index += 1) {
              children.push(
                jsx(
                  MountRow,
                  {
                    mount: mounts[index],
                    series: diskSeries(mounts[index]),
                    at: data.series ? data.series.at : [],
                  },
                  'm' + String(index),
                ),
              )
            }
          }
          if (typeof disks.note === 'string' && disks.note.length > 0) {
            children.push(jsx('div', { className: 'dsh-ops-sb-note', children: disks.note }, 'disk-note'))
          }
          sections.push(jsxs(Fragment, { children: children }, 'disk-rows'))
        }

        if (data !== null && data.load) {
          // 注意：变量名不能叫 load —— 本函数作用域里 load 是取数回调（var 提升会覆盖它，
          // 表现就是切窗口/切会话时报 "load is not a function"，整个槽被 Error Boundary 静默摘掉）。
          var loadInfo = data.load
          sections.push(
            jsx('dt', { className: 'dsh-ops-sb-sec', children: '负载' }, 'load'),
            jsx(Row, {
              label: '1m / 5m / 15m',
              value:
                loadInfo.available === true
                  ? [loadInfo.load1, loadInfo.load5, loadInfo.load15]
                      .map(function (v) {
                        return v === null ? 'N/A' : String(v)
                      })
                      .join(' / ')
                  : 'N/A',
            }),
            loadInfo.note === '' || loadInfo.note === null
              ? null
              : jsx('div', { className: 'dsh-ops-sb-note', children: String(loadInfo.note) }, 'load-note'),
          )
        }

        if (data !== null && data.host) {
          var host = data.host
          sections.push(
            jsx('dt', { className: 'dsh-ops-sb-sec', children: '主机 · 只读' }, 'host'),
            jsxs(
              Fragment,
              {
                children: [
                  jsx(Row, { label: 'platform', value: String(host.platform) + ' / ' + String(host.arch) }),
                  jsx(Row, { label: '运行时长', value: durationText(host.uptimeSec) }),
                  jsx(Row, { label: '开机时间', value: host.bootTime === null ? 'N/A' : String(host.bootTime).replace('T', ' ').slice(0, 19) }),
                  jsx(Row, { label: 'node', value: host.nodeVersion === null ? 'N/A' : String(host.nodeVersion) }),
                ],
              },
              'host-rows',
            ),
          )
        }

        if (data !== null && data.sessions) {
          var sessions = data.sessions
          var presets = sessions.presets === null || typeof sessions.presets !== 'object' ? {} : sessions.presets
          var presetText = Object.keys(presets)
            .map(function (key) {
              return key + '×' + String(presets[key])
            })
            .join('  ')
          sections.push(
            jsx('dt', { className: 'dsh-ops-sb-sec', children: '会话' }, 'sess'),
            jsxs(
              Fragment,
              {
                children: [
                  jsx(Row, { label: 'total', value: String(sessions.total) }),
                  jsx(Row, { label: 'presets', value: presetText === '' ? 'N/A' : presetText }),
                ],
              },
              'sess-rows',
            ),
          )
        }

        var statusText =
          view.phase === 'loading'
            ? '读取中…'
            : view.phase === 'refreshing'
              ? '刷新中…'
              : view.stale === true
                ? '数据陈旧 · ' + clockText(view.fetchedAt)
                : '更新于 ' + clockText(view.fetchedAt)

        return reactDom.createPortal(
          jsxs('section', {
            className: 'dsh-ops-sb-panel',
            role: 'dialog',
            tabIndex: -1,
            onKeyDown: function (event) {
              // 只在面板内部响应 Esc（事件从聚焦的按钮冒泡上来），不注册任何全局监听。
              if (event !== null && typeof event === 'object' && (event.key === 'Escape' || event.key === 'Esc')) {
                event.stopPropagation()
                if (typeof props.onClose === 'function') props.onClose()
              }
            },
            style: (function () {
              var surface = readSurface()
              var anchor = readAnchor(props === null ? null : props.anchorEl)
              return {
                backgroundColor: surface.background,
                color: surface.color,
                border: '1px solid ' + surface.border,
                top: anchor.top,
                right: anchor.right,
                left: 'auto',
              }
            })(),
            'aria-label': '运维模式只读状态',
            children: [
              jsxs('div', {
                className: 'dsh-ops-sb-head',
                children: [
                  jsx('span', { className: 'dsh-ops-sb-dot' }),
                  jsx('span', { children: '运维模式 · 只读' }),
                  jsx('span', { className: 'dsh-ops-sb-tag', children: 'S2' }),
                ],
              }),
              jsx('div', {
                className: 'dsh-ops-sb-note' + (view.stale === true ? ' dsh-ops-sb-stale' : ''),
                children: statusText + ' · 展开时每 ' + String(POLL_MS / 1000) + 's 刷新',
              }),
              jsxs('div', {
                className: 'dsh-ops-sb-winrow',
                children: [
                  jsx('span', { className: 'dsh-ops-sb-winlabel', children: '时间窗' }),
                  jsx('span', { className: 'dsh-ops-sb-winbtns', children: windowButtons }),
                  coverageNote === null ? null : jsx('span', { className: 'dsh-ops-sb-wincover', children: coverageNote }),
                ],
              }),
              alertBar,
              jsx('dl', { style: { margin: 0 }, children: sections }),
              view.error !== null
                ? jsx('div', {
                    className: 'dsh-ops-sb-err',
                    children: (view.stale === true ? '刷新失败，显示最近一次有效采样：' : '快照读取失败：') + view.error,
                  })
                : null,
              jsxs('div', {
                className: 'dsh-ops-sb-actions',
                children: [
                  jsx('button', {
                    type: 'button',
                    className: 'dsh-ops-sb-btn',
                    onClick: function () {
                      feed.pull()
                    },
                    children: view.phase === 'loading' || view.phase === 'refreshing' ? '读取中…' : '立即刷新',
                  }),
                  jsx('button', {
                    type: 'button',
                    className: 'dsh-ops-sb-btn',
                    onClick: props.onClose,
                    children: '关闭',
                  }),
                ],
              }),
            ],
          }),
          document.body,
        )
      }

      /**
       * 从投影值里取 preset id：兼容字符串与 `{ ver, seq, val }` 记录两种形态。
       * 宿主服务端与客户端的投影封装不一致，这里两种都认，取不到就返回 undefined。
       */
      function readPreset(values) {
        if (values === null || typeof values !== 'object') return undefined
        var slot = values.agentPreset
        if (typeof slot === 'string' && slot.length > 0) return slot
        if (slot !== null && typeof slot === 'object' && typeof slot.val === 'string' && slot.val.length > 0) {
          return slot.val
        }
        return undefined
      }

      /** 会话 id 兜底取法：槽的 owner props 里可能叫 sessionId，也可能叫 id。 */
      function readSessionId(props) {
        if (props === null || typeof props !== 'object') return undefined
        if (typeof props.sessionId === 'string' && props.sessionId.length > 0) return props.sessionId
        if (typeof props.id === 'string' && props.id.length > 0) return props.id
        return undefined
      }

      /**
       * 胶囊本体。props 全部来自槽的 standardProps（`conversation.session.header.utilities`
       * 契约里已声明 `sessionId: SessionId` 与 `useSessions: UseSessions`），
       * 因此这里不注册 `inject` —— 与宿主 AgentPresetLabel 的取数方式一致。
       */
      function OpsPill(props) {
        var useSessions = props.useSessions
        if (typeof useSessions !== 'function' && props.hooks && typeof props.hooks.sessions === 'function') {
          useSessions = props.hooks.sessions
        }
        // 一次性自报：槽到底往组件里塞了哪些 prop（定位「没渲染」的唯一可信依据）。
        if (TRACE.probed !== true) {
          TRACE.probed = true
          beacon('pill-props', {
            propKeys: Object.keys(props || {}).join(','),
            hasUseSessions: typeof useSessions === 'function',
            sessionId: readSessionId(props) || '',
          })
        }
        if (typeof useSessions !== 'function') {
          TRACE.hint = 'slot 未提供 useSessions'
          return null
        }
        return jsx(OpsPillLive, { sessionId: readSessionId(props), useSessions: useSessions })
      }

      function OpsPillLive(props) {
        var sessionId = props.sessionId
        var useSessions = props.useSessions
        var fallbackAnyOps = typeof sessionId !== 'string' || sessionId.length === 0
        var preset = useSessions(function (state) {
          var byId = state !== null && typeof state === 'object' ? state.byId : undefined
          if (byId === null || typeof byId !== 'object') return undefined
          if (!fallbackAnyOps) {
            var session = byId[sessionId]
            if (session === null || typeof session !== 'object') return undefined
            return readPreset(session.projectionValues)
          }
          // 拿不到会话 id 时退化为「存在任一 ops 会话」（与宿主半 gate 的 any 模式同义）。
          var keys = Object.keys(byId)
          for (var index = 0; index < keys.length; index += 1) {
            var item = byId[keys[index]]
            if (item !== null && typeof item === 'object' && readPreset(item.projectionValues) === OPS_PRESET_ID) {
              return OPS_PRESET_ID
            }
          }
          return undefined
        })
        var open = react.useState(false)
        var isOpen = open[0]
        var setOpen = open[1]
        var pillRef = react.useRef(null)
        // 复用共享快照（同一个请求流、同一个定时器）；非 ops 会话 enabled=false，全程静默。
        var feed = useLiveFeed(null, sessionId, preset === OPS_PRESET_ID)
        var liveView = feed.view
        // 三个读数同源于 feed 的同一份快照：不额外请求、不额外定时器。
        var liveData = liveView.data !== null && liveView.data !== undefined ? liveView.data : null
        var liveCpu =
          liveData !== null && liveData.cpu !== undefined && liveData.cpu !== null ? liveData.cpu.percent : null
        var liveMem =
          liveData !== null && liveData.memory !== undefined && liveData.memory !== null
            ? liveData.memory.usedPercent
            : null
        var liveDisk = mountUsedPercent(liveData, 'C')
        var pillLevel = worstLevel(liveCpu, liveMem, liveDisk)
        var pillTitle =
          'CPU ' + percentText(liveCpu) + ' · 内存 ' + percentText(liveMem) + ' · C: ' + percentText(liveDisk) +
          (liveView.stale === true ? '（最近一次有效采样）' : ' · 只读采样')
        // 在场心跳：ops 会话才起表；非 ops 会话完全静默（不起定时器、不发请求）。
        react.useEffect(function () {
          if (preset !== OPS_PRESET_ID) return undefined
          sendPresence(sessionId, preset)
          var timer = setInterval(function () {
            if (typeof document !== 'undefined' && document.hidden === true) return
            sendPresence(sessionId, preset)
          }, PRESENCE_INTERVAL_MS)
          function onVisible() {
            if (typeof document === 'undefined' || document.hidden !== true) sendPresence(sessionId, preset)
          }
          try {
            document.addEventListener('visibilitychange', onVisible)
          } catch (error) {
            /* 事件不可用 */
          }
          return function () {
            clearInterval(timer)
            try {
              document.removeEventListener('visibilitychange', onVisible)
            } catch (error) {
              /* 同上 */
            }
          }
        }, [preset, sessionId])

        if (preset !== OPS_PRESET_ID) return null

        TRACE.renders += 1
        if (TRACE.renders === 1) beacon('pill-first-render', { preset: preset, sessionId: sessionId })

        return jsxs('span', {
          className: 'dsh-ops-sb-root',
          'data-dsh-ops-pill': '1',
          children: [
            jsxs('button', {
              type: 'button',
              ref: pillRef,
              className: 'dsh-ops-sb-pill',
              'aria-expanded': isOpen,
              'aria-label': '运维模式只读状态',
              title: '运维模式 · 只读',
              onClick: function () {
                setOpen(!isOpen)
              },
              children: [
                jsx('span', { className: 'dsh-ops-sb-dot', 'data-level': pillLevel }),
                jsx('span', { children: 'OPS' }),
                jsxs(
                  'span',
                  {
                    className: 'dsh-ops-sb-pillsum' + (liveView.stale === true ? ' is-stale' : ''),
                    title: pillTitle,
                    children: [
                      pillMetric('cpu', 'CPU', liveCpu),
                      jsx('span', { className: 'dsh-ops-sb-pillsep', children: '·' }),
                      pillMetric('mem', 'MEM', liveMem),
                      jsx('span', { className: 'dsh-ops-sb-pillsep', children: '·' }),
                      pillMetric('diskC', 'C:', liveDisk),
                    ],
                  },
                  'pill-summary',
                ),
              ],
            }),
            isOpen
              ? jsx(OpsPanel, {
                  sessionId: sessionId,
                  anchorEl: pillRef.current,
                  onClose: function () {
                    setOpen(false)
                  },
                })
              : null,
          ],
        })
      }

      /**
       * 错误边界（D1）：胶囊或面板渲染抛异常时只牺牲自己，
       * 不拖垮整个 conversation.session.header.utilities 槽 ——
       * 同槽还挂着 agent-preset 等其它 provider 的按钮，不能让它们跟着消失。
       * 失败后返回 null（等于本插件在这个槽里静默消失），并把错误塞进信标。
       */
      class OpsBoundary extends react.Component {
        constructor(props) {
          super(props)
          this.state = { failed: false }
        }

        static getDerivedStateFromError() {
          return { failed: true }
        }

        componentDidCatch(error) {
          try {
            TRACE.hint = 'boundary: ' + String(error && error.message ? error.message : error)
            beacon('boundary', { hint: TRACE.hint.slice(0, 200) })
          } catch (ignored) {
            /* 信标失败也不能再抛 */
          }
        }

        render() {
          if (this.state.failed === true) return null
          return this.props.children
        }
      }
      /**
       * cordis 服务依赖：只需 slots；sessions 在 apply 内部再等。
       * 与宿主 `@deepseek-ai/dsh-client-ui-agent-preset` 的写法一致。
       */
      var inject = ['slots']

      function apply(ctx) {
        installCss()
        ctx.inject(['slots', 'sessions'], function (scoped) {
          var slots = scoped.slots
          slots.inject(PILL_SLOT, function () {
            var dispose = slots.register(
              {
                name: PILL_SLOT,
                id: 'ops-pill',
                order: 50,
                registrant: 'dsh-ops-preset/sidebar',
              },
              // 槽的渲染回调会把 owner/standardProps 作为第一个入参传进来，必须透传，
              // 否则组件拿到的是空对象（alpha.13 的 pill-props 回执正是 propKeys:""）。
              function (slotProps) {
                return jsx(
                  OpsBoundary,
                  {
                    children: jsx(OpsPill, slotProps !== null && typeof slotProps === 'object' ? slotProps : {}),
                  },
                  'boundary',
                )
              },
            )
            TRACE.registered = true
            beacon('registered')
            try {
              console.debug('[dsh-ops-sidebar] registered in', PILL_SLOT)
            } catch (error) {
              /* 控制台不可用 */
            }
            return dispose
          })
        })
      }

      exports.apply = apply
      exports.inject = inject
      return module.exports
    },
  })
})()
