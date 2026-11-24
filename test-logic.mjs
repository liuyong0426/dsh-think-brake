// think-brake 逻辑自测：用假的 ctx 驱动真实 index.js 的 handler，不碰正在运行的会话。
import { apply, name, ROUTE, inject } from './index.js'

const calls = { preStep: [], preExec: [], sections: [] }
const listeners = new Map()

function makeCtx() {
  const ctx = {
    effect(fn, label) { const d = fn(); return () => { if (typeof d === 'function') d() } },
    on(event, handler) {
      if (!listeners.has(event)) listeners.set(event, [])
      listeners.get(event).push(handler)
      return () => {}
    },
    systemPrompt: {
      section(s) { calls.sections.push(s); return () => {} },
    },
    webServer: { register(route) { calls.route = route; return () => {} } },
    get(key) { return undefined },
    fiber: {},
  }
  return ctx
}

const ctx = makeCtx()
// 这里显式打开 injectSteeringMessages，专门测「兼容的可见通道」；
// 默认（不可见）通道由 test-invisible.mjs 单独覆盖。
apply(ctx, { mode: 'auto', debug: true, injectSteeringMessages: true })

// 累计数据会落盘到 $DSH_HOME/think-brake/metrics.json，重跑时先清零，
// 否则「轮次 +1」这类断言会被上一次运行留下的记录干扰。
await callRoute('POST', ROUTE + '/reset', {})

async function emit(event, ...args) {
  const hs = listeners.get(event) || []
  return Promise.all(hs.map((h) => h(...args)))
}

let pass = 0
let fail = 0
function check(label, cond, extra) {
  if (cond) { pass += 1; console.log(`  ok   ${label}`) }
  else { fail += 1; console.log(`  FAIL ${label}${extra === undefined ? '' : ' :: ' + JSON.stringify(extra)}`) }
}

const agent = { id: 'test-session-1' }
const nextEnter = async () => ({ kind: 'enter', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] })

console.log('manifest:', { name, ROUTE, inject })

// --- 短问答：应自动收紧到 6/12 步 ---
emit('session/event', { id: agent.id }, { type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: '你好' }] } })
await emit('agent/pre-step', { agent, turn: 1, step: 1 }, nextEnter)
check('短问答第 1 步不提醒', calls.preStep.length === 0)

let decisions = []
for (let step = 2; step <= 7; step += 1) {
  const out = await emit('agent/pre-step', { agent, turn: 1, step }, nextEnter)
  decisions.push(out[0])
}
const steered7 = decisions.filter((d) => d && d.messages && d.messages.length > 1)
check('短问答第 7 步触发提醒', steered7.length >= 1, { steered: steered7.length })
check('提醒文本带软上限标记', steered7.length > 0 && steered7[0].messages.at(-1).content[0].text.includes('提醒'))

// --- 硬上限后拦只读工具（短问答硬上限 12 步 / 22 次调用）---
let denied = 0
let allowed = 0
for (let i = 0; i < 30; i += 1) {
  const out = await emit('tools/pre-execute', { name: 'read', arguments: { file: `/f${i}.txt` }, agent }, async () => ({ kind: 'allow' }))
  if (out[0] && out[0].kind === 'deny') denied += 1
  else allowed += 1
}
check('硬上限后只读工具被拦', denied > 0, { denied, allowed })

// --- 完全重复调用：repeatLimit=2 表示同参调用最多放行 2 次，第 3 次拦 ---
const rep1 = await emit('tools/pre-execute', { name: 'grep', arguments: { pattern: 'x', path: 'a' }, agent: { id: 'test-session-2' } }, async () => ({ kind: 'allow' }))
const rep2 = await emit('tools/pre-execute', { name: 'grep', arguments: { path: 'a', pattern: 'x' }, agent: { id: 'test-session-2' } }, async () => ({ kind: 'allow' }))
const rep3 = await emit('tools/pre-execute', { name: 'grep', arguments: { path: 'a', pattern: 'x' }, agent: { id: 'test-session-2' } }, async () => ({ kind: 'allow' }))
const rep4 = await emit('tools/pre-execute', { name: 'grep', arguments: { path: 'a', pattern: 'x' }, agent: { id: 'test-session-2' } }, async () => ({ kind: 'allow' }))
check('前 2 次同参调用放行', [rep1, rep2].every((o) => o[0].kind !== 'deny'), { r: [rep1[0].kind, rep2[0].kind] })
check('第 3 次起同参调用被拦', rep3[0].kind === 'deny' && rep4[0].kind === 'deny', { r: [rep3[0].kind, rep4[0].kind] })

