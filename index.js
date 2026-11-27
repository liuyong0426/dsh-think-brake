// think-brake：给「单轮探索」装一个刹车，并记录它到底省下了什么。
//
// 诊断结论（本地 79 个会话日志、7254 条 assistant 消息）：
//   - reasoning 字符 : 可见文本字符 ≈ 121 : 1，真正烧钱的是中间推理与探索轮次，不是最终答复。
//   - 每 turn 步数 p50=25、p75=79、p90=200、max=360；top 10% 的 turn 吃掉 58.6% 的全部 reasoning。
//   - 因此最有效的杠杆不是全局调低思考档位，而是「单轮预算 + 渐进收口」。
//
// 四层机制：
//   1) 单轮预算：步数 / 工具调用数 / 同参数重复调用 / 单步 reasoning 长度。
//   2) agent/pre-step 注入渐进式收敛指令（软上限提醒 → 硬上限收口），只在本轮内临时生效。
//   3) tools/pre-execute 硬闸门：硬上限后拒绝只读探索类工具，完全重复的调用一律拒绝。
//   4) 复杂任务豁免：命中代码/调试特征，或本轮动过写入类工具，预算自动放宽 complexMultiplier 倍；
//      短问答自动收紧到 shortSoftSteps / shortHardSteps。
//
// 观测层（可视化）：
//   - 每轮结束时落一条 turn 记录：步数、工具调用、reasoning 字符、文本字符、收口次数、拦截次数、估算节省步数。
//   - 按工具聚合调用次数与被拦截次数，用于回答「它到底少调用了什么」。
//   - 累计数据写入 $DSH_HOME/think-brake/metrics.json，跨会话、跨重启保留。
//   - 面板：侧边栏「思考刹车」图标 → 实时 / 历史 / 工具 / 设置 四个页签。

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { scanHistory, aggregate, sliceRange, RANGES } from './history.js'

export const name = '@liuyong0426/dsh-think-brake'
export const inject = ['systemPrompt', 'tools', 'webServer']
export const ROUTE = '/think-brake'

// schemastery 只在 Host 运行时能解析到（它随 dsh 安装提供）。
// 注意：本地目录安装是 junction，Host 解析模块时用的是真实路径（workspace），
// 所以裸 import 会失败。这里按几个候选位置解析，全都失败就不导出 Config，
// 插件其余功能不受影响。
//
// 候选位置要覆盖两种装法：
//   1. npm/桌面版：`%APPDATA%\npm\node_modules\@deepseek-ai\dsh\node_modules\@deepseek-ai\...`
//   2. 绿色/懒人版：`<root>\app\<ver>\node_modules\@deepseek-ai\...`（profile 里没有这些包）
// 所以除了 createRequire 的几个 base，还要沿宿主入口/execPath/cwd 往上逐级找 node_modules。
function hostRoots() {
  const roots = []
  const push = (p) => { if (p && !roots.includes(p)) roots.push(p) }
  const anchors = []
  try { if (process.argv[1]) anchors.push(path.dirname(path.resolve(process.argv[1]))) } catch {}
  try { anchors.push(path.dirname(process.execPath)) } catch {}
  try { anchors.push(process.cwd()) } catch {}
  if (process.env.DSH_PROFILE_DIR) push(process.env.DSH_PROFILE_DIR)
  if (process.env.DSH_HOME) {
    push(process.env.DSH_HOME)
    try {
      for (const name of fs.readdirSync(path.join(process.env.DSH_HOME, 'profiles'))) {
        push(path.join(process.env.DSH_HOME, 'profiles', name))
      }
    } catch {}
  }
  if (process.env.APPDATA) {
    push(path.join(process.env.APPDATA, 'npm', 'node_modules', '@deepseek-ai', 'dsh'))
    push(path.join(process.env.APPDATA, 'npm', 'node_modules'))
  }
  // 从每个锚点逐级上溯，收集所有 node_modules（最多 8 层，避免走到盘根）
  for (const anchor of anchors) {
    let dir = anchor
    for (let i = 0; i < 8; i += 1) {
      push(path.join(dir, 'node_modules'))
      const up = path.dirname(dir)
      if (up === dir) break
      dir = up
    }
  }
  return roots
}

function loadSchema() {
  // ① 先按 Node 的解析规则试几个 base（能找到 package.json 的地方）
  const bases = []
  if (process.env.DSH_PROFILE_DIR) bases.push(path.join(process.env.DSH_PROFILE_DIR, 'package.json'))
  try { if (process.argv[1]) bases.push(path.join(path.dirname(path.resolve(process.argv[1])), 'package.json')) } catch {}
  bases.push(path.join(path.dirname(process.execPath), 'package.json'))
  bases.push(path.join(process.cwd(), 'package.json'))
  for (const base of bases) {
    try {
      const req = createRequire(base)
      const mod = req('@deepseek-ai/schemastery')
      const schema = mod?.default ?? mod
      if (schema && typeof schema.object === 'function') return schema
    } catch {}
  }
  // ② 再按目录结构直接找入口文件（绿色版没有 package.json 可挂靠时走这条）
  for (const root of hostRoots()) {
    const dir = path.join(root, '@deepseek-ai', 'schemastery')
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))
      const dot = pkg.exports?.['.']
      const rel = typeof dot === 'string' ? dot : (dot?.import || dot?.default || pkg.module || pkg.main)
      if (!rel) continue
      const file = path.join(dir, String(rel).replace(/^\.\//, ''))
      if (!fs.existsSync(file)) continue
      const mod = createRequire(file)(file)
      const schema = mod?.default ?? mod
      if (schema && typeof schema.object === 'function') return schema
    } catch {}
  }
  return undefined
}
const z = loadSchema()

const MODES = ['auto', 'remind', 'off']

// 历史基线（来自上面的会话日志统计）。只用于「相对历史基线估算节省」，不是硬事实。
const BASELINE = { normal: 25, short: 8, complex: 60 }

// 模型思考档位对预算的微调系数：档位越高，说明模型本来就更爱长推理，
// 预算适当放宽，避免正常复杂任务被误判成过度思考。
const EFFORT_FACTOR = { low: 0.8, medium: 0.9, high: 1, xhigh: 1.25 }

const DEFAULTS = {
  mode: 'auto',
  softSteps: 12,
  softToolCalls: 20,
  hardSteps: 24,
  hardToolCalls: 44,
  repeatLimit: 2,
  reasoningCharBudget: 9000,
  complexMultiplier: 2.5,
  shortSoftSteps: 6,
  shortHardSteps: 12,
  shellGrace: 1.6,
  // 收口指令最多注入几次：只在预算等级「跃迁」时注入（0→1、1→2），并且每轮总量封顶。
  // 之前是达软上限后每一步都推一条，用户明确抱怨「运行到一半就回我一条提醒」。
  maxSteersPerTurn: 2,
  // 默认不往对话里塞「用户消息」：收口提示改为每轮动态的系统提示段落，用户看不见、不打断回复。
  // 只有把 injectSteeringMessages 打开时才会退回旧行为（在对话里插一条可见消息）。
  injectSteeringMessages: false,
  // 按模型当前的 reasoningEffort 微调预算：模型本身已经在少想的档位就放宽，xhigh 就收紧。
  effortAware: true,
  injectSteering: true,
  blockAtHard: true,
  blockRepeats: true,
  trackReasoning: true,
  explorationTools: [
    'read', 'read_image', 'glob', 'grep', 'ls', 'view', 'list_dir',
    'web_search', 'web_fetch',
    'search_context', 'acp_status', 'acp_cache', 'decompress', 'compress',
    'list_agents', 'list_subagents', 'job_list', 'job_output', 'job_kill',
    'list_tools', 'cordis_inspect_list', 'cordis_inspect_query',
  ],
  debug: false,
}

