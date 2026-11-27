// 视觉验证：用真实浏览器（本机 Playwright chromium）渲染 client.js 的真实组件树。
// 因为 DSH Web 需要 token 鉴权、无法在无头浏览器里直接登录，这里用最小 React 运行时
// 把 client.js 的四个挂载点组件挂进一个带 --dsw-alias-* 变量的页面，再截图肉眼检查。
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'))
const CHROME = path.join(os.homedir(), 'AppData', 'Local', 'ms-playwright', 'chromium-1254', 'chrome-win64', 'chrome.exe')
const PORT = 9412
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-shot-'))
const clientSrc = fs.readFileSync(path.join(HERE, 'client.js'), 'utf8')

const page = `<!doctype html><html lang="zh"><head><meta charset="utf-8">
<style>
:root{
  --dsw-alias-bg-base:#ffffff; --dsw-alias-bg-layer-1:#f7f8fa; --dsw-alias-bg-layer-2:#eef0f4;
  --dsw-alias-bg-overlay:rgba(17,24,39,.35);
  --dsw-alias-border-l1:#e4e7ec; --dsw-alias-border-l2:#d0d5dd;
  --dsw-alias-brand-primary:#2f6bff; --dsw-alias-label-primary:#101828; --dsw-alias-label-secondary:#667085;
  --dsw-alias-state-error-primary:#e5484d; --dsw-alias-state-idle-primary:#98a2b3;
  --dsw-alias-state-success-primary:#12a150; --dsw-alias-state-warn-primary:#e08c00;
  --dsw-specific-sidebar-fill:#f2f4f7;
}
body{margin:0;background:var(--dsw-alias-bg-base);font-family:-apple-system,"Segoe UI",system-ui,"Microsoft YaHei",sans-serif;color:var(--dsw-alias-label-primary)}
.wrap{padding:18px 22px;display:flex;flex-direction:column;gap:18px}
.hd{font-size:12px;color:var(--dsw-alias-label-secondary);letter-spacing:.04em;text-transform:uppercase}
.box{border:1px dashed var(--dsw-alias-border-l2);border-radius:10px;padding:14px}
.row{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
</style></head><body><div class="wrap" id="root"></div>
<script>
// ---- 最小 React 运行时：createElement / useState / useEffect / useRef ----
(function(){
  var instances = {}, pending = [], scheduled = false, rootEl = null, rootVNode = null, svgDepth = 0;
  var counter = 0;
  function flatten(list, out){ out = out || []; for (var i=0;i<list.length;i++){ var c=list[i]; if (Array.isArray(c)) flatten(c,out); else if (c!==null && c!==undefined && c!==false && c!==true) out.push(c); } return out; }
  function createElement(type, props){
    var children = flatten(Array.prototype.slice.call(arguments, 2));
    return { type: type, props: Object.assign({}, props || {}), children: children };
  }
  function inst(){
    var key = 'h' + (counter++);
    return { key: key, existing: instances[key] };
  }
  function useState(initial){
    var s = inst(), key = s.key;
    if (!(key in instances)) instances[key] = { v: typeof initial === 'function' ? initial() : initial };
    var slot = instances[key];
    return [slot.v, function(next){ slot.v = typeof next === 'function' ? next(slot.v) : next; schedule(); }];
  }
  function useEffect(fn, deps){
    var s = inst(), key = s.key, slot = instances[key];
    var changed = !slot || !slot.deps || !deps || deps.length !== slot.deps.length || deps.some(function(d, k){ return d !== slot.deps[k]; });
    if (!slot) instances[key] = { deps: deps }; else slot.deps = deps;
    if (changed) pending.push(fn);
  }
  function schedule(){ if (scheduled) return; scheduled = true; setTimeout(function(){ scheduled = false; render(); }, 0); }

  var voidTags = { img:1, br:1, hr:1, input:1, circle:1, path:1, line:1, polyline:1, rect:1, svg:1 };
  function toDom(node){
    if (node === null || node === undefined || node === false || node === true) return document.createTextNode('');
    if (typeof node === 'string' || typeof node === 'number') return document.createTextNode(String(node));
    if (Array.isArray(node)) { var f = document.createDocumentFragment(); node.forEach(function(n){ f.appendChild(toDom(n)); }); return f; }
    if (typeof node.type === 'function') {
      return toDom(node.type(Object.assign({}, node.props, { children: node.children })));
    }
    var SVGNS = 'http://www.w3.org/2000/svg';
    var inSvg = node.type === 'svg' || svgDepth > 0;
    var el = inSvg ? document.createElementNS(SVGNS, node.type) : document.createElement(node.type);
    if (node.type === 'svg') svgDepth++;
    var p = node.props || {};
    Object.keys(p).forEach(function(k){
      if (k === 'children' || k === 'key') return;
      if (k === 'style' && p[k] && typeof p[k] === 'object') { Object.keys(p[k]).forEach(function(sk){ if (p[k][sk] !== undefined && p[k][sk] !== null) el.style[sk] = p[k][sk]; }); return; }
      if (k === 'className') { el.className = p[k]; return; }
      if (k === 'defaultValue') { el.value = p[k]; el.setAttribute('value', p[k]); return; }
      if (/^on[A-Z]/.test(k)) { el.addEventListener(k.slice(2).toLowerCase(), p[k]); return; }
      if (p[k] === undefined || p[k] === null || p[k] === false) return;
      el.setAttribute(k, p[k] === true ? '' : p[k]);
    });
    (node.children || []).forEach(function(c){ el.appendChild(toDom(c)); });
    if (node.type === 'svg') svgDepth--;
    return el;
  }

  function render(){
    if (!rootEl || !rootVNode) return;
    counter = 0;            // 每次渲染从 0 开始，hook 位置即稳定 key（与 React 的顺序模型一致）
    pending = [];
    var frag = toDom(rootVNode);
    rootEl.textContent = '';
    rootEl.appendChild(frag);
    var effects = pending.slice(); pending = [];
    effects.forEach(function(fn){ try { fn(); } catch(e){ console.warn('effect error', e); } });
  }
  function mount(vnode, el){ rootEl = el; rootVNode = vnode; render(); }

  window.React = { createElement: createElement, useState: useState, useEffect: useEffect, Fragment: 'div' };
  window.__mount = mount;
  window.__ModuleLoader__ = { load: function(mod){ window.__mod = mod; } };
})();

// ---- 假 fetch：返回固定快照，供面板渲染 ----
var SID = 'session-demo-0001';
var CFG = { mode:'auto', softSteps:12, softToolCalls:20, hardSteps:24, hardToolCalls:44, repeatLimit:2, reasoningCharBudget:9000, complexMultiplier:2.5, shortSoftSteps:6, shortHardSteps:12, maxSteersPerTurn:2 };
var SNAP = { session:SID, mode:'auto', turn:3, step:17, rawStep:41, toolCalls:22, reasoningChars:63038, textChars:2210, steered:2, denied:3,
  level:1, complex:true, short:false, soft:30, hard:60, softToolCalls:50, hardToolCalls:110, durationMs:12*60*1000,
  baseline:{normal:25,short:8,complex:60}, config:CFG,
  stepSeries:[120,340,1800,2600,900,4200,3100,5400,2200,8600,4300,2900,6700,5100,3300,7800,2400].map(function(c,i){return {turn:3,step:i+1,chars:c}}),
  tools:[{name:'pwsh',calls:9},{name:'read',calls:6},{name:'grep',calls:4},{name:'edit',calls:2},{name:'cordis_inspect_query',calls:1}] };
var OV = { since: Date.now()-86400000, config:CFG, state:SNAP,
  lifetime:{ turns:12, steps:210, toolCalls:388, denied:41, steered:9, reasoningChars:1840000, textChars:38000, avoided:96 },
  baseline:{normal:25,short:8,complex:60},
  live:[{ id:SID, turn:3, step:17, toolCalls:22, reasoningChars:63038, level:1, complex:true, short:false, config:CFG }],
  tools:[{name:'pwsh',calls:142,denied:18},{name:'read',calls:96,denied:9},{name:'grep',calls:61,denied:6},{name:'edit',calls:38,denied:2},{name:'write',calls:21,denied:3},{name:'cordis_inspect_query',calls:30,denied:3}],
  recentTurns:[
    {session:SID,turn:3,at:Date.now()-60000,steps:17,toolCalls:22,reasoningChars:63038,steered:2,denied:3,avoided:8,complex:true,short:false},
    {session:SID,turn:2,at:Date.now()-3600000,steps:31,toolCalls:44,reasoningChars:210400,steered:3,denied:7,avoided:0,complex:true,short:false},
    {session:'session-demo-0002',turn:1,at:Date.now()-7200000,steps:6,toolCalls:5,reasoningChars:8400,steered:1,denied:0,avoided:2,complex:false,short:true}
  ],
  sessions:[{ id:SID, turns:2, steps:48, toolCalls:66, reasoningChars:273438, avoided:8, denied:10, firstAt:Date.now()-4000000, lastAt:Date.now()-60000 },
            { id:'session-demo-0002', turns:1, steps:6, toolCalls:5, reasoningChars:8400, avoided:2, denied:0, firstAt:Date.now()-8000000, lastAt:Date.now()-7200000 }],
  stats:{ steered:9, denied:41, hardStops:2 }, persisted:true };
var DETAIL = { id:SID, turns:[{turn:3,steps:17,toolCalls:22,reasoningChars:63038,steered:2,denied:3,avoided:8,complex:true,short:false}], stepSeries:[{turn:3,step:17,chars:2400}], tools:[{name:'pwsh',calls:9}] };
var TURN = { found:true, baseline:{normal:25,short:8,complex:60},
  turn:{ session:SID, turn:3, at:Date.now()-60000, endSeq:4242, durationMs:12*60*1000,
    steps:17, toolCalls:22, reasoningChars:63038, textChars:2210, level:1, steered:2, denied:3,
    complex:true, short:false, avoided:8, endReason:'completed' } };
var __fetches = window.__fetches = [];
// 全局历史：形状与 index.js 的 historyFor() 返回一致（21 天、703 轮、122 文件）
var HIST = (function(){
  var days = [];
  for (var i = 0; i < 21; i += 1) {
    var d = new Date(Date.now() - (20 - i) * 86400000);
    var p = function(n){ return n < 10 ? '0' + n : String(n) };
    days.push({ date: d.getFullYear() + '-' + p(d.getMonth()+1) + '-' + p(d.getDate()),
      turns: 18 + (i * 7) % 40, steps: 100 + (i * 43) % 300, calls: 130 + (i * 51) % 340,
      reasoning: 300000 + (i * 617000) % 2400000, text: 6000 + (i * 3000) % 24000 });
  }
  var hours = [31,2,0,0,0,0,0,0,5,12,31,11,59,53,22,28,80,62,61,58,54,38,39,57];
  return { range:'30d', scannedAt: Date.now(), files:122, failed:0, reparsed:0, turnCount:703, windowTurns:703,
    totals:{ turns:703, steps:13240, calls:14940, reasoning:36166987, text:528340 },
    days: days, hours: hours, hourReasoning: hours.map(function(v){ return v*600000 }),
    sessions:[ { id:'session-d27588fd-9d55-4d5f', turns:50, steps:1915, calls:1899, reasoning:3867588, text:54245 },
               { id:'session-50ee094b-1c8e-4a61', turns:22, steps:640, calls:700, reasoning:1200000, text:20000 },
               { id:'session-66e892fe-2222-3333', turns:18, steps:520, calls:610, reasoning:980000, text:15000 } ],
    tools:[ {name:'pwsh',calls:6492},{name:'read',calls:1914},{name:'edit',calls:1107},{name:'write',calls:786},
            {name:'read_image',calls:637},{name:'grep',calls:594},{name:'run_code',calls:445},{name:'mcp__bili-duty__duty_seen_append',calls:443} ],
    categories:[ {name:'执行命令',calls:6951},{name:'读取与检索',calls:3448},{name:'写入与编辑',calls:1897},
                 {name:'MCP 工具',calls:1123},{name:'编排与协作',calls:836},{name:'其它',calls:685} ],
    models:[ {name:'deepseek-v4.1-flash',turns:64},{name:'hy4free',turns:36},{name:'TokenHub/deepseek-v4.1-flash',turns:15} ] };
})();
window.fetch = function(url){
  __fetches.push(String(url));
  var body = null;
  if (url.indexOf('/think-brake/history') === 0) body = HIST;
  else if (url.indexOf('/think-brake/overview') === 0) body = OV;
  else if (url.indexOf('/think-brake/state') === 0) body = SNAP;
  else if (url.indexOf('/think-brake/session') === 0) body = DETAIL;
  else if (url.indexOf('/think-brake/turn') === 0) body = TURN;
  else if (url.indexOf('/think-brake/reset') === 0) body = { ok:true };
  else if (url.indexOf('/think-brake/mode') === 0) body = { ok:true, state:SNAP };
  else if (url.indexOf('/think-brake/config') === 0) body = { ok:true, persisted:true };
  return Promise.resolve({ ok:true, json:function(){ return Promise.resolve(body); } });
};
</script>
<script>
// headless 下页面常被判为 hidden，而组件会据此暂停轮询；这里强制为可见。
try {
  Object.defineProperty(document, 'hidden', { value: false, configurable: true });
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
} catch (e) {}
</script>
<script src="./client.js"></script>
<script>
(function(){
  var mod = window.__mod;
  var regs = [];
  var ctx = { slots: {
    inject: function(name, fn){ if (fn) fn(); },
    register: function(reg, Comp){ regs.push({ reg: reg, Comp: Comp }); return function(){}; },
  } };
  mod.factory(function(id){ if (id === 'react') return window.React; throw new Error('unexpected require: ' + id); }).apply(ctx);

  function find(name, key){ return regs.filter(function(r){ return r.reg.name === name && (key === undefined || r.reg.key === key) })[0] }
  var icon = find('sidebar.panellist'), panel = find('main'), badge = find('conversation.input.left'),
      settings = find('settings.section'), tail = find('conversation.chat.turnTail');

  var h = window.React.createElement;
  function Root(){
    return h('div', null,
      h('div', { className:'hd' }, '1 · 侧边栏图标（active / idle）'),
      h('div', { className:'box' }, h('div', { className:'row' },
        h(icon.Comp, { size:24, active:true }), h(icon.Comp, { size:24, active:false }))),
      h('div', { className:'hd' }, '2 · composer 左侧徽章'),
      h('div', { className:'box' }, h('div', { className:'row' }, h(badge.Comp, { sessionId: SID }))),
      h('div', { className:'hd' }, '3 · 对话内的「本轮战报」卡片'),
      h('div', { className:'box' }, h(tail.Comp, { sessionId: SID, seq: 4242, turn: { turn: 3 }, openFile: function(){} })),
      h('div', { className:'hd' }, '4 · 侧边栏整页面板（实时 / 历史 / 工具 / 设置）'),
      h('div', { className:'box' }, h(panel.Comp, {})),
      h('div', { className:'hd' }, '5 · 设置页独立条目'),
      h('div', { className:'box' }, h(settings.Comp, {})),
    );
  }
  window.__mount(h(Root, null), document.getElementById('root'));
  // 让 effect 里的 fetch 与定时器推进几轮
  var n = 0; var t = setInterval(function(){ if (++n > 12) { clearInterval(t); document.title = 'ready'; } }, 250);
})();
</script></body></html>`

