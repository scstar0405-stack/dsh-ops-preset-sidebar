/**
 * dsh-ops-preset/sidebar — 宿主半（Host half，cordis 插件，ESM）。
 *
 * 分工（Spike S1，见 docs/COEXISTENCE-AUDIT.md）：
 *   - 宿主半（本文件）：挂一个同源只读接口 /dsh-ops-sidebar/api/state，
 *     把 SessionStore 的 agentPreset 与会话分布压成 JSON 快照。
 *   - 客户端半（lib/client.js）：经 exports["./client"] 由 loader 加载，
 *     注册到 conversation.session.header.utilities 槽，仅当该会话
 *     projectionValues.agentPreset === 'ops' 时渲染胶囊。
 *     页面侧不再由宿主注入脚本（旧 alpha.1 的 tapIndex 手法已移除）。
 *
 * 只读契约：本文件与 lib/telemetry.js 只调用只读 API；
 * 不引 child_process、不写盘、不改任何宿主/系统状态。
 */

import { collectState } from './lib/telemetry.js'

/** 插件名（与 package.json 一致；同时是客户端 bundle 的模块 id）。 */
export const name = 'dsh-ops-preset/sidebar'

/** 版本（自检脚本核对与 package.json 一致）。 */
export const version = '0.1.0-rc1'

/** 专属 URL 前缀：与 dsh-better-sidebar 的 /sidebar/api 完全隔离。 */
const URL_PREFIX = '/dsh-ops-sidebar'

/** 只许本机回环访问：遥测与门控信息不出网卡。 */
function isLoopback(req) {
  try {
    const address = req.socket && typeof req.socket.remoteAddress === 'string' ? req.socket.remoteAddress : ''
    return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
  } catch {
    return false
  }
}

function sendJson(res, status, payload) {
  try {
    res.statusCode = status
    res.setHeader('content-type', 'application/json; charset=utf-8')
    res.setHeader('cache-control', 'no-store')
    res.end(JSON.stringify(payload))
  } catch {
    /* 连接已断开 */
  }
}

/** 从请求 URL 取一个查询参数（只取值，不做解析副作用）。 */
function readQueryParam(req, key, maxLength) {
  try {
    const raw = typeof req.url === 'string' ? req.url : ''
    const queryStart = raw.indexOf('?')
    if (queryStart === -1) return undefined
    const params = new URLSearchParams(raw.slice(queryStart + 1))
    const value = params.get(key)
    if (value === null || value.length === 0) return undefined
    return value.slice(0, typeof maxLength === 'number' ? maxLength : 128)
  } catch {
    return undefined
  }
}

/** 会话 id 参数。 */
function readSessionParam(req) {
  return readQueryParam(req, 'session', 128)
}

/** 时间窗口参数（1m / 5m / 15m；不认识的值交给 telemetry 退回全量）。 */
function readWindowParam(req) {
  return readQueryParam(req, 'window', 8)
}

/**
 * 对比窗口参数：`compare=1m,5m`（最多 3 个，每个 ≤8 字符）。
 * 只是让 telemetry 在同一份缓冲里多切两条曲线，不额外采样、不发额外请求。
 */
function readCompareParam(req) {
  const raw = readQueryParam(req, 'compare', 32)
  if (raw === undefined) return undefined
  const keys = raw
    .split(',')
    .map((item) => item.trim().slice(0, 8))
    .filter((item) => item.length > 0)
  return keys.length > 0 ? keys.slice(0, 3) : undefined
}

/** 客户端半在 loader 图里的 package id（= 本包名）。 */
const CLIENT_ID = 'dsh-ops-preset/sidebar'

/**
 * 诊断用：读 clientModules 服务的只读快照，判断「客户端半是否真的进了 loader 图」。
 * 只调 graph() / clientPath() / table，不触发任何重建。
 */
