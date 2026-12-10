#!/usr/bin/env node
// 契约测试环境：静音客户端半的控制台面包屑（不影响断言）。
console.warn = console.debug = () => {}
/**
 * dsh-ops-preset/sidebar — 客户端契约静态自检（无需浏览器、无需宿主）。
 *
 * 校验三件事，全部对应真实框架行为（见 docs/COEXISTENCE-AUDIT.md）：
 *   1. bundle 形态：`window.__ModuleLoader__.load` 自注册、单 factory、无子资源；
 *   2. slot 注册形状：对齐宿主 `@deepseek-ai/dsh-client-ui-agent-preset`
 *      的 `register(meta, () => element)` + `inject: () => ({ hooks })`；
 *   3. ops 门控：projectionValues.agentPreset === 'ops' 才渲染，
 *      其它值（standard/ptc/minimal/缺失）一律返回 null（零 DOM）。
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import vm from 'node:vm'

const here = dirname(fileURLToPath(import.meta.url))
const bundlePath = join(here, '..', 'lib', 'client.js')
const source = readFileSync(bundlePath, 'utf8')

const failures = []
const checks = []
function check(name, pass, detail) {
  checks.push({ name, pass, detail })
  if (!pass) failures.push(`${name}${detail === undefined ? '' : ` — ${detail}`}`)
}

// ---- 1. bundle 形态 -------------------------------------------------------
let captured
const windowStub = {
  __ModuleLoader__: {
    load(record) {
      captured = record
    },
  },
}
vm.runInNewContext(source, { window: windowStub, console }, { filename: bundlePath })

check('bundle 自注册 __ModuleLoader__.load', captured !== undefined)
if (captured === undefined) {
  console.log(JSON.stringify({ ok: false, failures }, null, 2))
  process.exit(1)
}
check('bundle id 为包名', captured.id === 'dsh-ops-preset/sidebar', String(captured.id))
check('bundle 只有 factory、无 chunk 列表', typeof captured.factory === 'function' && captured.chunks === undefined)

// ---- React / react-dom 桩 -------------------------------------------------
const elements = []
function element(type, props) {
  const node = { type, props: props ?? {} }
  elements.push(node)
  return node
}
// 极简 react.Component：ops 的 OpsBoundary 是 class 组件，桩里必须提供基类。
class Component {
  constructor(props) {
    this.props = props
    this.state = {}
  }

  setState(patch) {
    this.state = { ...this.state, ...(typeof patch === 'function' ? patch(this.state) : patch) }
  }
}

const reactStub = {
  Component,
  Fragment: Symbol('Fragment'),
  useState(initial) {
    return [typeof initial === 'function' ? initial() : initial, () => {}]
  },
  useCallback(fn) {
    return fn
  },
  useMemo(fn) {
    return fn()
  },
  useRef(value) {
    return { current: value }
  },
  useEffect() {},
  useLayoutEffect() {},
  useSyncExternalStore() {
    throw new Error('useSyncExternalStore 不应被调用：门控走 useSessions hook')
  },
}
const jsxRuntimeStub = { jsx: element, jsxs: element, Fragment: reactStub.Fragment }
const reactDomStub = { createPortal: (node) => node }

const moduleExports = captured.factory((spec) => {
  if (spec === 'react') return reactStub
  if (spec === 'react/jsx-runtime') return jsxRuntimeStub
  if (spec === 'react-dom') return reactDomStub
  throw new Error(`unexpected require: ${spec}`)
})

check('exports.apply 存在', typeof moduleExports.apply === 'function')
check('exports.inject 为数组', Array.isArray(moduleExports.inject))

// ---- 2. slot 注册形状 -----------------------------------------------------
const store = {
  snapshot: { byId: {} },
  getSnapshot() {
    return store.snapshot
  },
  subscribe() {
    return () => {}
  },
}

const registered = []
let disposed = 0
const slots = {
  inject(name, cb) {
    check('slots.inject 目标为 utilities 槽', name === 'conversation.session.header.utilities', name)
    const dispose = cb()
    return () => {
      if (typeof dispose === 'function') dispose()
    }
  },
  register(meta, render) {
    registered.push({ meta, render })
    return () => {
      disposed += 1
    }
  },
}
const ctx = {
  inject(deps, cb) {
    check('ctx.inject 依赖含 slots/sessions', deps.includes('slots') && deps.includes('sessions'), deps.join(','))
    return cb({ slots, sessions: { list: store } })
  },
}
moduleExports.apply(ctx)

check('恰好注册 1 个槽', registered.length === 1, String(registered.length))
const reg = registered[0]
check('槽名匹配', reg?.meta?.name === 'conversation.session.header.utilities')
check('槽 id 为 ops-pill', reg?.meta?.id === 'ops-pill', String(reg?.meta?.id))
check('registrant 已声明', reg?.meta?.registrant === 'dsh-ops-preset/sidebar', String(reg?.meta?.registrant))
check('第二参为「返回元素的函数」', typeof reg?.render === 'function' && typeof reg.render().type === 'function')
check('不注册 inject（改为 standardProps 取数，与宿主 AgentPresetLabel 同路）', reg?.meta?.inject === undefined, String(reg?.meta?.inject))
check('render() 自身不塞 sessionId/useSessions（只包 children，其余全靠槽注入）', (() => { const p = reg.render().props ?? {}; return !('sessionId' in p) && !('useSessions' in p) && 'children' in p })())

// ---- 3. ops 门控 ----------------------------------------------------------
function renderWith(preset) {
  store.snapshot = {
    byId: {
      s1: preset === undefined ? {} : { projectionValues: { agentPreset: preset } },
    },
  }
  elements.length = 0
  // 组件通过 props.useSessions(selector) 取数；这里直接给出 hook 形状。
  const useSessions = (selector) => selector(store.getSnapshot())
  let node = reg.render()
  let guard = 0
  while (node !== null && typeof node.type === 'function' && node.props['data-dsh-ops-pill'] === undefined && guard < 5) {
    // class 组件（OpsBoundary）不能直接调用，按 React 的方式实例化后再取其 render()
    if (/^class[\s{]/.test(String(node.type))) {
      const instance = new node.type(node.props)
      node = instance.state.failed === true ? null : instance.render()
    } else {
      node = node.type({ ...node.props, useSessions, sessionId: 's1' })
    }
    guard += 1
  }
  return node
}

const opsNode = renderWith('ops')
check('ops 会话渲染胶囊', opsNode !== null && opsNode.props['data-dsh-ops-pill'] === '1')
check('胶囊不自动展开面板', !elements.some((n) => n.props && n.props.className === 'dsh-ops-sb-panel'))

for (const other of ['standard', 'ptc', 'minimal', 'ops ', 'OPS', undefined]) {
  const node = renderWith(other)
  check(`非 ops(${String(other)}) 渲染 null`, node === null, String(node))
}

// 缺 useSessions（框架未提升 hook）时静默退出，不抛错。
store.snapshot = { byId: { s1: { projectionValues: { agentPreset: 'ops' } } } }
// 边界先剥掉，再直接调内层组件：没有 useSessions 时必须静默返回 null。
const bareWrapped = reg.render({ sessionId: 's1' })
const bare = bareWrapped.props.children.type({ sessionId: 's1' })
check('缺 hook 时静默返回 null', bare === null)

// ---- 4. 槽 props 契约（D2）------------------------------------------------
// 槽给的 standardProps 必须原样透传，不能被 render() 内部吞掉：
// alpha.13 的 pill-props 回执 propKeys:"" 就是这么来的。
const passthroughHook = (selector) => selector(store.getSnapshot())
const fakeT = (key) => String(key)
const wrapped = reg.render({ sessionId: 'sx', useSessions: passthroughHook, t: fakeT })
check('render(slotProps) 返回元素', wrapped !== null && typeof wrapped === 'object')
check('render 结果被 OpsBoundary 包裹', typeof wrapped?.type === 'function' && wrapped.type.name === 'OpsBoundary', String(wrapped?.type?.name))
const innerProps = wrapped?.props?.children?.props ?? {}
check('sessionId 透传到胶囊', innerProps.sessionId === 'sx', String(innerProps.sessionId))
check('useSessions 透传到胶囊', innerProps.useSessions === passthroughHook)
check('t 透传到胶囊', innerProps.t === fakeT)

// 边界语义：捕获错误即返回 null（只牺牲自己），正常时原样放行 children。
const boundaryInstance = new wrapped.type(wrapped.props)
check('边界初始 failed=false', boundaryInstance.state.failed === false)
check('边界 render 放行 children', boundaryInstance.render() === wrapped.props.children)
check('getDerivedStateFromError 置 failed', wrapped.type.getDerivedStateFromError(new Error('x')).failed === true)
boundaryInstance.state.failed = true
check('边界失败后渲染 null', boundaryInstance.render() === null)

// ---- 5. bundle 内形状契约（防止实现细节被悄悄改掉）-------------------------
for (const [label, needle] of [
  ['sparkline 按时间轴映射 x', 'xOf(index)'],
  ['sparkline 阈值分档', 'data-level'],
  ['sparkline 迷你变体', "variant === 'inline'"],
  ['面板轮询常量', 'POLL_MS = 3000'],
  ['在场心跳常量', 'PRESENCE_INTERVAL_MS = 15000'],
]) {
  check(`bundle 含 ${label}`, source.includes(needle), needle)
}
check('bundle 无 localStorage 写', !/localStorage\s*\.\s*(setItem|removeItem|clear)/.test(source))
check('bundle 无全局键盘监听', !/addEventListener\(\s*['"](keydown|keyup|keypress)['"]/.test(source))
const report = {
  ok: failures.length === 0,
  passed: checks.filter((c) => c.pass).length,
  total: checks.length,
  failures,
}
console.log(JSON.stringify(report, null, 2))
process.exit(report.ok ? 0 : 1)
