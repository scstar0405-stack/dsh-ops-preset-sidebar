#!/usr/bin/env node
/**
 * 胶囊摘要读数的行为探针（不依赖 React、不依赖网络）。
 *
 * 为什么不只做字符串断言：alpha.26 的教训是「断言全绿但界面炸」——
 * `diskSeries is not a function` 属于运行时才暴露的问题。
 * 这里把 pillPercent / mountUsedPercent / worstLevel 三个纯函数从 bundle 里抠出来真跑一遍，
 * 确认「缺数据 → N/A / null」「多读数取最差档」这两条降级契约在实际执行时成立。
 *
 * 用法：node tools/probe-pill.mjs <path-to-lib/client.js>
 * 输出：JSON { ok, checks[], error? }；全部通过时 exit=0。
 */
'use strict'

import fs from 'node:fs'

function extractFunction(source, name) {
  const start = source.indexOf('function ' + name + '(')
  if (start < 0) throw new Error('function ' + name + ' not found')
  let depth = 0
  let index = source.indexOf('{', start)
  if (index < 0) throw new Error('function ' + name + ' has no body')
  for (let i = index; i < source.length; i += 1) {
    const ch = source[i]
    if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) return source.slice(start, i + 1)
    }
  }
  throw new Error('function ' + name + ' body not closed')
}

function main() {
  const target = process.argv[2]
  if (!target) {
    console.log(JSON.stringify({ ok: false, error: 'usage: probe-pill.mjs <client.js>' }))
    process.exitCode = 2
    return
  }
  const source = fs.readFileSync(target, 'utf8')
  const names = ['levelOf', 'percentText', 'pillPercent', 'mountUsedPercent', 'worstLevel']
  const parts = names.map((name) => extractFunction(source, name))
  // eslint-disable-next-line no-new-func
  const factory = new Function(parts.join('\n') + '\nreturn { pillPercent, mountUsedPercent, worstLevel }')
  const api = factory()

  const checks = []
  const expect = (label, actual, wanted) => {
    const pass = JSON.stringify(actual) === JSON.stringify(wanted)
    checks.push({ label, pass, actual, wanted })
  }

  const snapshot = {
    disks: {
      available: true,
      mounts: [
        { mount: 'C:\\', usedPercent: 64.7 },
        { mount: 'D:\\', usedPercent: 76.7 },
      ],
    },
  }

  expect('pillPercent(64.7) → 整数百分比', api.pillPercent(64.7), '65%')
  expect('pillPercent(0) → 0%（不被当成缺数）', api.pillPercent(0), '0%')
  expect('pillPercent(null) → N/A', api.pillPercent(null), 'N/A')
  expect('pillPercent(NaN) → N/A', api.pillPercent(NaN), 'N/A')

  expect('mountUsedPercent 取到 C 盘', api.mountUsedPercent(snapshot, 'C'), 64.7)
  expect('mountUsedPercent 盘符大小写不敏感', api.mountUsedPercent(snapshot, 'c'), 64.7)
  expect('mountUsedPercent 缺该盘 → null', api.mountUsedPercent(snapshot, 'Z'), null)
  expect('mountUsedPercent disks.available=false → null',
    api.mountUsedPercent({ disks: { available: false, mounts: snapshot.disks.mounts } }, 'C'), null)
  expect('mountUsedPercent 无 disks 字段 → null', api.mountUsedPercent({ memory: { usedPercent: 5 } }, 'C'), null)
  expect('mountUsedPercent data 为 null → null', api.mountUsedPercent(null, 'C'), null)

  expect('worstLevel 三读数取最差（磁盘 crit）', api.worstLevel(11.1, 31.5, 91.2), 'crit')
  expect('worstLevel 全安全 → ok', api.worstLevel(11.1, 31.5, 64.7), 'ok')
  expect('worstLevel 中间档 → warn', api.worstLevel(11.1, 80, 64.7), 'warn')
  expect('worstLevel 全缺数 → ok（不误报）', api.worstLevel(null, null, null), 'ok')

  const failed = checks.filter((item) => item.pass !== true)
  console.log(JSON.stringify({ ok: failed.length === 0, checks, failed: failed.length }, null, 2))
  process.exitCode = failed.length === 0 ? 0 : 1
}

try {
  main()
} catch (error) {
  console.log(JSON.stringify({ ok: false, error: String(error && error.message ? error.message : error) }))
  process.exitCode = 1
}
