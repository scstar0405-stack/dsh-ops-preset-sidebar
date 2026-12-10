/**
 * P1/P2 动态探针：把时间往前推，快速灌满环形缓冲，验证：
 *   1) 采样点单调增长、上限严格为 180（超过丢最旧）；
 *   2) at / cpu / mem / 各挂载点 values 与 count 等长（缺失补 null 不下标错位）；
 *   3) 时间窗口：1m / 5m / 15m 按**真实时间戳**切，不按数组尾巴切；
 *   4) 抽稀：maxPoints 生效、峰值点被保留、downsampled 标记正确；
 *   5) 非法窗口退化为 all，不抛错。
 * 只调用 collectState，不写盘、不起子进程。
 */
const tel = await import(new URL('../lib/telemetry.js', import.meta.url).href)

const base = Date.now()
const counts = []
for (let i = 0; i < 200; i += 1) {
  const snapshot = tel.collectState({ now: function () { return base + i * 1000 } })
  counts.push(snapshot && snapshot.series ? snapshot.series.count : -1)
}

const nowAt = base + 200 * 1000
const full = tel.collectState({ now: function () { return nowAt } }).series
const oneMinute = tel.collectState({ now: function () { return nowAt }, window: '1m' }).series
const fiveMinutes = tel.collectState({ now: function () { return nowAt }, window: '5m' }).series
const fifteenMinutes = tel.collectState({ now: function () { return nowAt }, window: '15m' }).series
const unknown = tel.collectState({ now: function () { return nowAt }, window: 'weird' }).series
const thinned = tel.collectState({ now: function () { return nowAt }, window: '5m', maxPoints: 30 }).series

const monotonic = counts.every(function (value, index) {
  return index === 0 ? value >= 0 : value >= counts[index - 1]
})
const aligned =
  full !== null &&
  full.at.length === full.count &&
  full.cpu.length === full.count &&
  full.mem.length === full.count
const diskAligned =
  full !== null &&
  full.disks.every(function (disk) {
    return disk.values.length === full.count
  })
const numericCpu = full !== null && full.cpu.every(function (value) {
  return value === null || (typeof value === 'number' && Number.isFinite(value))
})
const finiteMax = function (values) {
  return values.reduce(function (best, value) {
    return typeof value === 'number' && Number.isFinite(value) && (best === null || value > best) ? value : best
  }, null)
}

console.log(
  JSON.stringify({
    limit: full === null ? -1 : full.limit,
    bufferCount: full === null ? -1 : full.bufferCount,
    firstCount: counts.length > 0 ? counts[0] : -1,
    maxCount: counts.reduce(function (a, b) { return Math.max(a, b) }, -1),
    lastCount: full === null ? -1 : full.count,
    monotonic,
    aligned,
    diskAligned,
    numericCpu,
    mounts: full === null ? 0 : full.disks.length,
    hasNote: full !== null && typeof full.note === 'string' && full.note.length > 0,
    // 窗口
    windowKeys: [oneMinute, fiveMinutes, fifteenMinutes].map(function (series) { return series.window }),
    oneMinuteCount: oneMinute.count,
    oneMinuteSpanOk: oneMinute.spanMs <= 61 * 1000,
    fiveMinuteCount: fiveMinutes.count,
    fifteenMinuteSpanMs: fifteenMinutes.spanMs,
    fifteenMinuteNotFull: fifteenMinutes.coverage.full === false,
    unknownWindowKey: unknown.window,
    unknownCount: unknown.count,
    // 抽稀
    thinnedCount: thinned.count,
    thinnedDownsampled: thinned.downsampled === true,
    thinnedAligned: thinned.at.length === thinned.count && thinned.cpu.length === thinned.count,
    peakPreserved: finiteMax(thinned.cpu) === finiteMax(fiveMinutes.cpu),
  }),
)