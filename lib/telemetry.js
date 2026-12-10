/**
 * 只读遥测采集器（S2：CPU / 内存 / 磁盘 / 负载）。
 *
 * 红线（Spike 硬约束）：本文件**只**允许调用 Node 的只读 API
 *   - `node:os`（cpus / totalmem / freemem / loadavg / uptime / release / hostname / arch / platform）
 *   - `node:fs` 的 `statfsSync`（只做容量统计，不列目录、不读文件内容）
 *   - `process` 上的只读字段（pid / uptime / memoryUsage / versions / platform / arch）
 * 严禁出现：
 *   - child_process / exec / spawn（不执行任何命令）
 *   - fs.write* / appendFile / mkdir / rm / rename（不写盘）
 *   - 进程 / 服务 / 注册表 / 网络配置的任何修改入口
 * 静态自检脚本会按此清单扫描源码（tools/ops-sidebar-verify.ps1）。
 *
 * 采样口径（每一项都写清来源，不伪造数据）：
 *   - CPU 使用率：`os.cpus()` 的 times 增量（user+nice+sys+irq+idle），
 *     两次采样间 `busy / total`。首次无基线时返回 null 并说明原因。
 *   - 内存：`os.totalmem()` / `os.freemem()`。Windows 的 freemem 是"空闲页"，
 *     不含 standby cache，所以"已用"会系统性高于任务管理器的"使用中"，
 *     这一点在 note 里如实写明，不换算、不猜。
 *   - 磁盘：`statfsSync(mount)` 的 blocks / bfree / bavail × bsize。
 *     使用率按 POSIX 口径 `used / (used + available)`，与 `df` 一致。
 *   - 负载：`os.loadavg()`。Windows 上内核不提供 load average，该 API 恒返回
 *     [0,0,0]，因此 win32 明确标 `available: false` + `note`，不给假数。
 */
import os from 'node:os'
import { statfsSync } from 'node:fs'
import { evaluateGate, toRecords } from './gate.js'

/** 源码版本，与 package.json 保持一致（自检脚本会核对）。 */
export const PLUGIN_VERSION = '0.1.0-rc1'

/** CPU 两次采样的最小间隔：低于此值直接复用缓存，避免高频抖动。 */
const MIN_SAMPLE_INTERVAL_MS = 750

/** 单次快照最多报告的磁盘挂载点数量。 */
const MAX_MOUNTS = 12

/**
 * 趋势环形缓冲长度：450 点 × 2s ≈ 15 分钟，1m/5m/15m 三个窗口都能满覆盖。
 * 纯内存，比 60 点只多几 KB。
 */
const SERIES_LIMIT = 450

/**
 * 面板可选的时间窗口。键是客户端传的 `window` 参数，值是毫秒宽度。
 * 不在表里的参数一律退回 `all`（兼容老调用）。
 */
export const WINDOW_PRESETS = Object.freeze({
  '1m': 60 * 1000,
  '5m': 5 * 60 * 1000,
  '15m': 15 * 60 * 1000,
})

/** 单个窗口最多回多少点：与 60 单位宽的 sparkline 1:1 对齐，一格一点。 */
const DEFAULT_MAX_POINTS = 60

/** 单次快照最多报告的 CPU 核心数（防 128 核机器把回包撑大）。 */
const MAX_CORES = 32

/** Windows 上按盘符探测；其它平台只探根。 */
const WINDOWS_DRIVE_LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('')

/** 当前平台的挂载点候选（只用于 statfs 容量统计）。 */
const MOUNT_CANDIDATES =
  process.platform === 'win32'
    ? WINDOWS_DRIVE_LETTERS.map((letter) => letter + ':\\')
    : ['/']

/**
 * 安全地调 `SessionStore.list()`：任何异常都降级为空列表。
 * @param {{ list?: () => unknown }} [sessions]
 * @returns {readonly unknown[]}
 */
function safeSessionList(sessions) {
  try {
    if (sessions === null || typeof sessions !== 'object') return []
    if (typeof sessions.list !== 'function') return []
    const listed = sessions.list()
    return Array.isArray(listed) ? listed : []
  } catch {
    return []
  }
}

/** @typedef {{ total: number, idle: number }} CpuTimes */

