// 端到端验证：在懒人板里新建会话、发一条需要工具调用的问题，观察 think-brake 是否真的介入。
// 用法: node e2e.mjs <tokenUrl> [prompt]
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const URL_ = process.argv[2]
const PROMPT = process.argv[3] || '列出当前工作区目录下有哪些文件，用一行回答。'
const CHROME = path.join(os.homedir(), 'AppData', 'Local', 'ms-playwright', 'chromium-1254', 'chrome-win64', 'chrome.exe')
const PORT = 9421
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-e2e-'))

const child = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
  '--no-first-run', '--disable-gpu', '--window-size=1440,1000', 'about:blank'], { stdio: 'ignore' })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

let wsUrl
for (let i = 0; i < 60; i++) {
  try { const r = await fetch(`http://127.0.0.1:${PORT}/json/version`); const j = await r.json(); if (j.webSocketDebuggerUrl) { wsUrl = j.webSocketDebuggerUrl; break } } catch {}
  await sleep(200)
}
const ws = new WebSocket(wsUrl)
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej })
let id = 0
const pending = new Map()
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data)
  if (m.id && pending.has(m.id)) { const { res, rej, t } = pending.get(m.id); clearTimeout(t); pending.delete(m.id); m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result) }
}
const send = (method, params = {}, sessionId, to = 20000) => new Promise((res, rej) => {
  const mid = ++id
  const t = setTimeout(() => { pending.delete(mid); rej(new Error('timeout ' + method)) }, to)
  pending.set(mid, { res, rej, t })
  ws.send(JSON.stringify({ id: mid, method, params, sessionId }))
})
const tg = await send('Target.getTargets')
const page = tg.targetInfos.find((t) => t.type === 'page')
const { sessionId } = await send('Target.attachToTarget', { targetId: page.targetId, flatten: true })
const S = (m, p, t) => send(m, p, sessionId, t)

await S('Runtime.enable')
await S('Page.enable')
await S('Page.navigate', { url: URL_ })
await sleep(8000)

// 1. 新会话
const clicked = await S('Runtime.evaluate', {
  expression: `(()=>{const bs=[...document.querySelectorAll('button,[role=button]')];const t=bs.find(b=>((b.getAttribute('aria-label')||b.title||b.innerText||'').trim()==='新会话'));if(t){t.click();return 'ok'}return 'no'})()`,
  returnByValue: true,
}, 8000)
console.log('new session:', clicked.result.value)
await sleep(2500)

// 2. 找输入框并聚焦
const focus = await S('Runtime.evaluate', {
  expression: `(()=>{
    const cands=[...document.querySelectorAll('textarea,[contenteditable=true]')].filter(e=>e.offsetParent);
    if(!cands.length) return 'no-input';
    const el=cands[cands.length-1];
    el.focus();
    window.__tbInput = el;
    return el.tagName+'/'+(el.getAttribute('role')||'');
  })()`,
  returnByValue: true,
}, 8000)
console.log('input:', focus.result.value)

// 3. 输入文本（contenteditable 走 insertText 更可靠）
await S('Input.insertText', { text: PROMPT }, 8000)
await sleep(600)
const val = await S('Runtime.evaluate', { expression: `(document.activeElement && (document.activeElement.innerText||document.activeElement.value)||'').slice(0,120)`, returnByValue: true }, 8000)
console.log('typed:', JSON.stringify(val.result.value))

// 4. 回车发送
await S('Input.dispatchKeyEvent', { type: 'keyDown', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, key: 'Enter', code: 'Enter' }, 8000)
await S('Input.dispatchKeyEvent', { type: 'keyUp', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, key: 'Enter', code: 'Enter' }, 8000)
console.log('enter sent')

// 5. 等一轮跑起来
await sleep(20000)
for (let i = 0; i < 6; i++) {
  const r = await S('Runtime.evaluate', { expression: `(document.body.innerText||'').slice(-900)`, returnByValue: true }, 10000)
  console.log('--- body tail @' + (20 + i * 10) + 's ---\n' + (r.result.value || '').slice(-500))
  await sleep(10000)
}

ws.close()
child.kill()
try { fs.rmSync(profile, { recursive: true, force: true }) } catch {}
process.exit(0)
