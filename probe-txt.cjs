const url = process.argv[2]
const { spawn } = require('node:child_process')
const fs = require('node:fs'), os = require('node:os'), path = require('node:path')
const CHROME = path.join(os.homedir(),'AppData','Local','ms-playwright','chromium-1254','chrome-win64','chrome.exe')
const port = 9455
const profile = fs.mkdtempSync(path.join(os.tmpdir(),'tb-txt-'))
const proc = spawn(CHROME, ['--headless=new','--disable-gpu','--no-first-run','--remote-debugging-port='+port,'--user-data-dir='+profile,'--window-size=1440,1000', url], {stdio:'ignore'})
const sleep = ms => new Promise(r=>setTimeout(r,ms))
;(async()=>{
  let targets=null
  for (let i=0;i<40;i++){ await sleep(500); try { const r=await fetch('http://127.0.0.1:'+port+'/json/list'); targets=await r.json(); if(targets&&targets.length) break } catch(e){} }
  const page = targets.find(t=>t.type==='page')
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise(r=>ws.addEventListener('open',r))
  let id=0; const pend=new Map()
  ws.addEventListener('message',e=>{ const m=JSON.parse(e.data); if(m.id&&pend.has(m.id)){ pend.get(m.id)(m); pend.delete(m.id) } })
  const S=(method,params)=>{ const i=++id; ws.send(JSON.stringify({id:i,method,params})); return new Promise(r=>pend.set(i,r)) }
  await S('Runtime.enable',{})
  await sleep(4000)
  const click=(t)=>`(()=>{const bs=[...document.querySelectorAll('button,[role=button]')];const b=bs.find(x=>((x.getAttribute('aria-label')||x.title||x.innerText||'').trim()==='${t}'));if(b){b.click();return 'ok'}return 'no'})()`
  let r = await S('Runtime.evaluate',{expression:click('思考刹车'),returnByValue:true})
  console.log('panel:', r.result.result.value)
  await sleep(2500)
  r = await S('Runtime.evaluate',{expression:click('全局'),returnByValue:true})
  console.log('tab:', r.result.result.value)
  await sleep(4000)
  r = await S('Runtime.evaluate',{expression:"document.body.innerText.replace(/\\n+/g,' | ').slice(0,1800)",returnByValue:true})
  console.log('TEXT:', r.result.result.value)
  ws.close(); proc.kill(); process.exit(0)
})()
