/**
 * 静态体检：client bundle 里「函数声明」与「同层 var 赋值」是否撞名。
 *
 * 背景：alpha.25 在面板里加磁盘告警循环，写了 `var diskSeries = ...`，
 * 与面板内既有的 `function diskSeries(mount)` 同名 —— var 赋值把函数覆盖成对象，
 * 点开胶囊时 `diskSeries(mount)` 抛 `diskSeries is not a function`，
 * 被外壳错误边界兜住，整个胶囊消失。这个脚本把这类事故变成一次静态检查。
 *
 * 只做缩进级的粗粒度扫描：同一缩进档的 `function NAME(` 与 `var NAME =` 若撞名即报错。
 * 不做完整作用域分析（不引第三方依赖），但对本文件这种「手工展开、无嵌套闭包」的写法足够。
 *
 * 输出一行 JSON：{ ok, shadows: [{ name, functionLine, varLine }] }
 */
import { readFileSync } from 'node:fs'

const file = process.argv[2]
if (!file) {
  console.error('usage: node probe-shadow.mjs <file>')
  process.exitCode = 2
} else {
  const lines = readFileSync(file, 'utf8').split('\n')
  /** @type {Map<string, number[]>} */
  const functions = new Map()
  /** @type {Map<string, number[]>} */
  const vars = new Map()

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    const indent = line.length - line.trimStart().length
    const text = line.trim()
    const fn = /^function\s+([A-Za-z_$][\w$]*)\s*\(/.exec(text)
    if (fn) {
      const bucket = functions.get(fn[1]) ?? []
      bucket.push(index + 1)
      functions.set(fn[1], bucket)
      functions.set(fn[1] + '@' + indent, bucket)
      continue
    }
    const v = /^var\s+([A-Za-z_$][\w$]*)\s*=/.exec(text)
    if (v) {
      const key = v[1] + '@' + indent
      const bucket = vars.get(key) ?? []
      bucket.push(index + 1)
      vars.set(key, bucket)
    }
  }

  const shadows = []
  for (const [key, varLines] of vars) {
    const fnLines = functions.get(key)
    if (!fnLines) continue
    shadows.push({ name: key.split('@')[0], functionLine: fnLines[0], varLine: varLines[0] })
  }

  const ok = shadows.length === 0
  console.log(JSON.stringify({ ok, shadows }))
  process.exitCode = ok ? 0 : 1
}
