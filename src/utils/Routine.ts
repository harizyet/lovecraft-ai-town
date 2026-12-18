import { Agent } from '@/agent/Agent'

// ?routine=rules (the headless runner's default): ordinary days are lived by rule, and the model is kept for
// what happens to people.
export const routineByRules = (): boolean => new URLSearchParams(window.location.search).get('routine') === 'rules'

// Someone with nothing on their mind but the day's work. Cultists, prophets, the shaken and the obsessed keep
// the model.
export function isOrdinary(agent: Agent): boolean {
  const s = agent.state
  const covert = Boolean(s.cult && !s.cult.id.startsWith('cult_christian_'))
  return !covert && !s.secretProphet && !s.antiCultGroup && !s.demon && !s.outsider && !s.obsession && !s.creed &&
    s.currentJob !== 'Prophet' && !agent.isInsane() && s.sanity > 70 && s.health >= 50
}

// Ordinary enough that the day can be lived by rule: as isOrdinary, but only the truly shaken keep the model.
// By day five most villagers have seen a few omens and sit between 45 and 70 without being any different to live
// with, so the bar is low sanity, not less-than-serene.
export const CALM_SANITY = 40
export function isCalm(agent: Agent): boolean {
  const s = agent.state
  const covert = Boolean(s.cult && !s.cult.id.startsWith('cult_christian_'))
  return !covert && !s.secretProphet && !s.antiCultGroup && !s.demon && !s.outsider && !s.obsession && !s.creed &&
    s.currentJob !== 'Prophet' && !agent.isInsane() && s.sanity > CALM_SANITY && s.health >= 50
}