/**
 * 读一次 CPU 时间片快照。
 * @returns {{ perCore: CpuTimes[], total: number, idle: number } | null}
 */
function readCpuTimes() {
  try {
    const cpus = os.cpus()
    if (!Array.isArray(cpus) || cpus.length === 0) return null
    const perCore = []
    let total = 0
    let idle = 0
    for (const cpu of cpus) {
      const times = cpu && cpu.times ? cpu.times : null
      if (times === null || typeof times !== 'object') continue
      const idleTicks = Number(times.idle) || 0
      const busyTicks =
        (Number(times.user) || 0) +
        (Number(times.nice) || 0) +
        (Number(times.sys) || 0) +
        (Number(times.irq) || 0)
      perCore.push({ total: idleTicks + busyTicks, idle: idleTicks })
      total += idleTicks + busyTicks
      idle += idleTicks
    }
    if (perCore.length === 0) return null
    return { perCore, total, idle }
  } catch {
    return null
  }
}

/** 模块级基线：插件加载即取一次，第一次请求通常就有可用增量。 */
let baseline = readCpuTimes()
let baselineAt = Date.now()
/** 最近一次成功计算的 CPU 结果（供高频请求复用）。 */
let cpuCache = null

/**
 * 趋势环形缓冲：只在内存里保留最近 SERIES_LIMIT 个**真实**采样点
 * （缓存复用的请求不入队，避免把同一次采样重复画成一段平线）。
 * 纯内存、不落盘、进程退出即消失。
 * @type {{ at: number, cpu: number | null, mem: number | null, disks: { mount: string, percent: number | null }[] }[]}
 */
const series = []

/**
 * 入队一个采样点并裁剪到 SERIES_LIMIT。
 * @param {number} at
 * @param {number | null} cpu
 * @param {number | null} mem
 * @param {{ mount: string, usedPercent: number | null }[]} mounts
 */
function pushSeries(at, cpu, mem, mounts) {
  try {
    series.push({
      at,
      cpu: typeof cpu === 'number' && Number.isFinite(cpu) ? Math.round(cpu * 10) / 10 : null,
      mem: typeof mem === 'number' && Number.isFinite(mem) ? Math.round(mem * 10) / 10 : null,
      disks: (Array.isArray(mounts) ? mounts : []).slice(0, 8).map(function (mount) {
        return {
          mount: String(mount.mount),
          percent:
            typeof mount.usedPercent === 'number' && Number.isFinite(mount.usedPercent)
              ? Math.round(mount.usedPercent * 10) / 10
              : null,
        }
      }),
    })
    while (series.length > SERIES_LIMIT) series.shift()
  } catch (error) {
    /* 趋势是加分项：入队失败绝不影响主快照 */
  }
}

/**
 * 把环形缓冲摊平成客户端好画的结构：每个序列一条等长数组，
 * 缺失点用 null（客户端据此断线，不补 0、不伪造）。
 *
 * 支持 `{ window: '1m'|'5m'|'15m', maxPoints }`：
 *   - 先按**真实时间戳**切窗口（不是按数组下标截尾巴）；
 *   - 超长时等步长抽稀，但每桶强制保留 CPU 最高的那点，避免把尖峰抽没；
 *   - 回包里带 `spanMs` / `coverage.full`，客户端据此如实标"只覆盖了多久"。
 * 不传 window（或传不认识的值）→ 全量返回，兼容 alpha.20 的调用。
 * `compare` 给对比模式：同一份缓冲切出额外窗口曲线（不额外采样）。
 * @param {{ window?: string, maxPoints?: number, compare?: string[] }} [options]
 * @returns {object}
 */
/**
 * 单独取一个窗口的 CPU 曲线（对比模式用：同一份缓冲、不额外采样、不发额外请求）。
 * 抽稀规则与主序列一致：等步长分桶，每桶保留 CPU 最高点。
 * @param {string} key 窗口键（1m/5m/15m；不认识 → 全量）
 * @param {number} nowMs 参考时刻
 * @param {number} maxPoints 抽稀上限
 * @returns {{window: string, windowMs: number|null, count: number, spanMs: number, at: number[], cpu: (number|null)[]}}
 */
