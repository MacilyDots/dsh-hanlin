// AMC-5：结构化事件采集。默认关闭；只采集有客观来源的元数据，不采集正文/凭据。
// D4 修复：宿主 SessionEvent 结构为 { type, seq, time, data }，
// 工具结果在 data.message（ToolResultMessage），失败在 data.message.isError 与 data.error.code，
// 工具名需由 tool/call 的 data.callId → data.name 关联。旧实现读 event.tool/event.result，
// 在新宿主上恒为 null，导致采到"空骨架"事件。这里做双结构兼容。
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

const sha = (v) => crypto.createHash('sha256').update(typeof v === 'string' ? v : JSON.stringify(v)).digest('hex')
const ALLOWED = new Set(['tool/call', 'tool/result', 'tool/error', 'compaction/start', 'compaction/end', 'turn/end'])
const MAX_BYTES = 512 * 1024

export function createEventCollector({ file, fsImpl = fs, now = Date.now, maxEvents = 1000 } = {}) {
  if (typeof file !== 'string' || !file) throw new Error('AMC event collector 需要文件路径')
  const dir = path.dirname(file)
  fsImpl.mkdirSync(dir, { recursive: true })
  let rows = []
  try {
    rows = fsImpl.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l)).slice(-maxEvents)
  } catch { rows = [] }
  const seen = new Set(rows.map((r) => r.id))
  // D4：callId → 工具名，供 tool/result 归属工具名；只在内存保存，不落正文。
  const callNames = new Map()
  let closed = false

  const asObject = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : null)

  function sanitize(session, event) {
    const sid = session?.id ?? null
    const seq = Number.isSafeInteger(event?.seq) ? event.seq : null
    const type = String(event?.type ?? '')
    if (!sid || seq === null || !ALLOWED.has(type)) return null
    const data = asObject(event?.data)
    const msg = asObject(data?.message)

    // 工具调用：记录 callId→name 映射，本身不产事件行（不是结果）。
    if (type === 'tool/call') {
      const callId = typeof data?.callId === 'string' ? data.callId : null
      const name = typeof data?.name === 'string' ? data.name : null
      if (callId && name) callNames.set(callId, name.slice(0, 80))
      return null
    }

    // 新宿主结构（data.message）与旧结构（event.tool/event.result）双兼容。
    const tool = typeof msg?.toolCallId === 'string'
      ? (callNames.get(msg.toolCallId) ?? null)
      : (event?.tool?.name ?? event?.name ?? event?.toolName ?? null)
    // msg.isError === null/undefined 表示"结果未知"，
    // 原写法 `msg.isError === true ? ... : null` 会把 null 归成 false，
    // 于是未知结果被当作 completed 产出一条误报候选。这里保持三态。
    const isError = msg
      ? (msg.isError === true ? true : msg.isError === false ? false : null)
      : null
    const status = typeof event?.status === 'string' ? event.status
      : (typeof event?.result?.status === 'string' ? event.result.status
        : (isError === null ? null : (isError ? 'failed' : 'completed')))
    const exitCode = Number.isSafeInteger(event?.exitCode) ? event.exitCode
      : Number.isSafeInteger(event?.result?.exitCode) ? event.result.exitCode : null
    const errorCode = (typeof data?.error?.code === 'string' ? data.error.code : null)
      ?? (typeof event?.error?.code === 'string' ? event.error.code : null)
      ?? (typeof event?.result?.error?.code === 'string' ? event.result.error.code : null)
    // 只保存摘要/哈希，不保存 tool 输出或用户/模型正文。
    const raw = msg ? msg.content : event?.result
    const rawDigest = raw === undefined ? null : sha(raw).slice(0, 32)
    return {
      schema: 'amc-event-v1', id: null, sessionId: sid, seq, type, at: now(),
      tool: typeof tool === 'string' ? tool.slice(0, 80) : null,
      status: typeof status === 'string' ? status.slice(0, 40) : null,
      exitCode, errorCode: typeof errorCode === 'string' ? errorCode.slice(0, 80) : null,
      resultDigest: rawDigest,
    }
  }

  function observe(session, event) {
    if (closed) return { ok: false, code: 'CLOSED' }
    const row = sanitize(session, event)
    if (!row) return { ok: false, code: 'IGNORED' }
    row.id = `amc-evt-${sha([row.sessionId, row.seq, row.type, row.tool, row.status, row.errorCode]).slice(0, 20)}`
    if (seen.has(row.id)) return { ok: true, duplicate: true, event: row }
    seen.add(row.id)
    rows.push(row)
    rows = rows.slice(-maxEvents)
    let text = rows.map((r) => JSON.stringify(r)).join('\n') + '\n'
    while (Buffer.byteLength(text, 'utf8') > MAX_BYTES && rows.length > 1) {
      rows.shift(); text = rows.map((r) => JSON.stringify(r)).join('\n') + '\n'
    }
    const tmp = `${file}.${crypto.randomUUID()}.tmp`
    fsImpl.writeFileSync(tmp, text, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
    fsImpl.renameSync(tmp, file)
    return { ok: true, event: row }
  }

  return {
    observe,
    list() { return [...rows] },
    close() { closed = true },
    stats() { return { events: rows.length, bytes: Buffer.byteLength(rows.map((r) => JSON.stringify(r)).join('\n'), 'utf8') } },
  }
}
