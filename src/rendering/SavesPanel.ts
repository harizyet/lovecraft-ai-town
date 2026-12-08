import { backend, LOAD_KEY, SaveListing } from '@/persistence/BackendClient'

// Options → Save and Options → Load. Nothing is saved unless asked: Save writes the village under a name
// (default: the date and time) to the save service; Load lists every save and starts the village from the
// one picked. Also shows the banner when the village reaches its end.

const BTN = 'padding:5px 12px;cursor:pointer;border:1px solid #8a6f36;border-radius:3px;background:#3c4a58;color:#fff;font-size:13px;'
const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!))
const pad = (n: number): string => String(n).padStart(2, '0')
const stamp = (d = new Date()): string =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`

type Mode = 'save' | 'load'

export class SavesPanel {
  private backdrop: HTMLDivElement
  private card: HTMLDivElement
  private title: HTMLElement
  private body: HTMLDivElement
  private status: HTMLDivElement
  private banner: HTMLDivElement
  private mode: Mode = 'save'
  private busy = false

  constructor() {
    this.backdrop = document.createElement('div')
    this.backdrop.style.cssText = 'position:fixed;inset:0;display:none;align-items:center;justify-content:center;background:rgba(8,6,4,0.6);z-index:2100;padding:16px;box-sizing:border-box;'
    this.card = document.createElement('div')
    this.card.id = 'saves-panel'
    this.card.setAttribute('role', 'dialog')
    this.card.setAttribute('aria-modal', 'true')
    this.card.style.cssText = 'width:min(560px,100%);max-height:calc(100dvh - 32px);overflow-y:auto;padding:18px 22px 16px;box-sizing:border-box;color:#fff;'
    this.card.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
        <h3 id="saves-title" style="margin:0;font-size:22px;"></h3>
        <button id="saves-close" aria-label="Close" style="border:0;background:transparent;color:inherit;font-size:22px;line-height:1;cursor:pointer;padding:4px 8px;">×</button>
      </div>
      <div id="saves-body"></div>
      <div id="saves-status" aria-live="polite" style="min-height:16px;margin-top:8px;font-size:12px;color:#90caf9;"></div>`
    this.backdrop.appendChild(this.card)
    document.body.appendChild(this.backdrop)
    this.title = this.card.querySelector('#saves-title') as HTMLElement
    this.body = this.card.querySelector('#saves-body') as HTMLDivElement
    this.status = this.card.querySelector('#saves-status') as HTMLDivElement

    this.banner = document.createElement('div')
    this.banner.setAttribute('role', 'status')
    this.banner.style.cssText = 'position:fixed;left:50%;top:12px;transform:translateX(-50%);z-index:2050;display:none;max-width:min(560px,calc(100vw - 24px));padding:10px 16px;background:#2a1414;border:1px solid #8a2a2a;border-radius:4px;color:#f3dcdc;font-size:14px;text-align:center;box-shadow:0 2px 12px rgba(0,0,0,.5);'
    document.body.appendChild(this.banner)

    this.card.querySelector('#saves-close')?.addEventListener('click', () => this.close())
    this.backdrop.addEventListener('pointerdown', (e) => { if (e.target === this.backdrop) this.close() })
    window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && this.isOpen()) { e.stopPropagation(); this.close() } }, true)
    window.addEventListener('open-saves', (e) => this.open((e as CustomEvent<{ mode?: Mode }>).detail?.mode ?? 'save'))
    window.addEventListener('village-save-result', (event) => {
      const d = (event as CustomEvent<{ ok: boolean }>).detail
      this.busy = false
      this.say(d.ok ? 'Saved.' : 'The save service did not take the village.', !d.ok)
      this.setSaveDisabled(false)
    })
    window.addEventListener('village-ending', (event) => this.showEnding((event as CustomEvent<{ title: string; day: number }>).detail))
  }

  private isOpen(): boolean { return this.backdrop.style.display !== 'none' }
  private close(): void { this.backdrop.style.display = 'none' }

  private open(mode: Mode): void {
    this.mode = mode
    this.title.textContent = mode === 'save' ? 'Save village' : 'Load village'
    this.card.setAttribute('aria-label', this.title.textContent)
    this.status.textContent = ''
    this.backdrop.style.display = 'flex'
    if (!backend.available) {
      this.body.innerHTML = '<p style="font-size:13px;opacity:.8;">No save service is reachable, so the village cannot be saved or loaded here. It is still kept in this browser between visits.</p>'
      return
    }
    if (mode === 'save') this.renderSave()
    else void this.renderLoad()
  }

  private say(text: string, bad = false): void {
    this.status.textContent = text
    this.status.style.color = bad ? '#ef9a9a' : '#90caf9'
  }

  private setSaveDisabled(on: boolean): void {
    const b = this.body.querySelector<HTMLButtonElement>('#saves-do')
    if (b) b.disabled = on
  }

  // ---- Save ------------------------------------------------------------------------------------
  private renderSave(): void {
    this.body.innerHTML = `
      <label style="display:block;font-size:13px;margin-bottom:6px;">Name this save</label>
      <input id="saves-name" type="text" maxlength="100" style="width:100%;box-sizing:border-box;padding:6px 8px;background:#1c160e;color:#fff;border:1px solid #8a6f36;border-radius:3px;font-size:14px;">
      <div style="margin-top:10px;display:flex;gap:8px;">
        <button id="saves-do" style="${BTN}background:#6d5d32;">Save</button>
        <button id="saves-cancel" style="${BTN}">Cancel</button>
      </div>
      <p style="margin:10px 0 0;font-size:12px;opacity:.7;">Saves the whole village and its chronicle to the save service. Nothing is saved automatically.</p>`
    const input = this.body.querySelector('#saves-name') as HTMLInputElement
    input.value = stamp()
    const run = (): void => {
      if (this.busy) return
      this.busy = true
      this.setSaveDisabled(true)
      this.say('Saving…')
      const name = input.value.trim() || stamp()
      window.dispatchEvent(new CustomEvent('village-save-now', { detail: { label: name } }))
    }
    this.body.querySelector('#saves-do')?.addEventListener('click', run)
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') run() })
    this.body.querySelector('#saves-cancel')?.addEventListener('click', () => this.close())
    input.focus(); input.select()
  }

  // ---- Load ------------------------------------------------------------------------------------
  private async renderLoad(): Promise<void> {
    this.body.innerHTML = '<p style="font-size:13px;opacity:.7;">Loading the list…</p>'
    const saves = await backend.listAllSaves()
    if (saves === null) { this.body.innerHTML = '<p style="font-size:13px;color:#ef9a9a;">Could not reach the save service.</p>'; return }
    if (saves.length === 0) { this.body.innerHTML = '<p style="font-size:13px;opacity:.7;">No saves yet. Use Options → Save.</p>'; return }
    this.body.innerHTML = saves.map((s) => this.row(s)).join('') +
      '<p style="margin:10px 0 0;font-size:12px;opacity:.7;">Loading replaces the village in this page with the chosen save. Save first if you want to keep where you are.</p>'
    this.body.querySelectorAll<HTMLButtonElement>('[data-load]').forEach((b) => b.addEventListener('click', () => {
      const s = saves.find((x) => x.id === b.dataset.load)!
      this.load(s)
    }))
    this.body.querySelectorAll<HTMLButtonElement>('[data-delete]').forEach((b) => b.addEventListener('click', async () => {
      if (!window.confirm('Delete this save permanently?')) return
      await backend.deleteSave(b.dataset.delete!)
      void this.renderLoad()
    }))
  }

  private row(s: SaveListing): string {
    const name = s.label || stamp(new Date(s.created_at * 1000))
    return `
      <div style="display:flex;align-items:center;gap:8px;padding:7px 0;border-top:1px solid rgba(255,255,255,.12);font-size:13px;">
        <div style="flex:1;min-width:0;">
          <div style="overflow-wrap:anywhere;"><b>${esc(name)}</b></div>
          <div style="opacity:.65;font-size:12px;">${esc(stamp(new Date(s.created_at * 1000)))} · day ${s.day} · ${s.living ?? '?'} living, ${s.dead ?? '?'} dead · ${s.chronicle_count} chronicle entries · ${(s.stored_size / 1024).toFixed(0)} KB</div>
        </div>
        <button data-load="${s.id}" style="${BTN}background:#6d5d32;">Load</button>
        <button data-delete="${s.id}" aria-label="Delete save" style="${BTN}background:#6b2a2a;">✕</button>
      </div>`
  }

  private load(s: SaveListing): void {
    if (!window.confirm(`Load "${s.label || stamp(new Date(s.created_at * 1000))}"? The village in this page will be replaced.`)) return
    try { sessionStorage.setItem(LOAD_KEY, JSON.stringify({ id: s.id, run: s.run_id })) } catch { this.say('Could not start the load (browser storage blocked).', true); return }
    window.dispatchEvent(new CustomEvent('village-reload-from-save'))
    this.say('Loading…')
    window.location.reload()
  }

  // ---- ending ----------------------------------------------------------------------------------
  private showEnding(e: { title: string; day: number }): void {
    this.banner.style.display = 'block'
    this.banner.innerHTML = `<strong>${esc(e.title)}</strong>: the village ended on day ${e.day} and is paused.<br><span style="font-size:12px;opacity:.8;">Nothing is saved automatically. Use Options → Save to keep this ending.</span>`
  }
}