function windowCurve(key, nowMs, maxPoints) {
  const requested = typeof key === 'string' ? key : 'all'
  const windowMs = Object.prototype.hasOwnProperty.call(WINDOW_PRESETS, requested) ? WINDOW_PRESETS[requested] : 0
  const all = series.slice()
  const picked =
    windowMs > 0
      ? all.filter(function (point) {
          return point.at >= nowMs - windowMs
        })
      : all
  const limit = Number.isFinite(maxPoints) ? Math.max(8, Math.min(SERIES_LIMIT, Math.floor(maxPoints))) : DEFAULT_MAX_POINTS
  let points = picked
  if (picked.length > limit) {
    const stride = picked.length / limit
    const kept = []
    for (let slot = 0; slot < limit; slot += 1) {
      const from = Math.floor(slot * stride)
      const to = Math.max(from + 1, Math.floor((slot + 1) * stride))
      let best = picked[from]
      for (let index = from + 1; index < to && index < picked.length; index += 1) {
        const candidate = picked[index].cpu
        const current = best.cpu
        if (typeof candidate === 'number' && (typeof current !== 'number' || candidate > current)) {
          best = picked[index]
        }
      }
      kept.push(best)
    }
    points = kept
  }
  const firstAt = points.length > 0 ? points[0].at : null
  const lastAt = points.length > 0 ? points[points.length - 1].at : null
  return {
    window: windowMs > 0 ? requested : 'all',
    windowMs: windowMs > 0 ? windowMs : null,
    count: points.length,
    spanMs: firstAt !== null && lastAt !== null && lastAt >= firstAt ? lastAt - firstAt : 0,
    at: points.map(function (point) {
      return point.at
    }),
    cpu: points.map(function (point) {
      return point.cpu
    }),
  }
}

/**
 * 把请求里的对比窗口列表（最多 3 个）展开成曲线。
 * @param {string[]|undefined} list
 * @param {number} nowMs
 * @param {number} maxPoints
 * @returns {object[]}
 */
function compareCurves(list, nowMs, maxPoints) {
  const keys = Array.isArray(list) ? list : []
  const out = []
  for (const key of keys.slice(0, 3)) {
    if (typeof key !== 'string' || key.length === 0) continue
    out.push(windowCurve(key, nowMs, maxPoints))
  }
  return out
}

function seriesSnapshot(options) {
  const opts = options !== null && typeof options === 'object' ? options : {}
  const requested = typeof opts.window === 'string' ? opts.window : 'all'
  const windowMs = Object.prototype.hasOwnProperty.call(WINDOW_PRESETS, requested) ? WINDOW_PRESETS[requested] : 0
  const windowKey = windowMs > 0 ? requested : 'all'

  const nowMs = Number.isFinite(opts.nowMs) ? opts.nowMs : Date.now()
  const all = series.slice()
  const cut = windowMs > 0 ? nowMs - windowMs : 0
  const picked =
    windowMs > 0
      ? all.filter(function (point) {
          return point.at >= cut
        })
      : all

  const limit = Number.isFinite(opts.maxPoints)
    ? Math.max(8, Math.min(SERIES_LIMIT, Math.floor(opts.maxPoints)))
    : DEFAULT_MAX_POINTS
  let points = picked
  let downsampled = false
  if (picked.length > limit) {
    downsampled = true
    const stride = picked.length / limit
    const kept = []
    for (let slot = 0; slot < limit; slot += 1) {
      const from = Math.floor(slot * stride)
      const to = Math.max(from + 1, Math.floor((slot + 1) * stride))
      let best = picked[from]
      for (let index = from + 1; index < to && index < picked.length; index += 1) {
        const candidate = picked[index].cpu
        const current = best.cpu
        if (typeof candidate === 'number' && (typeof current !== 'number' || candidate > current)) {
          best = picked[index]
        }
      }
      kept.push(best)
    }
    points = kept
  }

  /** @type {Map<string, (number | null)[]>} */
  const table = new Map()
  for (const point of points) {
    for (const disk of point.disks) {
      if (!table.has(disk.mount)) table.set(disk.mount, [])
    }
  }
  const mounts = []
  for (const [mount, values] of table) {
    for (const point of points) {
      const hit = point.disks.find(function (disk) {
        return disk.mount === mount
      })
      values.push(hit ? hit.percent : null)
    }
    mounts.push({ mount, values })
  }

  const firstAt = points.length > 0 ? points[0].at : null
  const lastAt = points.length > 0 ? points[points.length - 1].at : null
  const spanMs = firstAt !== null && lastAt !== null && lastAt >= firstAt ? lastAt - firstAt : 0
  const requestedMs = windowMs > 0 ? windowMs : null

  return {
    window: windowKey,
    windowMs: requestedMs,
    limit: SERIES_LIMIT,
    bufferCount: all.length,
    count: points.length,
    downsampled,
    spanMs,
    coverage: {
      requestedMs,
      spanMs,
      full: requestedMs === null ? true : spanMs >= requestedMs * 0.9,
    },
    at: points.map(function (point) {
      return point.at
    }),
    cpu: points.map(function (point) {
      return point.cpu
    }),
    mem: points.map(function (point) {
      return point.mem
    }),
    disks: mounts.slice(0, 8),
    compare: compareCurves(opts.compare, nowMs, limit),
    note:
      '仅驻留内存的最近 ' +
      String(SERIES_LIMIT) +
      ' 个采样点（窗口 ' +
      windowKey +
      '），不落盘、进程重启即清空',
  }
}

