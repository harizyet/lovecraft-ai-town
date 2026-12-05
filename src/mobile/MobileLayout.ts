import './mobile.css'

// On a narrow screen the desktop layout (a 400px sidebar, a 390px HUD, a 500px
// log and several more docked panels) cannot fit, so the panels overlap and run
// off the edge. Here each docked panel becomes a bottom sheet chosen from a nav
// bar, one at a time, and the map keeps the whole screen the rest of the time.
// The panels are untouched: the stylesheet only overrides their placement while
// <html> has the `mobile` class, so the desktop layout is unchanged.

interface SheetSpec {
  id: string
  label: string
}

const SHEETS: SheetSpec[] = [
  { id: 'world-hud', label: 'World' },
  { id: 'debug-overlay', label: 'Agents' },
  { id: 'sim-controls-panel', label: 'Controls' },
  { id: 'rumour-belief-tracker', label: 'Rumours' },
  { id: 'cult-group-tracker', label: 'Cults' },
  { id: 'conversation-panel', label: 'Log' },
]

// Phones, and the larger touch screens too (a foldable opened out is about 880 CSS px wide, far too
// narrow for the desktop layout's side panels).
const MOBILE_QUERY = '(max-width: 820px), (max-width: 1100px) and (pointer: coarse), (max-height: 480px) and (pointer: coarse)'

export function initMobileLayout(): void {
  const query = window.matchMedia(MOBILE_QUERY)
  const root = document.documentElement
  let active: string | null = null

  const nav = document.createElement('nav')
  nav.id = 'mobile-nav'
  nav.setAttribute('aria-label', 'Panels')
  const buttons = new Map<string, HTMLButtonElement>()
  for (const sheet of SHEETS) {
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = sheet.label
    button.addEventListener('click', () => open(active === sheet.id ? null : sheet.id))
    nav.appendChild(button)
    buttons.set(sheet.id, button)
  }
  document.body.appendChild(nav)

  // Panels are looked up each time: some are created after this runs.
  function apply(): void {
    for (const sheet of SHEETS) {
      const panel = document.getElementById(sheet.id)
      if (panel) {
        panel.setAttribute('data-mobile-panel', '')
        panel.setAttribute('data-mobile-open', String(sheet.id === active))
      }
      buttons.get(sheet.id)?.setAttribute('aria-pressed', String(sheet.id === active))
    }
  }

  function open(id: string | null): void {
    active = id
    apply()
  }

  function sync(): void {
    root.classList.toggle('mobile', query.matches)
    if (!query.matches) active = null
    apply()
  }

  // Tapping a villager on the map selects them; show who they are.
  window.addEventListener('agent-selected', (event) => {
    if (query.matches && (event as CustomEvent<string | undefined>).detail) open('debug-overlay')
  })

  query.addEventListener('change', sync)
  sync()
}
