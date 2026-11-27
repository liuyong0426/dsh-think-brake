// 历史会话日志扫描器：把 DSH 落盘的会话日志聚合成「全局统计」，供面板画图表。
//
// 为什么需要它：插件自己的 metrics.json 只记得装好之后跑过的轮次，用户打开面板看到的
// 永远是近几天的一小撮数据。DSH 本来就把每一轮都写进了 sessions/**/session.v4.jsonl.zstd，
// 扫一遍就能得到「这台机器上所有会话」的真实思考量——这才是「全局」该有的样子。
//
// 日志格式（实测）：多个独立 zstd frame 首尾相接，必须按 magic 28 B5 2F FD 切开逐帧解压；
// 单次 zstdDecompressSync 只能解出第一帧，后面会报 Unknown frame descriptor。
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
const MAX_TURNS = 20000
const CACHE_VERSION = 2

/** 把「多 frame 串联」的 zstd 文件拆开逐帧解压，拼成一段文本。 */
export function decompressFrames(file) {
  const buf = fs.readFileSync(file)
  const parts = []
  let start = buf.indexOf(MAGIC, 0)
  while (start >= 0 && start < buf.length) {
    const next = buf.indexOf(MAGIC, start + 4)
    const end = next < 0 ? buf.length : next
    try {
      parts.push(zlib.zstdDecompressSync(buf.subarray(start, end)).toString('utf8'))
    } catch {
      // 尾部残帧或版本差异：跳过这一帧，不让整份日志失败
    }
    start = next
  }
  return parts.join('')
}

const countBlocks = (blocks) => {
  if (!Array.isArray(blocks)) return { reasoning: 0, text: 0 }
  let reasoning = 0
  let text = 0
  for (const b of blocks) {
    if (!b || typeof b !== 'object') continue
    const len = typeof b.text === 'string' ? b.text.length : 0
    if (b.type === 'reasoning') reasoning += len
    else if (b.type === 'text') text += len
  }
  return { reasoning, text }
}

/** 从一份会话日志里抽出每轮（turn）的聚合指标。 */
export function parseSession(file) {
  const sid = path.basename(path.dirname(file))
  let raw
  try {
    raw = decompressFrames(file)
  } catch {
    return null
  }
  if (!raw) return null
  const turns = []
  let cur = null
  const push = () => {
    if (cur && (cur.steps > 0 || cur.calls > 0)) turns.push(cur)
    cur = null
  }
  for (const line of raw.split('\n')) {
    if (!line || line.charCodeAt(0) !== 123) continue // 只处理 '{' 开头的 JSON 行
    let ev
    try {
      ev = JSON.parse(line)
    } catch {
      continue
    }
    const t = ev.type
    const d = ev.data || {}
    if (t === 'turn/start') {
      push()
      cur = {
        sid,
        turn: Number(d.turn) || turns.length + 1,
        at: Number(ev.time) || 0,
        steps: 0,
        calls: 0,
        reasoning: 0,
        text: 0,
        model: '',
        tools: {},
      }
    } else if (!cur) {
      continue
    } else if (t === 'step/start') {
      cur.steps += 1
    } else if (t === 'tool/call') {
      cur.calls += 1
      const name = typeof d.name === 'string' ? d.name : ''
      if (name) cur.tools[name] = (cur.tools[name] || 0) + 1
    } else if (t === 'assistant/message') {
      const c = countBlocks((d.message || {}).content)
      cur.reasoning += c.reasoning
      cur.text += c.text
    } else if (t === 'request/context') {
      if (!cur.model && typeof d.model === 'string') cur.model = d.model
    } else if (t === 'turn/end') {
      cur.ended = Number(ev.time) || cur.at
      push()
    }
  }
  push()
  return turns
}

/** 递归找所有 session.v4.jsonl.zstd。 */
export function listSessionFiles(root) {
  const out = []
  const walk = (dir, depth) => {
    if (depth > 5) return
    let entries
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      const full = path.join(dir, e.name)
      if (e.isDirectory()) walk(full, depth + 1)
      else if (e.name === 'session.v4.jsonl.zstd') out.push(full)
    }
  }
  walk(root, 0)
  return out
}

