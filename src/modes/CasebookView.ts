import type { CaseFile } from '@/agent/systems/OutsiderSystem'

// The Casebook (Cosmic Entity mode): the story of the village told from the investigators' side. Each
// investigator who has come gets a page: who they are, how far their case has got, whom and what they
// suspect, and their story in order, from arrival to the day it ended. It stands in for the village monitor,
// which an Entity has no use for.

const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string))
const when = (minute: number): string => {
  const day = Math.floor(minute / 1440) + 1
  const m = Math.floor(minute % 1440)
  return `Day ${day}, ${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
}
const STATUS: Record<CaseFile['status'], string> = { investigating: 'on the case', dead: 'dead', left: 'left the village' }

export class CasebookView {
  private root: HTMLElement
  private body: HTMLElement
  private drawn = ''
  private unlocked: boolean

  // In Cosmic Entity mode the book starts locked (see setUnlocked); in the simulator it is always there.
  constructor(private files: () => CaseFile[], startLocked = false) {
    this.unlocked = !startLocked
    this.root = document.createElement('div')
    this.root.id = 'casebook'
    this.root.hidden = true
    this.root.setAttribute('role', 'dialog')
    this.root.setAttribute('aria-label', 'Casebook')
    this.root.innerHTML = `
      <div class="cb-card">
        <div class="cb-head"><h2>The Casebook</h2><button class="cb-close" type="button" aria-label="Close">×</button></div>
        <p class="cb-sub">The village as the investigators see it. They know only what the Gazette printed and what they have been told, and they can be wrong.</p>
        <div class="cb-body"></div>
      </div>`
    document.body.appendChild(this.root)
    this.body = this.root.querySelector('.cb-body')!
    this.root.querySelector('.cb-close')?.addEventListener('click', () => this.close())
    this.root.addEventListener('pointerdown', (e) => { if (e.target === this.root) this.close() })
    window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !this.root.hidden) { e.stopPropagation(); this.close() } }, true)
    window.addEventListener('open-casebook', () => { if (this.unlocked) this.open() })
    document.body.dataset.casebook = startLocked ? 'locked' : 'open'
  }

  open(): void { this.root.hidden = false; this.draw(true); this.root.querySelector<HTMLButtonElement>('.cb-close')?.focus() }
  close(): void { this.root.hidden = true }
  destroy(): void { this.root.remove() }

  // The book is closed to the player until the chronicle or the Gazette has reported an investigator's coming.
  setUnlocked(value: boolean): void {
    if (value === this.unlocked) return
    this.unlocked = value
    document.body.dataset.casebook = value ? 'open' : 'locked'
    if (!value) this.close()
  }

  // Called every tick; only does work while open, and only redraws when something changed.
  update(): void { if (!this.root.hidden) this.draw(false) }

  private draw(force: boolean): void {
    const files = this.files()
    const sig = JSON.stringify(files)
    if (!force && sig === this.drawn) return
    this.drawn = sig
    if (files.length === 0) {
      this.body.innerHTML = '<p class="cb-empty">There are no investigations at present. No investigator has come to the village.</p>'
      return
    }
    const active = files.some((f) => f.status === 'investigating')
    const banner = active ? '' : '<p class="cb-empty cb-banner">There are no investigations at present.</p>'
    // the latest case first
    this.body.innerHTML = banner + [...files].reverse().map((f) => {
      const who = f.role ? `${esc(f.role)}` : 'Investigator'
      const kin = f.predecessorName ? ` · ${esc((f.relation ?? 'a friend').replace(/^an? /, ''))} of the late ${esc(f.predecessorName)}` : ''
      return `
      <section class="cb-case cb-${f.status}">
        <header>
          <h3>${esc(f.name)}</h3>
          <span class="cb-status">${STATUS[f.status]}</span>
        </header>
        <div class="cb-meta">${who}${kin} · arrived ${when(f.arrivedMinute)}</div>
        <div class="cb-bar" title="How much of a case they have"><i style="width:${f.suspicion}%"></i></div>
        <div class="cb-grid">
          <div><h4>Suspects</h4>${f.suspects.length ? f.suspects.map((s) => `<div class="cb-row${s.convinced ? ' cb-convinced' : ''}"><span>${esc(s.name)}</span><b>${s.level}%</b></div>`).join('') : '<p class="cb-none">no one yet</p>'}</div>
          <div><h4>Places</h4>${f.places.length ? f.places.map((p) => `<div class="cb-row${p.confirmed ? ' cb-convinced' : ''}"><span>${esc(p.name)}</span><b>${p.confirmed ? 'confirmed' : 'a lead'}</b></div>`).join('') : '<p class="cb-none">none yet</p>'}</div>
          <div><h4>Asked</h4>${f.asked.length ? `<p class="cb-asked">${f.asked.map(esc).join(', ')}</p>` : '<p class="cb-none">no one yet</p>'}</div>
        </div>
        <ol class="cb-story">${f.story.map((e) => `<li class="cb-k-${e.kind}"><time>${when(e.minute)}</time><span>${esc(e.text)}</span></li>`).join('')}</ol>
      </section>`
    }).join('')
  }
}
