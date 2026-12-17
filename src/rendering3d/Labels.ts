import * as THREE from 'three'
import './labels.css'
import { getJobIcon } from '@/utils/JobIcons'
import { AgentAnchor } from './Agents'
import { groundHeight } from './util'
import { AgentState, Building } from '@/types'
import { renderAvatar } from '@/rendering/avatar'

// The DOM layer over the canvas: names, health, building signs and speech bubbles.
// Elements are pooled and only touched when their content or position changes.

class Pool<T extends { el: HTMLDivElement }> {
  private items = new Map<string, T & { seen: number }>()
  private frame = 0
  constructor(private root: HTMLElement, private make: () => T) {}
  begin(): void {
    this.frame++
  }
  get(key: string): T {
    let it = this.items.get(key)
    if (!it) {
      const base = this.make()
      it = Object.assign(base, { seen: this.frame })
      this.root.appendChild(it.el)
      this.items.set(key, it)
    }
    it.seen = this.frame
    return it
  }
  end(): void {
    for (const [k, it] of this.items) {
      if (it.seen !== this.frame) {
        it.el.remove()
        this.items.delete(k)
      }
    }
  }
}

function place(el: HTMLDivElement, x: number, y: number, ax = '-50%', ay = '-100%'): void {
  const s = `translate3d(${Math.round(x)}px,${Math.round(y)}px,0) translate(${ax},${ay})`
  if ((el as HTMLDivElement & { _t?: string })._t !== s) {
    ;(el as HTMLDivElement & { _t?: string })._t = s
    el.style.transform = s
  }
  el.style.zIndex = String(Math.round(y))
}

function setText(el: HTMLElement, text: string): void {
  if (el.textContent !== text) el.textContent = text
}

interface AgentLabel { el: HTMLDivElement; job: HTMLSpanElement; name: HTMLSpanElement; rum: HTMLSpanElement; hp: HTMLElement }
interface BuildingLabel { el: HTMLDivElement; name: HTMLDivElement; occ: HTMLDivElement }
interface TrayEl { el: HTMLDivElement; key: string; items: Map<string, HTMLDivElement>; more: HTMLDivElement }
interface BubbleEl { el: HTMLDivElement; text: string; w: number; h: number }
interface RipLabel { el: HTMLDivElement }

export interface LabelFrame {
  width: number
  height: number
  zoom: number
  insets: { left: number; right: number; top: number; bottom: number }
  project: (v: THREE.Vector3, out: THREE.Vector3) => boolean
  anchors: AgentAnchor[]
  dead: AgentState[]
  buildings: { building: Building; top: number }[]
  rumourCounts: Record<string, number>
  dialogue: Record<string, string>
  selectedId: string | undefined
}

export class Labels {
  readonly root: HTMLDivElement
  private agents: Pool<AgentLabel>
  private buildings: Pool<BuildingLabel>
  private bubbles: Pool<BubbleEl>
  private trays: Pool<TrayEl>
  private rips: Pool<RipLabel>
  private v = new THREE.Vector3()
  private o = new THREE.Vector3()

  constructor(container: HTMLElement) {
    this.root = document.createElement('div')
    this.root.id = 'labels3d'
    container.appendChild(this.root)
    const div = (cls: string): HTMLDivElement => {
      const d = document.createElement('div')
      d.className = cls
      return d
    }
    this.agents = new Pool(this.root, () => {
      const el = div('a3d')
      const row = div('a3d-row')
      const job = document.createElement('span')
      job.className = 'a3d-job'
      const name = document.createElement('span')
      name.className = 'a3d-name'
      const rum = document.createElement('span')
      rum.className = 'a3d-rum'
      row.append(job, name, rum)
      const hpWrap = div('a3d-hp')
      const hp = document.createElement('i')
      hpWrap.appendChild(hp)
      el.append(row, hpWrap)
      return { el, job, name, rum, hp }
    })
    this.buildings = new Pool(this.root, () => {
      const el = div('b3d')
      const name = div('b3d-name')
      const occ = div('b3d-occ')
      el.append(name, occ)
      return { el, name, occ }
    })
    this.trays = new Pool(this.root, () => {
      const el = div('bav')
      const more = div('bav-more')
      return { el, key: '', items: new Map(), more }
    })
    this.bubbles = new Pool(this.root, () => ({ el: div('s3d'), text: '', w: 0, h: 0 }))
    this.rips = new Pool(this.root, () => ({ el: div('rip3d') }))
  }