/** 由两次快照算使用率（0–100，一位小数）。 */
function percentOf(prev, next) {
  const totalDelta = next.total - prev.total
  const idleDelta = next.idle - prev.idle
  if (!Number.isFinite(totalDelta) || totalDelta <= 0) return null
  const busy = totalDelta - idleDelta
  if (busy < 0) return null
  const value = (busy / totalDelta) * 100
  if (!Number.isFinite(value)) return null
  return Math.round(Math.min(100, Math.max(0, value)) * 10) / 10
}

/**
 * CPU 快照（带节流）。
 * @param {number} nowMs
 * @returns {object}
 */
function cpuSnapshot(nowMs) {
  const model = (function () {
    try {
      const cpus = os.cpus()
      const first = Array.isArray(cpus) && cpus.length > 0 ? cpus[0] : null
      return first && typeof first.model === 'string' ? first.model.trim() : null
    } catch {
      return null
    }
  })()
  const speedMHz = (function () {
    try {
      const cpus = os.cpus()
      const first = Array.isArray(cpus) && cpus.length > 0 ? cpus[0] : null
      const speed = first ? Number(first.speed) : NaN
      return Number.isFinite(speed) && speed > 0 ? speed : null
    } catch {
      return null
    }
  })()

  const next = readCpuTimes()
  const elapsed = nowMs - baselineAt
  const canCompute = baseline !== null && next !== null && elapsed >= MIN_SAMPLE_INTERVAL_MS

  if (!canCompute) {
    if (cpuCache !== null) {
      return { ...cpuCache, cached: true, ageMs: Math.max(0, nowMs - cpuCache.at) }
    }
    return {
      available: false,
      percent: null,
      cores: [],
      model,
      speedMHz,
      count: (function () {
        try {
          return os.cpus().length
        } catch {
          return null
        }
      })(),
      intervalMs: MIN_SAMPLE_INTERVAL_MS,
      cached: false,
      ageMs: null,
      note: '首次采样：CPU 使用率需要两次相邻采样，下一次请求即返回',
    }
  }

  const cores = []
  const limit = Math.min(next.perCore.length, MAX_CORES)
  for (let index = 0; index < limit; index += 1) {
    cores.push(percentOf(baseline.perCore[index], next.perCore[index]))
  }

  cpuCache = {
    available: true,
    percent: percentOf(baseline, next),
    cores,
    model,
    speedMHz,
    count: next.perCore.length,
    intervalMs: elapsed,
    cached: false,
    ageMs: 0,
    note: '',
  }
  baseline = next
  baselineAt = nowMs
  return cpuCache
}

/**
 * 内存快照（口径如实标注）。
 * @returns {object}
 */
