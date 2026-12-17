// The shape of a horror story: unease, signs, discovery, revelation, catastrophe. The village moves through
// these in order, at most one step a day, and the worst things are not possible until it is late. Pure
// functions, so they can be run headless. The day thresholds are design guesses, not balanced values.

export type Stage = 1 | 2 | 3 | 4 | 5
export const STAGE_NAMES: Record<Stage, string> = { 1: 'unease', 2: 'signs', 3: 'discovery', 4: 'revelation', 5: 'catastrophe' }

export interface PacingState { stage: Stage; since: number } // `since` is the day the stage began
export const createPacingState = (): PacingState => ({ stage: 1, since: 1 })

export interface PacingReading {
  day: number
  cluesFound: number
  cosmicCults: boolean
  entityPresent: boolean
}

// the earliest stage at which each thing can happen at all
export const UNLOCKS = { prophet: 2, violence: 3, mythos: 3, mob: 3, summoning: 4 } as const
export type Unlock = keyof typeof UNLOCKS

const ready: Record<2 | 3 | 4 | 5, (r: PacingReading) => boolean> = {
  2: (r) => r.day >= 2,
  3: (r) => (r.day >= 3 && (r.cluesFound >= 1 || r.cosmicCults)) || r.day >= 5,
  4: (r) => (r.day >= 5 && r.cluesFound >= 2) || r.day >= 7,
  5: (r) => r.day >= 10,
}

export function advancePacing(s: PacingState, r: PacingReading): boolean {
  if (s.stage === 5) return false
  if (r.entityPresent) { s.stage = 5; s.since = r.day; return true }
  const next = (s.stage + 1) as 2 | 3 | 4 | 5
  if (r.day <= s.since || !ready[next](r)) return false
  s.stage = next
  s.since = r.day
  return true
}

// ?pacing=off lets everything happen from the first hour, as it used to (for testing)
const off = typeof location !== 'undefined' && new URLSearchParams(location.search).get('pacing') === 'off'
export const allows = (s: PacingState, what: Unlock): boolean => off || s.stage >= UNLOCKS[what]
