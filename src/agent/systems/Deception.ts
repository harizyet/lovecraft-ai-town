import type { Agent } from '@/agent/Agent'
import { isCosmicCult } from '@/agent/systems/Endings'
import { isInvestigatorAgent } from '@/agent/systems/Strangers'
import { RelationshipType } from '@/types'

// What a cultist does when a stranger comes asking: deny everything, blame a neighbour, speak up for one of
// their own, or send the stranger to the wrong door. They go only on what is said openly in the village.
export interface Ruse {
  kind: 'deny' | 'blame' | 'vouch' | 'place'
  aboutId?: string // the neighbour blamed, or the fellow cultist spoken for
  buildingId?: string
  line: string
}

const pick = <T>(list: T[], random: () => number): T | undefined => list[Math.floor(random() * list.length)]

export function chooseRuse(
  liar: Agent,
  villagers: Agent[],
  talkedOf: Set<string>, // whom the village is talking about
  buildings: { id: string; name: string; cultId?: string; type: string }[],
  random: () => number = Math.random,
): Ruse | undefined {
  const cult = liar.state.cult
  if (!cult || !isCosmicCult(cult)) return undefined
  const named = (a: Agent): boolean => talkedOf.has(a.state.id) || Boolean(a.state.accusedByInvestigator)
  const cornered = named(liar)
  // the lukewarm do not always trouble to lie; anyone who is talked of does
  if (!cornered && random() > 0.35 + liar.state.beliefSystem.faith / 100 * 0.6) return undefined

  const others = villagers.filter((a) => a !== liar && a.state.alive && !a.state.demon && !isInvestigatorAgent(a))
  const fellows = others.filter((a) => a.state.cult?.id === cult.id)
  const outsiders = others.filter((a) => a.state.cult?.id !== cult.id)
  const deny: Ruse = { kind: 'deny', line: cornered
    ? 'Whatever you have heard of me is spite and idle talk. I keep my own hours and harm nobody.'
    : 'Nothing strange here. People die, and folk like to make a tale of it. You will find nothing.' }

  const accusedFellow = pick(fellows.filter(named), random)
  if (!cornered && accusedFellow && random() < 0.7) {
    return { kind: 'vouch', aboutId: accusedFellow.state.id, line: `If it is ${accusedFellow.state.name} you have been told of, pay it no mind. I was with them those evenings, and they are as honest as any soul here.` }
  }

  // someone they already bear ill will, else someone the village is already whispering about
  const disliked = outsiders.filter((a) => liar.state.grudges.includes(a.state.id) || liar.state.relationships.some((r) => r.agentId === a.state.id && r.type === RelationshipType.ENEMY))
  const scapegoat = pick(disliked, random) ?? pick(outsiders.filter(named), random) ?? pick(outsiders, random)
  const door = buildings.find((b) => b.type === 'church' && !b.cultId) ?? pick(buildings.filter((b) => !b.cultId), random)

  const roll = random()
  const bold = liar.state.personality.aggression + (cornered ? 0.3 : 0)
  if (scapegoat && roll < 0.3 + bold * 0.4) {
    return { kind: 'blame', aboutId: scapegoat.state.id, line: `I would not say it to everyone, but look to ${scapegoat.state.name}. Out at all hours, and not the same person these past weeks.` }
  }
  if (door && !cornered && roll < 0.85) {
    return { kind: 'place', buildingId: door.id, line: `If I were you I should watch ${door.name}. There are lamps there late, and the shutters drawn.` }
  }
  return deny
}
