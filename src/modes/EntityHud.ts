import { AgentState } from '@/types'
import { UpgradeTreeView } from '@/modes/UpgradeTreeView'
import { isCultist } from '@/utils/Obsession'

// What the Entity mode shows the player: how much of the village answers to them. It reads the same state
// the deity controls in the sidebar read, and the powers themselves stay where they are.

interface GodState {
  credits: number
  cap: number
  tree: { active: boolean; influence: number; unlocked: string[]; lastInfluence?: string }
  demonSummonCredits: number
  demons: Array<{ id: string; name: string; alive: boolean }>
  summonProgress?: {
    cultName: string
    gathered: number
    required: number
    percent: number
    phase: 'recruiting' | 'travelling'
  }
}

export type InvestigatorInfo =
  | { name: string; party?: number; note?: string; suspicion: number; daysLeft: number; leaving: boolean; relation?: string; predecessorName?: string }
  | { pending: true }
  | { none: true; arrivals: number }

export class EntityHud {
  private root: HTMLElement
  private tree = new UpgradeTreeView()
  private el: Record<'invocations' | 'influence' | 'faithful' | 'resolve' | 'resolveFill' | 'ritual' | 'ritualFill' | 'entity' | 'invLabel' | 'invValue' | 'invFill' | 'invNote', HTMLElement>

  constructor() {
    this.root = document.createElement('div')
    this.root.id = 'entity-hud'
    this.root.innerHTML = `
      <div class="eh-head"><span class="eh-title">The Entity</span><span class="eh-sub">your reach</span></div>
      <div class="eh-body">
        <div>
          <div class="eh-row"><span>Invocations</span><b data-k="invocations">0</b></div>
          <div class="eh-row"><span>Influence</span><b data-k="influence">0</b></div>
          <div class="eh-row"><span>Faithful</span><b data-k="faithful">—</b></div>
          <div class="eh-row"><span>Village resolve</span><b data-k="resolve">—</b></div>
          <div class="eh-bar"><i data-k="resolveFill"></i></div>
        </div>
        <div>
          <div class="eh-row"><span>Ritual</span><b data-k="ritual">none begun</b></div>
          <div class="eh-bar eh-ritual"><i data-k="ritualFill"></i></div>
          <div class="eh-row"><span>Manifestation</span><b data-k="entity">none</b></div>
        </div>
      </div>
      <div class="eh-inv" hidden>
        <div class="eh-row"><span data-k="invLabel">Investigator</span><b data-k="invValue">none yet</b></div>
        <div class="eh-bar eh-suspicion"><i data-k="invFill"></i></div>
        <div class="eh-note" data-k="invNote"></div>
      </div>
      <div class="eh-buttons">
        <button class="eh-tree" type="button">Upgrade tree</button>
        <button class="eh-case casebook-btn" type="button">Casebook</button>
        <button class="eh-powers" type="button">Show powers</button>
      </div>`
    // First section of the top-centre controls panel, so it reflows with the other deity sections.
    const host = document.getElementById('sim-controls-panel')
    if (host) host.prepend(this.root)
    else document.body.appendChild(this.root)
    const k = (n: string): HTMLElement => this.root.querySelector<HTMLElement>(`[data-k="${n}"]`)!
    this.el = {
      invocations: k('invocations'), influence: k('influence'), faithful: k('faithful'), resolve: k('resolve'), resolveFill: k('resolveFill'),
      ritual: k('ritual'), ritualFill: k('ritualFill'), entity: k('entity'),
      invLabel: k('invLabel'), invValue: k('invValue'), invFill: k('invFill'), invNote: k('invNote'),
    }
    this.root.querySelector('.eh-powers')?.addEventListener('click', () => this.openPowers())
    this.root.querySelector('.eh-tree')?.addEventListener('click', () => this.tree.open())
    this.root.querySelector('.eh-case')?.addEventListener('click', () => window.dispatchEvent(new CustomEvent('open-casebook')))
  }

  // Opens the deity ability and entity summon sections in the sidebar.
  private openPowers(): void {
    for (const id of ['god-abilities-toggle', 'demon-summon-toggle']) {
      const toggle = document.getElementById(id)
      if (toggle && toggle.getAttribute('aria-expanded') !== 'true') toggle.click()
    }
    document.getElementById('god-abilities-toggle')?.scrollIntoView({ block: 'nearest' })
  }

