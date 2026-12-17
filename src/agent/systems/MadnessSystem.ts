import { sanityLog, SanityCause } from '@/monitor/sanityLog'
import { isCultist } from '@/utils/Obsession'
import { Agent } from '@/agent/Agent'
import { ActionType, BuildingType, EmotionalState } from '@/types'
import { SystemDeps } from './SystemDeps'

// How a mind gives way. Nothing takes all of it at once: each glimpse costs some sanity, and only when
// there is almost none left does it break -- and *how* it breaks is a roll on a d10 table, the way a
// tabletop game would do it. The result shapes what the villager does and how the model plays them.

export type MadnessKind =
  | 'amnesia'
  | 'catatonia'
  | 'hysteria'
  | 'terror'
  | 'mania'
  | 'paranoia'
  | 'homicidal'
  | 'frenzy'
  | 'despair'
  | 'delusion'

export interface MadnessEntry {
  roll: number
  kind: MadnessKind
  label: string
  // How the model should play the villager from now on.
  prompt: string
  // One line for the log.
  summary: string
}

export const MADNESS_TABLE: MadnessEntry[] = [
  { roll: 1, kind: 'amnesia', label: 'Amnesia', summary: 'forgot who they are', prompt: 'You have forgotten who you are, your name, your trade and everyone you know. You ask strangers who you are. You are gentle and utterly lost.' },
  { roll: 2, kind: 'catatonia', label: 'Catatonia', summary: 'went catatonic', prompt: 'You are catatonic: you cannot move or speak. You stare at nothing. If you must say anything it is a single whisper.' },
  { roll: 3, kind: 'hysteria', label: 'Hysteria', summary: 'fell into screaming hysterics', prompt: 'You are in hysterics, alternating between screaming, sobbing and wild laughter, unable to hold a thought for more than a breath.' },
  { roll: 4, kind: 'terror', label: 'Paralysing terror', summary: 'is gripped by terror', prompt: 'You are consumed by terror. You flee from anything that moves, hide, tremble, and beg to be left alone. You will not go near the thing you saw.' },
  { roll: 5, kind: 'mania', label: 'Mania', summary: 'is seized by mania', prompt: 'You are manic: you cannot stop. You must do something, anything, endlessly -- counting, scrubbing, rearranging, talking faster and faster.' },
  { roll: 6, kind: 'paranoia', label: 'Paranoia', summary: 'became paranoid', prompt: 'You are certain everyone around you is one of its servants. You accuse, whisper warnings, and trust no one.' },
  { roll: 7, kind: 'homicidal', label: 'Homicidal rage', summary: 'was seized by homicidal rage', prompt: 'A killing rage has taken you. You see enemies in every face and want to hurt them before they hurt you.' },
  { roll: 8, kind: 'frenzy', label: 'Worship frenzy', summary: 'fell into worshipful frenzy', prompt: 'You have been seized by a mad devotion to the Entity. You pray to it, preach about it, and believe it is the only thing that is real.' },
  { roll: 9, kind: 'despair', label: 'Suicidal despair', summary: 'sank into suicidal despair', prompt: 'You have seen that nothing matters. You are hollow, drained of hope, and have begun to think about ending it.' },
  { roll: 10, kind: 'delusion', label: 'Hallucination', summary: 'began to hallucinate', prompt: 'You see things that are not there and speak to people who are not in the room, including the dead. Reality slips; you narrate what you see.' },
]

const SIGHT_RADIUS = 10 // tiles
export const BREAKING_POINT = 10 // at or below this much sanity, something gives
const SIGHT_EVERY = 45 // game minutes before the same eyes can be hurt by it again
const CLOSED_BUILDINGS = new Set<BuildingType>([
  BuildingType.HOME, BuildingType.SHOP, BuildingType.RESTAURANT, BuildingType.TAVERN, BuildingType.MANOR,
  BuildingType.CHURCH, BuildingType.PIER, BuildingType.WORKSHOP, BuildingType.GUARDHOUSE, BuildingType.APOTHECARY,
])

export class MadnessSystem {
  private lastCheckMinute = -1

  constructor(private deps: SystemDeps) {}

  public roll(): MadnessEntry {
    return MADNESS_TABLE[Math.floor(Math.random() * MADNESS_TABLE.length)]
  }

  // Once a minute: anyone out in the open within sight of a living Entity breaks.
  public update(): void {
    const minute = this.deps.getAbsoluteMinute()
    if (minute === this.lastCheckMinute) return
    this.lastCheckMinute = minute
    const agents = this.deps.getAgents()
    const demon = agents.find((a) => a.state.alive && a.state.demon)
    if (!demon) return
    for (const agent of agents) {
      if (agent === demon || !agent.state.alive || agent.state.demon || agent.state.madness) continue
      if (demon.distanceTo(agent.state) > SIGHT_RADIUS) continue
      if (minute - (agent.state.lastSightMinute ?? -SIGHT_EVERY) < SIGHT_EVERY) continue
      const building = this.deps.world.getBuildingAt(Math.round(agent.state.position.x), Math.round(agent.state.position.y))
      if (building && CLOSED_BUILDINGS.has(building.type)) continue // behind walls, they have not seen it
      this.afflict(agent, demon, 'saw the Entity')
    }
  }

