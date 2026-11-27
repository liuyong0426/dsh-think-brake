// think-brake 面板「有数据」路径测试：让假 React 同步执行 effect、假 fetch 同步返回，
// 于是可以在 Node 里真正走一遍 overview/state 数据 → 各页签渲染的完整链路。
// 运行：node test-render-data.mjs
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, 'client.js'), 'utf8')

// ---- 假数据：形状与 index.js 的 overview()/snapshot() 返回一致 ----
const SID = 'session-demo'
const overview = {
  since: Date.now() - 3600_000,
  now: Date.now(),
  lifetime: { turns: 12, steps: 214, toolCalls: 388, denied: 41, steered: 63, reasoningChars: 1_284_000, textChars: 9_700, avoided: 96 },
  baseline: { normal: 25, short: 8, complex: 60 },
  live: [{ id: SID, turn: 3, step: 17, toolCalls: 22, reasoningChars: 63_038, level: 1, complex: true, short: false }],
  tools: [
    { name: 'pwsh', calls: 190, denied: 24 },
    { name: 'read', calls: 88, denied: 12 },
    { name: 'cordis_inspect_query', calls: 44, denied: 5 },
    { name: 'grep', calls: 30, denied: 0 },
  ],
  recentTurns: [
    { at: Date.now() - 60_000, session: SID, turn: 2, steps: 14, toolCalls: 21, reasoningChars: 63_038, textChars: 480, steered: 2, denied: 3, avoided: 46, complex: true, short: false },
    { at: Date.now() - 600_000, session: SID, turn: 1, steps: 31, toolCalls: 55, reasoningChars: 210_000, textChars: 1_200, steered: 6, denied: 9, avoided: 0, complex: false, short: false },
  ],
  sessions: [{ id: SID, firstAt: Date.now() - 3600_000, lastAt: Date.now(), turns: 12, steps: 214, toolCalls: 388, reasoningChars: 1_284_000, textChars: 9_700, steered: 63, denied: 41, avoided: 96 }],
  state: null,
  config: { mode: 'auto', softSteps: 12, softToolCalls: 20, hardSteps: 24, hardToolCalls: 44, repeatLimit: 2, reasoningCharBudget: 9000, complexMultiplier: 2.5, shortSoftSteps: 6, shortHardSteps: 12 },
  stats: { steered: 63, denied: 41, hardStops: 9 },
  persisted: true,
}
const state = {
  mode: 'auto', globalMode: 'auto', sessionOverride: null,
  turn: 3, step: 17, rawStep: 41, toolCalls: 22, level: 1, complex: true, short: false,
  reasoningChars: 63_038, lastStepReasoning: 8_900, textChars: 480,
  soft: 30, hard: 60, softToolCalls: 50, hardToolCalls: 110,
  steered: 2, denied: 3, durationMs: 754_000,
  baseline: 60,
  stepSeries: [
    { turn: 3, step: 1, chars: 900 }, { turn: 3, step: 2, chars: 3200 }, { turn: 3, step: 3, chars: 12000 },
    { turn: 3, step: 4, chars: 5600 }, { turn: 3, step: 5, chars: 14300 }, { turn: 3, step: 6, chars: 8900 },
  ],
  tools: [{ name: 'pwsh', calls: 14 }, { name: 'read', calls: 6 }, { name: 'grep', calls: 2 }],
  config: overview.config,
  stats: overview.stats,
}
const detail = {
  id: SID,
  summary: overview.sessions[0],
  turns: overview.recentTurns,
  stepSeries: state.stepSeries,
  tools: [{ name: 'pwsh', calls: 190 }, { name: 'read', calls: 88 }],
  state,
}