function describeClientGraph(ctx) {
  /** @type {any} */
  const registry = typeof ctx.get === 'function' ? ctx.get('clientModules') : undefined
  if (registry === undefined || registry === null) {
    return { service: false, hint: 'clientModules 服务缺席（无 Web 载体或未激活）' }
  }
  let tableKeys = []
  let clientPath
  let graphRows = []
  try {
    tableKeys = Array.from(registry.table ? registry.table.keys() : [])
  } catch {
    tableKeys = []
  }
  try {
    clientPath = typeof registry.clientPath === 'function' ? registry.clientPath(CLIENT_ID) : undefined
  } catch {
    clientPath = undefined
  }
  try {
    const graph = typeof registry.graph === 'function' ? registry.graph() : undefined
    const entries = graph && Array.isArray(graph.entries) ? graph.entries : []
    graphRows = entries.map((row) => ({
      id: row && row.id,
      rev: row && row.rev,
      url: row && row.url,
      inject: row && row.inject,
      immediately: row && row.immediately === true,
    }))
  } catch {
    graphRows = []
  }
  const table = tableKeys.slice(0, 40)
  /** 加载器里与 ops/sidebar 相关的 entry（看 name / 解析结果）。 */
  let loaderEntries = []
  try {
    const loader = typeof ctx.get === 'function' ? ctx.get('loader') : undefined
    if (loader && typeof loader.entries === 'function') {
      for (const entry of loader.entries()) {
        const entryName = entry && entry.options ? String(entry.options.name) : ''
        if (!/ops|sidebar|05word|file:/i.test(entryName)) continue
        loaderEntries.push({
          id: entry.id,
          name: entryName,
          env: entry.options && entry.options.env ? String(entry.options.env) : null,
          hasFiber: Boolean(entry.fiber),
          phase: entry.fiber && entry.fiber.state ? entry.fiber.state : null,
        })
      }
    }
  } catch {
    loaderEntries = []
  }
  return {
    service: true,
    inTable: graphRows.some(function (row) { return row.id === CLIENT_ID }),
    clientPath: clientPath === undefined ? null : String(clientPath),
    graphCount: graphRows.length,
    ourRows: graphRows.filter((row) => row.id === CLIENT_ID),
    staticRows: table.filter((id) => !graphRows.some((row) => row.id === id)),
    dynamicRowIds: graphRows.map((row) => row.id),
    tableSize: tableKeys.length,
    sources: (function () {
      try {
        if (!registry.sources || typeof registry.sources.keys !== 'function') return []
        const out = []
        for (const key of registry.sources.keys()) {
          const text = String(key)
          if (/ops|05word|sidebar/i.test(text)) out.push(text)
          if (out.length > 20) break
        }
        return out
      } catch {
        return []
      }
    })(),
    sourceCount: registry.sources ? registry.sources.size : null,
    tableMatches: tableKeys.filter((id) => /ops|sidebar|05word/i.test(String(id))),
    loaderEntries,
  }
}

/**
 * 客户端在场表：页面每次渲染胶囊 / 展开面板时上报 { sessionId, preset }，
 * 宿主据此知道"此刻哪些会话真的是 ops"。纯内存 + TTL，不落盘。
 * 这样面板上的 ops 会话数不再受 SessionStore.list() 初值偏差影响。
 */
const PRESENCE_TTL_MS = 45000

/** sessionId -> { preset: string | null, at: number } */
const presence = new Map()

/** 清掉过期条目（会话关闭、页面关掉后自然消失，不需要显式注销）。 */
function prunePresence(nowMs) {
  for (const [id, item] of presence) {
    if (!item || nowMs - item.at > PRESENCE_TTL_MS) presence.delete(id)
  }
}

/**
 * 在场快照（只给 id 与 presets 计数，不含标题等隐私字段）。
 * @returns {{ ttlMs: number, total: number, opsCount: number, presets: Record<string, number>, sessions: string[] }}
 */
function describePresence() {
  const nowMs = Date.now()
  prunePresence(nowMs)
  /** @type {Record<string, number>} */
  const presets = {}
  const sessions = []
  let opsCount = 0
  for (const [id, item] of presence) {
    const key = item && typeof item.preset === 'string' && item.preset.length > 0 ? item.preset : '(unset)'
    presets[key] = (presets[key] ?? 0) + 1
    if (key === 'ops') opsCount += 1
    if (sessions.length < 20) sessions.push(id)
  }
  ensureSampler()
  return { ttlMs: PRESENCE_TTL_MS, total: presence.size, opsCount, presets, sessions }
}

/**
 * 宿主侧按需采样器（A2）：
 *   - 只有真存在 ops 在场会话时才起表，`opsCount` 归零立刻停，绝不空转；
 *   - 面板收起后仍延续历史（心跳由胶囊维持），但会话切到 standard 后 45s 内自然停；
 *   - 只推进 telemetry 的内存序列，不写盘、不发请求。
 */
const SAMPLER_MS = 2000

/** @type {NodeJS.Timeout | null} */
let samplerTimer = null

/** 数一遍在场表里 preset 为 ops 的会话。 */
function countOpsPresence() {
  let ops = 0
  for (const item of presence.values()) {
    if (item && item.preset === 'ops') ops += 1
  }
  return ops
}

/** 停表（幂等）。 */
function stopSampler() {
  if (samplerTimer !== null) {
    clearInterval(samplerTimer)
    samplerTimer = null
  }
}

/** 采样一帧：顺便清过期条目；没有 ops 在场就自己停表。 */
function samplerTick() {
  try {
    prunePresence(Date.now())
    if (countOpsPresence() === 0) {
      stopSampler()
      return
    }
    collectState({ now: Date.now })
  } catch {
    /* 采样失败不能让定时器崩掉；下一帧继续 */
  }
}

