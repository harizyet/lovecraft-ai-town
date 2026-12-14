// The few chart forms the village monitor needs, as SVG strings. Colours are CSS custom properties set
// on the monitor's root (see MonitorPanel).

export const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))

export const when = (minute: number): string => {
  const day = Math.floor(minute / 1440)
  const h = Math.floor((minute % 1440) / 60)
  return `day ${day}, ${String(h).padStart(2, '0')}:${String(Math.floor(minute % 60)).padStart(2, '0')}`
}

export interface Series { name: string; color: string; values: (number | null)[] }

interface LineOptions { width?: number; height?: number; max?: number; small?: boolean }

// the axis is cut in quarters, so its top is a number whose quarters are whole (these count people and pairs)
const niceMax = (v: number): number => {
  for (let step = 1; ; step *= 10) {
    const top = [4, 8, 12, 20].map((k) => k * step).find((k) => k >= v)
    if (top !== undefined) return top
  }
}

// Lines over game time, one y scale. Hovering shows a crosshair and every series' value (see the panel).
export function lineChart(times: number[], series: Series[], o: LineOptions = {}): string {
  const W = o.width ?? 520
  const H = o.height ?? 170
  const pad = o.small ? { l: 4, r: 4, t: 4, b: 4 } : { l: 34, r: 10, t: 8, b: 20 }
  const max = o.max ?? niceMax(Math.max(0, ...series.flatMap((s) => s.values.map((v) => v ?? 0))))
  const t0 = times[0] ?? 0
  const span = Math.max(1, (times[times.length - 1] ?? 1) - t0)
  const x = (i: number): number => pad.l + ((times[i] - t0) / span) * (W - pad.l - pad.r)
  const y = (v: number): number => pad.t + (1 - v / max) * (H - pad.t - pad.b)
  const grid = (o.small ? [0, max / 2, max] : [0, max / 4, max / 2, (max * 3) / 4, max]).map((v) =>
    `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(v)}" y2="${y(v)}" stroke="var(${v === 0 ? '--axis' : '--grid'})"/>` +
    (o.small ? '' : `<text x="${pad.l - 6}" y="${y(v) + 3.5}" text-anchor="end">${Math.round(v * 10) / 10}</text>`)).join('')
  const lines = series.map((s) => {
    let d = ''
    let pen = false
    s.values.forEach((v, i) => {
      if (v === null) { pen = false; return }
      d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`
      pen = true
    })
    let last = s.values.length - 1
    while (last >= 0 && s.values[last] === null) last--
    const end = last < 0 ? '' : `<circle cx="${x(last)}" cy="${y(s.values[last]!)}" r="4" fill="${s.color}" stroke="var(--surface)" stroke-width="2"/>`
    return `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>${end}`
  }).join('')
  const axis = o.small || !times.length ? '' :
    `<text x="${pad.l}" y="${H - 5}">${when(t0)}</text><text x="${W - pad.r}" y="${H - 5}" text-anchor="end">${when(times[times.length - 1])}</text>`
  const data = esc(JSON.stringify({ x: times.map((_, i) => Math.round(x(i) * 10) / 10), t: times, s: series.map((s) => [s.name, s.color, s.values]), top: pad.t, bottom: H - pad.b }))
  return `<svg class="line" viewBox="0 0 ${W} ${H}" width="100%" data-line="${data}" role="img" aria-label="${esc(series.map((s) => s.name).join(', '))} over time">${grid}${lines}${axis}<line class="cross" y1="${pad.t}" y2="${H - pad.b}" stroke="var(--ink2)" visibility="hidden"/></svg>`
}

export const legend = (items: [label: string, color: string, line?: string][]): string =>
  `<div class="legend">${items.map(([label, color, line]) => `<span><i style="${line ? `height:0;border-top:2px ${line} ${color}` : `background:${color}`}"></i>${esc(label)}</span>`).join('')}</div>`

// Ranked horizontal bars: one series, value at the tip.
export function bars(rows: { label: string; value: number; tip?: string }[], max = 100): string {
  return `<div class="bars">${rows.map((r) => `<div class="bar" data-tip="${esc(r.tip ?? `${r.label}: ${Math.round(r.value)}`)}"><span>${esc(r.label)}</span><b><i style="width:${Math.max(0, Math.min(100, (r.value / Math.max(1, max)) * 100))}%"></i></b><em>${Math.round(r.value)}</em></div>`).join('')}</div>`
}
