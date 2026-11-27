import { scanHistory, aggregate, sliceRange } from './history.js'
const r = scanHistory({ sessionsRoot: 'C:\\Users\\L\\DSMemory\\home\\sessions', cacheFile: 'C:\\Users\\L\\AppData\\Local\\Temp\\tb-hist-cache.json' })
const agg = aggregate(sliceRange(r.turns, 'all'))
console.log('tools', JSON.stringify(agg.tools.slice(0,8)))
const d7 = aggregate(sliceRange(r.turns, '7d'))
console.log('7d days', d7.days.length, 'reasoning', d7.days.reduce((a,d)=>a+d.reasoning,0))