const pad2 = (n) => String(n).padStart(2, '0')
const dayOf = (ms) => {
  const d = new Date(ms)
  if (Number.isNaN(d.getTime())) return null
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

/** 工具名归一化成「类别」，给环图用。 */
const TOOL_CATEGORY = [
  [/^(read|read_image|glob|grep|list|ls|search|web_search|web_fetch|view)/i, '读取与检索'],
  [/^(edit|write|multiedit|multi_edit|apply_patch|patch|notebook|create|delete|move|rename)/i, '写入与编辑'],
  [/^(pwsh|powershell|bash|sh|shell|exec|run|run_code|terminal|spawn|subprocess|node|python)/i, '执行命令'],
  [/^(job_|todo|todo_write|ask_user|skill|compress|decompress|present|subagent|workflow|agent|team)/i, '编排与协作'],
  [/^mcp__/i, 'MCP 工具'],
]
const categoryOf = (name) => {
  for (const [re, label] of TOOL_CATEGORY) if (re.test(name)) return label
  return '其它'
}

/** 把 turns 聚合成面板要用的形状。 */
export function aggregate(turns) {
  const days = new Map()
  const sessions = new Map()
  const tools = new Map()
  const models = new Map()
  const categories = new Map()
  const hours = new Array(24).fill(0)
  const hourReasoning = new Array(24).fill(0)
  const totals = { turns: 0, steps: 0, calls: 0, reasoning: 0, text: 0 }

  for (const t of turns) {
    totals.turns += 1
    totals.steps += t.steps || 0
    totals.calls += t.calls || 0
    totals.reasoning += t.reasoning || 0
    totals.text += t.text || 0

    const day = dayOf(t.at)
    if (day) {
      const d = days.get(day) || { date: day, turns: 0, steps: 0, calls: 0, reasoning: 0, text: 0 }
      d.turns += 1
      d.steps += t.steps || 0
      d.calls += t.calls || 0
      d.reasoning += t.reasoning || 0
      d.text += t.text || 0
      days.set(day, d)
      const hr = new Date(t.at).getHours()
      hours[hr] += 1
      hourReasoning[hr] += t.reasoning || 0
    }

    const s = sessions.get(t.sid) || {
      id: t.sid, turns: 0, steps: 0, calls: 0, reasoning: 0, text: 0,
      firstAt: t.at || 0, lastAt: t.at || 0,
    }
    s.turns += 1
    s.steps += t.steps || 0
    s.calls += t.calls || 0
    s.reasoning += t.reasoning || 0
    s.text += t.text || 0
    if (t.at && (!s.firstAt || t.at < s.firstAt)) s.firstAt = t.at
    if (t.at && t.at > s.lastAt) s.lastAt = t.at
    sessions.set(t.sid, s)

    if (t.tools) {
      for (const [name, n] of Object.entries(t.tools)) {
        tools.set(name, (tools.get(name) || 0) + n)
        const cat = categoryOf(name)
        categories.set(cat, (categories.get(cat) || 0) + n)
      }
    }
    if (t.model) models.set(t.model, (models.get(t.model) || 0) + 1)
  }

  const dayList = [...days.values()].sort((a, b) => (a.date < b.date ? -1 : 1))
  return {
    totals,
    days: dayList,
    hours,
    hourReasoning,
    sessions: [...sessions.values()].sort((a, b) => b.reasoning - a.reasoning),
    tools: [...tools.entries()].map(([name, calls]) => ({ name, calls })).sort((a, b) => b.calls - a.calls),
    categories: [...categories.entries()].map(([name, calls]) => ({ name, calls })).sort((a, b) => b.calls - a.calls),
    models: [...models.entries()].map(([name, turns]) => ({ name, turns })).sort((a, b) => b.turns - a.turns),
  }
}

/**
 * 扫描 + 按文件缓存。
 * 缓存结构：{ version, files: { [absPath]: { mtime, size, turns } } }
 * 只有 mtime/size 变过的文件才重新解压，所以日常增量扫描是毫秒级。
 */
export function scanHistory({ sessionsRoot, cacheFile, now = Date.now() }) {
  const files = []
  let unreadable = 0
  for (const f of listSessionFiles(sessionsRoot)) {
    try {
      const st = fs.statSync(f)
      files.push({ f, mtime: st.mtimeMs, size: st.size })
    } catch {
      unreadable += 1
    }
  }

  let prev = null
  try {
    const parsed = JSON.parse(fs.readFileSync(cacheFile, 'utf8'))
    if (parsed && parsed.version === CACHE_VERSION && parsed.files) prev = parsed.files
  } catch {
    prev = null
  }

  const nextFiles = {}
  const allTurns = []
  let reparsed = 0
  let failed = 0
  for (const m of files) {
    const hit = prev && prev[m.f]
    let turns
    if (hit && hit.mtime === m.mtime && hit.size === m.size && Array.isArray(hit.turns)) {
      turns = hit.turns
    } else {
      const r = parseSession(m.f)
      if (!r) {
        failed += 1
        continue
      }
      turns = r
      reparsed += 1
    }
    nextFiles[m.f] = { mtime: m.mtime, size: m.size, turns }
    for (const t of turns) allTurns.push(t)
  }

  allTurns.sort((a, b) => (a.at || 0) - (b.at || 0))
  const kept = allTurns.length > MAX_TURNS ? allTurns.slice(allTurns.length - MAX_TURNS) : allTurns

  const result = {
    version: CACHE_VERSION,
    scannedAt: now,
    files: files.length,
    unreadable,
    failed,
    reparsed,
    turnCount: kept.length,
    turns: kept,
  }
  if (reparsed > 0 || !prev) {
    try {
      fs.mkdirSync(path.dirname(cacheFile), { recursive: true })
      fs.writeFileSync(cacheFile, JSON.stringify({ version: CACHE_VERSION, files: nextFiles }))
    } catch {
      // 缓存写失败不影响本次返回
    }
  }
  return result
}

/** 按时间范围切片：today / 7d / 30d / all。 */
export function sliceRange(turns, range, now = Date.now()) {
  if (range === 'all' || !range) return turns
  const day = 86400000
  const todayStart = new Date(now)
  todayStart.setHours(0, 0, 0, 0)
  const start = range === 'today' ? todayStart.getTime() : now - (range === '7d' ? 7 : 30) * day
  return turns.filter((t) => (t.at || 0) >= start)
}

export const RANGES = ['today', '7d', '30d', 'all']
