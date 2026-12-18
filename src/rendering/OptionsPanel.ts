import { audio } from '@/audio/AudioManager'
import { AUTOSAVE_MINUTES, autoSaveSetting, setAutoSaveSetting } from '@/persistence/autoSave'
import { getActiveRenderer, switchRenderer, RendererKind } from './Renderer'

// The options screen: a dialog over the map, opened from the Options button in the simulation
// controls (or by dispatching `open-options`). Sound lives here rather than among the
// simulation controls. Closes with its button, Escape, or a click outside the card.

export function openOptions(): void {
  window.dispatchEvent(new CustomEvent('open-options'))
}

export class OptionsPanel {
  private backdrop: HTMLDivElement
  private card: HTMLDivElement
  private muteBtn: HTMLButtonElement
  private music: HTMLInputElement
  private sfx: HTMLInputElement
  private musicValue: HTMLElement
  private sfxValue: HTMLElement
  private lastFocus: Element | null = null

  constructor() {
    this.backdrop = document.createElement('div')
    this.backdrop.id = 'options-backdrop'
    this.backdrop.style.cssText = `
      position: fixed; inset: 0; display: none; align-items: center; justify-content: center;
      background: rgba(8, 6, 4, 0.6); z-index: 2100; padding: 16px; box-sizing: border-box;
    `
    this.card = document.createElement('div')
    this.card.id = 'options-panel'
    this.card.setAttribute('role', 'dialog')
    this.card.setAttribute('aria-modal', 'true')
    this.card.setAttribute('aria-label', 'Options')
    this.card.style.cssText = `
      width: min(420px, 100%); max-height: calc(100dvh - 32px); overflow-y: auto;
      padding: 18px 22px 16px; box-sizing: border-box; color: #fff;
    `
    this.card.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
        <h3 style="margin:0;font-size:22px;">Options</h3>
        <button id="options-close" data-sfx="close" aria-label="Close options" style="border:0;background:transparent;color:inherit;font-size:22px;line-height:1;cursor:pointer;padding:4px 8px;">×</button>
      </div>
      <h4 style="margin:6px 0 10px;font-size:15px;">Graphics</h4>
      <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:6px;">
        <span>View</span>
        <span role="group" aria-label="View" style="display:inline-flex;">
          <button id="options-view-3d" data-view="3d" style="padding:5px 18px;cursor:pointer;border:1px solid #8a6f36;border-radius:3px 0 0 3px;min-width:64px;">3D</button>
          <button id="options-view-2d" data-view="2d" style="padding:5px 18px;cursor:pointer;border:1px solid #8a6f36;border-left:0;border-radius:0 3px 3px 0;min-width:64px;">2D</button>
        </span>
      </div>
      <p style="margin:0 0 16px;font-size:12px;opacity:0.7;">Switching reloads the page. Your village is kept.</p>
      <h4 style="margin:6px 0 10px;font-size:15px;">Sound</h4>
      <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:14px;">
        <span>Sound</span>
        <button id="options-mute" data-self-sound aria-pressed="false" style="padding:5px 16px;cursor:pointer;border:1px solid #8a6f36;border-radius:3px;background:#6d5d32;color:#fff;min-width:84px;"></button>
      </div>
      <label style="display:grid;grid-template-columns:76px 1fr 40px;align-items:center;gap:10px;margin-bottom:10px;">
        <span>Music</span>
        <input id="options-music" data-self-sound type="range" min="0" max="100" step="1" aria-label="Music volume">
        <span id="options-music-value" style="text-align:right;"></span>
      </label>
      <label style="display:grid;grid-template-columns:76px 1fr 40px;align-items:center;gap:10px;margin-bottom:6px;">
        <span>Effects</span>
        <input id="options-sfx" data-self-sound type="range" min="0" max="100" step="1" aria-label="Effects volume">
        <span id="options-sfx-value" style="text-align:right;"></span>
      </label>
      <p style="margin:12px 0 0;font-size:12px;opacity:0.7;">Press M at any time to mute or unmute. Your choices are remembered.</p>
      <h4 style="margin:18px 0 10px;font-size:15px;">Saves</h4>
      <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:10px;">
        <label style="display:flex;align-items:center;gap:8px;cursor:pointer;"><input id="options-autosave" type="checkbox"> Autosave</label>
        <label style="font-size:13px;">every
          <select id="options-autosave-minutes" style="padding:3px 6px;background:#1c160e;color:#fff;border:1px solid #8a6f36;border-radius:3px;">
            ${AUTOSAVE_MINUTES.map((n) => `<option value="${n}">${n} min</option>`).join('')}
          </select>
        </label>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button id="options-save" title="Save the village under a name" style="padding:5px 14px;cursor:pointer;border:1px solid #8a6f36;border-radius:3px;background:#6d5d32;color:#fff;">Save…</button>
        <button id="options-load" title="Choose a saved village to load" style="padding:5px 14px;cursor:pointer;border:1px solid #8a6f36;border-radius:3px;background:#3c4a58;color:#fff;">Load…</button>
      </div>
      <h4 style="margin:18px 0 10px;font-size:15px;">Troubleshooting</h4>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button id="options-main-menu" title="Go back to the start menu. The village is kept; choose Continue to resume it." style="padding:5px 14px;cursor:pointer;border:1px solid #8a6f36;border-radius:3px;background:#3c4a58;color:#fff;">Main menu</button>
        <button id="options-monitor" title="Open the village monitor: charts, timeline, rumours, model calls and sanity, for debugging" style="padding:5px 14px;cursor:pointer;border:1px solid #8a6f36;border-radius:3px;background:#3c4a58;color:#fff;">Monitor</button>
        <button id="options-unstick" title="Break a stuck queue: cancel waiting requests and have waiting villagers carry on by habit" style="padding:5px 14px;cursor:pointer;border:1px solid #8a6f36;border-radius:3px;background:#6b4a1d;color:#fff;">Unstick</button>
        <button id="options-refresh-agents" title="Reset every villager's schedule, location and pending model requests" style="padding:5px 14px;cursor:pointer;border:1px solid #8a6f36;border-radius:3px;background:#3c4a58;color:#fff;">Refresh Agents</button>
        <button id="options-reset-village" title="Clear the saved world, agents, rumours and events and start again" style="padding:5px 14px;cursor:pointer;border:1px solid #8a2a2a;border-radius:3px;background:#8c1c1c;color:#fff;">Reset Village State</button>
      </div>
      <div id="options-debug-status" aria-live="polite" style="min-height:14px;margin-top:6px;font-size:12px;color:#90caf9;"></div>
      <p style="margin:6px 0 0;font-size:12px;opacity:0.7;">Unstick frees villagers waiting on a stalled model. Refresh Agents resets their schedules, locations and pending requests. Neither is needed in normal play. Reset Village State permanently clears the saved world and starts a new village.</p>
    `
    this.backdrop.appendChild(this.card)
    document.body.appendChild(this.backdrop)

    this.muteBtn = this.card.querySelector('#options-mute') as HTMLButtonElement
    this.music = this.card.querySelector('#options-music') as HTMLInputElement
    this.sfx = this.card.querySelector('#options-sfx') as HTMLInputElement
    this.musicValue = this.card.querySelector('#options-music-value') as HTMLElement
    this.sfxValue = this.card.querySelector('#options-sfx-value') as HTMLElement

    for (const btn of Array.from(this.card.querySelectorAll<HTMLButtonElement>('[data-view]'))) {
      btn.addEventListener('click', () => {
        const kind = btn.dataset.view as RendererKind
        if (kind !== getActiveRenderer()) switchRenderer(kind)
      })
    }
    this.muteBtn.addEventListener('click', () => audio.setMuted(!audio.muted))
    this.music.addEventListener('input', () => audio.setMusicVolume(Number(this.music.value) / 100))
    this.sfx.addEventListener('input', () => audio.setSfxVolume(Number(this.sfx.value) / 100))
    this.sfx.addEventListener('change', () => audio.play('click'))
    const auto = this.card.querySelector('#options-autosave') as HTMLInputElement
    const every = this.card.querySelector('#options-autosave-minutes') as HTMLSelectElement
    const saveAuto = (): void => setAutoSaveSetting({ enabled: auto.checked, minutes: Number(every.value) })
    auto.addEventListener('change', saveAuto)
    every.addEventListener('change', saveAuto)
    const status = this.card.querySelector('#options-debug-status') as HTMLElement
    for (const mode of ['save', 'load'] as const) {
      this.card.querySelector(`#options-${mode}`)?.addEventListener('click', () => { this.close(); window.dispatchEvent(new CustomEvent('open-saves', { detail: { mode } })) })
    }
    this.card.querySelector('#options-monitor')?.addEventListener('click', () => { this.close(); window.dispatchEvent(new CustomEvent('open-monitor')) })
    this.card.querySelector('#options-unstick')?.addEventListener('click', () => {
      status.textContent = ''
      window.dispatchEvent(new CustomEvent('debug-unstick'))
    })
    this.card.querySelector('#options-refresh-agents')?.addEventListener('click', () => {
      status.textContent = ''
      window.dispatchEvent(new CustomEvent('debug-refresh-agents'))
    })
    this.card.querySelector('#options-main-menu')?.addEventListener('click', () => {
      const url = new URL(window.location.href)
      for (const key of ['mode', 'menu', 'capture']) url.searchParams.delete(key)
      window.location.assign(url.toString())
    })
    this.card.querySelector('#options-reset-village')?.addEventListener('click', () => {
      if (!window.confirm('Reset the entire village? This permanently clears the saved world, agents, rumours, and events.')) return
      window.dispatchEvent(new CustomEvent('debug-reset-village'))
    })
    window.addEventListener('debug-refresh-agents-result', (event) => {
      const result = (event as CustomEvent<{ success: boolean; message: string }>).detail
      status.textContent = result.message
      status.style.color = result.success ? '#90caf9' : '#ef9a9a'
    })
    this.card.querySelector('#options-close')?.addEventListener('click', () => this.close())
    this.backdrop.addEventListener('pointerdown', (e) => { if (e.target === this.backdrop) this.close() })
    window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && this.isOpen()) { e.stopPropagation(); this.close() } }, true)
    window.addEventListener('open-options', () => this.open())
    audio.onChange(() => this.sync())
    this.sync()
  }

  public isOpen(): boolean {
    return this.backdrop.style.display !== 'none'
  }

  public open(): void {
    if (this.isOpen()) return
    this.lastFocus = document.activeElement
    this.sync()
    this.backdrop.style.display = 'flex'
    ;(this.card.querySelector('#options-close') as HTMLButtonElement).focus()
  }

  public close(): void {
    this.backdrop.style.display = 'none'
    if (this.lastFocus instanceof HTMLElement) this.lastFocus.blur()
    this.lastFocus = null
  }

  private sync(): void {
    const current = getActiveRenderer()
    for (const btn of Array.from(this.card.querySelectorAll<HTMLButtonElement>('[data-view]'))) {
      const on = btn.dataset.view === current
      btn.setAttribute('aria-pressed', String(on))
      btn.style.background = on ? '#6d5d32' : '#2b2216'
      btn.style.color = on ? '#fff' : '#cdbf9b'
    }
    const setting = autoSaveSetting()
    ;(this.card.querySelector('#options-autosave') as HTMLInputElement).checked = setting.enabled
    ;(this.card.querySelector('#options-autosave-minutes') as HTMLSelectElement).value = String(setting.minutes)
    this.muteBtn.textContent = audio.muted ? 'Off' : 'On'
    this.muteBtn.setAttribute('aria-pressed', String(audio.muted))
    this.muteBtn.style.background = audio.muted ? '#555' : '#6d5d32'
    this.music.value = String(Math.round(audio.musicVolume * 100))
    this.sfx.value = String(Math.round(audio.sfxVolume * 100))
    this.musicValue.textContent = `${this.music.value}%`
    this.sfxValue.textContent = `${this.sfx.value}%`
    this.music.style.opacity = this.sfx.style.opacity = audio.muted ? '0.5' : '1'
  }
}
