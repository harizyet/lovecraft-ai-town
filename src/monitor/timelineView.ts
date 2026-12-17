import type { StoryMoment } from '@/types'
import { esc, when } from './charts'
import type { Point, Thread, ThreadKind, Timeline } from './timeline'

export interface TimelineSelection { point: string | null; show: 'all' | 'ongoing' | 'done'; thread: string | null; limit: number }

export const KINDS: Record<ThreadKind, [label: string, color: string]> = {
  cult: ['Cult', '#e66767'], voice: ['The voice', '#9085e9'], relic: ['Relic', '#c98500'], rumour: ['Rumour', '#3987e5'],
  court: ['Court and votes', '#199e70'], world: ['World event', '#d95926'], romance: ['Romance', '#d55181'], village: ['Village', '#8a8a8a'],
}

// a thread with no word for a day of game time is taken to have run its course
const QUIET = 1440
const ROW = 26
const LANE = 14

type State = 'ongoing' | 'ended' | 'quiet'

interface Row { point: Point; extra?: StoryMoment }

// a chronicle or article whose event the timeline does not keep still gets its own point, on the village line
function rows(timeline: Timeline, moments: StoryMoment[]): Row[] {
  const known = new Set(timeline.points.map((p) => p.id))
  const loose = new Map<string, Row>()
  for (const m of moments) {
    if (known.has(m.sourceEventId) || loose.has(m.sourceEventId)) continue
    // stories count minutes from 0 on day 1; the timeline counts a day later
    loose.set(m.sourceEventId, { extra: m, point: { id: m.sourceEventId, t: m.createdAtMinute + 1440, thread: 'village', text: m.headline || m.title, type: m.kind } })
  }
  return [...timeline.points.map((point) => ({ point })), ...loose.values()].sort((a, b) => b.point.t - a.point.t)
}