function memorySnapshot() {
  const total = (function () {
    try {
      const value = os.totalmem()
      return Number.isFinite(value) ? value : null
    } catch {
      return null
    }
  })()
  const free = (function () {
    try {
      const value = os.freemem()
      return Number.isFinite(value) ? value : null
    } catch {
      return null
    }
  })()
  const used = total !== null && free !== null ? Math.max(0, total - free) : null
  const percent = total !== null && used !== null && total > 0 ? Math.round((used / total) * 1000) / 10 : null
  const process_ = (function () {
    try {
      const usage = process.memoryUsage()
      return {
        rssBytes: Number.isFinite(usage.rss) ? usage.rss : null,
        heapUsedBytes: Number.isFinite(usage.heapUsed) ? usage.heapUsed : null,
        heapTotalBytes: Number.isFinite(usage.heapTotal) ? usage.heapTotal : null,
        externalBytes: Number.isFinite(usage.external) ? usage.external : null,
      }
    } catch {
      return { rssBytes: null, heapUsedBytes: null, heapTotalBytes: null, externalBytes: null }
    }
  })()
  return {
    available: total !== null && free !== null,
    totalBytes: total,
    freeBytes: free,
    usedBytes: used,
    usedPercent: percent,
    note:
      process.platform === 'win32'
        ? 'Windows 的 os.freemem() 只含空闲页，不含 standby cache，"已用"会高于任务管理器的"使用中"'
        : '',
    process: process_,
  }
}

/**
 * 磁盘快照：逐个挂载点 statfs（只读），失败的挂载点单独记录。
 * @returns {object}
 */
function diskSnapshot() {
  const mounts = []
  const skipped = []
  let scanned = 0
  for (const mount of MOUNT_CANDIDATES) {
    if (mounts.length >= MAX_MOUNTS) break
    try {
      const stats = statfsSync(mount)
      scanned += 1
      const blockSize = Number(stats.bsize)
      if (!Number.isFinite(blockSize) || blockSize <= 0) {
        skipped.push({ mount, reason: 'block-size' })
        continue
      }
      const blocks = Number(stats.blocks)
      const free = Number(stats.bfree)
      const avail = Number(stats.bavail)
      if (!Number.isFinite(blocks) || blocks <= 0) {
        skipped.push({ mount, reason: 'no-blocks' })
        continue
      }
      const totalBytes = blocks * blockSize
      const freeBytes = Number.isFinite(free) ? free * blockSize : null
      const availBytes = Number.isFinite(avail) ? avail * blockSize : freeBytes
      const usedBytes = freeBytes === null ? null : Math.max(0, totalBytes - freeBytes)
      const denominator = usedBytes !== null && availBytes !== null ? usedBytes + availBytes : null
      mounts.push({
        mount,
        fs: typeof stats.type === 'number' ? stats.type : null,
        totalBytes,
        freeBytes,
        availBytes,
        usedBytes,
        usedPercent:
          denominator !== null && denominator > 0
            ? Math.round((usedBytes / denominator) * 1000) / 10
            : null,
        error: null,
      })
    } catch (error) {
      const code = error && typeof error.code === 'string' ? error.code : 'unknown'
      // 无盘符 / 空光驱 / 未挂载卷：正常现象，只计数不报错。
      skipped.push({ mount, reason: code })
    }
  }
  return {
    available: mounts.length > 0,
    mounts,
    scanned,
    skippedCount: skipped.length,
    skipped: skipped.slice(0, 4),
    note: process.platform === 'win32' ? '按盘符 A:\\–Z:\\ 逐个 statfs，无介质盘符会被跳过' : '',
  }
}

/**
 * 负载快照：Windows 上没有 load average，如实标注 N/A。
 * @returns {object}
 */
function loadSnapshot() {
  const isWindows = process.platform === 'win32'
  let values = null
  try {
    const raw = os.loadavg()
    if (Array.isArray(raw) && raw.length === 3) {
      values = raw.map((value) => {
        const num = Number(value)
        return Number.isFinite(num) ? Math.round(num * 100) / 100 : null
      })
    }
  } catch {
    values = null
  }
  // Windows 恒返回 [0,0,0]：这是"没有该指标"，不是"负载为 0"。
  const zeroOnWindows = isWindows && Array.isArray(values) && values.every((value) => value === 0)
  const available = !isWindows && values !== null
  return {
    available,
    values: available ? values : null,
    load1: available && values ? values[0] : null,
    load5: available && values ? values[1] : null,
    load15: available && values ? values[2] : null,
    runQueue: null,
    note: isWindows
      ? 'Windows 内核不提供 Unix load average（os.loadavg() 恒为 0），本项标 N/A；参考 CPU 使用率与内存占用'
      : zeroOnWindows
        ? 'loadavg 返回全 0，按不可用处理'
        : '',
    platformSupports: !isWindows,
  }
}

