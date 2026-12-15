import type { AgentState } from '@/types'
import { bars, esc, legend, lineChart, when } from './charts'
import type { VillageHistory } from './history'
import { CAUSES, sanityLog, type SanityCause, type SanityChange, type Tally } from './sanityLog'
import type { Point } from './timeline'

export interface SanitySelection { agent: string | null; cause: SanityCause | null; limit: number }

// which timeline events can stand behind a change of each kind
const BEHIND: Record<SanityCause, string[]> = {
  revelation: ['forbidden_knowledge'], voice: ['obsession', 'prophet_appointed', 'god_intervention', 'rumour'],
  relic: ['sanity_check', 'relic_discovered'], nightmare: ['dream_planted', 'world_event', 'god_intervention'],
  entity: ['demon_witnessed', 'demon_created'], world: ['world_event'], hardship: ['world_event'], rite: ['obsession', 'cult_shrine_built'],
}

const num = (n: number): string => String(Math.round(n * 10) / 10)
const signed = (n: number): string => `${n > 0 ? '+' : '−'}${num(Math.abs(n))}`

// the timeline event nearest the change that concerns this villager and is of a kind that could cause it
function behind(points: Point[], c: SanityChange, name: string): Point | undefined {
  let best: Point | undefined
  let gap = 16
  for (const p of points) {
    if (!BEHIND[c.cause].includes(p.type)) continue
    const theirs = p.who ? p.who.includes(c.agentId) : p.text.includes(name)
    if (!theirs && p.type !== 'world_event') continue
    const d = Math.abs(p.t - c.t) + (theirs ? 0 : 1)
    if (d < gap) { best = p; gap = d }
  }
  return best
}

const sum = (tallies: (Tally | undefined)[]): Tally => tallies.reduce<Tally>((a, b) => ({ lost: a.lost + (b?.lost ?? 0), gained: a.gained + (b?.gained ?? 0), times: a.times + (b?.times ?? 0) }), { lost: 0, gained: 0, times: 0 })

