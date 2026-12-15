import { StoryMoment } from '@/types'
import { CHRONICLE_ILLUSTRATION_EVENT, chronicleImages } from './ChronicleImages'
import { getActiveRenderer } from './Renderer'

export class StoryLogPanel {
  private container: HTMLDivElement
  private list: HTMLDivElement
  private visible = false
  private lastMoments: StoryMoment[] = []

  constructor() {
    this.container = document.createElement('div')
    this.container.id = 'story-log-panel'
    this.container.setAttribute('role', 'dialog')
    this.container.setAttribute('aria-label', 'Village chronicle archive')
    this.container.style.cssText = `
      position: fixed;
      top: 50%;
      left: 50%;
      transform: translate(-50%, -50%);
      width: min(680px, calc(100vw - 32px));
      max-height: min(78vh, 720px);
      display: none;
      flex-direction: column;
      background: rgba(8, 10, 8, 0.97);
      color: #d8d2c0;
      border: 2px solid #5a6b4f;
      border-radius: 4px;
      box-shadow: 0 10px 48px rgba(0, 0, 0, 0.85);
      font-family: Georgia, 'Times New Roman', serif;
      font-size: 13px;
      overflow: hidden;
      z-index: 1240;
      pointer-events: auto;
    `
    this.container.innerHTML = `
      <div style="padding:12px 16px;background:rgba(40,48,32,.7);border-bottom:1px solid #5a6b4f;display:flex;justify-content:space-between;align-items:center;gap:12px;">
        <div>
          <div style="color:#c9c19a;font-size:16px;font-weight:bold;letter-spacing:.5px;font-style:italic;">The Village Chronicle</div>
          <div id="story-log-count" style="color:#8b9178;font-size:10px;margin-top:3px;font-family:'Consolas','Monaco',monospace;"></div>
        </div>
        <button id="story-log-close" aria-label="Close chronicle" style="border:0;border-radius:4px;background:#31392a;color:#d8d2c0;cursor:pointer;padding:6px 10px;font:inherit;">Close</button>
      </div>
      <div id="story-log-list" style="padding:16px 18px;overflow-y:auto;min-height:0;flex:1;line-height:1.6;"></div>
    `
    this.list = this.container.querySelector<HTMLDivElement>('#story-log-list')!
    this.container.querySelector<HTMLButtonElement>('#story-log-close')!.addEventListener('click', () => this.hide())
    window.addEventListener('debug-toggle-story-log', () => this.toggle())
    window.addEventListener('show-story', (event) => {
      const { id, paper } = (event as CustomEvent<{ id: string; paper: boolean }>).detail
      if (paper) return
      this.show()
      this.list.querySelector(`[data-moment="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'start' })
    })
    this.list.addEventListener('click', (event) => {
      const button = (event.target as HTMLElement).closest<HTMLElement>('[data-retry-picture]')
      if (button?.dataset.retryPicture) window.dispatchEvent(new CustomEvent('debug-retry-illustration', { detail: { id: button.dataset.retryPicture } }))
    })
    window.addEventListener(CHRONICLE_ILLUSTRATION_EVENT, () => { if (this.visible) this.render(this.lastMoments) })
    document.body.appendChild(this.container)
  }

  public update(moments: StoryMoment[]): void {
    moments = moments.filter((m) => (m.format ?? 'chronicle') === 'chronicle')
    this.lastMoments = moments
    // the entries carry pictures now: only redraw when something about them changed
    const sig = moments.map((m) => `${m.id}:${m.status}:${m.illustration?.status ?? ''}`).join('|')
    if (this.visible && sig !== this.renderedSig) this.render(moments)
  }

  private toggle(): void {
    if (this.visible) this.hide()
    else this.show()
  }

  private show(): void {
    this.visible = true
    this.container.style.display = 'flex'
    this.render(this.lastMoments)
  }

  private hide(): void {
    this.visible = false
    this.container.style.display = 'none'
  }

  private renderedSig = ''

  private render(moments: StoryMoment[]): void {
    this.renderedSig = moments.map((m) => `${m.id}:${m.status}:${m.illustration?.status ?? ''}`).join('|')
    const readyMoments = moments.filter((moment) => moment.status === 'ready')
    const count = this.container.querySelector<HTMLElement>('#story-log-count')
    if (count) count.textContent = `${readyMoments.length} ${readyMoments.length === 1 ? 'entry' : 'entries'} recorded`

    this.list.innerHTML = readyMoments.length
      ? readyMoments.map((moment) => `
        <div data-moment="${this.escapeHtml(moment.id)}" style="padding:10px 0;border-bottom:1px solid #2a3222;">
          <div style="display:flex;justify-content:space-between;align-items:baseline;gap:10px;margin-bottom:1px;">
            <span style="color:#c9c19a;font-weight:bold;font-style:italic;">${this.escapeHtml(moment.headline || moment.title)}</span>
            <span style="color:#6f7a5f;font-size:10px;font-family:'Consolas','Monaco',monospace;white-space:nowrap;">minute ${moment.createdAtMinute}</span>
          </div>
          <div style="color:#6f7a5f;font-size:10px;font-family:'Consolas','Monaco',monospace;margin-bottom:5px;">${this.escapeHtml(moment.kind)} -- ${this.escapeHtml(moment.title)}</div>
          ${this.renderFigure(moment)}
          ${this.renderParagraphs(moment.narrative)}
        </div>
      `).join('')
      : '<div style="color:#555;text-align:center;padding:30px 0;">No stories have been chronicled yet.</div>'
  }

  private renderFigure(moment: StoryMoment): string {
    const ill = moment.illustration
    const src = chronicleImages.get(moment.id)
    if (ill?.status === 'pending') return `<div style="margin:8px 0 4px;font-style:italic;font-size:11px;color:#8b8466;">The photographer is developing the plate…</div>`
    if (!ill || ill.status !== 'ready' || !src) {
      // no picture: say so, and let the player ask for one (the 3D view is what takes them)
      if (getActiveRenderer() !== '3d') return ''
      const why = ill?.reason ? ` (${this.escapeHtml(ill.reason)})` : ''
      return `<div style="margin:8px 0 4px;font-size:11px;color:#8b8466;">No picture was taken for this story${why}. <button data-retry-picture="${this.escapeHtml(moment.id)}" style="margin-left:6px;padding:2px 10px;cursor:pointer;border:1px solid #5a6b4f;border-radius:3px;background:#2a3222;color:#d8d2c0;font:inherit;">Take picture</button></div>`
    }
    return `<figure style="margin:8px 0 4px;"><img alt="${this.escapeHtml(ill.caption)}" src="${src}" style="display:block;width:100%;max-width:440px;height:auto;border:1px solid #5a4a30;box-shadow:0 2px 8px rgba(0,0,0,.55);"><figcaption style="margin-top:4px;font-style:italic;font-size:11px;color:#a89f82;max-width:440px;">${this.escapeHtml(ill.caption)}</figcaption>${getActiveRenderer() === '3d' ? `<button data-retry-picture="${this.escapeHtml(moment.id)}" style="margin-top:4px;padding:2px 10px;cursor:pointer;border:1px solid #5a6b4f;border-radius:3px;background:#2a3222;color:#d8d2c0;font:11px inherit;">Retake picture</button>` : ''}</figure>`
  }

  private renderParagraphs(narrative: string): string {
    return narrative
      .split(/\n{2,}/)
      .map((paragraph) => paragraph.trim())
      .filter(Boolean)
      .map((paragraph) => `<div style="text-indent:1.4em;margin-top:8px;">${this.escapeHtml(paragraph)}</div>`)
      .join('')
  }

  private escapeHtml(value: string): string {
    return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#039;')
  }
}
