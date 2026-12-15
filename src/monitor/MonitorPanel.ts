import type { AgentState } from '@/types'
import { HOSTILE, isResident, ties, VillageHistory, WARM, type Sample } from './history'
import { bars, esc, legend, lineChart, when, type Series } from './charts'
import { rumourView, type RumourSelection } from './rumourView'
import { llmView, type LlmSelection } from './llmView'
import { leadsCult } from '@/utils/Obsession'
import { timelineView, type TimelineSelection } from './timelineView'
import type { StoryMoment } from '@/types'

// The village monitor: charts of the simulation's state and social order, opened from the debug panel.

export interface MonitorSource { agents: () => AgentState[]; history: () => VillageHistory; minute: () => number; stories: () => StoryMoment[] }

type Tab = 'overview' | 'sanity' | 'ties' | 'order' | 'rumours' | 'calls' | 'timeline'
const TABS: [Tab, string][] = [['overview', 'Overview'], ['sanity', 'Sanity'], ['ties', 'Relationships'], ['order', 'Social order'], ['rumours', 'Rumours'], ['timeline', 'Timeline'], ['calls', 'Model calls']]

const S1 = 'var(--s1)'
const S2 = 'var(--s2)'
const S3 = 'var(--s3)'
const OTHER = 'var(--other)'
const FACTIONS: [id: string | undefined, label: string, color: string][] = [['gentry', 'Gentry', S1], ['commons', 'Commons', S2], [undefined, 'No faction', OTHER]]

const CSS = `
#village-monitor{--surface:#191919;--page:#0b0b0b;--ink:#efefef;--ink2:#9c9c9c;--grid:#303030;--axis:#474747;--ring:rgba(255,255,255,.1);
  --s1:#338ced;--s2:#e76624;--s3:#00a888;--other:#6e6e6e;--warm:#338ced;--cold:#eb6263;--mid:#383838;
  position:fixed;inset:0;z-index:1250;display:none;flex-direction:column;background:var(--page);color:var(--ink);font:13px/1.4 system-ui,-apple-system,'Segoe UI',sans-serif;}
#village-monitor header{display:flex;gap:6px;align-items:center;flex-wrap:wrap;padding:10px 14px;border-bottom:1px solid var(--grid);}
#village-monitor button{font:inherit;color:var(--ink);background:transparent;border:1px solid var(--axis);border-radius:4px;padding:5px 12px;cursor:pointer;}
#village-monitor button[aria-pressed="true"]{background:var(--mid);border-color:var(--ink2);}
#village-monitor main{overflow:auto;padding:14px;display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(min(460px,100%),1fr));align-content:start;}
#village-monitor section{background:var(--surface);border:1px solid var(--ring);border-radius:6px;padding:12px 14px;min-width:0;}
#village-monitor section.wide{grid-column:1/-1;}
#village-monitor h4{margin:0 0 8px;font-size:13px;font-weight:600;}
#village-monitor svg text{fill:var(--ink2);font-size:10px;font-variant-numeric:tabular-nums;}
#village-monitor svg{display:block;}
#village-monitor .note{color:var(--ink2);font-size:12px;margin:4px 0;}
#village-monitor .tiles{display:flex;gap:12px;flex-wrap:wrap;}
#village-monitor .tiles div{background:var(--surface);border:1px solid var(--ring);border-radius:6px;padding:8px 16px;min-width:110px;}
#village-monitor .tiles span{display:block;color:var(--ink2);font-size:12px;} #village-monitor .tiles b{font-size:24px;font-weight:600;}
#village-monitor .legend{display:flex;gap:14px;flex-wrap:wrap;color:var(--ink2);font-size:12px;margin-bottom:6px;}
#village-monitor .legend i{display:inline-block;width:14px;height:8px;margin-right:5px;vertical-align:middle;border-radius:2px;}
#village-monitor .multiples{display:grid;gap:8px;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));}
#village-monitor .card{background:var(--surface);border:1px solid var(--ring);border-radius:6px;padding:8px;cursor:pointer;text-align:left;}
#village-monitor .card[aria-pressed="true"]{border-color:var(--ink);background:var(--surface);}
#village-monitor .card header{all:unset;display:flex;justify-content:space-between;gap:6px;}
#village-monitor .bars .bar{display:grid;grid-template-columns:130px 1fr 34px;gap:8px;align-items:center;padding:2px 0;}
#village-monitor .bars span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;} #village-monitor .bars em{font-style:normal;text-align:right;font-variant-numeric:tabular-nums;}
#village-monitor .long .bars .bar{grid-template-columns:minmax(130px,230px) 1fr 34px;}
#village-monitor .bars b{height:10px;} #village-monitor .bars i{display:block;height:10px;background:var(--s1);border-radius:0 4px 4px 0;}
#village-monitor table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums;} #village-monitor th,#village-monitor td{text-align:left;padding:3px 8px 3px 0;border-bottom:1px solid var(--grid);vertical-align:top;}
#village-monitor details summary{cursor:pointer;color:var(--ink2);margin-top:8px;}
#village-monitor .tip{position:fixed;pointer-events:none;z-index:1;background:#000;border:1px solid var(--axis);border-radius:4px;padding:6px 9px;font-size:12px;white-space:pre-line;display:none;max-width:280px;}
#village-monitor .scroll{overflow:auto;}
#village-monitor .list{max-height:240px;}
#village-monitor .row{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px;}
#village-monitor tr[data-story],#village-monitor tr[data-caller],#village-monitor tr[data-call]{cursor:pointer;}
#village-monitor pre{margin:0 0 8px;max-height:180px;white-space:pre-wrap;overflow-wrap:anywhere;background:var(--page);border:1px solid var(--grid);border-radius:4px;padding:8px;font-size:12px;} #village-monitor tr.on{background:var(--mid);}
#village-monitor .version{display:block;box-sizing:border-box;text-align:left;margin-bottom:6px;border-color:var(--ring);}
#village-monitor .version[aria-pressed="true"]{background:transparent;border-color:var(--ink);}
#village-monitor .version span{display:block;} #village-monitor .version .claim{font-size:14px;margin:3px 0;}
#village-monitor .graph{display:flex;gap:6px;max-height:66vh;}
#village-monitor .commit{display:grid;grid-template-columns:96px minmax(90px,160px) 1fr;gap:8px;height:26px;align-items:center;white-space:nowrap;cursor:pointer;font-size:12px;border-radius:3px;padding:0 4px;}
#village-monitor .commit>*{overflow:hidden;text-overflow:ellipsis;} #village-monitor .commit time{color:var(--ink2);} #village-monitor .commit.on,#village-monitor .commit:hover{background:var(--mid);}
#village-monitor .commit i{display:inline-block;width:8px;height:8px;border-radius:2px;margin-right:5px;}
#village-monitor a[data-point]{text-decoration:underline;cursor:pointer;}
#village-monitor ins{text-decoration:none;background:#5a4300;border-radius:2px;padding:0 2px;} #village-monitor del{color:var(--ink2);}
`

