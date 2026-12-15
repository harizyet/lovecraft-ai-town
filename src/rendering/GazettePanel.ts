import { StoryMoment } from '@/types'
import { CHRONICLE_ILLUSTRATION_EVENT, chronicleImages } from './ChronicleImages'

// The village newspaper, set out as a 1920s broadsheet: a masthead, then each day's edition with its news
// reports, obituaries, tabloid pieces and the column of notices. It is the village's own voice: what the village
// knows and says (the chronicle tells what is really going on).

const esc = (v: string): string => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;')

const KICKER: Record<string, string> = { news: 'Local News', digest: 'The Day\'s Talk', tabloid: 'Unconfirmed', obituary: 'Deaths', notices: 'Notices' }

export class GazettePanel {
  private container: HTMLDivElement
  private body: HTMLDivElement
  private visible = false
  private articles: StoryMoment[] = []
  private seen = new Set<string>()
  private renderedSig = ''
  private onUnread?: (n: number) => void

  constructor() {
    this.container = document.createElement('div')
    this.container.id = 'gazette-panel'
    this.container.setAttribute('role', 'dialog')
    this.container.setAttribute('aria-label', 'The Village Gazette')
    this.container.style.cssText = `
      position: fixed; top: 50%; left: 50%; transform: translate(-50%, -50%);
      width: min(900px, calc(100vw - 24px)); max-height: min(86vh, 800px);
      display: none; flex-direction: column; z-index: 1245; pointer-events: auto;
      background: #e8dfc6; color: #231d14; border: 3px double #4a3d27; box-shadow: 0 12px 52px rgba(0,0,0,.85);
      font-family: Georgia, 'Times New Roman', serif; overflow: hidden;
    `
    this.container.innerHTML = `
      <div style="padding:10px 18px 6px;border-bottom:3px double #4a3d27;text-align:center;position:relative;background:#e2d8bb;">
        <button id="gazette-close" aria-label="Close the Gazette" style="position:absolute;right:10px;top:8px;border:1px solid #4a3d27;background:#d6caa6;color:#231d14;cursor:pointer;padding:3px 10px;font:inherit;font-size:12px;">Close</button>
        <div style="font-family:'Old English Text MT','UnifrakturCook','Georgia',serif;font-size:38px;font-weight:bold;letter-spacing:1px;line-height:1.1;">The Village Gazette</div>
        <div id="gazette-sub" style="display:flex;justify-content:space-between;border-top:1px solid #4a3d27;margin-top:5px;padding-top:3px;font-size:11px;letter-spacing:.08em;text-transform:uppercase;"></div>
      </div>
      <div id="gazette-body" style="overflow-y:auto;min-height:0;flex:1;padding:6px 20px 20px;"></div>
    `
    this.body = this.container.querySelector('#gazette-body') as HTMLDivElement
    this.container.querySelector('#gazette-close')!.addEventListener('click', () => this.hide())
    window.addEventListener('show-story', (event) => {
      const { id, paper } = (event as CustomEvent<{ id: string; paper: boolean }>).detail
      if (!paper) return
      this.show()
      this.body.querySelector(`[data-moment="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'start' })
    })
    window.addEventListener('debug-toggle-gazette', () => (this.visible ? this.hide() : this.show()))
    window.addEventListener(CHRONICLE_ILLUSTRATION_EVENT, () => { if (this.visible) this.render() })
    window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && this.visible) this.hide() })
    document.body.appendChild(this.container)
  }

  public onUnreadChange(fn: (n: number) => void): void { this.onUnread = fn }

  public update(moments: StoryMoment[]): void {
    this.articles = moments.filter((m) => (m.format ?? 'chronicle') !== 'chronicle' && m.status === 'ready')
    const sig = this.articles.map((m) => `${m.id}:${m.illustration?.status ?? ''}`).join('|')
    this.onUnread?.(this.visible ? 0 : this.articles.filter((m) => !this.seen.has(m.id)).length)
    if (this.visible && sig !== this.renderedSig) this.render()
  }

  private show(): void {
    this.visible = true
    this.container.style.display = 'flex'
    this.render()
    for (const m of this.articles) this.seen.add(m.id)
    this.onUnread?.(0)
  }

  private hide(): void {
    this.visible = false
    this.container.style.display = 'none'
  }

  private render(): void {
    this.renderedSig = this.articles.map((m) => `${m.id}:${m.illustration?.status ?? ''}`).join('|')
    const sub = this.container.querySelector('#gazette-sub') as HTMLElement
    const days = [...new Set(this.articles.map((m) => m.edition ?? 1))].sort((a, b) => b - a)
    sub.innerHTML = `<span>Established with the village</span><span>${this.articles.length} ${this.articles.length === 1 ? 'item' : 'items'} printed</span><span>Price two cents</span>`
    if (!this.articles.length) {
      this.body.innerHTML = `<div style="text-align:center;padding:40px 0;font-style:italic;color:#6a5d44;">The presses are quiet. Nothing has yet been thought fit to print.</div>`
      return
    }
    this.body.innerHTML = days.map((day) => {
      const items = this.articles.filter((m) => (m.edition ?? 1) === day).sort((a, b) => this.weight(a) - this.weight(b) || b.createdAtMinute - a.createdAtMinute)
      return `<section style="margin-top:14px;">
        <div style="text-align:center;font-size:12px;letter-spacing:.2em;text-transform:uppercase;border-top:1px solid #4a3d27;border-bottom:1px solid #4a3d27;padding:3px 0;margin-bottom:10px;">Day ${day}</div>
        ${items.map((m, i) => this.renderArticle(m, i === 0)).join('')}
      </section>`
    }).join('')
  }

  // front-page order: news first, then tabloid, obituaries, notices last
  private weight(m: StoryMoment): number {
    return ({ news: 0, digest: 1, tabloid: 2, obituary: 3, notices: 4 } as Record<string, number>)[m.format ?? 'news'] ?? 4
  }

  private renderArticle(m: StoryMoment, lead: boolean): string {
    const fmt = m.format ?? 'news'
    const paragraphs = m.narrative.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean)
    const src = chronicleImages.get(m.id)
    const photo = m.illustration?.status === 'ready' && src
      ? `<figure style="margin:0 0 8px;float:right;width:44%;margin-left:12px;"><img alt="${esc(m.illustration.caption)}" src="${src}" style="display:block;width:100%;height:auto;border:1px solid #4a3d27;filter:grayscale(.2);"><figcaption style="font-size:10.5px;font-style:italic;line-height:1.3;margin-top:3px;">${esc(m.illustration.caption)}</figcaption></figure>`
      : ''
    const tabloid = fmt === 'tabloid'
    const headSize = tabloid ? (lead ? 30 : 26) : lead ? 26 : 20
    const headStyle = tabloid
      ? `font-family:Impact,'Arial Black',sans-serif;text-transform:uppercase;letter-spacing:.02em;line-height:1.05;color:#7a1a12;`
      : `font-weight:bold;line-height:1.1;`
    const notices = fmt === 'notices'
    return `<article data-moment="${esc(m.id)}" style="margin:0 0 16px;padding-bottom:12px;border-bottom:1px dotted #8a7c5c;overflow:hidden;">
      <div style="font-size:10.5px;letter-spacing:.18em;text-transform:uppercase;color:${tabloid ? '#7a1a12' : '#6a5d44'};margin-bottom:2px;">${KICKER[fmt] ?? 'News'}</div>
      <h3 style="margin:0 0 3px;font-size:${headSize}px;${headStyle}">${esc(m.headline || m.title)}</h3>
      ${m.deck ? `<div style="font-style:italic;font-size:13.5px;margin-bottom:4px;color:#3b3224;">${esc(m.deck)}</div>` : ''}
      <div style="font-size:10.5px;color:#6a5d44;margin-bottom:6px;">${esc(m.byline || '')}</div>
      ${photo}
      <div style="font-size:13.5px;line-height:1.5;${notices ? '' : 'text-align:justify;hyphens:auto;'}${paragraphs.length > 2 && !notices ? 'column-count:2;column-gap:20px;' : ''}">
        ${paragraphs.map((p, i) => `<p style="margin:0 0 7px;${i === 0 && !notices ? 'text-indent:0;' : notices ? '' : 'text-indent:1.2em;'}">${esc(p)}</p>`).join('')}
      </div>
      ${m.pullQuote ? `<blockquote style="margin:8px 0 0;padding:4px 14px;border-left:3px solid #4a3d27;font-style:italic;font-size:15px;color:#3b3224;">“${esc(m.pullQuote)}”</blockquote>` : ''}
    </article>`
  }
}