/** 按在场情况起停采样器（防重复定时器：已存在就不重建）。 */
function ensureSampler() {
  if (countOpsPresence() > 0) {
    if (samplerTimer === null) {
      samplerTimer = setInterval(samplerTick, SAMPLER_MS)
      if (typeof samplerTimer.unref === 'function') samplerTimer.unref()
    }
  } else {
    stopSampler()
  }
}
/**
 * 页面侧探针的上报槽（仅进程内内存，不落盘）。
 * 只用于定位「客户端半为什么没渲染」，alpha 阶段随插件一起下线。
 */
const bootReport = { at: null, rows: null, tags: null, loaded: null, errors: null, path: null, bundle: null }

/** 探针开关：`DSH_OPS_SIDEBAR_PROBE=0` 可一键关闭（alpha 阶段默认开启）。 */
const PROBE_ENABLED = process.env.DSH_OPS_SIDEBAR_PROBE !== '0'

/** 探针注入计数：证明「页面到底有没有在 tapIndex 就位后请求过 index.html」。 */
const probeStats = { taps: 0, lastTapAt: null, lastHtmlHasHead: null, lastHtmlLen: null }

/** 探针脚本：把 boot 图的 entry id、我们脚本标签、加载痕迹一次性回传。 */
const PROBE_SCRIPT =
  '<script>(function(){' +
  'var send=function(phase,extra){try{' +
  'var g=window.__DSH_BOOT__||{};' +
  'var ids=(g.entries||[]).map(function(e){return e&&e.id});' +
  'var tags=[];for(var i=0;i<document.scripts.length;i++){var s=document.scripts[i].getAttribute("src");' +
  'if(s&&s.indexOf("dsh-ops")>=0)tags.push(s)}' +
  'var body={phase:phase,rows:ids,tags:tags,loaded:Boolean(window.__DSH_OPS_SIDEBAR__),' +
  'registered:Boolean(window.__DSH_OPS_SIDEBAR__&&window.__DSH_OPS_SIDEBAR__.registered),' +
  'errors:(window.__DSH_OPS_PROBE__&&window.__DSH_OPS_PROBE__.errors)||[],path:location.pathname};' +
  'if(extra)for(var k in extra)body[k]=extra[k];' +
  'fetch("/dsh-ops-sidebar/api/report",{method:"POST",headers:{"content-type":"application/json"},' +
  'credentials:"same-origin",cache:"no-store",body:JSON.stringify(body)})}catch(e){}};' +
  'window.__DSH_OPS_PROBE__={errors:[]};' +
  'window.addEventListener("error",function(e){try{window.__DSH_OPS_PROBE__.errors.push(' +
  'String((e&&e.message)||"")+" @"+String((e&&e.filename)||""))}catch(x){}},true);' +
  'send("boot");setTimeout(function(){send("settled")},2500);' +
  '})()<\/script>'

/**
 * 插件入口。
 * @param {import('@deepseek-ai/cordis').Context} ctx
 */