/**
 * 组装一份只读状态快照。
 * @param {object} input
 * @param {{ list?: () => unknown } | undefined} input.sessions SessionStore（可缺席）
 * @param {string | undefined} input.sessionId 页面自报的会话 id（可缺席）
 * @param {() => number} [input.now] 时钟（测试可注入）
 * @returns {object} JSON 可序列化快照
 */
export function collectState({ sessions, sessionId, window: windowKey, maxPoints, compare, now = () => Date.now() }) {
  const nowMs = now()
  const records = toRecords(safeSessionList(sessions))
  const gate = evaluateGate(records, sessionId)
  const cpu = (function () {
    try {
      return cpuSnapshot(nowMs)
    } catch (error) {
      return {
        available: false,
        percent: null,
        cores: [],
        model: null,
        speedMHz: null,
        count: null,
        intervalMs: MIN_SAMPLE_INTERVAL_MS,
        cached: false,
        ageMs: null,
        note: 'CPU 采样失败：' + String(error && error.message),
      }
    }
  })()
  const memory = (function () {
    try {
      return memorySnapshot()
    } catch (error) {
      return {
        available: false,
        totalBytes: null,
        freeBytes: null,
        usedBytes: null,
        usedPercent: null,
        note: '内存采样失败：' + String(error && error.message),
        process: { rssBytes: null, heapUsedBytes: null, heapTotalBytes: null, externalBytes: null },
      }
    }
  })()
  const disks = (function () {
    try {
      return diskSnapshot()
    } catch (error) {
      return {
        available: false,
        mounts: [],
        scanned: 0,
        skippedCount: 0,
        skipped: [],
        note: '磁盘采样失败：' + String(error && error.message),
      }
    }
  })()
  const load = (function () {
    try {
      return loadSnapshot()
    } catch (error) {
      return {
        available: false,
        values: null,
        load1: null,
        load5: null,
        load15: null,
        runQueue: null,
        note: '负载采样失败：' + String(error && error.message),
        platformSupports: process.platform !== 'win32',
      }
    }
  })()

  // 只有算出了新的 CPU 使用率才入队（缓存复用不入队）。
  if (cpu.cached !== true) pushSeries(nowMs, cpu.percent, memory.usedPercent, disks.mounts)

  return {
    plugin: {
      name: 'dsh-ops-preset/sidebar',
      version: PLUGIN_VERSION,
      stage: 'S2',
      readonly: true,
      sampling: { minIntervalMs: MIN_SAMPLE_INTERVAL_MS },
    },
    observedAt: new Date(nowMs).toISOString(),
    gate,
    cpu,
    memory,
    disks,
    load,
    series: seriesSnapshot({ window: windowKey, maxPoints, nowMs, compare }),
    host: {
      platform: process.platform,
      arch: process.arch,
      release: (function () {
        try {
          return os.release()
        } catch {
          return null
        }
      })(),
      hostname: (function () {
        try {
          return os.hostname()
        } catch {
          return null
        }
      })(),
      uptimeSec: (function () {
        try {
          const value = os.uptime()
          return Number.isFinite(value) ? Math.round(value) : null
        } catch {
          return null
        }
      })(),
      bootTime: (function () {
        try {
          const value = os.uptime()
          return Number.isFinite(value) ? new Date(nowMs - value * 1000).toISOString() : null
        } catch {
          return null
        }
      })(),
      processUptimeSec: Math.round(process.uptime()),
      pid: process.pid,
      nodeVersion: process.versions && process.versions.node ? process.versions.node : null,
    },
    sessions: {
      total: records.length,
      opsCount: gate.opsSessions.length,
      presets: summarisePresets(records),
      source: 'session-store.header',
      note: 'host 侧 list() 只带建会话初值；切过预设的会话以客户端投影为准',
    },
  }
}

/**
 * 会话 preset 分布（只出现 id 的计数，不含标题等隐私字段）。
 * @param {{ agentPreset: string | undefined }[]} records
 * @returns {Record<string, number>}
 */
function summarisePresets(records) {
  /** @type {Record<string, number>} */
  const counts = {}
  for (const record of records) {
    const key = record.agentPreset ?? '(unset)'
    counts[key] = (counts[key] ?? 0) + 1
  }
  return counts
}
