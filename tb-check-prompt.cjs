// Verify whether the invisible steering section actually reaches the model request.
// Scans the live session log for events whose payload contains "think-brake" / 思考刹车
// and reports event type + seq + a short excerpt, split by a cutoff timestamp.
const fs = require('node:fs')
const zlib = require('node:zlib')
const path = require('node:path')

const FILE = process.argv[2]
const CUTOFF = process.argv[3] || '1970-01-01T00:00:00Z'
const buf = fs.readFileSync(FILE)

// session.v4.jsonl.zstd is a concatenation of independent zstd frames.
const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
const starts = []
for (let i = 0; i + 4 <= buf.length; i++) {
  if (buf[i] === 0x28 && buf[i + 1] === 0xb5 && buf[i + 2] === 0x2f && buf[i + 3] === 0xfd) starts.push(i)
}
let text = ''
for (let k = 0; k < starts.length; k++) {
  const end = k + 1 < starts.length ? starts[k + 1] : buf.length
  try { text += zlib.zstdDecompressSync(buf.subarray(starts[k], end)).toString('utf8') } catch {}
}
const lines = text.split('\n').filter(Boolean)
const cutoff = Date.parse(CUTOFF)

const hits = []
const byType = {}
for (const line of lines) {
  let ev
  try { ev = JSON.parse(line) } catch { continue }
  byType[ev.type] = (byType[ev.type] || 0) + 1
  const s = line
  if (!/think-brake|思考刹车/.test(s)) continue
  hits.push({ type: ev.type, seq: ev.seq, time: ev.time, after: Date.parse(ev.time) >= cutoff, excerpt: s.slice(0, 260) })
}

const after = hits.filter(h => h.after)
console.log('total events:', lines.length)
console.log('cutoff:', CUTOFF)
console.log('hits with marker:', hits.length, '| after cutoff:', after.length)
console.log('hits by type (all):', JSON.stringify(hits.reduce((a, h) => (a[h.type] = (a[h.type] || 0) + 1, a), {})))
console.log('hits by type (after cutoff):', JSON.stringify(after.reduce((a, h) => (a[h.type] = (a[h.type] || 0) + 1, a), {})))
console.log('\n--- after-cutoff hits ---')
for (const h of after.slice(0, 12)) {
  console.log(`[${h.type} seq=${h.seq} ${h.time}]`)
  console.log('  ' + h.excerpt.replace(/\s+/g, ' '))
}
console.log('\n--- event types present ---')
console.log(JSON.stringify(byType, null, 0))