export function timelineView(timeline: Timeline, moments: StoryMoment[], now: number, sel: TimelineSelection): string {
  const all = rows(timeline, moments)
  if (!all.length) return '<section class="wide"><h4>Timeline</h4><p class="note">Nothing of note has happened since the timeline began recording.</p></section>'
  const thread = (key: string): Thread => timeline.threads.get(key) ?? { key, kind: 'village', label: 'The village' }
  const last = new Map<string, number>()
  for (const { point } of all) last.set(point.thread, Math.max(point.t, last.get(point.thread) ?? 0))
  const state = (key: string): State => thread(key).ended !== undefined ? 'ended' : key === 'village' || now - last.get(key)! < QUIET ? 'ongoing' : 'quiet'
  const stories = new Map<string, StoryMoment[]>()
  for (const m of moments) stories.set(m.sourceEventId, [...(stories.get(m.sourceEventId) ?? []), m])

  const wanted = all.filter(({ point }) => (sel.thread ? point.thread === sel.thread : sel.show === 'all' || (sel.show === 'ongoing') === (state(point.thread) === 'ongoing')))
  const shown = wanted.slice(0, sel.limit)

  // lanes: newest first, a branch holds one from its newest point to its oldest, then frees it
  const first = new Map<string, number>()
  const final = new Map<string, number>()
  shown.forEach(({ point }, i) => { if (!first.has(point.thread)) first.set(point.thread, i); final.set(point.thread, i) })
  const laneOf = new Map<string, number>()
  const busy: number[] = [] // for each lane, the last row its branch occupies
  const top = (key: string): number => (state(key) === 'ongoing' ? 0 : first.get(key)!)
  for (const key of [...first.keys()].sort((a, b) => (a === 'village' ? -1 : b === 'village' ? 1 : top(a) - top(b) || first.get(a)! - first.get(b)!))) {
    let lane = busy.findIndex((until) => until < top(key))
    if (lane < 0) lane = busy.length
    busy[lane] = final.get(key)!
    laneOf.set(key, lane)
  }
  const x = (lane: number): number => 10 + lane * LANE
  const y = (row: number): number => row * ROW + ROW / 2
  const width = Math.max(1, busy.length) * LANE + 8
  const rowOf = new Map(shown.map(({ point }, i) => [point.id, i]))

  let svg = ''
  for (const [key, lane] of laneOf) {
    const color = KINDS[thread(key).kind][1]
    const from = state(key) === 'ongoing' ? 0 : y(first.get(key)!)
    svg += `<line x1="${x(lane)}" y1="${from}" x2="${x(lane)}" y2="${y(final.get(key)!)}" stroke="${color}" stroke-width="2"${state(key) === 'quiet' ? ' stroke-dasharray="3 3"' : ''}/>`
    if (state(key) === 'ended') svg += `<line x1="${x(lane) - 5}" y1="${y(first.get(key)!) - 7}" x2="${x(lane) + 5}" y2="${y(first.get(key)!) - 7}" stroke="${color}" stroke-width="2"/>`
  }
  // where one branch grew out of another: from the cause to the first step of the new one
  for (const [key] of laneOf) {
    const i = final.get(key)!
    const origin = shown[i].point.from ?? shown[i].point.cause
    const j = origin === undefined ? undefined : rowOf.get(origin)
    if (j === undefined || shown[j].point.thread === key) continue
    const [x1, y1, x2, y2] = [x(laneOf.get(shown[j].point.thread)!), y(j), x(laneOf.get(key)!), y(i)]
    svg += `<path d="M${x1} ${y1} C${x1} ${(y1 + y2) / 2} ${x2} ${y1} ${x2} ${y2}" fill="none" stroke="${KINDS[thread(key).kind][1]}" stroke-width="1.5" opacity=".7"/>`
  }
  shown.forEach(({ point }, i) => {
    const color = KINDS[thread(point.thread).kind][1]
    const on = sel.point === point.id
    svg += `<circle data-point="${esc(point.id)}" cx="${x(laneOf.get(point.thread)!)}" cy="${y(i)}" r="${on ? 6.5 : 4.5}" fill="${color}" stroke="${on ? 'var(--ink)' : 'var(--surface)'}" stroke-width="2" style="cursor:pointer"/>`
  })

  const list = shown.map(({ point }) => {
    const t = thread(point.thread)
    const n = stories.get(point.id)?.length ?? 0
    return `<div data-point="${esc(point.id)}" class="commit${sel.point === point.id ? ' on' : ''}" title="${esc(point.text)}"><time>${when(point.t)}</time><span style="color:var(--ink2)"><i style="background:${KINDS[t.kind][1]}"></i>${esc(t.label)}</span><span>${n ? `📜${n > 1 ? n : ''} ` : ''}${esc(point.text)}</span></div>`
  }).join('')

  const chosen = all.find((r) => r.point.id === sel.point)
  const card = (m: StoryMoment, full: boolean): string => {
    const paper = (m.format ?? 'chronicle') !== 'chronicle'
    const head = `<b>${esc(m.status === 'sealed' ? 'Something kept secret' : m.headline || m.title)}</b><p class="note">${paper ? 'Gazette' : 'Chronicle'} · ${esc(m.kind.replace(/_/g, ' '))}${m.status === 'ready' ? '' : m.status === 'pending' ? ' · still being written' : ' · could not be written'}</p>`
    const text = full && m.status === 'ready' ? m.narrative.split(/\n{2,}/).map((p) => `<p>${esc(p)}</p>`).join('') : ''
    const open = m.status === 'ready' ? `<button data-open-story="${esc(m.id)}" data-paper="${paper}">Open in the ${paper ? 'Gazette' : 'Chronicle'}</button>` : ''
    return `<div style="margin-bottom:12px;padding-bottom:10px;border-bottom:1px solid var(--grid)">${head}${text}${open}</div>`
  }
  let detail = '<p class="note">Choose a point to see what happened and what was written about it.</p>'
  if (chosen) {
    const p = chosen.point
    const t = thread(p.thread)
    const own = stories.get(p.id) ?? []
    const others = all.filter((r) => r.point.thread === p.thread && r.point.id !== p.id && p.thread !== 'village').flatMap((r) => stories.get(r.point.id) ?? [])
    const link = p.cause ?? p.from
    const why = link ? all.find((r) => r.point.id === link)?.point : undefined
    const s = state(p.thread)
    detail = `<p class="note">${when(p.t)} · ${KINDS[t.kind][0]} · ${esc(t.label)} · ${s === 'quiet' ? 'gone quiet' : s}</p>
      <p style="font-size:14px">${esc(p.text)}</p>
      ${why ? `<p class="note">${p.cause ? 'Led to by' : 'Grew out of'}: <a data-point="${esc(why.id)}">${esc(why.text)}</a></p>` : ''}
      ${p.thread !== 'village' ? `<button data-thread="${esc(p.thread)}">${sel.thread === p.thread ? 'Show all storylines' : 'Follow this storyline only'}</button>` : ''}
      <h4 style="margin-top:14px">Written about this</h4>${own.length ? own.map((m) => card(m, true)).join('') : '<p class="note">No chronicle or article was written for this moment.</p>'}
      ${others.length ? `<h4>Elsewhere in this storyline</h4>${others.map((m) => card(m, false)).join('')}` : ''}`
  }

  const open = [...last.keys()].filter((k) => k !== 'village' && state(k) === 'ongoing').length
  const button = (id: TimelineSelection['show'], label: string): string => `<button data-timeline-show="${id}" aria-pressed="${!sel.thread && sel.show === id}">${label}</button>`
  return `<section class="wide"><div class="row">${button('all', 'Everything')}${button('ongoing', `Ongoing (${open})`)}${button('done', 'Finished or quiet')}${sel.thread ? `<button data-thread="${esc(sel.thread)}" aria-pressed="true">Only: ${esc(thread(sel.thread).label)} ✕</button>` : ''}</div>
      <div class="legend">${Object.values(KINDS).map(([label, color]) => `<span><i style="background:${color}"></i>${label}</span>`).join('')}<span>solid to the top: ongoing · capped: finished · dashed: gone quiet · 📜 has writing</span></div></section>
    <section><h4>Timeline, newest first</h4><div class="scroll graph"><svg width="${width}" height="${shown.length * ROW}" style="flex:none">${svg}</svg><div style="flex:1;min-width:0">${list || '<p class="note">Nothing here.</p>'}</div></div>
      ${wanted.length > shown.length ? `<button data-more style="margin-top:8px">Show older (${wanted.length - shown.length} more)</button>` : ''}</section>
    <section><h4>What happened</h4><div class="scroll" style="max-height:66vh">${detail}</div></section>`
}
