// The three ways to start AI Town. The mode is chosen on the start menu, kept in browser storage and
// written into every village save, so a loaded village reopens in the mode it was played in.

export type GameMode = 'simulator' | 'entity' | 'investigator'

export interface ModeInfo {
  id: GameMode
  title: string
  tagline: string
  blurb: string
  // false: shown on the menu but cannot be started yet
  enabled: boolean
  soon?: string
}

export const MODES: Record<GameMode, ModeInfo> = {
  simulator: {
    id: 'simulator',
    title: 'Run Town Simulator',
    tagline: 'Watch a village live and die.',
    blurb: 'Ten villagers, each run by a language model, with their own needs, grudges and secrets. Step back and watch what grows. Every tool is open.',
    enabled: true,
  },
  entity: {
    id: 'entity',
    title: 'Play as Cosmic Entity',
    tagline: 'Be what the villagers pray to.',
    blurb: 'Whisper into dreams, bless relics and answer the faithful. Feed the cult until the ritual is finished, then see what you let in.',
    enabled: true,
  },
  investigator: {
    id: 'investigator',
    title: 'Play as Investigator',
    tagline: 'Find out what is wrong with the village.',
    blurb: 'Arrive as an outsider, question the villagers and piece together the truth before the village closes round you.',
    enabled: false,
    soon: 'Coming soon',
  },
}

const KEY = 'ai-town:mode:v1'
let current: GameMode = 'simulator'

export const isPlayable = (mode: unknown): mode is GameMode =>
  typeof mode === 'string' && mode in MODES && MODES[mode as GameMode].enabled

export const getMode = (): GameMode => current

export function storedMode(): GameMode | null {
  try {
    const m = localStorage.getItem(KEY)
    return isPlayable(m) ? m : null
  } catch { return null }
}

export function setMode(mode: GameMode): void {
  if (!isPlayable(mode)) return
  current = mode
  try { localStorage.setItem(KEY, mode) } catch { /* private mode */ }
  document.body.dataset.mode = mode
  window.dispatchEvent(new CustomEvent('game-mode-changed', { detail: mode }))
}
