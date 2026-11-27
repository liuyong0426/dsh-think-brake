// think-brake client：可视化面板 + composer 徽章 + 设置页。
//
// 三个挂载点：
//   sidebar.panellist  → 侧边栏「思考刹车」图标（点开进入整页面板）
//   main (key 'think-brake') → 整页面板：实时 / 历史 / 工具 / 设置
//   conversation.input.left  → composer 左侧三态徽章
//   settings.section   → 设置页（与面板共享同一套取数逻辑）
//
// 所有数据都来自本机 HTTP 路由 /think-brake/*，不触碰 Host 内部状态。
// 样式全部内联、只用 --dsw-alias-* 主题 token，卸载即随之消失。
(function () {
  var MODES = ['auto', 'remind', 'off']
  var MODE_LABEL = { auto: '自动', remind: '仅提醒', off: '关闭' }
  var MODE_HINT = {
    auto: '自动压制：超过单轮预算会注入收口提示，并拦截重复/超限的只读工具。',
    remind: '仅提醒：只注入收口提示，不拦截任何工具。',
    off: '已关闭：不注入提示、不拦截工具。',
  }

  function fmtNum(n) {
    n = Number(n) || 0
    if (n >= 1000000) return (n / 1000000).toFixed(1) + 'M'
    if (n >= 10000) return (n / 1000).toFixed(1) + 'k'
    return String(Math.round(n))
  }

  function fmtDuration(ms) {
    ms = Number(ms) || 0
    if (ms < 1000) return '0s'
    var s = Math.round(ms / 1000)
    if (s < 60) return s + 's'
    var m = Math.floor(s / 60)
    if (m < 60) return m + 'm ' + (s % 60) + 's'
    return Math.floor(m / 60) + 'h ' + (m % 60) + 'm'
  }

  function fmtTime(ts) {
    if (!ts) return '—'
    try {
      var d = new Date(ts)
      var p = function (v) { return v < 10 ? '0' + v : String(v) }
      return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes())
    } catch (e) { return '—' }
  }

  function getJson(url) {
    return fetch(url, { headers: { accept: 'application/json' } })
      .then(function (r) { return r.ok ? r.json() : null })
      .catch(function () { return null })
  }

  function postJson(url, body) {
    return fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body || {}),
    }).then(function (r) { return r.ok ? r.json() : null }).catch(function () { return null })
  }

  // ---- 共享样式 ----
  function makeStyles() {
    return {
      card: {
        border: '1px solid var(--dsw-alias-border-l1)',
        borderRadius: '10px',
        padding: '12px 14px',
        background: 'var(--dsw-alias-bg-layer-1)',
      },
      cardTitle: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary)', marginBottom: '6px' },
      big: { fontSize: '22px', fontWeight: 600, color: 'var(--dsw-alias-label-primary)', fontVariantNumeric: 'tabular-nums', lineHeight: '26px' },
      unit: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary)', marginLeft: '3px' },
      muted: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' },
      label: { fontSize: '13px', color: 'var(--dsw-alias-label-primary)' },
      row: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', padding: '9px 0', borderBottom: '1px solid var(--dsw-alias-border-l1)' },
      input: {
        width: '88px', height: '28px', padding: '0 8px', borderRadius: '6px',
        border: '1px solid var(--dsw-alias-border-l1)', background: 'var(--dsw-alias-bg-base)',
        color: 'var(--dsw-alias-label-primary)', fontSize: '13px', textAlign: 'right',
        fontVariantNumeric: 'tabular-nums',
      },
      btn: {
        height: '28px', padding: '0 12px', borderRadius: '6px',
        border: '1px solid var(--dsw-alias-border-l1)', background: 'transparent',
        color: 'var(--dsw-alias-label-primary)', fontSize: '13px', cursor: 'pointer',
        whiteSpace: 'nowrap',
      },
      btnOn: {
        height: '28px', padding: '0 12px', borderRadius: '6px',
        border: '1px solid var(--dsw-alias-brand-primary)', background: 'transparent',
        color: 'var(--dsw-alias-brand-primary)', fontSize: '13px', cursor: 'pointer',
        whiteSpace: 'nowrap',
      },
      tab: {
        height: '30px', padding: '0 14px', borderRadius: '8px', border: 'none',
        background: 'transparent', color: 'var(--dsw-alias-label-secondary)',
        fontSize: '13px', cursor: 'pointer',
      },
      tabOn: {
        height: '30px', padding: '0 14px', borderRadius: '8px', border: 'none',
        background: 'var(--dsw-alias-bg-layer-2)', color: 'var(--dsw-alias-label-primary)',
        fontSize: '13px', cursor: 'pointer', fontWeight: 600,
      },
      bar: { height: '6px', borderRadius: '3px', background: 'var(--dsw-alias-bg-layer-2)', overflow: 'hidden' },
      th: { textAlign: 'left', fontSize: '11px', fontWeight: 500, color: 'var(--dsw-alias-label-secondary)', padding: '6px 8px', whiteSpace: 'nowrap' },
      td: { fontSize: '12px', color: 'var(--dsw-alias-label-primary)', padding: '6px 8px', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' },
    }
  }

  // ---- 通用小组件 ----
  function makeBits(React, S) {
    var h = React.createElement

    function StatCard(props) {
      return h('div', { style: Object.assign({}, S.card, { flex: '1 1 0', minWidth: '110px' }) },
        h('div', { style: S.cardTitle }, props.title),
        h('div', { style: S.big }, props.value, props.unit ? h('span', { style: S.unit }, props.unit) : null),
        props.hint ? h('div', { style: Object.assign({}, S.muted, { marginTop: '4px' }) }, props.hint) : null,
      )
    }

    function Meter(props) {
      var pct = Math.max(0, Math.min(100, Number(props.pct) || 0))
      var color = props.color || 'var(--dsw-alias-brand-primary)'
      return h('div', null,
        h('div', { style: { display: 'flex', justifyContent: 'space-between', fontSize: '12px', marginBottom: '4px' } },
          h('span', { style: { color: 'var(--dsw-alias-label-secondary)' } }, props.label),
          h('span', { style: { color: 'var(--dsw-alias-label-primary)', fontVariantNumeric: 'tabular-nums' } }, props.text),
        ),
        h('div', { style: S.bar }, h('div', { style: { height: '100%', width: pct + '%', background: color, borderRadius: '3px', transition: 'width .3s' } })),
      )
    }

    // 单步思考长度曲线：纯 SVG，无外部依赖
    function Sparkline(props) {
      var data = props.data || []
      var W = props.width || 640
      var H = props.height || 90
      if (!data.length) {
        return h('div', { style: Object.assign({}, S.muted, { padding: '24px 0', textAlign: 'center' }) }, '还没有数据——本轮开始思考后这里会实时画出曲线。')
      }
      var max = 1
      for (var i = 0; i < data.length; i++) { var v = Number(data[i].chars) || 0; if (v > max) max = v }
      var budget = Number(props.budget) || 0
      // 预算虚线要始终可见：纵轴上限取「数据峰值」和「预算」的较大者，
      // 否则单步都没超预算时虚线会掉出画布，反而看不到参考线。
      var scale = Math.max(max, budget > 0 ? budget : 0)
      var pad = 4
      var top = 18 // 顶部留出「峰值」文字的位置，避免文字压在曲线上
      var plot = H - pad - top
      var stepX = data.length > 1 ? (W - pad * 2) / (data.length - 1) : 0
      var pts = []
      for (var j = 0; j < data.length; j++) {
        var y = H - pad - ((Number(data[j].chars) || 0) / scale) * plot
        pts.push((pad + j * stepX).toFixed(1) + ',' + y.toFixed(1))
      }
      var budgetY = budget > 0 ? (H - pad - (budget / scale) * plot).toFixed(1) : null
      // 文字不放进 SVG：viewBox 被拉伸到 100% 宽时，SVG 内的 font-size 会跟着放大到很夸张。
      return h('div', null,
        h('div', { style: { fontSize: '11px', color: 'var(--dsw-alias-label-secondary)', marginBottom: '2px' } }, '峰值 ' + fmtNum(max) + ' 字符'),
        h('svg', { viewBox: '0 0 ' + W + ' ' + H, width: '100%', height: H, preserveAspectRatio: 'none', style: { display: 'block' } },
          budgetY ? h('line', { x1: pad, x2: W - pad, y1: budgetY, y2: budgetY, stroke: 'var(--dsw-alias-state-warn-primary)', strokeWidth: 1, strokeDasharray: '4 3', opacity: 0.8 }) : null,
          h('polyline', { points: pts.join(' '), fill: 'none', stroke: 'var(--dsw-alias-brand-primary)', strokeWidth: 1.6, strokeLinejoin: 'round' }),
        ),
      )
    }

    // 横向条形对比（调用 vs 拦截）
    function BarRows(props) {
      var rows = props.rows || []
      if (!rows.length) return h('div', { style: Object.assign({}, S.muted, { padding: '16px 0' }) }, props.empty || '暂无数据。')
      var max = 1
      rows.forEach(function (r) { var v = Number(props.value(r)) || 0; if (v > max) max = v })
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '7px' } }, rows.map(function (r, idx) {
        var v = Number(props.value(r)) || 0
        var second = props.second ? Number(props.second(r)) || 0 : 0
        var name = props.name(r)
        var pct = (v / max) * 100
        var secondPct = (second / max) * 100
        return h('div', { key: String(name) + idx, style: { display: 'flex', alignItems: 'center', gap: '10px' } },
          h('div', {
            style: { width: '130px', flex: '0 0 auto', fontSize: '12px', color: 'var(--dsw-alias-label-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
            title: String(name),
          }, String(name)),
          h('div', { style: Object.assign({}, S.bar, { flex: '1 1 auto', height: '10px', position: 'relative' }) },
            h('div', { style: { height: '100%', width: pct + '%', background: 'var(--dsw-alias-brand-primary)', borderRadius: '3px' } }),
            secondPct > 0 ? h('div', {
              style: {
                position: 'absolute', top: 0, left: 0, height: '100%', width: secondPct + '%',
                background: 'var(--dsw-alias-state-error-primary)', borderRadius: '3px', opacity: 0.85,
              },
            }) : null,
          ),
          h('div', { style: { width: '76px', flex: '0 0 auto', textAlign: 'right', fontSize: '12px', color: 'var(--dsw-alias-label-secondary)', fontVariantNumeric: 'tabular-nums' } },
            fmtNum(v) + (second ? ' / ' + fmtNum(second) : '')),
        )
      }))
    }

    // ---- 纵向柱状图：按天用量。纯 SVG，无依赖。 ----
    function VBarChart(props) {
      var data = props.data || []
      var H = props.height || 120
      var label = props.label || function (d) { return d.label }
      var value = props.value || function (d) { return d.value }
      if (!data.length) return h('div', { style: Object.assign({}, S.muted, { padding: '20px 0', textAlign: 'center' }) }, props.empty || '暂无数据。')
      var max = 1
      data.forEach(function (d) { var v = Number(value(d)) || 0; if (v > max) max = v })
      // 用 div 而不是 SVG 画柱：柱宽要随容器自适应，SVG 拉伸会把描边和字号一起拉变形。
      return h('div', null,
        h('div', { style: { display: 'flex', alignItems: 'flex-end', gap: '3px', height: H + 'px', paddingTop: '4px' } },
          data.map(function (d, i) {
            var v = Number(value(d)) || 0
            var pct = max > 0 ? (v / max) * 100 : 0
            return h('div', {
              key: 'vb' + i,
              title: label(d) + '：' + fmtNum(v) + (props.unit || ''),
              style: { flex: '1 1 0', minWidth: '2px', display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', height: '100%' },
            },
              h('div', {
                style: {
                  height: Math.max(v > 0 ? 2 : 0, pct) + '%',
                  background: props.color || 'var(--dsw-alias-brand-primary)',
                  borderRadius: '2px 2px 0 0',
                  opacity: v > 0 ? 1 : 0.15,
                },
              }),
            )
          }),
        ),
        h('div', { style: { display: 'flex', justifyContent: 'space-between', fontSize: '10px', color: 'var(--dsw-alias-label-secondary)', marginTop: '4px' } },
          h('span', null, label(data[0])),
          data.length > 2 ? h('span', null, label(data[Math.floor(data.length / 2)])) : null,
          h('span', null, label(data[data.length - 1])),
        ),
      )
    }

    // ---- 环形图：占比构成。用 stroke-dasharray 画弧，比 conic-gradient 更好控制间隙。 ----
    function Donut(props) {
      var rows = props.rows || []
      var size = props.size || 120
      var stroke = props.stroke || 14
      var total = rows.reduce(function (a, r) { return a + (Number(r.value) || 0) }, 0)
      if (!total) return h('div', { style: Object.assign({}, S.muted, { padding: '20px 0', textAlign: 'center' }) }, props.empty || '暂无数据。')
      var r = (size - stroke) / 2
      var c = 2 * Math.PI * r
      var offset = 0
      var palette = props.palette || [
        'var(--dsw-alias-brand-primary)',
        'var(--dsw-alias-state-success-primary)',
        'var(--dsw-alias-state-warn-primary)',
        'var(--dsw-alias-state-error-primary)',
        'var(--dsw-alias-label-secondary)',
        'var(--dsw-alias-state-idle-primary)',
      ]
      return h('div', { style: { display: 'flex', gap: '18px', alignItems: 'center', flexWrap: 'wrap' } },
        h('div', { style: { position: 'relative', width: size + 'px', height: size + 'px', flex: '0 0 auto' } },
          h('svg', { viewBox: '0 0 ' + size + ' ' + size, width: size, height: size, style: { display: 'block', transform: 'rotate(-90deg)' } },
            rows.map(function (row, i) {
              var v = Number(row.value) || 0
              var frac = v / total
              var dash = frac * c
              var seg = h('circle', {
                key: 'dc' + i,
                cx: size / 2, cy: size / 2, r: r,
                fill: 'none',
                stroke: palette[i % palette.length],
                strokeWidth: stroke,
                strokeDasharray: dash + ' ' + (c - dash),
                strokeDashoffset: -offset,
              })
              offset += dash
              return seg
            }),
          ),
          h('div', {
            style: {
              position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column',
              alignItems: 'center', justifyContent: 'center', pointerEvents: 'none',
            },
          },
            h('div', { style: { fontSize: '15px', fontWeight: 600, color: 'var(--dsw-alias-label-primary)', fontVariantNumeric: 'tabular-nums' } }, props.centerValue || fmtNum(total)),
            props.centerLabel ? h('div', { style: { fontSize: '10px', color: 'var(--dsw-alias-label-secondary)' } }, props.centerLabel) : null,
          ),
        ),
        h('div', { style: { flex: '1 1 200px', display: 'flex', flexDirection: 'column', gap: '5px', minWidth: '180px' } },
          rows.map(function (row, i) {
            var v = Number(row.value) || 0
            return h('div', { key: 'dl' + i, style: { display: 'flex', alignItems: 'center', gap: '7px', fontSize: '12px' } },
              h('span', { style: { width: '8px', height: '8px', borderRadius: '2px', background: palette[i % palette.length], flex: '0 0 auto' } }),
              h('span', { style: { color: 'var(--dsw-alias-label-primary)', flex: '1 1 auto', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, String(row.name)),
              h('span', { style: { color: 'var(--dsw-alias-label-secondary)', fontVariantNumeric: 'tabular-nums', flex: '0 0 auto' } },
                ((v / total) * 100).toFixed(1) + '%'),
            )
          }),
        ),
      )
    }

    // ---- 日历热力图：按天活跃度。5 档深浅，跟 GitHub 贡献图同构。 ----
    function Heatmap(props) {
      var days = props.days || []
      if (!days.length) return h('div', { style: Object.assign({}, S.muted, { padding: '20px 0', textAlign: 'center' }) }, props.empty || '暂无数据。')
      var value = props.value || function (d) { return d.turns }
      var max = 1
      days.forEach(function (d) { var v = Number(value(d)) || 0; if (v > max) max = v })
      var level = function (v) {
        if (!v) return 0
        var ratio = v / max
        if (ratio > 0.75) return 4
        if (ratio > 0.5) return 3
        if (ratio > 0.25) return 2
        return 1
      }
      var opacity = [0.06, 0.28, 0.5, 0.72, 1]
      // 从周一排起：先算首日星期几，补空格，再按 7 个一行铺。
      var first = new Date(days[0].date + 'T00:00:00')
      var pad = (first.getDay() + 6) % 7
      var cells = []
      for (var i = 0; i < pad; i += 1) cells.push(null)
      days.forEach(function (d) { cells.push(d) })
      var weeks = []
      for (var j = 0; j < cells.length; j += 7) weeks.push(cells.slice(j, j + 7))
      return h('div', null,
        h('div', { style: { display: 'flex', gap: '3px', overflowX: 'auto', paddingBottom: '2px' } },
          weeks.map(function (week, wi) {
            return h('div', { key: 'wk' + wi, style: { display: 'flex', flexDirection: 'column', gap: '3px' } },
              week.map(function (d, di) {
                if (!d) return h('div', { key: 'e' + wi + di, style: { width: '11px', height: '11px' } })
                var v = Number(value(d)) || 0
                var lv = level(v)
                return h('div', {
                  key: 'd' + wi + di,
                  title: d.date + '：' + fmtNum(v) + (props.unit || ''),
                  style: {
                    width: '11px', height: '11px', borderRadius: '2px',
                    background: 'var(--dsw-alias-brand-primary)',
                    opacity: opacity[lv],
                  },
                })
              }),
            )
          }),
        ),
        h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '6px', fontSize: '10px', color: 'var(--dsw-alias-label-secondary)' } },
          h('span', null, days[0].date + ' → ' + days[days.length - 1].date),
          h('span', { style: { display: 'flex', alignItems: 'center', gap: '3px' } },
            h('span', null, '少'),
            [0, 1, 2, 3, 4].map(function (lv) {
              return h('span', { key: 'lg' + lv, style: { width: '9px', height: '9px', borderRadius: '2px', background: 'var(--dsw-alias-brand-primary)', opacity: opacity[lv], display: 'inline-block' } })
            }),
            h('span', null, '多'),
          ),
        ),
      )
    }

    // ---- 紧凑横条列表：名称 + 细条 + 数值（参考上下文洞察的「技能加载 / 工具调用」排版） ----
    function MiniBars(props) {
      var rows = props.rows || []
      if (!rows.length) return h('div', { style: Object.assign({}, S.muted, { padding: '12px 0' }) }, props.empty || '暂无数据。')
      var max = 1
      rows.forEach(function (r) { var v = Number(props.value(r)) || 0; if (v > max) max = v })
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } }, rows.map(function (r, i) {
        var v = Number(props.value(r)) || 0
        var pct = max > 0 ? (v / max) * 100 : 0
        var color = props.colors ? props.colors[i % props.colors.length] : 'var(--dsw-alias-brand-primary)'
        return h('div', { key: 'mb' + i, style: { display: 'flex', alignItems: 'center', gap: '8px' } },
          h('span', { style: { width: '7px', height: '7px', borderRadius: '50%', background: color, flex: '0 0 auto' } }),
          h('span', {
            style: { flex: '0 0 auto', width: props.nameWidth || '118px', fontSize: '12px', color: 'var(--dsw-alias-label-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
            title: String(props.name(r)),
          }, String(props.name(r))),
          h('div', { style: Object.assign({}, S.bar, { flex: '1 1 auto', height: '5px' }) },
            h('div', { style: { height: '100%', width: pct + '%', background: color, borderRadius: '3px' } })),
          h('span', { style: { flex: '0 0 auto', minWidth: '46px', textAlign: 'right', fontSize: '11px', color: 'var(--dsw-alias-label-secondary)', fontVariantNumeric: 'tabular-nums' } },
            '×' + fmtNum(v)),
        )
      }))
    }

    // ---- 24 小时分布：竖向细柱，标出最忙的时段 ----
    function HourBars(props) {
      var hours = props.hours || []
      var max = 1
      hours.forEach(function (v) { if (v > max) max = v })
      var peak = 0
      hours.forEach(function (v, i) { if (v > hours[peak]) peak = i })
      return h('div', null,
        h('div', { style: { display: 'flex', alignItems: 'flex-end', gap: '2px', height: (props.height || 64) + 'px' } },
          hours.map(function (v, i) {
            var pct = max > 0 ? (v / max) * 100 : 0
            return h('div', {
              key: 'hb' + i,
              title: i + ' 时：' + fmtNum(v) + ' 轮',
              style: { flex: '1 1 0', height: '100%', display: 'flex', flexDirection: 'column', justifyContent: 'flex-end' },
            },
              h('div', {
                style: {
                  height: Math.max(v > 0 ? 2 : 0, pct) + '%',
                  background: i === peak && v > 0 ? 'var(--dsw-alias-state-warn-primary)' : 'var(--dsw-alias-brand-primary)',
                  borderRadius: '2px 2px 0 0',
                  opacity: v > 0 ? 0.9 : 0.12,
                },
              }),
            )
          }),
        ),
        h('div', { style: { display: 'flex', justifyContent: 'space-between', fontSize: '10px', color: 'var(--dsw-alias-label-secondary)', marginTop: '4px' } },
          h('span', null, '0 时'), h('span', null, '12 时'), h('span', null, '23 时')),
      )
    }

    return {
      StatCard: StatCard, Meter: Meter, Sparkline: Sparkline, BarRows: BarRows,
      VBarChart: VBarChart, Donut: Donut, Heatmap: Heatmap, MiniBars: MiniBars, HourBars: HourBars,
    }
  }

  // ---- 徽章 ----
  function makeBadge(React, S) {
    var h = React.createElement
    var COLOR = {
      auto: 'var(--dsw-alias-state-success-primary)',
      remind: 'var(--dsw-alias-state-warn-primary)',
      off: 'var(--dsw-alias-state-idle-primary)',
    }

    return function ThinkBrakeBadge(props) {
      var sessionId = props && props.sessionId
      var st = React.useState(null)
      var snap = st[0]
      var setSnap = st[1]

      React.useEffect(function () {
        if (!sessionId) return
        var alive = true
        function tick() {
          if (document.hidden) return
          getJson('/think-brake/state?session=' + encodeURIComponent(String(sessionId)))
            .then(function (data) { if (alive && data) setSnap(data) })
        }
        tick()
        var timer = setInterval(tick, 2500)
        return function () { alive = false; clearInterval(timer) }
      }, [sessionId])

      if (!sessionId) return null
      var mode = (snap && snap.mode) || 'auto'
      var next = MODES[(MODES.indexOf(mode) + 1) % MODES.length]
      var over = snap && snap.level >= 1
      var text = MODE_LABEL[mode] || MODE_LABEL.auto
      if (over && snap) text += ' · ' + snap.step + '/' + snap.hard
      var hint = MODE_HINT[mode] || MODE_HINT.auto
      if (snap) {
        hint += '\n本轮：' + snap.step + ' 步 / ' + snap.toolCalls + ' 次调用，思考 ' + fmtNum(snap.reasoningChars) + ' 字符'
          + '；已提醒 ' + snap.steered + ' 次，拦截 ' + snap.denied + ' 次。\n点击切换模式。'
      }

      function cycle() {
        postJson('/think-brake/mode', { mode: next, session: String(sessionId) })
          .then(function (data) { if (data && data.state) setSnap(data.state) })
      }

      return h('button', {
        type: 'button',
        onClick: cycle,
        title: hint,
        'aria-label': text,
        style: {
          display: 'inline-flex', alignItems: 'center', gap: '5px',
          height: '24px', padding: '0 8px', marginRight: '2px',
          borderRadius: '6px', border: '1px solid var(--dsw-alias-border-l1)',
          background: 'transparent', color: 'var(--dsw-alias-label-secondary)',
          fontSize: '12px', lineHeight: '20px', whiteSpace: 'nowrap',
          cursor: 'pointer', userSelect: 'none', fontVariantNumeric: 'tabular-nums',
        },
      }, h('span', {
        style: { width: '6px', height: '6px', borderRadius: '50%', background: COLOR[mode] || COLOR.auto, flex: '0 0 auto' },
      }), text)
    }
  }

  // ---- 侧边栏图标 ----
  function makePanelIcon(React) {
    var h = React.createElement
    return function ThinkBrakeIcon(props) {
      var size = (props && props.size) || 20
      var active = !!(props && props.active)
      return h('svg', {
        viewBox: '0 0 24 24', width: size, height: size, 'aria-hidden': true,
        style: { display: 'block', pointerEvents: 'none' },
      },
        h('path', {
          d: 'M4 17a9 9 0 1 1 16 0',
          fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round',
          opacity: active ? 1 : 0.75,
        }),
        h('path', { d: 'M12 13.5 16 8.5', fill: 'none', stroke: 'currentColor', strokeWidth: 1.9, strokeLinecap: 'round' }),
        h('circle', { cx: 12, cy: 13.5, r: 1.7, fill: 'currentColor' }),
        h('path', { d: 'M6.2 14.5h1.4M16.4 14.5h1.4', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', opacity: 0.7 }),
      )
    }
  }

  // ---- 整页面板 ----
  function makePanel(React, S, B) {
    var h = React.createElement
    var TABS = ['全局', '实时', '历史', '工具', '设置']
    var RANGE_LABEL = { today: '今天', '7d': '近 7 天', '30d': '近 30 天', all: '全部' }
    var RANGES = ['today', '7d', '30d', 'all']
    var FIELDS = [
      ['softSteps', '软上限步数', '单轮达到这个步数开始注入收口提示。'],
      ['hardSteps', '硬上限步数', '达到后拦截只读探索类工具，逼模型收口。'],
      ['softToolCalls', '软上限工具调用', '单轮工具调用数软上限。'],
      ['hardToolCalls', '硬上限工具调用', '单轮工具调用数硬上限。'],
      ['repeatLimit', '重复调用容忍', '同名同参数调用出现这么多次后，再出现就拦截。'],
      ['reasoningCharBudget', '单步思考字符预算', '单步 reasoning 超过这个长度会追加「别复述」提示。'],
      ['complexMultiplier', '复杂任务放宽倍数', '命中代码/调试特征时，所有上限乘以这个倍数。'],
      ['shortSoftSteps', '短问答软上限', '短问题自动收紧到这个步数。'],
      ['shortHardSteps', '短问答硬上限', '短问题自动收紧到这个步数。'],
    ]

    return function ThinkBrakePanel() {
      var tabState = React.useState('全局')
      var tab = tabState[0]
      var setTab = tabState[1]
      var ovState = React.useState(null)
      var ov = ovState[0]
      var setOv = ovState[1]
      var detailState = React.useState(null)
      var detail = detailState[0]
      var setDetail = detailState[1]
      var pickState = React.useState('')
      var picked = pickState[0]
      var setPicked = pickState[1]
      var activeState = React.useState('')
      var activeId = activeState[0]
      var setActiveId = activeState[1]
      var liveState = React.useState(null)
      var live = liveState[0]
      var setLive = liveState[1]
      var noticeState = React.useState('')
      var notice = noticeState[0]
      var setNotice = noticeState[1]
      var rangeState = React.useState('30d')
      var range = rangeState[0]
      var setRange = rangeState[1]
      var histState = React.useState(null)
      var hist = histState[0]
      var setHist = histState[1]
      var histLoadingState = React.useState(false)
      var histLoading = histLoadingState[0]
      var setHistLoading = histLoadingState[1]
      // 全局页的指标切换：hook 必须放在组件顶层，不能写在 if (tab === ...) 分支里，
      // 否则切页签时 hook 顺序变化，React 会把状态错配给别的 hook。
      var metricState = React.useState('reasoning')
      var metric = metricState[0]
      var setMetric = metricState[1]

      React.useEffect(function () {
        var alive = true
        setHistLoading(true)
        getJson('/think-brake/history?range=' + encodeURIComponent(range)).then(function (data) {
          if (!alive) return
          setHist(data)
          setHistLoading(false)
        })
        return function () { alive = false }
      }, [range])

      React.useEffect(function () {
        var alive = true
        function tick() {
          if (document.hidden) return
          getJson('/think-brake/overview').then(function (data) {
            if (!alive || !data) return
            setOv(data)
            // main 插槽没有 Session 绑定，所以「实时」页签自己挑一个正在跑的会话：
            // 优先用户手选的，其次最近有活动的那个。
            setActiveId(function (prev) {
              var running = (data.live || []).map(function (r) { return r.id })
              if (prev && running.indexOf(prev) >= 0) return prev
              return running.length ? running[running.length - 1] : ''
            })
          })
        }
        tick()
        var timer = setInterval(tick, 2000)
        return function () { alive = false; clearInterval(timer) }
      }, [])

      React.useEffect(function () {
        if (!activeId) { setLive(null); return }
        var alive = true
        var idle = 0
        function tick() {
          if (document.hidden) { idle += 1; return }
          getJson('/think-brake/state?session=' + encodeURIComponent(activeId)).then(function (data) {
            if (!alive || !data) return
            setLive(data)
            // 本轮没有在跑（没有步骤、没有工具调用）就逐步退避，避免空转打接口。
            var busy = (data.step || 0) > 0 || (data.toolCalls || 0) > 0
            idle = busy ? 0 : Math.min(idle + 1, 6)
          })
        }
        tick()
        // 1.5s 起步，空闲时最多退到 1.5s * 6 = 9s 一次。
        var timer = setInterval(function () {
          var delay = 1500 * (1 + idle)
          if (idle > 0) {
            clearInterval(timer)
            timer = setInterval(tick, delay)
          }
          tick()
        }, 1500)
        return function () { alive = false; clearInterval(timer) }
      }, [activeId])

      React.useEffect(function () {
        if (!picked) { setDetail(null); return }
        var alive = true
        getJson('/think-brake/session?session=' + encodeURIComponent(picked)).then(function (data) {
          if (alive && data) setDetail(data)
        })
        return function () { alive = false }
      }, [picked])

      var lifetime = (ov && ov.lifetime) || {}
      var baseline = (ov && ov.baseline) || { normal: 25, short: 8, complex: 60 }
      var config = (live && live.config) || (ov && ov.config) || {}
      var mode = (live && live.mode) || (config && config.mode) || 'auto'

      function setMode(next, persist) {
        postJson('/think-brake/mode', { mode: next, persist: !!persist, session: activeId || '' }).then(function (data) {
          if (data && data.state) setLive(data.state)
          setNotice(persist ? (data && data.persisted ? '已保存到插件配置。' : '已生效，但当前 profile 无法写回配置（仅本次运行）。') : '已应用（仅本次运行）。')
        })
      }

      function setNumber(key, value) {
        var patch = {}
        patch[key] = Number(value)
        postJson('/think-brake/config', { patch: patch, session: activeId || '' }).then(function (data) {
          setNotice(data && data.persisted ? '已保存。' : '已生效（仅本次运行）。')
          if (data && data.state) setLive(data.state)
        })
      }

      function resetAll() {
        postJson('/think-brake/reset', {}).then(function (data) {
          if (data && data.overview) { setOv(data.overview); setPicked(''); setDetail(null) }
          setNotice('累计统计已清零。')
        })
      }

      // ---- 头部 ----
      var header = h('div', { style: { display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '16px', flexWrap: 'wrap' } },
        h('div', null,
          h('div', { style: { fontSize: '17px', fontWeight: 600, color: 'var(--dsw-alias-label-primary)' } }, '思考刹车'),
          h('div', { style: Object.assign({}, S.muted, { marginTop: '3px' }) }, '压制单轮内的探索爆炸，并记录它到底省下了什么。'),
        ),
        h('div', { style: { display: 'flex', gap: '6px', alignItems: 'center', flexWrap: 'wrap' } },
          MODES.map(function (m) {
            return h('button', {
              key: m, type: 'button',
              onClick: function () { setMode(m, true) },
              style: m === mode ? S.btnOn : S.btn,
              title: MODE_HINT[m],
            }, MODE_LABEL[m])
          }),
        ),
      )

      // ---- 页签 ----
      var tabBar = h('div', { style: { display: 'flex', gap: '4px', marginTop: '14px', borderBottom: '1px solid var(--dsw-alias-border-l1)', paddingBottom: '8px' } },
        TABS.map(function (t) {
          return h('button', { key: t, type: 'button', onClick: function () { setTab(t) }, style: t === tab ? S.tabOn : S.tab }, t)
        }),
      )

      var body = []

      // ===== 全局：扫本机所有会话日志得到的跨会话统计 =====
      if (tab === '全局') {
        var hTotals = (hist && hist.totals) || {}
        var hDays = (hist && hist.days) || []
        var hSessions = (hist && hist.sessions) || []
        var hTools = (hist && hist.tools) || []
        var hCats = (hist && hist.categories) || []
        var hModels = (hist && hist.models) || []
        var hHours = (hist && hist.hours) || []
        var hTurns = Number(hTotals.turns) || 0
        var hReasoning = Number(hTotals.reasoning) || 0
        var hText = Number(hTotals.text) || 0
        var activeDays = hDays.filter(function (d) { return (d.turns || 0) > 0 }).length
        var avgSteps = hTurns ? (Number(hTotals.steps) || 0) / hTurns : 0
        var ratio = hText > 0 ? hReasoning / hText : 0

        // 时间范围切换器，跟上下文洞察同位置（右上）
        var rangePicker = h('div', { style: { display: 'flex', gap: '4px', alignItems: 'center', flexWrap: 'wrap' } },
          RANGES.map(function (r) {
            return h('button', {
              key: r, type: 'button',
              onClick: function () { setRange(r) },
              style: r === range ? S.btnOn : S.btn,
            }, RANGE_LABEL[r])
          }),
        )

        body.push(h('div', { key: 'gHead', style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap', marginTop: '14px' } },
          h('div', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' } },
            histLoading ? '正在扫描会话日志…'
              : hist ? ('扫描 ' + (hist.files || 0) + ' 份会话日志 · ' + (hist.turnCount || 0) + ' 轮历史 · 本窗口 ' + (hist.windowTurns || 0) + ' 轮')
                : '尚未取到历史数据。'),
          rangePicker,
        ))

        body.push(h('div', { key: 'gCards', style: { display: 'flex', gap: '10px', flexWrap: 'wrap', marginTop: '12px' } },
          h(B.StatCard, { title: '全部轮次', value: fmtNum(hTurns), unit: '轮', hint: activeDays + ' 个活跃日 · ' + hSessions.length + ' 个会话' }),
          h(B.StatCard, { title: '思考总量', value: fmtNum(hReasoning), unit: '字符', hint: '可见输出仅 ' + fmtNum(hText) + ' 字符' }),
          h(B.StatCard, { title: '思考/输出比', value: ratio ? ratio.toFixed(0) + ':1' : '—', hint: '越高说明中间推理越占主导' }),
          h(B.StatCard, { title: '工具调用', value: fmtNum(hTotals.calls), unit: '次', hint: hTools.length + ' 种工具' }),
          h(B.StatCard, { title: '平均步数', value: avgSteps ? avgSteps.toFixed(1) : '—', unit: '步/轮', hint: '历史基线 普通 ' + baseline.normal + ' 步' }),
        ))

        // 按天用量柱状图（可切换指标：思考字符 / 轮次 / 工具调用）
        var METRICS = [
          ['reasoning', '思考字符', '字符'],
          ['turns', '轮次', ' 轮'],
          ['calls', '工具调用', ' 次'],
        ]
        var curMetric = METRICS[0]
        METRICS.forEach(function (m) { if (m[0] === metric) curMetric = m })
        var chartDays = hDays.slice(-30)
        body.push(h('div', { key: 'gDaily', style: Object.assign({}, S.card, { marginTop: '12px' }) },
          h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '10px', flexWrap: 'wrap', marginBottom: '8px' } },
            h('div', { style: S.cardTitle }, '每日用量（最多 30 天）'),
            h('div', { style: { display: 'flex', gap: '4px' } }, METRICS.map(function (m) {
              return h('button', {
                key: m[0], type: 'button',
                onClick: function () { setMetric(m[0]) },
                style: Object.assign({}, m[0] === metric ? S.btnOn : S.btn, { height: '24px', padding: '0 9px', fontSize: '12px' }),
              }, m[1])
            })),
          ),
          h(B.VBarChart, {
            data: chartDays.map(function (d) { return { label: d.date.slice(5), value: d[curMetric[0]], date: d.date } }),
            value: function (d) { return d.value },
            label: function (d) { return d.label },
            height: 130,
            unit: curMetric[2],
            empty: '这个时间范围内没有会话记录。',
          }),
        ))

        // 两张环形图：工具类别构成 + 模型使用构成
        body.push(h('div', { key: 'gDonuts', style: { display: 'flex', gap: '12px', flexWrap: 'wrap', marginTop: '12px' } },
          h('div', { style: Object.assign({}, S.card, { flex: '1 1 320px', minWidth: '300px' }) },
            h('div', { style: S.cardTitle }, '工具类别构成'),
            h(B.Donut, {
              rows: hCats.map(function (c) { return { name: c.name, value: c.calls } }),
              centerValue: fmtNum(hTotals.calls),
              centerLabel: '总调用',
              empty: '暂无工具调用记录。',
            }),
          ),
          h('div', { style: Object.assign({}, S.card, { flex: '1 1 320px', minWidth: '300px' }) },
            h('div', { style: S.cardTitle }, '模型使用构成（按轮次）'),
            h(B.Donut, {
              rows: hModels.slice(0, 6).map(function (m) { return { name: m.name, value: m.turns } }),
              centerValue: fmtNum(hTurns),
              centerLabel: '总轮次',
              empty: '暂无模型记录。',
            }),
          ),
        ))

        // 活跃度日历热力图 + 24 小时分布
        body.push(h('div', { key: 'gActivity', style: { display: 'flex', gap: '12px', flexWrap: 'wrap', marginTop: '12px' } },
          h('div', { style: Object.assign({}, S.card, { flex: '2 1 380px', minWidth: '320px' }) },
            h('div', { style: S.cardTitle }, '活跃度（每格一天，颜色越深越忙）'),
            h(B.Heatmap, { days: hDays, value: function (d) { return d.turns }, unit: ' 轮', empty: '暂无活跃记录。' }),
          ),
          h('div', { style: Object.assign({}, S.card, { flex: '1 1 260px', minWidth: '240px' }) },
            h('div', { style: S.cardTitle }, '24 小时分布（轮次）'),
            h(B.HourBars, { hours: hHours, height: 78 }),
          ),
        ))

        // 工具 / 模型排行
        body.push(h('div', { key: 'gRanks', style: { display: 'flex', gap: '12px', flexWrap: 'wrap', marginTop: '12px' } },
          h('div', { style: Object.assign({}, S.card, { flex: '1 1 320px', minWidth: '300px' }) },
            h('div', { style: S.cardTitle }, '最常用的工具'),
            h(B.MiniBars, {
              rows: hTools.slice(0, 8), value: function (r) { return r.calls }, name: function (r) { return r.name },
              empty: '暂无工具调用记录。',
            }),
          ),
          h('div', { style: Object.assign({}, S.card, { flex: '1 1 320px', minWidth: '300px' }) },
            h('div', { style: S.cardTitle }, '会话排行（按思考量）'),
            h(B.MiniBars, {
              rows: hSessions.slice(0, 8), value: function (r) { return r.reasoning }, name: function (r) { return r.id.slice(0, 18) },
              colors: ['var(--dsw-alias-state-warn-primary)'], empty: '暂无会话记录。',
            }),
          ),
        ))

        body.push(h('div', { key: 'gNote', style: Object.assign({}, S.muted, { marginTop: '10px', lineHeight: 1.6 }) },
          '数据来源：直接解析 DSH 落盘的会话日志（$DSH_HOME/sessions/**/session.v4.jsonl.zstd），'
          + '按文件的修改时间增量缓存，因此这里的数字覆盖这台机器上的全部会话，而不只是装插件之后的轮次。'
          + '「思考/输出比」= reasoning 字符 ÷ 可见文本字符。'))
      }

      // ===== 实时 =====
      if (tab === '实时') {
        var pct = function (v, max) { return max > 0 ? Math.min(100, (v / max) * 100) : 0 }
        body.push(h('div', { key: 'liveCards', style: { display: 'flex', gap: '10px', flexWrap: 'wrap', marginTop: '14px' } },
          h(B.StatCard, { title: '本轮步数', value: live ? live.step : '—', unit: live ? '/ ' + live.hard : '', hint: live ? '软上限 ' + live.soft : '' }),
          h(B.StatCard, { title: '工具调用', value: live ? live.toolCalls : '—', unit: live ? '/ ' + live.hardToolCalls : '', hint: live ? '软上限 ' + live.softToolCalls : '' }),
          h(B.StatCard, { title: '本轮思考', value: fmtNum(live ? live.reasoningChars : 0), unit: '字符', hint: live ? '可见输出 ' + fmtNum(live.textChars) + ' 字符' : '' }),
          h(B.StatCard, { title: '已提醒', value: live ? live.steered : 0, unit: '次', hint: live ? '拦截 ' + live.denied + ' 次' : '' }),
        ))

        if (live) {
          body.push(h('div', { key: 'meters', style: Object.assign({}, S.card, { marginTop: '12px', display: 'flex', flexDirection: 'column', gap: '12px' }) },
            h(B.Meter, {
              label: '步数预算', pct: pct(live.step, live.hard),
              text: live.step + ' / ' + live.hard,
              color: live.step >= live.hard ? 'var(--dsw-alias-state-error-primary)' : live.step >= live.soft ? 'var(--dsw-alias-state-warn-primary)' : 'var(--dsw-alias-state-success-primary)',
            }),
            h(B.Meter, {
              label: '工具调用预算', pct: pct(live.toolCalls, live.hardToolCalls),
              text: live.toolCalls + ' / ' + live.hardToolCalls,
              color: live.toolCalls >= live.hardToolCalls ? 'var(--dsw-alias-state-error-primary)' : live.toolCalls >= live.softToolCalls ? 'var(--dsw-alias-state-warn-primary)' : 'var(--dsw-alias-state-success-primary)',
            }),
            h('div', { style: { display: 'flex', gap: '16px', flexWrap: 'wrap', fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' } },
              h('span', null, '任务类型：' + (live.complex ? '复杂（预算 ×' + (config.complexMultiplier || 2.5) + '）' : live.short ? '短问答（已收紧）' : '普通')),
              h('span', null, '本轮已进行 ' + fmtDuration(live.durationMs)),
              h('span', null, '历史基线：' + (live.complex ? baseline.complex : live.short ? baseline.short : baseline.normal) + ' 步'),
            ),
          ))

          body.push(h('div', { key: 'spark', style: Object.assign({}, S.card, { marginTop: '12px' }) },
            h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: '8px' } },
              h('div', { style: S.cardTitle }, '单步思考长度'),
              h('div', { style: S.muted }, '虚线 = 单步预算 ' + fmtNum(config.reasoningCharBudget || 9000) + ' 字符'),
            ),
            h(B.Sparkline, { data: live.stepSeries || [], budget: config.reasoningCharBudget || 9000 }),
          ))

          body.push(h('div', { key: 'liveTools', style: Object.assign({}, S.card, { marginTop: '12px' }) },
            h('div', { style: S.cardTitle }, '本轮工具调用分布'),
            h(B.BarRows, {
              rows: live.tools || [], value: function (r) { return r.calls }, name: function (r) { return r.name },
              empty: '本轮还没有工具调用。',
            }),
          ))
        } else {
          body.push(h('div', { key: 'nolive', style: Object.assign({}, S.card, { marginTop: '12px' }) },
            h('div', { style: S.muted }, '当前没有进行中的轮次。开始一个新对话轮次后，这里会实时显示步数、工具调用与思考长度曲线。')))
        }

        if (ov && ov.live && ov.live.length > 1) {
          body.push(h('div', { key: 'others', style: Object.assign({}, S.card, { marginTop: '12px' }) },
            h('div', { style: S.cardTitle }, '其它进行中的轮次（点击切换）'),
            h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } }, ov.live.map(function (r) {
              var on = r.id === activeId
              return h('button', {
                key: r.id, type: 'button',
                onClick: function () { setActiveId(r.id) },
                style: {
                  display: 'flex', justifyContent: 'space-between', gap: '10px', alignItems: 'center',
                  padding: '6px 8px', borderRadius: '6px', cursor: 'pointer', textAlign: 'left',
                  border: '1px solid ' + (on ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-border-l1)'),
                  background: on ? 'var(--dsw-alias-bg-layer-2)' : 'transparent',
                },
              },
                h('span', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, r.id),
                h('span', { style: { color: 'var(--dsw-alias-label-secondary)', fontVariantNumeric: 'tabular-nums', flex: '0 0 auto', fontSize: '12px' } },
                  r.step + ' 步 · ' + r.toolCalls + ' 调用 · ' + fmtNum(r.reasoningChars) + ' 字符'),
              )
            })),
          ))
        }
      }

      // ===== 历史 =====
      if (tab === '历史') {
        body.push(h('div', { key: 'lifeCards', style: { display: 'flex', gap: '10px', flexWrap: 'wrap', marginTop: '14px' } },
          h(B.StatCard, { title: '累计轮次', value: fmtNum(lifetime.turns), unit: '轮', hint: '自 ' + fmtTime(ov && ov.since) }),
          h(B.StatCard, { title: '累计步数', value: fmtNum(lifetime.steps), unit: '步', hint: '平均 ' + (lifetime.turns ? (lifetime.steps / lifetime.turns).toFixed(1) : '0') + ' 步/轮' }),
          h(B.StatCard, { title: '累计工具调用', value: fmtNum(lifetime.toolCalls), unit: '次', hint: '拦截 ' + fmtNum(lifetime.denied) + ' 次' }),
          h(B.StatCard, { title: '累计思考', value: fmtNum(lifetime.reasoningChars), unit: '字符', hint: '可见输出 ' + fmtNum(lifetime.textChars) + ' 字符' }),
          h(B.StatCard, { title: '估算节省', value: fmtNum(lifetime.avoided), unit: '步', hint: '估算值：相对历史基线推算，非对照实验，仅供参考' }),
        ))

        body.push(h('div', { key: 'savedNote', style: Object.assign({}, S.muted, { marginTop: '8px', lineHeight: 1.5 }) },
          '说明：「估算节省」= 未触发刹车时按历史基线（普通 25 步 / 短问答 8 步 / 复杂 60 步）应走的步数 − 实际步数。'
          + '基线来自你过往会话日志的统计中位数，不是 A/B 对照实验，只能当量级参考，不能当成因果结论。'))

        var recent = (ov && ov.recentTurns) || []
        var tableHead = h('tr', null,
          ['时间', '步数', '调用', '思考', '提醒', '拦截', '节省', '类型'].map(function (t) {
            return h('th', { key: t, style: S.th }, t)
          }),
        )
        body.push(h('div', { key: 'recent', style: Object.assign({}, S.card, { marginTop: '12px', overflowX: 'auto' }) },
          h('div', { style: S.cardTitle }, '最近完成的轮次'),
          recent.length === 0
            ? h('div', { style: Object.assign({}, S.muted, { padding: '12px 0' }) }, '还没有完成的轮次。每轮结束后这里会新增一行。')
            : h('table', { style: { borderCollapse: 'collapse', width: '100%' } },
              h('thead', null, tableHead),
              h('tbody', null, recent.map(function (r, i) {
                return h('tr', { key: String(r.session) + '-' + r.turn + '-' + i },
                  h('td', { style: S.td }, fmtTime(r.at)),
                  h('td', { style: S.td }, r.steps),
                  h('td', { style: S.td }, r.toolCalls),
                  h('td', { style: S.td }, fmtNum(r.reasoningChars)),
                  h('td', { style: S.td }, r.steered),
                  h('td', { style: Object.assign({}, S.td, { color: r.denied > 0 ? 'var(--dsw-alias-state-warn-primary)' : undefined }) }, r.denied),
                  h('td', { style: Object.assign({}, S.td, { color: r.avoided > 0 ? 'var(--dsw-alias-state-success-primary)' : undefined }) }, r.avoided > 0 ? '+' + r.avoided : '0'),
                  h('td', { style: S.td }, r.complex ? '复杂' : r.short ? '短问答' : '普通'),
                )
              })),
            ),
        ))

        var sessions = (ov && ov.sessions) || []
        body.push(h('div', { key: 'sessions', style: Object.assign({}, S.card, { marginTop: '12px' }) },
          h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' } },
            h('div', { style: S.cardTitle }, '按会话聚合'),
            h('button', { type: 'button', onClick: resetAll, style: S.btn, title: '清空累计统计（不影响当前正在进行的轮次）' }, '清零统计'),
          ),
          sessions.length === 0
            ? h('div', { style: Object.assign({}, S.muted, { padding: '12px 0' }) }, '还没有会话数据。')
            : h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } }, sessions.map(function (s) {
              var on = picked === s.id
              return h('button', {
                key: s.id, type: 'button',
                onClick: function () { setPicked(on ? '' : s.id) },
                style: {
                  display: 'flex', justifyContent: 'space-between', gap: '10px', alignItems: 'center',
                  padding: '7px 9px', borderRadius: '7px', cursor: 'pointer', textAlign: 'left',
                  border: '1px solid ' + (on ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-border-l1)'),
                  background: on ? 'var(--dsw-alias-bg-layer-2)' : 'transparent',
                },
              },
                h('span', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, s.id),
                h('span', { style: { fontSize: '12px', color: 'var(--dsw-alias-label-secondary)', fontVariantNumeric: 'tabular-nums', flex: '0 0 auto' } },
                  s.turns + ' 轮 · ' + fmtNum(s.steps) + ' 步 · ' + fmtNum(s.toolCalls) + ' 调用'),
              )
            })),
        ))

        if (detail) {
          body.push(h('div', { key: 'detail', style: Object.assign({}, S.card, { marginTop: '12px' }) },
            h('div', { style: S.cardTitle }, '会话明细：' + detail.id),
            h('div', { style: { display: 'flex', gap: '16px', flexWrap: 'wrap', fontSize: '12px', color: 'var(--dsw-alias-label-secondary)', marginBottom: '10px' } },
              h('span', null, detail.summary.turns + ' 轮'),
              h('span', null, '总步数 ' + fmtNum(detail.summary.steps)),
              h('span', null, '工具调用 ' + fmtNum(detail.summary.toolCalls)),
              h('span', null, '思考 ' + fmtNum(detail.summary.reasoningChars) + ' 字符'),
              h('span', null, '拦截 ' + fmtNum(detail.summary.denied) + ' 次'),
              h('span', null, '估算节省 ' + fmtNum(detail.summary.avoided) + ' 步'),
            ),
            h(B.Sparkline, { data: (detail.stepSeries || []).slice(-240), budget: config.reasoningCharBudget || 9000, height: 110 }),
          ))
        }
      }

      // ===== 工具 =====
      if (tab === '工具') {
        var tools = (ov && ov.tools) || []
        // 累计值用 lifetime（权威总数），而不是当前这张 top-60 工具表的求和——
        // 工具种类超过上限时两者会不一致。
        var totalCalls = (lifetime.toolCalls === undefined || lifetime.toolCalls === null) ? tools.reduce(function (a, r) { return a + r.calls }, 0) : lifetime.toolCalls
        var totalDenied = (lifetime.denied === undefined || lifetime.denied === null) ? tools.reduce(function (a, r) { return a + r.denied }, 0) : lifetime.denied
        body.push(h('div', { key: 'toolCards', style: { display: 'flex', gap: '10px', flexWrap: 'wrap', marginTop: '14px' } },
          h(B.StatCard, { title: '累计调用', value: fmtNum(totalCalls), unit: '次', hint: tools.length + ' 种工具' }),
          h(B.StatCard, { title: '累计拦截', value: fmtNum(totalDenied), unit: '次', hint: totalCalls ? ((totalDenied / totalCalls) * 100).toFixed(1) + '% 的调用被拦' : '' }),
          h(B.StatCard, { title: '最常调用', value: tools.length ? tools[0].name : '—', hint: tools.length ? fmtNum(tools[0].calls) + ' 次' : '' }),
        ))
        body.push(h('div', { key: 'toolBars', style: Object.assign({}, S.card, { marginTop: '12px' }) },
          h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: '8px' } },
            h('div', { style: S.cardTitle }, '各工具调用次数（红色 = 被拦截）'),
            h('div', { style: S.muted }, '蓝 / 红'),
          ),
          h(B.BarRows, {
            rows: tools, value: function (r) { return r.calls }, second: function (r) { return r.denied },
            name: function (r) { return r.name }, empty: '还没有工具调用记录。',
          }),
        ))
        body.push(h('div', { key: 'toolTable', style: Object.assign({}, S.card, { marginTop: '12px', overflowX: 'auto' }) },
          h('div', { style: S.cardTitle }, '明细'),
          tools.length === 0 ? h('div', { style: Object.assign({}, S.muted, { padding: '12px 0' }) }, '暂无数据。')
            : h('table', { style: { borderCollapse: 'collapse', width: '100%' } },
              h('thead', null, h('tr', null,
                ['工具', '调用', '被拦', '拦截率'].map(function (t) { return h('th', { key: t, style: S.th }, t) }))),
              h('tbody', null, tools.map(function (r) {
                return h('tr', { key: r.name },
                  h('td', { style: S.td }, r.name),
                  h('td', { style: S.td }, fmtNum(r.calls)),
                  h('td', { style: S.td }, fmtNum(r.denied)),
                  h('td', { style: S.td }, r.calls ? ((r.denied / r.calls) * 100).toFixed(0) + '%' : '0%'),
                )
              })),
            ),
        ))
      }

      // ===== 设置 =====
      if (tab === '设置') {
        body.push(h('div', { key: 'setHead', style: Object.assign({}, S.card, { marginTop: '14px' }) },
          h('div', { style: S.label }, '模式'),
          h('div', { style: Object.assign({}, S.muted, { marginTop: '2px', marginBottom: '8px' }) }, MODE_HINT[mode]),
          h('div', { style: { display: 'flex', gap: '6px' } }, MODES.map(function (m) {
            return h('button', { key: m, type: 'button', onClick: function () { setMode(m, true) }, style: m === mode ? S.btnOn : S.btn }, MODE_LABEL[m])
          })),
        ))
        body.push(h('div', { key: 'fields', style: Object.assign({}, S.card, { marginTop: '12px' }) },
          h('div', { style: S.cardTitle }, '阈值'),
          FIELDS.map(function (entry) {
            var key = entry[0], title = entry[1], desc = entry[2]
            return h('div', { key: key, style: S.row },
              h('div', null, h('div', { style: S.label }, title), h('div', { style: Object.assign({}, S.muted, { marginTop: '2px' }) }, desc)),
              h('input', {
                type: 'number', style: S.input,
                defaultValue: config[key] === undefined ? '' : String(config[key]),
                onBlur: function (e) {
                  var v = e.target.value
                  if (v !== '' && Number(v) !== config[key]) setNumber(key, v)
                },
              }),
            )
          }),
        ))
        body.push(h('div', { key: 'setFoot', style: Object.assign({}, S.card, { marginTop: '12px' }) },
          h('div', { style: S.cardTitle }, '运行信息'),
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: '5px', fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' } },
            h('span', null, '本次运行：已提醒 ' + ((ov && ov.stats && ov.stats.steered) || 0) + ' 次，已拦截 ' + ((ov && ov.stats && ov.stats.denied) || 0) + ' 次'),
            h('span', null, '累计数据：' + (ov && ov.persisted ? '已落盘，重启后保留' : '尚未落盘')),
            h('span', null, '命令：/think on | off | remind | status'),
            h('span', null, '自然语言：说「别压了」临时放开，说「恢复压制」重新压上'),
          ),
        ))
      }

      if (notice) {
        body.push(h('div', { key: 'notice', style: { marginTop: '10px', fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' } }, notice))
      }

      // 面板根节点加一层毛玻璃底衬：有的 profile 给主面板套了半透明壁纸（如懒人板的
      // dafeiyu-wallpaper），卡片自身的 bg-layer-1 只有 ~0.35 透明度，压在亮色壁纸上会看不清字。
      // 用 backdrop blur 而不是写死颜色，既能保证可读性，又能跟随任何主题。
      return h('div', { style: {
        padding: '20px 22px', display: 'flex', flexDirection: 'column', height: '100%', overflowY: 'auto', boxSizing: 'border-box',
        background: 'var(--dsw-alias-bg-base)',
        backdropFilter: 'blur(18px) saturate(1.05)',
        WebkitBackdropFilter: 'blur(18px) saturate(1.05)',
      } },
        header, tabBar,
        h('div', { style: { display: 'flex', flexDirection: 'column', paddingBottom: '24px' } }, body),
      )
    }
  }

  // ---- 设置页（复用面板的「设置」内容，作为独立 settings.section）----
  function makeSettings(React, S) {
    var h = React.createElement
    var FIELDS = [
      ['softSteps', '软上限步数', '单轮达到这个步数开始注入收口提示。'],
      ['hardSteps', '硬上限步数', '达到后拦截只读探索类工具，逼模型收口。'],
      ['softToolCalls', '软上限工具调用', '单轮工具调用数软上限。'],
      ['hardToolCalls', '硬上限工具调用', '单轮工具调用数硬上限。'],
      ['repeatLimit', '重复调用容忍', '同名同参数调用出现这么多次后，再出现就拦截。'],
      ['reasoningCharBudget', '单步思考字符预算', '单步 reasoning 超过这个长度会追加「别复述」提示。'],
      ['complexMultiplier', '复杂任务放宽倍数', '命中代码/调试特征时，所有上限乘以这个倍数。'],
      ['shortSoftSteps', '短问答软上限', '短问题自动收紧到这个步数。'],
      ['shortHardSteps', '短问答硬上限', '短问题自动收紧到这个步数。'],
    ]

    return function ThinkBrakeSettings() {
      var st = React.useState(null)
      var snap = st[0]
      var setSnap = st[1]
      var noticeState = React.useState('')
      var notice = noticeState[0]
      var setNotice = noticeState[1]

      React.useEffect(function () {
        var alive = true
        getJson('/think-brake/state').then(function (data) { if (alive && data) setSnap(data) })
        return function () { alive = false }
      }, [])

      var cfg = (snap && snap.config) || {}
      var mode = (snap && snap.mode) || 'auto'

      function setMode(next) {
        postJson('/think-brake/mode', { mode: next, persist: true }).then(function (data) {
          if (data && data.state) setSnap(data.state)
          setNotice(data && data.persisted ? '已保存到插件配置。' : '已生效，但当前 profile 无法写回配置（仅本次运行）。')
        })
      }

      function setNumber(key, value) {
        var patch = {}
        patch[key] = Number(value)
        postJson('/think-brake/config', { patch: patch }).then(function (data) {
          if (data && data.state) setSnap(data.state)
          setNotice(data && data.persisted ? '已保存。' : '已生效（仅本次运行）。')
        })
      }

      var children = []
      children.push(h('div', { key: 'head', style: { marginBottom: '4px' } },
        h('div', { style: { fontSize: '15px', fontWeight: 600, color: 'var(--dsw-alias-label-primary)' } }, '思考刹车'),
        h('div', { style: S.muted }, '压制单轮内的探索爆炸：给每一轮装一个步数/调用预算，超限就提醒收口，再超就拦住只读工具。完整统计面板在侧边栏的「思考刹车」图标里。'),
      ))

      children.push(h('div', { key: 'mode', style: S.row },
        h('div', null, h('div', { style: S.label }, '模式'), h('div', { style: Object.assign({}, S.muted, { marginTop: '2px' }) }, '自动 = 提醒并拦截；仅提醒 = 只提示；关闭 = 完全不管。')),
        h('div', { style: { display: 'flex', gap: '6px' } }, MODES.map(function (m) {
          return h('button', { key: m, type: 'button', onClick: function () { setMode(m) }, style: m === mode ? S.btnOn : S.btn },
            m === 'auto' ? '自动' : m === 'remind' ? '仅提醒' : '关闭')
        })),
      ))

      FIELDS.forEach(function (entry) {
        var key = entry[0], title = entry[1], desc = entry[2]
        children.push(h('div', { key: key, style: S.row },
          h('div', null, h('div', { style: S.label }, title), h('div', { style: Object.assign({}, S.muted, { marginTop: '2px' }) }, desc)),
          h('input', {
            type: 'number', style: S.input,
            defaultValue: cfg[key] === undefined ? '' : String(cfg[key]),
            onBlur: function (e) { if (e.target.value !== '' && Number(e.target.value) !== cfg[key]) setNumber(key, e.target.value) },
          }),
        ))
      })

      if (notice) children.push(h('div', { key: 'notice', style: { marginTop: '8px', fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' } }, notice))
      children.push(h('div', { key: 'stat', style: { marginTop: '8px', fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' } },
        '本次运行：已提醒 ' + ((snap && snap.stats && snap.stats.steered) || 0) + ' 次，已拦截 ' + ((snap && snap.stats && snap.stats.denied) || 0) + ' 次。'))

      return h('div', { style: { display: 'flex', flexDirection: 'column' } }, children)
    }
  }

  // 每轮结束时贴在对话流里的一张小卡片：本轮用了多少步/多少调用/想了多少字，
  // 以及是否触发过刹车、估算少走了几步。数据来自 /think-brake/turn（按结束 seq 定位）。
  function makeTurnReport(React, S) {
    var h = React.createElement
    // 自带样式，不依赖面板的样式表：这张卡片挂在对话流里，必须能独立渲染。
    var W = {
      report: {
        margin: '6px 0 2px',
        padding: '8px 10px',
        border: '1px solid var(--dsw-alias-border-l1)',
        borderRadius: '8px',
        background: 'var(--dsw-alias-bg-layer-1)',
      },
      head: { display: 'flex', alignItems: 'baseline', gap: '8px', flexWrap: 'wrap' },
      title: { fontSize: '12px', fontWeight: 600, color: 'var(--dsw-alias-label-primary)' },
      meta: { fontSize: '11px', color: 'var(--dsw-alias-label-secondary)' },
      chips: { display: 'flex', gap: '6px', flexWrap: 'wrap', marginTop: '6px' },
      chip: {
        fontSize: '11px', lineHeight: '18px', padding: '0 6px', borderRadius: '4px',
        color: 'var(--dsw-alias-label-secondary)', background: 'var(--dsw-alias-bg-layer-2)',
        fontVariantNumeric: 'tabular-nums',
      },
      chipWarn: {
        fontSize: '11px', lineHeight: '18px', padding: '0 6px', borderRadius: '4px',
        color: 'var(--dsw-alias-state-warn-primary)', background: 'var(--dsw-alias-bg-layer-2)',
        fontVariantNumeric: 'tabular-nums',
      },
      chipOk: {
        fontSize: '11px', lineHeight: '18px', padding: '0 6px', borderRadius: '4px',
        color: 'var(--dsw-alias-state-success-primary)', background: 'var(--dsw-alias-bg-layer-2)',
        fontVariantNumeric: 'tabular-nums',
      },
      note: { marginTop: '6px', fontSize: '10px', color: 'var(--dsw-alias-label-secondary)' },
    }

    function pickTurnNo(turn) {
      if (!turn) return 0
      if (typeof turn === 'number') return turn
      var cand = [turn.turn, turn.number, turn.index, turn.id]
      for (var i = 0; i < cand.length; i += 1) if (typeof cand[i] === 'number') return cand[i]
      return 0
    }

    return function TurnReport(props) {
      var sid = props && props.sessionId ? String(props.sessionId) : ''
      var seq = props && typeof props.seq === 'number' ? props.seq : -1
      var state = React.useState(null)
      var data = state[0]
      var setData = state[1]

      React.useEffect(function () {
        if (!sid || seq < 0) return undefined
        var alive = true
        getJson('/think-brake/turn?session=' + encodeURIComponent(sid) + '&seq=' + encodeURIComponent(String(seq)))
          .then(function (d) { if (alive) setData(d || null) })
        return function () { alive = false }
      }, [sid, seq])

      if (!data || !data.found || !data.turn) return null
      var t = data.turn
      var turnNo = pickTurnNo(props.turn) || t.turn || 0
      var braked = (t.steered || 0) > 0 || (t.denied || 0) > 0
      var chips = []
      chips.push(h('span', { key: 'steps', style: W.chip }, '步数 ' + fmtNum(t.steps || 0)))
      chips.push(h('span', { key: 'calls', style: W.chip }, '工具 ' + fmtNum(t.toolCalls || 0)))
      chips.push(h('span', { key: 'think', style: W.chip }, '思考 ' + fmtNum(t.reasoningChars || 0) + ' 字符'))
      if (t.denied) chips.push(h('span', { key: 'deny', style: W.chipWarn }, '拦截 ' + fmtNum(t.denied)))
      else if (t.steered) chips.push(h('span', { key: 'steer', style: W.chipWarn }, '提醒 ' + fmtNum(t.steered)))
      if (t.avoided > 0) chips.push(h('span', { key: 'avoid', style: W.chipOk }, '估算少走 ' + fmtNum(t.avoided) + ' 步'))

      return h('div', { style: W.report },
        h('div', { style: W.head },
          h('span', { style: W.title }, '本轮战报'),
          h('span', { style: W.meta },
            (turnNo ? '第 ' + turnNo + ' 轮 · ' : '') +
            (t.complex ? '复杂任务' : t.short ? '短问答' : '普通任务') +
            (t.durationMs ? ' · ' + fmtDuration(t.durationMs) : '') +
            (braked ? ' · 触发过刹车' : '')),
        ),
        h('div', { style: W.chips }, chips),
        t.avoided > 0
          ? h('div', { style: W.note }, '「估算少走」是按历史基线推算的量级参考，不是对照实验结论。')
          : null,
      )
    }
  }

  function factory(require) {
    var React = null
    try { React = require('react') } catch (e) { React = null }

    function apply(ctx) {
      if (!React || !ctx.slots) return
      var S = makeStyles()
      var B = makeBits(React, S)
      var Badge = makeBadge(React, S)
      var Icon = makePanelIcon(React)
      var Panel = makePanel(React, S, B)
      var Settings = makeSettings(React, S)
      var TurnReport = makeTurnReport(React, S)

      // 侧边栏图标：点开进入整页面板
      ctx.slots.inject('sidebar.panellist', function () {
        return ctx.slots.register({ name: 'sidebar.panellist', id: 'think-brake', order: 40, label: '思考刹车' }, Icon)
      })

      // 整页面板：由侧边栏按 id 派发
      ctx.slots.inject('main', function () {
        return ctx.slots.register({ name: 'main', key: 'think-brake' }, Panel)
      })

      // composer 左侧三态徽章
      ctx.slots.inject('conversation.input.left', function () {
        return ctx.slots.register({ name: 'conversation.input.left', id: 'think-brake', order: 12, label: '思考刹车' }, Badge)
      })

      // 每轮结束时的对话内战报
      ctx.slots.inject('conversation.chat.turnTail', function () {
        return ctx.slots.register({ name: 'conversation.chat.turnTail', id: 'think-brake', order: 30, label: '思考刹车' }, TurnReport)
      })

      // 设置页
      ctx.slots.inject('settings.section', function () {
        return ctx.slots.register({ name: 'settings.section', id: 'think-brake', order: 50, label: '思考刹车' }, Settings)
      })
    }

    return { apply: apply, inject: ['slots'], name: 'think-brake' }
  }

  window.__ModuleLoader__.load({ id: '@liuyong0426/dsh-think-brake', factory: factory })
})()
