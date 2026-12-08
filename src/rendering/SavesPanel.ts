import { backend, SaveInfo } from '@/persistence/BackendClient'

// The saves dialog: opened from Options → Saves (or by dispatching `open-saves`). Lists the run's saves on
// the save service, saves the village on demand, rolls it back to an earlier save, and exports the story.
// Also shows the banner when the village reaches its end.

const BTN = 'padding:4px 10px;cursor:pointer;border:1px solid #8a6f36;border-radius:3px;background:#3c4a58;color:#fff;font-size:12px;'

export function openSaves(): void {
  window.dispatchEvent(new CustomEvent('open-saves'))
}

const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!))

export class SavesPanel {
  private backdrop: HTMLDivElement
  private card: HTMLDivElement
  private list: HTMLDivElement
  private status: HTMLDivElement
  private head: HTMLDivElement
  private banner: HTMLDivElement

  constructor() {
    this.backdrop = document.createElement('div')
    this.backdrop.style.cssText = 'position:fixed;inset:0;display:none;align-items:center;justify-content:center;background:rgba(8,6,4,0.6);z-index:2100;padding:16px;box-sizing:border-box;'
    this.card = document.createElement('div')
    this.card.id = 'saves-panel'
    this.card.setAttribute('role', 'dialog')
    this.card.setAttribute('aria-modal', 'true')
    this.card.setAttribute('aria-label', 'Saves')
    this.card.style.cssText = 'width:min(560px,100%);max-height:calc(100dvh - 32px);overflow-y:auto;padding:18px 22px 16px;box-sizing:border-box;color:#fff;'
    this.card.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
        <h3 style="margin:0;font-size:22px;">Saves</h3>
        <button id="saves-close" aria-label="Close saves" style="border:0;background:transparent;color:inherit;font-size:22px;line-height:1;cursor:pointer;padding:4px 8px;">×</button>
      </div>
      <div id="saves-head" style="font-size:13px;opacity:0.85;margin-bottom:10px;"></div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:6px;">
        <button id="saves-now" style="${BTN}background:#6d5d32;">Save now…</button>
        <a id="saves-chronicle" target="_blank" rel="noopener" style="${BTN}text-decoration:none;display:inline-block;">Download chronicle (.md)</a>
      </div>
      <div id="saves-status" aria-live="polite" style="min-height:14px;font-size:12px;color:#90caf9;margin-bottom:6px;"></div>
      <div id="saves-list"></div>
      <p style="margin:10px 0 0;font-size:12px;opacity:0.7;">The village saves itself every 20 seconds and keeps a checkpoint for each day. Restoring rolls the village, and its chronicle, back to that moment; the later saves stay listed.</p>
    `
    this.backdrop.appendChild(this.card)
    document.body.appendChild(this.backdrop)
    this.list = this.card.querySelector('#saves-list') as HTMLDivElement
    this.status = this.card.querySelector('#saves-status') as HTMLDivElement
    this.head = this.card.querySelector('#saves-head') as HTMLDivElement

    this.banner = document.createElement('div')
    this.banner.setAttribute('role', 'status')
    this.banner.style.cssText = 'position:fixed;left:50%;top:12px;transform:translateX(-50%);z-index:2050;display:none;max-width:min(560px,calc(100vw - 24px));padding:10px 16px;background:#2a1414;border:1px solid #8a2a2a;border-radius:4px;color:#f3dcdc;font-size:14px;text-align:center;box-shadow:0 2px 12px rgba(0,0,0,.5);'
    document.body.appendChild(this.banner)

    this.card.querySelector('#saves-close')?.addEventListener('click', () => this.close())
    this.backdrop.addEventListener('pointerdown', (e) => { if (e.target === this.backdrop) this.close() })
    window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && this.isOpen()) { e.stopPropagation(); this.close() } }, true)
    window.addEventListener('open-saves', () => this.open())
    this.card.querySelector('#saves-now')?.addEventListener('click', () => {
      const label = window.prompt('Name this save (optional):', '')
      if (label === null) return
      this.say('Saving…')
      window.dispatchEvent(new CustomEvent('village-save-now', { detail: { label } }))
    })
    window.addEventListener('village-save-result', (event) => {
      const ok = (event as CustomEvent<{ ok: boolean }>).detail.ok
      this.say(ok ? 'Saved.' : 'The save service did not take the village.', !ok)
      if (ok && this.isOpen()) void this.refresh()
    })
    window.addEventListener('village-ending', (event) => this.showEnding((event as CustomEvent<{ title: string; day: number; saved?: boolean }>).detail))
  }

  private isOpen(): boolean { return this.backdrop.style.display !== 'none' }

  open(): void {
    this.backdrop.style.display = 'flex'
    void this.refresh()
  }

  close(): void { this.backdrop.style.display = 'none' }

  private say(text: string, bad = false): void {
    this.status.textContent = text
    this.status.style.color = bad ? '#ef9a9a' : '#90caf9'
  }

  private showEnding(e: { title: string; day: number; saved?: boolean }): void {
    this.banner.style.display = 'block'
    this.banner.innerHTML = `<strong>${esc(e.title)}</strong> — the village ended on day ${e.day}.<br><span style="font-size:12px;opacity:.8;">${
      backend.available ? (e.saved ? 'Final state and chronicle saved.' : 'Saving the final chronicle…') : 'No save service reachable: the ending is only in this browser.'
    } Resume play to carry on, or open Options → Saves to roll back.</span>`
  }

  private async refresh(): Promise<void> {
    const chron = this.card.querySelector('#saves-chronicle') as HTMLAnchorElement
    if (!backend.available) {
      this.head.textContent = 'No save service reachable. The village is kept in this browser only (limited space).'
      this.list.innerHTML = ''
      chron.style.display = 'none'
      return
    }
    chron.style.display = ''
    chron.href = backend.chronicleUrl() ?? '#'
    const [run, saves] = await Promise.all([backend.run(), backend.listSaves()])
    if (run) {
      const ended = run.status === 'ended' ? ` · <b style="color:#ef9a9a">ended: ${esc(run.ending_title || run.ending_kind || '')} (day ${run.ending_day})</b>` : ''
      this.head.innerHTML = `Run <b>${esc(run.name)}</b> · day ${run.day} · ${run.living ?? '?'} living, ${run.dead ?? '?'} dead · ${run.chronicle_count} chronicle entries · ${(run.stored_bytes / 1048576).toFixed(1)} MB stored${ended}`
    }
    this.renderList(saves ?? [])
  }

  private renderList(saves: SaveInfo[]): void {
    if (saves.length === 0) { this.list.innerHTML = '<p style="opacity:.7;font-size:13px;">No saves yet.</p>'; return }
    this.list.innerHTML = saves.map((s) => `
      <div style="display:flex;align-items:center;gap:8px;padding:6px 0;border-top:1px solid rgba(255,255,255,.12);font-size:13px;">
        <div style="flex:1;min-width:0;">
          <div><b>Day ${s.day}</b> · ${esc(s.kind)}${s.label ? ` · ${esc(s.label)}` : ''}</div>
          <div style="opacity:.65;font-size:12px;">${new Date(s.created_at * 1000).toLocaleString()} · ${s.living ?? '?'} living · ${s.chronicle_count} entries · ${(s.stored_size / 1024).toFixed(0)} KB</div>
        </div>
        <button data-restore="${s.id}" style="${BTN}">Restore</button>
        <a href="${backend.downloadUrl(s.id)}" style="${BTN}text-decoration:none;">⬇</a>
        <button data-delete="${s.id}" style="${BTN}background:#6b2a2a;">✕</button>
      </div>`).join('')
    this.list.querySelectorAll<HTMLButtonElement>('[data-restore]').forEach((b) => b.addEventListener('click', () => void this.restore(b.dataset.restore!)))
    this.list.querySelectorAll<HTMLButtonElement>('[data-delete]').forEach((b) => b.addEventListener('click', async () => {
      if (!window.confirm('Delete this save?')) return
      await backend.deleteSave(b.dataset.delete!)
      void this.refresh()
    }))
  }

  private async restore(id: string): Promise<void> {
    if (!window.confirm('Roll the village back to this save? Everything since then is set aside (it stays in the save list).')) return
    this.say('Restoring…')
    window.dispatchEvent(new CustomEvent('village-reload-from-save'))
    const info = await backend.restore(id)
    if (!info) { this.say('Could not restore that save.', true); return }
    window.location.reload()
  }
}