  update(agents: AgentState[], god: GodState, inv?: InvestigatorInfo): void {
    const villagers = agents.filter((a) => a.alive && !a.demon && !a.outsider)
    // the Church of Christ is not the player's flock: only the cults that answer to the Entity count
    const flock = villagers.filter((a) => isCultist(a))
    const faithful = flock.length
    const cults = new Set(flock.map((a) => a.cult!.id)).size
    const sane = villagers.length
      ? Math.round(villagers.reduce((s, a) => s + (typeof a.sanity === 'number' ? a.sanity : 100), 0) / villagers.length)
      : 0

    this.el.invocations.textContent = `${god.credits} / ${god.cap}`
    this.el.influence.textContent = String(god.tree.influence)
    this.tree.update(god.tree.influence, god.tree.unlocked, god.tree.lastInfluence)
    this.el.faithful.textContent = villagers.length ? `${faithful} of ${villagers.length}${cults > 1 ? ` · ${cults} cults` : ''}` : 'no one left'
    this.el.resolve.textContent = villagers.length ? `${sane}%` : '—'
    this.el.resolveFill.style.width = `${sane}%`

    const p = god.summonProgress
    const live = god.demons.find((d) => d.alive)
    let ritual = 'none begun'
    let percent = 0
    if (live) { ritual = 'complete'; percent = 100 }
    else if (god.demonSummonCredits > 0) { ritual = 'ready'; percent = 100 }
    else if (p) {
      ritual = p.phase === 'travelling' ? `gathering, ${p.gathered}/${p.required}` : `recruiting, ${p.gathered}/${p.required}`
      percent = Math.max(0, Math.min(100, p.percent))
    }
    this.el.ritual.textContent = ritual
    this.el.ritualFill.style.width = `${percent}%`
    this.updateInvestigator(inv)
    this.el.entity.textContent = live ? live.name : god.demonSummonCredits > 0 ? 'can be called' : god.demons.length ? 'destroyed' : 'none'
  }

  // The suspicion bar: how much of a case the investigator has, and when they give up.
  private updateInvestigator(inv?: InvestigatorInfo): void {
    // nothing to show until an investigator has come
    const none = !inv || ('none' in inv && inv.arrivals === 0)
    const section = this.root.querySelector<HTMLElement>('.eh-inv')
    if (section) section.hidden = none
    if (none) return
    let label = 'Investigator', value = 'none yet', pct = 0, note = '', danger = false
    if (inv && 'name' in inv) {
      label = inv.name
      value = inv.leaving ? 'leaving' : `${inv.suspicion}% suspicious`
      pct = inv.suspicion
      danger = pct >= 60
      note = inv.leaving ? 'Found nothing. They are leaving the village.'
        : inv.party ? `Friends and colleagues of the late ${inv.predecessorName}, come together. They give up in ${inv.daysLeft.toFixed(1)} days if nothing is found.`
        : inv.predecessorName ? `${inv.relation ? inv.relation.replace(/^an? /, '') : 'a friend'} of the late ${inv.predecessorName}. Gives up in ${inv.daysLeft.toFixed(1)} days if nothing is found.`
        : `Gives up in ${inv.daysLeft.toFixed(1)} days if nothing is found.`
    } else if (inv && 'pending' in inv) {
      value = 'another is coming'
      note = 'Word of the death has reached someone who knew them.'
    } else if (inv && inv.arrivals > 0) {
      value = 'gone'
      note = 'No one is watching the village now.'
    } else {
      note = 'Someone will come if the village starts to look wrong.'
    }
    this.el.invLabel.textContent = label
    this.el.invValue.textContent = value
    this.el.invFill.style.width = `${pct}%`
    this.el.invFill.parentElement?.classList.toggle('eh-danger', danger)
    this.el.invNote.textContent = inv && 'name' in inv && inv.note ? `“${inv.note}” ${note}` : note
  }

  destroy(): void { this.root.remove(); this.tree.destroy() }
}

// One short card the first time a new Entity village starts.
export function showEntityIntro(onBegin?: () => void): void {
  const card = document.createElement('div')
  card.id = 'entity-intro'
  card.setAttribute('role', 'dialog')
  card.innerHTML = `
    <div class="ei-card">
      <h2>You are not one of them</h2>
      <p>The villagers do not know you are here. They only know that something is listening.</p>
      <p>Each prayer aimed your way becomes an invocation. Spend them to whisper, bless, heal, smite or walk among them. Watch the cult grow, and decide what it is worth to you.</p>
      <p class="ei-hint">Your powers are in the sidebar, under <i>Deity abilities</i> and <i>Entity summon</i>.</p>
      <button type="button">Begin</button>
    </div>`
  document.body.appendChild(card)
  let began = false
  const close = (): void => {
    card.classList.add('ei-leaving'); window.setTimeout(() => card.remove(), 260)
    if (!began) { began = true; onBegin?.() }
  }
  card.querySelector('button')?.addEventListener('click', close)
  card.querySelector('button')?.focus()
}