export function sanityView(history: VillageHistory, all: AgentState[], sel: SanitySelection): string {
  const samples = history.samples
  const times = samples.map((x) => x.t)
  const of = (id: string, i: number): (number | null)[] => samples.map((x) => x.agents[id]?.[i] ?? null)
  const nameOf = new Map(all.map((a) => [a.id, a.name]))
  const living = all.filter((a) => a.alive)
  const picked = all.find((a) => a.id === sel.agent)
  const ids = picked ? [picked.id] : all.map((a) => a.id)
  const per = (cause: SanityCause): Tally => sum(ids.map((id) => sanityLog.totals[id]?.[cause]))
  const causes = (Object.keys(CAUSES) as SanityCause[]).map((c) => [c, per(c)] as const).filter(([, t]) => t.times).sort((a, b) => b[1].lost - a[1].lost)
  const whole = sum(causes.map(([, t]) => t))
  const changes = sanityLog.changes.filter((c) => ids.includes(c.agentId) && (!sel.cause || c.cause === sel.cause)).reverse()
  const checks = history.timeline.points.filter((p) => p.type === 'sanity_check' && (!picked || (p.who ? p.who.includes(picked.id) : p.text.includes(picked.name))))
  const failed = checks.filter((p) => p.text.includes('could not bear it')).length
  const worst = causes.find(([, t]) => t.lost > 0)?.[0]

  const tile = (label: string, value: string | number): string => `<div><span>${label}</span><b>${value}</b></div>`
  const head = picked
    ? `${tile('Sanity now', Math.round(picked.sanity))}${tile('Points lost', num(whole.lost))}${tile('Points regained', num(whole.gained))}${tile('Biggest cause', worst ? CAUSES[worst] : 'none recorded')}${checks.length ? tile('Relic checks failed', `${failed} of ${checks.length}`) : ''}`
    : `${tile('Average sanity', Math.round(living.reduce((n, a) => n + a.sanity, 0) / Math.max(1, living.length)))}${tile('Below 30', living.filter((a) => a.sanity < 30).length)}${tile('Insane or afflicted', living.filter((a) => a.permanentInsanity || a.madness).length)}${tile('Points lost', num(whole.lost))}${tile('Points regained', num(whole.gained))}${checks.length ? tile('Relic checks failed', `${failed} of ${checks.length}`) : ''}`

  const byCause = causes.length
    ? `<table><tr><th>Cause</th><th>Times</th><th>Lost</th><th>Regained</th><th style="width:40%">Share of all loss</th></tr>${causes.map(([c, t]) => `<tr data-cause="${c}" class="${sel.cause === c ? 'on' : ''}" style="cursor:pointer"><td>${CAUSES[c]}</td><td>${t.times}</td><td>${num(t.lost)}</td><td>${num(t.gained)}</td><td><div class="share"><i style="width:${(t.lost / Math.max(1, whole.lost)) * 100}%"></i></div></td></tr>`).join('')}</table><p class="note">Choose a cause to list only its changes.</p>`
    : '<p class="note">No change has been recorded yet.</p>'

  const rows = changes.slice(0, sel.limit).map((c) => {
    const name = nameOf.get(c.agentId) ?? 'Someone gone'
    const p = behind(history.timeline.points, c, name)
    return `<tr><td>${when(c.t)}${c.last - c.t >= 30 ? `<br><span class="note">over ${Math.round((c.last - c.t) / 60 * 10) / 10} h</span>` : ''}</td>${picked ? '' : `<td><a data-pick="${esc(c.agentId)}">${esc(name)}</a></td>`}<td>${CAUSES[c.cause]}</td><td>${esc(c.detail)}</td><td style="white-space:nowrap">${c.delta < 0 ? '▼' : '▲'} ${signed(c.delta)}</td><td>${num(c.to)}</td><td>${p ? `<button data-goto="${esc(p.id)}" data-tip="${esc(p.text)}">Timeline</button>` : ''}</td></tr>`
  }).join('')
  const log = `<section class="wide"><h4>${picked ? `How ${esc(picked.name)} got here` : 'Latest changes'}${sel.cause ? ` · ${CAUSES[sel.cause]} <button data-cause="${sel.cause}">Show every cause</button>` : ''}</h4>
    ${rows ? `<div class="scroll" style="max-height:52vh"><table><tr><th>When</th>${picked ? '' : '<th>Who</th>'}<th>Cause</th><th>What happened</th><th>Change</th><th>Sanity after</th><th></th></tr>${rows}</table></div>${changes.length > sel.limit ? `<button data-older style="margin-top:8px">Show older (${changes.length - sel.limit} more)</button>` : ''}` : '<p class="note">Nothing recorded.</p>'}</section>`

  // what is missing from the record, from before it was kept
  const unseen = picked ? Math.round(100 - picked.sanity - (whole.lost - whole.gained)) : 0
  const detail = !picked ? '' : `<section class="wide"><h4>${esc(picked.name)}: sanity and health <button data-pick="${esc(picked.id)}">Back to everyone</button></h4>${legend([['Sanity', 'var(--s1)'], ['Health', 'var(--s2)']])}
    ${lineChart(times, [{ name: 'Sanity', color: 'var(--s1)', values: of(picked.id, 0) }, { name: 'Health', color: 'var(--s2)', values: of(picked.id, 1) }], { max: 100, width: 1100, height: 220 })}
    <p class="note">${esc(picked.currentJob ?? 'No job')} · ${picked.alive ? 'alive' : picked.exiled ? 'exiled' : 'dead'}${picked.cult ? ` · ${esc(picked.cult.role)} of ${esc(picked.cult.name)}` : ''}${picked.devoted ? ' · wholly devoted' : ''}${picked.madness ? ` · ${esc(picked.madness.label)}` : ''}${picked.permanentInsanity ? ` · permanently insane (${esc(picked.permanentInsanity.reason)})` : ''}${unseen >= 3 ? ` · about ${unseen} points were lost before this record began` : ''}</p></section>`

  const taken = [...living].map((a) => ({ a, t: sum(Object.values(sanityLog.totals[a.id] ?? {})) })).filter((x) => x.t.lost > 0).sort((x, y) => y.t.lost - x.t.lost)
  const order = [...all].sort((a, b) => Number(b.alive) - Number(a.alive) || a.sanity - b.sanity)
  const cards = order.map((a) => {
    const own = Object.entries(sanityLog.totals[a.id] ?? {}).sort((x, y) => y[1].lost - x[1].lost)[0]
    return `<button class="card" data-pick="${esc(a.id)}" aria-pressed="${a.id === sel.agent}" style="${a.alive ? '' : 'opacity:.55;'}">
      <header><span>${esc(a.name)}</span><b>${a.alive ? `${a.sanity < 30 ? '⚠ low ' : ''}${Math.round(a.sanity)}` : a.exiled ? 'exiled' : 'dead'}</b></header>
      ${lineChart(times, [{ name: 'Sanity', color: 'var(--s1)', values: of(a.id, 0) }], { max: 100, width: 190, height: 56, small: true })}
      <span class="note">${own && own[1].lost > 0 ? `mostly ${CAUSES[own[0] as SanityCause].toLowerCase()}` : 'nothing has taken from them'}</span></button>`
  }).join('')

  return `<section class="wide" style="background:none;border:0;padding:0;"><div class="tiles">${head}</div></section>
    ${detail}
    <section class="${picked ? 'wide' : ''}"><h4>What has cost ${picked ? esc(picked.name) : 'the village'}${picked ? ' of their sanity' : ' its sanity'}</h4>${byCause}</section>
    ${picked ? '' : `<section><h4>Who has lost the most</h4>${taken.length ? bars(taken.slice(0, 10).map(({ a, t }) => ({ label: a.name, value: t.lost, tip: `${a.name}: lost ${num(t.lost)}, regained ${num(t.gained)}` })), taken[0].t.lost) : '<p class="note">No one yet.</p>'}</section>`}
    ${log}
    <section class="wide" style="background:none;border:0;padding:0;"><p class="note" style="margin-top:0;">Sanity, 0 to 100, lowest first. Choose a villager for their history.</p><div class="multiples">${cards}</div></section>`
}