// --- 复杂任务：预算放宽 2.5 倍（24 -> 60）---
const agent3 = { id: 'test-session-3' }
emit('session/event', { id: agent3.id }, { type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: '帮我修复这个报错并重构相关函数' }] } })
let complexDenied = 0
for (let i = 0; i < 40; i += 1) {
  const out = await emit('tools/pre-execute', { name: 'read', arguments: { file: `/g${i}.txt` }, agent: agent3 }, async () => ({ kind: 'allow' }))
  if (out[0] && out[0].kind === 'deny') complexDenied += 1
}
check('复杂任务 40 步内不拦只读工具', complexDenied === 0, { complexDenied })

// --- 写入类工具把普通任务升级为复杂任务 ---
const agent4 = { id: 'test-session-4' }
emit('session/event', { id: agent4.id }, { type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: '改一下' }] } })
await emit('tools/pre-execute', { name: 'edit', arguments: { file: 'a.js' }, agent: agent4 }, async () => ({ kind: 'allow' }))
let afterWriteDenied = 0
for (let i = 0; i < 20; i += 1) {
  const out = await emit('tools/pre-execute', { name: 'read', arguments: { file: `/h${i}.txt` }, agent: agent4 }, async () => ({ kind: 'allow' }))
  if (out[0] && out[0].kind === 'deny') afterWriteDenied += 1
}
check('动过写入类工具后放宽预算', afterWriteDenied === 0, { afterWriteDenied })

// --- 系统提示段落 ---
check('注册了系统提示段', calls.sections.length === 1 && calls.sections[0].order === 900)
const promptText = calls.sections[0].text()
check('提示文本非空且讲推理纪律', promptText.includes('推理纪律'), { promptText })

// --- 中途启用：一轮已经跑到第 100 步时才看到，不应立刻判超限 ---
const agent6 = { id: 'test-session-6' }
emit('session/event', { id: agent6.id }, { type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: '普通任务' }] } })
const midOut = await emit('agent/pre-step', { agent: agent6, turn: 1, step: 100 }, nextEnter)
check('中途接管时不立即判超限', midOut[0].messages.length === 1, { n: midOut[0].messages.length })
const midOut2 = await emit('agent/pre-step', { agent: agent6, turn: 1, step: 101 }, nextEnter)
check('中途接管后第 2 步仍不提醒', midOut2[0].messages.length === 1, { n: midOut2[0].messages.length })

// --- 自然语言临时放开 / 重新压上 ---
const agent7 = { id: 'test-session-7' }
emit('session/event', { id: agent7.id }, { type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: '别压了，仔细想' }] } })
let afterLoosen = 0
for (let step = 1; step <= 40; step += 1) {
  const out = await emit('agent/pre-step', { agent: agent7, turn: 1, step }, nextEnter)
  if (out[0].messages.length > 1) afterLoosen += 1
}
check('说「别压了」后不再注入收口指令', afterLoosen === 0, { afterLoosen })

emit('session/event', { id: agent7.id }, { type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: '恢复压制' }] } })
let afterTighten = 0
for (let step = 41; step <= 60; step += 1) {
  const out = await emit('agent/pre-step', { agent: agent7, turn: 1, step }, nextEnter)
  if (out[0].messages.length > 1) afterTighten += 1
}
check('说「恢复压制」后重新开始提醒', afterTighten > 0, { afterTighten })

// --- 非 enter 决策不被改写 ---
const rejectOut = await emit('agent/pre-step', { agent: { id: 'test-session-5' }, turn: 1, step: 30 }, async () => ({ kind: 'reject' }))
check('reject 决策保持原样', rejectOut[0].kind === 'reject')

// --- 路由已注册 ---
check('注册了 HTTP 路由', calls.route && calls.route.kind === 'prefix' && calls.route.path === ROUTE)