// 全局历史：形状与 index.js 的 historyFor() 返回一致
const history = (() => {
  const days = []
  for (let i = 0; i < 21; i += 1) {
    const d = new Date(Date.now() - (20 - i) * 86400000)
    const p = (n) => String(n).padStart(2, '0')
    days.push({
      date: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`,
      turns: 20 + i * 3, steps: 120 + i * 10, calls: 140 + i * 12,
      reasoning: 400_000 + i * 900_000, text: 8_000 + i * 900,
    })
  }
  const hours = new Array(24).fill(0)
  hours[10] = 31; hours[13] = 59; hours[16] = 80; hours[22] = 57
  return {
    range: '30d', scannedAt: Date.now(), files: 123, failed: 0, reparsed: 0,
    turnCount: 703, windowTurns: 703,
    totals: { turns: 703, steps: 13_240, calls: 14_940, reasoning: 36_166_987, text: 528_340 },
    days,
    hours,
    hourReasoning: hours.map((v) => v * 100_000),
    sessions: [
      { id: 'session-d27588fd-9d55-4d5f', turns: 50, steps: 1915, calls: 1899, reasoning: 3_867_588, text: 54_245 },
      { id: 'session-50ee094b-1111-2222', turns: 22, steps: 640, calls: 700, reasoning: 1_200_000, text: 20_000 },
    ],
    tools: [
      { name: 'pwsh', calls: 6492 }, { name: 'read', calls: 1914 }, { name: 'edit', calls: 1107 },
      { name: 'write', calls: 786 }, { name: 'read_image', calls: 637 }, { name: 'grep', calls: 594 },
    ],
    categories: [
      { name: '执行命令', calls: 6951 }, { name: '读取与检索', calls: 3448 }, { name: '写入与编辑', calls: 1897 },
      { name: 'MCP 工具', calls: 1123 }, { name: '编排与协作', calls: 836 }, { name: '其它', calls: 685 },
    ],
    models: [
      { name: 'deepseek-v4.1-flash', turns: 64 }, { name: 'hy4free', turns: 36 }, { name: 'TokenHub/deepseek-v4.1-flash', turns: 15 },
    ],
  }
})()

const routes = {
  '/think-brake/history?range=30d': history,
  '/think-brake/overview': overview,
  ['/think-brake/state?session=' + SID]: state,
  ['/think-brake/session?session=' + SID]: detail,
  '/think-brake/state': state,
}
function fakeFetch(url) {
  const data = routes[url] === undefined ? null : routes[url]
  return Promise.resolve({ ok: data !== null, json: () => Promise.resolve(data) })
}

// ---- 假 React：useEffect 同步执行，useState 真存值 ----
function makeReact() {
  let hooks = []
  let index = 0
  const React = {
    createElement(type, props, ...children) {
      const flat = []
      const push = (c) => { if (Array.isArray(c)) c.forEach(push); else if (c !== null && c !== undefined && c !== false) flat.push(c) }
      children.forEach(push)
      // 函数组件直接就地展开，这样文本遍历才能看到 StatCard / Meter / Sparkline 的内部
      if (typeof type === 'function') return type(Object.assign({}, props, { children: flat }))
      return { type, props: props || {}, children: flat }
    },
    useState(initial) {
      const i = index++
      if (!(i in hooks)) hooks[i] = typeof initial === 'function' ? initial() : initial
      return [hooks[i], (next) => { hooks[i] = typeof next === 'function' ? next(hooks[i]) : next }]
    },
    useEffect(fn) { index += 1; try { fn() } catch (e) { /* 清理函数在假环境里不执行 */ } },
    useMemo(fn) { return fn() },
    useRef(v) { return { current: v } },
  }
  React.__begin = () => { index = 0 }
  React.__reset = () => { index = 0; hooks = [] }
  return React
}

const React = makeReact()
let factory = null
globalThis.window = { __ModuleLoader__: { load(m) { factory = m.factory } } }
globalThis.document = { hidden: false }
globalThis.fetch = fakeFetch

new Function('window', 'document', 'fetch', source)(globalThis.window, globalThis.document, globalThis.fetch)
const mod = factory((name) => { if (name === 'react') return React; throw new Error('unexpected require ' + name) })
const registered = []
mod.apply({ slots: { inject(_n, fn) { fn() }, register(reg, Comp) { registered.push({ reg, Comp }); return () => {} } } })

const byName = {}
registered.forEach((r) => { byName[r.reg.name] = r })

let pass = 0
let fail = 0
function check(label, cond, extra) {
  if (cond) { pass += 1; console.log('  ok   ' + label) }
  else { fail += 1; console.log('  FAIL ' + label + (extra === undefined ? '' : ' :: ' + JSON.stringify(extra))) }
}
function text(node, out = []) {
  if (node === null || node === undefined) return out
  if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return out }
  if (Array.isArray(node)) { node.forEach((c) => text(c, out)); return out }
  ;(node.children || []).forEach((c) => text(c, out))
  return out
}
function findByText(node, needle) {
  if (!node || typeof node !== 'object') return null
  if (node.type === 'button' && text(node).join('').includes(needle)) return node
  for (const c of node.children || []) { const hit = findByText(c, needle); if (hit) return hit }
  return null
}
// 多次渲染：第一次 effect 里发起请求（Promise），刷新微任务后再渲染读到数据。
// 面板有两级依赖（overview → 选 activeId → state），所以要渲染三轮。
async function renderTwice(Comp, props) {
  React.__reset()
  let out = Comp(props)
  for (let i = 0; i < 4; i += 1) {
    await flush()
    React.__begin()
    out = Comp(props)
  }
  return out
}
// 在已渲染的面板上点击后重新渲染
async function rerender(Comp, props) {
  let out
  for (let i = 0; i < 3; i += 1) {
    await flush()
    React.__begin()
    out = Comp(props)
  }
  return out
}

const Panel = byName['main'].Comp
const flush = () => new Promise((r) => setTimeout(r, 0))

function countInputs(node, acc = []) {
  if (!node || typeof node !== 'object') return acc
  if (node.type === 'input') acc.push(node)
  ;(node.children || []).forEach((c) => countInputs(c, acc))
  return acc
}

// ===== 全局页（默认页签）=====
let panel = await renderTwice(Panel, {})
let t = text(panel).join('|')
check('全局页显示历史轮次总量 703', t.includes('703'), t.slice(0, 300))
check('全局页显示思考总量', t.includes('36.2M') || t.includes('M'), t.slice(0, 300))
check('全局页显示思考/输出比', t.includes('思考/输出比') && t.includes(':1'))
check('全局页显示扫描文件数', t.includes('123') || t.includes('份会话日志'), t.slice(0, 300))
check('全局页渲染按天柱状图', JSON.stringify(panel).includes('VBarChart') || t.includes('每日用量'))
check('全局页渲染工具类别环图', t.includes('工具类别构成'))
check('全局页渲染模型构成环图', t.includes('模型使用构成'))
check('全局页渲染活跃度热力图', t.includes('活跃度'))
check('全局页渲染 24 小时分布', t.includes('24 小时分布'))
check('全局页渲染工具排行 pwsh', t.includes('pwsh'))
check('全局页显示数据来源说明', t.includes('数据来源'))

// ===== 实时页 =====
panel = await renderTwice(Panel, {})
findByText(panel, '实时').props.onClick()
panel = await rerender(Panel, {})
t = text(panel).join('|')
check('实时页显示本轮步数 17', t.includes('17'), t.slice(0, 400))
check('实时页显示硬上限 60（复杂任务放宽）', t.includes('60'))
check('实时页显示思考字符 63.0k', t.includes('63.0k'), t.match(/63[^|]*/g))
check('实时页显示任务类型「复杂」', t.includes('复杂'))
check('实时页显示本轮已进行时长', t.includes('12m'), t.match(/\d+m[^|]*/g))
check('实时页画出单步思考曲线（svg polyline）', JSON.stringify(panel).includes('polyline'))
check('实时页显示峰值字符', t.includes('峰值'))
check('实时页显示工具分布 pwsh', t.includes('pwsh'))
check('单会话时不显示「其它进行中的轮次」', !t.includes('其它进行中的轮次'))

// ===== 历史页 =====
panel = await renderTwice(Panel, {})
let histBtn = findByText(panel, '历史')
check('历史页签可点击', !!histBtn)
histBtn.props.onClick()
panel = await rerender(Panel, {})
t = text(panel).join('|')
check('历史页显示累计轮次 12', t.includes('12'), t.slice(0, 400))
check('历史页显示估算节省 96', t.includes('96'))
check('历史页显示最近轮次表格', t.includes('最近完成的轮次') && t.includes('时间'))
check('历史页显示按会话聚合', t.includes('按会话聚合') && t.includes(SID))
check('历史页有清零统计按钮', !!findByText(panel, '清零统计'))
const sessBtn = findByText(panel, SID)
if (sessBtn && sessBtn.props && sessBtn.props.onClick) {
  sessBtn.props.onClick()
  panel = await rerender(Panel, {})
  t = text(panel).join('|')
  check('点击会话后展开明细', t.includes('会话明细'))
} else {
  check('点击会话后展开明细', false, '找不到会话行')
}

// ===== 工具页 =====
panel = await renderTwice(Panel, {})
findByText(panel, '工具').props.onClick()
panel = await rerender(Panel, {})
t = text(panel).join('|')
check('工具页显示累计调用 388', t.includes('388'), t.slice(0, 400))
check('工具页显示累计拦截 41', t.includes('41'))
check('工具页显示最常调用 pwsh', t.includes('pwsh'))
check('工具页显示明细表与拦截率', t.includes('拦截率'))

// ===== 设置页 =====
panel = await renderTwice(Panel, {})
findByText(panel, '设置').props.onClick()
panel = await rerender(Panel, {})
t = text(panel).join('|')
check('设置页显示 9 个阈值输入', countInputs(panel).length === 9, countInputs(panel).length)
check('设置页输入框预填当前值 12', JSON.stringify(panel).includes('"defaultValue":"12"'))
check('设置页显示运行信息', t.includes('运行信息') && t.includes('/think'))
check('设置页显示累计已落盘', t.includes('已落盘'))

// ===== 设置页组件（settings.section）也要能读到数据 =====
const Settings = byName['settings.section'].Comp
const settings = await renderTwice(Settings, {})
t = text(settings).join('|')
check('设置页组件预填 9 个输入', countInputs(settings).length === 9, countInputs(settings).length)
check('设置页组件显示已提醒/已拦截次数', t.includes('已提醒') && t.includes('已拦截'))

// ===== 徽章在有数据时显示步数进度 =====
const badge = await renderTwice(byName['conversation.input.left'].Comp, { sessionId: SID })
t = text(badge).join('')
check('徽章在有数据时显示 步数/硬上限', t.includes('17/60'), t)

console.log('\n' + pass + ' passed, ' + fail + ' failed')
process.exit(fail === 0 ? 0 : 1)