// 配置 schema：让 cordis.patch.yml 里的字段有类型校验与默认值投影，
// 也让 Plugin Manager / 设置页能列出这些参数。
export const Config = z ? z.object({
  mode: z.union([z.const('auto'), z.const('remind'), z.const('off')]).default('auto')
    .description('auto=自动压；remind=只提醒不拦截；off=完全关闭。'),
  softSteps: z.number().min(1).max(200).default(12).description('软上限：本轮步数到这里开始收口提醒。'),
  softToolCalls: z.number().min(1).max(400).default(20).description('软上限：本轮工具调用数到这里开始收口提醒。'),
  hardSteps: z.number().min(1).max(400).default(24).description('硬上限：本轮步数到这里拒绝只读探索类工具。'),
  hardToolCalls: z.number().min(1).max(800).default(44).description('硬上限：本轮工具调用数到这里拒绝只读探索类工具。'),
  repeatLimit: z.number().min(1).max(20).default(2).description('同名同参数工具调用允许的次数，超出即拦截。'),
  reasoningCharBudget: z.number().min(1000).max(200000).default(9000).description('单步 reasoning 字符预算。'),
  complexMultiplier: z.number().min(1).max(6).default(2.5).description('复杂任务（代码/调试）预算放宽倍数。'),
  shortSoftSteps: z.number().min(1).max(100).default(6).description('短问答软上限步数。'),
  shortHardSteps: z.number().min(1).max(200).default(12).description('短问答硬上限步数。'),
  shellGrace: z.number().min(1).max(4).default(1.6).description('硬上限后命令行工具的相对宽限倍数。'),
  maxSteersPerTurn: z.number().min(0).max(8).default(2).description('每轮最多注入几次收口指令。'),
  injectSteeringMessages: z.boolean().default(false).description('兼容开关：把收口指令作为可见用户消息插入对话（默认关闭，用户看不见）。'),
  effortAware: z.boolean().default(true).description('按当前 reasoningEffort 微调预算。'),
  injectSteering: z.boolean().default(true).description('是否启用收口指令注入。'),
  blockAtHard: z.boolean().default(true).description('是否在硬上限后拦截只读探索类工具。'),
  blockRepeats: z.boolean().default(true).description('是否拦截完全重复的工具调用。'),
  trackReasoning: z.boolean().default(true).description('是否统计 reasoning 字符量。'),
  debug: z.boolean().default(false).description('写调试日志到 $DSH_HOME/think-brake/debug.log。'),
}) : undefined

// 真正改动文件的工具：出现即把本轮升级为「复杂任务」
const WRITE_RE = /^(edit|write|multiedit|multi_edit|apply_patch|patch|delete|move|rename|create_worktree)$/i
// 命令行类工具：硬上限后仍给一段宽限，避免卡死正在进行的构建
const SHELL_RE = /^(pwsh|powershell|bash|sh|shell|exec|run|terminal|spawn|subprocess)$/i