// --- 观测层：一轮结束要落一条记录，并可从 overview / session 读回 ---
function callRoute(method, urlPath, body) {
  return new Promise((resolve) => {
    const payload = body === undefined ? '' : JSON.stringify(body)
    const listeners2 = {}
    const req = {
      method,
      url: urlPath,
      headers: { host: '127.0.0.1:1234', 'sec-fetch-site': 'same-origin' },
      on(event, fn) {
        if (!listeners2[event]) listeners2[event] = []
        listeners2[event].push(fn)
        if (event === 'end') setTimeout(() => listeners2.end.forEach((f) => f()), 0)
      },
      destroy() {},
    }
    const res = {
      headersSent: false,
      status: 0,
      body: '',
      writeHead(status) { this.status = status; this.headersSent = true },
      end(text) { this.body = text; resolve({ status: this.status, json: JSON.parse(text) }) },
    }
    calls.route.handler(req, res)
    if (payload) setTimeout(() => (listeners2.data || []).forEach((f) => f(payload)), 0)
  })
}

const agent8 = { id: 'test-session-obs' }
emit('session/event', { id: agent8.id }, { type: 'user/message', data: { role: 'user', content: [{ type: 'text', text: '把这段代码重构一下' }] } })
emit('session/event', { id: agent8.id }, { type: 'turn/start', data: { turn: 1 } })
for (let step = 1; step <= 40; step += 1) await emit('agent/pre-step', { agent: agent8, turn: 1, step }, nextEnter)
for (let i = 0; i < 6; i += 1) {
  await emit('tools/pre-execute', { name: 'read', arguments: { file: `/o${i}.txt` }, agent: agent8 }, async () => ({ kind: 'allow' }))
}
emit('session/event', { id: agent8.id }, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })

const ovRes = await callRoute('GET', '/think-brake/overview')
check('overview 路由可用', ovRes.status === 200 && !!ovRes.json.lifetime, { status: ovRes.status })
check('一轮结束后累计轮次 +1', ovRes.json.lifetime.turns === 1, ovRes.json.lifetime)
check('累计步数已记录', ovRes.json.lifetime.steps >= 1, { steps: ovRes.json.lifetime.steps })
check('最近轮次表有记录', ovRes.json.recentTurns.length === 1 && ovRes.json.recentTurns[0].session === agent8.id, ovRes.json.recentTurns)
check('工具聚合已记录', ovRes.json.tools.some((r) => r.name === 'read' && r.calls > 0), ovRes.json.tools)
// lifetime 的工具调用数必须与工具表求和一致（不能因为结算时机不同而漂移）
{
  const sumCalls = ovRes.json.tools.reduce((a, r) => a + r.calls, 0)
  const sumDenied = ovRes.json.tools.reduce((a, r) => a + r.denied, 0)
  check('lifetime.toolCalls 与工具表求和一致', ovRes.json.lifetime.toolCalls === sumCalls, { lifetime: ovRes.json.lifetime.toolCalls, sumCalls })
  check('lifetime.denied 与工具表求和一致', ovRes.json.lifetime.denied === sumDenied, { lifetime: ovRes.json.lifetime.denied, sumDenied })
}

const sessRes = await callRoute('GET', `/think-brake/session?session=${agent8.id}`)
check('session 路由可用且有轮次明细', sessRes.status === 200 && sessRes.json.turns.length === 1, { status: sessRes.status })

const resetRes = await callRoute('POST', '/think-brake/reset', {})
check('reset 路由清零累计', resetRes.status === 200 && resetRes.json.overview.lifetime.turns === 0, { status: resetRes.status })

const forbidden = await new Promise((resolve) => {
  const req = { method: 'GET', url: '/think-brake/overview', headers: { host: 'evil.example.com' }, on() {}, destroy() {} }
  const res = { headersSent: false, status: 0, writeHead(s) { this.status = s }, end(t) { resolve({ status: this.status, json: JSON.parse(t) }) } }
  calls.route.handler(req, res)
})
check('非本机 Host 被拒', forbidden.status === 403, { status: forbidden.status })

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail === 0 ? 0 : 1)