  // The sight of the Entity. Returns the table entry if it was one sight too many.
  public afflict(agent: Agent, demon: Agent | undefined, how: string, causationIds: string[] = []): MadnessEntry | null {
    const s = agent.state
    if (!s.alive || s.demon || s.madness) return null
    s.lastSightMinute = this.deps.getAbsoluteMinute()
    // what would break another only binds a cultist closer
    if (isCultist(s)) {
      sanityLog.set(s, Math.max(0, s.sanity - 10), 'entity', `${how}, and it only bound them closer`)
      return null
    }
    const near = demon ? agent.distanceTo(demon.state) <= SIGHT_RADIUS / 2 : false
    const loss = (near ? 35 : 25) + Math.round(Math.random() * 25)
    return this.glimpse(agent, loss, 'entity', how, demon, causationIds)
  }

  // Lose some sanity to something seen, read or understood. Breaks the mind only if little is left.
  public glimpse(agent: Agent, loss: number, cause: SanityCause, how: string, demon?: Agent, causationIds: string[] = []): MadnessEntry | null {
    const s = agent.state
    if (!s.alive || s.demon || s.madness || s.permanentInsanity) return null
    sanityLog.set(s, Math.max(0, Math.round(s.sanity - loss)), cause, how)
    if (s.sanity > BREAKING_POINT || isCultist(s)) {
      if (loss >= 15) {
        const event = this.deps.eventBus.emit({
          type: 'sanity_shaken', agentId: s.id, targetId: demon?.state.id, actionType: ActionType.IDLE, outcome: 'shaken',
          description: `${s.name} ${how}, and is not sure of their own senses.`, causationIds,
          worldStateDelta: { loss, sanity: s.sanity }, observers: [s.id],
        })
        agent.addRecentMemory(event)
        s.emotionalState = EmotionalState.PANICKED
      }
      return null
    }
    return this.breakMind(agent, demon, how, causationIds)
  }

  private breakMind(agent: Agent, demon: Agent | undefined, how: string, causationIds: string[]): MadnessEntry {
    const s = agent.state
    const entry = this.roll()
    const minute = this.deps.getAbsoluteMinute()
    sanityLog.set(s, 0, 'entity', `${how}: ${entry.label.toLowerCase()}`)
    s.permanentInsanity = {
      causedAtMinute: minute,
      source: 'demon_manifestation',
      reason: `${how}; the dice gave ${entry.label.toLowerCase()}`,
    }
    s.madness = { kind: entry.kind, roll: entry.roll, label: entry.label, sinceMinute: minute }
    s.emotionalState = entry.kind === 'catatonia' ? EmotionalState.TIRED : EmotionalState.PANICKED
    s.lastReasoning = entry.prompt
    // whatever they had planned is gone
    this.deps.dailySchedules.delete(s.id)
    this.deps.scheduleCursors.delete(s.id)
    this.deps.activeBlocks.delete(s.id)
    this.deps.decisionQueue.delete(s.id)
    const partnerId = agent.getConversationPartnerId()
    if (partnerId) {
      const partner = this.deps.getAgents().find((c) => c.state.id === partnerId)
      if (partner) this.deps.conversationManager.closeConversation(agent, partner)
      else agent.closeActiveConversation()
    }
    if (entry.kind === 'amnesia') {
      s.memory.recent = []
      s.memory.summary = ''
    }
    if (entry.kind === 'catatonia') {
      s.path = []
      s.pathIndex = 0
    }
    const event = this.deps.eventBus.emit({
      type: 'demon_witnessed',
      agentId: s.id,
      targetId: demon?.state.id,
      actionType: ActionType.IDLE,
      outcome: `madness_${entry.kind}`,
      description: `${s.name} ${how} and rolled ${entry.roll} on the d10 of madness: ${entry.label} -- ${s.name} ${entry.summary}.`,
      causationIds,
      worldStateDelta: { demonId: demon?.state.id, witnessId: s.id, roll: entry.roll, die: 10, madness: entry.kind, permanentInsanity: true },
      observers: [s.id],
    })
    agent.addRecentMemory(event)
    return entry
  }

  // Ongoing, mechanical parts of the madness. Called every update.
  public tick(agent: Agent): void {
    const m = agent.state.madness
    if (!m || !agent.state.alive) return
    if (m.kind === 'catatonia') {
      // frozen where they stand
      agent.state.path = []
      agent.state.pathIndex = 0
      agent.state.emotionalState = EmotionalState.TIRED
    }
  }

  // A raving villager can still pick a fight: homicidal ones attack whoever is close.
  public overrideAction(agent: Agent): { action: 'attack'; target: string } | null {
    if (agent.state.madness?.kind !== 'homicidal') return null
    const victim = this.deps
      .getAgents()
      .filter((c) => c !== agent && c.state.alive && !c.state.demon && agent.distanceTo(c.state) <= 6)
      .sort((a, b) => agent.distanceTo(a.state) - agent.distanceTo(b.state))[0]
    return victim ? { action: 'attack', target: victim.state.name } : null
  }

  // Despair: a much higher chance each minute that they end it.
  public suicideChance(agent: Agent): number {
    return agent.state.madness?.kind === 'despair' ? 0.004 : 0.00005
  }

  public describe(agent: Agent): string {
    const m = agent.state.madness
    if (!m) return ''
    const entry = MADNESS_TABLE.find((e) => e.kind === m.kind)
    return entry ? `MADNESS (rolled ${m.roll} on the d10: ${m.label}): ${entry.prompt}` : ''
  }
}
