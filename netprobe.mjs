import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const URL_ = process.argv[2]; const TARGET = process.argv[3]
const CHROME = path.join(os.homedir(),'AppData','Local','ms-playwright','chromium-1254','chrome-win64','chrome.exe')
const PORT = 9424
const profile = fs.mkdtempSync(path.join(os.tmpdir(),'tb-net-'))
const child = spawn(CHROME,['--headless=new',`--remote-debugging-port=${PORT}`,`--user-data-dir=${profile}`,'--no-first-run','--disable-gpu','--window-size=1440,1000','about:blank'],{stdio:'ignore'})
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
let wsUrl
for(let i=0;i<60;i++){try{const r=await fetch(`http://127.0.0.1:${PORT}/json/version`);const j=await r.json();if(j.webSocketDebuggerUrl){wsUrl=j.webSocketDebuggerUrl;break}}catch{}await sleep(200)}
const ws=new WebSocket(wsUrl); await new Promise((res,rej)=>{ws.onopen=res;ws.onerror=rej})
let id=0; const pending=new Map(); const reqs=[]
ws.onmessage=ev=>{const m=JSON.parse(ev.data); if(m.id&&pending.has(m.id)){const {res,rej,t}=pending.get(m.id);clearTimeout(t);pending.delete(m.id);m.error?rej(new Error(JSON.stringify(m.error))):res(m.result)} else if(m.method==='Network.requestWillBeSent'){const u=m.params.request.url; if(u.includes('think-brake')) reqs.push(u.replace(/^https?:\/\/[^/]+/,''))}}
const send=(method,params={},sessionId,to=25000)=>new Promise((res,rej)=>{const mid=++id;const t=setTimeout(()=>{pending.delete(mid);rej(new Error('timeout '+method))},to);pending.set(mid,{res,rej,t});ws.send(JSON.stringify({id:mid,method,params,sessionId}))})
const tg=await send('Target.getTargets'); const page=tg.targetInfos.find(t=>t.type==='page')
const {sessionId}=await send('Target.attachToTarget',{targetId:page.targetId,flatten:true})
const S=(m,p,t)=>send(m,p,sessionId,t)
await S('Runtime.enable'); await S('Page.enable'); await S('Network.enable')
await S('Page.navigate',{url:URL_}); await sleep(8000)
console.log('requests on load:', JSON.stringify(reqs.slice(0,8))); reqs.length=0
const r = await S('Runtime.evaluate',{expression:`(()=>{const els=[...document.querySelectorAll('*')].filter(e=>e.children.length===0 && (e.innerText||'').trim()==='${TARGET}');const el=els[0]; if(!el) return 'notfound'; (el.closest('button,[role=button],a,li,div')||el).click(); return 'clicked'})()`,returnByValue:true},8000)
console.log('click:',r.result.value)
await sleep(8000)
console.log('requests after open:', JSON.stringify(reqs.slice(0,10)))
const dom = await S('Runtime.evaluate',{expression:`(()=>{
  const t=document.body.innerText||'';
  return JSON.stringify({hasReport:t.includes('本轮战报'), tail:t.slice(-260)})
})()`,returnByValue:true},10000)
console.log('dom:',dom.result.value)
ws.close(); child.kill(); try{fs.rmSync(profile,{recursive:true,force:true})}catch{}; process.exit(0)
