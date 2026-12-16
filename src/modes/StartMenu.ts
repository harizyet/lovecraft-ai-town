import { GameMode, MODES, isPlayable } from '@/modes/GameMode'

export interface ExistingVillage {
  day: number
  mode: GameMode
  ended?: boolean
}

export interface MenuChoice {
  mode: GameMode
  // true: throw away the village in browser storage and start a new one
  fresh: boolean
}

const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string))

// The start menu. Resolves once the player has picked a mode (or continued the village they already have).
export function showStartMenu(existing: ExistingVillage | null): Promise<MenuChoice> {
  return new Promise((resolve) => {
    const root = document.createElement('div')
    root.id = 'start-menu'
    root.setAttribute('role', 'dialog')
    root.setAttribute('aria-modal', 'true')
    root.setAttribute('aria-label', 'AI Town start menu')

    const cards = (Object.keys(MODES) as GameMode[]).map((id) => {
      const m = MODES[id]
      return `
        <button class="sm-card sm-${id}" data-mode="${id}" ${m.enabled ? '' : 'disabled aria-disabled="true"'}>
          <span class="sm-card-title">${esc(m.title)}</span>
          <span class="sm-card-tag">${esc(m.tagline)}</span>
          <span class="sm-card-blurb">${esc(m.blurb)}</span>
          ${m.enabled ? '' : `<span class="sm-soon">${esc(m.soon ?? 'Coming soon')}</span>`}
        </button>`
    }).join('')

    const resume = existing
      ? `<div class="sm-resume">
           <button class="sm-continue" data-act="continue">
             Continue village <span>Day ${existing.day} · ${esc(MODES[existing.mode].title.replace(/^(Run|Play as) /, ''))}${existing.ended ? ' · ended' : ''}</span>
           </button>
         </div>`
      : ''

    root.innerHTML = `
      <div class="sm-inner">
        <h1 class="sm-title">AI Town</h1>
        <p class="sm-sub">A New England village, 1923. Everyone in it is thinking for themselves.</p>
        ${resume}
        <p class="sm-prompt">${existing ? 'Or begin a new village as' : 'Choose how to play'}</p>
        <div class="sm-cards">${cards}</div>
        <div class="sm-confirm" hidden>
          <p>This replaces the village saved in this browser. Named saves on the save service are not touched.</p>
          <div class="sm-confirm-row">
            <button data-act="confirm">Start a new village</button>
            <button data-act="cancel">Cancel</button>
          </div>
        </div>
      </div>`
    document.body.appendChild(root)

    let pendingMode: GameMode | null = null
    const finish = (choice: MenuChoice): void => {
      root.classList.add('sm-leaving')
      window.setTimeout(() => root.remove(), 260)
      resolve(choice)
    }
    const confirmBox = root.querySelector<HTMLElement>('.sm-confirm')!

    root.addEventListener('click', (event) => {
      const el = event.target instanceof Element ? event.target : null
      if (!el) return
      const act = el.closest<HTMLElement>('[data-act]')?.dataset.act
      if (act === 'continue' && existing) return finish({ mode: existing.mode, fresh: false })
      if (act === 'cancel') { pendingMode = null; confirmBox.hidden = true; return }
      if (act === 'confirm' && pendingMode) return finish({ mode: pendingMode, fresh: true })
      const card = el.closest<HTMLButtonElement>('[data-mode]')
      if (!card || card.disabled) return
      const mode = card.dataset.mode
      if (!isPlayable(mode)) return
      if (!existing) return finish({ mode, fresh: true })
      pendingMode = mode
      confirmBox.hidden = false
      confirmBox.querySelector<HTMLButtonElement>('[data-act="confirm"]')?.focus()
    })

    root.querySelector<HTMLButtonElement>(existing ? '.sm-continue' : '.sm-card:not([disabled])')?.focus()
  })
}
