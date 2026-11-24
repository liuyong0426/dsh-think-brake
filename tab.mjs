import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const URL_ = process.argv[2]; const OUT = process.argv[3]; const TAB = process.argv[4]
const CHROME = path.join(os.homedir(),'AppData','Local','ms-playwright','chromium-1254','chrome-win64','chrome.exe')
const PORT = 9422
const profile = fs.mkdtempSync(path.join(os.tmpdir(),'tb-tab-'))
const child = spawn(CHROME,['--headless=new',`--remote-debugging-port=${PORT}`,`--user-data-dir=${profile}`,'--no-first-run','--disable-gpu','--window-size=1440,1000','about:blank'],{stdio:'ignore'})
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
let wsUrl
for(let i=0;i<60;i++){try{const r=await fetch(`http://127.0.0.1:${PORT}/json/version`);const j=await r.json();if(j.webSocketDebuggerUrl){wsUrl=j.webSocketDebuggerUrl;break}}catch{}await sleep(200)}
const ws=new WebSocket(wsUrl); await new Promise((res,rej)=>{ws.onopen=res;ws.onerror=rej})
let id=0; const pending=new Map()
ws.onmessage=ev=>{const m=JSON.parse(ev.data); if(m.id&&pending.has(m.id)){const {res,rej,t}=pending.get(m.id);clearTimeout(t);pending.delete(m.id);m.error?rej(new Error(JSON.stringify(m.error))):res(m.result)}}
const send=(method,params={},sessionId,to=25000)=>new Promise((res,rej)=>{const mid=++id;const t=setTimeout(()=>{pending.delete(mid);rej(new Error('timeout '+method))},to);pending.set(mid,{res,rej,t});ws.send(JSON.stringify({id:mid,method,params,sessionId}))})
const tg=await send('Target.getTargets'); const page=tg.targetInfos.find(t=>t.type==='page')
const {sessionId}=await send('Target.attachToTarget',{targetId:page.targetId,flatten:true})
const S=(m,p,t)=>send(m,p,sessionId,t)
await S('Runtime.enable'); await S('Page.enable')
await S('Page.navigate',{url:URL_}); await sleep(8000)
const clickText=(t)=>`(()=>{const bs=[...document.querySelectorAll('button,[role=button]')];const b=bs.find(x=>((x.getAttribute('aria-label')||x.title||x.innerText||'').trim()==='${t}'));if(b){b.click();return 'ok'}return 'no'})()`
console.log('panel:',(await S('Runtime.evaluate',{expression:clickText('思考刹车'),returnByValue:true},8000)).result.value)
await sleep(2500)
if(TAB){ console.log('tab:',(await S('Runtime.evaluate',{expression:clickText(TAB),returnByValue:true},8000)).result.value); await sleep(2000) }
await S('Runtime.evaluate',{expression:`(()=>{const s=document.createElement('style');s.textContent='*{animation:none!important;transition:none!important}';document.head.appendChild(s)})()`,returnByValue:true},8000)
await sleep(700)
const shot=await S('Page.captureScreenshot',{format:'png',clip:{x:0,y:0,width:1440,height:1000,scale:1},captureBeyondViewport:false},25000)
fs.writeFileSync(OUT,Buffer.from(shot.data,'base64')); console.log('saved',OUT,fs.statSync(OUT).size)
ws.close(); child.kill(); try{fs.rmSync(profile,{recursive:true,force:true})}catch{}; process.exit(0)
