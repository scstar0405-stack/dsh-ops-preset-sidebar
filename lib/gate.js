/**
 * ops 门控：纯函数，无副作用、无 I/O。
 *
 * 门控数据源（宿主角）是会话头的 `agentPreset` 字段：
 *   SessionStore.list() -> Session[].header.agentPreset
 *   （<DSH 安装目录>\resources\app\dsh\node_modules\@deepseek-ai\dsh-session\src\types.ts:135）
 *
 * 客户端侧的等价物是 session summary 的 `projectionValues.agentPreset`
 * （dsh-client-agent-preset 的 projection 会把会话头折叠进来）。本插件的
 * 页面脚本没有客户端服务上下文，所以门控判定统一放在宿主半完成，
 * 页面只读 `gate.active`——判定与渲染分离，避免页面侧猜状态。
 */

/** 视为 ops 的 preset id。 */
export const OPS_PRESET_ID = 'ops'

/**
 * 把 SessionStore 的会话列表压成门控所需的极简记录。
 * 任何异常字段都被降级为 undefined，绝不抛出——门控失败时宁可沉默。
 * @param {readonly unknown[] | undefined} sessions
 * @returns {{ id: string, agentPreset: string | undefined }[]}
 */
/**
 * 从会话对象里取 agentPreset，兼容宿主内部的三种投影形态：
 *   1. `session.header.agentPreset`（字符串，握手头）
 *   2. `session.projectionValues.agentPreset`（客户端 hook 读到的形态）
 *   3. `session.projections.agentPreset = { ver, seq, val }`（投影记录）
 * 只读，取不到就返回 undefined（绝不猜测）。
 * @param {Record<string, unknown>} session
 * @param {Record<string, unknown>} header
 * @returns {string | undefined}
 */
function pickPreset(session, header) {
  // 投影优先：header 里的 preset 是建会话时的初值，切预设后只有投影会更新。
  const containers = [session.projectionValues, session.projections]
  for (const container of containers) {
    if (container === null || typeof container !== 'object') continue
    const slot = /** @type {any} */ (container).agentPreset
    if (typeof slot === 'string' && slot.length > 0) return slot
    if (slot !== null && typeof slot === 'object') {
      const value = /** @type {any} */ (slot).val
      if (typeof value === 'string' && value.length > 0) return value
    }
  }
  const direct = [header.agentPreset, session.agentPreset]
  for (const value of direct) {
    if (typeof value === 'string' && value.length > 0) return value
  }
  return undefined
}

export function toRecords(sessions) {
  if (!Array.isArray(sessions)) return []
  const out = []
  for (const session of sessions) {
    if (session === null || typeof session !== 'object') continue
    const header = /** @type {{ agentPreset?: unknown }} */ (session.header ?? {})
    const rawId = session.id ?? header.id
    const id = typeof rawId === 'string' ? rawId : ''
    if (id === '') continue
    const preset = pickPreset(session, header)
    out.push({ id, agentPreset: preset })
  }
  return out
}

/**
 * 判定门控。
 *
 * - 给定 `sessionId`（页面能自报会话 id 时）：严格按该会话判定，别处的 ops
 *   会话不得把本会话的 UI 点亮。
 * - 未给 `sessionId`：退化为「是否存在 ops 会话」，并回传命中列表，供文档
 *   与调试使用。这一档是 Spike S1 的兜底语义，升级路径见 docs。
 *
 * @param {{ id: string, agentPreset: string | undefined }[]} records
 * @param {string | undefined} sessionId
 * @returns {{ active: boolean, mode: 'session' | 'any', session: string | null, known: boolean, opsSessions: string[] }}
 */
export function evaluateGate(records, sessionId) {
  const list = Array.isArray(records) ? records : []
  const opsSessions = list.filter((record) => record.agentPreset === OPS_PRESET_ID).map((record) => record.id)
  if (typeof sessionId === 'string' && sessionId.length > 0) {
    const hit = list.find((record) => record.id === sessionId)
    return {
      active: hit !== undefined && hit.agentPreset === OPS_PRESET_ID,
      mode: 'session',
      session: sessionId,
      known: hit !== undefined,
      opsSessions,
    }
  }
  return {
    active: opsSessions.length > 0,
    mode: 'any',
    session: null,
    known: false,
    opsSessions,
  }
}