  update(f: LabelFrame): void {
    const { v, o } = this
    this.agents.begin()
    this.buildings.begin()
    this.bubbles.begin()
    this.trays.begin()
    this.rips.begin()
    const showDetail = f.zoom >= 0.45
    const onScreen = (x: number, y: number, m = 60): boolean => x > -m && x < f.width + m && y > -m && y < f.height + m

    // who is indoors where
    const occupants = new Map<string, AgentState[]>()
    for (const a of f.anchors) {
      if (a.insideClosed && a.buildingId) {
        const list = occupants.get(a.buildingId) ?? []
        list.push(a.agent)
        occupants.set(a.buildingId, list)
      }
    }

    // building signs, and the portraits of whoever is inside
    const buildingScreen = new Map<string, { x: number; y: number }>()
    const avatarAt = new Map<string, { x: number; y: number }>() // where each hidden villager's portrait sits
    const AV = showDetail ? 34 : 26
    const GAP = 3
    const MAX_SHOWN = 4
    for (const { building, top } of f.buildings) {
      v.set(building.position.x + building.size.x / 2, top + groundHeight(building.position.x + building.size.x / 2, building.position.y + building.size.y / 2), building.position.y + building.size.y / 2)
      if (!f.project(v, o)) continue
      buildingScreen.set(building.id, { x: o.x, y: o.y })
      const people = occupants.get(building.id)
      if (!showDetail && !people) continue
      if (!onScreen(o.x, o.y)) continue
      const l = this.buildings.get(building.id)
      setText(l.name, building.name)
      l.el.classList.toggle('cult', building.type === 'cult_shrine')
      l.occ.style.display = 'none'
      l.el.style.display = showDetail ? '' : 'none'
      place(l.el, o.x, o.y, '-50%', '-100%')

      if (people) {
        // those speaking come first, then the one selected, so they are always among the portraits shown
        const ordered = [...people].sort((a, b) => Number(!!f.dialogue[b.id]) - Number(!!f.dialogue[a.id]) || Number(b.id === f.selectedId) - Number(a.id === f.selectedId))
        const shown = ordered.slice(0, MAX_SHOWN)
        const extra = people.length - shown.length
        const tray = this.trays.get(building.id)
        const key = `${AV}|${shown.map((p) => `${p.id}:${p.emotionalState}:${p.currentJob ?? ''}:${p.demon ? 1 : 0}`).join(',')}|${extra}`
        if (tray.key !== key) {
          tray.key = key
          tray.el.textContent = ''
          tray.items.clear()
          for (const p of shown) {
            const it = document.createElement('div')
            it.className = 'bav-item'
            it.style.width = it.style.height = `${AV}px`
            it.title = p.name
            it.innerHTML = renderAvatar(p, AV)
            tray.el.appendChild(it)
            tray.items.set(p.id, it)
          }
          if (extra > 0) {
            tray.more.textContent = `+${extra}`
            tray.more.style.height = `${AV}px`
            tray.el.appendChild(tray.more)
          }
        }
        for (const p of shown) {
          const it = tray.items.get(p.id)
          if (!it) continue
          it.classList.toggle('sel', p.id === f.selectedId)
          it.classList.toggle('talking', !!f.dialogue[p.id])
        }
        const chip = extra > 0 ? 24 : 0
        const width = shown.length * AV + (shown.length - 1) * GAP + (extra > 0 ? GAP + chip : 0)
        const bottom = o.y - (showDetail ? 22 : 4)
        place(tray.el, o.x, bottom, '-50%', '-100%')
        shown.forEach((p, i) => avatarAt.set(p.id, { x: o.x - width / 2 + i * (AV + GAP) + AV / 2, y: bottom - AV - 3 }))
      }
    }

    // villagers
    const speakers: { id: string; text: string; x: number; y: number }[] = []
    for (const a of f.anchors) {
      const { agent, view } = a
      let sx: number
      let sy: number
      if (a.insideClosed) {
        // the bubble comes from the speaker's own portrait above the building
        const at = avatarAt.get(agent.id)
        if (at && f.dialogue[agent.id]) speakers.push({ id: agent.id, text: f.dialogue[agent.id], x: at.x, y: at.y })
        continue
      }
      v.set(view.x, view.root.position.y + view.height + 0.18, view.z)
      if (!f.project(v, o)) continue
      sx = o.x
      sy = o.y
      if (!onScreen(sx, sy)) continue
      const l = this.agents.get(agent.id)
      setText(l.name, agent.name)
      setText(l.job, getJobIcon(agent.currentJob))
      const rum = f.rumourCounts[agent.id] ?? 0
      setText(l.rum, rum > 1 ? String(rum) : '!')
      l.rum.style.display = rum > 0 ? '' : 'none'
      const hpPct = Math.max(0, Math.min(1, agent.health / agent.maxHealth))
      const hpColor = hpPct > 0.5 ? '#4caf50' : hpPct > 0.25 ? '#ff9800' : '#f44336'
      l.hp.style.width = `${Math.round(hpPct * 100)}%`
      l.hp.style.background = hpColor
      l.hp.style.visibility = agent.demon ? 'hidden' : '' // nothing about it can be measured
      l.el.classList.toggle('sel', agent.id === f.selectedId)
      l.el.classList.toggle('small', !showDetail)
      l.el.classList.toggle('far', f.zoom < 0.7)
      place(l.el, sx, sy)
      const text = f.dialogue[agent.id]
      if (text) speakers.push({ id: agent.id, text, x: sx, y: sy - (showDetail ? 34 : 18) })
    }

    // dead
    for (const d of f.dead) {
      v.set(d.position.x + 0.5, 0.5 + groundHeight(d.position.x + 0.5, d.position.y + 0.5), d.position.y + 0.5)
      if (!f.project(v, o) || !onScreen(o.x, o.y)) continue
      const l = this.rips.get(d.id)
      setText(l.el, `† ${d.name}`)
      place(l.el, o.x, o.y)
    }

    // speech bubbles, nudged apart and kept inside the clear part of the screen
    const safe = { l: f.insets.left + 4, r: f.width - f.insets.right - 4, t: f.insets.top + 4, b: f.height - f.insets.bottom - 4 }
    const placed: { l: number; r: number; t: number; b: number }[] = []
    for (const s of speakers) {
      if (s.x < safe.l - 40 || s.x > safe.r + 40 || s.y < safe.t - 40 || s.y > safe.b + 120) continue
      const bub = this.bubbles.get(s.id)
      const text = s.text.length > 140 ? `${s.text.slice(0, 137)}...` : s.text
      if (bub.text !== text) {
        bub.text = text
        bub.el.textContent = text
        bub.el.style.visibility = 'hidden'
        bub.el.style.transform = 'translate3d(0,0,0)'
        bub.w = bub.el.offsetWidth
        bub.h = bub.el.offsetHeight
        bub.el.style.visibility = ''
      }
      const w = bub.w || 120
      const h = bub.h || 30
      let left = s.x - w / 2
      let right = s.x + w / 2
      if (w <= safe.r - safe.l) {
        if (left < safe.l) { right += safe.l - left; left = safe.l }
        else if (right > safe.r) { left -= right - safe.r; right = safe.r }
      }
      let bottom = s.y
      let top = bottom - h
      let pushed = false
      while (placed.some((r) => left < r.r && right > r.l && top < r.b && bottom > r.t)) {
        bottom -= h + 4
        top = bottom - h
        pushed = true
      }
      if (top < safe.t) {
        bottom += safe.t - top
        top = safe.t
      }
      placed.push({ l: left, r: right, t: top, b: bottom })
      const tail = Math.max(10, Math.min(w - 10, s.x - left))
      bub.el.style.setProperty('--tail', `${Math.round(tail)}px`)
      bub.el.classList.toggle('notail', pushed)
      bub.el.style.zIndex = '99999'
      const tr = `translate3d(${Math.round(left)}px,${Math.round(top)}px,0)`
      if (bub.el.style.transform !== tr) bub.el.style.transform = tr
    }

    this.agents.end()
    this.buildings.end()
    this.bubbles.end()
    this.trays.end()
    this.rips.end()
  }
}

function esc(s: string): string {
  return s.replace(/[&<>]/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : '&gt;'))
}