fs.writeFileSync(path.join(HERE, 'visual.html'), page, 'utf8')

const child = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars', '--allow-file-access-from-files',
  '--window-size=1440,2200', 'about:blank'], { stdio: 'ignore' })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function wsUrl() {
  for (let i = 0; i < 60; i++) { try { const j = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json(); if (j.webSocketDebuggerUrl) return j.webSocketDebuggerUrl } catch {} await sleep(200) }
  throw new Error('chrome 未就绪')
}
const ws = new WebSocket(await wsUrl())
await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej })
let id = 0; const pending = new Map(); const logs = []
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data)
  if (m.id && pending.has(m.id)) { const { res, rej } = pending.get(m.id); pending.delete(m.id); m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result) }
  else if (m.method === 'Runtime.exceptionThrown') logs.push('[exception] ' + (m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text))
  else if (m.method === 'Runtime.consoleAPICalled') logs.push('[console] ' + m.params.args.map(a => a.value ?? a.description ?? a.type).join(' '))
}
const send = (method, params = {}, sessionId) => new Promise((res, rej) => { const mid = ++id; pending.set(mid, { res, rej }); ws.send(JSON.stringify({ id: mid, method, params, sessionId })) })
const tg = await send('Target.getTargets'); const t0 = tg.targetInfos.find(t => t.type === 'page')
const { sessionId } = await send('Target.attachToTarget', { targetId: t0.targetId, flatten: true })
const S = (m, p) => send(m, p, sessionId)
await S('Runtime.enable'); await S('Page.enable')
await S('Emulation.setDeviceMetricsOverride', { width: 1440, height: 2200, deviceScaleFactor: 1.5, mobile: false })
await S('Page.navigate', { url: 'file:///' + path.join(HERE, 'visual.html').replace(/\\/g, '/') })
await sleep(6000)
const info = await S('Runtime.evaluate', { expression: `JSON.stringify({title:document.title, fetches:(window.__fetches||[]).slice(0,10), text:document.body.innerText.slice(0,600), svg:document.querySelectorAll('svg').length, btn:document.querySelectorAll('button').length, inputs:document.querySelectorAll('input').length, h:document.body.scrollHeight})`, returnByValue: true })
console.log(info.result.value)
const shot = await S('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true })
fs.writeFileSync(path.join(HERE, 'visual.png'), Buffer.from(shot.data, 'base64'))
console.log('saved visual.png', fs.statSync(path.join(HERE, 'visual.png')).size, 'bytes')

// 逐个页签截图：点按钮 → 等一轮渲染 → 截图
for (const tab of ['历史', '工具']) {
  await S('Runtime.evaluate', { expression: `(function(){var bs=[].slice.call(document.querySelectorAll('button'));var t=bs.filter(function(b){return b.textContent.trim()===${JSON.stringify(tab)}})[0];if(t)t.click();return !!t})()`, returnByValue: true })
  await sleep(2500)
  const s2 = await S('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true })
  const name = tab === '历史' ? 'visual-history.png' : 'visual-tools.png'
  fs.writeFileSync(path.join(HERE, name), Buffer.from(s2.data, 'base64'))
  const txt = await S('Runtime.evaluate', { expression: 'document.body.innerText.slice(0,1500)', returnByValue: true })
  console.log('--- ' + tab + ' ---\n' + txt.result.value)
}
if (logs.length) console.log(logs.slice(0, 20).join('\n'))
ws.close(); child.kill()
try { fs.rmSync(profile, { recursive: true, force: true }) } catch {}
process.exit(0)
