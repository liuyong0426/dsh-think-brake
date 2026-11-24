// 对话内「本轮战报」卡片的测试：
//   1) Host 侧 /think-brake/turn 能按结束 seq 精确定位那一轮；
//   2) Client 侧 TurnReport 组件在有数据时渲染步数/调用/思考字符，
//      无数据（found:false）时返回 null 不占位。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const dir = path.dirname(fileURLToPath(import.meta.url))
process.env.DSH_HOME = process.env.DSH_HOME || path.join(process.env.TEMP || '.', 'tb-home-turn')

let pass = 0
let fail = 0
const check = (name, ok, extra) => {
  if (ok) { pass += 1; console.log('  ok   ' + name) }
  else { fail += 1; console.log('  FAIL ' + name + (extra === undefined ? '' : ' :: ' + JSON.stringify(extra))) }
}

// ---------- Host 侧 ----------
const calls = { on: [], effect: [], route: null, sections: [] }
const fakeCtx = {
  fiber: { entry: {} },
  on: (event, handler) => { calls.on.push([event, handler]); return () => {} },
  effect: (fn) => { calls.effect.push(fn); const d = fn(); return typeof d === 'function' ? d : () => {} },
  get: () => undefined,
  systemPrompt: { section: (s) => { calls.sections.push(s); return () => {} } },
  tools: { guard: () => () => {} },
  webServer: { register: (r) => { calls.route = r; return () => {} } },
}
const host = await import('file:///' + path.join(dir, 'index.js').replace(/\\/g, '/'))
host.apply(fakeCtx, { mode: 'auto', debug: false })

const callRoute = async (method, urlPath, body) => {
  const req = {
    method,
    url: urlPath,
    headers: { host: '127.0.0.1:54229' },
    on: (ev, cb) => {
      if (ev === 'data' && body !== undefined) cb(Buffer.from(JSON.stringify(body)))
      if (ev === 'end') cb()
    },
    destroy: () => {},
  }
  let status = 0
  let payload = null
  const res = {
    writeHead: (s) => { status = s },
    end: (text) => { try { payload = JSON.parse(text) } catch { payload = text } },
  }
  await calls.route.handler(req, res)
  return { status, payload }
}

const sid = 'session-turn-test'
const onSession = calls.on.filter(([e]) => e === 'session/event').map(([, h]) => h)[0]
check('session/event 监听器已注册', typeof onSession === 'function')

// 造一轮：turn/start -> 若干 pre-step -> turn/end(seq=777)
onSession({ id: sid }, { type: 'turn/start', data: { turn: 1 } })
const onPre = calls.on.filter(([e]) => e === 'agent/pre-step').map(([, h]) => h)[0]
for (let step = 1; step <= 5; step += 1) {
  await onPre({ agent: { id: sid }, turn: 1, step }, async () => ({ kind: 'enter', messages: [] }))
}
onSession({ id: sid }, { type: 'turn/end', seq: 777, data: { turn: 1, reason: { kind: 'completed' } } })

const exact = await callRoute('GET', '/think-brake/turn?session=' + sid + '&seq=777')
check('GET /turn 返回 200', exact.status === 200, exact.status)
check('/turn 按结束 seq 精确命中', exact.payload?.found === true && exact.payload?.turn?.turn === 1, exact.payload?.turn)
check('/turn 记录本轮步数（相对首次看到本轮时的基线）', exact.payload?.turn?.steps === 4, exact.payload?.turn?.steps)
check('/turn 带基线供前端算估算', exact.payload?.baseline?.normal === 25, exact.payload?.baseline)

const fallback = await callRoute('GET', '/think-brake/turn?session=' + sid + '&seq=900')
check('/turn 在 seq 更晚时回退到最近一轮', fallback.payload?.found === true && fallback.payload?.turn?.turn === 1)

const miss = await callRoute('GET', '/think-brake/turn?session=session-unknown&seq=5')
check('/turn 对未知会话返回 found:false', miss.status === 200 && miss.payload?.found === false, miss.payload)

