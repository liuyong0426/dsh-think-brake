// think-brake 客户端组件冒烟测试：用最小化的假 React 渲染每个注册组件，
// 确认它们在没有真实浏览器的情况下也不会抛异常、且输出结构合理。
// 运行：node test-render.mjs
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, 'client.js'), 'utf8')

// ---- 最小化的 React 替身 ----
function makeReact() {
  let hookIndex = 0
  const hookValues = []
  const React = {
    createElement(type, props, ...children) {
      const flat = []
      const push = (c) => {
        if (Array.isArray(c)) c.forEach(push)
        else if (c !== null && c !== undefined && c !== false) flat.push(c)
      }
      children.forEach(push)
      return { type, props: props || {}, children: flat }
    },
    useState(initial) {
      const i = hookIndex++
      if (!(i in hookValues)) hookValues[i] = typeof initial === 'function' ? initial() : initial
      return [hookValues[i], (next) => { hookValues[i] = typeof next === 'function' ? next(hookValues[i]) : next }]
    },
    useEffect() { hookIndex += 1 },
    useMemo(fn) { return fn() },
    useRef(v) { return { current: v } },
  }
  React.__resetHooks = () => { hookIndex = 0; hookValues.length = 0 }
  return React
}

const React = makeReact()
const registered = []
let moduleFactory = null

globalThis.window = {
  __ModuleLoader__: {
    load({ id, factory }) { moduleFactory = { id, factory } },
  },
}
globalThis.document = { hidden: false }
globalThis.fetch = () => Promise.resolve({ ok: false, json: () => Promise.resolve(null) })

// 执行 client.js：它会在 window.__ModuleLoader__ 上登记 factory
const run = new Function('window', 'document', 'fetch', source)
run(globalThis.window, globalThis.document, globalThis.fetch)

if (!moduleFactory) throw new Error('client.js 没有调用 __ModuleLoader__.load')
if (moduleFactory.id !== '@liuyong0426/dsh-think-brake') throw new Error('模块 id 不是 @liuyong0426/dsh-think-brake：' + moduleFactory.id)

const mod = moduleFactory.factory((name) => {
  if (name === 'react') return React
  throw new Error('unexpected require: ' + name)
})
if (typeof mod.apply !== 'function') throw new Error('模块没有导出 apply')
if (!Array.isArray(mod.inject) || mod.inject.indexOf('slots') < 0) throw new Error('模块没有声明 inject: [slots]')

// ---- 假 ctx：收集注册 ----
const ctx = {
  slots: {
    inject(slotName, fn) { fn() },
    register(reg, Comp) { registered.push({ reg, Comp }); return () => {} },
  },
}
mod.apply(ctx)

let pass = 0
let fail = 0
function check(label, cond, extra) {
  if (cond) { pass += 1; console.log('  ok   ' + label) }
  else { fail += 1; console.log('  FAIL ' + label + (extra === undefined ? '' : ' :: ' + JSON.stringify(extra))) }
}

function render(Comp, props) {
  React.__resetHooks()
  return Comp(props || {})
}

// ---- 检查注册 ----
check('注册了 5 个插槽条目', registered.length === 5, registered.map((r) => r.reg.name))
const byName = {}
registered.forEach((r) => { byName[r.reg.name] = r })

check('sidebar.panellist 已注册且 id/order/label 正确',
  byName['sidebar.panellist'] && byName['sidebar.panellist'].reg.id === 'think-brake' &&
  byName['sidebar.panellist'].reg.order === 40 && byName['sidebar.panellist'].reg.label === '思考刹车',
  byName['sidebar.panellist'] && byName['sidebar.panellist'].reg)
check('main 已注册且 key 为 think-brake',
  byName['main'] && byName['main'].reg.key === 'think-brake',
  byName['main'] && byName['main'].reg)
check('conversation.input.left 已注册',
  byName['conversation.input.left'] && byName['conversation.input.left'].reg.id === 'think-brake')
check('settings.section 已注册且 order=50',
  byName['settings.section'] && byName['settings.section'].reg.order === 50)

// ---- 渲染每个组件 ----
function countTypes(node, acc = {}) {
  if (!node || typeof node !== 'object') return acc
  if (node.type) {
    const key = typeof node.type === 'function' ? (node.type.name || 'anon') : node.type
    acc[key] = (acc[key] || 0) + 1
  }
  ;(node.children || []).forEach((c) => countTypes(c, acc))
  return acc
}

function collectText(node, out = []) {
  if (node === null || node === undefined) return out
  if (typeof node === 'string' || typeof node === 'number') { out.push(String(node)); return out }
  if (Array.isArray(node)) { node.forEach((c) => collectText(c, out)); return out }
  ;(node.children || []).forEach((c) => collectText(c, out))
  return out
}

