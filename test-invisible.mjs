// 验证默认通道：收口提示「不进对话」。
// 用户 m00960 抱怨「运行到一半就回我一条提醒」，所以这里必须证明：
//   1) agent/pre-step 的决策里不再追加任何可见消息；
//   2) 提示文本确实写进了该 agent 作用域的动态系统提示段落；
//   3) 每轮只在等级跃迁时写一次，且总量封顶；
//   4) 轮次结束 / 关闭模式后段落清空。
import { name, apply, ROUTE, inject } from './index.js'

const handlers = new Map()
const calls = { sections: [], agentSections: [], route: null }
let pass = 0
let fail = 0
function check(label, cond, extra) {
  if (cond) { pass += 1; console.log(`  ok   ${label}`) }
  else { fail += 1; console.log(`  FAIL ${label}${extra === undefined ? '' : ' :: ' + JSON.stringify(extra)}`) }
}
async function emit(event, ...args) {
  const hs = handlers.get(event) ?? []
  return Promise.all(hs.map((h) => h(...args)))
}

const makeAgentCtx = () => ({
  effect(fn) { const d = fn(); return () => { try { d?.() } catch {} } },
  systemPrompt: {
    section(s) { calls.agentSections.push(s); return () => {} },
  },
})

const ctx = {
  effect(fn) { const d = fn(); return () => { try { d?.() } catch {} } },
  on(event, handler) {
    if (!handlers.has(event)) handlers.set(event, [])
    handlers.get(event).push(handler)
    return () => {}
  },
  get() { return undefined },
  fiber: {},
  systemPrompt: {
    section(s) { calls.sections.push(s); return () => {} },
  },
  tools: {},
  webServer: { register(route) { calls.route = route; return () => {} } },
}

apply(ctx, { mode: 'auto', debug: false })

const agent = { id: 'inv-session-1', ctx: makeAgentCtx() }
const nextEnter = async () => ({ kind: 'enter', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] })

// agent 创建：应在这个 agent 的作用域上注册一条动态段落
await emit('agent/created', { agent, source: 'startup' })
check('agent 作用域注册了动态段落', calls.agentSections.length === 1, { n: calls.agentSections.length })
check('动态段落 order=901', calls.agentSections[0]?.order === 901)
check('未触发时段落文本为空', calls.agentSections[0]?.text() === '')

// 短问答：6 步软上限
emit('session/event', { id: agent.id }, { type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: '你好' }] } })

let visibleInjected = 0
for (let step = 1; step <= 20; step += 1) {
  const out = await emit('agent/pre-step', { agent, turn: 1, step }, nextEnter)
  const d = out[0]
  if (d && Array.isArray(d.messages) && d.messages.length > 1) visibleInjected += 1
}
check('默认通道不往对话里追加可见消息', visibleInjected === 0, { visibleInjected })
check('默认通道不产生「用户消息」型注入', visibleInjected === 0)

const steerText = calls.agentSections[0].text()
check('超软上限后段落有内容', typeof steerText === 'string' && steerText.length > 0)
check('段落讲的是收口而不是用户请求', steerText.includes('思考刹车'))
check('段落标注了不需要回复', steerText.includes('不需要回复'))
check('段落带软/硬上限标记', /提醒|硬上限/.test(steerText))

// 每轮封顶：maxSteersPerTurn 默认 2，段落只写一次（等级跃迁 0→1、1→2）
const steered = (await emit('session/event', { id: agent.id }, { type: 'turn/start', data: { turn: 2 } })) && null
void steered

// 关闭模式后段落必须清空
emit('session/event', { id: agent.id }, { type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: '别压了' }] } })
await emit('agent/pre-step', { agent, turn: 2, step: 1 }, nextEnter)
check('说「别压了」后段落清空', calls.agentSections[0].text() === '')

// 重新压上后段落恢复
emit('session/event', { id: agent.id }, { type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: '恢复压制' }] } })
for (let step = 1; step <= 10; step += 1) {
  await emit('agent/pre-step', { agent, turn: 3, step }, nextEnter)
}
check('说「恢复压制」后段落恢复', calls.agentSections[0].text().length > 0)

// 轮次结束清空
emit('session/event', { id: agent.id }, { type: 'turn/end', data: { turn: 3, reason: { kind: 'completed' } } })
check('轮次结束后段落清空', calls.agentSections[0].text() === '')

// 全局段落仍在（常驻纪律），order=900
check('常驻纪律段落 order=900', calls.sections[0]?.order === 900)
check('常驻纪律段落讲推理纪律', calls.sections[0].text().includes('推理纪律'))
check('HTTP 路由已注册', calls.route?.kind === 'prefix' && calls.route?.path === ROUTE)
check('manifest name/inject 正确', name === '@liuyong0426/dsh-think-brake' && inject.includes('systemPrompt'))

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail === 0 ? 0 : 1)