export class MonitorPanel {
  private root: HTMLDivElement
  private main: HTMLElement
  private tip: HTMLDivElement
  private tab: Tab = 'overview'
  private picked: string | null = null
  private colourBy: 'faction' | 'cult' = 'faction'
  private show = { warm: true, hostile: true, bonds: true }
  private positions = new Map<string, { x: number; y: number }>()
  private openTables = false
  private rumour: RumourSelection = { story: null, filter: 'all' }
  private llm: LlmSelection = { agent: null, problems: false, call: null }
  private timeline: TimelineSelection = { point: null, show: 'all', thread: null, limit: 200 }
  private timer = 0
  private hovering = false

  constructor(private readonly source: MonitorSource) {
    const style = document.createElement('style')
    style.textContent = CSS
    document.head.appendChild(style)
    this.root = document.createElement('div')
    this.root.id = 'village-monitor'
    this.root.setAttribute('role', 'dialog')
    this.root.setAttribute('aria-label', 'Village monitor')
    this.root.innerHTML = `<header><strong style="font-size:15px;margin-right:10px;">Village monitor</strong>${TABS.map(([id, label]) => `<button data-tab="${id}">${label}</button>`).join('')}<button data-close style="margin-left:auto;">Close</button></header><main></main><div class="tip"></div>`
    document.body.appendChild(this.root)
    this.main = this.root.querySelector('main')!
    this.tip = this.root.querySelector('.tip')!
    this.root.addEventListener('click', (e) => this.click(e.target as Element))
    this.root.addEventListener('pointermove', (e) => this.hover(e))
    this.root.addEventListener('pointerleave', () => this.unhover())
    this.main.addEventListener('toggle', (e) => { this.openTables = (e.target as HTMLDetailsElement).open }, true)
    // the game listens for keys and the wheel on the window
    this.root.addEventListener('wheel', (e) => e.stopPropagation())
    window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && this.isOpen()) { e.stopPropagation(); this.close() } }, true)
    window.addEventListener('open-monitor', () => this.open())
  }

  isOpen(): boolean { return this.root.style.display === 'flex' }

  open(): void {
    this.root.style.display = 'flex'
    this.render()
    clearInterval(this.timer)
    // not while a chart is being read: redrawing would take the tooltip from under the pointer
    this.timer = window.setInterval(() => { if (!this.hovering) this.render() }, 3000)
  }

  close(): void {
    this.root.style.display = 'none'
    clearInterval(this.timer)
  }

  private click(el: Element): void {
    const b = el.closest<HTMLElement>('[data-tab],[data-close],[data-pick],[data-colour],[data-show],[data-story],[data-filter],[data-caller],[data-call],[data-problems],[data-point],[data-thread],[data-timeline-show],[data-more],[data-open-story]')
    if (!b) return
    const d = b.dataset
    if (d.close !== undefined) return this.close()
    if (d.openStory) {
      this.close()
      window.dispatchEvent(new CustomEvent('show-story', { detail: { id: d.openStory, paper: d.paper === 'true' } }))
      return
    }
    if (d.point) this.timeline.point = d.point
    if (d.thread) this.timeline.thread = this.timeline.thread === d.thread ? null : d.thread
    if (d.timelineShow) { this.timeline.show = d.timelineShow as TimelineSelection['show']; this.timeline.thread = null }
    if (d.more !== undefined) this.timeline.limit += 200
    if (d.tab) { this.tab = d.tab as Tab; this.picked = null; this.openTables = false; this.main.scrollTop = 0 }
    if (d.pick) this.picked = this.picked === d.pick ? null : d.pick
    if (d.story) this.rumour.story = d.story
    if (d.caller) this.llm.agent = this.llm.agent === d.caller ? null : d.caller
    if (d.call) this.llm.call = this.llm.call === Number(d.call) ? null : Number(d.call)
    if (d.problems) this.llm.problems = d.problems === 'only'
    if (d.filter) this.rumour.filter = d.filter as RumourSelection['filter']
    if (d.colour) this.colourBy = d.colour as 'faction' | 'cult'
    if (d.show) { const k = d.show as keyof MonitorPanel['show']; this.show[k] = !this.show[k] }
    this.render()
  }

  private render(): void {
    for (const b of this.root.querySelectorAll<HTMLElement>('[data-tab]')) b.setAttribute('aria-pressed', String(b.dataset.tab === this.tab))
    const residents = this.source.agents().filter(isResident)
    const scroll = this.main.scrollTop
    this.tip.style.display = 'none'
    const inner = [...this.main.querySelectorAll('.scroll')].map((el) => [el.scrollLeft, el.scrollTop])
    this.main.innerHTML = this.tab === 'timeline' ? timelineView(this.source.history().timeline, this.source.stories(), this.source.minute(), this.timeline) : this.tab === 'calls' ? llmView(this.llm) : this.tab === 'rumours' ? rumourView(this.source.history().rumours, this.source.agents(), this.source.minute(), this.rumour) : this.tab === 'overview' ? this.overview(residents) : this.tab === 'sanity' ? this.sanity(residents) : this.tab === 'ties' ? this.ties(residents) : this.order(residents)
    this.main.querySelectorAll('.scroll').forEach((el, i) => { if (inner[i]) [el.scrollLeft, el.scrollTop] = inner[i] })
    this.main.scrollTop = scroll
  }

  // ---- overview ---------------------------------------------------------------------------------
  private overview(all: AgentState[]): string {
    const h = this.source.history()
    const s = h.samples
    const living = all.filter((a) => a.alive)
    const mean = (f: (a: AgentState) => number): number => Math.round(living.reduce((n, a) => n + f(a), 0) / Math.max(1, living.length))
    const times = s.map((x) => x.t)
    const avg = (x: Sample, i: number): number | null => {
      const v = Object.values(x.agents)
      return v.length ? v.reduce((n, r) => n + r[i], 0) / v.length : null
    }
    const chart = (title: string, series: Series[], max?: number): string =>
      `<section><h4>${title}</h4>${series.length > 1 ? legend(series.map((x) => [x.name, x.color])) : ''}${lineChart(times, series, { max })}</section>`
    const tile = (label: string, value: string | number): string => `<div><span>${label}</span><b>${value}</b></div>`
    // the three largest cults keep a line each; any more are summed
    const peak = new Map<string, number>()
    for (const x of s) for (const [name, n] of Object.entries(x.cults)) peak.set(name, Math.max(n, peak.get(name) ?? 0))
    const top = [...peak].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([name]) => name)
    const cults: Series[] = top.map((name, i) => ({ name, color: [S1, S2, S3][i], values: s.map((x) => x.cults[name] ?? 0) }))
    if (peak.size > 3) cults.push({ name: 'Other cults', color: OTHER, values: s.map((x) => Object.entries(x.cults).reduce((n, [c, v]) => n + (top.includes(c) ? 0 : v), 0)) })
    const losses = h.losses.slice(-12).reverse()
    return `<section class="wide" style="background:none;border:0;padding:0;"><div class="tiles">
        ${tile('Living residents', living.length)}${tile('Lost', all.length - living.length)}${tile('Average sanity', mean((a) => a.sanity))}
        ${tile('In a cult', living.filter((a) => a.cult).length)}${tile('Believers', living.filter((a) => a.beliefSystem.religiousStance === 'believer').length)}
      </div>${s.length < 2 ? '<p class="note">History is recorded once a game hour; the lines fill in as the village runs.</p>' : ''}</section>
      ${chart('Living residents', [{ name: 'Living', color: S1, values: s.map((x) => Object.keys(x.agents).length) }])}
      ${chart('Average sanity', [{ name: 'Sanity', color: S1, values: s.map((x) => avg(x, 0)) }], 100)}
      ${chart('Faction sizes', FACTIONS.map(([, name, color], i) => ({ name, color, values: s.map((x) => x.factions[i]) })))}
      ${cults.length ? chart('Cult membership', cults) : '<section><h4>Cult membership</h4><p class="note">No cult has formed.</p></section>'}
      ${chart('Friendships and enmities (pairs)', [{ name: 'Friendly', color: S1, values: s.map((x) => x.warm) }, { name: 'Hostile', color: S2, values: s.map((x) => x.hostile) }])}
      ${chart('Average health and faith', [{ name: 'Health', color: S1, values: s.map((x) => avg(x, 1)) }, { name: 'Faith', color: S2, values: s.map((x) => avg(x, 4)) }], 100)}
      <section class="wide"><h4>Recent losses</h4>${losses.length ? `<table><tr><th>When</th><th>Who</th><th>How</th></tr>${losses.map((l) => `<tr><td>${when(l.t)}</td><td>${esc(l.name)}</td><td>${l.how}</td></tr>`).join('')}</table>` : '<p class="note">No one has been lost since recording began.</p>'}</section>`
  }

  // ---- sanity -----------------------------------------------------------------------------------
  private sanity(all: AgentState[]): string {
    const s = this.source.history().samples
    const times = s.map((x) => x.t)
    const of = (id: string, i: number): (number | null)[] => s.map((x) => x.agents[id]?.[i] ?? null)
    const order = [...all].sort((a, b) => Number(b.alive) - Number(a.alive) || a.sanity - b.sanity)
    const picked = all.find((a) => a.id === this.picked)
    const detail = !picked ? '' : `<section class="wide"><h4>${esc(picked.name)}: sanity and health</h4>${legend([['Sanity', S1], ['Health', S2]])}
      ${lineChart(times, [{ name: 'Sanity', color: S1, values: of(picked.id, 0) }, { name: 'Health', color: S2, values: of(picked.id, 1) }], { max: 100, width: 1100, height: 220 })}
      <p class="note">${esc(picked.currentJob ?? 'No job')} · ${picked.alive ? 'alive' : picked.exiled ? 'exiled' : 'dead'}${picked.cult ? ` · ${esc(picked.cult.role)} of ${esc(picked.cult.name)}` : ''}${picked.madness ? ' · stricken by madness' : ''}</p></section>`
    return `${detail}<section class="wide" style="background:none;border:0;padding:0;"><p class="note" style="margin-top:0;">Sanity, 0 to 100, lowest first. Choose a villager for a larger chart.</p><div class="multiples">
      ${order.map((a) => `<button class="card" data-pick="${esc(a.id)}" aria-pressed="${a.id === this.picked}" style="${a.alive ? '' : 'opacity:.55;'}">
        <header><span>${esc(a.name)}</span><b>${a.alive ? `${a.sanity < 30 ? '⚠ low ' : ''}${Math.round(a.sanity)}` : a.exiled ? 'exiled' : 'dead'}</b></header>
        ${lineChart(times, [{ name: 'Sanity', color: S1, values: of(a.id, 0) }], { max: 100, width: 190, height: 56, small: true })}</button>`).join('')}
      </div></section>`
  }

  // ---- relationships ----------------------------------------------------------------------------
  private ties(all: AgentState[]): string {
    const living = all.filter((a) => a.alive)
    this.layout(living)
    const cultNames = [...new Set(living.flatMap((a) => (a.cult ? [a.cult.name] : [])))]
      .sort((x, y) => living.filter((a) => a.cult?.name === y).length - living.filter((a) => a.cult?.name === x).length)
    const groups: [string, string][] = this.colourBy === 'faction'
      ? FACTIONS.map(([, label, color]) => [label, color])
      : [...cultNames.slice(0, 3).map((n, i): [string, string] => [n, [S1, S2, S3][i]]), ['No cult or another', OTHER]]
    const fill = (a: AgentState): string => this.colourBy === 'faction'
      ? FACTIONS.find(([id]) => id === a.politicalCamp?.id)![2]
      : [S1, S2, S3][cultNames.indexOf(a.cult?.name ?? '')] ?? OTHER
    const at = (id: string): { x: number; y: number } => this.positions.get(id)!
    const all2 = ties(living)
    const near = this.picked && living.some((a) => a.id === this.picked) ? this.picked : null
    const dim = (a: string, b: string): number => (!near || a === near || b === near ? 1 : 0.1)
    const line = (a: string, b: string, stroke: string, width: number, dash: string, tip: string): string =>
      `<line x1="${at(a).x}" y1="${at(a).y}" x2="${at(b).x}" y2="${at(b).y}" stroke="${stroke}" stroke-width="${width}" ${dash} opacity="${dim(a, b)}" data-tip="${esc(tip)}"/>`
    const name = (id: string): string => living.find((a) => a.id === id)?.name ?? id
    const edges = all2.filter((t) => (t.strength >= WARM && this.show.warm) || (t.strength <= HOSTILE && this.show.hostile))
      .map((t) => line(t.a, t.b, t.strength >= WARM ? 'var(--warm)' : 'var(--cold)', 1 + Math.abs(t.strength - 50) / 14, '', `${name(t.a)} and ${name(t.b)}: ${Math.round(t.strength)}/100`)).join('')
    const bonds = !this.show.bonds ? '' : living.flatMap((a) => {
      const out: string[] = []
      if (a.marriedTo && a.id < a.marriedTo && this.positions.has(a.marriedTo) && living.some((b) => b.id === a.marriedTo)) out.push(line(a.id, a.marriedTo, 'var(--ink)', 3, '', `${a.name} and ${name(a.marriedTo)}: married`))
      const l = a.lover
      if (l && living.some((b) => b.id === l.partnerId) && (a.id < l.partnerId || !living.find((b) => b.id === l.partnerId)?.lover)) out.push(line(a.id, l.partnerId, 'var(--ink)', 2, 'stroke-dasharray="6 4"', `${a.name} and ${name(l.partnerId)}: ${l.secret ? 'secret attachment' : 'courting'}`))
      return out
    }).join('')
    const nodes = living.map((a) => {
      const p = at(a.id)
      const linked = !near || a.id === near || all2.some((t) => ((t.a === near && t.b === a.id) || (t.b === near && t.a === a.id)) && (t.strength >= WARM || t.strength <= HOSTILE))
      return `<g data-pick="${esc(a.id)}" style="cursor:pointer" opacity="${linked ? 1 : 0.25}" data-tip="${esc(`${a.name}\n${a.currentJob ?? 'No job'} · ${a.politicalCamp?.name ?? 'no faction'}${a.cult ? `\n${a.cult.role} of ${a.cult.name}` : ''}\nsanity ${Math.round(a.sanity)} · reputation ${Math.round(a.reputation)}`)}">
        <circle cx="${p.x}" cy="${p.y}" r="${a.id === near ? 13 : 10}" fill="${fill(a)}" stroke="var(${a.id === near ? '--ink' : '--surface'})" stroke-width="2"/>
        <text x="${p.x}" y="${p.y + 23}" text-anchor="middle" style="fill:var(--ink)">${esc(a.name)}</text></g>`
    }).join('')
    const toggle = (key: string, label: string, on: boolean): string => `<button data-show="${key}" aria-pressed="${on}">${label}</button>`
    const rows = all2.filter((t) => (near ? t.a === near || t.b === near : t.strength >= WARM || t.strength <= HOSTILE)).sort((a, b) => Math.abs(b.strength - 50) - Math.abs(a.strength - 50))
    return `<section class="wide"><div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:8px;align-items:center;">
        <span class="note">Colour by</span>${(['faction', 'cult'] as const).map((c) => `<button data-colour="${c}" aria-pressed="${this.colourBy === c}">${c}</button>`).join('')}
        <span class="note" style="margin-left:14px;">Show</span>${toggle('warm', 'friendships', this.show.warm)}${toggle('hostile', 'enmities', this.show.hostile)}${toggle('bonds', 'marriage and romance', this.show.bonds)}
      </div>
      ${legend(groups)}${legend([['Friendly', 'var(--warm)', 'solid'], ['Hostile', 'var(--cold)', 'solid'], ['Married', 'var(--ink)', 'solid'], ['Romance', 'var(--ink)', 'dashed']])}
      <div class="scroll"><svg viewBox="0 0 1000 620" width="100%" style="min-width:640px;max-height:68vh;">${edges}${bonds}${nodes}</svg></div>
      <p class="note">Thicker lines are stronger feeling. Pairs with no strong feeling either way (${HOSTILE + 1} to ${WARM - 1}) are not drawn. Choose a villager to see only their ties.</p>
      <details ${this.openTables || near ? 'open' : ''}><summary>${near ? `${esc(name(near))}'s ties` : 'Table of strong ties'} (${rows.length})</summary><table><tr><th>Villager</th><th>With</th><th>Strength</th></tr>${rows.map((t) => `<tr><td>${esc(name(t.a === near || !near ? t.a : t.b))}</td><td>${esc(name(t.a === near || !near ? t.b : t.a))}</td><td>${Math.round(t.strength)} ${t.strength >= WARM ? 'friendly' : t.strength <= HOSTILE ? 'hostile' : 'neutral'}</td></tr>`).join('')}</table></details></section>`
  }

  // A small spring layout: friends draw together, everyone else keeps apart. Kept between redraws so the
  // picture does not jump about; only newcomers are placed afresh.
  private layout(agents: AgentState[]): void {
    if (agents.every((a) => this.positions.has(a.id))) return
    const nodes = agents.map((a, i) => {
      const angle = (i / agents.length) * Math.PI * 2
      return { id: a.id, x: 500 + Math.cos(angle) * 300, y: 310 + Math.sin(angle) * 220, dx: 0, dy: 0 }
    })
    const byId = new Map(nodes.map((n) => [n.id, n]))
    const links = ties(agents).filter((t) => t.strength >= WARM)
    for (const a of agents) if (a.marriedTo && byId.has(a.marriedTo)) links.push({ a: a.id, b: a.marriedTo, strength: 90 })
    for (let step = 0; step < 300; step++) {
      for (const n of nodes) {
        n.dx = (500 - n.x) * 0.05
        n.dy = (310 - n.y) * 0.09
        for (const m of nodes) {
          if (m === n) continue
          const x = n.x - m.x
          const y = n.y - m.y
          const d2 = Math.max(100, x * x + y * y)
          n.dx += (x / d2) * 2400
          n.dy += (y / d2) * 2400
        }
      }
      for (const l of links) {
        const a = byId.get(l.a)!
        const b = byId.get(l.b)!
        const k = 0.012 * ((l.strength - 50) / 50)
        a.dx += (b.x - a.x) * k; a.dy += (b.y - a.y) * k
        b.dx += (a.x - b.x) * k; b.dy += (a.y - b.y) * k
      }
      const heat = 14 * (1 - step / 300)
      for (const n of nodes) {
        const d = Math.hypot(n.dx, n.dy) || 1
        n.x = Math.max(60, Math.min(940, n.x + (n.dx / d) * Math.min(d, heat)))
        n.y = Math.max(20, Math.min(590, n.y + (n.dy / d) * Math.min(d, heat)))
      }
    }
    this.positions = new Map(nodes.map((n) => [n.id, { x: Math.round(n.x), y: Math.round(n.y) }]))
  }

  // ---- social order -----------------------------------------------------------------------------
  private order(all: AgentState[]): string {
    const living = all.filter((a) => a.alive)
    const rank = (title: string, f: (a: AgentState) => number): string =>
      `<section><h4>${title}</h4>${bars([...living].sort((a, b) => f(b) - f(a)).map((a) => ({ label: a.name, value: f(a), tip: `${a.name}, ${a.currentJob ?? 'no job'}: ${Math.round(f(a))}` })))}</section>`
    // who is thought well or ill of: the mean of what others hold towards each
    const regard = new Map<string, number[]>()
    for (const a of living) for (const r of a.relationships) regard.set(r.agentId, [...(regard.get(r.agentId) ?? []), r.strength])
    const liked = (a: AgentState): number => { const v = regard.get(a.id); return v?.length ? v.reduce((n, x) => n + x, 0) / v.length : 50 }
    const groupsOf = (key: (a: AgentState) => string | undefined): [string, AgentState[]][] => {
      const m = new Map<string, AgentState[]>()
      for (const a of living) { const k = key(a); if (k) m.set(k, [...(m.get(k) ?? []), a]) }
      return [...m].sort((a, b) => b[1].length - a[1].length)
    }
    const mean = (list: AgentState[], f: (a: AgentState) => number): number => Math.round(list.reduce((n, a) => n + f(a), 0) / Math.max(1, list.length))
    const table = (title: string, groups: [string, AgentState[]][], empty: string, leader = false): string =>
      `<section class="wide"><h4>${title}</h4>${groups.length ? `<div class="scroll"><table><tr><th>Name</th><th>Size</th>${leader ? '<th>Led by</th>' : ''}<th>Wealth</th><th>Reputation</th><th>Sanity</th><th>Members</th></tr>${groups.map(([name, list]) =>
        `<tr><td>${esc(name)}</td><td>${list.length}</td>${leader ? `<td>${esc(list.filter((a) => a.cult?.role === 'leader' || a.cult?.role === 'founder').map((a) => a.name).join(', ') || 'no one')}</td>` : ''}<td>${mean(list, (a) => a.wealth)}</td><td>${mean(list, (a) => a.reputation)}</td><td>${mean(list, (a) => a.sanity)}</td><td>${esc(list.map((a) => a.name).join(', '))}</td></tr>`).join('')}</table></div>` : `<p class="note">${empty}</p>`}</section>`
    return `${this.obsessions(all)}${table('Factions (averages)', groupsOf((a) => a.politicalCamp?.name ?? 'No faction'), 'No one is left.')}
      ${table('Cults and congregations (averages)', groupsOf((a) => a.cult?.name), 'No cult has formed.', true)}
      ${rank('Reputation', (a) => a.reputation)}${rank('Wealth', (a) => a.wealth)}${rank('Regard: how others feel towards them', liked)}${rank('Faith', (a) => a.beliefSystem.faith)}
      ${this.matrix(living)}`
  }

  // Who is waiting on the voice, what they have concluded, and what they have done about it.
  private obsessions(all: AgentState[]): string {
    // (these times count from minute 0 on day 1, so a day is added to show them)
    const held = all.filter((a) => a.voiceObsession && (leadsCult(a) || a.voiceObsession.conviction))
    const name = (id: string): string => all.find((a) => a.id === id)?.name ?? 'someone'
    return `<section class="wide"><h4>The voice: what the longing have come to believe</h4>${held.length ? held.map((a) => {
      const o = a.voiceObsession!
      return `<p><b>${esc(a.name)}</b>${a.alive ? '' : ' (lost)'}${a.cult ? `, ${esc(a.cult.name)}` : ''} · ${o.timesHeard ? `${esc(o.deityName)}, heard ${o.timesHeard} time${o.timesHeard === 1 ? '' : 's'}, last ${when(o.lastHeardMinute + 1440)}: “${esc(o.words)}”` : `${esc(o.deityName)} has never answered`} · longing ${o.longing}/100 · sanity ${Math.round(a.sanity)}${o.mood && o.mood !== 'seeking' ? ` · <b>${o.mood}</b>` : ''}</p>
        <p>${o.conviction ? esc(o.conviction) : '<span class="note">Not yet decided what to do.</span>'}</p>
        ${o.deeds.length ? `<table><tr><th>Deed</th><th>By</th><th>For</th><th>So far</th></tr>${o.deeds.map((d) => `<tr><td>${esc(d.action)}${d.target ? ` ${esc(d.target)}` : ''}</td><td>${esc(name(d.by))}</td><td>${esc(d.why)}</td><td>${d.status === 'waiting' ? 'still to do' : esc(d.outcome ?? d.status)}</td></tr>`).join('')}</table>` : ''}
        ${o.history.length ? `<details><summary>What was believed before (${o.history.length})</summary>${[...o.history].reverse().map((h) => `<p class="note">${when(h.minute + 1440)} · ${h.answered ? '<b>the voice came back</b>' : 'silence'} · ${esc(h.conviction)}${h.tried.length ? ` Tried: ${esc(h.tried.join('; '))}.` : ''}</p>`).join('')}</details>` : ''}`
    }).join('') : '<p class="note">No one is waiting on the voice. Speak or whisper to a cult leader.</p>'}</section>`
  }

  // Everyone against everyone, sorted by faction then cult, so that blocs and feuds show as patches.
  private matrix(living: AgentState[]): string {
    const order = [...living].sort((a, b) => (a.politicalCamp?.name ?? '~').localeCompare(b.politicalCamp?.name ?? '~') || (a.cult?.name ?? '~').localeCompare(b.cult?.name ?? '~') || a.name.localeCompare(b.name))
    const cell = 24
    const left = 130
    const size = order.length * cell
    const short = (a: AgentState): string => esc(a.name)
    const cells = order.map((from, y) => order.map((to, x) => {
      if (from === to) return ''
      const r = from.relationships.find((v) => v.agentId === to.id)
      const k = r ? Math.round((Math.abs(r.strength - 50) / 50) * 100) : 0
      const color = !r || k === 0 ? 'var(--mid)' : `color-mix(in srgb, var(${r.strength > 50 ? '--warm' : '--cold'}) ${Math.max(20, k)}%, var(--mid))`
      return `<rect x="${left + x * cell + 1}" y="${left + y * cell + 1}" width="${cell - 2}" height="${cell - 2}" rx="2" fill="${color}" data-tip="${esc(`${from.name} → ${to.name}: ${r ? `${Math.round(r.strength)}/100` : 'no tie'}`)}"/>`
    }).join('')).join('')
    const names = order.map((a, i) => `<text x="${left - 6}" y="${left + i * cell + 16}" text-anchor="end">${short(a)}</text><text transform="translate(${left + i * cell + 16},${left - 6}) rotate(-60)">${short(a)}</text>`).join('')
    return `<section class="wide"><h4>Who feels what about whom</h4>${legend([['Warm', 'var(--warm)'], ['No feeling either way', 'var(--mid)'], ['Hostile', 'var(--cold)']])}
      <p class="note">Each row is how that villager feels towards each column; ordered by faction, then cult.</p>
      <div class="scroll"><svg viewBox="0 0 ${left + size + 60} ${left + size + 6}" width="${left + size + 60}">${names}${cells}</svg></div></section>`
  }

  // ---- hover ------------------------------------------------------------------------------------
  private unhover(): void {
    this.hovering = false
    this.tip.style.display = 'none'
    for (const c of this.root.querySelectorAll('.cross')) c.setAttribute('visibility', 'hidden')
  }

  private hover(e: PointerEvent): void {
    this.unhover()
    const target = e.target as Element
    let text = target.closest<HTMLElement>('[data-tip]')?.getAttribute('data-tip') ?? ''
    const svg = target.closest<SVGSVGElement>('svg.line')
    if (svg) {
      const d = JSON.parse(svg.dataset.line!) as { x: number[]; t: number[]; s: [string, string, (number | null)[]][] }
      const box = svg.getBoundingClientRect()
      const px = ((e.clientX - box.left) / box.width) * svg.viewBox.baseVal.width
      let i = -1
      d.x.forEach((x, j) => { if (i < 0 || Math.abs(x - px) < Math.abs(d.x[i] - px)) i = j })
      if (i >= 0) {
        const cross = svg.querySelector('.cross')!
        cross.setAttribute('x1', String(d.x[i])); cross.setAttribute('x2', String(d.x[i])); cross.setAttribute('visibility', 'visible')
        text = [when(d.t[i]), ...d.s.flatMap(([name, , v]) => (v[i] === null ? [] : [`${name}: ${Math.round(v[i]! * 10) / 10}`]))].join('\n')
      }
    }
    if (!text) return
    this.hovering = true
    this.tip.textContent = text
    this.tip.style.display = 'block'
    this.tip.style.left = `${Math.min(e.clientX + 14, window.innerWidth - this.tip.offsetWidth - 8)}px`
    this.tip.style.top = `${Math.min(e.clientY + 14, window.innerHeight - this.tip.offsetHeight - 8)}px`
  }
}