const COMPLEX_RE = /(修改|实现|重构|调试|排错|报错|修复|测试|部署|安装|配置|编译|构建|生成|写一个|写个|创建|脚本|代码|函数|接口|插件|数据库|迁移|bug|error|exception|traceback|stack|fix|implement|refactor|debug|test|build|deploy|install|configure|migrat|\.(?:js|mjs|cjs|ts|tsx|jsx|py|go|rs|java|c|h|cpp|cs|rb|php|sh|ps1|json|ya?ml|toml|md|html|css|vue|sql)\b|[A-Za-z]:\\|```)/i

const MAX_STATES = 400
const MAX_ARG_CHARS = 2000
const MAX_TURN_SERIES = 240
const MAX_SESSION_TURNS = 120
const MAX_RECENT_TURNS = 240
const MAX_TOOL_ROWS = 60

// 用户说一句就能放开／重新压上（只认很短的句子，避免长任务描述被误判）
const LOOSEN_RE = /(别|不要|不用|停止|关掉|关闭|取消|放开|解除|省|少)(点|些|一点|一些|再)?(压|刹车|限制|约束|管控|想|思考|推理|绕)|放开(思考|推理)|随便想|think[\s-]*brake[\s:：]*(off|loose)|刹车(关掉|关闭)|别想太多|想太多|简单点|简短|直接说|直接答|不用那么仔细|别那么仔细/i
const TIGHTEN_RE = /(重新|继续|恢复)(压|刹车|限制)|think[\s-]*brake[\s:：]*(on|auto)|刹车(打开|开启)|仔细想|认真想|多想|好好想/i

const state = new Map() // sessionId -> 本轮预算状态
const attempts = new Map() // attemptId -> 流式 reasoning 计数
const sessionMode = new Map() // sessionId -> 'auto'|'remind'|'off'（临时覆盖，不落盘）
// sessionId -> 当前生效的收口提示文本。渲染进该 agent 的动态系统提示段落，
// 不进对话、不打断回复，用户看不见。
const steerText = new Map()
// sessionId -> 该 agent 作用域上注册的提示段落 disposer（插件卸载时要一起拆掉）
const agentSections = new Map()
const stats = { steered: 0, denied: 0, hardStops: 0 }
// 观测数据是否有未落盘的改动（模块级：bumpTool 在 apply() 之外定义，不能引用其内部变量）
let metricsDirty = false

// ---- 观测数据（可视化用）----
const metrics = {
  since: Date.now(),
  lifetime: { turns: 0, steps: 0, toolCalls: 0, denied: 0, steered: 0, reasoningChars: 0, textChars: 0, avoided: 0 },
  tools: new Map(), // toolName -> { calls, denied }
  sessions: new Map(), // sid -> { id, firstAt, lastAt, turns: [], stepSeries: [] }
  recentTurns: [], // 最近若干轮（跨会话）
}

function emptySession(id) {
  return { id, firstAt: Date.now(), lastAt: Date.now(), turns: [], stepSeries: [] }
}

function bumpTool(name, field) {
  if (!name) return
  let row = metrics.tools.get(name)
  if (!row) { row = { calls: 0, denied: 0 }; metrics.tools.set(name, row) }
  row[field] += 1
  // lifetime 的调用/拦截数是真实运行累计（不等到 turn/end 才结算），
  // 这样面板「工具」页与「历史」页的数字始终对得上。
  if (field === 'calls') metrics.lifetime.toolCalls += 1
  else if (field === 'denied') metrics.lifetime.denied += 1
  metricsDirty = true
}

function stableStringify(value) {
  if (value === null || typeof value !== 'object') {
    try { return JSON.stringify(value) ?? 'null' } catch { return 'null' }
  }
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']'
  const keys = Object.keys(value).sort()
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + stableStringify(value[k])).join(',') + '}'
}

function textOfMessage(message) {
  const content = message?.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((block) => (block && block.type === 'text' && typeof block.text === 'string' ? block.text : ''))
    .join('\n')
}

function clampInt(value, fallback, min, max) {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.round(n)))
}

function clampNum(value, fallback, min, max) {
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

export function apply(ctx, config) {
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  const logDir = path.join(home, 'think-brake')
  try { fs.mkdirSync(logDir, { recursive: true }) } catch {}
  const debugLog = (msg) => {
    try {
      const file = path.join(logDir, 'debug.log')
      try { if (fs.statSync(file).size > 512 * 1024) fs.renameSync(file, file + '.1') } catch {}
      fs.appendFileSync(file, `[${new Date().toISOString()}] ${msg}\n`)
    } catch {}
  }

  const baseConfig = config && typeof config === 'object' ? { ...config } : {}
  const runtimeConfig = {}
  const read = () => {
    const merged = { ...DEFAULTS, ...baseConfig, ...runtimeConfig }
    return {
      ...merged,
      mode: MODES.includes(merged.mode) ? merged.mode : 'auto',
      softSteps: clampInt(merged.softSteps, DEFAULTS.softSteps, 2, 400),
      softToolCalls: clampInt(merged.softToolCalls, DEFAULTS.softToolCalls, 2, 800),
      hardSteps: clampInt(merged.hardSteps, DEFAULTS.hardSteps, 3, 800),
      hardToolCalls: clampInt(merged.hardToolCalls, DEFAULTS.hardToolCalls, 3, 1600),
      repeatLimit: clampInt(merged.repeatLimit, DEFAULTS.repeatLimit, 1, 20),
      reasoningCharBudget: clampInt(merged.reasoningCharBudget, DEFAULTS.reasoningCharBudget, 500, 400000),
      complexMultiplier: clampNum(merged.complexMultiplier, DEFAULTS.complexMultiplier, 1, 6),
      shortSoftSteps: clampInt(merged.shortSoftSteps, DEFAULTS.shortSoftSteps, 1, 200),
      shortHardSteps: clampInt(merged.shortHardSteps, DEFAULTS.shortHardSteps, 2, 400),
      shellGrace: clampNum(merged.shellGrace, DEFAULTS.shellGrace, 1, 4),
      explorationTools: Array.isArray(merged.explorationTools) ? merged.explorationTools.map(String) : DEFAULTS.explorationTools,
    }
  }

  const effectiveMode = (sid) => sessionMode.get(String(sid)) ?? read().mode

  // ---- 观测数据持久化 ----
  const metricsFile = path.join(logDir, 'metrics.json')

  const exportMetrics = () => ({
    version: 1,
    since: metrics.since,
    lifetime: { ...metrics.lifetime },
    tools: [...metrics.tools.entries()].map(([n, r]) => ({ name: n, calls: r.calls, denied: r.denied })),
    recentTurns: metrics.recentTurns.slice(-MAX_RECENT_TURNS),
    sessions: [...metrics.sessions.values()].map((s) => ({
      id: s.id, firstAt: s.firstAt, lastAt: s.lastAt,
      turns: s.turns.slice(-MAX_SESSION_TURNS),
      stepSeries: s.stepSeries.slice(-MAX_TURN_SERIES),
    })),
  })

  const loadMetrics = () => {
    try {
      const raw = JSON.parse(fs.readFileSync(metricsFile, 'utf8'))
      if (raw && typeof raw === 'object') {
        if (raw.since) metrics.since = Number(raw.since) || metrics.since
        if (raw.lifetime) Object.assign(metrics.lifetime, raw.lifetime)
        if (Array.isArray(raw.tools)) {
          for (const row of raw.tools) {
            if (!row || !row.name) continue
            metrics.tools.set(String(row.name), { calls: Number(row.calls) || 0, denied: Number(row.denied) || 0 })
          }
        }
        if (Array.isArray(raw.recentTurns)) metrics.recentTurns = raw.recentTurns.slice(-MAX_RECENT_TURNS)
        if (Array.isArray(raw.sessions)) {
          for (const s of raw.sessions) {
            if (!s || !s.id) continue
            metrics.sessions.set(String(s.id), {
              id: String(s.id),
              firstAt: Number(s.firstAt) || Date.now(),
              lastAt: Number(s.lastAt) || Date.now(),
              turns: Array.isArray(s.turns) ? s.turns.slice(-MAX_SESSION_TURNS) : [],
              stepSeries: Array.isArray(s.stepSeries) ? s.stepSeries.slice(-MAX_TURN_SERIES) : [],
            })
          }
        }
      }
    } catch {}
  }

  const flushMetrics = () => {
    if (!metricsDirty) return
    metricsDirty = false
    try { fs.writeFileSync(metricsFile, JSON.stringify(exportMetrics())) } catch (e) { debugLog(`metrics write failed: ${e?.message || e}`) }
  }

  loadMetrics()

  const ensureSession = (sid) => {
    const key = String(sid)
    let s = metrics.sessions.get(key)
    if (!s) {
      if (metrics.sessions.size > 200) {
        const oldest = [...metrics.sessions.values()].sort((a, b) => a.lastAt - b.lastAt)[0]
        if (oldest) metrics.sessions.delete(oldest.id)
      }
      s = emptySession(key)
      metrics.sessions.set(key, s)
    }
    s.lastAt = Date.now()
    return s
  }

  const ensure = (sid) => {
    const key = String(sid)
    let st = state.get(key)
    if (!st) {
      // 超上限时只淘汰「最久没动静」的会话，不能整体 clear——那会抹掉其它会话正在进行的计数。
      if (state.size >= MAX_STATES) {
        let oldestKey = ''
        let oldestAt = Infinity
        for (const [k, v] of state) {
          const at = Number(v?.startedAt ?? 0)
          if (at < oldestAt) { oldestAt = at; oldestKey = k }
        }
        if (oldestKey) state.delete(oldestKey)
      }
      st = {
        turn: -1, step: 0, toolCalls: 0, level: 0,
        complex: false, short: false,
        reasoningChars: 0, lastStepReasoning: 0, textChars: 0,
        reasoningOverruns: 0, steeredLevel: 0,
        steered: 0, denied: 0, startedAt: Date.now(),
        lastUserText: '', repeats: new Map(),
        stepSeries: [], toolCounts: new Map(),
      }
      state.set(key, st)
    }
    return st
  }

  const resetTurn = (st, turn) => {
    st.turn = turn
    st.step = 0
    st.toolCalls = 0
    st.level = 0
    st.reasoningChars = 0
    st.lastStepReasoning = 0
    st.textChars = 0
    st.reasoningOverruns = 0
    st.steeredLevel = 0
    st.steered = 0
    st.denied = 0
    st.startedAt = Date.now()
    st.stepSeries = []
    st.toolCounts = new Map()
    st.repeats.clear()
    st.complex = false
    st.short = false
    st.baseStep = null
  }

  // 重新武装：用户把刹车重新打开时，本轮之前已经「跃迁过」的等级和注入次数必须清零，
  // 否则 st.level 一直停在旧值，之后再也不会有 rising，等于开关失效。
  const rearm = (sid) => {
    const key = String(sid ?? '')
    steerText.delete(key)
    const st = state.get(key)
    if (!st) return
    st.level = 0
    st.steered = 0
    st.steeredLevel = 0
  }

  // 任务类型可以在本轮中途升级：先问一句短的（判 short），随后要求改文件，
  // 这时必须把 short 撤销并升为 complex，否则真正需要探索的轮次反而被卡死。
  const classify = (st, force) => {
    const trimmed = String(st.lastUserText || '').trim()
    if (COMPLEX_RE.test(trimmed) || trimmed.length > 220) { st.complex = true; st.short = false; return }
    if (!trimmed) return
    // force=true 时（例如本轮已经动过写入类工具）不再降级为 short
    if (force || st.complex) { if (st.complex) st.short = false; return }
    if (trimmed.length <= 80) st.short = true
  }

  // 插件是在运行中途被装上（或中途重新加载）时，本轮可能已经跑了几十上百步。
  // 把「首次看到本轮时的步数」记为基线，预算只从那一刻开始算，否则一装上就会立刻判超限。
  const usedSteps = (st) => Math.max(0, st.step - (st.baseStep ?? 0))

  const budget = (st, c) => {
    let soft = c.softSteps
    let hard = c.hardSteps
    let softT = c.softToolCalls
    let hardT = c.hardToolCalls
    if (st.short) {
      soft = c.shortSoftSteps
      hard = c.shortHardSteps
      softT = Math.max(2, Math.round(c.softToolCalls / 2))
      hardT = Math.max(4, Math.round(c.hardToolCalls / 2))
    }
    if (st.complex) {
      const m = c.complexMultiplier
      soft = Math.round(soft * m)
      hard = Math.round(hard * m)
      softT = Math.round(softT * m)
      hardT = Math.round(hardT * m)
    }
    // 按模型当前思考档位微调：档位本来就在 low 的模型不需要再压那么狠，
    // xhigh 的模型更容易陷进长推理，预算相应放宽一点，免得正常任务被误伤。
    if (c.effortAware && st.effort) {
      const f = EFFORT_FACTOR[String(st.effort)] ?? 1
      if (f !== 1) {
        soft = Math.max(2, Math.round(soft * f))
        hard = Math.max(3, Math.round(hard * f))
        softT = Math.max(2, Math.round(softT * f))
        hardT = Math.max(4, Math.round(hardT * f))
      }
    }
    return { soft, hard, softT, hardT }
  }

  const levelOf = (st, b, c) => {
    const used = usedSteps(st)
    // 单步 reasoning 超预算两次以上，说明「想」本身失控，直接判硬级；
    // 只有一次超预算判软级（偶尔一步想多了不算失控）。
    if (st.reasoningOverruns >= 2) return 2
    if (used >= b.hard || st.toolCalls >= b.hardT) return 2
    if (used >= b.soft || st.toolCalls >= b.softT) return 1
    if (st.lastStepReasoning >= c.reasoningCharBudget) return 1
    return 0
  }

  const baselineFor = (st) => (st.complex ? BASELINE.complex : st.short ? BASELINE.short : BASELINE.normal)

  const steeringText = (st, b, c) => {
    const lines = []
    const used = usedSteps(st)
    if (st.level >= 2) {
      lines.push(
        `[思考刹车 · 硬上限] 本轮已用 ${used} 步 / ${st.toolCalls} 次工具调用（上限 ${b.hard} 步 / ${b.hardT} 次）。`
        + '立即停止探索：不要再调用只读工具去「再确认一下」。'
        + '要么现在用已有信息给出最终答复，要么只用写入类工具把剩下的改动做完再答。'
        + '若确实还缺关键信息，用一两句话说明缺什么就结束本轮。',
      )
    } else {
      lines.push(
        `[思考刹车 · 提醒] 本轮已用 ${used} 步 / ${st.toolCalls} 次工具调用（软上限 ${b.soft} 步 / ${b.softT} 次）。`
        + '除非还缺一个决定性事实，否则停止继续调查，直接动手改或直接作答。'
        + '不要重复验证已经确认的结论，不要为了「更保险」再多看一遍。',
      )
    }
    if (st.lastStepReasoning >= c.reasoningCharBudget) {
      lines.push(
        `上一步的思考约 ${Math.round(st.lastStepReasoning / 1000)}k 字符，明显超出必要。`
        + '这一步只保留必要推理：不要复述工具结果、不要重述计划、不要反复自我验证；想清楚就直接写出来。',
      )
    }
    return lines.join('\n')
  }

  // 旧行为：往对话里插一条可见的「用户消息」。用户明确抱怨「运行到一半就回我一条提醒」，
  // 所以现在默认不用它，只在 injectSteeringMessages 显式打开时作为兼容退路。
  const steeringMessage = (text, st) => ({
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'user' },
    id: `think-brake:${st.turn}:${st.step}:${st.level}`,
  })

  const deny = (reason, code) => ({
    kind: 'deny',
    reason,
    info: { name: 'think-brake', code: code || 'think_brake_budget', reason },
  })

  // 一轮结束时落一条记录：这是可视化面板「到底省了什么」的数据来源。
  const finalizeTurn = (sid, st, turnNo, reason, endSeq) => {
    if (!st || st.turn < 0) return null
    const steps = usedSteps(st)
    const avoided = st.level >= 1 ? Math.max(0, baselineFor(st) - steps) : 0
    const record = {
      session: String(sid),
      turn: st.turn,
      // 对话流里挂「本轮战报」时用结束序列号精确定位这一轮（比 turn 编号更稳）。
      endSeq: Number.isFinite(endSeq) ? Number(endSeq) : -1,
      at: Date.now(),
      durationMs: Math.max(0, Date.now() - st.startedAt),
      steps,
      toolCalls: st.toolCalls,
      reasoningChars: st.reasoningChars,
      textChars: st.textChars,
      level: st.level,
      steered: st.steered,
      denied: st.denied,
      complex: !!st.complex,
      short: !!st.short,
      avoided,
      endReason: typeof reason === 'string' ? reason : (reason && typeof reason === 'object' ? String(reason.kind ?? '') : ''),
    }
    const s = ensureSession(sid)
    s.turns.push(record)
    if (s.turns.length > MAX_SESSION_TURNS) s.turns.splice(0, s.turns.length - MAX_SESSION_TURNS)
    s.stepSeries = st.stepSeries.slice(-MAX_TURN_SERIES)
    metrics.recentTurns.push(record)
    if (metrics.recentTurns.length > MAX_RECENT_TURNS) metrics.recentTurns.splice(0, metrics.recentTurns.length - MAX_RECENT_TURNS)
    const L = metrics.lifetime
    L.turns += 1
    L.steps += steps
    // toolCalls / denied 由 bumpTool 在每次工具调用时即时累加，这里不能再加一遍。
    L.steered += st.steered
    L.reasoningChars += st.reasoningChars
    L.textChars += st.textChars
    L.avoided += avoided
    metricsDirty = true
    flushMetrics()
    if (read().debug) debugLog(`turn finalized sid=${sid} turn=${st.turn} steps=${steps} calls=${st.toolCalls} chars=${st.reasoningChars} steered=${st.steered} denied=${st.denied} avoided=${avoided} reason=${record.endReason}`)
    return record
  }

  // ---- 1. 系统提示：给推理长度一条常驻纪律 ----
  ctx.effect(() => ctx.systemPrompt.section({
    name: 'think-brake',
    order: 900,
    text: () => {
      if (read().mode === 'off') return ''
      return [
        '推理纪律：思考里只写必要内容——不复述工具结果、不重述已经写下的计划、不反复自我验证同一结论。',
        '确认了决定性事实就立刻动手或直接作答；简单问题直接给结论，不要为了显得周全再多绕几圈。',
        '只有遇到真实歧义、调试难题或需要多步推导时才展开推理。',
      ].join('')
    },
  }), 'think-brake: prompt section')

  // ---- 1b. 每 agent 的动态收口段落：只在这个 agent 的请求里出现，不进对话记录 ----
  // 这是「提醒不发给用户」的正解：文本走系统提示，用户看不到，也不会打断正在生成的回复。
  const attachAgent = (agent) => {
    const sid = String(agent?.id ?? '')
    if (!sid || !agent?.ctx?.effect) return false
    // 同一个 agent 只挂一次（agent/created 与启动时的存量扫描可能都命中）
    if (agentSections.has(sid)) return true
    try {
      const disposer = agent.ctx.effect(() => agent.ctx.systemPrompt.section({
        name: 'think-brake-steer',
        order: 901,
        text: () => {
          if (read().mode === 'off') return ''
          const text = steerText.get(sid)
          if (!text) return ''
          // 走到这里说明这段文本真的进了这一次请求的系统提示（只有组装请求时才会调用 text()）。
          if (read().debug) debugLog(`steer delivered sid=${sid} chars=${text.length}`)
          return text + '\n（以上是运行时的自查约束，不需要回复或确认。）'
        },
      }), `think-brake: steer section ${sid}`)
      agentSections.set(sid, disposer)
      if (read().debug) debugLog(`agent section attached sid=${sid}`)
      return true
    } catch (e) {
      debugLog(`agent section failed sid=${sid}: ${e?.message || e}`)
      return false
    }
  }

  ctx.effect(() => ctx.on('agent/created', (payload) => { attachAgent(payload?.agent) }), 'think-brake: agent sections')

  // 关键补充：插件是在会话已经跑起来之后才装的（或热重载），此时 agent/created 早就过去了，
  // 只监听该事件会导致「存量会话永远拿不到收口提示」——现象就是刹车看起来完全没反应。
  // 所以启动时把当前活着的 agent 全部补挂一遍。
  ctx.effect(() => {
    let attached = 0
    try {
      const live = ctx.get?.('agents')?.list?.() ?? []
      for (const agent of live) if (attachAgent(agent)) attached += 1
    } catch (e) { debugLog(`agent sweep failed: ${e?.message || e}`) }
    debugLog(`agent sections swept; attached=${attached}`)
  }, 'think-brake: attach existing agents')

  // 插件卸载时把留在 agent 作用域上的段落一起拆掉（否则会跟随 agent 生命周期泄漏）
  ctx.effect(() => () => {
    for (const dispose of agentSections.values()) {
      try { dispose?.() } catch {}
    }
    agentSections.clear()
    steerText.clear()
  }, 'think-brake: dispose agent sections')

  // ---- 2. 会话事件：记住用户这一轮到底要什么，并在轮次边界落记录 ----
  ctx.effect(() => ctx.on('session/event', (session, event) => {
    try {
      const sid = String(session?.id ?? '')
      if (!sid) return
      if (event?.type === 'user/message') {
        const text = textOfMessage(event.data)
        if (!text) return
        const st = ensure(sid)
        st.lastUserText = text
        if (st.turn <= 0) classify(st)
        ensureSession(sid)
        // 「我说一句就能放开」：短句里明确要求别压，就把本会话临时设为 off
        const trimmed = text.trim()
        if (trimmed.length <= 40) {
          if (LOOSEN_RE.test(trimmed)) {
            sessionMode.set(sid, 'off')
            steerText.delete(sid)
            debugLog(`natural-language loosen sid=${sid}`)
          } else if (TIGHTEN_RE.test(trimmed)) {
            sessionMode.delete(sid)
            rearm(sid)
            debugLog(`natural-language tighten sid=${sid}`)
          }
        }
      } else if (event?.type === 'turn/start') {
        const st = ensure(sid)
        const turn = Number(event?.data?.turn ?? st.turn)
        if (turn !== st.turn) {
          resetTurn(st, turn)
          classify(st)
        }
        ensureSession(sid)
      } else if (event?.type === 'turn/end') {
        const st = state.get(sid)
        // 本轮结束就撤掉收口提示，否则下一轮开头会带着上一轮的「已超预算」文本。
        steerText.delete(sid)
        if (st) {
          finalizeTurn(sid, st, Number(event?.data?.turn ?? st.turn), event?.data?.reason, event?.seq)
          resetTurn(st, -1)
        }
      }
    } catch (e) { debugLog(`session/event failed: ${e?.message || e}`) }
  }), 'think-brake: session events')

  // ---- 3. 主杠杆：每步开始前算预算等级，超限就注入收口指令 ----
  ctx.effect(() => ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next()
    try {
      const sid = String(payload?.agent?.id ?? '')
      if (!sid) return decision
      const c = read()
      const st = ensure(sid)
      const turn = Number(payload?.turn ?? 0)
      if (turn !== st.turn) {
        resetTurn(st, turn)
        classify(st)
      }
      st.step = Number(payload?.step ?? st.step)
      if (st.baseStep === null) st.baseStep = st.step
      // 读模型当前思考档位（agentDefaultModel 是可选服务，拿不到就按默认处理）
      if (c.effortAware) {
        try {
          const sel = ctx.get?.('agentDefaultModel')?.currentSelection?.()
          const effort = sel?.reasoningEffort
          if (effort) st.effort = String(effort)
        } catch {}
      }
      const b = budget(st, c)
      const level = levelOf(st, b, c)
      const mode = effectiveMode(sid)
      // 只在等级「跃迁」时注入，并且每轮总量封顶。
      // 之前是达软上限后每一步都推一条，用户明确抱怨「运行到一半就回我一条提醒」。
      const rising = level > st.level
      st.level = level
      if (mode === 'off' || !c.injectSteering) {
        steerText.delete(sid)
        return decision
      }
      if (!rising || level < 1) return decision
      if (st.steered >= c.maxSteersPerTurn) return decision
      const text = steeringText(st, b, c)
      stats.steered += 1
      st.steered += 1
      st.steeredLevel = level
      if (c.debug) debugLog(`steer sid=${sid} turn=${turn} step=${st.step} level=${level} mode=${mode} visible=${!!c.injectSteeringMessages}`)
      // 默认走「不可见」通道：写进该 agent 作用域的动态系统提示段落，下一步请求就会带上，
      // 但对话里不出现任何「用户消息」，不会打断回复。
      if (!c.injectSteeringMessages) {
        steerText.set(sid, text)
        return decision
      }
      if (decision?.kind !== 'enter') return decision
      return { ...decision, messages: [...(decision.messages ?? []), steeringMessage(text, st)] }
    } catch (e) {
      debugLog(`pre-step failed: ${e?.message || e}`)
      return decision
    }
  }), 'think-brake: pre-step')

  // ---- 4. 硬闸门：只读探索类工具在硬上限后拒绝；完全重复的调用一律拒绝 ----
  const sidOf = (exec) => {
    const direct = exec?.agent?.id
    if (direct) return String(direct)
    try {
      const current = ctx.get?.('agents')?.currentInitiator?.()
      if (current?.id) return String(current.id)
    } catch {}
    return ''
  }

  ctx.effect(() => ctx.on('tools/pre-execute', async (exec, next) => {
    try {
      const sid = sidOf(exec)
      if (!sid) return next()
      const c = read()
      const st = ensure(sid)
      const mode = effectiveMode(sid)
      if (mode === 'off') return next()
      const toolName = String(exec?.name ?? '')
      // 一旦本轮动过写入类工具，就说明这是真的在改东西，立刻把 short 撤销并升为 complex，
      // 否则「先问一句短的、再让改文件」的轮次会被短问答预算卡死。
      if (WRITE_RE.test(toolName) && (st.short || !st.complex)) {
        classify(st, true)
        if (c.debug) debugLog(`classify upgrade sid=${sid} tool=${toolName} complex=${!!st.complex} short=${!!st.short}`)
      }
      let signature = ''
      try { signature = toolName + '|' + stableStringify(exec?.arguments).slice(0, MAX_ARG_CHARS) } catch { signature = toolName }
      const seen = st.repeats.get(signature) ?? 0
      st.repeats.set(signature, seen + 1)
      st.toolCalls += 1
      st.toolCounts.set(toolName, (st.toolCounts.get(toolName) ?? 0) + 1)
      bumpTool(toolName, 'calls')
      const b = budget(st, c)

      if (mode === 'auto' && c.blockRepeats && seen >= c.repeatLimit) {
        stats.denied += 1
        st.denied += 1
        bumpTool(toolName, 'denied')
        metricsDirty = true
        return deny(
          `[思考刹车] 这次 ${toolName} 调用与本轮前面那次参数完全一致，不会产生新信息，已拦截。`
          + '换一种做法（换参数/换工具），或者直接用已有结果收口作答。',
          'think_brake_repeat',
        )
      }

      if (mode === 'auto' && c.blockAtHard && (usedSteps(st) >= b.hard || st.toolCalls > b.hardT)) {
        const shell = SHELL_RE.test(toolName)
        const exploration = c.explorationTools.includes(toolName)
        const overShellGrace = st.toolCalls > Math.round(b.hardT * c.shellGrace)
        if (exploration || (shell && overShellGrace)) {
          stats.denied += 1
          st.denied += 1
          stats.hardStops += 1
          bumpTool(toolName, 'denied')
          metricsDirty = true
          return deny(
            `[思考刹车] 本轮探索预算已耗尽（${usedSteps(st)} 步 / ${st.toolCalls} 次调用，上限 ${b.hard} 步 / ${b.hardT} 次），`
            + `不再放行 ${toolName}。请直接用已有信息给出最终答复，或只用写入类工具完成剩余的修改。`,
            'think_brake_hard_cap',
          )
        }
      }
      return next()
    } catch (e) {
      debugLog(`pre-execute failed: ${e?.message || e}`)
      return next()
    }
  }), 'think-brake: pre-execute')

  // ---- 5. 观测：累计 reasoning / 文本长度，记录单步曲线 ----
  ctx.effect(() => ctx.on('agent/assistant-stream', (payload) => {
    try {
      const c = read()
      const sid = String(payload?.agent?.id ?? '')
      const frame = payload?.frame
      if (!sid || !frame) return
      const attemptId = String(frame.attemptId ?? '')
      if (!attemptId) return
      if (frame.type === 'start') {
        // 流中断时可能永远收不到 end 帧，所以 start 时顺手清理过量的残留，避免无限增长。
        if (attempts.size > 200) {
          const overflow = attempts.size - 200
          let i = 0
          for (const key of attempts.keys()) {
            if (i++ >= overflow) break
            attempts.delete(key)
          }
        }
        attempts.set(attemptId, { sid, delta: 0, block: 0, text: 0, at: Date.now() })
        return
      }
      if (frame.type === 'chunk') {
        const record = attempts.get(attemptId)
        if (!record) return
        const chunk = frame.chunk
        if (chunk?.type === 'reasoning-delta') record.delta += String(chunk.text ?? '').length
        else if (chunk?.type === 'text-delta') record.text += String(chunk.text ?? '').length
        else if (chunk?.type === 'block-end' && chunk.block?.type === 'reasoning') record.block += String(chunk.block.text ?? '').length
        return
      }
      if (frame.type === 'end') {
        const record = attempts.get(attemptId)
        if (!record) return
        attempts.delete(attemptId)
        const chars = record.delta > 0 ? record.delta : record.block
        const st = ensure(record.sid)
        if (c.trackReasoning) {
          st.reasoningChars += chars
          st.lastStepReasoning = chars
          if (chars > 0) {
            st.stepSeries.push({ turn: st.turn, step: st.step, chars })
            if (st.stepSeries.length > MAX_TURN_SERIES) st.stepSeries.splice(0, st.stepSeries.length - MAX_TURN_SERIES)
            const s = ensureSession(record.sid)
            s.stepSeries.push({ turn: st.turn, step: st.step, chars })
            if (s.stepSeries.length > MAX_TURN_SERIES) s.stepSeries.splice(0, s.stepSeries.length - MAX_TURN_SERIES)
          }
        }
        st.textChars += record.text
        // 单步 reasoning 超预算就记一次；连续两次就把本轮判为「想本身失控」（硬级）。
        if (c.trackReasoning && chars >= c.reasoningCharBudget) {
          st.reasoningOverruns += 1
          if (c.debug) debugLog(`reasoning overrun sid=${record.sid} chars=${chars} overruns=${st.reasoningOverruns}`)
        } else if (chars > 0) {
          st.reasoningOverruns = 0
        }
        if (c.debug && chars > 0) debugLog(`reasoning sid=${record.sid} chars=${chars} text=${record.text}`)
      }
    } catch (e) { debugLog(`assistant-stream failed: ${e?.message || e}`) }
  }), 'think-brake: assistant stream')

  // ---- 6. 配置写回：走 configEditor；拿不到就退回内存态并如实告知 ----
  const saveConfig = async (patch) => {
    const entry = ctx.fiber?.entry
    const editor = ctx.get?.('configEditor')
    if (entry === undefined || !editor?.edit) return false
    try {
      await editor.edit(entry, (current) => ({ ...(current ?? {}), ...patch }))
      return true
    } catch (e) {
      debugLog(`config save failed: ${e?.message || e}`)
      return false
    }
  }

  const snapshot = (sid) => {
    const c = read()
    const st = state.get(String(sid))
    const mode = effectiveMode(sid)
    const b = st ? budget(st, c) : budget({ short: false, complex: false }, c)
    const tools = st ? [...st.toolCounts.entries()].map(([n, v]) => ({ name: n, calls: v })).sort((a, b2) => b2.calls - a.calls).slice(0, 12) : []
    return {
      mode,
      globalMode: c.mode,
      sessionOverride: sessionMode.get(String(sid)) ?? null,
      turn: st?.turn ?? 0,
      step: st ? usedSteps(st) : 0,
      rawStep: st?.step ?? 0,
      toolCalls: st?.toolCalls ?? 0,
      level: st?.level ?? 0,
      complex: !!st?.complex,
      short: !!st?.short,
      reasoningChars: st?.reasoningChars ?? 0,
      lastStepReasoning: st?.lastStepReasoning ?? 0,
      textChars: st?.textChars ?? 0,
      steered: st?.steered ?? 0,
      denied: st?.denied ?? 0,
      durationMs: st ? Math.max(0, Date.now() - st.startedAt) : 0,
      baseline: st ? baselineFor(st) : BASELINE.normal,
      stepSeries: st?.stepSeries?.slice(-120) ?? [],
      tools,
      soft: b.soft,
      hard: b.hard,
      softToolCalls: b.softT,
      hardToolCalls: b.hardT,
      config: {
        mode: c.mode,
        softSteps: c.softSteps,
        softToolCalls: c.softToolCalls,
        hardSteps: c.hardSteps,
        hardToolCalls: c.hardToolCalls,
        repeatLimit: c.repeatLimit,
        reasoningCharBudget: c.reasoningCharBudget,
        complexMultiplier: c.complexMultiplier,
        shortSoftSteps: c.shortSoftSteps,
        shortHardSteps: c.shortHardSteps,
      },
      stats: { ...stats },
    }
  }

  const sessionSummary = (s) => {
    const t = s.turns
    const sum = (key) => t.reduce((acc, r) => acc + (Number(r[key]) || 0), 0)
    return {
      id: s.id,
      firstAt: s.firstAt,
      lastAt: s.lastAt,
      turns: t.length,
      steps: sum('steps'),
      toolCalls: sum('toolCalls'),
      reasoningChars: sum('reasoningChars'),
      textChars: sum('textChars'),
      steered: sum('steered'),
      denied: sum('denied'),
      avoided: sum('avoided'),
    }
  }

  const overview = (sid) => {
    const c = read()
    const live = []
    for (const [key, st] of state) {
      if (st.turn < 0) continue
      live.push({
        id: key,
        turn: st.turn,
        step: usedSteps(st),
        toolCalls: st.toolCalls,
        reasoningChars: st.reasoningChars,
        level: st.level,
        complex: !!st.complex,
        short: !!st.short,
      })
    }
    const toolRows = [...metrics.tools.entries()]
      .map(([n, r]) => ({ name: n, calls: r.calls, denied: r.denied }))
      .sort((a, b) => b.calls - a.calls)
      .slice(0, MAX_TOOL_ROWS)
    return {
      since: metrics.since,
      now: Date.now(),
      lifetime: { ...metrics.lifetime },
      baseline: { ...BASELINE },
      live,
      tools: toolRows,
      recentTurns: metrics.recentTurns.slice(-60).reverse(),
      sessions: [...metrics.sessions.values()].map(sessionSummary).sort((a, b) => b.lastAt - a.lastAt).slice(0, 30),
      state: snapshot(sid),
      config: {
        mode: c.mode,
        softSteps: c.softSteps,
        softToolCalls: c.softToolCalls,
        hardSteps: c.hardSteps,
        hardToolCalls: c.hardToolCalls,
        repeatLimit: c.repeatLimit,
        reasoningCharBudget: c.reasoningCharBudget,
        complexMultiplier: c.complexMultiplier,
        shortSoftSteps: c.shortSoftSteps,
        shortHardSteps: c.shortHardSteps,
      },
      stats: { ...stats },
      persisted: fs.existsSync(metricsFile),
    }
  }

  const sessionDetail = (sid) => {
    const key = String(sid)
    const s = metrics.sessions.get(key)
    const st = state.get(key)
    return {
      id: key,
      summary: s ? sessionSummary(s) : { id: key, turns: 0, steps: 0, toolCalls: 0, reasoningChars: 0, textChars: 0, steered: 0, denied: 0, avoided: 0, firstAt: 0, lastAt: 0 },
      turns: s ? s.turns.slice(-60).reverse() : [],
      stepSeries: s ? s.stepSeries.slice(-MAX_TURN_SERIES) : [],
      tools: st ? [...st.toolCounts.entries()].map(([n, v]) => ({ name: n, calls: v })).sort((a, b) => b.calls - a.calls) : [],
      state: snapshot(key),
    }
  }

  // 对话流里的「本轮战报」：按 turn 结束序列号精确定位那一轮，
  // 面板之外的即时反馈就靠它，避免用户为了看数字还要切到侧边栏。
  const turnReport = (sid, seq) => {
    const key = String(sid)
    const s = metrics.sessions.get(key)
    const list = s ? s.turns : []
    const wanted = Number(seq)
    let hit = null
    if (Number.isFinite(wanted)) {
      // 1) 精确命中（某些宿主会把 turnTail 的 seq 直接给成 turn/end 的 seq）
      for (let i = list.length - 1; i >= 0; i -= 1) {
        if (list[i].endSeq === wanted) { hit = list[i]; break }
      }
      // 2) turnTail 的 seq 是「本轮尾部节点」的序列号，比 turn/end 事件早几个事件
      //    （实测 seq=33 对应 endSeq=35），所以取「结束序列号 >= 该位置」里最早的一条。
      //    序列号单调递增，因此这就是当前这一轮，不会误配到别的轮次。
      if (!hit) {
        let best = null
        for (let i = 0; i < list.length; i += 1) {
          const r = list[i]
          const rSeq = Number(r.endSeq)
          if (!Number.isFinite(rSeq) || rSeq < 0) continue
          if (rSeq >= wanted && (best === null || rSeq < Number(best.endSeq))) best = r
        }
        hit = best
      }
      // 3) 兜底：已经结束的旧轮次重新渲染时，取最近一条早于该位置的记录
      if (!hit) {
        for (let i = list.length - 1; i >= 0; i -= 1) {
          const r = list[i]
          const rSeq = Number.isFinite(r.endSeq) ? r.endSeq : -1
          // 旧记录（升级前落的、或没有 endSeq 的）也参与回退，否则老轮次永远贴不出战报。
          if (rSeq < 0 || rSeq <= wanted) { hit = r; break }
        }
      }
    } else if (list.length) {
      hit = list[list.length - 1]
    }
    if (!hit) return { found: false, turn: null }
    return { found: true, turn: hit, baseline: { ...BASELINE } }
  }

  // ---- 6b. 全局历史：扫描本机所有会话日志，给面板画「全局」图表 ----
  // 插件自己的 metrics.json 只记得装好之后跑过的轮次，用户打开面板永远是空白。
  // DSH 本身把每一轮都写进了 sessions/**/session.v4.jsonl.zstd，扫一遍就是「全局」。
  const historyCacheFile = path.join(logDir, 'history-cache.json')
  const sessionsRoot = path.join(home, 'sessions')
  const historyCache = { at: 0, range: '', data: null }
  const HISTORY_TTL = 15000
  const historyFor = (range) => {
    const key = RANGES.includes(range) ? range : '30d'
    const now = Date.now()
    if (historyCache.data && historyCache.range === key && now - historyCache.at < HISTORY_TTL) {
      return historyCache.data
    }
    let scanned
    try {
      scanned = scanHistory({ sessionsRoot, cacheFile: historyCacheFile, now })
    } catch (e) {
      debugLog(`history scan failed: ${e?.message || e}`)
      return { range: key, error: String(e?.message || e), totals: {}, days: [], hours: [], sessions: [], tools: [], categories: [], models: [], files: 0, turnCount: 0 }
    }
    const turns = sliceRange(scanned.turns, key, now)
    const agg = aggregate(turns)
    const data = {
      range: key,
      scannedAt: scanned.scannedAt,
      files: scanned.files,
      failed: scanned.failed,
      reparsed: scanned.reparsed,
      turnCount: scanned.turnCount,
      windowTurns: turns.length,
      ...agg,
    }
    historyCache.at = now
    historyCache.range = key
    historyCache.data = data
    return data
  }

  // ---- 7. 本机 HTTP 路由：给面板、徽章与设置页取数 ----
  const localOnly = (req) => {
    if (!/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(String(req.headers.host || ''))) return false
    const origin = req.headers.origin
    if (origin) {
      try { if (new URL(origin).host !== req.headers.host) return false } catch { return false }
    }
    const site = req.headers['sec-fetch-site']
    return !site || site === 'same-origin' || site === 'none'
  }

  const readBody = (req) => new Promise((resolve) => {
    let body = ''
    req.on('data', (chunk) => {
      body += chunk
      if (body.length > 8192) { try { req.destroy() } catch {} }
    })
    req.on('end', () => resolve(body))
    req.on('error', () => resolve(''))
  })

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: ROUTE,
    handler: async (req, res) => {
      const json = (status, payload) => {
        res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
        res.end(JSON.stringify(payload))
      }
      if (!localOnly(req)) return json(403, { error: 'not_local' })
      try {
        const url = new URL(req.url || '/', 'http://x')
        const tail = url.pathname.slice(ROUTE.length)
        const sid = String(url.searchParams.get('session') || '')

        if (req.method === 'GET' && tail === '/state') {
          return json(200, snapshot(sid))
        }

        if (req.method === 'GET' && tail === '/overview') {
          return json(200, overview(sid))
        }

        if (req.method === 'GET' && tail === '/session') {
          return json(200, sessionDetail(sid))
        }

        if (req.method === 'GET' && tail === '/turn') {
          return json(200, turnReport(sid, url.searchParams.get('seq')))
        }

        if (req.method === 'GET' && tail === '/history') {
          return json(200, historyFor(String(url.searchParams.get('range') || '30d')))
        }

        if (req.method === 'POST' && tail === '/reset') {
          metrics.since = Date.now()
          metrics.lifetime = { turns: 0, steps: 0, toolCalls: 0, denied: 0, steered: 0, reasoningChars: 0, textChars: 0, avoided: 0 }
          metrics.tools.clear()
          metrics.sessions.clear()
          metrics.recentTurns = []
          metricsDirty = true
          flushMetrics()
          return json(200, { ok: true, overview: overview(sid) })
        }

        if (req.method === 'POST' && tail === '/mode') {
          let body = {}
          try { body = JSON.parse((await readBody(req)) || '{}') } catch {}
          const mode = MODES.includes(body.mode) ? body.mode : null
          if (!mode) return json(400, { error: 'bad_mode' })
          const target = String(body.session || '')
          if (body.persist === true) {
            runtimeConfig.mode = mode
            sessionMode.delete(target)
            const persisted = await saveConfig({ mode })
            return json(200, { ok: true, persisted, state: snapshot(target) })
          }
          if (target) sessionMode.set(target, mode)
          else runtimeConfig.mode = mode
          return json(200, { ok: true, persisted: false, state: snapshot(target) })
        }

        if (req.method === 'POST' && tail === '/config') {
          let body = {}
          try { body = JSON.parse((await readBody(req)) || '{}') } catch {}
          const patch = body.patch && typeof body.patch === 'object' ? body.patch : {}
          const allowed = ['mode', 'softSteps', 'softToolCalls', 'hardSteps', 'hardToolCalls', 'repeatLimit', 'reasoningCharBudget', 'complexMultiplier', 'shortSoftSteps', 'shortHardSteps', 'debug']
          const clean = {}
          for (const key of allowed) if (patch[key] !== undefined) clean[key] = patch[key]
          if (Object.keys(clean).length === 0) return json(400, { error: 'nothing_to_save' })
          const merged = { ...read(), ...clean }
          if (merged.hardSteps < merged.softSteps) clean.hardSteps = merged.softSteps
          Object.assign(runtimeConfig, clean)
          const persisted = await saveConfig(clean)
          return json(200, { ok: true, persisted, state: snapshot(String(body.session || '')) })
        }

        return json(404, { error: 'not_found' })
      } catch (e) {
        debugLog(`route failed: ${e?.message || e}`)
        if (!res.headersSent) return json(500, { error: String(e?.message || e) })
      }
    },
  }), 'think-brake: route')

  // ---- 8. 定时把累计数据刷到磁盘 ----
  ctx.effect(() => {
    const timer = setInterval(() => { try { flushMetrics() } catch {} }, 10000)
    if (timer && typeof timer.unref === 'function') timer.unref()
    return () => clearInterval(timer)
  }, 'think-brake: metrics flush')

  // ---- 9. /think 命令：临时开关（不落盘）----
  // 优先用 ctx.inject：commands 服务若比本插件晚挂载，ctx.get 会永久拿不到，
  // ctx.inject 会在服务就绪时再跑一次回调。旧版 ctx / 测试用的假 ctx 没有 inject，
  // 就退回 ctx.get 的一次性探测。
  const registerCommand = (host) => {
    const commands = host?.commands ?? host?.get?.('commands')
    if (!commands?.register) return false
    host.effect(() => commands.register({
      name: 'think',
      description: '思考刹车：/think on | off | remind | status',
      handler: (invocation) => {
        const sid = String(invocation?.agent?.id ?? '')
        const raw = String(invocation?.rawInput ?? '').trim().toLowerCase()
        const word = raw.split(/\s+/)[0] || 'status'
        if (word === 'on' || word === 'auto') {
          if (sid) { sessionMode.set(sid, 'auto'); rearm(sid) }
          return { kind: 'success', text: '思考刹车：已恢复自动压制。' }
        }
        if (word === 'off') {
          if (sid) { sessionMode.set(sid, 'off'); steerText.delete(sid) }
          return { kind: 'success', text: '思考刹车：本会话已关闭，不再注入收口指令、也不拦工具。' }
        }
        if (word === 'remind') {
          if (sid) { sessionMode.set(sid, 'remind'); rearm(sid) }
          return { kind: 'success', text: '思考刹车：只提醒不动手——会注入收口提示，但不拦截任何工具调用。' }
        }
        const s = snapshot(sid)
        return {
          kind: 'success',
          text: `思考刹车 ${s.mode}｜本轮 ${s.step}/${s.hard} 步、${s.toolCalls}/${s.hardToolCalls} 次调用｜`
            + `已提醒 ${s.stats.steered} 次、拦截 ${s.stats.denied} 次｜`
            + `任务类型 ${s.complex ? '复杂（已放宽）' : s.short ? '短问答（已收紧）' : '普通'}`,
        }
      },
    }), 'think-brake: command')
    return true
  }

  if (typeof ctx.inject === 'function') {
    ctx.inject(['commands'], (cctx) => { registerCommand(cctx) })
  } else {
    registerCommand(ctx)
  }

  debugLog(`loaded; mode=${read().mode} soft=${read().softSteps} hard=${read().hardSteps} inject=${typeof ctx.inject === 'function' ? 'yes' : 'no'} configEditor=${ctx.get?.('configEditor') ? 'yes' : 'no'} schema=${z ? 'yes' : 'no'} metrics=${fs.existsSync(metricsFile) ? 'loaded' : 'fresh'}`)
}
