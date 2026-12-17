// A name for how far the village's story has come: unease, signs, discovery, revelation, catastrophe. It only
// describes. Nothing is held back until a stage and no stage arrives by the calendar: each is reached because of
// something that happened, and a village can leap ahead or stay quiet. Pure functions.

export type Stage = 1 | 2 | 3 | 4 | 5
export const STAGE_NAMES: Record<Stage, string> = { 1: 'unease', 2: 'signs', 3: 'discovery', 4: 'revelation', 5: 'catastrophe' }

export interface PacingState { stage: Stage; since: number } // `since` is the day the stage began
export const createPacingState = (): PacingState => ({ stage: 1, since: 1 })

export interface PacingReading {
  day: number
  signsSeen: boolean
  cluesFound: number
  beliefs: boolean
  cosmicCults: boolean
  deaths: number
  entityPresent: boolean
}

export function stageReached(r: PacingReading): Stage {
  if (r.entityPresent || (r.cosmicCults && r.deaths >= 3)) return 5
  if (r.cosmicCults || r.cluesFound >= 4) return 4
  if (r.cluesFound >= 2 || (r.cluesFound >= 1 && r.beliefs)) return 3
  if (r.signsSeen || r.cluesFound >= 1 || r.beliefs) return 2
  return 1
}

// what has been reached is not forgotten
export function advancePacing(s: PacingState, r: PacingReading): boolean {
  const reached = stageReached(r)
  if (reached <= s.stage) return false
  s.stage = reached
  s.since = r.day
  return true
}