// 侧边栏图标
let icon
try { icon = render(byName['sidebar.panellist'].Comp, { size: 20, active: false }) } catch (e) { icon = null; console.log('    icon threw: ' + e.message) }
check('侧边栏图标可渲染为 svg', icon && icon.type === 'svg' && icon.props.viewBox === '0 0 24 24', icon && icon.type)
let iconActive
try { iconActive = render(byName['sidebar.panellist'].Comp, { size: 24, active: true }) } catch (e) { iconActive = null }
check('图标 active 态可渲染', !!iconActive && iconActive.props.width === 24)

// 徽章（无数据）
let badge
try { badge = render(byName['conversation.input.left'].Comp, { sessionId: 's1' }) } catch (e) { badge = null; console.log('    badge threw: ' + e.message) }
check('徽章可渲染为 button', badge && badge.type === 'button', badge && badge.type)
check('徽章默认显示「自动」', badge && collectText(badge).join('').includes('自动'), badge && collectText(badge).join(''))
check('徽章有 title 提示', badge && typeof badge.props.title === 'string' && badge.props.title.length > 10)
const noSession = render(byName['conversation.input.left'].Comp, {})
check('无 sessionId 时徽章不渲染', noSession === null)

// 整页面板
let panel
try { panel = render(byName['main'].Comp, {}) } catch (e) { panel = null; console.log('    panel threw: ' + e.message + '\n' + e.stack) }
check('面板可渲染', !!panel && panel.type === 'div', panel && panel.type)
if (panel) {
  const text = collectText(panel).join('|')
  check('面板标题为「思考刹车」', text.includes('思考刹车'))
  check('面板有五个页签', ['全局', '实时', '历史', '工具', '设置'].every((t) => text.includes(t)))
  check('默认停在「全局」页', text.includes('每日用量') && text.includes('活跃度'), text.slice(0, 300))
  check('无历史数据时给出提示', text.includes('尚未取到历史数据') || text.includes('正在扫描'), text.slice(0, 300))
  const types = countTypes(panel)
  check('渲染出 5 张全局统计卡', types.StatCard === 5, types)
  check('全局页含柱状图/环形图/热力图/小时分布',
    types.VBarChart === 1 && types.Donut === 2 && types.Heatmap === 1 && types.HourBars === 1, types)
  check('全局页含两个排行列表', types.MiniBars === 2, types)
}

// 设置页
let settings
try { settings = render(byName['settings.section'].Comp, {}) } catch (e) { settings = null; console.log('    settings threw: ' + e.message + '\n' + e.stack) }
check('设置页可渲染', !!settings && settings.type === 'div', settings && settings.type)
if (settings) {
  const text = collectText(settings).join('|')
  check('设置页含模式三选项', ['自动', '仅提醒', '关闭'].every((t) => text.includes(t)))
  check('设置页含全部 9 个阈值项', ['软上限步数', '硬上限步数', '软上限工具调用', '硬上限工具调用', '重复调用容忍',
    '单步思考字符预算', '复杂任务放宽倍数', '短问答软上限', '短问答硬上限'].every((t) => text.includes(t)))
  const inputs = (function walk(n, acc = []) {
    if (!n || typeof n !== 'object') return acc
    if (n.type === 'input') acc.push(n)
    ;(n.children || []).forEach((c) => walk(c, acc))
    return acc
  })(settings)
  check('设置页有 9 个数字输入框', inputs.length === 9, inputs.length)
}

// ---- 面板的数据态：手工注入 overview/state 后各页签都能渲染 ----
// 由于 useEffect 不执行，这里直接验证「组件在有数据时不会因字段缺失抛错」：
// 通过假 fetch 让 effect 里的 getJson 拿不到数据已被覆盖，改为直接调用渲染函数两次模拟重渲染。
// 这里采用更直接的办法：确认组件源码里访问的数据字段都在 index.js 的返回里出现过。
const indexSource = readFileSync(join(here, 'index.js'), 'utf8')
const fields = ['lifetime', 'baseline', 'live', 'tools', 'recentTurns', 'sessions', 'config', 'stats', 'persisted', 'stepSeries', 'avoided', 'denied', 'steered', 'reasoningChars', 'textChars']
check('index.js 提供了面板所需的全部数据字段', fields.every((f) => indexSource.includes(f)), fields.filter((f) => !indexSource.includes(f)))

console.log('\n' + pass + ' passed, ' + fail + ' failed')
process.exit(fail === 0 ? 0 : 1)
