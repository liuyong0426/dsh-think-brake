// 用 CDP 驱动本机 Playwright 自带的 chromium，真实渲染 DSH Web GUI 并截图。
// 用法: node shot.mjs <url> <out.png> [jsToRunBeforeShot]
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const URL_ = process.argv[2] || 'http://127.0.0.1:54229'
const OUT = process.argv[3] || 'shot.png'
const PRE = process.argv[4] || ''
const CHROME = path.join(os.homedir(), 'AppData', 'Local', 'ms-playwright', 'chromium-1254', 'chrome-win64', 'chrome.exe')
const PORT = 9411
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-chrome-'))

const child = spawn(CHROME, [
  '--headless=new',
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check',
  '--disable-gpu', '--hide-scrollbars',
  '--window-size=1440,1000',
  'about:blank',
], { stdio: 'ignore' })

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function getWs() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json/version`)
      const j = await r.json()
      if (j.webSocketDebuggerUrl) return j.webSocketDebuggerUrl
    } catch {}
    await sleep(200)
  }
  throw new Error('chrome 未就绪')
}

const ws = new WebSocket(await getWs())
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej })

let id = 0
const pending = new Map()
const logs = []
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data)
  if (msg.id && pending.has(msg.id)) {
    const { res, rej } = pending.get(msg.id)
    pending.delete(msg.id)
    msg.error ? rej(new Error(JSON.stringify(msg.error))) : res(msg.result)
  } else if (msg.method === 'Runtime.consoleAPICalled') {
    logs.push('[console] ' + msg.params.args.map((a) => a.value ?? a.description ?? a.type).join(' '))
  } else if (msg.method === 'Log.entryAdded') {
    logs.push('[log:' + msg.params.entry.level + '] ' + msg.params.entry.text)
  } else if (msg.method === 'Runtime.exceptionThrown') {
    logs.push('[exception] ' + (msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text))
  }
}
const send = (method, params = {}, sessionId) => new Promise((res, rej) => {
  const mid = ++id
  pending.set(mid, { res, rej })
  ws.send(JSON.stringify({ id: mid, method, params, sessionId }))
})

const targets = await send('Target.getTargets')
const page = targets.targetInfos.find((t) => t.type === 'page')
const { sessionId } = await send('Target.attachToTarget', { targetId: page.targetId, flatten: true })
const S = (m, p) => send(m, p, sessionId)

await S('Runtime.enable')
await S('Log.enable')
await S('Page.enable')
await S('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 2, mobile: false })
await S('Page.navigate', { url: URL_ })
await sleep(6000)

if (PRE) {
  try { await S('Runtime.evaluate', { expression: PRE, awaitPromise: true }) } catch (e) { logs.push('[pre] ' + e.message) }
  await sleep(2500)
}

const shot = await S('Page.captureScreenshot', { format: 'png' })
fs.writeFileSync(OUT, Buffer.from(shot.data, 'base64'))
console.log('saved', OUT, fs.statSync(OUT).size, 'bytes')
const info = await S('Runtime.evaluate', {
  expression: `JSON.stringify({
    url: location.href,
    title: document.title,
    hasBoot: !!window.__DSH_BOOT__,
    bodyText: (document.body.innerText || '').slice(0, 1500),
    sidebarBtns: Array.from(document.querySelectorAll('button,[role=button]')).map(b => (b.getAttribute('aria-label')||b.title||b.innerText||'').trim()).filter(Boolean).slice(0,40)
  })`,
  returnByValue: true,
})
console.log(info.result.value)
if (logs.length) console.log('--- page logs ---\n' + logs.slice(0, 40).join('\n'))

ws.close()
child.kill()
try { fs.rmSync(profile, { recursive: true, force: true }) } catch {}
process.exit(0)
