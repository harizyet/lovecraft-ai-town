import { Agent } from '@/agent/Agent'
import { ActionType, Building } from '@/types'
import { PASTS, SIGNS, PastSpec } from '@/world/HiddenPast'
import { isClosedBuilding } from '@/utils/AStarPathfinder'
import { isInvestigatorAgent } from './Strangers'
import { SystemDeps } from './SystemDeps'

export interface PastClue { key: string; buildingId: string; buildingName: string; find: string; minStage: number; foundBy?: string; foundAt?: number }

export interface PastState {
  id: string
  family: string
  clues: PastClue[]
  lastFindMinute: number
  lastSignMinute: number
  lastSignEntryDay: number
}

export const createPastState = (): PastState => ({ id: '', family: '', clues: [], lastFindMinute: -9999, lastSignMinute: 0, lastSignEntryDay: 0 })

const CHECK_EVERY = 30 // game minutes between looks
const BETWEEN_FINDS = 360
const BETWEEN_SIGNS = 300

// The village's buried history: handing it out, letting people stumble on its traces, and the small private
// signs of the early days.
export class PastSystem {
  private lastCheck = -1
  constructor(private deps: SystemDeps, public state: PastState) {}

  public spec(): PastSpec | undefined { return PASTS.find((p) => p.id === this.state.id) }
  public cluesFound(): number { return this.state.clues.filter((c) => c.foundBy).length }
  private fill(text: string): string { return text.replace(/\{family\}/g, this.state.family) }

  private residents(): Agent[] {
    return this.deps.getAgents().filter((a) => a.state.alive && !a.state.demon && !a.state.outsider)
  }

  // Give this village its past: a family, a place for each trace, and three people who half remember.
  public seed(): void {
    const people = this.residents()
    if (this.state.id || people.length === 0) return
    const spec = PASTS[Math.floor(Math.random() * PASTS.length)]
    const buildings = Array.from(this.deps.world.buildings.values()).filter((b) => isClosedBuilding(b))
    if (buildings.length === 0) return
    const shuffled = [...people].sort(() => Math.random() - 0.5)
    this.state.id = spec.id
    this.state.family = shuffled[0].state.name.split(' ').pop()!
    const used = new Set<string>()
    this.state.clues = spec.clues.map((c) => {
      const fits = (b: Building) => c.places.includes(b.type)
      const place = c.places.map((t) => buildings.find((b) => b.type === t && !used.has(b.id))).find(Boolean)
        ?? buildings.find(fits) ?? buildings.find((b) => !used.has(b.id)) ?? buildings[0]
      used.add(place.id)
      return { key: c.key, buildingId: place.id, buildingName: place.name, find: c.find, minStage: c.minStage }
    })
    spec.memories.forEach((memory, i) => { if (shuffled[i]) shuffled[i].state.halfMemory = memory })
  }

  public update(stage: number): void {
    const now = this.deps.getAbsoluteMinute()
    // the game clock runs in fractions of a minute, so compare half-hour slots, not exact minutes
    const slot = Math.floor(now / CHECK_EVERY)
    if (slot === this.lastCheck) return
    this.lastCheck = slot
    this.seed()
    this.lookForClues(stage, now)
    if (stage <= 3) this.privateSign(now)
  }

  private lookForClues(stage: number, now: number): void {
    if (now - this.state.lastFindMinute < BETWEEN_FINDS) return
    for (const agent of [...this.deps.getAgents()].sort(() => Math.random() - 0.5)) {
      if (!agent.state.alive || agent.state.demon) continue
      const here = this.deps.world.getBuildingAt(Math.round(agent.state.position.x), Math.round(agent.state.position.y))
      if (!here) continue
      const clue = this.state.clues.find((c) => !c.foundBy && c.buildingId === here.id && stage >= c.minStage)
      if (!clue) continue
      const chance = (isInvestigatorAgent(agent) ? 0.3 : 0.06) * (0.5 + agent.state.personality.curiosity)
      if (Math.random() >= chance) continue
      this.find(agent, clue, now)
      return
    }
  }