// ---------- Client 侧 ----------
const source = fs.readFileSync(path.join(dir, 'client.js'), 'utf8')
const slotCalls = []
const turnData = {
  found: true,
  baseline: { normal: 25, short: 8, complex: 60 },
  turn: {
    session: sid, turn: 1, at: Date.now(), endSeq: 777, durationMs: 125000,
    steps: 5, toolCalls: 9, reasoningChars: 4321, textChars: 120,
    level: 1, steered: 2, denied: 1, complex: true, short: false, avoided: 55,
    endReason: 'completed',
  },
}
globalThis.window = {
  __ModuleLoader__: {
    load: (def) => { globalThis.__factory = def.factory },
  },
}
globalThis.fetch = async (url) => {
  const text = String(url)
  const body = text.includes('/think-brake/turn') ? turnData : {}
  return { ok: true, json: async () => body }
}
const fakeDocument = { hidden: false, visibilityState: 'visible' }
new Function('window', 'document', 'fetch', source)(globalThis.window, fakeDocument, globalThis.fetch)
check('client.js 通过 __ModuleLoader__ 注册 factory', typeof globalThis.__factory === 'function')

// 带状态的最小 React：useState 持久化、useEffect 立即执行，
// 这样 fetch 的 promise 落地后再渲染一次就能看到真实内容。
let hookStates = []
let hookCursor = 0
let effects = []
const fakeReact = {
  createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat(9) }),
  useState: (initial) => {
    const i = hookCursor++
    if (hookStates[i] === undefined) hookStates[i] = typeof initial === 'function' ? initial() : initial
    const set = (v) => { hookStates[i] = typeof v === 'function' ? v(hookStates[i]) : v }
    return [hookStates[i], set]
  },
  useEffect: (fn) => { effects.push(fn) },
}
const renderTurn = async (props, rounds = 4) => {
  let tree = null
  for (let i = 0; i < rounds; i += 1) {
    hookCursor = 0
    effects = []
    tree = TurnReport(props)
    effects.forEach((fn) => { try { fn() } catch {} })
    await new Promise((r) => setTimeout(r, 0))
  }
  return tree
}
const clientCtx = {
  slots: {
    inject: (name, fn) => { const out = fn(); slotCalls.push({ name, out }); return () => {} },
    register: (reg, comp) => ({ reg, comp }),
  },
}
const fakeRequire = (name) => {
  if (name === 'react') return fakeReact
  throw new Error('module not available: ' + name)
}
globalThis.__factory(fakeRequire).apply(clientCtx)

const turnSlot = slotCalls.find((s) => s.name === 'conversation.chat.turnTail')
check('注册了 conversation.chat.turnTail', !!turnSlot, slotCalls.map((s) => s.name))
check('turnTail 注册 id 为 think-brake', turnSlot?.out?.reg?.id === 'think-brake', turnSlot?.out?.reg)
check('turnTail 注册 order 为 30', turnSlot?.out?.reg?.order === 30)

const TurnReport = turnSlot.out.comp
// 无数据时（fetch 未 resolve / found:false）必须不渲染，避免对话流里出现空壳
const emptyTree = TurnReport({ sessionId: '', seq: -1, turn: 1 })
check('无 session/seq 时不渲染', emptyTree === null, emptyTree)

const tree = await renderTurn({ sessionId: sid, seq: 777, turn: 1 })
check('有 session/seq 时渲染战报容器', !!tree && typeof tree === 'object')
const flat = []
const walk = (n) => {
  if (n === null || n === undefined) return
  if (Array.isArray(n)) { n.forEach(walk); return }
  if (typeof n === 'string' || typeof n === 'number') { flat.push(String(n)); return }
  if (n.children) n.children.forEach(walk)
}
walk(tree)
const text = flat.join(' ')
check('战报标题存在', text.includes('本轮战报'), text.slice(0, 120))
check('战报显示步数', text.includes('步数 5'), text)
check('战报显示工具调用数', text.includes('工具 9'), text)
check('战报显示思考字符', text.includes('思考 4321'), text)
check('战报标注复杂任务', text.includes('复杂任务'), text)
check('战报显示拦截次数', text.includes('拦截 1'), text)
check('战报显示估算少走步数', text.includes('估算少走 55'), text)
check('战报说明估算不是对照实验', text.includes('不是对照实验'), text)

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail === 0 ? 0 : 1)
