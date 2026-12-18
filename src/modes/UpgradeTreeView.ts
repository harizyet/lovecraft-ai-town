import { BRANCHES, TREE, TreeNode, nodeStatus, node } from '@/modes/UpgradeTree'

// The upgrade tree window (Cosmic Entity mode). Nodes are grouped by branch, each shows its cost and state,
// and a click buys it when it is available. It redraws only when Influence or the unlocked set changes.

const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string))

export class UpgradeTreeView {
  private root: HTMLElement
  private body: HTMLElement
  private influence = 0
  private unlocked: string[] = []
  private drawn = ''
  private lastEarned?: string

  constructor() {
    this.root = document.createElement('div')
    this.root.id = 'upgrade-tree'
    this.root.hidden = true
    this.root.setAttribute('role', 'dialog')
    this.root.setAttribute('aria-label', 'Upgrade tree')
    this.root.innerHTML = `
      <div class="ut-card">
        <div class="ut-head">
          <h2>What you can do</h2>
          <div class="ut-wallet"><span>Influence</span> <b data-k="influence">0</b></div>
          <button class="ut-close" type="button" aria-label="Close">×</button>
        </div>
        <p class="ut-sub">Influence is earned from what the cult does in the village: new members, conversions, shrines and sacrifices. Invocations are still spent each time you use a power.</p>
        <div class="ut-earned" data-k="earned"></div>
        <div class="ut-status" role="status" aria-live="polite"></div>
        <div class="ut-branches"></div>
      </div>`
    document.body.appendChild(this.root)
    this.body = this.root.querySelector('.ut-branches')!
    this.root.querySelector('.ut-close')?.addEventListener('click', () => this.close())
    this.root.addEventListener('pointerdown', (e) => { if (e.target === this.root) this.close() })
    window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !this.root.hidden) { e.stopPropagation(); this.close() } }, true)
    this.body.addEventListener('click', (e) => {
      const b = e.target instanceof Element ? e.target.closest<HTMLButtonElement>('[data-node]') : null
      if (!b || b.disabled) return
      window.dispatchEvent(new CustomEvent('entity-unlock', { detail: { id: b.dataset.node } }))
    })
    window.addEventListener('entity-unlock-result', (e) => {
      const r = (e as CustomEvent<{ success: boolean; message: string }>).detail
      const el = this.root.querySelector<HTMLElement>('.ut-status')!
      el.textContent = r.message
      el.className = `ut-status ${r.success ? 'ut-ok' : 'ut-bad'}`
    })
    window.addEventListener('open-upgrade-tree', () => this.open())
  }

  open(): void { this.root.hidden = false; this.root.querySelector<HTMLButtonElement>('.ut-close')?.focus() }
  close(): void { this.root.hidden = true }
  destroy(): void { this.root.remove() }

  update(influence: number, unlocked: string[], lastEarned?: string): void {
    this.influence = influence
    this.unlocked = unlocked
    this.lastEarned = lastEarned
    const sig = `${influence}|${unlocked.join(',')}`
    this.root.querySelector<HTMLElement>('[data-k="influence"]')!.textContent = String(influence)
    this.root.querySelector<HTMLElement>('[data-k="earned"]')!.textContent = lastEarned ? `Latest: ${lastEarned}` : ''
    if (sig === this.drawn) return
    this.drawn = sig
    this.render()
  }

  private nodeHtml(n: TreeNode): string {
    const st = nodeStatus(n, this.unlocked, this.influence)
    const need = n.requires.map((r) => node(r)?.name ?? r).join(' + ')
    const tag = st === 'unlocked' ? 'Unlocked' : st === 'locked' ? `Needs ${esc(need)}` : `${n.cost} Influence`
    return `<button type="button" class="ut-node ut-${st}" data-node="${n.id}" ${st === 'available' ? '' : 'disabled'} aria-label="${esc(n.name)}: ${esc(tag)}">
      <span class="ut-name">${esc(n.name)}</span>
      <span class="ut-blurb">${esc(n.blurb)}</span>
      <span class="ut-cost">${esc(tag)}</span>
    </button>`
  }

  private render(): void {
    const start = `<div class="ut-branch"><h3>Already yours</h3><p>Whisper a rumour to one villager, and plant a dream.</p></div>`
    this.body.innerHTML = start + BRANCHES.map((b) => `
      <div class="ut-branch">
        <h3>${b.id}</h3><p>${esc(b.blurb)}</p>
        ${TREE.filter((n) => n.branch === b.id).map((n) => this.nodeHtml(n)).join('')}
      </div>`).join('')
  }
}