  private find(agent: Agent, clue: PastClue, now: number): void {
    clue.foundBy = agent.state.name
    clue.foundAt = now
    this.state.lastFindMinute = now
    const text = `${agent.state.name} came upon ${clue.find} at ${clue.buildingName}.`
    const event = this.deps.eventBus.emit({
      type: 'clue_found', agentId: agent.state.id, actionType: ActionType.INVESTIGATE, outcome: clue.key,
      description: text, causationIds: [], worldStateDelta: { buildingId: clue.buildingId }, observers: [agent.state.id],
    })
    agent.addRecentMemory(event)
    this.deps.glimpse(agent, 3 + Math.round(Math.random() * 5), 'revelation', `Came upon something old at ${clue.buildingName}`)
    if (isInvestigatorAgent(agent)) {
      const patrol = (agent.state.investigatorPatrol ??= { visitedBuildingIds: [] })
      ;(patrol.evidence ??= []).push({ minute: now, source: 'observation', text: `At ${clue.buildingName}: ${clue.find}.` })
    } else {
      const rumour = this.deps.createRumour(text, 'natural', agent.state.id, event.id, 0.6)
      this.deps.deliverRumour(rumour, agent, agent.state.id, [event.id], true, true)
    }
    this.deps.story.queueStoryMoment('clue_found', 'Something Found', text, agent.state.id, event.id)
  }

  // Early on, one person alone notices something that might be nothing, and begins to doubt their own senses.
  private privateSign(now: number): void {
    if (now - this.state.lastSignMinute < BETWEEN_SIGNS) return
    const hour = Math.floor(this.deps.getMinuteOfDay() / 60)
    if (hour >= 5 && hour < 20) return
    const people = this.residents().filter((a) => !a.state.permanentInsanity && a.state.sanity > 40)
    if (people.length === 0 || Math.random() > 0.25) return
    const agent = people[Math.floor(Math.random() * people.length)]
    this.state.lastSignMinute = now
    const sign = SIGNS[Math.floor(Math.random() * SIGNS.length)]
    const text = `${agent.state.name} ${sign}.`
    const event = this.deps.eventBus.emit({
      type: 'sign_seen', agentId: agent.state.id, actionType: ActionType.IDLE, outcome: 'sign',
      description: `${text} ${agent.state.name} is not certain of it.`, causationIds: [], worldStateDelta: {}, observers: [agent.state.id],
    })
    agent.addRecentMemory(event)
    this.deps.glimpse(agent, 2 + Math.round(Math.random() * 4), 'nightmare', `Was not sure of what they saw: ${sign}`)
    // only the talkative tell it, and it is not much believed
    if (Math.random() < agent.state.personality.friendliness * 0.6) {
      const rumour = this.deps.createRumour(`${agent.state.name} says they ${sign.replace(/\btheir\b/g, 'their')}.`, 'natural', agent.state.id, event.id, 0.3)
      this.deps.deliverRumour(rumour, agent, agent.state.id, [event.id], true, true)
      const day = this.deps.getCurrentDay()
      if (day !== this.state.lastSignEntryDay) {
        this.state.lastSignEntryDay = day
        this.deps.story.queueStoryMoment('sign', 'A Thing Reported', `${agent.state.name} told of it afterwards: that they ${sign}. Nobody else saw it, and ${agent.state.name} is not certain.`, agent.state.id, event.id)
      }
    }
  }

  // The whole of it, told only once the village is finished.
  public reveal(): string {
    const spec = this.spec()
    if (!spec) return ''
    const list = this.state.clues.map((c) => `At ${c.buildingName}, ${c.find}: ${c.foundBy ? `found by ${c.foundBy}` : 'never found'}.`)
    return `${spec.title}.\n\n${this.fill(spec.truth)}\n\n${list.join('\n')}`
  }
}
