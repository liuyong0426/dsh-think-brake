import { spawn } from 'node:child_process'
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'
const URL_=process.argv[2]
const CHROME=path.join(os.homedir(),'AppData','Local','ms-playwright','chromium-1254','chrome-win64','chrome.exe')
const PORT=9431, profile=fs.mkdtempSync(path.join(os.tmpdir(),'tb-lbl-'))
const child=spawn(CHROME,['--headless=new',`--remote-debugging-port=${PORT}`,`--user-data-dir=${profile}`,'--no-first-run','--disable-gpu','--window-size=1440,1000','about:blank'],{stdio:'ignore'})
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
let wsUrl; for(let i=0;i<60;i++){try{const r=await fetch(`http://127.0.0.1:${PORT}/json/version`);const j=await r.json();if(j.webSocketDebuggerUrl){wsUrl=j.webSocketDebuggerUrl;break}}catch{}await sleep(200)}
const ws=new WebSocket(wsUrl); await new Promise((res,rej)=>{ws.onopen=res;ws.onerror=rej})
let id=0; const pending=new Map()
ws.onmessage=ev=>{const m=JSON.parse(ev.data); if(m.id&&pending.has(m.id)){const {res,rej,t}=pending.get(m.id);clearTimeout(t);pending.delete(m.id);m.error?rej(new Error(JSON.stringify(m.error))):res(m.result)}}
const send=(method,params={},sessionId,to=25000)=>new Promise((res,rej)=>{const mid=++id;const t=setTimeout(()=>{pending.delete(mid);rej(new Error('timeout '+method))},to);pending.set(mid,{res,rej,t});ws.send(JSON.stringify({id:mid,method,params,sessionId}))})
const tg=await send('Target.getTargets'); const page=tg.targetInfos.find(t=>t.type==='page')
const {sessionId}=await send('Target.attachToTarget',{targetId:page.targetId,flatten:true})
const S=(m,p,t)=>send(m,p,sessionId,t)
await S('Runtime.enable'); await S('Page.enable')
await S('Page.navigate',{url:URL_}); await sleep(9000)
const r=await S('Runtime.evaluate',{expression:`(()=>{const out=[];for(const b of document.querySelectorAll('button,[role=button],a')){const t=(b.getAttribute('aria-label')||b.innerText||'').trim();if(t&&t.length<24)out.push(t)}return JSON.stringify([...new Set(out)].slice(0,60))})()`,returnByValue:true},9000)
console.log(r.result.value)
ws.close(); child.kill(); try{fs.rmSync(profile,{recursive:true,force:true})}catch{}; process.exit(0)