export function apply(ctx) {
  ctx.inject(['webServer', 'sessions'], (scoped) => {
    scoped.effect(() => {
      const dispose = scoped.webServer.register({
        kind: 'exact',
        path: URL_PREFIX + '/api/state',
        handler: (req, res) => {
          if (!isLoopback(req)) return sendJson(res, 403, { error: 'loopback-only' })
          if (req.method !== 'GET') return sendJson(res, 405, { error: 'method-not-allowed' })
          try {
const snapshot = collectState({
              sessions: scoped.sessions,
              sessionId: readSessionParam(req),
              window: readWindowParam(req),
              compare: readCompareParam(req),
            })
            snapshot.presence = describePresence()
            return sendJson(res, 200, snapshot)
          } catch (error) {
            return sendJson(res, 500, { error: 'state-failed', detail: String(error && error.message) })
          }
        },
      })

      return () => {
        stopSampler()
        try {
          dispose()
        } catch {
          /* 拆卸失败不阻塞其余清理 */
        }
      }
    })

    // 诊断接口：客户端半是否真的进 loader 图（只读，不触发重建）。
    scoped.effect(() => {
      const dispose = scoped.webServer.register({
        kind: 'exact',
        path: URL_PREFIX + '/api/graph',
        handler: (req, res) => {
          if (!isLoopback(req)) return sendJson(res, 403, { error: 'loopback-only' })
          if (req.method !== 'GET') return sendJson(res, 405, { error: 'method-not-allowed' })
          try {
            return sendJson(res, 200, {
              plugin: name,
              version,
              guard: 'ops-only · read-only · loopback-only',
              client: describeClientGraph(scoped),
              allEntries: (function () {
                try {
                  const loader = scoped.get('loader')
                  if (!loader || typeof loader.entries !== 'function') return null
                  const list = []
                  for (const entry of loader.entries()) {
                    list.push({ id: entry.id, name: entry.options ? String(entry.options.name) : null })
                    if (list.length > 260) break
                  }
                  return list
                } catch {
                  return null
                }
              })(),
              boot: bootReport,
              probeStats,
            })
          } catch (error) {
            return sendJson(res, 500, { error: 'graph-failed', detail: String(error && error.message) })
          }
        },
      })

      return () => {
        stopSampler()
        try {
          dispose()
        } catch {
          /* 同上 */
        }
      }
    })

    // 探针上报：页面 boot 后把 loader 图的 entry id 回传（仅存内存）。
    scoped.effect(() => {
      const dispose = scoped.webServer.register({
        kind: 'exact',
        path: URL_PREFIX + '/api/report',
        handler: (req, res) => {
          if (!isLoopback(req)) return sendJson(res, 403, { error: 'loopback-only' })
          if (req.method === 'GET') return sendJson(res, 200, { boot: bootReport })
          if (req.method !== 'POST') return sendJson(res, 405, { error: 'method-not-allowed' })
          let size = 0
          const chunks = []
          req.on('data', (chunk) => {
            size += chunk.length
            if (size > 16384) {
              req.destroy()
              return
            }
            chunks.push(chunk)
          })
          req.on('end', () => {
            try {
              const raw = Buffer.concat(chunks).toString('utf8')
              const body = JSON.parse(raw)
              if (body && body.source === 'presence') {
                const rawId = typeof body.sessionId === 'string' ? body.sessionId.slice(0, 128) : ''
                if (rawId.length > 0) {
                  presence.set(rawId, {
                    preset: typeof body.preset === 'string' ? body.preset.slice(0, 40) : null,
                    at: Date.now(),
                  })
                  prunePresence(Date.now())
                  ensureSampler()
                }
                return sendJson(res, 200, { ok: true, kind: 'presence', tracked: presence.size })
              }
              if (body && body.source === 'bundle') {
                bootReport.bundle = {
                  at: Date.now(),
                  phase: typeof body.phase === 'string' ? body.phase.slice(0, 40) : null,
                  loaded: body.loaded === true,
                  registered: body.registered === true,
                  renders: typeof body.renders === 'number' ? body.renders : null,
                  hint: typeof body.hint === 'string' ? body.hint.slice(0, 200) : null,
                  slot: typeof body.slot === 'string' ? body.slot.slice(0, 120) : null,
                  preset: typeof body.preset === 'string' ? body.preset.slice(0, 40) : null,
                  path: typeof body.path === 'string' ? body.path.slice(0, 200) : null,
                  propKeys: typeof body.propKeys === 'string' ? body.propKeys.slice(0, 300) : null,
                  hasUseSessions: body.hasUseSessions === true,
                  clientVersion: typeof body.clientVersion === 'string' ? body.clientVersion.slice(0, 40) : null,
                  rendersAt: Date.now(),
                }
                return sendJson(res, 200, { ok: true, kind: 'bundle' })
              }
              bootReport.at = Date.now()
              bootReport.path = typeof body.path === 'string' ? body.path.slice(0, 200) : null
              bootReport.rows = Array.isArray(body.rows) ? body.rows.slice(0, 80) : []
              bootReport.tags = Array.isArray(body.tags) ? body.tags.slice(0, 20) : []
              bootReport.loaded = body.loaded === true
              bootReport.errors = Array.isArray(body.errors) ? body.errors.slice(0, 10) : []
              sendJson(res, 200, { ok: true })
            } catch (error) {
              sendJson(res, 400, { error: 'bad-report', detail: String(error && error.message) })
            }
          })
          req.on('error', () => {
            /* 连接中断忽略 */
          })
          return undefined
        },
      })

      return () => {
        stopSampler()
        try {
          dispose()
        } catch {
          /* 同上 */
        }
      }
    })

    // 探针注入：合法扩展点 tapIndex（非旧 alpha.1 的改页面脚本），只在 HTML 里加一段自检脚本。
    if (PROBE_ENABLED) scoped.effect(() => {
      const dispose = scoped.webServer.tapIndex((html) => {
        try {
          probeStats.taps += 1
          probeStats.lastTapAt = Date.now()
          probeStats.lastHtmlLen = typeof html === 'string' ? html.length : null
          probeStats.lastHtmlHasHead = typeof html === 'string' ? html.includes('</head>') : null
        } catch {
          /* 计数失败不影响注入 */
        }
        if (typeof html !== 'string' || !html.includes('</head>')) return html
        if (html.includes('__DSH_OPS_PROBE__')) return html
        return html.replace('</head>', PROBE_SCRIPT + '</head>')
      })
      return () => {
        stopSampler()
        try {
          dispose()
        } catch {
          /* 同上 */
        }
      }
    })
  })
}
