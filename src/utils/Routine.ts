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
